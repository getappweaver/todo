import { createHash } from 'node:crypto';

import type { Database } from 'bun:sqlite';

import type { Todo } from '../types/todos';

import { getRootOrderSnapshot, reorderRoots } from './root-order';
import { getTodo } from './todos';

export type ChildOrderSnapshot = {
  manualIds: number[];
  /** Active child IDs in displayed order (stored branch winner pinned first). */
  activeIds: number[];
  /** Stored branch winner (`todo_champions`) when it is an active child. */
  pinnedId: number | null;
  orderRevision: string;
};

type ReorderChildrenProps = {
  db: Database;
  parentId: number;
  order: number[];
  revision: string;
};

export type MoveSiblingDirection = 'up' | 'down';

type MoveSiblingProps = {
  db: Database;
  id: number;
  direction: MoveSiblingDirection;
};

export type MoveSiblingResult =
  | {
      ok: true;
      todo: Todo;
      parentId: number | null;
    }
  | {
      ok: false;
      reason:
        | 'not_found'
        | 'not_active'
        | 'at_boundary'
        | 'pinned_winner'
        | 'below_winner';
      pinnedId: number | null;
    };

function fingerprint(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}

function isActiveStatus(status: string): boolean {
  return status !== 'done';
}

/** Stored branch winner for a parent, whether or not its scope hash is current. */
function getPinnedChildId(db: Database, parentId: number): number | null {
  const row = db
    .prepare('SELECT champion_id FROM todo_champions WHERE parent_id = ?')
    .get(parentId) as { champion_id: number } | undefined;

  return row ? Number(row.champion_id) : null;
}

type ActiveChildRow = {
  id: number;
  sort_order: number | null;
  status: string;
  created_at: number;
};

export function getChildOrderSnapshot(
  db: Database,
  parentId: number,
): ChildOrderSnapshot {
  const rows = db
    .prepare(
      `SELECT id, sort_order, status, created_at
       FROM todos
       WHERE parent_id = ? AND status NOT IN ('done')
       ORDER BY
         CASE WHEN sort_order IS NULL THEN 0 ELSE 1 END,
         sort_order ASC,
         created_at ASC,
         id ASC`,
    )
    .all(parentId) as ActiveChildRow[];

  const activeIds = rows.map((row) => Number(row.id));
  const storedWinnerId = getPinnedChildId(db, parentId);

  const pinnedId =
    storedWinnerId !== null && activeIds.includes(storedWinnerId)
      ? storedWinnerId
      : null;

  const displayedIds =
    pinnedId !== null && activeIds[0] !== pinnedId
      ? [pinnedId, ...activeIds.filter((id) => id !== pinnedId)]
      : activeIds;

  return {
    manualIds: activeIds,
    activeIds: displayedIds,
    pinnedId,
    orderRevision: fingerprint([
      parentId,
      pinnedId,
      displayedIds,
      rows.map((row) => [
        Number(row.id),
        row.sort_order === null ? null : Number(row.sort_order),
        Number(row.created_at),
        row.status,
      ]),
    ]),
  };
}

/**
 * Persist manual order separately from the winner's display pin.
 * Only `sort_order` changes (never `updated_at`), so reordering does not
 * stale the stored champion's scope hash. Done children keep their order.
 */
function applyChildOrder(db: Database, displayedIds: number[]): void {
  const stmt = db.prepare('UPDATE todos SET sort_order = ? WHERE id = ?');

  displayedIds.forEach((id, index) => {
    stmt.run(index, id);
  });
}

export function reorderChildren({
  db,
  parentId,
  order,
  revision,
}: ReorderChildrenProps): void {
  db.transaction(() => {
    if (!getTodo(db, parentId)) {
      throw new Error(`Parent todo not found: #${parentId}`);
    }

    const snapshot = getChildOrderSnapshot(db, parentId);

    if (revision !== snapshot.orderRevision) {
      throw new Error('Child order changed. Refresh before reordering.');
    }

    const activeSet = new Set(snapshot.activeIds);
    const submittedSet = new Set(order);

    if (
      submittedSet.size !== order.length ||
      order.some((id) => !activeSet.has(id))
    ) {
      throw new Error('Reorder contains invalid or duplicate child IDs.');
    }

    const { pinnedId } = snapshot;

    if (
      pinnedId !== null &&
      submittedSet.has(pinnedId) &&
      order[0] !== pinnedId
    ) {
      throw new Error(
        `Branch winner #${pinnedId} stays first and cannot be displaced by reordering.`,
      );
    }

    const submittedRest =
      pinnedId !== null && order[0] === pinnedId ? order.slice(1) : order;

    const submittedRestSet = new Set(submittedRest);
    let index = 0;

    const rest = snapshot.activeIds
      .filter((id) => id !== pinnedId)
      .map((id) => (submittedRestSet.has(id) ? submittedRest[index++] : id));

    if (
      rest.every(
        (id, i) => id === snapshot.activeIds[i + (pinnedId === null ? 0 : 1)],
      )
    ) {
      return;
    }

    let restIndex = 0;

    applyChildOrder(
      db,
      snapshot.manualIds.map((id) =>
        id === pinnedId ? id : rest[restIndex++],
      ),
    );
  }).immediate();
}

export function moveSibling({
  db,
  id,
  direction,
}: MoveSiblingProps): MoveSiblingResult {
  const todo = getTodo(db, id);

  if (!todo) {
    return { ok: false, reason: 'not_found', pinnedId: null };
  }

  if (!isActiveStatus(todo.status)) {
    return { ok: false, reason: 'not_active', pinnedId: null };
  }

  const parentId = todo.parent_id ?? null;

  if (parentId === null) {
    return moveRootSibling({ db, id, direction });
  }

  const snapshot = getChildOrderSnapshot(db, parentId);
  const index = snapshot.activeIds.indexOf(id);
  const { pinnedId } = snapshot;

  if (pinnedId !== null && id === pinnedId) {
    return { ok: false, reason: 'pinned_winner', pinnedId };
  }

  if (direction === 'up') {
    if (index <= 0) {
      return { ok: false, reason: 'at_boundary', pinnedId };
    }

    if (pinnedId !== null && index === 1) {
      return { ok: false, reason: 'below_winner', pinnedId };
    }
  } else if (index < 0 || index >= snapshot.activeIds.length - 1) {
    return { ok: false, reason: 'at_boundary', pinnedId };
  }

  const next = [...snapshot.activeIds];
  const swapIndex = direction === 'up' ? index - 1 : index + 1;
  [next[index], next[swapIndex]] = [next[swapIndex], next[index]];

  reorderChildren({
    db,
    parentId,
    order: next,
    revision: snapshot.orderRevision,
  });

  return {
    ok: true,
    todo: getTodo(db, id)!,
    parentId,
  };
}

type MoveRootSiblingProps = {
  db: Database;
  id: number;
  direction: MoveSiblingDirection;
};

function moveRootSibling({
  db,
  id,
  direction,
}: MoveRootSiblingProps): MoveSiblingResult {
  const snapshot = getRootOrderSnapshot(db);
  const index = snapshot.activeRootIds.indexOf(id);

  if (index < 0) {
    return { ok: false, reason: 'not_active', pinnedId: null };
  }

  if (
    (direction === 'up' && index === 0) ||
    (direction === 'down' && index >= snapshot.activeRootIds.length - 1)
  ) {
    return { ok: false, reason: 'at_boundary', pinnedId: null };
  }

  const nextActive = [...snapshot.activeRootIds];
  const swapIndex = direction === 'up' ? index - 1 : index + 1;

  [nextActive[index], nextActive[swapIndex]] = [
    nextActive[swapIndex],
    nextActive[index],
  ];

  reorderRoots({ db, order: nextActive, revision: snapshot.orderRevision });

  return {
    ok: true,
    todo: getTodo(db, id)!,
    parentId: null,
  };
}
