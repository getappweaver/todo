import type { Todo } from '../types/todos';

export type BranchActivity = 'pending' | 'in_progress';
type ActivityTodo = Pick<Todo, 'id' | 'parent_id' | 'status'>;

/** Input is in tree order, with parents before their descendants. */
export function rollUpBranchActivity(
  todos: readonly ActivityTodo[],
): Map<number, BranchActivity> {
  const byId = new Map<number, BranchActivity>();

  for (let index = todos.length - 1; index >= 0; index--) {
    const todo = todos[index];
    const descendants = byId.get(todo.id);

    const activity =
      todo.status === 'in_progress' || descendants === 'in_progress'
        ? 'in_progress'
        : (descendants ?? (todo.status === 'pending' ? 'pending' : null));

    if (
      todo.parent_id !== null &&
      activity &&
      byId.get(todo.parent_id) !== 'in_progress'
    ) {
      byId.set(todo.parent_id, activity);
    }
  }

  return byId;
}
