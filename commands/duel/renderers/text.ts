import type { Todo } from '../../../types/todos';

const PATH_STATUS_ICON: Record<string, string> = {
  pending: '[ ]',
  in_progress: '[~]',
  done: '[x]',
};

const PATH_BULLET = '- ';

export function formatLeafWithAncestorPath(path: Todo[]): string {
  if (path.length === 0) {
    return '';
  }

  return path
    .map((todo, index) => {
      const prefix = '  '.repeat(2 * (index + 1));
      const icon = PATH_STATUS_ICON[todo.status] ?? '[ ]';

      return `${prefix}${PATH_BULLET}${icon} ${todo.todo}  (id: ${todo.id})`;
    })
    .join('\n');
}
