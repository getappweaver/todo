import { debug } from '@src/logger';

import { formatTodoDetail } from '../../output/todo-detail/format';
import type { TodoCommandAdapterParams } from '../../types/adapter-params';

import { handleAddCommand } from './handler';

export function adaptAddCommand(params: TodoCommandAdapterParams): string {
  const result = handleAddCommand({
    prefix: params.prefix,
    alias: params.alias,
    db: params.db,
    arguments: params.parsed.arguments,
    options: params.parsed.options,
  });

  if (result.type === 'error') {
    return result.message;
  }

  if (params.source === 'web') {
    debug('[fragment-update] todo add committed', {
      childId: result.item.id,
      parentId: result.item.parentId,
    });
  }

  return [
    `Todo created: #${result.item.id}`,
    formatTodoDetail({
      id: result.item.id,
      parent_id: result.item.parentId,
      todo: result.item.text,
      status: result.item.status,
      description: result.item.description,
      tags: result.item.tags,
      created_at: result.item.createdAt,
      updated_at: result.item.updatedAt,
      completed_at: result.item.completedAt,
    }),
  ].join('\n');
}
