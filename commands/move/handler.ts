import type { Database } from 'bun:sqlite';

import { moveSibling } from '../../db/sibling-order';

import { getTodo, moveTodo } from './db';

function parseOptionalInteger(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

export type MoveCommandResult =
  | { type: 'error'; message: string }
  | {
      type: 'success';
      message: string;
      item?: NonNullable<ReturnType<typeof getTodo>>;
    };

export function handleMoveCommand(params: {
  prefix: string;
  alias: string;
  db: Database;
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
}): MoveCommandResult {
  const id = parseOptionalInteger(params.arguments.id);
  const newParentId = parseOptionalInteger(params.options.under);
  const up = params.options.up === true;
  const down = params.options.down === true;

  if (id === null) {
    return {
      type: 'error',
      message: `Usage: ${params.prefix}${params.alias} move <id> [--under <under>] [--up|--down]`,
    };
  }

  if ((up || down) && newParentId !== null) {
    return {
      type: 'error',
      message:
        'Use either --under to change parent or --up/--down to reorder among siblings, not both.',
    };
  }

  if (up && down) {
    return {
      type: 'error',
      message: 'Use only one of --up or --down.',
    };
  }

  if (up || down) {
    const direction = up ? 'up' : 'down';
    const result = moveSibling({ db: params.db, id, direction });

    if (!result.ok) {
      switch (result.reason) {
        case 'not_found':
          return { type: 'error', message: `Todo not found: #${id}` };
        case 'not_active':
          return {
            type: 'error',
            message: `Only active todos can be reordered. #${id} is done.`,
          };
        case 'at_boundary':
          return {
            type: 'success',
            message: `Todo #${id} is already ${direction === 'up' ? 'first' : 'last'} among its active siblings.`,
            item: getTodo(params.db, id) ?? undefined,
          };
        case 'pinned_winner':
          return {
            type: 'error',
            message: `Todo #${id} is the branch winner and stays first among its siblings.`,
          };
        case 'below_winner':
          return {
            type: 'error',
            message: `Cannot move #${id} above branch winner #${result.pinnedId}.`,
          };
      }
    }

    const where =
      result.parentId === null
        ? 'top level'
        : `under #${result.parentId} "${getTodo(params.db, result.parentId)?.todo ?? '?'}"`;

    return {
      type: 'success',
      message: `Moved #${id} ${direction} among active siblings at ${where}.`,
      item: result.todo,
    };
  }

  if (newParentId !== null && newParentId === id) {
    return {
      type: 'error',
      message: `Cannot move #${id} under itself.`,
    };
  }

  const result = moveTodo(params.db, id, newParentId);

  if (!result.ok) {
    switch (result.reason) {
      case 'not_found':
        return { type: 'error', message: `Todo not found: #${id}` };
      case 'parent_not_found':
        return {
          type: 'error',
          message: `Parent todo not found: #${newParentId}`,
        };
      case 'self_parent':
        return { type: 'error', message: `Cannot move #${id} under itself.` };
      case 'cycle':
        return {
          type: 'error',
          message: `Cannot move #${id} under a descendant (would create a cycle).`,
        };
    }
  }

  if (result.unchanged) {
    const parentLabel =
      result.todo.parent_id === null
        ? 'top level'
        : `under #${result.todo.parent_id}`;

    return {
      type: 'success',
      message: `Todo #${id} is already at ${parentLabel}.`,
      item: result.todo,
    };
  }

  const where =
    result.todo.parent_id === null
      ? 'top level'
      : `under #${result.todo.parent_id} "${getTodo(params.db, result.todo.parent_id)?.todo ?? '?'}"`;

  return {
    type: 'success',
    message: `Moved #${id} to ${where}.`,
    item: result.todo,
  };
}
