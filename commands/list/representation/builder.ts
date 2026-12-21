import type { z } from 'zod';

import { ListItemSchema, type ListRepresentation } from './schema';

export function createListRepresentation(params: {
  command: string;
  subcommand: string;
  scope: { rootId: number; rootTitle: string } | null;
  view: 'tree' | 'flat';
  showDescriptions: boolean;
  listInvocation: {
    arguments: Record<string, unknown>;
    options: Record<string, unknown>;
  };
  priorityPrompt: ListRepresentation['data']['priorityPrompt'];
  prioritizing: boolean;
  orderRevision: string;
  activeRootIds: number[];
  prioritizingBranchId: number | null;
  branchOrderRevision: string;
  branchActiveChildIds: number[];
  branchPinnedId: number | null;
  items: z.input<typeof ListItemSchema>[];
}): ListRepresentation {
  return {
    kind: 'list',
    version: 1,
    meta: {
      command: params.command,
      subcommand: params.subcommand,
    },
    data: {
      scope: params.scope,
      view: params.view,
      showDescriptions: params.showDescriptions,
      listInvocation: params.listInvocation,
      priorityPrompt: params.priorityPrompt,
      prioritizing: params.prioritizing,
      orderRevision: params.orderRevision,
      activeRootIds: params.activeRootIds,
      prioritizingBranchId: params.prioritizingBranchId,
      branchOrderRevision: params.branchOrderRevision,
      branchActiveChildIds: params.branchActiveChildIds,
      branchPinnedId: params.branchPinnedId,
      items: params.items.map((item) => ListItemSchema.parse(item)),
    },
  };
}
