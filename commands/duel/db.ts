import { createHash } from 'node:crypto';

import type { Database, SQLQueryBindings } from 'bun:sqlite';

import { getRootOrderSnapshot } from '../../db/root-order';
import { rowToTodo } from '../../db/todo-row';
import { getFocusId } from '../../db/todos';
import type { Todo } from '../../types/todos';

import type {
  ChampionRecord,
  ChampionScope,
  ChampionSource,
  ChampionTodo,
  RankedTodo,
  StaleChampionCandidate,
} from './representation';

function whereParentIdEquals(
  column: 'parent_id' | 't.parent_id',
  parentId: number | null,
): { clause: string; args: unknown[] } {
  if (parentId === null) {
    return { clause: `${column} IS NULL`, args: [] };
  }

  return { clause: `${column} = ?`, args: [parentId] };
}

function compareSortOrder(a: Todo, b: Todo): number {
  const ao = a.sort_order;
  const bo = b.sort_order;

  if (ao === null && bo === null) {
    return a.created_at - b.created_at || a.id - b.id;
  }

  if (ao === null) {
    return -1;
  }

  if (bo === null) {
    return 1;
  }

  if (ao !== bo) {
    return ao - bo;
  }

  return a.created_at - b.created_at || a.id - b.id;
}

export function getParentId(args: string[], db: Database): number | null {
  const raw = args[0]?.trim();

  if (raw) {
    const id = parseInt(raw, 10);

    if (!Number.isNaN(id) && id > 0) {
      return id;
    }
  }

  return getFocusId(db);
}

export function getRankedSiblings(
  db: Database,
  parentId: number | null,
): RankedTodo[] {
  const { clause, args } = whereParentIdEquals('t.parent_id', parentId);

  const stmt = db.prepare(
    `SELECT
        t.id,
        t.parent_id,
        t.todo,
        t.status,
        t.sort_order,
        t.description,
        t.tags,
        t.source,
        t.created_at,
        t.updated_at,
        t.completed_at
      FROM todos t
      WHERE ${clause}
        AND t.status NOT IN ('done')`,
  );

  const rows = (
    args.length === 0 ? stmt.all() : stmt.all(...(args as SQLQueryBindings[]))
  ) as Record<string, unknown>[];

  const ranked: RankedTodo[] = rows.map((row) => rowToTodo(row));

  if (parentId === null) {
    const activeOrder = getRootOrderSnapshot(db).activeRootIds;
    const rank = new Map(activeOrder.map((id, index) => [id, index]));

    ranked.sort((a, b) => {
      const ra = rank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
      const rb = rank.get(b.id) ?? Number.MAX_SAFE_INTEGER;

      return ra !== rb ? ra - rb : compareSortOrder(a, b);
    });
  } else {
    ranked.sort(compareSortOrder);

    const stored = getStoredChampion(db, parentId);

    if (stored !== null) {
      const winnerIndex = ranked.findIndex(
        (item) => item.id === stored.championId,
      );

      if (winnerIndex > 0) {
        const [winner] = ranked.splice(winnerIndex, 1);
        ranked.unshift(winner);
      }
    }
  }

  return ranked;
}

export function collectLeavesInDFSOrder(
  db: Database,
  ranked: RankedTodo[],
): RankedTodo[] {
  const out: RankedTodo[] = [];

  for (const todo of ranked) {
    const childRanked = getRankedSiblings(db, todo.id);

    if (childRanked.length === 0) {
      out.push(todo);
    } else {
      out.push(...collectLeavesInDFSOrder(db, childRanked));
    }
  }

  return out;
}

export function firstPendingLeafAfterFirst(
  leaves: RankedTodo[],
): RankedTodo | null {
  for (let index = 1; index < leaves.length; index++) {
    if (leaves[index].status === 'pending') {
      return leaves[index];
    }
  }

  return null;
}

function championScopeKey(parentId: number | null): string {
  return parentId === null ? 'root' : `todo:${parentId}`;
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function getStoredChampion(
  db: Database,
  parentId: number | null,
): ChampionRecord | null {
  const row = db
    .prepare(
      `SELECT scope_key, parent_id, scope_hash, champion_id, source, updated_at
       FROM todo_champions
       WHERE scope_key = ?`,
    )
    .get(championScopeKey(parentId)) as
    | {
        scope_key: string;
        parent_id: number | null;
        scope_hash: string;
        champion_id: number;
        source: ChampionSource;
        updated_at: number;
      }
    | undefined;

  return row
    ? {
        scopeKey: row.scope_key,
        parentId: row.parent_id ?? null,
        scopeHash: row.scope_hash,
        championId: Number(row.champion_id),
        source: row.source,
        updatedAt: Number(row.updated_at),
      }
    : null;
}

function getValidStoredChampion(props: {
  db: Database;
  parentId: number | null;
  scopeHash: string;
}): ChampionRecord | null {
  const stored = getStoredChampion(props.db, props.parentId);

  return stored?.scopeHash === props.scopeHash ? stored : null;
}

function hasValidSkip(props: {
  db: Database;
  parentId: number | null;
  scopeHash: string;
}): boolean {
  const row = props.db
    .prepare(
      `SELECT scope_hash
       FROM todo_champion_skips
       WHERE scope_key = ?`,
    )
    .get(championScopeKey(props.parentId)) as
    { scope_hash: string } | undefined;

  return row?.scope_hash === props.scopeHash;
}

function scopeHashForChildren(children: ChampionTodo[]): string {
  // Picking a winner depends on the active candidates and their paths, not
  // on the display order. Keep existing hashes valid across manual reorders.
  return sha256(
    JSON.stringify(
      [...children]
        .sort((a, b) => a.id - b.id)
        .map((child) => ({
          id: child.id,
          status: child.status,
          updatedAt: child.updated_at,
          championLeafId: child.championLeaf.id,
          championPathIds: child.championPath.map((pathItem) => pathItem.id),
        })),
    ),
  );
}

export function getChampionPath(db: Database, item: RankedTodo): RankedTodo[] {
  const childScope = getChampionScope(db, item.id);

  const stored = getValidStoredChampion({
    db,
    parentId: item.id,
    scopeHash: childScope.scopeHash,
  });

  const storedChild = stored
    ? childScope.children.find((child) => child.id === stored.championId)
    : undefined;

  const championChild =
    storedChild ??
    (childScope.children.length === 1 ? childScope.children[0] : null);

  if (!championChild) {
    return [item];
  }

  return [item, ...championChild.championPath];
}

function getChampionPathOrNull(
  db: Database,
  item: RankedTodo,
): RankedTodo[] | null {
  const childScope = getChampionScope(db, item.id);

  const stored = getValidStoredChampion({
    db,
    parentId: item.id,
    scopeHash: childScope.scopeHash,
  });

  const storedChild = stored
    ? childScope.children.find((child) => child.id === stored.championId)
    : undefined;

  const championChild =
    storedChild ??
    (childScope.children.length === 1 ? childScope.children[0] : null);

  if (championChild) {
    return [item, ...championChild.championPath];
  }

  return childScope.children.length === 0 ? [item] : null;
}

export function getChampionScope(
  db: Database,
  parentId: number | null,
): ChampionScope {
  const children = getRankedSiblings(db, parentId).map((child) => {
    const championPath = getChampionPath(db, child);

    return {
      ...child,
      championLeaf: championPath[championPath.length - 1],
      championPath,
    };
  });

  const scopeHash = scopeHashForChildren(children);

  if (parentId === null) {
    return {
      parentId: null,
      scopeHash,
      children,
      currentChampionId: children[0]?.id ?? null,
      previousChampionId: null,
    };
  }

  const stored = getStoredChampion(db, parentId);
  const storedChild = children.find((child) => child.id === stored?.championId);

  return {
    parentId,
    scopeHash,
    children,
    currentChampionId:
      stored?.scopeHash === scopeHash ? (storedChild?.id ?? null) : null,
    previousChampionId:
      stored?.scopeHash !== scopeHash ? (storedChild?.id ?? null) : null,
  };
}

export function getResolvedChampionChildren(
  db: Database,
  scope: ChampionScope,
): ChampionTodo[] {
  return scope.children.filter(
    (child) => getChampionPathOrNull(db, child) !== null,
  );
}

export function getStaleChampionCandidate(
  db: Database,
  parentId: number | null,
): StaleChampionCandidate | null {
  if (parentId === null) {
    return null;
  }

  const scope = getChampionScope(db, parentId);

  if (scope.currentChampionId !== null) {
    return null;
  }

  const stored = getStoredChampion(db, parentId);

  if (stored === null || stored.scopeHash === scope.scopeHash) {
    return null;
  }

  const champion = scope.children.find(
    (child) => child.id === stored.championId,
  );

  return champion === undefined ? null : { scope, champion, stored };
}

export function findNextChampionScope(
  db: Database,
  parentId: number | null,
): ChampionScope | null {
  const scope = getChampionScope(db, parentId);

  for (const child of getRankedSiblings(db, parentId)) {
    const unresolved = findNextChampionScope(db, child.id);

    if (unresolved !== null) {
      return unresolved;
    }
  }

  if (parentId === null) {
    return null;
  }

  return scope.children.length >= 2 &&
    scope.currentChampionId === null &&
    !hasValidSkip({ db, parentId, scopeHash: scope.scopeHash })
    ? scope
    : null;
}

export function skipChampionScope(props: {
  db: Database;
  parentId: number | null;
  scopeHash: string;
}): void {
  props.db.run(
    `INSERT INTO todo_champion_skips (
       scope_key, parent_id, scope_hash, skipped_at
     ) VALUES (?, ?, ?, strftime('%s', 'now'))
     ON CONFLICT(scope_key) DO UPDATE SET
       parent_id = excluded.parent_id,
       scope_hash = excluded.scope_hash,
       skipped_at = strftime('%s', 'now')`,
    [championScopeKey(props.parentId), props.parentId, props.scopeHash],
  );
}

/** Keep the previous winner when its branch is skipped. */
export function preservePreviousChampion(
  db: Database,
  scope: ChampionScope,
): void {
  if (scope.previousChampionId === null) {
    return;
  }

  db.run(
    'UPDATE todo_champions SET scope_hash = ? WHERE scope_key = ? AND champion_id = ?',
    [
      scope.scopeHash,
      championScopeKey(scope.parentId),
      scope.previousChampionId,
    ],
  );
}

type ClearChampionScopeSkipsProps = {
  db: Database;
  parentId: number | null;
  scopeHash: string;
};

export function clearChampionScopeSkips({
  db,
  parentId,
  scopeHash,
}: ClearChampionScopeSkipsProps): void {
  db.run(
    `DELETE FROM todo_champion_skips
     WHERE scope_key = ?
       AND scope_hash = ?`,
    [championScopeKey(parentId), scopeHash],
  );
}

export function setChampion(props: {
  db: Database;
  parentId: number | null;
  scopeHash: string;
  championId: number;
  source: ChampionSource;
}): void {
  writeChampion(props);

  if (props.parentId !== null) {
    const parent = props.db
      .prepare(`SELECT parent_id FROM todos WHERE id = ?`)
      .get(props.parentId) as { parent_id: number | null } | undefined;

    const parentScopeId = parent?.parent_id ?? null;

    const parentScope = getChampionScope(props.db, parentScopeId);

    clearChampionScopeSkips({
      db: props.db,
      parentId: parentScopeId,
      scopeHash: parentScope.scopeHash,
    });
  }
}

export function keepChampion(props: {
  db: Database;
  parentId: number | null;
  scopeHash: string;
  championId: number;
  source: ChampionSource;
}): void {
  writeChampion(props);
}

function writeChampion(props: {
  db: Database;
  parentId: number | null;
  scopeHash: string;
  championId: number;
  source: ChampionSource;
}): void {
  props.db.run(
    `INSERT INTO todo_champions (
       scope_key, parent_id, scope_hash, champion_id, source, updated_at
     ) VALUES (?, ?, ?, ?, ?, strftime('%s', 'now'))
     ON CONFLICT(scope_key) DO UPDATE SET
       parent_id = excluded.parent_id,
       scope_hash = excluded.scope_hash,
       champion_id = excluded.champion_id,
       source = excluded.source,
       updated_at = strftime('%s', 'now')`,
    [
      championScopeKey(props.parentId),
      props.parentId,
      props.scopeHash,
      props.championId,
      props.source,
    ],
  );

  props.db.run(`DELETE FROM todo_champion_skips WHERE scope_key = ?`, [
    championScopeKey(props.parentId),
  ]);
}

export function resetChampionScope(
  db: Database,
  parentId: number | null,
): void {
  db.run(`DELETE FROM todo_champions WHERE scope_key = ?`, [
    championScopeKey(parentId),
  ]);

  db.run(`DELETE FROM todo_champion_skips WHERE scope_key = ?`, [
    championScopeKey(parentId),
  ]);
}
