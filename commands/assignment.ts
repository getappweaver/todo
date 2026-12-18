import { z } from 'zod';

import type { AgentBackendName } from '@src/db';
import type { SubcommandDefinition } from '@src/system/command-definition';
import type { WebAction, WebNode, WebNodeRoot } from '@src/web/ui-schema';

import {
  attachmentModes,
  attachmentOverlapMessage,
  detachTodoSession,
  getTodoAttachment,
  getTodoAttachmentsBySession,
  hasTodoAttachmentOverlap,
  saveTodoAttachment,
  type AttachmentMode,
} from '../db/attachments';
import { publishTodoAttachmentScopeChange } from '../db/live-status';
import { getTodo } from '../db/todos';
import { getTodoAiSettings } from '../settings';
import type { TodoCommandAdapterParams } from '../types/adapter-params';

const modeLabels: Record<AttachmentMode, string> = {
  wait_for_review: 'Wait for review',
  keep_working: 'Keep working',
  allow_status_updates: 'Allow status updates (recommended)',
};

const pendingAssignments = new Set<number>();

const launchFieldsSchema = z.object({
  options: z.object({
    model: z.string().trim().min(1).max(500),
    prompt: z.string().trim().min(1).max(32_000),
  }),
});

export const assignmentDefinition: SubcommandDefinition = {
  name: 'assignment',
  summary: 'View, attach, change the mode of, or detach a Todo session.',
  aliases: [],
  arguments: [
    { name: 'id', summary: 'Todo ID.', kind: 'integer', required: true },
  ],
  options: [
    {
      name: 'session',
      flag: '--session',
      summary: 'AppWeaver session ID.',
      kind: 'string',
    },
    {
      name: 'mode',
      flag: '--mode',
      summary: 'Attachment mode.',
      kind: 'string',
      choices: [...attachmentModes],
    },
    {
      name: 'new_session',
      flag: '--new-session',
      summary: 'Open the new session assignment dialog in the web UI.',
      kind: 'boolean',
    },
    {
      name: 'detach',
      flag: '--detach',
      summary: 'Detach the specified session.',
      kind: 'boolean',
    },
  ],
  examples: ['/todo assignment 42'],
};

function text(value: string): WebNode {
  return { type: 'element', tag: 'text', children: [{ type: 'text', value }] };
}

type AssignmentSelectProps = {
  name: string;
  choices: Record<string, string>;
  value: string;
};

function select({ name, choices, value }: AssignmentSelectProps): WebNode {
  return {
    type: 'element',
    tag: 'select',
    props: {
      formFieldName: name,
      ariaLabel:
        name === 'session'
          ? 'AppWeaver session'
          : name === 'backend'
            ? 'AI backend'
            : name === 'model_source'
              ? 'AI model source'
              : name === 'model'
                ? 'Model'
                : 'Attachment mode',
      value,
      choices: Object.keys(choices),
      choiceLabels: choices,
    },
  };
}

type NewAssignmentProps = {
  params: TodoCommandAdapterParams;
  id: number;
  title: string;
};

function agentBackend(value: unknown): AgentBackendName | null {
  return value === 'opencode' || value === 'cursor' ? 'opencode' : null;
}

function submittedString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

type NewSessionPromptProps = {
  id: number;
  title: string;
  description: string | null;
  mode: AttachmentMode;
  prompt: string;
};

function buildNewSessionPrompt({
  id,
  title,
  description,
  mode,
  prompt,
}: NewSessionPromptProps): string {
  const lines = [`You are attached to Todo #${id} "${title}" (mode: ${mode}).`];
  const trimmedDescription = description?.trim();

  if (trimmedDescription) {
    lines.push(trimmedDescription);
  }

  lines.push(
    '',
    'Use the todo skill for all todo operations. When you start work, set this item to in_progress; set it to done only when the task is complete.',
    '',
    'Mode rules:',
    '- wait_for_review: propose every change as a draft and wait for user approval.',
    '- keep_working: apply todo changes directly inside this item’s subtree (creates need a parent inside it); changes outside still go through drafts.',
    '- allow_status_updates: change status directly on this item and its approved descendants; everything else still goes through drafts.',
    '',
    'You cannot detach, change the mode, move items (delete+create only, via draft), or start new sessions — those are user-only.',
    '',
    'Task:',
    prompt,
  );

  return lines.join('\n');
}

async function newAssignment({
  params,
  id,
  title,
}: NewAssignmentProps): Promise<string | WebNodeRoot> {
  const { db, sessionLauncher, alias, parsed, agent } = params;

  if (params.source !== 'web' || !sessionLauncher) {
    return 'New session assignment is available in the interactive web UI.';
  }

  const options = z
    .object({ options: z.record(z.string(), z.unknown()) })
    .safeParse(params.jsonPayload);

  const submitted = options.success ? options.data.options : {};
  const creating = 'model' in submitted || 'prompt' in submitted;
  const prompt = typeof submitted.prompt === 'string' ? submitted.prompt : '';
  const mode = attachmentModes.find((value) => value === parsed.options.mode);
  const settings = getTodoAiSettings(db);
  const defaults = agent.getDefaults();

  const back: WebAction = {
    type: 'command',
    command: alias,
    subcommand: 'assignment',
    arguments: { id },
    options: {},
    recordInTimeline: false,
  };

  let notice: string | null = null;
  let backendError: string | null = null;
  let backend = agentBackend(settings.backend);

  if ('backend' in submitted) {
    if (submitted.backend === 'default' || submitted.backend === '') {
      backend = null;
    } else if (submitted.backend === 'opencode') {
      backend = 'opencode';
    } else {
      backendError = 'Backend must be opencode.';
    }
  }

  const source =
    submittedString(submitted.model_source) ?? settings.modelSource ?? 'core';

  const model = submittedString(submitted.model) ?? settings.model ?? '';
  const effectiveBackend = backend ?? defaults.backend;

  let sourceOptions: Array<{ alias: string; title: string }> = [];

  try {
    sourceOptions =
      (await agent.getAvailableModelSources?.().catch(() => [])) ?? [];
  } catch (error) {
    notice ??= error instanceof Error ? error.message : String(error);
  }

  if (sourceOptions.length === 0) {
    sourceOptions = [{ alias: 'core', title: 'Core' }];
  }

  const sourceLabels: Record<string, string> = {};

  for (const option of sourceOptions) {
    sourceLabels[option.alias] = `${option.title} (${option.alias})`;
  }

  if (!sourceLabels[source]) {
    sourceLabels[source] = source;
  }

  let models: Awaited<ReturnType<typeof sessionLauncher.listModels>> = [];

  try {
    if (hasTodoAttachmentOverlap(db, id)) {
      throw new Error(attachmentOverlapMessage);
    }

    if (creating) {
      const fields = launchFieldsSchema.safeParse(params.jsonPayload);

      if (backendError) {
        throw new Error(backendError);
      }

      if (!fields.success || !mode) {
        throw new Error(
          'Choose a model and mode and enter a prompt (up to 32,000 characters).',
        );
      }

      if (pendingAssignments.has(id)) {
        throw new Error('A session is already being assigned to this Todo.');
      }

      pendingAssignments.add(id);

      try {
        const todo = getTodo(db, id);

        if (!todo) {
          throw new Error(`Todo #${id} no longer exists.`);
        }

        await sessionLauncher.launch({
          backend,
          modelSourceId: source,
          modelId: fields.data.options.model,
          prompt: buildNewSessionPrompt({
            id: todo.id,
            title: todo.todo,
            description: todo.description,
            mode,
            prompt: fields.data.options.prompt,
          }),
          bindSession: (sessionId) => {
            if (!getTodo(db, id)) {
              throw new Error(`Todo #${id} no longer exists.`);
            }

            saveTodoAttachment(db, { todoId: id, sessionId, mode });
            publishTodoAttachmentScopeChange();
          },
        });
      } finally {
        pendingAssignments.delete(id);
      }

      return adaptAssignmentCommand({
        ...params,
        parsed: { ...parsed, options: {} },
      });
    }
  } catch (error) {
    notice = error instanceof Error ? error.message : String(error);
  }

  if (!hasTodoAttachmentOverlap(db, id)) {
    try {
      models = await sessionLauncher.listModels({
        backend: effectiveBackend,
        modelSourceId: source,
      });
    } catch (error) {
      notice ??= error instanceof Error ? error.message : String(error);
    }
  }

  const modelChoices = models.map((item) => item.id);

  const modelLabels = Object.fromEntries(
    models.map(({ id: modelId, label }) => [modelId, label]),
  );

  if (model && !modelChoices.includes(model)) {
    modelChoices.unshift(model);
    modelLabels[model] = model;
  }

  return {
    kind: 'ui',
    version: 1,
    meta: {
      command: alias,
      subcommand: 'assignment',
      arguments: { id },
      options: { new_session: true },
    },
    tree: {
      type: 'element',
      tag: 'stack',
      props: { gap: 'sm' },
      children: [
        text(`Assign a new session · #${id} ${title}`),
        ...(notice ? [text(notice)] : []),
        ...(models.length
          ? [
              {
                type: 'element' as const,
                tag: 'form' as const,
                props: {
                  className: 'web-form web-form--stacked',
                  action: { ...back, options: { new_session: true } },
                  formOptionFieldNames: [
                    'backend',
                    'model_source',
                    'model',
                    'mode',
                    'prompt',
                  ],
                },
                children: [
                  select({
                    name: 'backend',
                    value: backend ?? 'default',
                    choices: {
                      default: `current (${defaults.backend})`,
                      opencode: 'opencode',
                    },
                  }),
                  select({
                    name: 'model_source',
                    value: source,
                    choices: sourceLabels,
                  }),
                  {
                    type: 'element' as const,
                    tag: 'textField' as const,
                    props: {
                      formFieldName: 'model',
                      ariaLabel: 'Model',
                      inputPlaceholder: defaults.effectiveModel,
                      value: model,
                      choices: modelChoices,
                      choiceLabels: modelLabels,
                    },
                  },
                  select({
                    name: 'mode',
                    value: mode ?? 'allow_status_updates',
                    choices: modeLabels,
                  }),
                  {
                    type: 'element' as const,
                    tag: 'textArea' as const,
                    props: {
                      formFieldName: 'prompt',
                      ariaLabel: 'Initial prompt',
                      inputPlaceholder: 'Initial prompt',
                      value: prompt,
                    },
                  },
                  {
                    type: 'element' as const,
                    tag: 'button' as const,
                    props: {
                      label: 'Create and start session',
                      htmlType: 'submit' as const,
                    },
                  },
                ],
              },
            ]
          : notice
            ? []
            : [text('No models are available in this workspace.')]),
        {
          type: 'element',
          tag: 'button',
          props: { label: 'Back to session attachment', action: back },
        },
      ],
    },
  };
}

export async function adaptAssignmentCommand(
  params: TodoCommandAdapterParams,
): Promise<string | WebNodeRoot> {
  const id = params.parsed.arguments.id;
  const { db, sessions } = params;

  if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 1) {
    return 'A valid Todo ID is required.';
  }

  const todo = getTodo(db, id);

  if (!todo) {
    return `Todo #${id} does not exist.`;
  }

  if (!sessions) {
    return 'The AppWeaver session directory is unavailable.';
  }

  if (params.parsed.options.new_session === true) {
    return newAssignment({ params, id, title: todo.todo });
  }

  const { session, mode, detach } = params.parsed.options;
  let notice: string | null = null;

  try {
    if (detach === true) {
      const attachment = getTodoAttachment(db, id);

      if (
        !attachment ||
        attachment.sessionId !== session ||
        !detachTodoSession(db, attachment)
      ) {
        throw new Error(
          'The specified session is no longer attached to this Todo.',
        );
      }

      notice = 'Session detached.';
      publishTodoAttachmentScopeChange();
    } else if (session !== undefined || mode !== undefined) {
      if (typeof session !== 'string' || !sessions.find(session)) {
        throw new Error('Choose an AppWeaver session in the active workspace.');
      }

      const selectedMode = attachmentModes.find((value) => value === mode);

      if (!selectedMode) {
        throw new Error('Choose an attachment mode.');
      }

      const wasAttached = getTodoAttachment(db, id) !== null;

      saveTodoAttachment(db, {
        todoId: id,
        sessionId: session,
        mode: selectedMode,
      });

      notice = 'Session attachment saved.';

      if (!wasAttached) {
        publishTodoAttachmentScopeChange();
      }
    }
  } catch (error) {
    notice = error instanceof Error ? error.message : String(error);
  }

  const attachment = getTodoAttachment(db, id);

  const attachedSession = attachment
    ? sessions.find(attachment.sessionId)
    : null;

  const description = attachment
    ? `${attachedSession?.title ?? attachment.sessionId} · ${modeLabels[attachment.mode]}`
    : 'No session attached.';

  // A session may be attached to several disjoint (e.g. sibling) items,
  // each with its own mode; surface the others next to this item's controls.
  const siblingAttachments = attachment
    ? getTodoAttachmentsBySession(db, attachment.sessionId).filter(
        (candidate) => candidate.todoId !== id,
      )
    : [];

  if (params.source !== 'web') {
    const siblingLines = siblingAttachments.map((sibling) => {
      const siblingTodo = getTodo(db, sibling.todoId);

      return `Also attached to this session: #${sibling.todoId} ${siblingTodo?.todo ?? ''} · ${modeLabels[sibling.mode]}`;
    });

    return [notice, `#${id} ${todo.todo}`, description, ...siblingLines]
      .filter(Boolean)
      .join('\n');
  }

  const action: WebAction = {
    type: 'command',
    command: params.alias,
    subcommand: 'assignment',
    arguments: { id },
    options: attachment ? { session: attachment.sessionId } : {},
    recordInTimeline: false,
  };

  const recentSessions = attachment ? [] : sessions.list();

  const form: WebNode = {
    type: 'element',
    tag: 'form',
    props: {
      className: 'web-form web-form--stacked',
      action,
      formOptionFieldNames: ['session', 'mode'],
    },
    children: [
      ...(!attachment
        ? [
            select({
              name: 'session',
              value: '',
              choices: {
                '': 'Choose a session…',
                ...Object.fromEntries(
                  recentSessions.map(({ id: sessionId, title }) => [
                    sessionId,
                    title ? `${title} · ${sessionId.slice(-6)}` : sessionId,
                  ]),
                ),
              },
            }),
          ]
        : []),
      select({
        name: 'mode',
        value: attachment?.mode ?? 'allow_status_updates',
        choices: modeLabels,
      }),
      {
        type: 'element',
        tag: 'button',
        props: {
          htmlType: 'submit',
          label: attachment ? 'Change mode' : 'Attach to a session',
          ...(attachment ? {} : { disabledUntilFormFieldChanged: 'session' }),
        },
      },
    ],
  };

  const controls: WebNode[] = attachment
    ? [
        ...(attachedSession
          ? [
              {
                type: 'element' as const,
                tag: 'button' as const,
                props: {
                  label: 'Open session',
                  action: {
                    type: 'command' as const,
                    command: 'session',
                    subcommand: 'resume',
                    arguments: { session_id: attachment.sessionId },
                    options: {},
                    surface: 'timeline' as const,
                    recordInTimeline: false,
                  },
                },
              },
            ]
          : []),
        {
          type: 'element',
          tag: 'button',
          props: {
            label: 'Detach',
            action: { ...action, options: { ...action.options, detach: true } },
          },
        },
      ]
    : params.sessionLauncher
      ? [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Assign a new session',
              action: { ...action, options: { new_session: true } },
            },
          },
        ]
      : [];

  const siblingNodes: WebNode[] = [];

  if (siblingAttachments.length > 0) {
    siblingNodes.push(
      text(
        `This session is also attached to ${siblingAttachments.length} other item${siblingAttachments.length === 1 ? '' : 's'}:`,
      ),
    );

    for (const sibling of siblingAttachments) {
      const siblingTodo = getTodo(db, sibling.todoId);

      if (!siblingTodo) {
        continue;
      }

      const siblingAction: WebAction = {
        type: 'command',
        command: params.alias,
        subcommand: 'assignment',
        arguments: { id: sibling.todoId },
        options: { session: sibling.sessionId },
        recordInTimeline: false,
      };

      siblingNodes.push(
        text(
          `#${sibling.todoId} ${siblingTodo.todo} · ${modeLabels[sibling.mode]}`,
        ),
      );

      if (attachedSession) {
        siblingNodes.push({
          type: 'element' as const,
          tag: 'form' as const,
          props: {
            className: 'web-form web-form--stacked',
            action: siblingAction,
            formOptionFieldNames: ['mode'],
          },
          children: [
            select({
              name: 'mode',
              value: sibling.mode,
              choices: modeLabels,
            }),
            {
              type: 'element' as const,
              tag: 'button' as const,
              props: { htmlType: 'submit' as const, label: 'Change mode' },
            },
          ],
        });
      }

      siblingNodes.push({
        type: 'element' as const,
        tag: 'row' as const,
        props: { gap: 'sm' as const },
        children: [
          {
            type: 'element' as const,
            tag: 'button' as const,
            props: {
              label: 'Detach',
              action: {
                ...siblingAction,
                options: { ...siblingAction.options, detach: true },
              },
            },
          },
        ],
      });
    }
  }

  return {
    kind: 'ui',
    version: 1,
    meta: {
      command: params.alias,
      subcommand: 'assignment',
      arguments: { id },
      options: {},
    },
    tree: {
      type: 'element',
      tag: 'stack',
      props: { gap: 'sm' },
      children: [
        text(`#${id} ${todo.todo}`),
        text(description),
        ...(notice ? [text(notice)] : []),
        ...(attachment && !attachedSession
          ? [text('The attached session is not available in this workspace.')]
          : []),
        ...(attachedSession || recentSessions.length ? [form] : []),
        ...(!attachment && !recentSessions.length
          ? [text('No sessions in this workspace.')]
          : []),
        ...(controls.length
          ? [
              {
                type: 'element' as const,
                tag: 'row' as const,
                props: { gap: 'sm' as const },
                children: controls,
              },
            ]
          : []),
        ...siblingNodes,
      ],
    },
  };
}
