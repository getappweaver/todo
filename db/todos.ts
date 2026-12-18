import type { Database } from 'bun:sqlite';

import type { CreateTodoDraft } from '../types/drafts';
import type { CreateTodoInput, Todo, UpdateTodoInput } from '../types/todos';

import {
  detachTodoSession,
  getTodoAttachment,
  isTodoInAttachedSubtree,
} from './attachments';
import {
  isActiveTodoStatus,
  publishTodoBranchChange,
  publishTodoChange,
  todoAttachmentScopeRefreshKey,
  todoBranchRefreshKey,
  todoItemRefreshKey,
  todoParentRefreshKey,
} from './live-status';
import { getRootOrderSnapshot } from './root-order';
import { rowToTodo } from './todo-row';

function branchRootId(db: Database, id: number): number {
  let current = getTodo(db, id);

  while (current?.parent_id != null) {
    const parent = getTodo(db, current.parent_id);

    if (!parent) {
      break;
    }

    current = parent;
  }

  return current?.id ?? id;
}

const TODO_SETTINGS_FOCUS_KEY = 'focus_id';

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

function listTodosDepthFirstOrdered(db: Database): Todo[] {
  const rows = db
    .prepare(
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
      FROM todos t`,
    )
    .all() as Record<string, unknown>[];

  const allTodos: Todo[] = rows.map((row) => rowToTodo(row));

  const byParent = new Map<number | null, Todo[]>();

  for (const todo of allTodos) {
    const key = todo.parent_id ?? null;

    if (!byParent.has(key)) {
      byParent.set(key, []);
    }

    byParent.get(key)!.push(todo);
  }

  const rootOrder = getRootOrderSnapshot(db).rootIds;
  const rootRank = new Map(rootOrder.map((id, index) => [id, index]));

  const championRows = db
    .prepare(
      'SELECT parent_id, champion_id FROM todo_champions WHERE parent_id IS NOT NULL',
    )
    .all() as { parent_id: number; champion_id: number }[];

  const branchWinners = new Map(
    championRows.map((row) => [Number(row.parent_id), Number(row.champion_id)]),
  );

  for (const [parentId, items] of byParent.entries()) {
    if (parentId === null) {
      items.sort((a, b) => {
        const ra = rootRank.get(a.id) ?? Number.MAX_SAFE_INTEGER;
        const rb = rootRank.get(b.id) ?? Number.MAX_SAFE_INTEGER;

        return ra !== rb ? ra - rb : compareSortOrder(a, b);
      });
    } else {
      items.sort(compareSortOrder);

      const winnerId = branchWinners.get(parentId);

      if (winnerId !== undefined) {
        const winnerIndex = items.findIndex((item) => item.id === winnerId);

        if (winnerIndex > 0 && items[winnerIndex].status !== 'done') {
          const [winner] = items.splice(winnerIndex, 1);
          items.unshift(winner);
        }
      }
    }
  }

  const out: Todo[] = [];

  function walk(parentId: number | null): void {
    const children = byParent.get(parentId) ?? [];

    for (const todo of children) {
      out.push(todo);
      walk(todo.id);
    }
  }

  walk(null);

  return out;
}

export function getTodo(db: Database, id: number): Todo | null {
  const row = db.prepare('SELECT * FROM todos WHERE id = ?').get(id) as
    Record<string, unknown> | undefined;

  return row ? rowToTodo(row) : null;
}

export function getTodoPathFromScopeToLeaf(
  db: Database,
  leafId: number,
  scopeParentId: number | null,
): Todo[] {
  const up: Todo[] = [];
  let current: number | null = leafId;

  while (current !== null) {
    const todo = getTodo(db, current);

    if (!todo) {
      break;
    }

    up.push(todo);

    if (todo.parent_id === scopeParentId) {
      break;
    }

    current = todo.parent_id;
  }

  up.reverse();

  if (scopeParentId !== null) {
    const scopeNode = getTodo(db, scopeParentId);

    if (scopeNode) {
      return [scopeNode, ...up];
    }
  }

  return up;
}

export function createTodo(
  db: Database,
  input: CreateTodoInput,
  source?: string,
): Todo {
  const now = Date.now();
  const status = input.status ?? 'pending';

  const info = db
    .query(
      `INSERT INTO todos (parent_id, todo, status, description, tags, source, created_at, completed_at)
     VALUES ($parentId, $todo, $status, $description, $tags, $source, $createdAt, $completedAt)`,
    )
    .run({
      parentId: input.parent_id ?? null,
      todo: input.todo,
      status,
      description: input.description ?? null,
      tags: input.tags ? JSON.stringify(input.tags) : null,
      source: source ?? null,
      createdAt: now,
      completedAt: status === 'done' ? now : null,
    });

  const created = getTodo(db, Number(info.lastInsertRowid))!;

  if (created.parent_id !== null) {
    publishTodoChange(db, todoParentRefreshKey(created.parent_id));
  } else if (isTodoInAttachedSubtree(db, created.id)) {
    publishTodoChange(db, todoBranchRefreshKey(created.id));
  }

  return created;
}

export function createTodosFromDraftTree(
  db: Database,
  draft: CreateTodoDraft,
  source?: string,
): Todo[] {
  const created: Todo[] = [];

  function walk(node: CreateTodoDraft, parentId: number | null): void {
    const todo = createTodo(
      db,
      {
        todo: node.todo,
        parent_id: parentId,
        description: node.description ?? null,
        tags: node.tags ?? null,
      },
      source,
    );

    created.push(todo);

    for (const child of node.children ?? []) {
      walk(child, todo.id);
    }
  }

  walk(draft, draft.parent_id ?? null);

  return created;
}

function detachAttachmentOnDone(db: Database, id: number): void {
  const attachment = getTodoAttachment(db, id);

  if (!attachment) {
    return;
  }

  detachTodoSession(db, attachment);

  publishTodoChange(db, todoAttachmentScopeRefreshKey);
}

function todoInputChangesOtherFields(
  input: UpdateTodoInput,
  existing: Todo,
): boolean {
  return (
    (input.todo !== undefined && input.todo !== existing.todo) ||
    (input.description !== undefined &&
      (input.description ?? null) !== (existing.description ?? null)) ||
    (input.tags !== undefined &&
      JSON.stringify(input.tags ?? null) !==
        JSON.stringify(existing.tags ?? null))
  );
}

export function updateTodo(db: Database, input: UpdateTodoInput): Todo | null {
  const existing = getTodo(db, input.id);

  if (!existing) {
    return null;
  }

  const now = Date.now();

  const completedAt =
    input.status === 'done' && existing.status !== 'done'
      ? now
      : existing.completed_at;

  db.query(
    `UPDATE todos SET
      todo         = $todo,
      status       = $status,
      description  = $description,
      tags         = $tags,
      updated_at   = $updatedAt,
      completed_at = $completedAt
     WHERE id = $id`,
  ).run({
    todo: input.todo ?? existing.todo,
    status: input.status ?? existing.status,
    description:
      input.description !== undefined
        ? input.description
        : (existing.description ?? null),
    tags:
      input.tags !== undefined
        ? input.tags
          ? JSON.stringify(input.tags)
          : null
        : existing.tags
          ? JSON.stringify(existing.tags)
          : null,
    updatedAt: now,
    completedAt,
    id: input.id,
  });

  const updated = getTodo(db, input.id);

  if (updated && isTodoInAttachedSubtree(db, input.id)) {
    const statusChanged =
      input.status !== undefined && input.status !== existing.status;

    const otherFieldsChanged = todoInputChangesOtherFields(input, existing);

    if (statusChanged || otherFieldsChanged) {
      publishTodoChange(db, todoItemRefreshKey(input.id));
    }

    // Crossing the active boundary changes sibling ranking/champion scope
    // (and may surface the winner picker), which renders in the branch.
    if (
      statusChanged &&
      isActiveTodoStatus(existing.status) !== isActiveTodoStatus(updated.status)
    ) {
      publishTodoChange(db, todoBranchRefreshKey(branchRootId(db, input.id)));
    }
  }

  if (updated && existing.status !== 'done' && updated.status === 'done') {
    detachAttachmentOnDone(db, input.id);
  }

  return updated;
}

export type MoveTodoResult =
  | { ok: true; todo: Todo; unchanged: boolean }
  | {
      ok: false;
      reason: 'not_found' | 'parent_not_found' | 'self_parent' | 'cycle';
    };

export function moveTodo(
  db: Database,
  id: number,
  newParentId: number | null,
): MoveTodoResult {
  const todo = getTodo(db, id);

  if (!todo) {
    return { ok: false, reason: 'not_found' };
  }

  const currentParent = todo.parent_id ?? null;
  const nextParent = newParentId ?? null;

  if (currentParent === nextParent) {
    return { ok: true, todo, unchanged: true };
  }

  if (newParentId !== null) {
    if (newParentId === id) {
      return { ok: false, reason: 'self_parent' };
    }

    const parent = getTodo(db, newParentId);

    if (!parent) {
      return { ok: false, reason: 'parent_not_found' };
    }

    if (getSubtreeTodoIds(db, id).has(newParentId)) {
      return { ok: false, reason: 'cycle' };
    }
  }

  const now = Date.now();

  const maxSortRow =
    newParentId === null
      ? (db
          .prepare(
            `SELECT COALESCE(MAX(sort_order), -1) AS m FROM todos WHERE parent_id IS NULL AND id != ?`,
          )
          .get(id) as { m: number } | undefined)
      : (db
          .prepare(
            `SELECT COALESCE(MAX(sort_order), -1) AS m FROM todos WHERE parent_id = ? AND id != ?`,
          )
          .get(newParentId, id) as { m: number } | undefined);

  const wasAttached = isTodoInAttachedSubtree(db, id);
  const oldBranchRootId = branchRootId(db, id);

  db.query(
    `UPDATE todos SET parent_id = $parentId, sort_order = $sortOrder, updated_at = $updatedAt WHERE id = $id`,
  ).run({
    parentId: newParentId,
    sortOrder: (maxSortRow?.m ?? -1) + 1,
    updatedAt: now,
    id,
  });

  const updated = getTodo(db, id);

  if (!updated) {
    return { ok: false, reason: 'not_found' };
  }

  if (currentParent !== null) {
    publishTodoChange(db, todoParentRefreshKey(currentParent));
  }

  if (nextParent !== null) {
    publishTodoChange(db, todoParentRefreshKey(nextParent));
  }

  if (!db.inTransaction) {
    const nowAttached = isTodoInAttachedSubtree(db, id);

    if (wasAttached) {
      publishTodoBranchChange(oldBranchRootId);
    }

    if (nowAttached) {
      const newBranchRootId = branchRootId(db, id);

      if (newBranchRootId !== oldBranchRootId) {
        publishTodoBranchChange(newBranchRootId);
      }
    }

    if (wasAttached !== nowAttached) {
      publishTodoChange(db, todoAttachmentScopeRefreshKey);
    }
  }

  return { ok: true, todo: updated, unchanged: false };
}

export function doneTodo(db: Database, id: number, cascade = true): boolean {
  if (!getTodo(db, id)) {
    return false;
  }

  const now = Date.now();

  if (cascade) {
    db.query(
      `WITH RECURSIVE descendants(id) AS (
        SELECT id FROM todos WHERE id = $id
        UNION ALL
        SELECT t.id FROM todos t JOIN descendants d ON t.parent_id = d.id
      )
      UPDATE todos SET status = 'done', completed_at = $completedAt, updated_at = $updatedAt
      WHERE id IN (SELECT id FROM descendants)`,
    ).run({
      completedAt: now,
      updatedAt: now,
      id,
    });
  } else {
    db.query(
      `UPDATE todos SET status = 'done', completed_at = $completedAt, updated_at = $updatedAt WHERE id = $id`,
    ).run({
      completedAt: now,
      updatedAt: now,
      id,
    });
  }

  if (!db.inTransaction && isTodoInAttachedSubtree(db, id)) {
    publishTodoBranchChange(branchRootId(db, id));
  }

  detachAttachmentOnDone(db, id);

  return true;
}

export function deleteTodo(db: Database, id: number): boolean {
  const parentId = getTodo(db, id)?.parent_id ?? null;

  const removesAttachment = [...getSubtreeTodoIds(db, id)].some(
    (todoId) => getTodoAttachment(db, todoId) !== null,
  );

  const inAttachedSubtree = isTodoInAttachedSubtree(db, id);
  const branchRoot = inAttachedSubtree ? branchRootId(db, id) : null;

  const info = db.prepare('DELETE FROM todos WHERE id = ?').run(id);

  if (info.changes > 0) {
    if (parentId !== null) {
      publishTodoChange(db, todoParentRefreshKey(parentId));
    } else if (branchRoot !== null) {
      publishTodoChange(db, todoBranchRefreshKey(branchRoot));
    }

    if (removesAttachment) {
      publishTodoChange(db, todoAttachmentScopeRefreshKey);
    }
  }

  return info.changes > 0;
}

export function getFocusId(db: Database): number | null {
  const row = db
    .prepare(`SELECT value FROM todo_settings WHERE key = ?`)
    .get(TODO_SETTINGS_FOCUS_KEY) as { value: string } | undefined;

  if (!row) {
    return null;
  }

  const parsed = parseInt(String(row.value), 10);

  return Number.isNaN(parsed) ? null : parsed;
}

export function setFocusId(db: Database, id: number): void {
  db.run(
    `INSERT INTO todo_settings (key, value) VALUES (?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
    [TODO_SETTINGS_FOCUS_KEY, String(id)],
  );
}

export function getSubtreeTodoIds(db: Database, rootId: number): Set<number> {
  const rows = db
    .prepare(
      `WITH RECURSIVE sub(id) AS (
        SELECT id FROM todos WHERE id = ?
        UNION ALL
        SELECT t.id FROM todos t JOIN sub ON t.parent_id = sub.id
      )
      SELECT id FROM sub`,
    )
    .all(rootId) as { id: number }[];

  return new Set(rows.map((row) => row.id));
}

export function listTodos(db: Database): Todo[] {
  return listTodosDepthFirstOrdered(db);
}

export function listTodosInSubtree(db: Database, rootId: number): Todo[] {
  const ids = getSubtreeTodoIds(db, rootId);

  return listTodos(db).filter((todo) => ids.has(todo.id));
}
