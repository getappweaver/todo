import type { Database } from 'bun:sqlite';
import type { z } from 'zod';

import type { NotificationPublisher } from '@src/core/notifications';

import {
  getTodoAttachmentsBySession,
  isTodoInAttachmentSubtree,
  type TodoAttachment,
} from '../db/attachments';
import { createDraftSessionId, storeDraft } from '../db/drafts';
import { openDb } from '../db/open';
import {
  createTodosFromDraftTree,
  deleteTodo,
  getTodo,
  listTodos,
  listTodosInSubtree,
  updateTodo,
} from '../db/todos';
import {
  publishDraftNotice,
  todoResourceProviderId,
} from '../draft-notifications';
import { formatDraftReply, hasDraftChildren } from '../output/draft/format';
import {
  formatTodoContext,
  filterTodosForListTool,
  formatTodoTree,
} from '../output/todo-tree/format';
import type { CreateTodoDraft } from '../types/drafts';
import type { TodoStatus } from '../types/todos';

import type {
  TodoCreateCallSchema,
  TodoDeleteCallSchema,
  TodoToolCall,
  TodoUpdateCallSchema,
} from './schema';

function emptyTodoListMessage(filter: TodoStatus[] | undefined): string {
  if (filter === undefined) {
    return 'No active todos.';
  }

  if (filter.length === 1 && filter[0] === 'done') {
    return 'No done todos.';
  }

  return 'No todos matching filter.';
}

const BULLET = '- ';

function formatDraftTreeLines(node: CreateTodoDraft, prefix: string): string[] {
  const lines: string[] = [];
  lines.push(`${prefix}${BULLET}${node.todo}`);

  const extraIndent = prefix + ' '.repeat(BULLET.length);
  const desc = node.description?.trim();

  if (desc) {
    for (const line of desc.split('\n')) {
      lines.push(`${extraIndent}${line}`);
    }
  }

  if (node.tags?.length) {
    lines.push(`${extraIndent}tags: ${node.tags.join(', ')}`);
  }

  for (const child of node.children ?? []) {
    lines.push(...formatDraftTreeLines(child, prefix + '  '));
  }

  return lines;
}

function formatCreatePreview(
  draftId: number,
  call: z.infer<typeof TodoCreateCallSchema>,
  cmd: string,
): string {
  const { input } = call;
  const treeLines = formatDraftTreeLines(input, '  ');

  const title = hasDraftChildren(input)
    ? "I'm going to create the following todo tree:"
    : "I'm going to create the following todo item:";

  return [
    title,
    '',
    ...treeLines,
    '',
    `Draft ID: ${draftId}`,
    formatDraftReply(cmd, draftId, 'create'),
  ].join('\n');
}

const UPDATE_PREVIEW_FIELDS: Array<{
  key: keyof z.infer<typeof TodoUpdateCallSchema>['input'];
  label: string;
}> = [
  { key: 'todo', label: 'todo' },
  { key: 'status', label: 'status' },
  { key: 'description', label: 'description' },
  { key: 'tags', label: 'tags' },
];

function formatUpdatePreview(
  draftId: number,
  call: z.infer<typeof TodoUpdateCallSchema>,
  db: Database,
  cmd: string,
): string {
  const { input } = call;
  const existing = getTodo(db, input.id);

  const titleLine = existing
    ? `Todo #${input.id}: "${existing.todo}"`
    : `Todo #${input.id}`;

  const formatVal = (value: string | string[] | null | undefined): string => {
    if (value === undefined || value === null) {
      return '—';
    }

    return Array.isArray(value) ? value.join(', ') : String(value);
  };

  const lines = UPDATE_PREVIEW_FIELDS.map(({ key, label }) => {
    const current = existing
      ? (existing as Record<string, unknown>)[String(key)]
      : undefined;

    const next = (input as Record<string, unknown>)[String(key)];
    const hasChange = key in input && next !== undefined;

    const value = hasChange
      ? `${formatVal(current as string | string[] | null | undefined)} -> ${formatVal(next as string | string[] | null | undefined)}`
      : formatVal(current as string | string[] | null | undefined);

    return `  ${label.padEnd(12)}: ${value}`;
  });

  return [
    `I'm going to update ${titleLine}`,
    '',
    ...lines,
    '',
    `Draft ID: ${draftId}`,
    formatDraftReply(cmd, draftId, 'update'),
  ].join('\n');
}

function formatDeletePreview(
  draftId: number,
  call: z.infer<typeof TodoDeleteCallSchema>,
  db: Database,
  cmd: string,
): string {
  const todo = getTodo(db, call.input.id);
  const name = todo ? `"${todo.todo}"` : `#${call.input.id}`;

  return [
    `I'm going to delete todo ${name} (id: ${call.input.id}) and all its descendants.`,
    '',
    `Draft ID: ${draftId}`,
    formatDraftReply(cmd, draftId, 'delete'),
  ].join('\n');
}

type ResolveDirectApplyProps = {
  db: Database;
  sessionId: string | null;
  call: TodoToolCall;
};

function isStatusOnlyUpdate(input: Record<string, unknown>): boolean {
  const keys = Object.keys(input);

  return (
    keys.includes('status') &&
    keys.every((key) => key === 'id' || key === 'status')
  );
}

/**
 * Returns the session attachment whose subtree contains the call target when
 * this call may be applied directly under that attachment's mode. Attached
 * subtrees are disjoint, so at most one attachment can match. Otherwise
 * null (draft).
 *
 * - allow_status_updates: status-only updates inside the subtree.
 * - keep_working: create (under a subtree parent), update, and delete
 *   inside the subtree.
 * - review_completion_and_deletion: create in the subtree, edit descendants
 *   without marking them Done, and start the attached item with a status-only
 *   Pending → In progress update. Other changes to the attached item and all
 *   deletions require review.
 */
export function resolveDirectApply(
  props: ResolveDirectApplyProps,
): TodoAttachment | null {
  const { db, sessionId, call } = props;

  if (!sessionId || call.type === 'list') {
    return null;
  }

  const attachments = getTodoAttachmentsBySession(db, sessionId);

  if (attachments.length === 0) {
    return null;
  }

  if (call.type === 'create') {
    const parentId = call.input.parent_id;

    if (parentId === null || parentId === undefined || !getTodo(db, parentId)) {
      return null;
    }

    return (
      attachments.find(
        (attachment) =>
          (attachment.mode === 'keep_working' ||
            attachment.mode === 'review_completion_and_deletion') &&
          isTodoInAttachmentSubtree(db, attachment, parentId),
      ) ?? null
    );
  }

  const targetId = call.input.id;

  const attachment = attachments.find((candidate) =>
    isTodoInAttachmentSubtree(db, candidate, targetId),
  );

  if (!attachment) {
    return null;
  }

  if (call.type === 'update') {
    if (attachment.mode === 'keep_working') {
      return attachment;
    }

    if (attachment.mode === 'review_completion_and_deletion') {
      if (targetId !== attachment.todoId) {
        return call.input.status !== 'done' ? attachment : null;
      }

      return call.input.status === 'in_progress' &&
        isStatusOnlyUpdate(call.input) &&
        getTodo(db, targetId)?.status === 'pending'
        ? attachment
        : null;
    }

    if (
      attachment.mode === 'allow_status_updates' &&
      isStatusOnlyUpdate(call.input)
    ) {
      return attachment;
    }

    return null;
  }

  return attachment.mode === 'keep_working' ? attachment : null;
}

type ApplyToolCallDirectlyProps = {
  db: Database;
  attachment: TodoAttachment;
  call: TodoToolCall;
};

export function applyToolCallDirectly(
  props: ApplyToolCallDirectlyProps,
): string {
  const { db, attachment, call } = props;
  const note = `(applied directly — session mode: ${attachment.mode})`;

  switch (call.type) {
    case 'create': {
      const created = createTodosFromDraftTree(db, call.input, 'agent');

      return [
        created.length === 1
          ? `Todo created: #${created[0].id} "${created[0].todo}" ${note}`
          : `Created ${created.length} todos ${note}:`,
        ...created.slice(1).map((todo) => `- #${todo.id} "${todo.todo}"`),
      ].join('\n');
    }

    case 'update': {
      const before = getTodo(db, call.input.id);
      const updated = updateTodo(db, call.input);

      if (!updated) {
        return `Todo not found: #${call.input.id}`;
      }

      const statusLine =
        before && before.status !== updated.status
          ? `Status ${before.status} -> ${updated.status}. `
          : '';

      return `Todo updated: #${updated.id} "${updated.todo}". ${statusLine}${note}`;
    }

    case 'delete': {
      const todo = getTodo(db, call.input.id);
      const deleted = deleteTodo(db, call.input.id);

      return deleted
        ? `Todo deleted: "${todo?.todo ?? call.input.id}" (id: #${call.input.id}, including descendants) ${note}`
        : `Todo not found: #${call.input.id}`;
    }

    default:
      return 'Nothing to apply.';
  }
}

export function agentInstructions(alias: string, prefix: string): string {
  return `## Todo (${alias} tools)

When creating todos:
- One \`create\` call creates a full todo tree directly when the attachment permits it, or creates one draft for that tree.
- For parent/child todos, put the entire tree in \`input.children\` inside the same \`create\` call.
- Do NOT create the parent first and then create children separately using \`parent_id\`.
- Each node uses the same shape inside \`children\`:
  { todo, parent_id: null, description, tags, children? }

The user reviews drafts from the notification inbox. If a notification cannot be published, relay the CLI's preview and fallback reply commands, which use the active command prefix. Do not approve drafts yourself.

Attachment modes:
- When this session is attached to one or more Todos (each with its own mode), include your AppWeaver session ID from the runtime context as a top-level \`"sessionId"\` field in mutating tool JSON: \`{"sessionId":"ses_...","input":{...},"original_prompt":"..."}\`.
- Status-only updates inside an \`allow_status_updates\` attachment's subtree and create/update/delete inside a \`keep_working\` attachment's subtree may then be applied directly under that attachment's mode; the output says so and there is no draft to accept. Relay it verbatim.
- Under \`review_completion_and_deletion\`, create subtasks directly under the attached item or its descendants, update descendants directly unless marking them Done, and change the attached item from Pending to In progress directly with a status-only update. Completion, deletion, and all other changes to the attached item require drafts. Draft calls return immediately: continue unrelated work, but don't assume the draft was approved.
- Everything else (outside every attached subtree, mixed-field updates under \`allow_status_updates\`, unattached sessions, \`wait_for_review\`) still creates a draft for the user to review.

List policy:
- For \`list\`, omit \`filter\` for active todos (\`pending\` + \`in_progress\`; not \`done\`), same as \`${prefix}${alias} list\` with no filter. If \`filter\` is set, it must be a non-empty array of statuses to include (e.g. \`["in_progress"]\`, \`["done"]\`, or all three for everything). Combine statuses as needed.
- If the user mentions a todo by copied ID (for example \`#154\`) and you need its context before answering or mutating, call \`list\` with \`id: 154\` first. ID-scoped \`list\` returns the todo, its parent, direct children, and an ancestry branch; use \`desc: true\` when the todo description matters.

Output policy:
- For \`list\`, return the tool output verbatim. It includes status markers (\`[ ]\`, \`[~]\`, etc.) and todo IDs. Do not rewrite it or drop this context.
- For mutating calls (\`create\`, \`update\`, \`delete\`), return the CLI output to the user verbatim.
- When the tool reports that the draft is ready in the inbox, relay that short confirmation without duplicating the preview in chat. Otherwise relay the fallback preview and reply commands or the direct-apply confirmation as returned.
`;
}

type ExecuteToolProps = {
  alias: string;
  prefix: string;
  call: TodoToolCall;
  db: Database;
  sessionId?: string | null;
  notifications?: NotificationPublisher;
};

export async function executeTool(params: ExecuteToolProps): Promise<string> {
  const cmd = `${params.prefix}${params.alias}`;

  const notify = (id: number) =>
    publishDraftNotice({
      db: params.db,
      publisher: params.notifications,
      providerId: todoResourceProviderId,
      alias: params.alias,
      id,
    });

  function notifiedDraft(id: number): string {
    return `Todo draft #${id} is ready for review. Open it from the 🔔 notification inbox.`;
  }

  const attachment = resolveDirectApply({
    db: params.db,
    sessionId: params.sessionId ?? null,
    call: params.call,
  });

  if (attachment) {
    return applyToolCallDirectly({
      db: params.db,
      attachment,
      call: params.call,
    });
  }

  switch (params.call.type) {
    case 'list': {
      const rootId = params.call.id;

      if (rootId !== undefined && !getTodo(params.db, rootId)) {
        return `Todo not found: #${rootId}`;
      }

      const allTodos = listTodos(params.db);

      const todos =
        rootId === undefined ? allTodos : listTodosInSubtree(params.db, rootId);

      const statusFilter = params.call.filter;
      const desc = params.call.desc ?? false;

      const filtered =
        rootId === undefined || statusFilter !== undefined
          ? filterTodosForListTool(todos, statusFilter)
          : todos;

      if (filtered.length === 0) {
        return emptyTodoListMessage(statusFilter);
      }

      return rootId === undefined
        ? formatTodoTree({
            todos: filtered,
            showDescriptions: desc,
            subtreeRootId: null,
            cmd,
          })
        : formatTodoContext({
            allTodos,
            subtreeTodos: filtered,
            rootId,
            showDescription: desc,
          });
    }

    case 'create': {
      const draftId = storeDraft(params.db, {
        sessionId: createDraftSessionId(),
        kind: 'create',
        input: params.call.input,
        originalPrompt: params.call.original_prompt,
      });

      return (await notify(draftId))
        ? notifiedDraft(draftId)
        : formatCreatePreview(draftId, params.call, cmd);
    }

    case 'update': {
      const draftId = storeDraft(params.db, {
        sessionId: createDraftSessionId(),
        kind: 'update',
        input: params.call.input,
        originalPrompt: params.call.original_prompt,
      });

      return (await notify(draftId))
        ? notifiedDraft(draftId)
        : formatUpdatePreview(draftId, params.call, params.db, cmd);
    }

    case 'delete': {
      const draftId = storeDraft(params.db, {
        sessionId: createDraftSessionId(),
        kind: 'delete',
        input: params.call.input,
        originalPrompt: params.call.original_prompt,
      });

      return (await notify(draftId))
        ? notifiedDraft(draftId)
        : formatDeletePreview(draftId, params.call, params.db, cmd);
    }
  }
}

export { openDb };
