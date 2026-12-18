import type { SubcommandDefinition } from '@src/system/command-definition';

export const addDefinition = (
  prefix: string,
  alias: string,
): SubcommandDefinition => ({
  name: 'add',
  summary: 'Add a todo, optionally under a parent todo.',
  aliases: [],
  arguments: [
    {
      name: 'text',
      summary: 'Todo text to create.',
      kind: 'string',
      required: true,
      variadic: true,
    },
  ],
  options: [
    {
      name: 'under',
      summary: 'Optional parent todo ID.',
      flag: '--under',
      kind: 'integer',
    },
    {
      name: 'status',
      summary: 'Initial status: pending, in_progress, or done.',
      flag: '--status',
      kind: 'string',
      choices: ['pending', 'in_progress', 'done'],
    },
  ],
  examples: [
    `${prefix}${alias} add buy oat milk`,
    `${prefix}${alias} add draft release notes --under 12`,
    `${prefix}${alias} add write changelog --status in_progress`,
  ],
});
