import type { WebAction } from '@src/web/ui-schema';

export function todoDraftDecisionActions(
  alias: string,
  draft: { id: number; sessionId: string },
): Array<{ label: string; action: WebAction }> {
  return (['accept', 'decline'] as const).map((verb) => ({
    label: verb === 'accept' ? 'Accept' : 'Reject',
    action: {
      type: 'command',
      command: alias,
      subcommand: verb,
      arguments:
        verb === 'accept' ? { target: String(draft.id) } : { id: draft.id },
      options: { draft_ref: draft.sessionId },
      surface: 'modal',
      modalTitle: `Todo draft #${draft.id}`,
      recordInTimeline: false,
    },
  }));
}
