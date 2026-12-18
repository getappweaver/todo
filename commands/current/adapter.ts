import type { ParsedCliInvocation } from '@src/system/parser-cli';

import type { TodoCommandAdapterParams } from '../../types/adapter-params';

import { handleCurrentCommand } from '../duel/handler';

function toArgs(parsed: ParsedCliInvocation): string[] {
  const parentId = parsed.arguments.parentId;

  return typeof parentId === 'number' ? [String(parentId)] : [];
}

export function adaptCurrentCommand(params: TodoCommandAdapterParams): string {
  return handleCurrentCommand({
    args: toArgs(params.parsed),
    db: params.db,
  });
}
