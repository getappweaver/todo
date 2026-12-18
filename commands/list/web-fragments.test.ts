import assert from 'node:assert/strict';

import { Database } from 'bun:sqlite';
import { afterEach, beforeEach, describe, expect, test } from 'bun:test';

import type { PluginAgentService } from '@src/core/plugin';
import { WebFragmentSchema } from '@src/web/fragment-protocol';
import { serveWebFragment } from '@src/web/fragments';
import {
  WebRenderResultSchema,
  type WebAction,
  type WebElementNode,
  type WebNode,
} from '@src/web/ui-schema';

import { handleTodo } from '../../adapter';
import {
  createTodoAttachmentsTable,
  saveTodoAttachment,
} from '../../db/attachments';
import { createTodoTable } from '../../db/open';
import { getTodo } from '../../db/todos';

import { getChampionScope } from '../duel/db';

import { reconcileWebNodeArray } from '../../../../web/src/components/web-node/reconcile';

type CommandAction = Extract<WebAction, { type: 'command' }>;

function elements(nodes: readonly WebNode[]): WebElementNode[] {
  return nodes.flatMap((node) =>
    node.type === 'element'
      ? [
          node,
          ...elements([
            ...(node.summary ? [node.summary] : []),
            ...(node.children ?? []),
          ]),
        ]
      : [],
  );
}

function row(nodes: WebNode[], id: number) {
  return elements(nodes).find(
    (node) => node.renderKey === `todo-tree-item-${id}`,
  );
}

function isHighlighted(node: WebElementNode | undefined) {
  return (
    node?.summary?.type === 'element' &&
    node.summary.props?.className?.includes('todo-item-row--champion')
  );
}

function hasTrophy(node: WebElementNode | undefined): boolean {
  assert.ok(node?.summary, 'expected a rendered Todo row');

  const title = elements([node.summary]).find((element) =>
    element.props?.className?.split(' ').includes('todo-item-title'),
  );

  assert.ok(title, 'expected a Todo title');

  return (
    title.children?.some(
      (child) => child.type === 'text' && child.value.startsWith('🏆 '),
    ) ?? false
  );
}

function childBranch(nodes: WebNode[], id: number): WebElementNode {
  const parent = row(nodes, id);
  assert.ok(parent, `missing Todo row #${id}`);

  const branch = elements([parent]).find(
    (node) => node.renderKey === `todo-children-${id}`,
  );

  assert.ok(branch, `missing child branch #${id}`);

  return branch;
}

function action(
  nodes: WebNode[],
  subcommand: string,
  label: string | null = null,
): CommandAction {
  for (const node of elements(nodes)) {
    const value = node.props?.action;

    if (
      value?.type === 'command' &&
      value.subcommand === subcommand &&
      (label === null || node.props?.label === label)
    ) {
      return value;
    }
  }

  throw new Error(`Missing ${subcommand} action (${label ?? 'any label'})`);
}

function fragment(nodes: WebNode[], key: string | undefined): WebElementNode {
  assert.ok(key, 'action must target a fragment');

  const node = elements(nodes).find(
    (candidate) => candidate.props?.fragmentRefreshKey === key,
  );

  assert.ok(node, `missing fragment ${key}`);

  return node;
}

async function readPage(id: string | undefined): Promise<WebNode[]> {
  assert.ok(id, 'missing fragment handle');
  const response = await serveWebFragment(id, new AbortController().signal);
  assert.equal(response.status, 200);

  return WebFragmentSchema.parse(await response.json()).nodes;
}

async function readBranch(
  slot: WebElementNode,
  picking = false,
): Promise<WebNode[]> {
  const rows: WebNode[] = [];
  const visited = new Set<string>();
  let id = picking
    ? slot.props?.fragmentVariant?.fragmentId
    : slot.props?.fragmentId;
  assert.ok(id, 'missing branch handle');

  while (id) {
    assert.ok(!visited.has(id), 'continuation must advance');
    visited.add(id);
    const page = await readPage(id);
    const end = page.at(-1);

    id =
      end?.type === 'element' &&
      end.tag === 'fragment' &&
      end.props?.fragmentContinuation
        ? end.props.fragmentId
        : undefined;

    rows.push(...(id ? page.slice(0, -1) : page));
  }

  return rows;
}

function noAgentCall(): never {
  throw new Error('Unexpected agent or interactive prompt call');
}

const agent: PluginAgentService = {
  getDefaults: () => ({
    backend: 'opencode',
    provider: 'local',
    modelSource: 'core',
    model: null,
    effectiveModel: 'test/model',
    workspaceTarget: 'appweaver',
  }),
  getEffectiveModel: () => 'test/model',
  getAvailableModels: noAgentCall,
  run: noAgentCall,
  completeText: noAgentCall,
};

describe('Todo browserless UI fragments', () => {
  let db: Database;

  beforeEach(() => {
    db = new Database(':memory:');
    db.run('PRAGMA foreign_keys = ON');
    createTodoTable(db);
    createTodoAttachmentsTable(db);
  });

  afterEach(() => db.close());

  function run(...args: string[]) {
    return handleTodo({
      args,
      db,
      source: 'web',
      prefix: '/',
      alias: 'todo',
      sessionId: null,
      agent,
      identity: {
        name: 'todo',
        alias: 'todo',
        version: '0.0.0',
        description: 'Todo',
      },
      helpText: () => [],
      promptFn: noAgentCall,
      sendReply: noAgentCall,
    });
  }

  async function click(command: CommandAction, text: string | null = null) {
    expect(command.command).toBe('todo');

    if (command.subcommand === 'add') {
      assert.ok(text);
      const under = command.options.under;

      return run(
        'add',
        text,
        ...(under == null ? [] : ['--under', String(under)]),
      );
    }

    if (command.subcommand === 'pick') {
      const { parentId, duelArgs } = command.arguments;
      assert.ok(typeof parentId === 'number' && Array.isArray(duelArgs));

      return run('pick', String(parentId), ...duelArgs.map(String));
    }

    assert.ok(command.subcommand === 'done' || command.subcommand === 'delete');

    return run(command.subcommand, String(command.arguments.id));
  }

  function created(output: unknown): number {
    const match = /^Todo created: #(\d+)/.exec(String(output));
    assert.ok(match, String(output));

    return Number(match[1]);
  }

  async function add(text: string, parentId: number | null = null) {
    return created(
      await run(
        'add',
        text,
        ...(parentId === null ? [] : ['--under', String(parentId)]),
      ),
    );
  }

  async function list(...flags: string[]) {
    return [WebRenderResultSchema.parse(await run('list', ...flags)).tree];
  }

  async function fixture(count = 3, attached = false) {
    const parent = await add('Parent');
    const children = [];

    for (let i = 0; i < count; i++) {
      children.push(await add(`Child ${i + 1}`, parent));
    }

    if (attached) {
      saveTodoAttachment(db, {
        todoId: parent,
        sessionId: 'test-session',
        mode: 'allow_status_updates',
      });
    }

    const view = await list();
    const parentRow = row(view, parent);
    assert.ok(parentRow);

    const slot = elements([parentRow]).find(
      (node) => node.props?.fragmentVariant,
    );

    assert.ok(slot);

    return {
      parent,
      children,
      view,
      parentRow,
      slot,
      mounted: await readBranch(slot),
    };
  }

  async function pick(slot: WebElementNode, id: number) {
    const candidate = row(await readBranch(slot, true), id);
    assert.ok(candidate);
    expect(await click(action([candidate], 'pick', 'Pick'))).toMatch(/Picked/);
  }

  async function nestedWinners() {
    const root = await add('TODOs');

    const middle = await add(
      'attach session and agent, switch to that session',
      root,
    );

    const sibling = await add('todo add XXX __status <in_progress|done>', root);
    const leaf = await add('Drafts for web output', middle);
    await add('Another draft task', middle);

    const initial = await list();
    const rootSlot = childBranch(initial, root);
    const leafSlot = childBranch(await readBranch(rootSlot), middle);
    await pick(leafSlot, leaf);

    return { root, middle, sibling, leaf, rootSlot };
  }

  test('nested winners are highlighted along the path, with the trophy only on the leaf', async () => {
    const { root, middle, sibling, leaf, rootSlot } = await nestedWinners();
    await pick(rootSlot, middle);
    const scope = getChampionScope(db, null);
    expect(scope.currentChampionId).toBe(root);
    expect(getChampionScope(db, root).currentChampionId).toBe(middle);
    expect(getChampionScope(db, middle).currentChampionId).toBe(leaf);

    expect(
      scope.children
        .find((child) => child.id === root)
        ?.championPath.map((child) => child.id),
    ).toEqual([root, middle, leaf]);

    const view = await list();
    const branch = await readBranch(childBranch(view, root));
    const leaves = await readBranch(childBranch(branch, middle));

    const rows = [
      row(view, root),
      row(branch, middle),
      row(leaves, leaf),
      row(branch, sibling),
    ];

    expect(rows.map(isHighlighted)).toEqual([true, true, true, false]);
    expect(rows.map(hasTrophy)).toEqual([false, false, true, false]);
  });

  test('a stale but active branch winner stays highlighted and carries the trophy to its winning leaf', async () => {
    const { root, middle, sibling, leaf, rootSlot } = await nestedWinners();
    await pick(rootSlot, middle);
    const newChild = await add('New candidate', root);
    const changedScope = getChampionScope(db, root);
    expect(changedScope.currentChampionId).toBeNull();
    expect(changedScope.previousChampionId).toBe(middle);
    expect(getChampionScope(db, middle).currentChampionId).toBe(leaf);

    const view = await list();
    const branch = await readBranch(childBranch(view, root));
    const leaves = await readBranch(childBranch(branch, middle));

    const rows = [
      row(view, root),
      row(branch, middle),
      row(leaves, leaf),
      row(branch, sibling),
      row(branch, newChild),
    ];

    expect(rows.map(isHighlighted)).toEqual([true, true, true, false, false]);
    expect(rows.map(hasTrophy)).toEqual([false, false, true, false, false]);
  });

  test('picking a nested winner updates the mounted ancestor trophy via its advertised refresh', async () => {
    const { root, middle, leaf } = await nestedWinners();
    const view = await list();
    const rootRow = row(view, root);
    expect(hasTrophy(rootRow)).toBe(true);
    const slot = childBranch(view, root);
    const mounted = await readBranch(slot);
    const candidate = row(await readBranch(slot, true), middle);
    assert.ok(candidate);
    const command = action([candidate], 'pick', 'Pick');
    expect(await click(command)).toMatch(/Picked/);

    const target = fragment(view, command.refreshFragmentKey);

    expect(command.hideRevealOnFragmentApply).toBe(
      slot.props?.fragmentVariant?.revealId,
    );

    assert.ok(target.children, 'expected a seeded results slot');

    reconcileWebNodeArray(
      target.children,
      await readPage(target.props?.fragmentId),
    );

    expect(row(view, root)).toBe(rootRow);
    const refreshedSlot = childBranch(view, root);
    const mountedMiddle = row(mounted, middle);
    reconcileWebNodeArray(mounted, await readBranch(refreshedSlot));
    expect(row(mounted, middle)).toBe(mountedMiddle);
    expect(isHighlighted(row(mounted, middle))).toBe(true);
    const leaves = await readBranch(childBranch(mounted, middle));
    expect(hasTrophy(row(leaves, leaf))).toBe(true);

    expect(getChampionScope(db, root).currentChampionId).toBe(middle);
    expect(getChampionScope(db, middle).currentChampionId).toBe(leaf);
    expect(hasTrophy(row(view, root))).toBe(false);
  });

  test('adds the first root using the seeded results fragment', async () => {
    const view = await list();
    const addAction = action(view, 'add');
    const results = fragment(view, addAction.refreshFragmentKey);
    const id = created(await click(addAction, 'First root'));
    expect(row(await readPage(results.props?.fragmentId), id)).toBeDefined();
  });

  test('adds the first child through the containing results and loads the new branch', async () => {
    const parent = await add('Parent');
    const view = await list();
    const parentRow = row(view, parent);
    assert.ok(parentRow);
    const addAction = action([parentRow], 'add');
    expect(addAction.options.under).toBe(parent);
    const results = fragment(view, addAction.refreshFragmentKey);
    const id = created(await click(addAction, 'First child'));
    const fresh = await readPage(results.props?.fragmentId);
    expect(row(fresh, parent)).toBeDefined();
    const branch = elements(fresh).find((node) => node.props?.fragmentVariant);
    assert.ok(branch);
    expect(row(await readBranch(branch), id)).toBeDefined();
    expect(addAction.revealAfterFragmentRefresh).toBeUndefined();
  });

  test.each([false, true])(
    'adds a child to an expanded branch (attached: %s)',
    async (attached) => {
      const { parent, children, parentRow, slot, mounted, view } =
        await fixture(3, attached);

      const existing = row(mounted, children[0]);
      const addAction = action([parentRow], 'add');
      const id = created(await click(addAction, 'New candidate'));
      expect(getTodo(db, id)?.parent_id).toBe(parent);
      const target = fragment(view, addAction.refreshFragmentKey);

      expect(addAction.revealAfterFragmentRefresh?.targetId).toBe(
        slot.props?.fragmentVariant?.revealId,
      );

      const refreshedSlot =
        target === slot
          ? slot
          : fragment(
              await readPage(target.props?.fragmentId),
              slot.props?.fragmentRefreshKey,
            );

      reconcileWebNodeArray(mounted, await readBranch(refreshedSlot, true));
      expect(row(mounted, children[0])).toBe(existing);
      const added = row(mounted, id);
      assert.ok(added);
      expect(action([added], 'pick', 'Pick').arguments.parentId).toBe(parent);
      expect(action(mounted, 'pick', 'Skip').arguments.parentId).toBe(parent);
    },
  );

  test('adds a sibling, highlights the old winner and keeps it on confirmation', async () => {
    const { parent, children, slot } = await fixture();
    await pick(slot, children[0]);
    const candidate = row(await readBranch(slot), children[1]);
    assert.ok(candidate);

    const siblingAction = elements([candidate])
      .map((node) => node.props?.action)
      .find(
        (value): value is CommandAction =>
          value?.type === 'command' &&
          value.subcommand === 'add' &&
          value.options.under === parent,
      );

    assert.ok(siblingAction);
    const id = created(await click(siblingAction, 'New sibling'));
    const picker = await readBranch(slot, true);
    expect(isHighlighted(row(picker, children[0]))).toBe(true);
    expect(row(picker, id)).toBeDefined();
    expect(await click(action(picker, 'pick', 'Keep'))).toMatch(/Kept/);
    expect(isHighlighted(row(await readBranch(slot), children[0]))).toBe(true);
  });

  test.each(['delete', 'done'])(
    '%s removes a child and its subtree while keeping sibling nodes',
    async (subcommand) => {
      const { children, slot } = await fixture();
      const descendant = await add('Grandchild', children[0]);
      const mounted = await readBranch(slot);
      const doomed = row(mounted, children[0]);
      const survivor = row(mounted, children[1]);
      assert.ok(doomed && survivor);
      const remove = action([doomed], subcommand);
      expect(remove.revealAfterFragmentRefresh).toBeUndefined();
      expect(await click(remove)).toMatch(/deleted|marked done/);
      reconcileWebNodeArray(mounted, await readBranch(slot));
      expect(row(mounted, children[0])).toBeUndefined();
      expect(row(mounted, children[1])).toBe(survivor);

      expect(getTodo(db, descendant)?.status ?? null).toBe(
        subcommand === 'done' ? 'done' : null,
      );
    },
  );

  test('completing the winner selects the replacement fragment and preserves eligible rows', async () => {
    const { children, slot } = await fixture();
    await pick(slot, children[0]);
    const mounted = await readBranch(slot);
    const winner = row(mounted, children[0]);
    const survivor = row(mounted, children[1]);
    assert.ok(winner && survivor);
    const done = action([winner], 'done');
    const hint = done.revealAfterFragmentRefresh;
    const revealId = slot.props?.fragmentVariant?.revealId;
    assert.ok(hint && revealId);
    expect(hint.loadVariantDirectly).toBe(true);
    expect(hint.targetId).toBe(revealId);
    expect(await click(done)).toMatch(new RegExp(hint.outputPattern));
    reconcileWebNodeArray(mounted, await readBranch(slot, true));
    expect(row(mounted, children[0])).toBeUndefined();
    expect(row(mounted, children[1])).toBe(survivor);
    expect(await click(action([survivor], 'pick', 'Pick'))).toMatch(/Picked/);
    expect(isHighlighted(row(await readBranch(slot), children[1]))).toBe(true);
  });

  test('deleting the winner removes its highlight and allows picking a replacement', async () => {
    const { parent, children, slot } = await fixture();
    await pick(slot, children[0]);
    const winner = row(await readBranch(slot), children[0]);
    assert.ok(winner);
    expect(await click(action([winner], 'delete'))).toMatch(/deleted/);
    const fresh = await readBranch(slot);
    expect(row(fresh, children[0])).toBeUndefined();
    expect(getChampionScope(db, parent).currentChampionId).toBeNull();
    await pick(slot, children[1]);
    expect(isHighlighted(row(await readBranch(slot), children[1]))).toBe(true);
  });

  test('deleting the last child updates the containing parent and removes its child fragment', async () => {
    const { parent, children, view, slot, mounted } = await fixture(1);
    const child = row(mounted, children[0]);
    assert.ok(child);
    const remove = action([child], 'delete');
    const target = fragment(view, remove.refreshFragmentKey);
    expect(await click(remove)).toMatch(/deleted/);
    const updatedParent = row(await readPage(target.props?.fragmentId), parent);
    assert.ok(updatedParent);

    expect(
      elements([updatedParent]).some(
        (node) => node.renderKey === slot.renderKey,
      ),
    ).toBe(false);
  });

  test('Done retains a completed child in a view that includes completed items', async () => {
    const { parent, children } = await fixture();
    const view = await list('--status', 'all');
    const parentRow = row(view, parent);
    assert.ok(parentRow);

    const slot = elements([parentRow]).find(
      (node) => node.props?.fragmentVariant,
    );

    assert.ok(slot);
    const mounted = await readBranch(slot);
    const child = row(mounted, children[0]);
    assert.ok(child);
    const done = action([child], 'done');
    const target = fragment(view, done.refreshFragmentKey);
    expect(await click(done)).toMatch(/marked done/);

    const refreshedSlot = fragment(
      await readPage(target.props?.fragmentId),
      slot.props?.fragmentRefreshKey,
    );

    reconcileWebNodeArray(mounted, await readBranch(refreshedSlot));
    expect(row(mounted, children[0])).toBe(child);
    expect(getTodo(db, children[0])?.status).toBe('done');
  });

  test('reconciles a paginated picker using stable row identities', async () => {
    const { children, slot, mounted } = await fixture(20);
    const last = row(mounted, children[19]);
    assert.ok(last);
    reconcileWebNodeArray(mounted, await readBranch(slot, true));
    expect(row(mounted, children[19])).toBe(last);
    expect(await click(action([last], 'pick', 'Pick'))).toMatch(/Picked/);
    reconcileWebNodeArray(mounted, await readBranch(slot));
    expect(row(mounted, children[19])).toBe(last);
    expect(isHighlighted(last)).toBe(true);
  });
});
