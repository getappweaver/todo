import type { Database } from 'bun:sqlite';

import { ResourceViewV1 } from '@src/capabilities/resource-view.v1';
import type { PluginSessionDirectory } from '@src/core/plugin';
import type { WebAction, WebNode, WebNodeRoot } from '@src/web/ui-schema';

import { getTodoAttachment } from './db/attachments';
import {
  listTodoDraftActions,
  todoResourceProviderId,
} from './draft-notifications';

type TodoAttentionProps = {
  db: Database;
  id: number;
  sessions: PluginSessionDirectory | undefined;
};

export function readTodoAttention({ db, id, sessions }: TodoAttentionProps) {
  const attachment = getTodoAttachment(db, id);

  const questions = attachment
    ? sessions?.pendingQuestions?.(attachment.sessionId)
    : undefined;

  const entries = (questions?.actions ?? []).map(({ label, address }) => ({
    label,
    action: resourceAction(address.providerId, {
      resourceType: address.resourceType,
      resourceId: address.resourceId,
      modalTitle: 'Agent question',
    }),
  }));

  entries.push(...listTodoDraftActions(db, id));

  return { refreshKey: questions?.refreshKey, entries };
}

type AttentionResource = {
  resourceType: string;
  resourceId: string;
  modalTitle: string;
};

function resourceAction(
  providerId: string,
  { resourceType, resourceId, modalTitle }: AttentionResource,
): WebAction {
  return {
    type: 'capability',
    operation: ResourceViewV1.operations.open.id,
    consumerAlias: 'core:search',
    providerId,
    input: { resourceType, resourceId },
    selection: 'auto',
    surface: 'modal',
    modalTitle,
  };
}

type TodoAttention = ReturnType<typeof readTodoAttention>;

export function renderTodoAttentionBell(
  attention: TodoAttention,
  id: number,
): WebNode[] {
  const count = attention.entries.length;

  if (count === 0) {
    return [];
  }

  return [
    {
      type: 'element',
      tag: 'button',
      props: {
        label: count > 1 ? `🔔 ${count}` : '🔔',
        ariaLabel: `${count} pending ${count === 1 ? 'action' : 'actions'} for Todo #${id}`,
        title: 'Open pending actions',
        className: 'todo-details-trigger',
        action:
          count === 1
            ? attention.entries[0]!.action
            : resourceAction(todoResourceProviderId, {
                resourceType: 'attention',
                resourceId: String(id),
                modalTitle: `Pending actions for Todo #${id}`,
              }),
      },
    },
  ];
}

export function renderTodoAttentionResource(
  props: TodoAttentionProps,
): WebNodeRoot {
  const { entries } = readTodoAttention(props);

  const questionCount = entries.filter(
    ({ label }) => label === 'Open question',
  ).length;

  let questionIndex = 0;

  return {
    kind: 'ui',
    version: 1,
    meta: { command: 'todo', subcommand: 'attention' },
    tree: {
      type: 'element',
      tag: 'stack',
      props: { gap: 'xs' },
      children: entries.length
        ? entries.map(({ label, action }) => ({
            type: 'element',
            tag: 'button',
            props: {
              label:
                questionCount > 1 && label === 'Open question'
                  ? `${label} ${++questionIndex}`
                  : label,
              action,
            },
          }))
        : [{ type: 'text', value: 'Nothing is waiting for your attention.' }],
    },
  };
}
