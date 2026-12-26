import type { SubcommandDefinition } from '@src/system/command-definition';

import {
  formatListStatusFilterChoices,
  LIST_STATUS_FILTER_CHOICES,
} from '../list/status';

export const orderDefinition = (
  prefix: string,
  alias: string,
): SubcommandDefinition => ({
  name: 'order',
  summary:
    'Reorder active root todos, or active children of a parent with --parent.',
  aliases: [],
  arguments: [],
  options: [
    {
      name: 'parent',
      summary:
        'Parent todo ID whose active children to reorder. Omit for root todos.',
      flag: '--parent',
      kind: 'integer',
    },
    {
      name: 'revision',
      summary: 'Reviewed order revision (root order or child order snapshot).',
      flag: '--revision',
      kind: 'string',
    },
    {
      name: 'items',
      summary:
        'Active todo IDs in desired order (repeat). For children, the branch winner stays first.',
      flag: '--items',
      kind: 'string',
      multiple: true,
    },
    {
      name: 'rootId',
      summary:
        'List scope to restore after a web reorder. Omit to restore the whole list.',
      flag: '--root-id',
      kind: 'integer',
    },
    {
      name: 'prioritizeBranch',
      summary:
        'Branch to keep prioritizing after a web reorder (web return only).',
      flag: '--prioritize-branch',
      kind: 'integer',
    },
    {
      name: 'status',
      summary: `Filter by status: ${formatListStatusFilterChoices()}.`,
      flag: '--status',
      kind: 'string',
      multiple: true,
      choices: [...LIST_STATUS_FILTER_CHOICES],
    },
    {
      name: 'champion',
      summary: 'Show only branch champions and the priority winner.',
      flag: '--champion',
      kind: 'boolean',
    },
    {
      name: 'hasAttachment',
      summary: 'Show only todos with a session attachment.',
      flag: '--has-attachment',
      kind: 'boolean',
    },
    {
      name: 'desc',
      summary: 'Include descriptions.',
      flag: '--desc',
      kind: 'boolean',
    },
    {
      name: 'level',
      summary: 'Limit output to a tree depth.',
      flag: '--level',
      kind: 'integer',
    },
  ],
  examples: [
    `${prefix}${alias} order --parent 44`,
    `${prefix}${alias} order --revision <rev> --items 3 --items 1 --items 2`,
    `${prefix}${alias} order --parent 44 --revision <rev> --items 9 --items 7 --items 8`,
  ],
});
