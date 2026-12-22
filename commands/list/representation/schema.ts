import { z } from 'zod';

import { createRepresentationSchema } from '@src/system/representation';

export const ListStatusSchema = z.enum(['pending', 'in_progress', 'done']);

export const ListItemSchema = z.object({
  id: z.number().int().positive(),
  parentId: z.number().int().positive().nullable(),
  text: z.string().min(1),
  status: ListStatusSchema,
  branchActivity: z.enum(['pending', 'in_progress']).nullable().optional(),
  description: z.string().nullable(),
  depth: z.number().int().nonnegative(),
  isChampion: z.boolean().default(false),
  isPriorityWinner: z.boolean().default(false),
});

export const ListScopeSchema = z.object({
  rootId: z.number().int().positive(),
  rootTitle: z.string().min(1),
});

export const ListPriorityPromptSchema = z.object({
  parentId: z.number().int().positive().nullable(),
  parentTitle: z.string().min(1),
  championId: z.number().int().positive(),
  championTitle: z.string().min(1),
  championPath: z.array(z.string().min(1)),
  scopeHash: z.string().min(1),
});

export const ListDataSchema = z.object({
  scope: ListScopeSchema.nullable(),
  view: z.enum(['tree', 'flat']),
  showDescriptions: z.boolean().optional().default(false),
  /** Echo of list invocation so web actions can re-run the same `list` after mutations. */
  listInvocation: z.object({
    arguments: z.record(z.string(), z.unknown()),
    options: z.record(z.string(), z.unknown()),
  }),
  priorityPrompt: ListPriorityPromptSchema.nullable().default(null),
  prioritizing: z.boolean().default(false),
  orderRevision: z.string().default(''),
  activeRootIds: z.array(z.number().int().positive()).default([]),
  /** Branch whose active children are being reordered in-place, if any. */
  prioritizingBranchId: z.number().int().positive().nullable().default(null),
  /** Child-order revision for `prioritizingBranchId` ('' when not prioritizing a branch). */
  branchOrderRevision: z.string().default(''),
  /** Active child IDs of the prioritized branch in displayed order (winner first). */
  branchActiveChildIds: z.array(z.number().int().positive()).default([]),
  /** Stored branch winner pinned first; excluded from reordering. */
  branchPinnedId: z.number().int().positive().nullable().default(null),
  items: z.array(ListItemSchema),
});

export const ListRepresentationSchema = createRepresentationSchema(
  ListDataSchema,
).extend({
  kind: z.literal('list'),
});

export type ListItem = z.infer<typeof ListItemSchema>;
export type ListPriorityPrompt = z.infer<typeof ListPriorityPromptSchema>;
export type ListScope = z.infer<typeof ListScopeSchema>;
export type ListRepresentation = z.infer<typeof ListRepresentationSchema>;
