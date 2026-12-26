import type { Database } from 'bun:sqlite';

import { getAttachedTodoIds } from '../../db/attachments';
import {
  rollUpBranchActivity,
  type BranchActivity,
} from '../../db/branch-activity';
import { getRootOrderSnapshot } from '../../db/root-order';
import { getChildOrderSnapshot } from '../../db/sibling-order';
import type { Todo } from '../../types/todos';

import {
  findNextChampionScope,
  getChampionScope,
  getStaleChampionCandidate,
} from '../duel/db';

import {
  getFocusId,
  getTodo,
  isActiveListTodo,
  listTodos,
  listTodosInSubtree,
} from './db';
import {
  formatListStatusFilterChoices,
  type ListStatusFilter,
  ListStatusFilterSchema,
} from './status';

const TODO_PRIORITIZE_DEBUG = process.env.TODO_PRIORITIZE_DEBUG === '1';

function treeDepth(db: Database, todo: Todo): number {
  let depth = 0;
  let parentId = todo.parent_id;

  while (parentId !== null) {
    depth++;
    const parent = getTodo(db, parentId);

    if (!parent) {
      break;
    }

    parentId = parent.parent_id;
  }

  return depth;
}

function relativeDepth(
  db: Database,
  todo: Todo,
  rootId: number | null,
): number {
  const depth = treeDepth(db, todo);

  if (rootId === null) {
    return depth;
  }

  const root = getTodo(db, rootId);

  if (!root) {
    return depth;
  }

  return Math.max(0, depth - treeDepth(db, root));
}

function parseOptionalInteger(value: unknown): number | null {
  return typeof value === 'number' ? value : null;
}

function parseOptionalBoolean(value: unknown): boolean {
  return value === true;
}

function parseOptionalFilters(value: unknown): string[] | null {
  if (typeof value === 'string') {
    return [value.toLowerCase()];
  }

  if (Array.isArray(value)) {
    const filters = value
      .filter((item): item is string => typeof item === 'string')
      .map((item) => item.toLowerCase());

    return filters.length > 0 ? filters : null;
  }

  return null;
}

function getListUsage(prefix: string, alias: string): string {
  return `${prefix}${alias} list [<id>] [--status ${formatListStatusFilterChoices()}] [--flat] [--champion] [--has-attachment] [--desc] [--level <n>]`;
}

function filterTodosWithTreeContext(
  todos: Todo[],
  statuses: Set<string>,
): Todo[] {
  const byId = new Map(todos.map((todo) => [todo.id, todo]));
  const descendantsByParent = new Map<number, Todo[]>();
  const included = new Set<number>();

  for (const todo of todos) {
    if (todo.parent_id === null) {
      continue;
    }

    const siblings = descendantsByParent.get(todo.parent_id) ?? [];
    siblings.push(todo);
    descendantsByParent.set(todo.parent_id, siblings);
  }

  function includeAncestors(todo: Todo): void {
    let parentId = todo.parent_id;

    while (parentId !== null) {
      const parent = byId.get(parentId);

      if (!parent) {
        return;
      }

      included.add(parent.id);
      parentId = parent.parent_id;
    }
  }

  function includeDescendants(todoId: number): void {
    for (const child of descendantsByParent.get(todoId) ?? []) {
      included.add(child.id);
      includeDescendants(child.id);
    }
  }

  for (const todo of todos) {
    if (!statuses.has(todo.status)) {
      continue;
    }

    included.add(todo.id);
    includeAncestors(todo);
    includeDescendants(todo.id);
  }

  return todos.filter((todo) => included.has(todo.id));
}

type PriorityPrompt = {
  parentId: number | null;
  parentTitle: string;
  championId: number;
  championTitle: string;
  championPath: string[];
  scopeHash: string;
};

export type ListCommandResult =
  | {
      type: 'error';
      message: string;
      missingScope?: true;
    }
  | {
      type: 'empty';
      scope: { rootId: number; rootTitle: string } | null;
      view: 'tree' | 'flat';
      showDescriptions: boolean;
      message: string;
    }
  | {
      type: 'success';
      scope: { rootId: number; rootTitle: string } | null;
      view: 'tree' | 'flat';
      showDescriptions: boolean;
      priorityPrompt: PriorityPrompt | null;
      prioritizing: boolean;
      orderRevision: string;
      activeRootIds: number[];
      prioritizingBranchId: number | null;
      branchOrderRevision: string;
      branchActiveChildIds: number[];
      branchPinnedId: number | null;
      items: Array<{
        id: number;
        parentId: number | null;
        text: string;
        status: Todo['status'];
        branchActivity: BranchActivity | null;
        description: string | null;
        depth: number;
        isChampion: boolean;
        isPriorityWinner: boolean;
      }>;
    };

function championViewState(params: {
  db: Database;
  todos: Todo[];
  rootId: number | null;
}): { championIds: Set<number>; priorityWinnerId: number | null } {
  const championIds = new Set<number>();
  const parentIds = new Set<number | null>([params.rootId]);
  const scopes = new Map<number | null, ReturnType<typeof getChampionScope>>();

  function readScope(parentId: number | null) {
    const cached = scopes.get(parentId);

    if (cached) {
      return cached;
    }

    const scope = getChampionScope(params.db, parentId);
    scopes.set(parentId, scope);

    return scope;
  }

  for (const todo of params.todos) {
    parentIds.add(todo.parent_id ?? null);
  }

  for (const parentId of parentIds) {
    const scope = readScope(parentId);

    const displayedChampion =
      scope.currentChampionId ?? scope.previousChampionId;

    if (displayedChampion !== null) {
      championIds.add(displayedChampion);
    }
  }

  // Pending re-picks keep their active incumbent in the displayed winner path.
  // Ranking hashes and re-pick eligibility still use the confirmed winner path.
  const rootScope = readScope(params.rootId);
  let priorityWinnerId =
    rootScope.currentChampionId ?? rootScope.previousChampionId;

  while (priorityWinnerId !== null) {
    const scope = readScope(priorityWinnerId);

    const nextId =
      scope.currentChampionId ??
      scope.previousChampionId ??
      (scope.children.length === 1 ? scope.children[0].id : null);

    if (nextId === null) {
      break;
    }

    priorityWinnerId = nextId;
  }

  return { championIds, priorityWinnerId };
}

function priorityPromptForRoot(params: {
  db: Database;
  rootId: number | null;
}): PriorityPrompt | null {
  const nextScope = findNextChampionScope(params.db, params.rootId);

  if (nextScope === null) {
    return null;
  }

  const stale = getStaleChampionCandidate(params.db, nextScope.parentId);

  if (stale === null || stale.scope.scopeHash !== nextScope.scopeHash) {
    return null;
  }

  const parent =
    stale.scope.parentId === null
      ? null
      : getTodo(params.db, stale.scope.parentId);

  const prompt = {
    parentId: stale.scope.parentId,
    parentTitle: parent?.todo ?? 'top-level todos',
    championId: stale.champion.id,
    championTitle: stale.champion.todo,
    championPath: stale.champion.championPath.map((item) => item.todo),
    scopeHash: stale.scope.scopeHash,
  };

  if (TODO_PRIORITIZE_DEBUG) {
    console.log(
      '[todo:prioritize] list-stale-prompt',
      JSON.stringify({
        parentId: prompt.parentId,
        parentTitle: prompt.parentTitle,
        championId: prompt.championId,
        oldScopeHash: stale.stored.scopeHash,
        newScopeHash: stale.scope.scopeHash,
      }),
    );
  }

  return prompt;
}

type FilterTodosToMatchedProps = {
  todos: Todo[];
  matchedIds: Set<number>;
  flat: boolean;
  level: number | null;
};

/**
 * Keep matched todos. In tree view, ancestors of matches are retained so
 * matches keep their branch context; in flat (or level) view, matched
 * ancestors are dropped instead of shown as extra structure.
 */
function filterTodosToMatched({
  todos,
  matchedIds,
  flat,
  level,
}: FilterTodosToMatchedProps): Todo[] {
  const wanted = new Set(matchedIds);
  const byId = new Map(todos.map((todo) => [todo.id, todo]));

  if (!flat && level === null) {
    for (const id of [...wanted]) {
      let parentId = byId.get(id)?.parent_id ?? null;

      while (parentId !== null && !wanted.has(parentId)) {
        const parent = byId.get(parentId);

        if (!parent) {
          break;
        }

        wanted.add(parent.id);
        parentId = parent.parent_id;
      }
    }
  } else {
    const ancestors = new Set<number>();

    for (const id of [...wanted]) {
      let parentId = byId.get(id)?.parent_id ?? null;

      while (parentId !== null) {
        if (wanted.has(parentId)) {
          ancestors.add(parentId);
        }

        parentId = byId.get(parentId)?.parent_id ?? null;
      }
    }

    for (const id of ancestors) {
      wanted.delete(id);
    }
  }

  return todos.filter((todo) => wanted.has(todo.id));
}

export function handleListCommand(params: {
  prefix: string;
  alias: string;
  db: Database;
  arguments: Record<string, unknown>;
  options: Record<string, unknown>;
}): ListCommandResult {
  const explicitRootId = parseOptionalInteger(params.arguments.rootId);

  const rootId =
    params.arguments.rootId === null
      ? null
      : (explicitRootId ?? getFocusId(params.db));

  const filters = parseOptionalFilters(params.options.status);
  const flat = parseOptionalBoolean(params.options.flat);
  const championOnly = parseOptionalBoolean(params.options.champion);
  const hasAttachmentOnly = parseOptionalBoolean(params.options.hasAttachment);
  const showDescriptions = parseOptionalBoolean(params.options.desc);
  const level = parseOptionalInteger(params.options.level);
  const prioritize = parseOptionalBoolean(params.options.prioritize);

  const prioritizeBranch = parseOptionalInteger(
    params.options.prioritizeBranch,
  );

  const parsedFilters = filters?.map((filter) =>
    ListStatusFilterSchema.safeParse(filter),
  );

  if (parsedFilters?.some((filter) => !filter.success)) {
    return {
      type: 'error',
      message: `Usage: ${getListUsage(params.prefix, params.alias)}`,
    };
  }

  if (level !== null && level < 0) {
    return {
      type: 'error',
      message: `Usage: ${getListUsage(params.prefix, params.alias)}`,
    };
  }

  if (rootId !== null && !getTodo(params.db, rootId)) {
    return {
      type: 'error',
      message: `Todo not found: #${rootId}`,
      missingScope: true,
    };
  }

  const scope =
    rootId === null
      ? null
      : {
          rootId,
          rootTitle: getTodo(params.db, rootId)!.todo,
        };

  let todos =
    rootId === null
      ? listTodos(params.db)
      : listTodosInSubtree(params.db, rootId);

  const statusFilters = parsedFilters?.map((filter) => filter.data) as
    ListStatusFilter[] | undefined;

  const branchActivity = rollUpBranchActivity(todos);

  if (!statusFilters) {
    todos = todos.filter(isActiveListTodo);
  } else if (!statusFilters.includes('all')) {
    const allowedStatuses = new Set(statusFilters);
    todos = filterTodosWithTreeContext(todos, allowedStatuses);
  }

  if (level !== null) {
    todos = todos.filter(
      (todo) => relativeDepth(params.db, todo, rootId) === level,
    );
  }

  const champions = championViewState({
    db: params.db,
    todos,
    rootId,
  });

  if (championOnly) {
    const matchedIds = new Set<number>();

    for (const todo of todos) {
      if (
        champions.championIds.has(todo.id) ||
        champions.priorityWinnerId === todo.id
      ) {
        matchedIds.add(todo.id);
      }
    }

    todos = filterTodosToMatched({
      todos,
      matchedIds,
      flat,
      level,
    });
  }

  if (hasAttachmentOnly) {
    const attachedIds = getAttachedTodoIds(params.db);
    const matchedIds = new Set<number>();

    for (const todo of todos) {
      if (attachedIds.has(todo.id)) {
        matchedIds.add(todo.id);
      }
    }

    todos = filterTodosToMatched({
      todos,
      matchedIds,
      flat,
      level,
    });
  }

  if (todos.length === 0) {
    return {
      type: 'empty',
      scope,
      view: flat || level !== null ? 'flat' : 'tree',
      showDescriptions,
      message: 'No todos matching filter.',
    };
  }

  const priorityPrompt = priorityPromptForRoot({ db: params.db, rootId });
  const rootOrder = getRootOrderSnapshot(params.db);
  const view = flat || level !== null ? 'flat' : 'tree';
  const prioritizing = prioritize && rootId === null && view === 'tree';

  // Branch prioritization reorders one branch's active children in place.
  // The stored winner stays pinned first and is excluded from reordering.
  let prioritizingBranchId: number | null = null;
  let branchOrderRevision = '';
  let branchActiveChildIds: number[] = [];
  let branchPinnedId: number | null = null;

  if (
    prioritizeBranch !== null &&
    view === 'tree' &&
    !championOnly &&
    !hasAttachmentOnly &&
    todos.some((todo) => todo.id === prioritizeBranch)
  ) {
    const snapshot = getChildOrderSnapshot(params.db, prioritizeBranch);

    if (snapshot.activeIds.length >= 2) {
      prioritizingBranchId = prioritizeBranch;
      branchOrderRevision = snapshot.orderRevision;
      branchActiveChildIds = snapshot.activeIds;
      branchPinnedId = snapshot.pinnedId;
    }
  }

  return {
    type: 'success',
    scope,
    view,
    showDescriptions,
    priorityPrompt,
    prioritizing,
    orderRevision: rootOrder.orderRevision,
    activeRootIds: rootOrder.activeRootIds,
    prioritizingBranchId,
    branchOrderRevision,
    branchActiveChildIds,
    branchPinnedId,
    items: todos.map((todo: Todo) => ({
      id: todo.id,
      parentId:
        rootId !== null && todo.id === rootId ? null : (todo.parent_id ?? null),
      text: todo.todo,
      status: todo.status,
      branchActivity: branchActivity.get(todo.id) ?? null,
      description: todo.description,
      depth:
        rootId !== null && todo.id === rootId
          ? 0
          : relativeDepth(params.db, todo, rootId),
      isChampion: champions.championIds.has(todo.id),
      isPriorityWinner: champions.priorityWinnerId === todo.id,
    })),
  };
}
