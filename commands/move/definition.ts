import type { SubcommandDefinition } from '@src/system/command-definition';

export const moveDefinition = (
  prefix: string,
  alias: string,
): SubcommandDefinition => ({
  name: 'move',
  summary:
    'Move a todo under a new parent, to the top level, or up/down among active siblings.',
  aliases: [],
  arguments: [
    {
      name: 'id',
      summary: 'Todo ID to move.',
      kind: 'integer',
      required: true,
    },
  ],
  options: [
    {
      name: 'under',
      summary: 'Optional parent todo ID. Omit for top level.',
      flag: '--under',
      kind: 'integer',
    },
    {
      name: 'up',
      summary:
        'Move one step up among active siblings. The branch winner stays first.',
      flag: '--up',
      kind: 'boolean',
    },
    {
      name: 'down',
      summary:
        'Move one step down among active siblings. The branch winner stays first.',
      flag: '--down',
      kind: 'boolean',
    },
  ],
  examples: [
    `${prefix}${alias} move 42`,
    `${prefix}${alias} move 42 --under 7`,
    `${prefix}${alias} move 42 --up`,
    `${prefix}${alias} move 42 --down`,
  ],
});
