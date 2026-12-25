import type { TodoDraftRow } from '../../types/drafts';
import type { Todo } from '../../types/todos';

function summarizeTitle(title: string, limit: number): string {
  const text = title.trim().replace(/\s+/g, ' ');

  return text.length > limit ? `${text.slice(0, limit - 1).trimEnd()}…` : text;
}

function formatStatus(status: Todo['status']): string {
  return status.replaceAll('_', ' ');
}

export function formatDraftNotice(draft: TodoDraftRow, target: Todo | null) {
  const draftLabel = `Draft #${draft.id}`;

  if (draft.kind === 'create') {
    const under =
      draft.input.parent_id == null
        ? ''
        : ` under Todo #${draft.input.parent_id}`;

    const title = draft.input.children?.length
      ? 'Create Todo tree'
      : 'Create Todo';

    return {
      title: summarizeTitle(`${title} “${draft.input.todo}”${under}`, 200),
      body: draftLabel,
    };
  }

  const title = target?.todo.trim() ? ` “${target.todo}”` : '';
  const item = `Todo #${draft.input.id}${title}`;

  if (draft.kind === 'delete') {
    return {
      title: summarizeTitle(`Delete ${item}`, 200),
      body: `Includes subtasks · ${draftLabel}`,
    };
  }

  const { status, todo, description, tags } = draft.input;

  const fields = [
    todo === undefined ? null : 'title',
    description === undefined ? null : 'description',
    tags === undefined ? null : 'tags',
  ].filter((field) => field !== null);

  const change =
    status === undefined
      ? 'Update'
      : target
        ? `Update status ${formatStatus(target.status)} → ${formatStatus(status)} for`
        : `Update status to ${formatStatus(status)} for`;

  return {
    title: summarizeTitle(`${change} ${item}`, 200),
    body: [
      fields.length
        ? `${status === undefined ? 'Changes' : 'Also changes'}: ${fields.join(', ')}`
        : '',
      todo === undefined ? '' : summarizeTitle(`New title: “${todo}”`, 300),
      draftLabel,
    ]
      .filter(Boolean)
      .join(' · '),
  };
}
