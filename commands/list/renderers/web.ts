import type { PluginAgentDefaults } from '@src/core/plugin';
import type { WebRenderContext } from '@src/system/render-context';
import { registerWebFragment } from '@src/web/fragments';
import type { WebAction, WebNode, WebNodeRoot } from '@src/web/ui-schema';

import type { TodoAiSettings } from '../../../settings';

import {
  buildTodoTree,
  renderTodoTreeItems,
  type TodoTreeNode,
} from '../../shared/tree-view';
import { descriptionNodes } from '../../show/renderers/web';

import type { ListItem, ListRepresentation } from '../representation/schema';

/** Matches `WebRefreshSchema` (list re-fetch after a mutating action). */
type WebRefreshPayload = {
  command: string;
  subcommand: string;
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
  highlightTargetIds?: string[];
  highlightTargetIdFromOutput?: { pattern: string; template: string };
  expandTreeItemIds?: string[];
  expandTreeItemIdFromOption?: { option: string; template: string };
};

type BuildFocusedScopeWebNodeProps = {
  commandAlias: string;
  /**
   * When set (list card in focus mode), after `unfocus` the client re-fetches this `list`
   * so the same timeline card updates in place. Focus-success **messages** have no
   * `listInvocation` echo — pass `null`; unfocus still runs, without in-place list refresh.
   */
  refresh: WebRefreshPayload | null;
};

type TodoListFilterStatus = 'pending' | 'in_progress' | 'done';

type TodoListWebContext = WebRenderContext & {
  aiSettings?: TodoAiSettings;
  agentDefaults?: PluginAgentDefaults;
  effectiveModel?: string;
  focusedTodoId?: number | null;
  allowFragments?: boolean;
};

const TODO_TEXT_STATUS: Record<ListItem['status'], string> = {
  pending: '[ ]',
  in_progress: '[~]',
  done: '[x]',
  cancelled: '[-]',
};

const TODO_LIST_FILTER_STATUSES: Array<{
  status: TodoListFilterStatus;
  label: string;
}> = [
  { status: 'pending', label: 'Pending' },
  { status: 'in_progress', label: 'In Progress' },
  { status: 'done', label: 'Done' },
];

const DEFAULT_TODO_LIST_FILTER_STATUSES: TodoListFilterStatus[] = [
  'pending',
  'in_progress',
];

const STATUS_FILTER_REVEAL_ID = 'todo-list-status-filter';
const AI_PROMPT_COLLAPSED_TOGGLE_KEY = 'todo-ai-prompt-collapsed';
const ROOT_ADD_REVEAL_ID = 'todo-inline-add-root';
const SKIP_PRIORITIZE_REFRESH_OPTION = '__storySkipPrioritizeRefresh';

const todoListStylesheet = {
  id: 'todo-list-web',
  cssText: `
    .web-row.todo-item-row {
      justify-content: space-between;
      gap: 0.35rem;
    }

    .web-stack.todo-list-root {
      width: 100%;
      max-width: 52rem;
    }

    .web-row.todo-item-main-row {
      align-items: center;
      gap: 0.25rem;
    }

    .web-row.todo-item-row .web-text.todo-item-title {
      margin-top: 0.1rem;
    }

    .web-row.todo-item-row--champion .web-text.todo-item-title {
      color: var(--color-accent);
      font-weight: 800;
    }

    .web-row.todo-item-row--winner .web-text.todo-item-title {
      color: var(--color-accent);
      font-weight: 900;
    }

    .web-row.todo-item-row:hover .web-text.todo-item-title {
      font-weight: 600;
    }

    .web-stack.todo-item-content {
      flex: 1;
      min-width: 0;
      gap: 0.25rem;
    }

    .web-text.todo-item-id {
      white-space: nowrap;
    }

    .web-button.todo-details-trigger {
      padding: 0;
      min-width: auto;
      background: transparent;
      border: 0;
      box-shadow: none;
      font-size: 0.85rem;
      line-height: 1;
      cursor: pointer;
    }

    .web-overflow-trigger.todo-status-trigger {
      opacity: 1;
      width: 1rem;
      height: 1rem;
    }

    /* Menu root gets data-ui from overflow props so panel alignment works with checkbox trigger. */
    .web-overflow-menu[data-ui='todo-status-menu'] .web-overflow-panel {
      left: 0;
      right: auto;
    }

    .web-overflow-menu[data-ui='todo-status-menu'] .web-overflow-panel .web-button {
      display: flex;
      align-items: center;
      gap: 0.35rem;
      padding: 1px 10px !important;
      color: #000;
    }

    .web-overflow-menu[data-ui='todo-status-menu'] .web-overflow-panel .web-button .web-node {
      color: #000;
    }

    .web-checkbox.todo-status-menu-checkbox {
      width: 1rem;
      height: 1rem;
      pointer-events: none;
    }

    .web-checkbox.web-checkbox--retro.todo-status-menu-checkbox,
    .web-checkbox.web-checkbox--retro.todo-status-menu-checkbox:checked,
    .web-checkbox.web-checkbox--retro.todo-status-menu-checkbox:indeterminate {
      border: 1px solid #000;
    }

    .web-form.todo-inline-add-form {
      margin: 0.35rem 0 0.45rem 1.4rem;
      padding: 0.55rem;
      border-left: 2px solid color-mix(in srgb, var(--color-warning) 70%, transparent);
      background: color-mix(in srgb, var(--color-surface-alt) 92%, var(--color-warning) 8%);
    }

    .web-form.todo-inline-ask-prioritization {
      margin: 0.2rem 0 0.45rem 0;
      padding: 0.55rem;
      border-left: 2px solid color-mix(in srgb, var(--color-accent) 72%, transparent);
      background: color-mix(in srgb, var(--color-surface-alt) 90%, var(--color-accent) 10%);
    }

    .web-row.todo-priority-ask-actions {
      flex-wrap: wrap;
      gap: 0.4rem;
    }

    .web-button.todo-priority-ask-keep {
      background: var(--color-accent);
      color: #000;
    }

    .web-button.todo-new-root-button {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 0.4rem;
      min-height: 1rem;
      border: none;
      border-radius: 0;
      background: color-mix(in srgb, var(--color-warning) 88%, transparent);
      color: #000;
      font: inherit;
      font-weight: 700;
      font-size: 0.88rem;
      letter-spacing: 0.06em;
      text-transform: uppercase;
      box-shadow: 6px 6px 0 var(--color-panel-shadow);
      cursor: pointer;
      margin-right: 6px;
    }
    .web-button.todo-new-root-button:hover,
    .web-button.todo-new-root-button:focus-visible {
      background: var(--color-warning);
    }

    .web-form.todo-ai-prompt-form.web-form--stacked {
      gap: 0.35rem;
      margin-top: 0.25rem;
      padding: 0.65rem;
      border: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
      background: color-mix(in srgb, var(--color-surface-alt) 94%, var(--color-warning) 6%);
    }
    .web-row.todo-ai-prompt-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 0.5rem;
      width: 100%;
      background: transparent;
      padding: 0;
    }
    .web-stack.todo-ai-prompt-body {
      gap: 0.35rem;
    }
    .web-button.web-button--link.todo-ai-prompt-toggle {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 1.35rem;
      min-width: 1.35rem;
      height: 1.35rem;
      padding: 0;
      border: none;
      background: transparent;
      color: var(--color-text-muted);
      text-decoration: none;
      font-size: 0;
      box-shadow: none;
    }
    .web-button.web-button--link.todo-ai-prompt-toggle:hover,
    .web-button.web-button--link.todo-ai-prompt-toggle:focus-visible {
      background: color-mix(in srgb, var(--color-text) 10%, transparent);
      color: var(--color-text);
    }
    .web-button.web-button--link.todo-ai-prompt-toggle::before {
      content: '';
      display: block;
      width: 1rem;
      height: 1rem;
      background: currentColor;
    }
    .web-button.web-button--link.todo-ai-prompt-toggle.card-head-minimize::before {
      mask: url("data:image/svg+xml,%3Csvg viewBox='0 0 24 24' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M7 18h10' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='butt'/%3E%3C/svg%3E")
        center / contain no-repeat;
      -webkit-mask: url("data:image/svg+xml,%3Csvg viewBox='0 0 24 24' xmlns='http://www.w3.org/2000/svg'%3E%3Cpath d='M7 18h10' fill='none' stroke='%23000' stroke-width='2.5' stroke-linecap='butt'/%3E%3C/svg%3E")
        center / contain no-repeat;
    }
    .web-button.web-button--link.todo-ai-prompt-toggle.card-head-expand::before {
      mask: url("data:image/svg+xml,%3Csvg viewBox='0 0 24 24' xmlns='http://www.w3.org/2000/svg'%3E%3Crect x='5' y='5' width='14' height='14' fill='none' stroke='%23000' stroke-width='2.25'/%3E%3C/svg%3E")
        center / contain no-repeat;
      -webkit-mask: url("data:image/svg+xml,%3Csvg viewBox='0 0 24 24' xmlns='http://www.w3.org/2000/svg'%3E%3Crect x='5' y='5' width='14' height='14' fill='none' stroke='%23000' stroke-width='2.25'/%3E%3C/svg%3E")
        center / contain no-repeat;
    }

    .web-stack.todo-status-filter-panel {
      padding: 0.65rem;
      border: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
      background: color-mix(in srgb, var(--color-surface-alt) 94%, var(--color-warning) 6%);
    }

    .web-text.todo-status-filter-label {
      font-size: 0.78rem;
      font-weight: 800;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      color: var(--color-text-muted);
    }

    .web-row.todo-status-filter-choices {
      display: flex;
      flex-wrap: wrap;
      justify-content: space-between;
      gap: 0.45rem;
    }

    .web-row.todo-status-filter-status-options {
      margin-bottom: 0.45rem;
    }

    .web-button.todo-status-filter-choice {
      position: relative;
      display: flex;
      align-items: center;
      gap: 0.35rem;
      padding: 1px 10px;
      min-width: 8rem;
      border: none;
      background: transparent;
      color: #fff;
      font-weight: 800;
      box-shadow: none;
      transform: none;
      cursor: pointer;
    }

    .web-button.todo-status-filter-choice:active {
      box-shadow: none;
      transform: none;
    }

    .web-button.todo-status-filter-choice .web-node {
      color: inherit;
    }

    .web-button.todo-status-filter-choice:not(.is-selected):hover,
    .web-button.todo-status-filter-choice:not(.is-selected):focus-visible {
      background: color-mix(in srgb, var(--color-warning) 58%, transparent);
      color: #000;
    }

    .web-button.todo-status-filter-choice.is-selected {
      background: var(--color-warning);
      color: #000;
    }

    .web-button.todo-status-filter-choice.is-selected:hover,
    .web-button.todo-status-filter-choice.is-selected:focus-visible {
      background: color-mix(in srgb, var(--color-warning) 78%, transparent);
    }

    .web-button.todo-status-filter-choice .web-checkbox.todo-status-menu-checkbox {
      width: 1rem;
      height: 1rem;
      border: 1px solid #000;
      pointer-events: none;
    }

    .web-button.todo-status-filter-choice .web-checkbox.web-checkbox--retro.todo-status-menu-checkbox,
    .web-button.todo-status-filter-choice .web-checkbox.web-checkbox--retro.todo-status-menu-checkbox:checked,
    .web-button.todo-status-filter-choice .web-checkbox.web-checkbox--retro.todo-status-menu-checkbox:indeterminate {
      border: 1px solid #000;
    }

    .web-row.todo-status-filter-actions {
      justify-content: center;
      gap: 0.65rem;
      margin-top: 1rem;
    }

    .web-stack.todo-status-filter-display-options {
      gap: 0.2rem;
    }
  `,
} as const;

function listRefresh(representation: ListRepresentation): WebRefreshPayload {
  return {
    command: representation.meta.command,
    subcommand: 'list',
    arguments: { ...representation.data.listInvocation.arguments },
    options: { ...representation.data.listInvocation.options },
  };
}

function prioritizeRefresh(
  representation: ListRepresentation,
): WebRefreshPayload {
  const rootId = representation.data.scope?.rootId ?? null;
  const returnRoot = rootId ?? 'root';

  return {
    command: representation.meta.command,
    subcommand: 'pick',
    arguments: {
      ...(rootId === null ? {} : { parentId: rootId }),
      duelArgs: ['web', 'prioritizeFlow', 'returnRoot', String(returnRoot)],
    },
    options: {},
  };
}

function activeSiblingCount(
  representation: ListRepresentation,
  parentId: number | null,
): number {
  return representation.data.items.filter(
    (item) => item.parentId === parentId && item.status !== 'done',
  ).length;
}

function siblingGroupRefresh(params: {
  representation: ListRepresentation;
  parentId: number | null;
  activeDelta: number;
}): WebRefreshPayload {
  if (
    params.representation.data.listInvocation.options[
      SKIP_PRIORITIZE_REFRESH_OPTION
    ] === true
  ) {
    return listRefresh(params.representation);
  }

  if (
    params.parentId !== null &&
    activeSiblingCount(params.representation, params.parentId) +
      params.activeDelta >=
      2
  ) {
    return prioritizeRefresh(params.representation);
  }

  return listRefresh(params.representation);
}

function rowHighlightTargetId(itemId: number): string {
  return `todo-row-${itemId}`;
}

function listRefreshHighlightingCreatedTodo(
  representation: ListRepresentation,
  underParentId: number | null,
): WebRefreshPayload {
  return {
    ...siblingGroupRefresh({
      representation,
      parentId: underParentId,
      activeDelta: 1,
    }),
    highlightTargetIdFromOutput: {
      pattern: 'Todo created: #(\\d+)',
      template: 'todo-row-$1',
    },
    ...(underParentId === null
      ? {}
      : { expandTreeItemIds: [`todo-tree-item-${underParentId}`] }),
  };
}

function listRefreshHighlightingTodo(
  representation: ListRepresentation,
  itemId: number,
): WebRefreshPayload {
  const item = representation.data.items.find(
    (candidate) => candidate.id === itemId,
  );

  return {
    ...(item
      ? siblingGroupRefresh({
          representation,
          parentId: item.parentId,
          activeDelta: 0,
        })
      : prioritizeRefresh(representation)),
    highlightTargetIds: [rowHighlightTargetId(itemId)],
  };
}

function listRefreshHighlightingMovedTodo(
  representation: ListRepresentation,
  itemId: number,
): WebRefreshPayload {
  return {
    ...listRefreshHighlightingTodo(representation, itemId),
    expandTreeItemIdFromOption: {
      option: 'under',
      template: 'todo-tree-item-$1',
    },
  };
}

function normalizeStatusFilters(value: unknown): TodoListFilterStatus[] {
  const rawValues = Array.isArray(value)
    ? value
    : value === undefined
      ? []
      : [value];

  const selected = new Set<TodoListFilterStatus>();

  for (const raw of rawValues) {
    if (raw === 'all') {
      return TODO_LIST_FILTER_STATUSES.map((entry) => entry.status);
    }

    if (raw === 'pending' || raw === 'in_progress' || raw === 'done') {
      selected.add(raw);
    }
  }

  return selected.size > 0
    ? TODO_LIST_FILTER_STATUSES.map((entry) => entry.status).filter((status) =>
        selected.has(status),
      )
    : [...DEFAULT_TODO_LIST_FILTER_STATUSES];
}

function hasExplicitStatusFilter(representation: ListRepresentation): boolean {
  return representation.data.listInvocation.options.status !== undefined;
}

function statusFilterListAction(
  representation: ListRepresentation,
  statuses: TodoListFilterStatus[],
): WebAction {
  const options = { ...representation.data.listInvocation.options };

  if (isDefaultStatusFilter(statuses)) {
    delete options.status;
  } else {
    options.status = statuses;
  }

  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'list',
    arguments: { ...representation.data.listInvocation.arguments },
    options,
    recordInTimeline: false,
    revealIds: [STATUS_FILTER_REVEAL_ID],
  };
}

type BooleanListOptionActionProps = {
  representation: ListRepresentation;
  optionName: string;
  enabled: boolean;
};

function booleanListOptionAction({
  representation,
  optionName,
  enabled,
}: BooleanListOptionActionProps): WebAction {
  const options = { ...representation.data.listInvocation.options };

  if (enabled) {
    options[optionName] = true;
  } else {
    delete options[optionName];
  }

  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'list',
    arguments: { ...representation.data.listInvocation.arguments },
    options,
    recordInTimeline: false,
    revealIds: [STATUS_FILTER_REVEAL_ID],
  };
}

function isDefaultStatusFilter(statuses: TodoListFilterStatus[]): boolean {
  if (statuses.length !== DEFAULT_TODO_LIST_FILTER_STATUSES.length) {
    return false;
  }

  return DEFAULT_TODO_LIST_FILTER_STATUSES.every((status) =>
    statuses.includes(status),
  );
}

function toggleStatusFilterAction(
  representation: ListRepresentation,
  status: TodoListFilterStatus,
): WebAction {
  const selected = normalizeStatusFilters(
    representation.data.listInvocation.options.status,
  );

  const next = selected.includes(status)
    ? selected.filter((item) => item !== status)
    : [...selected, status];

  return statusFilterListAction(representation, next);
}

function statusCheckboxNode(status: TodoListFilterStatus): WebNode {
  return {
    type: 'element',
    tag: 'checkbox',
    props: {
      checked: status === 'done',
      ...(status === 'in_progress' ? { indeterminate: true } : {}),
      disabled: true,
      className: 'web-checkbox--retro todo-status-menu-checkbox',
    },
  };
}

function statusOptionChildren(
  status: TodoListFilterStatus,
  label: string,
): WebNode[] {
  return [
    statusCheckboxNode(status),
    {
      type: 'element',
      tag: 'text',
      children: [{ type: 'text', value: label }],
    },
  ];
}

function optionCheckboxNode(checked: boolean): WebNode {
  return {
    type: 'element',
    tag: 'checkbox',
    props: {
      checked,
      disabled: true,
      className: 'web-checkbox--retro todo-status-menu-checkbox',
    },
  };
}

function booleanFilterChoiceNode(params: {
  representation: ListRepresentation;
  optionName: string;
  label: string;
}): WebNode {
  const checked =
    params.representation.data.listInvocation.options[params.optionName] ===
    true;

  return {
    type: 'element',
    tag: 'button',
    props: {
      label: params.label,
      className: `todo-status-filter-choice${checked ? ' is-selected' : ''}`,
      storyTargetId: `todo-filter-${params.optionName}`,
      action: booleanListOptionAction({
        representation: params.representation,
        optionName: params.optionName,
        enabled: !checked,
      }),
    },
    children: [
      optionCheckboxNode(checked),
      {
        type: 'element',
        tag: 'text',
        children: [{ type: 'text', value: params.label }],
      },
    ],
  };
}

function buildStatusFilterPanel(
  representation: ListRepresentation,
  hiddenUntilRevealed: boolean,
): WebNode {
  const selected = normalizeStatusFilters(
    representation.data.listInvocation.options.status,
  );

  return {
    type: 'element',
    tag: 'stack',
    props: {
      className: 'todo-status-filter-panel',
      gap: 'sm',
      revealId: STATUS_FILTER_REVEAL_ID,
      ...(hiddenUntilRevealed ? { hiddenUntilRevealed: true } : {}),
    },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { className: 'todo-status-filter-label' },
        children: [{ type: 'text', value: 'Status Filter' }],
      },
      {
        type: 'element',
        tag: 'row',
        props: {
          className:
            'todo-status-filter-choices todo-status-filter-status-options',
        },
        children: TODO_LIST_FILTER_STATUSES.map(
          ({ status, label }): WebNode => {
            const checked = selected.includes(status);
            const disabled = checked && selected.length === 1;

            return {
              type: 'element',
              tag: 'button',
              props: {
                label,
                className: `todo-status-filter-choice${checked ? ' is-selected' : ''}`,
                action: disabled
                  ? undefined
                  : toggleStatusFilterAction(representation, status),
              },
              children: statusOptionChildren(status, label),
            };
          },
        ),
      },
      {
        type: 'element',
        tag: 'text',
        props: { className: 'todo-status-filter-label' },
        children: [{ type: 'text', value: 'View Options' }],
      },
      {
        type: 'element',
        tag: 'stack',
        props: { className: 'todo-status-filter-display-options' },
        children: [
          booleanFilterChoiceNode({
            representation,
            optionName: 'champion',
            label: 'Show only champions',
          }),
          booleanFilterChoiceNode({
            representation,
            optionName: 'flat',
            label: 'Show in flat form',
          }),
        ],
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'todo-status-filter-actions' },
        children: [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Close',
              className: 'web-button--link',
              action: hideInlineAddFormAction(STATUS_FILTER_REVEAL_ID),
            },
          },
        ],
      },
    ],
  };
}

function inlineAddRevealId(itemId: number, kind: 'child' | 'sibling'): string {
  return `todo-inline-add-${kind}-${itemId}`;
}

function inlineUpdateRevealId(itemId: number): string {
  return `todo-inline-update-${itemId}`;
}

function inlineMoveRevealId(itemId: number): string {
  return `todo-inline-move-${itemId}`;
}

function todoSettingsAction(command: string): WebAction {
  return {
    type: 'command',
    command,
    subcommand: 'settings',
    arguments: {},
    options: {},
    surface: 'modal',
    modalTitle: 'Todo AI backend and model selection',
    recordInTimeline: false,
  };
}

function aiConfigurationAction(): WebAction {
  return {
    type: 'command',
    command: 'skills',
    subcommand: 'manager',
    arguments: {},
    options: {},
    surface: 'modal',
    modalTitle: 'AI Configuration',
    recordInTimeline: false,
  };
}

function linkButton(label: string, action: WebAction): WebNode {
  return {
    type: 'element',
    tag: 'button',
    props: {
      label,
      className: 'web-button--link',
      action,
    },
    children: [],
  };
}

function aiIncludeOption(props: {
  name: string;
  checked: boolean;
  linkLabel: string;
  action: WebAction;
  suffix: string | null;
}): WebNode {
  return {
    type: 'element',
    tag: 'row',
    props: { gap: 'xs', itemAlign: 'center' },
    children: [
      {
        type: 'element',
        tag: 'checkbox',
        props: {
          formFieldName: props.name,
          checked: props.checked,
          className: 'web-checkbox--retro',
        },
        children: [],
      },
      { type: 'text', value: 'Include' },
      linkButton(props.linkLabel, props.action),
      ...(props.suffix ? [{ type: 'text' as const, value: props.suffix }] : []),
    ],
  };
}

/** Builds the transparent minimize/expand chrome button for the Edit with AI panel. */
function aiPromptToggleButton(props: { mode: 'minimize' | 'expand' }): WebNode {
  const isMinimize = props.mode === 'minimize';

  return {
    type: 'element',
    tag: 'button',
    props: {
      label: '',
      className: `web-button--link todo-ai-prompt-toggle card-head-chrome-btn ${
        isMinimize ? 'card-head-minimize' : 'card-head-expand'
      }`,
      ariaLabel: isMinimize ? 'Minimize Edit with AI' : 'Expand Edit with AI',
      title: isMinimize ? 'Minimize' : 'Expand',
      ...(isMinimize
        ? { hiddenWhenToggleKey: AI_PROMPT_COLLAPSED_TOGGLE_KEY }
        : { visibleWhenToggleKey: AI_PROMPT_COLLAPSED_TOGGLE_KEY }),
      action: {
        type: 'clientAction',
        action: 'web.toggle',
        payload: { key: AI_PROMPT_COLLAPSED_TOGGLE_KEY },
      },
    },
  };
}

/** Generic `form` + `textField` + `button` (submit); `WebAction` is merged with FormData on the client. */
function buildListAiCommandForm(
  representation: ListRepresentation,
  context: TodoListWebContext,
): WebNode {
  const command = representation.meta.command;
  const li = representation.data.listInvocation;
  const r = listRefresh(representation);

  const settings =
    context.aiSettings ??
    ({
      backend: null,
      modelSource: 'core',
      model: null,
      runtimeContext: false,
      workspaceInstructions: false,
      agentsInstructions: false,
      userInstructions: '',
      includeUserInstructions: true,
    } satisfies TodoAiSettings);

  const defaults =
    context.agentDefaults ??
    ({
      backend: 'opencode',
      provider: 'local',
      modelSource: 'core',
      model: null,
      effectiveModel: 'opencode/big-pickle',
      workspaceTarget: 'parent',
    } satisfies PluginAgentDefaults);

  const backend = settings.backend ?? defaults.backend;
  const source = settings.modelSource || defaults.modelSource || 'core';

  const model =
    context.effectiveModel ?? settings.model ?? defaults.effectiveModel;

  return {
    type: 'element',
    tag: 'form',
    props: {
      className:
        'web-form web-form--stacked web-form--ai-prompt todo-ai-prompt-form',
      formOptionFieldNames: [
        'include_user_instructions',
        'runtime_context',
        'workspace_instructions',
        'agents_instructions',
      ],
      action: {
        type: 'command',
        command,
        subcommand: 'ai',
        arguments: { prompt: '' },
        options: { save_selections: true },
        recordInTimeline: true,
        refresh: {
          command: r.command,
          subcommand: r.subcommand,
          arguments: { ...li.arguments },
          options: { ...li.options },
        },
      },
    },
    children: [
      {
        type: 'element',
        tag: 'row',
        props: {
          className: 'todo-ai-prompt-header',
          itemAlign: 'center',
        },
        children: [
          {
            type: 'element',
            tag: 'text',
            props: { className: 'todo-status-filter-label' },
            children: [{ type: 'text', value: 'Edit with AI' }],
          },
          aiPromptToggleButton({ mode: 'minimize' }),
          aiPromptToggleButton({ mode: 'expand' }),
        ],
      },
      {
        type: 'element',
        tag: 'stack',
        props: {
          gap: 'xs',
          className: 'todo-ai-prompt-body',
          hiddenWhenToggleKey: AI_PROMPT_COLLAPSED_TOGGLE_KEY,
        },
        children: [
          {
            type: 'element',
            tag: 'row',
            props: { gap: 'xs', itemAlign: 'center' },
            children: [
              {
                type: 'text',
                value: `Backend ${backend}, Source ${source}, Model ${model}`,
              },
              linkButton('Manage', todoSettingsAction(command)),
            ],
          },
          aiIncludeOption({
            name: 'include_user_instructions',
            checked: settings.includeUserInstructions,
            linkLabel: 'Todo User Instructions',
            action: todoSettingsAction(command),
            suffix: settings.userInstructions ? null : '(empty)',
          }),
          {
            type: 'element',
            tag: 'textArea',
            props: {
              formFieldName: 'prompt',
              inputPlaceholder:
                'Add or edit items using a prompt like "Add items from the file.md"',
              maxRows: 4,
              storyTargetId: 'todo-ai-prompt-text',
            },
          },
          aiIncludeOption({
            name: 'runtime_context',
            checked: settings.runtimeContext,
            linkLabel: 'Runtime Context',
            action: aiConfigurationAction(),
            suffix: null,
          }),
          aiIncludeOption({
            name: 'workspace_instructions',
            checked: settings.workspaceInstructions,
            linkLabel: 'Workspace Instructions',
            action: aiConfigurationAction(),
            suffix: null,
          }),
          aiIncludeOption({
            name: 'agents_instructions',
            checked: settings.agentsInstructions,
            linkLabel: 'AGENTS.md Instructions',
            action: aiConfigurationAction(),
            suffix: null,
          }),
          {
            type: 'element',
            tag: 'row',
            props: { className: 'web-form__actions' },
            children: [
              {
                type: 'element',
                tag: 'button',
                props: {
                  label: 'Run AI',
                  htmlType: 'submit',
                  storyTargetId: 'todo-ai-prompt-submit',
                },
              },
            ],
          },
        ],
      },
    ],
  };
}

/** Title text for a todo id (for generic `optionHints.under.hint`). */
function todoTitleForUnderId(
  representation: ListRepresentation,
  underId: number,
): string {
  const row = representation.data.items.find((i) => i.id === underId);

  return row ? row.text.replace(/\s+/g, ' ').trim().slice(0, 200) : '?';
}

function revealInlineAddFormAction(
  targetId: string,
  expandTreeItemId: string | null,
): WebAction {
  return {
    type: 'reveal',
    targetId,
    ...(expandTreeItemId === null
      ? {}
      : { expandTreeItemIds: [expandTreeItemId] }),
  };
}

function hideInlineAddFormAction(targetId: string): WebAction {
  return {
    type: 'hideReveal',
    targetId,
  };
}

function toggleRevealAction(targetId: string): WebAction {
  return {
    type: 'toggleReveal',
    targetId,
  };
}

type BuildInlineTodoAddFormProps = {
  representation: ListRepresentation;
  revealId: string;
  underParentId: number | null;
  placeholder: string;
};

type BuildInlineTodoUpdateFormProps = {
  representation: ListRepresentation;
  item: ListItem;
};

type MoveDestinationChoices = {
  choices: string[];
  choiceLabels: Record<string, string>;
};

function descendantIdsForItem(
  representation: ListRepresentation,
  item: ListItem,
): Set<number> {
  const descendants = new Set<number>();
  const childrenByParentId = new Map<number, ListItem[]>();

  for (const row of representation.data.items) {
    if (row.parentId === null) {
      continue;
    }

    const children = childrenByParentId.get(row.parentId) ?? [];
    children.push(row);
    childrenByParentId.set(row.parentId, children);
  }

  const stack = [...(childrenByParentId.get(item.id) ?? [])];
  while (stack.length > 0) {
    const next = stack.pop();

    if (next === undefined || descendants.has(next.id)) {
      continue;
    }

    descendants.add(next.id);
    stack.push(...(childrenByParentId.get(next.id) ?? []));
  }

  return descendants;
}

function moveDestinationChoices(
  representation: ListRepresentation,
  item: ListItem,
): MoveDestinationChoices {
  const descendants = descendantIdsForItem(representation, item);
  const choices = [''];
  const choiceLabels: Record<string, string> = { '': 'Top level' };

  for (const row of representation.data.items) {
    if (row.id === item.id || descendants.has(row.id)) {
      continue;
    }

    const value = String(row.id);
    choices.push(value);

    choiceLabels[value] =
      `${'--'.repeat(row.depth)}${row.depth > 0 ? ' ' : ''}#${row.id} ${row.text}`;
  }

  return { choices, choiceLabels };
}

/** Inline widget form for `/… add`; `underParentId` is `--under` (omit when `null`, e.g. root sibling). */
function buildInlineTodoAddForm({
  representation,
  revealId,
  underParentId,
  placeholder,
}: BuildInlineTodoAddFormProps): WebNode {
  const refresh = listRefreshHighlightingCreatedTodo(
    representation,
    underParentId,
  );

  const command = representation.meta.command;

  return {
    type: 'element',
    tag: 'form',
    props: {
      className: 'web-form web-form--stacked todo-inline-add-form',
      revealId,
      hiddenUntilRevealed: true,
      action: {
        type: 'command',
        command,
        subcommand: 'add',
        arguments: { text: '' },
        options: underParentId === null ? {} : { under: underParentId },
        recordInTimeline: false,
        refresh,
      },
    },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { tone: 'muted', size: 'sm' },
        children: [
          {
            type: 'text',
            value:
              underParentId === null
                ? 'Add a top-level sibling.'
                : `Add under #${underParentId}: ${todoTitleForUnderId(representation, underParentId)}`,
          },
        ],
      },
      {
        type: 'element',
        tag: 'textField',
        props: {
          formFieldName: 'text',
          inputPlaceholder: placeholder,
          autoFocus: true,
          storyTargetId: 'todo-add-text',
        },
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'web-form__actions', gap: 'sm' },
        children: [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Add',
              htmlType: 'submit',
              storyTargetId: 'todo-add-submit',
            },
          },
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Close',
              className: 'web-button',
              action: hideInlineAddFormAction(revealId),
            },
          },
        ],
      },
    ],
  };
}

function buildInlineTodoUpdateForm({
  representation,
  item,
}: BuildInlineTodoUpdateFormProps): WebNode {
  const revealId = inlineUpdateRevealId(item.id);

  return {
    type: 'element',
    tag: 'form',
    props: {
      className: 'web-form web-form--stacked todo-inline-add-form',
      revealId,
      hiddenUntilRevealed: true,
      action: {
        type: 'command',
        command: representation.meta.command,
        subcommand: 'update',
        arguments: { id: item.id, field: 'todo', value: '' },
        options: {},
        recordInTimeline: false,
        refresh: listRefreshHighlightingTodo(representation, item.id),
      },
    },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { tone: 'muted', size: 'sm' },
        children: [{ type: 'text', value: `Update #${item.id}` }],
      },
      {
        type: 'element',
        tag: 'textField',
        props: {
          formFieldName: 'value',
          inputPlaceholder: 'Todo title',
          value: item.text,
          autoFocus: true,
        },
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'web-form__actions', gap: 'sm' },
        children: [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Update',
              htmlType: 'submit',
            },
          },
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Close',
              className: 'web-button',
              action: hideInlineAddFormAction(revealId),
            },
          },
        ],
      },
    ],
  };
}

function buildInlineTodoMoveForm(
  representation: ListRepresentation,
  item: ListItem,
  destinations: MoveDestinationChoices | null,
): WebNode {
  const revealId = inlineMoveRevealId(item.id);

  return {
    type: 'element',
    tag: 'form',
    props: {
      className: 'web-form web-form--stacked todo-inline-add-form',
      revealId,
      hiddenUntilRevealed: true,
      formOptionFieldNames: ['under'],
      action: {
        type: 'command',
        command: representation.meta.command,
        subcommand: 'move',
        arguments: { id: item.id },
        options: {},
        recordInTimeline: false,
        refresh: listRefreshHighlightingMovedTodo(representation, item.id),
      },
    },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { tone: 'muted', size: 'sm' },
        children: [
          {
            type: 'text',
            value: destinations
              ? `Move #${item.id} under:`
              : `Move #${item.id} under todo ID (leave blank for top level):`,
          },
        ],
      },
      {
        type: 'element',
        tag: destinations ? 'select' : 'textField',
        props: {
          formFieldName: 'under',
          ...(destinations ?? {}),
          value: item.parentId === null ? '' : String(item.parentId),
          autoFocus: true,
        },
      },
      {
        type: 'element',
        tag: 'row',
        props: { className: 'web-form__actions', gap: 'sm' },
        children: [
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Move',
              htmlType: 'submit',
            },
          },
          {
            type: 'element',
            tag: 'button',
            props: {
              label: 'Close',
              className: 'web-button',
              action: hideInlineAddFormAction(revealId),
            },
          },
        ],
      },
    ],
  };
}

function buildEmptyTodoListPrompt(representation: ListRepresentation): WebNode {
  const filtered = hasExplicitStatusFilter(representation);

  return {
    type: 'element',
    tag: 'stack',
    props: { gap: 'sm' },
    children: [
      {
        type: 'element',
        tag: 'text',
        props: { tone: 'muted' },
        children: [
          {
            type: 'text',
            value: filtered ? 'No todos matching filter.' : 'No todos yet.',
          },
        ],
      },
    ],
  };
}

function buildRootTodoAddControls(representation: ListRepresentation): WebNode {
  return {
    type: 'element',
    tag: 'stack',
    props: { gap: 'xs', className: 'todo-root-add-stack' },
    children: [
      {
        type: 'element',
        tag: 'button',
        props: {
          label: 'Add a new root item',
          className: 'todo-new-root-button',
          storyTargetId: 'todo-new-root',
          action: revealInlineAddFormAction(ROOT_ADD_REVEAL_ID, null),
        },
      },
      buildInlineTodoAddForm({
        representation,
        revealId: ROOT_ADD_REVEAL_ID,
        underParentId: null,
        placeholder: 'New todo',
      }),
    ],
  };
}

/** Inline hint while focused: link runs `unfocus` (title is visible in the list above). */
export function buildFocusedScopeWebNode(
  params: BuildFocusedScopeWebNodeProps,
): WebNode {
  const unfocusAction: WebAction = {
    type: 'command',
    command: params.commandAlias,
    subcommand: 'unfocus',
    arguments: {},
    options: {},
    ...(params.refresh !== null ? { refresh: params.refresh } : {}),
  };

  return {
    type: 'element',
    tag: 'text',
    props: {
      size: 'sm',
    },
    children: [
      {
        type: 'element',
        tag: 'button',
        props: {
          label: 'unfocus',
          action: unfocusAction,
          className: 'web-button--link',
        },
      },
      { type: 'text', value: ' to see the whole list' },
    ],
  };
}

function scoreLabel(): string | undefined {
  return undefined;
}

function setTodoPendingAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  const refresh = listRefreshHighlightingTodo(representation, item.id);
  const command = representation.meta.command;

  return {
    type: 'command',
    command,
    subcommand: 'update',
    arguments: {
      id: item.id,
      field: 'status',
      value: 'pending',
    },
    options: {},
    recordInTimeline: false,
    refresh,
  };
}

function setTodoInProgressAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'start',
    arguments: { id: item.id },
    options: {},
    recordInTimeline: false,
    refresh: listRefreshHighlightingTodo(representation, item.id),
  };
}

function childRemovedRefresh(
  representation: ListRepresentation,
  item: ListItem,
): WebRefreshPayload {
  if (item.parentId === null) {
    return prioritizeRefresh(representation);
  }

  return {
    ...siblingGroupRefresh({
      representation,
      parentId: item.parentId,
      activeDelta: item.status === 'done' ? 0 : -1,
    }),
    highlightTargetIds: [rowHighlightTargetId(item.parentId)],
  };
}

function setTodoDoneAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'done',
    arguments: { id: item.id },
    options: {},
    recordInTimeline: false,
    refresh: childRemovedRefresh(representation, item),
  };
}

function deleteTodoAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'delete',
    arguments: { id: item.id },
    options: {},
    refresh: childRemovedRefresh(representation, item),
  };
}

function focusTodoAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'focus',
    arguments: { id: item.id },
    options: {},
    refresh: listRefresh(representation),
  };
}

function duelTodoAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  const returnRoot = representation.data.scope?.rootId ?? 'root';

  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'pick',
    arguments: {
      parentId: item.id,
      duelArgs: ['web', 'prioritize', 'returnRoot', String(returnRoot)],
    },
    options: {},
    recordInTimeline: false,
  };
}

function preservedListOptionsWithoutPrioritize(
  representation: ListRepresentation,
): Record<string, unknown> {
  const options: Record<string, unknown> = {
    ...representation.data.listInvocation.options,
  };

  delete options.prioritize;

  return options;
}

function prioritizeTodoAction(representation: ListRepresentation): WebAction {
  const rootId = representation.data.scope?.rootId ?? null;
  const returnRoot = rootId ?? 'root';

  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'pick',
    arguments: {
      ...(rootId === null ? {} : { parentId: rootId }),
      duelArgs: [
        'web',
        'prioritizeFlow',
        'returnRoot',
        String(returnRoot),
        'mode',
        'reorder',
      ],
    },
    options: {},
    recordInTimeline: false,
  };
}

function donePrioritizeAction(representation: ListRepresentation): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'list',
    arguments: { ...representation.data.listInvocation.arguments },
    options: preservedListOptionsWithoutPrioritize(representation),
    presentation: 'run',
    recordInTimeline: false,
  };
}

function needsPrioritization(representation: ListRepresentation): boolean {
  return (
    representation.data.items.filter((item) => item.status !== 'done').length >=
    2
  );
}

function buildPrioritizeButton(
  representation: ListRepresentation,
): WebNode | null {
  if (representation.data.prioritizing) {
    return {
      type: 'element',
      tag: 'button',
      props: {
        label: 'Done Prioritize',
        className: 'todo-new-root-button',
        storyTargetId: 'todo-prioritize-done',
        action: donePrioritizeAction(representation),
      },
    };
  }

  if (!needsPrioritization(representation)) {
    return null;
  }

  return {
    type: 'element',
    tag: 'button',
    props: {
      label: 'Prioritize',
      className: 'todo-new-root-button',
      storyTargetId: 'todo-prioritize',
      action: prioritizeTodoAction(representation),
    },
  };
}

function copyToClipboardAction(text: string): WebAction {
  return {
    type: 'clientAction',
    action: 'clipboard.writeText',
    payload: { text },
  };
}

function todoDetailsAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'show',
    arguments: { id: item.id },
    options: {
      listContext: JSON.stringify(representation.data.listInvocation),
    },
    surface: 'modal',
    modalTitle: `Todo #${item.id} details`,
    recordInTimeline: false,
  };
}

function todoItemVisibleSubtreeText(
  representation: ListRepresentation,
  item: ListItem,
): string {
  const startIndex = representation.data.items.findIndex(
    (candidate) => candidate.id === item.id,
  );

  if (startIndex < 0) {
    return `${TODO_TEXT_STATUS[item.status]} ${item.text} #${item.id}`;
  }

  const items = representation.data.items;
  const baseDepth = items[startIndex].depth;
  const lines: string[] = [];

  for (let index = startIndex; index < items.length; index += 1) {
    const current = items[index];

    if (index > startIndex && current.depth <= baseDepth) {
      break;
    }

    const relativeDepth = Math.max(0, current.depth - baseDepth);
    const indent = '  '.repeat(relativeDepth);
    const status = TODO_TEXT_STATUS[current.status] ?? '[ ]';

    lines.push(`${indent}${status} ${current.text} #${current.id}`);
  }

  return lines.join('\n');
}

function visibleTodoBoardText(representation: ListRepresentation): string {
  if (representation.data.items.length === 0) {
    return '';
  }

  const baseDepth = Math.min(
    ...representation.data.items.map((item) => item.depth),
  );

  return representation.data.items
    .map((item) => {
      const relativeDepth = Math.max(0, item.depth - baseDepth);
      const indent = '  '.repeat(relativeDepth);
      const status = TODO_TEXT_STATUS[item.status] ?? '[ ]';

      return `${indent}${status} ${item.text} #${item.id}`;
    })
    .join('\n');
}

function renderTodoRowActionsMenu(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode {
  const addChildRevealId = inlineAddRevealId(item.id, 'child');
  const addSiblingRevealId = inlineAddRevealId(item.id, 'sibling');
  const treeItemId = `todo-tree-item-${item.id}`;
  const subtreeText = todoItemVisibleSubtreeText(representation, item);

  const copySubtree =
    !paged || Buffer.byteLength(subtreeText) <= TODO_COPY_BYTES;

  return {
    type: 'element',
    tag: 'overflowMenu',
    props: {
      label: '\u22EE',
      buttonVariant: 'icon',
      storyTargetId: `todo-row-actions-${item.id}`,
    },
    children: [
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Add child…',
          storyTargetId: `todo-add-child-${item.id}`,
          action: revealInlineAddFormAction(addChildRevealId, treeItemId),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Add sibling…',
          storyTargetId: `todo-add-sibling-${item.id}`,
          action: revealInlineAddFormAction(addSiblingRevealId, treeItemId),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Focus on',
          action: focusTodoAction(representation, item),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Pick a winner',
          storyTargetId: `todo-duel-${item.id}`,
          action: duelTodoAction(representation, item),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: `Copy #${item.id}`,
          action: copyToClipboardAction(`#${item.id}`),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: copySubtree ? 'Copy as text' : 'Copy this todo as text',
          action: copyToClipboardAction(
            copySubtree
              ? subtreeText
              : `${TODO_TEXT_STATUS[item.status]} ${item.text} #${item.id}`,
          ),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Details…',
          action: todoDetailsAction(representation, item),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Update…',
          action: revealInlineAddFormAction(
            inlineUpdateRevealId(item.id),
            treeItemId,
          ),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Move…',
          action: revealInlineAddFormAction(
            inlineMoveRevealId(item.id),
            treeItemId,
          ),
        },
      },
      {
        type: 'element',
        tag: 'menuItem',
        props: {
          label: 'Delete',
          tone: 'danger',
          action: deleteTodoAction(representation, item),
        },
      },
    ],
  };
}

function renderTodoItemRow(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode {
  const title = `${item.isPriorityWinner ? '🏆 ' : ''}${item.text}`;

  const mainChildren: WebNode[] = [
    {
      type: 'element',
      tag: 'row',
      props: {
        className: 'todo-item-main-row',
      },
      children: [
        {
          type: 'element',
          tag: 'text',
          props: { weight: 'normal', className: 'todo-item-title' },
          children: [
            { type: 'text', value: title },
            {
              type: 'element',
              tag: 'text',
              props: {
                tone: 'muted',
                size: 'sm',
                className: 'todo-item-id',
              },
            },
          ],
        },
        ...(scoreLabel()
          ? [
              {
                type: 'element' as const,
                tag: 'badge' as const,
                props: {
                  label: scoreLabel()!,
                  tone: 'muted' as const,
                  size: 'sm' as const,
                },
              },
            ]
          : []),
        ...(item.description?.trim()
          ? [
              {
                type: 'element' as const,
                tag: 'button' as const,
                props: {
                  label: '📝',
                  ariaLabel: `View details for #${item.id}`,
                  title: `View details for #${item.id}`,
                  className: 'todo-details-trigger',
                  action: todoDetailsAction(representation, item),
                },
              },
            ]
          : []),
      ],
    },
  ];

  if (representation.data.showDescriptions && item.description?.trim()) {
    for (const line of item.description.trim().split('\n')) {
      mainChildren.push({
        type: 'element',
        tag: 'text',
        props: {
          tone: 'muted',
          size: 'sm',
        },
        children: descriptionNodes(line, representation.meta.command),
      });
    }
  }

  return {
    type: 'element',
    tag: 'row',
    props: {
      className: [
        'todo-item-row',
        item.isChampion ? 'todo-item-row--champion' : null,
        item.isPriorityWinner ? 'todo-item-row--winner' : null,
      ]
        .filter((value): value is string => value !== null)
        .join(' '),
      storyTargetId: `todo-row-${item.id}`,
    },
    children: [
      {
        type: 'element',
        tag: 'overflowMenu',
        props: {
          label: 'Set todo status',
          checked: item.status === 'done',
          ...(item.status === 'in_progress' ? { indeterminate: true } : {}),
          className: 'todo-status-trigger web-checkbox--retro',
          ui: 'todo-status-menu',
        },
        children: [
          ...(item.status === 'pending'
            ? []
            : [
                {
                  type: 'element' as const,
                  tag: 'menuItem' as const,
                  props: {
                    label: 'Set as pending',
                    action: setTodoPendingAction(representation, item),
                  },
                  children: statusOptionChildren('pending', 'Pending'),
                },
              ]),
          ...(item.status === 'in_progress'
            ? []
            : [
                {
                  type: 'element' as const,
                  tag: 'menuItem' as const,
                  props: {
                    label: 'Set as in progress',
                    action: setTodoInProgressAction(representation, item),
                  },
                  children: statusOptionChildren('in_progress', 'In Progress'),
                },
              ]),
          ...(item.status === 'done'
            ? []
            : [
                {
                  type: 'element' as const,
                  tag: 'menuItem' as const,
                  props: {
                    label: 'Set as done',
                    action: setTodoDoneAction(representation, item),
                  },
                  children: statusOptionChildren('done', 'Done'),
                },
              ]),
        ],
      },
      {
        type: 'element',
        tag: 'stack',
        props: { className: 'todo-item-content' },
        children: mainChildren,
      },
      renderTodoRowActionsMenu(representation, item, paged),
    ],
  };
}

function renderTreeItemSummary(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode {
  return renderTodoItemRow(representation, item, paged);
}

function renderTreeItemBody(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode[] {
  return [
    buildInlineTodoAddForm({
      representation,
      revealId: inlineAddRevealId(item.id, 'child'),
      underParentId: item.id,
      placeholder: 'New child todo',
    }),
    buildInlineTodoAddForm({
      representation,
      revealId: inlineAddRevealId(item.id, 'sibling'),
      underParentId: item.parentId,
      placeholder: 'New sibling todo',
    }),
    buildInlineTodoUpdateForm({ representation, item }),
    paged
      ? todoFragment({
          label: 'Load move form',
          autoLoad: true,
          revealId: inlineMoveRevealId(item.id),
          read: (signal) => {
            signal.throwIfAborted();

            const form = buildInlineTodoMoveForm(
              representation,
              item,
              moveDestinationChoices(representation, item),
            );

            return [
              nodeBytes(form) <= TODO_PAGE_BYTES
                ? form
                : buildInlineTodoMoveForm(representation, item, null),
            ];
          },
        })
      : buildInlineTodoMoveForm(
          representation,
          item,
          moveDestinationChoices(representation, item),
        ),
  ];
}

function renderFlatTodoItem(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode {
  return {
    type: 'element',
    tag: 'stack',
    props: {
      gap: 'xs',
    },
    children: [
      renderTodoItemRow(representation, item, paged),
      ...renderTreeItemBody(representation, item, paged),
    ],
  };
}

const TODO_PAGE_ROWS = 16;
const TODO_PAGE_BYTES = 96 * 1024;
const TODO_COPY_BYTES = 32 * 1024;

function nodeBytes(node: WebNode): number {
  return Buffer.byteLength(JSON.stringify(node));
}

function todoFragment(props: {
  label: string;
  autoLoad: boolean;
  revealId: string | null;
  read: (signal: AbortSignal) => WebNode[];
}): WebNode {
  return {
    type: 'element',
    tag: 'fragment',
    props: {
      fragmentId: registerWebFragment((signal) => ({
        nodes: props.read(signal),
      })),
      label: props.label,
      ...(props.autoLoad ? { fragmentAutoLoad: true } : {}),
      ...(props.revealId
        ? { revealId: props.revealId, hiddenUntilRevealed: true }
        : {}),
    },
  };
}

type TodoPageRequest<T> = {
  rows: T[];
  index: number;
  render: (row: T) => WebNode;
  fallback: (row: T) => WebNode;
  signal: AbortSignal | null;
};

function renderTodoPage<T>({
  rows,
  index,
  render,
  fallback,
  signal,
}: TodoPageRequest<T>): WebNode[] {
  const nodes: WebNode[] = [];
  let bytes = 0;

  while (index < rows.length && nodes.length < TODO_PAGE_ROWS) {
    signal?.throwIfAborted();
    const row = rows[index];
    let node = render(row);
    let size = nodeBytes(node) + 1;

    if (size > TODO_PAGE_BYTES) {
      node = fallback(row);
      size = nodeBytes(node) + 1;
    }

    if (bytes + size > TODO_PAGE_BYTES && nodes.length > 0) {
      break;
    }

    nodes.push(node);
    bytes += size;
    index++;
  }

  if (index < rows.length) {
    nodes.push(
      todoFragment({
        label: 'Load more',
        autoLoad: false,
        revealId: null,
        read: (signal) =>
          renderTodoPage({ rows, index, render, fallback, signal }),
      }),
    );
  }

  return nodes;
}

function oversizedTodoRow(
  representation: ListRepresentation,
  item: ListItem,
): WebNode {
  return linkButton(
    `Open todo #${item.id} (too large for list)`,
    todoDetailsAction(representation, item),
  );
}

function renderTodoTreePage(props: {
  representation: ListRepresentation;
  tree: TodoTreeNode<ListItem>[];
  focusedTodoId: number | null;
}): WebNode[] {
  const { representation, tree, focusedTodoId } = props;
  const expanded = new Set<number>();

  const itemsById = new Map(
    representation.data.items.map((item) => [item.id, item]),
  );

  let parent =
    focusedTodoId === null
      ? null
      : (itemsById.get(focusedTodoId)?.parentId ?? null);

  while (parent !== null && !expanded.has(parent)) {
    expanded.add(parent);
    parent = itemsById.get(parent)?.parentId ?? null;
  }

  const renderTreeRow = (
    node: TodoTreeNode<ListItem>,
    minimal: boolean,
  ): WebNode =>
    renderTodoTreeItems({
      nodes: [node],
      renderSummary: (item) =>
        minimal
          ? oversizedTodoRow(representation, item)
          : renderTreeItemSummary(representation, item, true),
      renderBody: minimal
        ? null
        : (item) => renderTreeItemBody(representation, item, true),
      renderChildren: ({ children }) => [
        todoFragment({
          label: 'Load subtasks',
          autoLoad: true,
          revealId: null,
          read: (signal) => page(children, signal),
        }),
      ],
      itemIdPrefix: 'todo-tree-item-',
      itemUi: 'todo-tree-item',
      childrenClassName: 'todo-tree-children',
      defaultExpandedIds: expanded,
      focusedItemId: focusedTodoId,
      storyTargetPrefix: 'todo-tree-toggle-',
      reorderIds: null,
    })[0];

  const page = (
    rows: TodoTreeNode<ListItem>[],
    signal: AbortSignal | null,
  ): WebNode[] =>
    renderTodoPage({
      rows,
      index: 0,
      render: (row) => renderTreeRow(row, false),
      fallback: (row) =>
        renderTreeRow(
          {
            ...row,
            item: { ...row.item, text: `#${row.item.id}`, description: null },
          },
          true,
        ),
      signal,
    });

  return page(tree, null);
}

export function renderListWeb(
  representation: ListRepresentation,
  context: TodoListWebContext,
): WebNodeRoot {
  const treeChildren: WebNode[] = [];

  const paged =
    context.allowFragments === true &&
    !representation.data.prioritizing &&
    representation.data.items.length > TODO_PAGE_ROWS;

  if (representation.data.scope) {
    treeChildren.push(
      buildFocusedScopeWebNode({
        commandAlias: representation.meta.command,
        refresh: listRefresh(representation),
      }),
    );
  }

  const prioritizeButton = buildPrioritizeButton(representation);

  if (prioritizeButton !== null) {
    treeChildren.push(prioritizeButton);
  }

  treeChildren.push(
    buildStatusFilterPanel(
      representation,
      representation.data.view === 'tree' &&
        (representation.data.items.length > 0 ||
          !hasExplicitStatusFilter(representation)),
    ),
  );

  if (representation.data.view === 'tree') {
    const tree = buildTodoTree({
      items: representation.data.items,
      startIndex: 0,
    }).nodes;

    if (tree.length === 0) {
      treeChildren.push(buildEmptyTodoListPrompt(representation));
    } else {
      const canReorderRoots =
        representation.data.prioritizing &&
        representation.data.scope === null &&
        representation.data.activeRootIds.length > 1;

      const boardText = visibleTodoBoardText(representation);

      const canCopyBoard =
        !paged || Buffer.byteLength(boardText) <= TODO_COPY_BYTES;

      treeChildren.push({
        type: 'element',
        tag: 'tree',
        props: {
          gap: 'xs',
          ui: 'todo-tree',
          filterable: true,
          filterIndexKey: `todo-tree:${representation.data.scope?.rootId ?? 'root'}:${representation.data.items.length}`,
          filterPlaceholder: paged ? 'Filter loaded todos' : 'Filter todos',
          toolbarActions: [
            {
              label: 'Show items',
              icon: 'checklist',
              action: toggleRevealAction(STATUS_FILTER_REVEAL_ID),
              storyTargetId: 'todo-list-filter-toggle',
            },
            ...(canCopyBoard
              ? [
                  {
                    label: 'Copy visible board',
                    icon: 'copy' as const,
                    action: copyToClipboardAction(boardText),
                  },
                ]
              : []),
          ],
          ...(canReorderRoots
            ? {
                reorder: {
                  field: 'items',
                  target: 'options' as const,
                  action: {
                    type: 'command' as const,
                    command: representation.meta.command,
                    subcommand: 'order',
                    arguments: {},
                    options: {
                      ...preservedListOptionsWithoutPrioritize(representation),
                      revision: representation.data.orderRevision,
                    },
                    presentation: 'run' as const,
                    recordInTimeline: false,
                  },
                },
              }
            : {}),
        },
        children: paged
          ? renderTodoTreePage({
              representation,
              tree,
              focusedTodoId: context.focusedTodoId ?? null,
            })
          : renderTodoTreeItems({
              nodes: tree,
              renderSummary: (item) =>
                renderTreeItemSummary(representation, item, false),
              renderBody: (item) =>
                renderTreeItemBody(representation, item, false),
              itemIdPrefix: 'todo-tree-item-',
              itemUi: 'todo-tree-item',
              childrenClassName: 'todo-tree-children',
              defaultExpandedIds: new Set(
                representation.data.items
                  .map((it) => it.parentId)
                  .filter((p): p is number => p !== null),
              ),
              focusedItemId: context.focusedTodoId ?? null,
              storyTargetPrefix: 'todo-tree-toggle-',
              reorderIds: canReorderRoots
                ? new Set(representation.data.activeRootIds)
                : null,
            }),
      });
    }
  } else {
    treeChildren.push(
      representation.data.items.length === 0
        ? buildEmptyTodoListPrompt(representation)
        : {
            type: 'element',
            tag: 'stack',
            props: {
              gap: 'xs',
            },
            children: paged
              ? renderTodoPage({
                  rows: representation.data.items,
                  index: 0,
                  render: (item) =>
                    renderFlatTodoItem(representation, item, true),
                  fallback: (item) => oversizedTodoRow(representation, item),
                  signal: null,
                })
              : representation.data.items.map((item) =>
                  renderFlatTodoItem(representation, item, false),
                ),
          },
    );
  }

  treeChildren.push(buildRootTodoAddControls(representation));
  treeChildren.push(buildListAiCommandForm(representation, context));

  return {
    kind: 'ui',
    version: 1,
    meta: representation.meta,
    widgetHelp: {
      title: 'Todo app',
      body: [
        'The easiest and most effective planning app. Prioritize root tasks by dragging and dropping, pick branch winners, create or edit todos with AI, and copy structured plans into your prompts.',
      ],
      stories: [
        {
          id: 'todo-add',
          title: 'Add a todo',
          description: 'Use the list widget native New flow to create a todo.',
          pluginAlias: representation.meta.command,
          iconUrl: '/plugin-icons/todo/commands__list__renderers__list.svg',
        },
        {
          id: 'todo-add-ai-prompt',
          title: 'Todo add via AI prompt',
          description:
            'Ask AI to draft todo items, then accept the reviewed changes into the list.',
          pluginAlias: representation.meta.command,
          iconUrl: '/plugin-icons/todo/commands__list__renderers__list.svg',
        },
        {
          id: 'todo-duel-prioritize',
          title: 'Prioritize todos',
          description:
            'Pick branch winners and drag root tasks into priority order.',
          pluginAlias: representation.meta.command,
          iconUrl: '/plugin-icons/todo/commands__list__renderers__list.svg',
        },
      ],
    },
    stylesheets: [todoListStylesheet],
    tree: {
      type: 'element',
      tag: 'stack',
      props: {
        className: 'todo-list-root',
        gap: 'md',
      },
      children: treeChildren,
    },
  };
}
