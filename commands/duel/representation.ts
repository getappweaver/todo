import type { Todo } from '../../types/todos';

/**
 * A sibling in displayed order: roots follow the root order, children
 * follow `sort_order` with the stored branch winner pinned first.
 */
export type RankedTodo = Todo;

export type ChampionSource = 'manual' | 'prioritize';

export type ChampionRecord = {
  scopeKey: string;
  parentId: number | null;
  scopeHash: string;
  championId: number;
  source: ChampionSource;
  updatedAt: number;
};

export type ChampionTodo = RankedTodo & {
  championLeaf: RankedTodo;
  championPath: RankedTodo[];
};

export type ChampionScope = {
  parentId: number | null;
  scopeHash: string;
  children: ChampionTodo[];
  currentChampionId: number | null;
  previousChampionId: number | null;
};

export type StaleChampionCandidate = {
  scope: ChampionScope;
  champion: ChampionTodo;
  stored: ChampionRecord;
};
