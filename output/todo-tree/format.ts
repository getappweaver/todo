import type { Todo, TodoStatus } from '../../types/todos';

const BULLET = '- ';

export const TODO_STATUS_ICON: Record<string, string> = {
  pending: '[ ]',
  in_progress: '[~]',
  done: '[x]',
};

export function isActiveListTodo(todo: { status: string }): boolean {
  return todo.status !== 'done';
}

export function filterTodosForListTool(
  todos: Todo[],
  filter: TodoStatus[] | undefined,
): Todo[] {
  if (filter === undefined) {
    return todos.filter(isActiveListTodo);
  }

  return todos.filter((todo) => filter.includes(todo.status));
}

function buildChildMap(todos: Todo[]): Map<number | null, Todo[]> {
  const map = new Map<number | null, Todo[]>();

  for (const todo of todos) {
    const key = todo.parent_id ?? null;

    if (!map.has(key)) {
      map.set(key, []);
    }

    map.get(key)!.push(todo);
  }

  return map;
}

type FormatTodoSubtreeListHeaderProps = {
  cmd: string;
  rootId: number;
  rootTitle: string;
};

export function formatTodoSubtreeListHeader({
  cmd,
  rootId,
  rootTitle,
}: FormatTodoSubtreeListHeaderProps): string {
  const safe = rootTitle.replace(/\s+/g, ' ').trim() || '(unknown)';

  return `Focus to: #${rootId} "${safe}"\ntype "${cmd} unfocus" to return to top-level\n\n`;
}

type FormatTodoContextProps = {
  allTodos: Todo[];
  subtreeTodos: Todo[];
  rootId: number;
  showDescription: boolean;
};

function formatTodoLine(todo: Todo): string {
  const icon = TODO_STATUS_ICON[todo.status] ?? '[ ]';

  return `#${todo.id} ${icon} ${todo.todo}`;
}

export function formatTodoContext({
  allTodos,
  subtreeTodos,
  rootId,
  showDescription,
}: FormatTodoContextProps): string {
  const byId = new Map(allTodos.map((todo) => [todo.id, todo]));
  const item = byId.get(rootId);

  if (!item) {
    return `Todo not found: #${rootId}`;
  }

  const parent = item.parent_id === null ? null : byId.get(item.parent_id);
  const children = subtreeTodos.filter((todo) => todo.parent_id === rootId);
  const branch: Todo[] = [];
  let current: Todo | undefined = item;

  while (current) {
    branch.push(current);

    current =
      current.parent_id === null ? undefined : byId.get(current.parent_id);
  }

  branch.reverse();

  const lines = [formatTodoLine(item), '', 'Parent:'];
  lines.push(parent ? `- ${formatTodoLine(parent)}` : '- None');
  lines.push('', 'Direct Children:');

  lines.push(
    ...(children.length > 0
      ? children.map((child) => `- ${formatTodoLine(child)}`)
      : ['- None']),
  );

  lines.push('', 'Branch:');

  for (const [index, todo] of branch.entries()) {
    const prefix = index === 0 ? '' : `${'   '.repeat(index - 1)}└─ `;

    lines.push(`${prefix}${formatTodoLine(todo)}`);
  }

  const description = item.description?.trim();

  if (showDescription && description) {
    lines.push('', 'Description:', description);
  }

  return lines.join('\n');
}

type FormatTodoTreeProps = {
  todos: Todo[];
  showDescriptions: boolean;
  subtreeRootId: number | null;
  cmd: string;
};

export function formatTodoTree({
  todos,
  showDescriptions,
  subtreeRootId,
  cmd,
}: FormatTodoTreeProps): string {
  if (todos.length === 0) {
    return 'No todos.';
  }

  const subtreeHeader =
    subtreeRootId != null
      ? formatTodoSubtreeListHeader({
          cmd,
          rootId: subtreeRootId,
          rootTitle:
            todos.find((todo) => todo.id === subtreeRootId)?.todo ??
            '(unknown)',
        })
      : '';

  const toRender =
    subtreeRootId != null
      ? todos.map((todo) =>
          todo.id === subtreeRootId ? { ...todo, parent_id: null } : todo,
        )
      : todos;

  const childMap = buildChildMap(toRender);
  const lines: string[] = [];

  function render(parentId: number | null, prefix: string): void {
    const children = childMap.get(parentId) ?? [];

    for (const todo of children) {
      const icon = TODO_STATUS_ICON[todo.status] ?? '[ ]';
      const runIn = `${BULLET}${icon} `;

      lines.push(`${prefix}${runIn}${todo.todo} (id: ${todo.id})`);

      if (showDescriptions && todo.description?.trim()) {
        const descIndent = prefix + ' '.repeat(runIn.length);

        for (const line of todo.description.trim().split('\n')) {
          lines.push(`${descIndent}${line}`);
        }
      }

      render(todo.id, prefix + '  ');
    }
  }

  render(null, '  ');

  return subtreeHeader + lines.join('\n');
}
