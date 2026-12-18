import type { SubcommandDefinition } from '@src/system/command-definition';

export const duelDefinition = (
  prefix: string,
  alias: string,
): SubcommandDefinition => ({
  name: 'pick',
  summary: 'Pick a branch winner in the web UI.',
  aliases: [],
  arguments: [
    {
      name: 'parentId',
      summary: 'Optional scope root todo ID.',
      kind: 'integer',
    },
    {
      name: 'duelArgs',
      summary: 'Internal web pick action tokens.',
      kind: 'string',
      variadic: true,
    },
  ],
  options: [],
  examples: [`${prefix}${alias} pick`, `${prefix}${alias} pick 12`],
});
