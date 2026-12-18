import type { Database } from 'bun:sqlite';

import { getTodoPathFromScopeToLeaf } from '../../db/todos';

import {
  collectLeavesInDFSOrder,
  firstPendingLeafAfterFirst,
  getParentId,
  getRankedSiblings,
} from './db';
import { formatLeafWithAncestorPath } from './renderers/text';

type RankedTodoCommandProps = { args: string[]; db: Database };

export function handleCurrentCommand({
  args,
  db,
}: RankedTodoCommandProps): string {
  const parentId = getParentId(args, db);
  const ranked = getRankedSiblings(db, parentId);
  const leaves = collectLeavesInDFSOrder(db, ranked);

  if (leaves.length === 0) {
    return ranked.length === 0
      ? 'No pending items.'
      : 'No leaf items at this scope — every open item still has open subtasks.';
  }

  const current = leaves[0];
  const path = getTodoPathFromScopeToLeaf(db, current.id, parentId);

  return `Current:\n${formatLeafWithAncestorPath(path)}`;
}

export function handleNextCommand({
  args,
  db,
}: RankedTodoCommandProps): string {
  const parentId = getParentId(args, db);
  const ranked = getRankedSiblings(db, parentId);
  const leaves = collectLeavesInDFSOrder(db, ranked);

  if (leaves.length === 0) {
    return ranked.length === 0
      ? 'No pending items.'
      : 'No leaf items at this scope — every open item still has open subtasks.';
  }

  const next = firstPendingLeafAfterFirst(leaves);

  if (!next) {
    return 'No more pending leaves queued after the current one in this scope.';
  }

  const path = getTodoPathFromScopeToLeaf(db, next.id, parentId);

  return `Next:\n${formatLeafWithAncestorPath(path)}`;
}
