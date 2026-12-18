import type { SubcommandDefinition } from '@src/system/command-definition';

export const declineDefinition = (
  prefix: string,
  alias: string,
): SubcommandDefinition => ({
  name: 'decline',
  summary: 'Discard a pending draft.',
  aliases: [],
  arguments: [
    {
      name: 'id',
      summary: 'Draft ID to discard.',
      kind: 'integer',
      required: true,
    },
  ],
  options: [
    {
      name: 'draft_ref',
      flag: '--draft-ref',
      kind: 'string',
      summary: 'Expected draft instance.',
    },
  ],
  examples: [`${prefix}${alias} decline 7`],
});
