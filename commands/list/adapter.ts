import type { WebNodeRoot } from '@src/web/ui-schema';

import { readTodoAttention } from '../../attention';
import {
  getTodoAttachment,
  getTodoAttachmentsBySession,
  isTodoInAttachedSubtree,
} from '../../db/attachments';
import { getTodo } from '../../db/todos';
import { readTodoDraftAction } from '../../draft-notifications';
import { getTodoAiSettings } from '../../settings';
import type { TodoCommandAdapterParams } from '../../types/adapter-params';

import { getChampionScope } from '../duel/db';

import { handleListCommand, type ListCommandResult } from './handler';
import { renderListText } from './renderers/text';
import { renderListWeb } from './renderers/web';
import { createListRepresentation } from './representation/builder';

function isSessionOpenForTodo(
  params: TodoCommandAdapterParams,
  todoId: number,
): boolean {
  const attachment = getTodoAttachment(params.db, todoId);

  return attachment !== null && attachment.sessionId === params.sessionId;
}

type ListRepresentationInvocation = {
  alias: string;
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
};

function listRepresentation(
  invocation: ListRepresentationInvocation,
  result: Exclude<ListCommandResult, { type: 'error' }>,
) {
  const data = result.type === 'success' ? result : null;

  return createListRepresentation({
    command: invocation.alias,
    subcommand: 'list',
    scope: result.scope,
    view: result.view,
    showDescriptions: result.showDescriptions,
    listInvocation: {
      arguments: { ...invocation.arguments },
      options: { ...invocation.options },
    },
    priorityPrompt: data?.priorityPrompt ?? null,
    prioritizing: data?.prioritizing ?? false,
    orderRevision: data?.orderRevision ?? '',
    activeRootIds: data?.activeRootIds ?? [],
    prioritizingBranchId: data?.prioritizingBranchId ?? null,
    branchOrderRevision: data?.branchOrderRevision ?? '',
    branchActiveChildIds: data?.branchActiveChildIds ?? [],
    branchPinnedId: data?.branchPinnedId ?? null,
    items: data?.items ?? [],
  });
}

export function adaptListCommand(
  params: TodoCommandAdapterParams,
): string | WebNodeRoot {
  const payload = params.jsonPayload as
    | {
        arguments?: Record<string, unknown>;
      }
    | null
    | undefined;

  // The CLI token bridge omits null. In a web invocation, an explicit null
  // means the entire list, independent of the shared CLI focus.
  const web = params.source === 'web';

  const attachedTodoIds =
    web && params.sessionId
      ? getTodoAttachmentsBySession(params.db, params.sessionId).map(
          ({ todoId }) => todoId,
        )
      : [];

  let listArguments: Record<string, unknown> =
    web && payload?.arguments?.rootId === null
      ? { ...params.parsed.arguments, rootId: null }
      : params.parsed.arguments;

  const listOptions = params.parsed.options;

  const readList = () =>
    handleListCommand({
      prefix: params.prefix,
      alias: params.alias,
      db: params.db,
      arguments: listArguments,
      options: listOptions,
    });

  let result = readList();
  let scopeNotice: string | undefined;

  if (web && result.type === 'error' && result.missingScope) {
    scopeNotice = `${result.message}. Showing the whole list.`;
    listArguments = { ...listArguments, rootId: null };
    result = readList();
  }

  if (result.type === 'error') {
    return result.message;
  }

  if (result.type === 'empty' && !web) {
    return result.message;
  }

  if (web) {
    listArguments = { ...listArguments, rootId: result.scope?.rootId ?? null };
  }

  const represent = (data: Exclude<ListCommandResult, { type: 'error' }>) =>
    listRepresentation(
      {
        alias: params.alias,
        arguments: listArguments,
        options: listOptions,
      },
      data,
    );

  const representation = represent(result);

  if (web) {
    const aiSettings = getTodoAiSettings(params.db);

    return renderListWeb(representation, {
      prefix: params.prefix,
      allowFragments: true,
      scopeNotice,
      attachedTodoIds,
      readChampionScope: (parentId) => getChampionScope(params.db, parentId),
      readList: () => {
        const latest = readList();

        if (latest.type === 'error') {
          throw new Error(latest.message);
        }

        return represent(latest);
      },
      hasDirectAttachment: (id) => getTodoAttachment(params.db, id) !== null,
      isSessionOpen: (id) => isSessionOpenForTodo(params, id),
      readStatus: (id) => getTodo(params.db, id)?.status ?? null,
      readItem: (id) => {
        const latest = readList();

        if (latest.type === 'error') {
          return null;
        }

        return (
          represent(latest).data.items.find((item) => item.id === id) ?? null
        );
      },
      hasLiveStatus: (id) => isTodoInAttachedSubtree(params.db, id),
      readDraftAction: (id) => readTodoDraftAction(params.db, id),
      readAttention: (id) =>
        readTodoAttention({ db: params.db, id, sessions: params.sessions }),
      aiSettings,
      agentDefaults: params.agent.getDefaults(),
      effectiveModel: params.agent.getEffectiveModel({
        backend: aiSettings.backend,
        model: aiSettings.model,
        workspaceTarget: null,
      }),
    });
  }

  return renderListText(representation, { prefix: params.prefix });
}
