import type { Database } from 'bun:sqlite';

import type { NotificationPublisher } from '@src/core/notifications';
import type {
  PluginIdentity,
  PluginAgentService,
  PluginSessionDirectory,
  PluginSessionLauncher,
  PromptFn,
  SendReplyFn,
} from '@src/core/plugin';
import type { MessageSource } from '@src/messaging';
import { parseCliInput } from '@src/system/parser-cli';
import type { WebNodeRoot } from '@src/web/ui-schema';

import { adaptAcceptCommand } from './commands/accept/adapter';
import { adaptAddCommand } from './commands/add/adapter';
import { adaptAiCommand } from './commands/ai/adapter';
import { adaptAssignmentCommand } from './commands/assignment';
import { adaptCurrentCommand } from './commands/current/adapter';
import { adaptDeclineCommand } from './commands/decline/adapter';
import { adaptDeleteCommand } from './commands/delete/adapter';
import { adaptDoneCommand } from './commands/done/adapter';
import { adaptDraftsCommand } from './commands/drafts/adapter';
import { adaptDuelCommand } from './commands/duel/adapter';
import { adaptFocusCommand } from './commands/focus/adapter';
import { adaptHelpCommand } from './commands/help/adapter';
import { adaptListCommand } from './commands/list/adapter';
import { adaptMoveCommand } from './commands/move/adapter';
import { adaptNextCommand } from './commands/next/adapter';
import { adaptOrderCommand } from './commands/order/adapter';
import { adaptReviseCommand } from './commands/revise/adapter';
import { adaptSettingsCommand } from './commands/settings/adapter';
import { adaptShowCommand } from './commands/show/adapter';
import { adaptStartCommand } from './commands/start/adapter';
import { adaptUnfocusCommand } from './commands/unfocus/adapter';
import { adaptUpdateCommand } from './commands/update/adapter';
import { getDraft } from './db/drafts';
import { commitTodoReview } from './db/live-status';
import { commandDefinition } from './definition';
import { closeResolvedDraftNotices } from './draft-notifications';
import type { TodoCommandAdapterParams } from './types/adapter-params';

type TodoSubcommand =
  | 'help'
  | 'ai'
  | 'settings'
  | 'add'
  | 'assignment'
  | 'drafts'
  | 'accept'
  | 'revise'
  | 'decline'
  | 'pick'
  | 'focus'
  | 'unfocus'
  | 'current'
  | 'next'
  | 'list'
  | 'order'
  | 'move'
  | 'done'
  | 'delete'
  | 'show'
  | 'start'
  | 'update';

type MaybePromise<T> = T | Promise<T>;

type TodoCommandAdapter = (
  params: TodoCommandAdapterParams,
) => MaybePromise<string | WebNodeRoot>;

const normalizedDefinitions = new Map<
  string,
  ReturnType<typeof commandDefinition>
>();

const subcommandAdapters: Record<TodoSubcommand, TodoCommandAdapter> = {
  help: adaptHelpCommand,
  ai: adaptAiCommand,
  settings: adaptSettingsCommand,
  add: adaptAddCommand,
  assignment: adaptAssignmentCommand,
  drafts: adaptDraftsCommand,
  accept: adaptAcceptCommand,
  revise: adaptReviseCommand,
  decline: adaptDeclineCommand,
  pick: adaptDuelCommand,
  focus: adaptFocusCommand,
  unfocus: adaptUnfocusCommand,
  current: adaptCurrentCommand,
  next: adaptNextCommand,
  list: adaptListCommand,
  order: adaptOrderCommand,
  move: adaptMoveCommand,
  done: adaptDoneCommand,
  delete: adaptDeleteCommand,
  show: adaptShowCommand,
  start: adaptStartCommand,
  update: adaptUpdateCommand,
};

function getDefinitionKey(prefix: string, alias: string): string {
  return `${prefix}:${alias}`;
}

function getNormalizedDefinition(prefix: string, alias: string) {
  const key = getDefinitionKey(prefix, alias);
  const cached = normalizedDefinitions.get(key);

  if (cached) {
    return cached;
  }

  const normalized = commandDefinition(prefix, alias);

  normalizedDefinitions.set(key, normalized);

  return normalized;
}

function isTodoSubcommand(value: string): value is TodoSubcommand {
  return (
    value === 'help' ||
    value === 'ai' ||
    value === 'settings' ||
    value === 'add' ||
    value === 'assignment' ||
    value === 'drafts' ||
    value === 'accept' ||
    value === 'revise' ||
    value === 'decline' ||
    value === 'pick' ||
    value === 'focus' ||
    value === 'unfocus' ||
    value === 'current' ||
    value === 'next' ||
    value === 'list' ||
    value === 'order' ||
    value === 'move' ||
    value === 'done' ||
    value === 'delete' ||
    value === 'show' ||
    value === 'start' ||
    value === 'update'
  );
}

function unknownSubcommandMessage(params: {
  prefix: string;
  alias: string;
  subcommand: string;
}): string {
  return `Unknown command: ${params.prefix}${params.alias} ${params.subcommand}`;
}

export async function handleTodo(params: {
  args: string[];
  source: MessageSource;
  prefix: string;
  alias: string;
  db: Database;
  identity: PluginIdentity;
  sessionId: string | null;
  agent: PluginAgentService;
  sessions?: PluginSessionDirectory | undefined;
  notifications?: NotificationPublisher | undefined;
  sessionLauncher?: PluginSessionLauncher | undefined;
  jsonPayload?: unknown;
  helpText: (alias: string, prefix: string) => string[];
  promptFn: PromptFn;
  sendReply: SendReplyFn;
}): Promise<string | WebNodeRoot> {
  const normalizedArgs = params.args.length === 0 ? ['help'] : params.args;
  const subcommand = normalizedArgs[0]?.toLowerCase();

  if (!subcommand || !isTodoSubcommand(subcommand)) {
    return unknownSubcommandMessage({
      prefix: params.prefix,
      alias: params.alias,
      subcommand: subcommand ?? 'unknown',
    });
  }

  try {
    const command = getNormalizedDefinition(params.prefix, params.alias);

    const parsed = parseCliInput({
      command,
      tokens: normalizedArgs,
      rawInput:
        `${params.prefix}${params.alias} ${normalizedArgs.join(' ')}`.trim(),
    });

    if (!isTodoSubcommand(parsed.subcommand)) {
      return unknownSubcommandMessage({
        prefix: params.prefix,
        alias: params.alias,
        subcommand: parsed.subcommand,
      });
    }

    const adapter = subcommandAdapters[parsed.subcommand];

    const adapterParams = {
      prefix: params.prefix,
      alias: params.alias,
      db: params.db,
      source: params.source,
      parsed,
      command,
      sessionId: params.sessionId,
      agent: params.agent,
      sessions: params.sessions,
      sessionLauncher: params.sessionLauncher,
      jsonPayload: params.jsonPayload,
      sendReply: params.sendReply,
      promptFn: params.promptFn,
    };

    const reviewing =
      parsed.subcommand === 'accept' || parsed.subcommand === 'decline';

    const draftRef = parsed.options.draft_ref;

    const result = reviewing
      ? commitTodoReview(params.db, () => {
          if (typeof draftRef === 'string') {
            const id = Number(parsed.arguments.target ?? parsed.arguments.id);

            if (
              !Number.isSafeInteger(id) ||
              getDraft(params.db, id)?.sessionId !== draftRef
            ) {
              return 'This draft is no longer pending.';
            }
          }

          return parsed.subcommand === 'accept'
            ? adaptAcceptCommand(adapterParams)
            : adaptDeclineCommand(adapterParams);
        })
      : await adapter(adapterParams);

    if (reviewing || parsed.subcommand === 'revise') {
      await closeResolvedDraftNotices(params.db, params.notifications);
    }

    if (
      params.source === 'web' &&
      reviewing &&
      typeof draftRef === 'string' &&
      typeof result === 'string'
    ) {
      return {
        kind: 'ui',
        version: 1,
        meta: { command: params.alias, subcommand: 'drafts' },
        stylesheets: [
          {
            id: 'todo-draft-review-result',
            cssText:
              '.todo-draft-review-result { user-select: text; -webkit-user-select: text; overflow-wrap: anywhere; }',
          },
        ],
        tree: {
          type: 'element',
          tag: 'text',
          props: {
            className: 'todo-draft-review-result',
            whiteSpace: 'pre-wrap',
          },
          children: [{ type: 'text', value: result }],
        },
      };
    }

    return result;
  } catch (err) {
    return String(err instanceof Error ? err.message : err);
  }
}
