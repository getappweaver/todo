import { z } from 'zod';

import type { PluginSessionBackendOption } from '@src/core/plugin';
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
  type TodoAttachment,
} from '../db/attachments';
import { publishTodoAttachmentScopeChange } from '../db/live-status';
import { getTodo } from '../db/todos';
import { getTodoAiSettings } from '../settings';
import type { TodoCommandAdapterParams } from '../types/adapter-params';

const modeLabels: Record<AttachmentMode, string> = {
  wait_for_review: 'Wait for review',
  keep_working: 'Keep working',
  allow_status_updates: 'Allow status updates',
  review_completion_and_deletion:
    'Review completion and deletion (recommended)',
};

const defaultAttachmentMode: AttachmentMode = 'review_completion_and_deletion';

const pendingAssignments = new Set<number>();

const launchFieldsSchema = z.object({
  options: z.object({
    model: z.string().trim().max(500).optional(),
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
      name: 'current_session',
      flag: '--current-session',
      summary: 'Attach the current session and send it the prompt (web UI).',
      kind: 'boolean',
    },
    {
      name: 'tabbed',
      flag: '--tabbed',
      summary: 'Internal: submit from the tabbed assignment modal.',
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

type RefreshSelectProps = {
  name: string;
  choices: Record<string, string>;
  value: string;
  action: WebAction;
  formOptionFieldNames: string[];
};

function refreshSelect({
  name,
  choices,
  value,
  action,
  formOptionFieldNames,
}: RefreshSelectProps): WebNode {
  return {
    type: 'element',
    tag: 'select',
    props: {
      formFieldName: name,
      ariaLabel:
        name === 'backend'
          ? 'AI backend'
          : name === 'model_source'
            ? 'AI model source'
            : name,
      value,
      choices: Object.keys(choices),
      choiceLabels: choices,
      action,
      formOptionFieldNames,
    },
  };
}

type NewAssignmentProps = {
  params: TodoCommandAdapterParams;
  id: number;
  title: string;
};

function defaultBackendOptions(): PluginSessionBackendOption[] {
  return [
    {
      id: 'opencode',
      label: 'OpenCode',
      backend: 'opencode',
      acpProviderId: null,
      supportsModelSource: true,
    },
  ];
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

function buildAttachmentPrompt({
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
    'If you need the user to make a decision or review your work before you can proceed, use the agent question tool. Briefly explain what to review, give useful choices when applicable, and say what depends on the answer. Wait for the answer before taking a dependent action, then use it to decide how to continue. If the question tool is unavailable, ask in chat and wait. A question does not replace any Todo draft approval required by the attachment mode.',
    '',
    'Mode rules:',
    '- wait_for_review: propose every change as a draft and wait for user approval.',
    '- keep_working: apply todo changes directly inside this item’s subtree (creates need a parent inside it); changes outside still go through drafts.',
    '- allow_status_updates: change status directly on this item and its approved descendants; everything else still goes through drafts.',
    '- review_completion_and_deletion: add subtasks anywhere inside this branch and edit descendants directly except when marking them Done. Change this attached item from pending to in_progress directly with a status-only update. Deletion, marking Done, and all other changes to this attached item require drafts. Continue unrelated work after proposing a draft; wait before taking actions that depend on its approval.',
    '',
    'You cannot detach, change the mode, move items (delete+create only, via draft), or start new sessions — those are user-only.',
    '',
    'Task:',
    prompt,
  );

  return lines.join('\n');
}

type NewSessionModel = Awaited<
  ReturnType<
    NonNullable<TodoCommandAdapterParams['sessionLauncher']>['listModels']
  >
>[number];

type NewSessionFormState = {
  creating: boolean;
  prompt: string;
  mode: AttachmentMode | undefined;
  notice: string | null;
  overlap: boolean;
  selectedBackendId: string | null;
  backendOptions: PluginSessionBackendOption[];
  activeBackendOption: PluginSessionBackendOption;
  effectiveBackendOption: PluginSessionBackendOption;
  backendError: string | null;
  source: string;
  sourceLabels: Record<string, string>;
  defaults: ReturnType<TodoCommandAdapterParams['agent']['getDefaults']>;
  model: string;
  models: NewSessionModel[];
  modelChoices: string[];
  modelLabels: Record<string, string>;
};

type ResolveNewSessionFormStateProps = {
  params: TodoCommandAdapterParams;
  id: number;
};

async function resolveNewSessionFormState({
  params,
  id,
}: ResolveNewSessionFormStateProps): Promise<NewSessionFormState> {
  const { db, parsed, agent, sessionLauncher } = params;

  const options = z
    .object({ options: z.record(z.string(), z.unknown()) })
    .safeParse(params.jsonPayload);

  const submitted = options.success ? options.data.options : {};
  const creating = 'model' in submitted || 'prompt' in submitted;
  const prompt = typeof submitted.prompt === 'string' ? submitted.prompt : '';

  const mode =
    attachmentModes.find((value) => value === parsed.options.mode) ??
    attachmentModes.find((value) => value === submitted.mode);

  const settings = getTodoAiSettings(db);
  const defaults = agent.getDefaults();

  const backendOptions =
    sessionLauncher?.listBackends() ?? defaultBackendOptions();

  const activeBackendId = sessionLauncher?.getActiveBackendId() ?? 'opencode';

  const activeBackendOption =
    backendOptions.find((option) => option.id === activeBackendId) ??
    backendOptions[0]!;

  let notice: string | null = null;
  let backendError: string | null = null;

  let selectedBackendId: string | null =
    settings.backend === 'opencode' || settings.backend === 'cursor'
      ? 'opencode'
      : null;

  if ('backend' in submitted) {
    if (submitted.backend === 'default' || submitted.backend === '') {
      selectedBackendId = null;
    } else if (
      typeof submitted.backend === 'string' &&
      backendOptions.some((option) => option.id === submitted.backend)
    ) {
      selectedBackendId = submitted.backend;
    } else {
      backendError = 'Choose an available AI backend.';
    }
  }

  const effectiveBackendOption =
    (selectedBackendId
      ? backendOptions.find((option) => option.id === selectedBackendId)
      : activeBackendOption) ?? backendOptions[0]!;

  const source =
    submittedString(submitted.model_source) ?? settings.modelSource ?? 'core';

  const model = effectiveBackendOption.supportsModelSource
    ? (submittedString(submitted.model) ?? settings.model ?? '')
    : (submittedString(submitted.model) ?? '');

  let sourceOptions: Array<{ alias: string; title: string }> = [];

  if (effectiveBackendOption.supportsModelSource) {
    try {
      sourceOptions =
        (await agent.getAvailableModelSources?.().catch(() => [])) ?? [];
    } catch (error) {
      notice ??= error instanceof Error ? error.message : String(error);
    }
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

  return {
    creating,
    prompt,
    mode,
    notice,
    overlap: hasTodoAttachmentOverlap(db, id),
    selectedBackendId,
    backendOptions,
    activeBackendOption,
    effectiveBackendOption,
    backendError,
    source,
    sourceLabels,
    defaults,
    model,
    models: [],
    modelChoices: [],
    modelLabels: {},
  };
}

type LoadNewSessionModelsProps = {
  params: TodoCommandAdapterParams;
  state: NewSessionFormState;
};

async function loadNewSessionModels({
  params,
  state,
}: LoadNewSessionModelsProps): Promise<void> {
  if (state.overlap) {
    return;
  }

  try {
    state.models =
      (await params.sessionLauncher?.listModels({
        backend: state.effectiveBackendOption.backend,
        acpProviderId: state.effectiveBackendOption.acpProviderId,
        modelSourceId: state.effectiveBackendOption.supportsModelSource
          ? state.source
          : null,
      })) ?? [];
  } catch (error) {
    state.notice ??= error instanceof Error ? error.message : String(error);
  }

  state.modelChoices = state.models.map((item) => item.id);

  state.modelLabels = Object.fromEntries(
    state.models.map(({ id: modelId, label }) => [modelId, label]),
  );

  if (state.model && !state.modelChoices.includes(state.model)) {
    state.modelChoices.unshift(state.model);
    state.modelLabels[state.model] = state.model;
  }
}

type CreateNewSessionAssignmentProps = {
  params: TodoCommandAdapterParams;
  id: number;
  state: NewSessionFormState;
};

async function createNewSessionAssignment({
  params,
  id,
  state,
}: CreateNewSessionAssignmentProps): Promise<void> {
  const { db, sessionLauncher } = params;

  if (params.source !== 'web' || !sessionLauncher) {
    throw new Error(
      'New session assignment is available in the interactive web UI.',
    );
  }

  if (state.overlap) {
    throw new Error(attachmentOverlapMessage);
  }

  const fields = launchFieldsSchema.safeParse(params.jsonPayload);

  if (state.backendError) {
    throw new Error(state.backendError);
  }

  const submittedModel = fields.success
    ? fields.data.options.model?.trim() || null
    : null;

  const requiresModel = state.effectiveBackendOption.backend !== 'acp';

  if (!fields.success || !state.mode || (requiresModel && !submittedModel)) {
    throw new Error(
      requiresModel
        ? 'Choose a model and mode and enter a prompt (up to 32,000 characters).'
        : 'Choose a mode and enter a prompt (up to 32,000 characters).',
    );
  }

  const mode = state.mode;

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
      backend: state.effectiveBackendOption.backend,
      acpProviderId: state.effectiveBackendOption.acpProviderId,
      modelSourceId: state.effectiveBackendOption.supportsModelSource
        ? state.source
        : null,
      modelId: submittedModel,
      prompt: buildAttachmentPrompt({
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
}

type BuildNewSessionFormNodesProps = {
  params: TodoCommandAdapterParams;
  id: number;
  state: NewSessionFormState;
  notice: string | null;
  actionOptions: Record<string, unknown>;
};

function buildNewSessionFormNodes({
  params,
  id,
  state,
  notice,
  actionOptions,
}: BuildNewSessionFormNodesProps): WebNode[] {
  const isAcp = state.effectiveBackendOption.backend === 'acp';

  if (!isAcp && !state.models.length && state.backendOptions.length <= 1) {
    return notice ? [] : [text('No models are available in this workspace.')];
  }

  const action: WebAction = {
    type: 'command',
    command: params.alias,
    subcommand: 'assignment',
    arguments: { id },
    options: actionOptions,
    recordInTimeline: false,
  };

  const backendChoices: Record<string, string> = {
    default: `current (${state.activeBackendOption.label})`,
  };

  for (const option of state.backendOptions) {
    backendChoices[option.id] = option.label;
  }

  const refreshOptionsBase: Record<string, unknown> = {
    ...actionOptions,
    ...(state.mode ? { mode: state.mode } : {}),
  };

  const backendRefreshAction: WebAction = {
    type: 'command',
    command: params.alias,
    subcommand: 'assignment',
    arguments: { id },
    options: refreshOptionsBase,
    recordInTimeline: false,
  };

  const sourceRefreshAction: WebAction = {
    type: 'command',
    command: params.alias,
    subcommand: 'assignment',
    arguments: { id },
    options: {
      ...refreshOptionsBase,
      backend: state.selectedBackendId ?? 'default',
    },
    recordInTimeline: false,
  };

  const formOptionFieldNames = state.effectiveBackendOption.supportsModelSource
    ? ['backend', 'model_source', 'model', 'mode', 'prompt']
    : ['backend', 'model', 'mode', 'prompt'];

  const modelPlaceholder = isAcp
    ? 'Profile default model (optional)'
    : state.defaults.effectiveModel;

  return [
    {
      type: 'element' as const,
      tag: 'form' as const,
      props: {
        className: 'web-form web-form--stacked',
        action,
        formOptionFieldNames,
      },
      children: [
        refreshSelect({
          name: 'backend',
          value: state.selectedBackendId ?? 'default',
          choices: backendChoices,
          action: backendRefreshAction,
          formOptionFieldNames: ['backend'],
        }),
        ...(state.effectiveBackendOption.supportsModelSource
          ? [
              refreshSelect({
                name: 'model_source',
                value: state.source,
                choices: state.sourceLabels,
                action: sourceRefreshAction,
                formOptionFieldNames: ['model_source'],
              }),
            ]
          : []),
        {
          type: 'element' as const,
          tag: 'textField' as const,
          props: {
            formFieldName: 'model',
            ariaLabel: 'Model',
            inputPlaceholder: modelPlaceholder,
            value: state.model,
            choices: state.modelChoices,
            choiceLabels: state.modelLabels,
          },
        },
        select({
          name: 'mode',
          value: state.mode ?? defaultAttachmentMode,
          choices: modeLabels,
        }),
        {
          type: 'element' as const,
          tag: 'textArea' as const,
          props: {
            formFieldName: 'prompt',
            fileSuggestions: true,
            ariaLabel: 'Initial prompt',
            inputPlaceholder: 'Initial prompt (type @ to reference a file)',
            value: state.prompt,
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
  ];
}

async function newAssignment({
  params,
  id,
  title,
}: NewAssignmentProps): Promise<string | WebNodeRoot> {
  const { alias, parsed } = params;

  if (params.source !== 'web' || !params.sessionLauncher) {
    return 'New session assignment is available in the interactive web UI.';
  }

  const state = await resolveNewSessionFormState({ params, id });
  let notice: string | null = state.notice;

  const back: WebAction = {
    type: 'command',
    command: alias,
    subcommand: 'assignment',
    arguments: { id },
    options: {},
    recordInTimeline: false,
  };

  if (state.overlap) {
    notice = attachmentOverlapMessage;
  }

  if (state.creating && !state.overlap) {
    try {
      await createNewSessionAssignment({ params, id, state });

      return adaptAssignmentCommand({
        ...params,
        parsed: { ...parsed, options: {} },
      });
    } catch (error) {
      notice = error instanceof Error ? error.message : String(error);
    }
  }

  await loadNewSessionModels({ params, state });
  notice ??= state.notice;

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
        ...buildNewSessionFormNodes({
          params,
          id,
          state,
          notice,
          actionOptions: { new_session: true },
        }),
        {
          type: 'element',
          tag: 'button',
          props: { label: 'Back to session attachment', action: back },
        },
      ],
    },
  };
}

type AssignCurrentSessionProps = {
  params: TodoCommandAdapterParams;
  id: number;
  todo: NonNullable<ReturnType<typeof getTodo>>;
  prompt: string;
  mode: AttachmentMode | undefined;
};

async function assignCurrentSession({
  params,
  id,
  todo,
  prompt,
  mode,
}: AssignCurrentSessionProps): Promise<string> {
  const { db, sessionLauncher, sessions } = params;

  if (params.source !== 'web' || !sessionLauncher?.promptExistingSession) {
    throw new Error(
      'Assigning the current session is available in the interactive web UI.',
    );
  }

  const sessionId = params.sessionId;

  if (!sessionId || !sessions?.find(sessionId)) {
    throw new Error('The current session is unavailable in this workspace.');
  }

  if (!prompt.trim() || prompt.length > 32_000) {
    throw new Error('Enter a prompt (up to 32,000 characters).');
  }

  if (!mode) {
    throw new Error('Choose an attachment mode.');
  }

  if (pendingAssignments.has(id)) {
    throw new Error('A session is already being assigned to this Todo.');
  }

  pendingAssignments.add(id);

  try {
    saveTodoAttachment(db, { todoId: id, sessionId, mode });
    publishTodoAttachmentScopeChange();

    try {
      await sessionLauncher.promptExistingSession({
        sessionId,
        prompt: buildAttachmentPrompt({
          id: todo.id,
          title: todo.todo,
          description: todo.description,
          mode,
          prompt,
        }),
      });
    } catch (error) {
      return `Session attached, but the prompt could not be sent: ${
        error instanceof Error ? error.message : String(error)
      }`;
    }

    return 'Session attached and prompt sent.';
  } finally {
    pendingAssignments.delete(id);
  }
}

type RenderAssignmentModalProps = {
  params: TodoCommandAdapterParams;
  sessions: NonNullable<TodoCommandAdapterParams['sessions']>;
  id: number;
  todo: NonNullable<ReturnType<typeof getTodo>>;
  attachment: TodoAttachment | null;
  notice: string | null;
  activeTabId: string;
  currentPrompt: string;
  currentMode: AttachmentMode | undefined;
  newSessionState: NewSessionFormState | null;
};

async function renderAssignmentModal({
  params,
  sessions,
  id,
  todo,
  attachment,
  notice,
  activeTabId,
  currentPrompt,
  currentMode,
  newSessionState,
}: RenderAssignmentModalProps): Promise<WebNodeRoot> {
  const { db } = params;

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
        value: attachment?.mode ?? defaultAttachmentMode,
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

  let tabsNode: WebNode | null = null;

  if (!attachment) {
    const panels: WebNode[] = [];
    const panelIds: string[] = [];

    const currentSession = params.sessionId
      ? sessions.find(params.sessionId)
      : null;

    if (params.sessionLauncher?.promptExistingSession && currentSession) {
      panelIds.push('current-session');

      panels.push({
        type: 'element',
        tag: 'tabPanel',
        props: { id: 'current-session', label: 'This session' },
        children: [
          ...(currentSession.title
            ? [text(`Current session: ${currentSession.title}`)]
            : []),
          {
            type: 'element' as const,
            tag: 'form' as const,
            props: {
              className: 'web-form web-form--stacked',
              action: { ...action, options: { current_session: true } },
              formOptionFieldNames: ['mode', 'prompt'],
            },
            children: [
              select({
                name: 'mode',
                value: currentMode ?? defaultAttachmentMode,
                choices: modeLabels,
              }),
              {
                type: 'element' as const,
                tag: 'textArea' as const,
                props: {
                  formFieldName: 'prompt',
                  fileSuggestions: true,
                  ariaLabel: 'Prompt',
                  inputPlaceholder: 'Prompt (type @ to reference a file)',
                  value: currentPrompt,
                },
              },
              {
                type: 'element' as const,
                tag: 'button' as const,
                props: {
                  label: 'Attach and send prompt',
                  htmlType: 'submit' as const,
                },
              },
            ],
          },
        ],
      });
    }

    if (params.sessionLauncher) {
      const state =
        newSessionState ?? (await loadNewSessionPanelState({ params, id }));

      panelIds.push('new-session');

      panels.push({
        type: 'element',
        tag: 'tabPanel',
        props: { id: 'new-session', label: 'New session' },
        children: state.overlap
          ? [text(attachmentOverlapMessage)]
          : [
              ...(state.notice ? [text(state.notice)] : []),
              ...buildNewSessionFormNodes({
                params,
                id,
                state,
                notice: state.notice,
                actionOptions: { new_session: true, tabbed: true },
              }),
            ],
      });
    }

    panelIds.push('other-session');

    panels.push({
      type: 'element',
      tag: 'tabPanel',
      props: { id: 'other-session', label: 'Other session…' },
      children: recentSessions.length
        ? [form]
        : [text('No sessions in this workspace.')],
    });

    tabsNode = {
      type: 'element',
      tag: 'tabs',
      props: {
        defaultActiveTabId: panelIds.includes(activeTabId)
          ? activeTabId
          : panelIds[0],
      },
      children: panels,
    };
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
        ...(attachment
          ? [
              ...(attachedSession || recentSessions.length ? [form] : []),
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
            ]
          : tabsNode
            ? [tabsNode]
            : []),
      ],
    },
  };
}

async function loadNewSessionPanelState({
  params,
  id,
}: ResolveNewSessionFormStateProps): Promise<NewSessionFormState> {
  const state = await resolveNewSessionFormState({ params, id });

  await loadNewSessionModels({ params, state });

  return state;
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

  if (
    params.parsed.options.new_session === true &&
    params.parsed.options.tabbed !== true
  ) {
    return newAssignment({ params, id, title: todo.todo });
  }

  const { session, mode, detach } = params.parsed.options;
  let notice: string | null = null;
  let activeTabId = 'current-session';
  let currentPrompt = '';
  let currentMode: AttachmentMode | undefined;
  let newSessionState: NewSessionFormState | null = null;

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
    } else if (params.parsed.options.current_session === true) {
      const submittedOptions = z
        .object({ options: z.record(z.string(), z.unknown()) })
        .safeParse(params.jsonPayload);

      const submitted = submittedOptions.success
        ? submittedOptions.data.options
        : {};

      currentPrompt =
        typeof submitted.prompt === 'string' ? submitted.prompt : '';

      currentMode =
        attachmentModes.find((value) => value === mode) ??
        attachmentModes.find((value) => value === submitted.mode);

      activeTabId = 'current-session';

      notice = await assignCurrentSession({
        params,
        id,
        todo,
        prompt: currentPrompt,
        mode: currentMode,
      });
    } else if (params.parsed.options.new_session === true) {
      activeTabId = 'new-session';
      newSessionState = await resolveNewSessionFormState({ params, id });

      if (newSessionState.creating) {
        try {
          await createNewSessionAssignment({
            params,
            id,
            state: newSessionState,
          });

          notice = 'Session attachment saved.';
        } catch (error) {
          await loadNewSessionModels({ params, state: newSessionState });
          throw error;
        }
      } else {
        await loadNewSessionModels({ params, state: newSessionState });
      }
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

  return renderAssignmentModal({
    params,
    sessions,
    id,
    todo,
    attachment,
    notice,
    activeTabId,
    currentPrompt,
    currentMode,
    newSessionState,
  });
}
