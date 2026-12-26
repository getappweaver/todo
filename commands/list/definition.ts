import type { SubcommandDefinition } from '@src/system/command-definition';

import {
  formatListStatusFilterChoices,
  LIST_STATUS_FILTER_CHOICES,
} from './status';

export const listDefinition = (
  prefix: string,
  alias: string,
): SubcommandDefinition => ({
  name: 'list',
  webSessionRestore: true,
  summary: 'List todos in the current scope or a selected subtree.',
  aliases: [],
  arguments: [
    {
      name: 'rootId',
      summary: 'Optional subtree root todo ID.',
      kind: 'integer',
    },
  ],
  options: [
    {
      name: 'status',
      summary: `Filter by status: ${formatListStatusFilterChoices()}.`,
      flag: '--status',
      kind: 'string',
      multiple: true,
      choices: [...LIST_STATUS_FILTER_CHOICES],
    },
    {
      name: 'flat',
      summary: 'Render a flat list.',
      flag: '--flat',
      kind: 'boolean',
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
    {
      name: 'prioritize',
      summary: 'Render root items with drag handles for reordering.',
      flag: '--prioritize',
      kind: 'boolean',
    },
    {
      name: 'prioritizeBranch',
      summary:
        'Render this branch with drag handles and move buttons for its active children. The branch winner stays first.',
      flag: '--prioritize-branch',
      kind: 'integer',
    },
  ],
  examples: [
    `${prefix}${alias} list`,
    `${prefix}${alias} list --status in_progress`,
    `${prefix}${alias} list --status pending --status done`,
    `${prefix}${alias} list 12 --status done --flat`,
    `${prefix}${alias} list --champion --flat`,
    `${prefix}${alias} list --has-attachment`,
  ],
  webWidget: {
    placement: 'header',
    surface: 'timeline_singleton',
    label: 'Todo',
    modalTitle: 'Todo list',
    icon: '/plugins/todo/commands/list/renderers/list.svg',
    order: 20,
  },
});
