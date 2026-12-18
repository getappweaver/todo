import type { WebNodeRoot } from '@src/web/ui-schema';

import type { TodoCommandAdapterParams } from '../../types/adapter-params';

import { getParentId } from './db';
import { handleDuelWebAction } from './web';

export function adaptDuelCommand(
  params: TodoCommandAdapterParams,
): string | WebNodeRoot {
  if (params.source !== 'web') {
    return 'Use Pick a winner in the web Todo list.';
  }

  const { parentId, duelArgs } = params.parsed.arguments;

  const tokens = Array.isArray(duelArgs)
    ? duelArgs.filter((value): value is string => typeof value === 'string')
    : [];

  if (tokens.length && tokens[0] !== 'web') {
    return `Usage: ${params.prefix}${params.alias} pick [parentId]`;
  }

  return handleDuelWebAction({
    parentId: getParentId(
      typeof parentId === 'number' ? [String(parentId)] : [],
      params.db,
    ),
    actionArgs: tokens.slice(1),
    db: params.db,
    commandAlias: params.alias,
  });
}
