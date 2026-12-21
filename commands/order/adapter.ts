import type { WebNodeRoot } from '@src/web/ui-schema';

import { getRootOrderSnapshot, reorderRoots } from '../../db/root-order';
import { getChildOrderSnapshot, reorderChildren } from '../../db/sibling-order';
import { getTodo } from '../../db/todos';
import type { TodoCommandAdapterParams } from '../../types/adapter-params';

import { adaptListCommand } from '../list/adapter';

function parseItemIds(raw: unknown): number[] {
  const list = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];

  return list.map((value) => {
    const id = Number(value);

    if (!Number.isInteger(id) || id <= 0) {
      throw new Error(`Invalid todo ID in order: ${String(value)}`);
    }

    return id;
  });
}

function parseOptionalParentId(raw: unknown): number | null {
  if (raw === undefined || raw === null || raw === '') {
    return null;
  }

  const id = Number(raw);

  if (!Number.isInteger(id) || id <= 0) {
    throw new Error(`Invalid parent todo ID: ${String(raw)}`);
  }

  return id;
}

export function adaptOrderCommand(
  params: TodoCommandAdapterParams,
): string | WebNodeRoot {
  const revision =
    typeof params.parsed.options.revision === 'string'
      ? params.parsed.options.revision
      : '';

  const order = parseItemIds(params.parsed.options.items);
  const parentId = parseOptionalParentId(params.parsed.options.parent);

  if (order.length === 0 && !revision) {
    if (parentId === null) {
      const snapshot = getRootOrderSnapshot(params.db);

      return `Active root order: ${snapshot.activeRootIds.join(', ') || 'none'}\nRevision: ${snapshot.orderRevision}`;
    }

    if (!getTodo(params.db, parentId)) {
      return `Parent todo not found: #${parentId}`;
    }

    const snapshot = getChildOrderSnapshot(params.db, parentId);

    const pin =
      snapshot.pinnedId === null
        ? ''
        : ` (winner #${snapshot.pinnedId} pinned)`;

    return `Active child order under #${parentId}: ${snapshot.activeIds.join(', ') || 'none'}${pin}\nRevision: ${snapshot.orderRevision}`;
  }

  if (order.length === 0 || !revision) {
    return 'Supply both --revision and at least one --items ID to reorder.';
  }

  if (parentId !== null) {
    reorderChildren({
      db: params.db,
      parentId,
      order,
      revision,
    });
  } else {
    reorderRoots({
      db: params.db,
      order,
      revision,
    });
  }

  if (params.source === 'web') {
    const listOptions: typeof params.parsed.options = {
      ...params.parsed.options,
    };

    delete listOptions.revision;
    delete listOptions.items;
    delete listOptions.parent;

    const returnRootId = parseOptionalParentId(params.parsed.options.rootId);

    const prioritizingBranch = parseOptionalParentId(
      params.parsed.options.prioritizeBranch,
    );

    delete listOptions.rootId;

    if (prioritizingBranch !== null) {
      // Stay in branch-prioritize mode, restoring the scope the mode was
      // entered from instead of narrowing to the reordered branch.
      listOptions.prioritizeBranch = prioritizingBranch;

      return adaptListCommand({
        ...params,
        parsed: {
          ...params.parsed,
          subcommand: 'list',
          // Explicit null scope: the whole list, independent of shared focus.
          arguments: {
            rootId: returnRootId,
          } as unknown as typeof params.parsed.arguments,
          options: listOptions,
        },
      });
    }

    delete listOptions.prioritizeBranch;

    if (parentId === null) {
      listOptions.prioritize = true;
    }

    return adaptListCommand({
      ...params,
      parsed: {
        ...params.parsed,
        subcommand: 'list',
        arguments: parentId === null ? {} : { rootId: parentId },
        options: listOptions,
      },
    });
  }

  return parentId !== null
    ? 'Updated child todo order.'
    : 'Updated root todo order.';
}
