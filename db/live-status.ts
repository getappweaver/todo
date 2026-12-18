import type { Database } from 'bun:sqlite';

import { publishFragmentInvalidation } from '@src/web/fragment-invalidations';

import type { TodoStatus } from '../types/todos';

export const todoAttachmentScopeRefreshKey = 'todo:attachment-scope';

const transactionChanges = new WeakMap<Database, Set<string>>();

export function publishTodoChange(db: Database, key: string): void {
  if (db.inTransaction) {
    transactionChanges.get(db)?.add(key);
  } else {
    publishFragmentInvalidation(key);
  }
}

/** Buffer scoped invalidations until the review transaction succeeds. */
export function commitTodoReview<T>(db: Database, review: () => T): T {
  const keys = new Set<string>();
  transactionChanges.set(db, keys);

  try {
    const result = db.transaction(review).immediate();

    for (const key of keys) {
      publishFragmentInvalidation(key);
    }

    return result;
  } finally {
    transactionChanges.delete(db);
  }
}

export function todoParentRefreshKey(id: number): string {
  return `todo:parent:${id}`;
}

export function publishTodoAttachmentScopeChange(): void {
  publishFragmentInvalidation(todoAttachmentScopeRefreshKey);
}

export function todoItemRefreshKey(id: number): string {
  return `todo:item:${id}`;
}

/** Refresh key for one root branch's subtree fragment. */
export function todoBranchRefreshKey(rootId: number): string {
  return `todo:branch:${rootId}`;
}

export function isActiveTodoStatus(status: TodoStatus): boolean {
  return status === 'pending' || status === 'in_progress';
}

/** Refresh key for one item's row-summary fragment (status, title, description, tags). */
export function publishTodoItemChange(id: number): void {
  publishFragmentInvalidation(todoItemRefreshKey(id));
}

/** Refresh one root branch (its subtree fragment), not the whole board. */
export function publishTodoBranchChange(rootId: number): void {
  publishFragmentInvalidation(todoBranchRefreshKey(rootId));
}
