import type { Database } from 'bun:sqlite';

import type { WebNodeRoot } from '@src/web/ui-schema';

import { getDraft } from '../../db/drafts';
import { getTodo } from '../../db/todos';
import { formatDraftDetail } from '../../output/draft/format';

import { todoDraftDecisionActions } from './review-actions';

export function renderDraftResource({
  db,
  alias,
  resourceId,
}: {
  db: Database;
  alias: string;
  resourceId: string;
}) {
  const [rawId] = resourceId.split(':');
  const id = Number(rawId);

  const draft =
    Number.isSafeInteger(id) && String(id) === rawId ? getDraft(db, id) : null;

  const pending =
    draft && resourceId === `${draft.id}:${draft.sessionId}` ? draft : null;

  const view: WebNodeRoot = {
    kind: 'ui',
    version: 1,
    meta: { command: alias, subcommand: 'drafts' },
    tree: pending
      ? {
          type: 'element',
          tag: 'stack',
          children: [
            {
              type: 'element',
              tag: 'text',
              props: { whiteSpace: 'pre-wrap' },
              children: [
                {
                  type: 'text',
                  value: formatDraftDetail({
                    draft: pending,
                    cmd: null,
                    currentTodo:
                      pending.kind === 'create'
                        ? null
                        : getTodo(db, pending.input.id),
                  }),
                },
              ],
            },
            {
              type: 'element',
              tag: 'row',
              children: todoDraftDecisionActions(alias, pending).map(
                (props) => ({
                  type: 'element',
                  tag: 'button',
                  props,
                }),
              ),
            },
          ],
        }
      : { type: 'text', value: 'This draft is no longer pending.' },
  };

  return {
    status: pending ? ('found' as const) : ('not-found' as const),
    view,
  };
}
