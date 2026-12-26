import type { PluginAgentDefaults } from '@src/core/plugin';
import type { WebRenderContext } from '@src/system/render-context';
import { WEB_FRAGMENT_MAX_BYTES } from '@src/web/fragment-protocol';
import { registerWebFragment } from '@src/web/fragments';
import type { WebAction, WebNode, WebNodeRoot } from '@src/web/ui-schema';

import type { readTodoAttention } from '../../../attention';
import { renderTodoAttentionBell } from '../../../attention';
import {
  isActiveTodoStatus,
  todoAttachmentScopeRefreshKey,
  todoBranchRefreshKey,
  todoItemRefreshKey,
  todoParentRefreshKey,
} from '../../../db/live-status';
import type { TodoAiSettings } from '../../../settings';

import type { ChampionScope } from '../../duel/representation';
import {
  buildTodoTree,
  renderTodoTreeItems,
  type TodoTreeNode,
} from '../../shared/tree-view';
import { descriptionNodes } from '../../show/renderers/web';

import type {
  ListItem,
  ListRepresentation as BaseListRepresentation,
} from '../representation/schema';

type ListRepresentation = BaseListRepresentation & {
  listRefreshKey?: string;
  rowBranchRefreshKey?: string;
  childBranchRefreshKey?: string;
  inlinePicker?: boolean;
  branchPickAction?: WebAction;
  pickAction?: WebAction;
  keepWinner?: boolean;
  hasDirectAttachment?: (id: number) => boolean;
  isSessionOpen?: (id: number) => boolean;
  readStatus?: (id: number) => ListItem['status'] | null;
  readItem?: (id: number) => ListItem | null;
  hasLiveStatus?: (id: number) => boolean;
  readDraftAction?: (id: number) => WebAction | null;
  readAttention?: (id: number) => ReturnType<typeof readTodoAttention>;
};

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
  readList?: () => BaseListRepresentation;
  readChampionScope?: (parentId: number) => ChampionScope;
  aiSettings?: TodoAiSettings;
  agentDefaults?: PluginAgentDefaults;
  effectiveModel?: string;
  attachedTodoIds?: number[];
  focusedTodoId?: number | null;
  scopeNotice?: string;
  allowFragments?: boolean;
  hasDirectAttachment?: ListRepresentation['hasDirectAttachment'];
  isSessionOpen?: ListRepresentation['isSessionOpen'];
  readStatus?: ListRepresentation['readStatus'];
  readItem?: ListRepresentation['readItem'];
  hasLiveStatus?: ListRepresentation['hasLiveStatus'];
  readDraftAction?: ListRepresentation['readDraftAction'];
  readAttention?: ListRepresentation['readAttention'];
};

const TODO_TEXT_STATUS: Record<ListItem['status'], string> = {
  pending: '[ ]',
  in_progress: '[~]',
  done: '[x]',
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

const todoListStylesheet = {
  id: 'todo-list-web',
  cssText: `
    .web-row.todo-item-row {
      justify-content: space-between;
      gap: 0.35rem;
    }

    .web-stack.todo-list-root {
      display: flex;
      flex-direction: column;
      width: 100%;
      max-width: 52rem;
    }

    .web-row.todo-item-main-row {
      align-items: center;
      gap: 0.25rem;
    }

    .todo-tree-children:has(> .todo-branch-pick-header) {
      border: 1px solid var(--color-border);
      padding: 0.25rem;
    }

    .todo-tree-children:has(> .todo-branch-prioritize-tree) {
      border: 1px solid var(--color-border);
      padding: 0.25rem;
    }

    .web-row.todo-item-row .web-text.todo-item-title {
      margin-top: 0.1rem;
    }

    .web-row.todo-item-row--session-open .web-text.todo-item-title {
      font-style: italic;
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

    .web-button.todo-details-trigger,
    .web-button.todo-attachment-trigger {
      padding: 0;
      min-width: auto;
      background: transparent;
      border: 0;
      box-shadow: none;
      font-size: 0.85rem;
      line-height: 1;
      cursor: pointer;
    }

    .web-button.todo-attachment-trigger--open {
      filter: drop-shadow(0 0 0.2rem color-mix(in srgb, var(--color-warning) 55%, transparent));
    }

    .todo-attachment-indicator {
      position: relative;
      flex: 0 0 auto;
    }

    .todo-attachment-badge {
      position: absolute;
      inset-block-start: -0.35rem;
      inset-inline-end: -0.35rem;
      pointer-events: none;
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

    .web-row.todo-inline-add-status {
      margin-top: 0.1rem;
    }

    .web-row.todo-inline-add-status .web-select {
      flex: 0 0 auto;
    }

    .web-row.todo-inline-add-status .web-select__input {
      padding: 0.3rem 0.4rem;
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
      position: sticky;
      top: 0;
      z-index: var(--z-sticky-local);
      flex-shrink: 0;
      padding: 0.65rem;
      border: 1px solid color-mix(in srgb, var(--color-border) 75%, transparent);
      background: color-mix(in srgb, var(--color-surface-alt) 94%, var(--color-warning) 6%);
      box-shadow: 0 6px 10px -4px var(--color-panel-shadow);
    }

    :host(.web-ui-shadow-host--timeline) .web-stack.todo-status-filter-panel {
      top: 2.55rem;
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

function rowHighlightTargetId(itemId: number): string {
  return `todo-row-${itemId}`;
}

function listRefreshHighlightingCreatedTodo(
  representation: ListRepresentation,
  underParentId: number | null,
): WebRefreshPayload {
  return {
    ...listRefresh(representation),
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
  return {
    ...listRefresh(representation),
    highlightTargetIds: [rowHighlightTargetId(itemId)],
  };
}

function mutationRefresh(
  representation: ListRepresentation,
  fallback: WebRefreshPayload,
) {
  const key =
    representation.rowBranchRefreshKey ?? representation.listRefreshKey;

  return key ? { refreshFragmentKey: key } : { refresh: fallback };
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
            optionName: 'hasAttachment',
            label: 'Show only session attachments',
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

  const key =
    underParentId === null
      ? representation.listRefreshKey
      : (representation.childBranchRefreshKey ??
        representation.rowBranchRefreshKey ??
        representation.listRefreshKey);

  const pickerTarget =
    representation.inlinePicker &&
    representation.listRefreshKey &&
    underParentId !== null &&
    representation.data.items.some(
      (item) =>
        item.parentId === underParentId && isActiveTodoStatus(item.status),
    )
      ? `${representation.listRefreshKey}:${underParentId}`
      : undefined;

  const command = representation.meta.command;

  return {
    type: 'element',
    tag: 'form',
    props: {
      className: 'web-form web-form--stacked todo-inline-add-form',
      revealId,
      hiddenUntilRevealed: true,
      formOptionFieldNames: ['status'],
      action: {
        type: 'command',
        command,
        subcommand: 'add',
        arguments: { text: '' },
        options: underParentId === null ? {} : { under: underParentId },
        recordInTimeline: false,
        ...(key
          ? {
              refreshFragmentKey: key,
              ...(representation.listRefreshKey &&
              key !== representation.listRefreshKey
                ? { fallbackRefreshFragmentKey: representation.listRefreshKey }
                : {}),
              expandTreeItemIds: refresh.expandTreeItemIds,
              ...(pickerTarget
                ? {
                    revealAfterFragmentRefresh: {
                      targetId: pickerTarget,
                      outputPattern: '^Todo created: #\\d+',
                      clearTreeFilter: true,
                    },
                  }
                : {}),
            }
          : { refresh }),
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
        props: {
          className: 'todo-inline-add-status',
          gap: 'sm',
          itemAlign: 'center',
        },
        children: [
          {
            type: 'element',
            tag: 'text',
            props: { tone: 'muted', size: 'sm' },
            children: [{ type: 'text', value: 'Status' }],
          },
          {
            type: 'element',
            tag: 'select',
            props: {
              formFieldName: 'status',
              value: 'pending',
              choices: ['pending', 'in_progress', 'done'],
              choiceLabels: {
                pending: 'Pending',
                in_progress: 'In progress',
                done: 'Done',
              },
            },
          },
        ],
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
        ...mutationRefresh(
          representation,
          listRefreshHighlightingTodo(representation, item.id),
        ),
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
        ...mutationRefresh(
          { ...representation, rowBranchRefreshKey: undefined },
          listRefreshHighlightingMovedTodo(representation, item.id),
        ),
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
  const filtered =
    hasExplicitStatusFilter(representation) ||
    representation.data.listInvocation.options.champion === true ||
    representation.data.listInvocation.options.hasAttachment === true;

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
    ...statusActionRefresh({ representation, item, fallback: refresh }),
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
    ...statusActionRefresh({
      representation,
      item,
      fallback: listRefreshHighlightingTodo(representation, item.id),
    }),
  };
}

function childRemovedRefresh(
  representation: ListRepresentation,
  item: ListItem,
): WebRefreshPayload {
  return {
    ...listRefresh(representation),
    ...(item.parentId === null
      ? {}
      : { highlightTargetIds: [rowHighlightTargetId(item.parentId)] }),
  };
}

function setTodoDoneAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  const { listRefreshKey, rowBranchRefreshKey } = representation;
  const parentId = item.parentId;

  const needsReplacement =
    representation.inlinePicker &&
    (item.isChampion || representation.keepWinner) &&
    parentId !== null &&
    representation.data.items.filter(
      (sibling) =>
        sibling.parentId === parentId &&
        sibling.id !== item.id &&
        isActiveTodoStatus(sibling.status),
    ).length >= 2;

  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'done',
    arguments: { id: item.id },
    options: {},
    recordInTimeline: false,
    pendingUi: { presentation: 'none' },
    ...mutationRefresh(
      representation,
      childRemovedRefresh(representation, item),
    ),
    ...(listRefreshKey &&
    rowBranchRefreshKey &&
    rowBranchRefreshKey !== listRefreshKey
      ? { fallbackRefreshFragmentKey: listRefreshKey }
      : {}),
    ...(listRefreshKey && needsReplacement
      ? {
          revealAfterFragmentRefresh: {
            targetId: `${listRefreshKey}:${parentId}`,
            outputPattern: `^Todo #${item.id} marked done`,
            loadVariantDirectly: true,
          },
        }
      : {}),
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
    ...mutationRefresh(
      representation,
      childRemovedRefresh(representation, item),
    ),
  };
}

function focusTodoAction(
  representation: ListRepresentation,
  item: ListItem,
): WebAction {
  return listScopeAction(representation, item.id);
}

function listScopeAction(
  representation: ListRepresentation,
  rootId: number | null,
): Extract<WebAction, { type: 'command' }> {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'list',
    arguments: { rootId },
    options: representation.data.listInvocation.options,
    recordInTimeline: false,
  };
}

function attachedTodoToolbarAction(
  representation: ListRepresentation,
  attachedTodoIds: number[],
) {
  if (attachedTodoIds.length === 0) {
    return null;
  }

  const itemsById = new Map(
    representation.data.items.map((item) => [item.id, item]),
  );

  const targets = attachedTodoIds.map((id) => {
    const expandTreeItemIds: string[] = [];
    const item = itemsById.get(id);

    if (item && representation.data.view === 'tree') {
      let parent =
        item.parentId === null ? undefined : itemsById.get(item.parentId);

      while (parent) {
        expandTreeItemIds.unshift(`todo-tree-item-${parent.id}`);

        parent =
          parent.parentId === null ? undefined : itemsById.get(parent.parentId);
      }
    }

    return {
      id: rowHighlightTargetId(id),
      expandTreeItemIds,
      visibleInView: item !== undefined,
      unavailableMessage: `Todo #${id} isn't visible in this view. Check the board scope and filters.`,
    };
  });

  return {
    label: '↓',
    action: { type: 'locate' as const, targets },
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
  delete options.prioritizeBranch;

  return options;
}

function prioritizeBranchAction(
  representation: ListRepresentation,
  branchId: number,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'list',
    arguments: { ...representation.data.listInvocation.arguments },
    options: {
      ...preservedListOptionsWithoutPrioritize(representation),
      prioritizeBranch: branchId,
    },
    recordInTimeline: false,
  };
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
  // In branch-prioritize mode the Done button renders inside the branch
  // (see renderBranchTreeChildren), not at the top of the list.
  if (
    representation.data.prioritizingBranchId !== null &&
    !representation.data.prioritizing
  ) {
    return null;
  }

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

type MoveSiblingActionProps = {
  representation: ListRepresentation;
  item: ListItem;
  direction: 'up' | 'down';
};

function moveSiblingAction({
  representation,
  item,
  direction,
}: MoveSiblingActionProps): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'move',
    arguments: { id: item.id },
    options: { [direction]: true },
    recordInTimeline: false,
    pendingUi: { presentation: 'none' },
    ...mutationRefresh(
      representation,
      listRefreshHighlightingTodo(representation, item.id),
    ),
  };
}

function branchMoveButtons(
  representation: ListRepresentation,
  item: ListItem,
): WebNode[] {
  const branchId = representation.data.prioritizingBranchId;

  if (
    branchId === null ||
    item.parentId !== branchId ||
    item.status === 'done' ||
    item.id === representation.data.branchPinnedId
  ) {
    return [];
  }

  const activeIds = representation.data.branchActiveChildIds;
  const index = activeIds.indexOf(item.id);
  const pinnedId = representation.data.branchPinnedId;

  if (index < 0) {
    return [];
  }

  const canUp = pinnedId === null ? index > 0 : index > 1;
  const canDown = index < activeIds.length - 1;

  const moveButtons: Array<{ direction: 'up' | 'down'; label: string }> = [
    ...(canUp ? [{ direction: 'up' as const, label: '↑' }] : []),
    ...(canDown ? [{ direction: 'down' as const, label: '↓' }] : []),
  ];

  return moveButtons.map(({ direction, label }) => ({
    type: 'element' as const,
    tag: 'button' as const,
    props: {
      label,
      ariaLabel: direction === 'up' ? 'Move up' : 'Move down',
      title: direction === 'up' ? 'Move up' : 'Move down',
      className: 'web-button--link',
      storyTargetId: `todo-branch-move-${direction}-${item.id}`,
      action: moveSiblingAction({ representation, item, direction }),
    },
    children: [],
  }));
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

  const activeSiblings =
    item.parentId !== null &&
    item.status !== 'done' &&
    representation.data.view === 'tree' &&
    representation.data.listInvocation.options.champion !== true &&
    representation.data.listInvocation.options.hasAttachment !== true &&
    !hasExplicitStatusFilter(representation)
      ? representation.data.items.filter(
          (sibling) =>
            sibling.parentId === item.parentId && sibling.status !== 'done',
        )
      : [];

  const siblingIndex = activeSiblings.findIndex(
    (sibling) => sibling.id === item.id,
  );

  const pinnedFirst =
    item.parentId !== null && activeSiblings[0]?.isChampion === true;

  const isPinnedWinner = pinnedFirst && siblingIndex === 0;

  const canMoveUp = siblingIndex > 0 && !(pinnedFirst && siblingIndex === 1);

  const canMoveDown =
    siblingIndex >= 0 &&
    siblingIndex < activeSiblings.length - 1 &&
    !isPinnedWinner;

  const canPrioritizeBranch =
    item.status !== 'done' &&
    representation.data.view === 'tree' &&
    representation.data.listInvocation.options.champion !== true &&
    representation.data.listInvocation.options.hasAttachment !== true &&
    !hasExplicitStatusFilter(representation) &&
    representation.data.prioritizingBranchId !== item.id &&
    representation.data.items.filter(
      (child) => child.parentId === item.id && child.status !== 'done',
    ).length >= 2;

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
          action:
            representation.branchPickAction ??
            duelTodoAction(representation, item),
        },
      },
      ...(canPrioritizeBranch
        ? [
            {
              type: 'element' as const,
              tag: 'menuItem' as const,
              props: {
                label: 'Prioritize this branch…',
                storyTargetId: `todo-prioritize-branch-${item.id}`,
                action: prioritizeBranchAction(representation, item.id),
              },
            },
          ]
        : []),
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
          label: 'Session attachment…',
          action: sessionAttachmentAction(representation, item.id),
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
      ...(canMoveUp
        ? [
            {
              type: 'element' as const,
              tag: 'menuItem' as const,
              props: {
                label: 'Move up',
                action: moveSiblingAction({
                  representation,
                  item,
                  direction: 'up',
                }),
              },
            },
          ]
        : []),
      ...(canMoveDown
        ? [
            {
              type: 'element' as const,
              tag: 'menuItem' as const,
              props: {
                label: 'Move down',
                action: moveSiblingAction({
                  representation,
                  item,
                  direction: 'down',
                }),
              },
            },
          ]
        : []),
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

function sessionAttachmentAction(
  representation: ListRepresentation,
  id: number,
): WebAction {
  return {
    type: 'command',
    command: representation.meta.command,
    subcommand: 'assignment',
    arguments: { id },
    options: {},
    surface: 'modal',
    modalTitle: 'Session attachment',
    recordInTimeline: false,
  };
}

type RenderAttachmentIndicatorProps = {
  action: WebAction;
  badgeCount: number | null;
  sessionOpen: boolean;
};

function renderAttachmentIndicator({
  action,
  badgeCount,
  sessionOpen,
}: RenderAttachmentIndicatorProps): WebNode {
  const label = sessionOpen
    ? 'Session attached and open — manage attachment'
    : 'Session attached — manage attachment';

  return {
    type: 'element',
    tag: 'row',
    renderKey: 'session-attachment-indicator',
    props: { className: 'todo-attachment-indicator' },
    children: [
      {
        type: 'element',
        tag: 'button',
        props: {
          label: '🔗',
          ariaLabel: label,
          title: label,
          className: `todo-attachment-trigger${sessionOpen ? ' todo-attachment-trigger--open' : ''}`,
          stopPropagation: true,
          action,
        },
      },
      ...(badgeCount !== null && badgeCount > 0
        ? [
            {
              type: 'element' as const,
              tag: 'badge' as const,
              props: {
                label: String(badgeCount),
                size: 'sm' as const,
                className: 'todo-attachment-badge',
              },
            },
          ]
        : []),
    ],
  };
}

function renderAttentionNodes(
  representation: ListRepresentation,
  id: number,
): WebNode[] | null {
  const readAttention = representation.readAttention;

  if (!readAttention) {
    return null;
  }

  const attention = readAttention(id);
  const nodes = renderTodoAttentionBell(attention, id);

  if (!attention.refreshKey || !representation.readItem) {
    return nodes;
  }

  return [
    {
      type: 'element',
      tag: 'fragment',
      renderKey: `todo-attention:${id}`,
      props: {
        fragmentId: registerWebFragment((signal) => {
          signal.throwIfAborted();

          return { nodes: renderTodoAttentionBell(readAttention(id), id) };
        }),
        fragmentRefreshKey: attention.refreshKey,
      },
      children: nodes,
    },
  ];
}

function renderTodoItemRowInner(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode {
  const title = `${item.isPriorityWinner ? '🏆 ' : ''}${item.text}`;
  const sessionOpen = representation.isSessionOpen?.(item.id) === true;
  const attentionNodes = renderAttentionNodes(representation, item.id);

  const draftAction = attentionNodes
    ? null
    : representation.readDraftAction?.(item.id);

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
        ...(representation.hasDirectAttachment?.(item.id)
          ? [
              renderAttachmentIndicator({
                action: sessionAttachmentAction(representation, item.id),
                badgeCount: null,
                sessionOpen,
              }),
            ]
          : []),
        ...(attentionNodes ??
          (draftAction
            ? [
                {
                  type: 'element' as const,
                  tag: 'button' as const,
                  props: {
                    label: '🔔',
                    ariaLabel: `Review pending draft for Todo #${item.id}`,
                    title: 'Review pending draft',
                    className: 'todo-details-trigger',
                    action: draftAction,
                  },
                },
              ]
            : [])),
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
        sessionOpen ? 'todo-item-row--session-open' : null,
        item.isChampion || representation.keepWinner
          ? 'todo-item-row--champion'
          : null,
        item.isPriorityWinner ? 'todo-item-row--winner' : null,
      ]
        .filter((value): value is string => value !== null)
        .join(' '),
      storyTargetId: `todo-row-${item.id}`,
    },
    children: [
      renderTodoStatusMenu(representation, item),
      {
        type: 'element',
        tag: 'stack',
        props: { className: 'todo-item-content' },
        children: mainChildren,
      },
      renderTodoRowActionsMenu(representation, item, paged),
      ...branchMoveButtons(representation, item),
      ...(representation.pickAction
        ? [linkButton('Pick', representation.pickAction)]
        : []),
    ],
  };
}

function itemFragmentKey(
  representation: ListRepresentation,
  item: ListItem,
): string | undefined {
  if (!representation.readItem) {
    return undefined;
  }

  if (
    representation.readDraftAction ||
    representation.hasLiveStatus?.(item.id)
  ) {
    return todoItemRefreshKey(item.id);
  }

  return representation.listRefreshKey
    ? `${representation.listRefreshKey}:item:${item.id}`
    : undefined;
}

function renderTodoItemRow(
  representation: ListRepresentation,
  item: ListItem,
  paged: boolean,
): WebNode {
  const readItem = representation.readItem;
  const key = itemFragmentKey(representation, item);

  if (!readItem || !key) {
    return renderTodoItemRowInner(representation, item, paged);
  }

  return {
    type: 'element',
    tag: 'fragment',
    renderKey: todoItemRefreshKey(item.id),
    props: {
      fragmentId: registerWebFragment((signal) => {
        signal.throwIfAborted();

        const latest = readItem(item.id);

        return {
          nodes: latest
            ? [renderTodoItemRowInner(representation, latest, paged)]
            : [],
        };
      }),
      fragmentRefreshKey: key,
      ...(representation.readDraftAction ||
      representation.hasLiveStatus?.(item.id)
        ? {}
        : { fragmentRefreshLocal: true }),
    },
    children: [renderTodoItemRowInner(representation, item, paged)],
  };
}

type StatusActionRefreshProps = {
  representation: ListRepresentation;
  item: ListItem;
  fallback: WebRefreshPayload;
};

function statusActionRefresh({
  representation,
  item,
  fallback,
}: StatusActionRefreshProps) {
  const key = itemFragmentKey(representation, item);

  if (!key) {
    return mutationRefresh(representation, fallback);
  }

  return {
    pendingUi: { presentation: 'entity' as const },
    ...(representation.hasLiveStatus?.(item.id)
      ? {}
      : { refreshFragmentKey: key }),
  };
}

function renderTodoStatusMenu(
  representation: ListRepresentation,
  item: ListItem,
): WebNode {
  return {
    type: 'element',
    tag: 'overflowMenu',
    renderKey: `todo-status-menu:${item.id}`,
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
      representation: { ...representation, childBranchRefreshKey: undefined },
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
  autoLoadOnly?: true;
  continuation?: true;
  revealId: string | null;
  read: (signal: AbortSignal) => WebNode[];
}): WebNode {
  return {
    type: 'element',
    tag: 'fragment',
    ...(props.continuation ? { renderKey: 'todo-page-continuation' } : {}),
    props: {
      fragmentId: registerWebFragment((signal) => ({
        nodes: props.read(signal),
      })),
      label: props.label,
      ...(props.autoLoad ? { fragmentAutoLoad: true } : {}),
      ...(props.autoLoadOnly ? { fragmentAutoLoadOnly: true } : {}),
      ...(props.continuation ? { fragmentContinuation: true } : {}),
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
        autoLoad: true,
        autoLoadOnly: true,
        continuation: true,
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

type BranchPickMode = {
  scope: ChampionScope;
  candidateIds: Set<number>;
  targetId: string;
  listRefreshKey: string | undefined;
  commandAlias: string;
};

function branchWinnerId(scope: ChampionScope): number | null {
  return scope.currentChampionId ?? scope.previousChampionId;
}

function branchPickCommand(
  mode: BranchPickMode,
  candidate: number | null,
): WebAction {
  return {
    type: 'command',
    command: mode.commandAlias,
    subcommand: 'pick',
    arguments: {
      parentId: mode.scope.parentId,
      duelArgs:
        candidate === null
          ? ['web', 'branchSkip', mode.scope.scopeHash]
          : [
              'web',
              candidate === branchWinnerId(mode.scope)
                ? 'branchKeep'
                : 'branchPick',
              mode.scope.scopeHash,
              String(candidate),
            ],
    },
    options: {},
    recordInTimeline: false,
    pendingUi: { presentation: 'entity' },
    refreshFragmentKey: mode.listRefreshKey ?? mode.targetId,
    ...(mode.listRefreshKey
      ? { hideRevealOnFragmentApply: mode.targetId }
      : {}),
  };
}

function branchPickControls(mode: BranchPickMode): WebNode {
  const canPick = mode.candidateIds.size >= 2;
  const winnerId = branchWinnerId(mode.scope);

  const action: WebAction =
    winnerId !== null || canPick
      ? branchPickCommand(mode, winnerId)
      : { type: 'hideReveal', targetId: mode.targetId };

  return {
    type: 'element',
    tag: 'row',
    renderKey: 'todo-branch-pick-controls',
    props: {
      gap: 'xs',
      itemAlign: 'center',
      className: 'todo-branch-pick-header',
    },
    children: [
      linkButton(winnerId === null ? 'Skip' : 'Keep', action),
      {
        type: 'text',
        value: canPick
          ? 'Pick a branch winner'
          : 'Need at least two visible active subtasks to pick a winner.',
      },
    ],
  };
}

function renderTodoTreePage(props: {
  representation: ListRepresentation;
  tree: TodoTreeNode<ListItem>[];
  focusedTodoId: number | null;
  readBranchList: (() => BaseListRepresentation) | null;
  viewKey: string | undefined;
  readChampionScope: TodoListWebContext['readChampionScope'];
  refreshInBranch: boolean;
}): WebNode[] {
  const {
    representation,
    tree,
    focusedTodoId,
    readBranchList,
    viewKey,
    readChampionScope,
    refreshInBranch,
  } = props;

  const expanded = new Set<number>();

  const branches = new Map<
    number,
    { fragment: WebNode; action: WebAction | undefined }
  >();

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

  function branchFor(node: TodoTreeNode<ListItem>) {
    const { item, children } = node;
    const existing = branches.get(item.id);

    if (existing) {
      return existing;
    }

    const branchKey =
      viewKey && readBranchList ? `${viewKey}:${item.id}` : undefined;

    const branchRootId = ((): number => {
      let current = item;

      while (current.parentId !== null) {
        const parent = itemsById.get(current.parentId);

        if (!parent) {
          break;
        }

        current = parent;
      }

      return current.id;
    })();

    const liveBranchKey = representation.hasLiveStatus?.(item.id)
      ? todoBranchRefreshKey(branchRootId)
      : undefined;

    const readBranch = (signal: AbortSignal, picking: boolean): WebNode[] => {
      signal.throwIfAborted();
      const latest = readBranchList?.();
      let rows = children;

      if (latest) {
        const pending = buildTodoTree({
          items: latest.data.items,
          startIndex: 0,
        }).nodes;

        let current = pending.pop();

        while (current && current.item.id !== item.id) {
          pending.push(...current.children);
          current = pending.pop();
        }

        rows = current?.children ?? [];
      }

      const scope =
        picking && branchKey ? readChampionScope?.(item.id) : undefined;

      const visibleIds = new Set(rows.map((row) => row.item.id));

      const mode =
        scope && branchKey
          ? {
              scope,
              candidateIds: new Set(
                scope.children
                  .filter((child) => visibleIds.has(child.id))
                  .map((child) => child.id),
              ),
              targetId: branchKey,
              listRefreshKey: representation.listRefreshKey,
              commandAlias: representation.meta.command,
            }
          : null;

      const nodes = page({
        rows,
        signal,
        branchView: {
          ...representation,
          ...latest,
          rowBranchRefreshKey: refreshInBranch
            ? (liveBranchKey ?? branchKey)
            : undefined,
        },
        mode,
      });

      return mode ? [branchPickControls(mode), ...nodes] : nodes;
    };

    const variantId =
      branchKey && readChampionScope
        ? registerWebFragment((signal) => ({ nodes: readBranch(signal, true) }))
        : undefined;

    const action: WebAction | undefined =
      branchKey && variantId
        ? {
            type: 'reveal',
            targetId: branchKey,
            expandTreeItemIds: [`todo-tree-item-${item.id}`],
            clearTreeFilter: true,
          }
        : undefined;

    const fragment: WebNode = {
      type: 'element',
      tag: 'fragment',
      renderKey: `todo-children-${item.id}`,
      props: {
        fragmentId: registerWebFragment((signal) => ({
          nodes: readBranch(signal, false),
        })),
        fragmentAutoLoad: true,
        fragmentAutoLoadOnly: true,
        ...(liveBranchKey
          ? { fragmentRefreshKey: liveBranchKey }
          : branchKey
            ? { fragmentRefreshKey: branchKey, fragmentRefreshLocal: true }
            : {}),
        ...(branchKey && variantId
          ? { fragmentVariant: { revealId: branchKey, fragmentId: variantId } }
          : {}),
      },
    };

    const branch = { fragment, action };
    branches.set(item.id, branch);

    return branch;
  }

  type TreeRowProps = {
    node: TodoTreeNode<ListItem>;
    minimal: boolean;
    branchView: ListRepresentation;
    mode: BranchPickMode | null;
  };

  const renderTreeRowContent = ({
    node,
    minimal,
    branchView,
    mode,
  }: TreeRowProps): WebNode => {
    const branch = node.children.length > 0 ? branchFor(node) : null;

    const rowView = {
      ...branchView,
      keepWinner: mode !== null && node.item.id === branchWinnerId(mode.scope),
      branchPickAction: branch?.action,
      childBranchRefreshKey:
        refreshInBranch && branch && viewKey
          ? `${viewKey}:${node.item.id}`
          : undefined,
      pickAction:
        mode &&
        mode.candidateIds.size >= 2 &&
        node.item.id !== branchWinnerId(mode.scope) &&
        mode.candidateIds.has(node.item.id)
          ? branchPickCommand(mode, node.item.id)
          : undefined,
    };

    const [row] = renderTodoTreeItems({
      nodes: [node],
      renderSummary: (item) =>
        minimal
          ? {
              type: 'element',
              tag: 'row',
              children: [
                oversizedTodoRow(rowView, item),
                ...(rowView.pickAction
                  ? [linkButton('Pick', rowView.pickAction)]
                  : []),
              ],
            }
          : renderTreeItemSummary(rowView, item, true),
      renderBody: minimal
        ? null
        : (item) => renderTreeItemBody(rowView, item, true),
      renderChildren: () => (branch ? [branch.fragment] : []),
      itemIdPrefix: 'todo-tree-item-',
      itemUi: 'todo-tree-item',
      childrenClassName: 'todo-tree-children',
      defaultExpandedIds: expanded,
      focusedItemId: focusedTodoId,
      storyTargetPrefix: 'todo-tree-toggle-',
      reorderIds: null,
    });

    return row.type === 'element'
      ? { ...row, props: { ...row.props, autoLoadExpandedFragments: true } }
      : row;
  };

  const renderTreeRow = (props: TreeRowProps): WebNode => {
    const initial = renderTreeRowContent(props);

    if (!readBranchList) {
      return initial;
    }

    const id = props.node.item.id;
    const key = todoParentRefreshKey(id);

    return {
      type: 'element',
      tag: 'fragment',
      renderKey: key,
      props: {
        fragmentRefreshKey: key,
        fragmentId: registerWebFragment((signal) => {
          signal.throwIfAborted();
          const latest = readBranchList();

          const pending = buildTodoTree({
            items: latest.data.items,
            startIndex: 0,
          }).nodes;

          let node = pending.pop();

          while (node && node.item.id !== id) {
            pending.push(...node.children);
            node = pending.pop();
          }

          if (!node) {
            return { nodes: [] };
          }

          // A new reader ID refreshes the child list if it is currently expanded.
          branches.delete(id);

          const refreshed = renderTreeRowContent({
            ...props,
            node,
            branchView: { ...props.branchView, ...latest },
          });

          return {
            nodes: [
              Buffer.byteLength(JSON.stringify(refreshed)) <
              WEB_FRAGMENT_MAX_BYTES - 1024
                ? refreshed
                : renderTreeRowContent({
                    ...props,
                    node: {
                      ...node,
                      item: { ...node.item, text: `#${id}`, description: null },
                    },
                    minimal: true,
                  }),
            ],
          };
        }),
      },
      children: [initial],
    };
  };

  const page = ({
    rows,
    signal,
    branchView,
    mode,
  }: {
    rows: TodoTreeNode<ListItem>[];
    signal: AbortSignal | null;
    branchView: ListRepresentation;
    mode: BranchPickMode | null;
  }): WebNode[] =>
    renderTodoPage({
      rows,
      index: 0,
      render: (row) =>
        renderTreeRow({ node: row, minimal: false, branchView, mode }),
      fallback: (row) =>
        renderTreeRow({
          node: {
            ...row,
            item: { ...row.item, text: `#${row.item.id}`, description: null },
          },
          minimal: true,
          branchView,
          mode,
        }),
      signal,
    });

  return page({
    rows: tree,
    signal: null,
    branchView: representation,
    mode: null,
  });
}

type RenderListProps = {
  snapshot: BaseListRepresentation;
  context: TodoListWebContext;
  viewKey: string | undefined;
  fragmentRead: boolean;
  forcePaging: boolean;
};

export function renderListWeb(
  snapshot: BaseListRepresentation,
  context: TodoListWebContext,
): WebNodeRoot {
  const viewKey = context.readList
    ? `todo:view:${crypto.randomUUID()}`
    : undefined;

  return renderList({
    snapshot,
    context,
    viewKey,
    fragmentRead: false,
    forcePaging: false,
  });
}

function renderList({
  snapshot,
  context,
  viewKey,
  fragmentRead,
  forcePaging,
}: RenderListProps): WebNodeRoot {
  const statuses = normalizeStatusFilters(
    snapshot.data.listInvocation.options.status,
  );

  const inPrioritizeMode =
    snapshot.data.prioritizing || snapshot.data.prioritizingBranchId !== null;

  const representation: ListRepresentation = {
    ...snapshot,
    ...(viewKey && !inPrioritizeMode ? { listRefreshKey: viewKey } : {}),
    inlinePicker:
      snapshot.data.view === 'tree' &&
      !!context.readChampionScope &&
      snapshot.data.listInvocation.options.champion !== true &&
      snapshot.data.listInvocation.options.hasAttachment !== true,
    ...(context.hasDirectAttachment
      ? { hasDirectAttachment: context.hasDirectAttachment }
      : {}),
    ...(context.isSessionOpen ? { isSessionOpen: context.isSessionOpen } : {}),
    ...(context.readAttention ? { readAttention: context.readAttention } : {}),
    ...(context.readDraftAction
      ? {
          readDraftAction: context.readDraftAction,
          ...(!inPrioritizeMode && context.readItem
            ? { readItem: context.readItem }
            : {}),
        }
      : {}),
    ...(context.readStatus &&
    !inPrioritizeMode &&
    statuses.includes('pending') &&
    statuses.includes('in_progress')
      ? {
          readStatus: context.readStatus,
          readItem: context.readItem,
          hasLiveStatus: context.hasLiveStatus,
        }
      : {}),
  };

  const treeChildren: WebNode[] = [];

  const attachmentAction = attachedTodoToolbarAction(
    representation,
    context.attachedTodoIds ?? [],
  );

  treeChildren.push(
    buildStatusFilterPanel(
      representation,
      representation.data.view === 'tree' &&
        (representation.data.items.length > 0 ||
          !hasExplicitStatusFilter(representation)),
    ),
  );

  if (!fragmentRead && context.scopeNotice) {
    treeChildren.push({
      type: 'element',
      tag: 'text',
      children: [{ type: 'text', value: context.scopeNotice }],
    });
  }

  const paged =
    context.allowFragments === true &&
    !inPrioritizeMode &&
    (representation.data.view === 'tree' ||
      forcePaging ||
      representation.data.items.length > TODO_PAGE_ROWS);

  if (representation.data.scope) {
    treeChildren.push({
      type: 'element',
      tag: 'text',
      props: { size: 'sm' },
      children: [
        {
          type: 'element',
          tag: 'button',
          props: {
            label: 'unfocus',
            action: listScopeAction(representation, null),
            className: 'web-button--link',
          },
        },
        { type: 'text', value: ' to see the whole list' },
      ],
    });
  }

  const prioritizeButton = buildPrioritizeButton(representation);

  if (prioritizeButton !== null) {
    treeChildren.push(prioritizeButton);
  }

  if (representation.data.view === 'tree') {
    const tree = buildTodoTree({
      items: representation.data.items,
      startIndex: 0,
    }).nodes;

    if (tree.length === 0) {
      treeChildren.push(buildEmptyTodoListPrompt(representation));
    }

    if (tree.length > 0 || attachmentAction) {
      const canReorderRoots =
        representation.data.prioritizing &&
        representation.data.scope === null &&
        representation.data.activeRootIds.length > 1;

      const boardText = visibleTodoBoardText(representation);

      const canCopyBoard =
        !paged || Buffer.byteLength(boardText) <= TODO_COPY_BYTES;

      const expandedIds = new Set(
        representation.data.items
          .map((it) => it.parentId)
          .filter((p): p is number => p !== null),
      );

      const branchPrioritizeId = representation.data.prioritizingBranchId;

      const treeRenderSummary = (item: ListItem) =>
        renderTreeItemSummary(representation, item, false);

      const treeRenderBody = (item: ListItem) =>
        renderTreeItemBody(representation, item, false);

      const treeFocusedItemId = fragmentRead
        ? null
        : (context.focusedTodoId ?? null);

      function renderBranchTreeChildren(
        node: TodoTreeNode<ListItem>,
      ): WebNode[] {
        if (
          branchPrioritizeId === null ||
          node.item.id !== branchPrioritizeId
        ) {
          return renderTodoTreeItems({
            nodes: node.children,
            renderSummary: treeRenderSummary,
            renderBody: treeRenderBody,
            itemIdPrefix: 'todo-tree-item-',
            itemUi: 'todo-tree-item',
            childrenClassName: 'todo-tree-children',
            defaultExpandedIds: expandedIds,
            focusedItemId: treeFocusedItemId,
            storyTargetPrefix: 'todo-tree-toggle-',
            reorderIds: null,
            ...(branchPrioritizeId === null
              ? {}
              : { renderChildren: renderBranchTreeChildren }),
          });
        }

        const movableIds = new Set(
          representation.data.branchActiveChildIds.filter(
            (id) => id !== representation.data.branchPinnedId,
          ),
        );

        const scopeRootId = representation.data.scope?.rootId ?? null;

        return [
          {
            type: 'element' as const,
            tag: 'row' as const,
            props: { gap: 'xs' as const, itemAlign: 'center' as const },
            children: [
              {
                type: 'element' as const,
                tag: 'button' as const,
                props: {
                  label: 'Done Prioritize',
                  className: 'todo-new-root-button',
                  storyTargetId: 'todo-prioritize-branch-done',
                  action: donePrioritizeAction(representation),
                },
              },
            ],
          },
          {
            type: 'element' as const,
            tag: 'tree' as const,
            props: {
              gap: 'xs' as const,
              ui: 'todo-branch-prioritize-tree',
              className: 'todo-branch-prioritize-tree',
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
                    parent: branchPrioritizeId,
                    revision: representation.data.branchOrderRevision,
                    prioritizeBranch: branchPrioritizeId,
                    ...(scopeRootId === null ? {} : { rootId: scopeRootId }),
                  },
                  presentation: 'run' as const,
                  recordInTimeline: false,
                },
              },
            },
            children: renderTodoTreeItems({
              nodes: node.children,
              renderSummary: treeRenderSummary,
              renderBody: treeRenderBody,
              itemIdPrefix: 'todo-tree-item-',
              itemUi: 'todo-tree-item',
              childrenClassName: 'todo-tree-children',
              defaultExpandedIds: expandedIds,
              focusedItemId: treeFocusedItemId,
              storyTargetPrefix: 'todo-tree-toggle-',
              reorderIds: movableIds,
              renderChildren: renderBranchTreeChildren,
            }),
          },
        ];
      }

      treeChildren.push({
        type: 'element',
        tag: 'tree',
        renderKey: 'todo-list-tree',
        props: {
          gap: 'xs',
          ui: 'todo-tree',
          ...(tree.length > 0 ? { filterable: true } : {}),
          filterIndexKey: `todo-tree:${representation.data.scope?.rootId ?? 'root'}:${representation.data.items.length}`,
          filterPlaceholder: paged ? 'Filter loaded todos' : 'Filter todos',
          toolbarActions: [
            ...(tree.length > 0
              ? [
                  {
                    label: 'Show items',
                    icon: 'checklist' as const,
                    action: toggleRevealAction(STATUS_FILTER_REVEAL_ID),
                    storyTargetId: 'todo-list-filter-toggle',
                  },
                ]
              : []),
            ...(tree.length > 0 && canCopyBoard
              ? [
                  {
                    label: 'Copy visible board',
                    icon: 'copy' as const,
                    action: copyToClipboardAction(boardText),
                  },
                ]
              : []),
            ...(attachmentAction ? [attachmentAction] : []),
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
              focusedTodoId: fragmentRead
                ? null
                : (context.focusedTodoId ?? null),
              viewKey,
              readBranchList: context.readList ?? null,
              readChampionScope:
                representation.data.listInvocation.options.champion === true ||
                representation.data.listInvocation.options.hasAttachment ===
                  true
                  ? undefined
                  : context.readChampionScope,
              refreshInBranch:
                !!representation.listRefreshKey &&
                !canCopyBoard &&
                !statuses.includes('done') &&
                !hasExplicitStatusFilter(representation) &&
                representation.data.listInvocation.options.champion !== true &&
                representation.data.listInvocation.options.hasAttachment !==
                  true &&
                representation.data.listInvocation.options.level == null,
            })
          : renderTodoTreeItems({
              nodes: tree,
              renderSummary: treeRenderSummary,
              renderBody: treeRenderBody,
              itemIdPrefix: 'todo-tree-item-',
              itemUi: 'todo-tree-item',
              childrenClassName: 'todo-tree-children',
              defaultExpandedIds: expandedIds,
              focusedItemId: treeFocusedItemId,
              storyTargetPrefix: 'todo-tree-toggle-',
              reorderIds: canReorderRoots
                ? new Set(representation.data.activeRootIds)
                : null,
              ...(branchPrioritizeId === null
                ? {}
                : { renderChildren: renderBranchTreeChildren }),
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

  if (!fragmentRead) {
    const readList = context.readList;

    if (representation.listRefreshKey && readList) {
      const children = treeChildren.splice(0);

      treeChildren.push({
        type: 'element',
        tag: 'fragment',
        renderKey: 'todo-filtered-list',
        props: {
          fragmentRefreshKey: representation.listRefreshKey,
          fragmentRefreshLocal: true,
          fragmentId: registerWebFragment((signal) => {
            signal.throwIfAborted();

            const latest = readList();

            const renderSection = (forcePaging: boolean) => {
              const rendered = renderList({
                snapshot: latest,
                context,
                viewKey,
                fragmentRead: true,
                forcePaging,
              });

              return {
                nodes:
                  rendered.tree.type === 'element'
                    ? (rendered.tree.children ?? [])
                    : [],
              };
            };

            const section = renderSection(false);

            return Buffer.byteLength(JSON.stringify(section)) >
              WEB_FRAGMENT_MAX_BYTES
              ? renderSection(true)
              : section;
          }),
        },
        children,
      });
    }

    treeChildren.push(buildRootTodoAddControls(representation));
    treeChildren.push(buildListAiCommandForm(representation, context));
  }

  return {
    kind: 'ui',
    version: 1,
    meta: { ...representation.meta, ...representation.data.listInvocation },
    sessionRestorePayload: {
      arguments: { rootId: representation.data.scope?.rootId ?? null },
      options: representation.data.listInvocation.options,
    },
    ...(representation.hasLiveStatus || representation.hasDirectAttachment
      ? { refreshOnKey: todoAttachmentScopeRefreshKey }
      : {}),
    widgetHelp: {
      title: 'Todo app',
      body: [
        'The easiest and most effective planning app. Prioritize root tasks and branch children by dragging and dropping, pick branch winners, create or edit todos with AI, and copy structured plans into your prompts.',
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
            'Pick branch winners and drag root tasks or branch children into priority order.',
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
        ...(representation.data.view === 'flat' && attachmentAction
          ? { toolbarActions: [attachmentAction], refreshable: true }
          : {}),
      },
      children: treeChildren,
    },
  };
}
