import type { Database } from 'bun:sqlite';

import { ResourceViewV1 } from '@src/capabilities/resource-view.v1';
import type { NotificationPublisher } from '@src/core/notifications';
import { log } from '@src/logger';
import type { WebAction } from '@src/web/ui-schema';

import { todoDraftDecisionActions } from './commands/drafts/review-actions';
import { getDraft } from './db/drafts';
import { publishTodoItemChange } from './db/live-status';
import { getTodo } from './db/todos';
import { formatDraftNotice } from './output/draft/notice';
import todoPackage from './package.json';

export const todoResourceProviderId = `${todoPackage.name}/resource-view/v1`;

type DraftNotice = { id: number; sessionId: string; target: number | null };

export function createDraftNoticesTable(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS todo_draft_notices (
    id INTEGER NOT NULL, sessionId TEXT NOT NULL, target INTEGER,
    PRIMARY KEY (id, sessionId)
  )`);

  db.run(
    'CREATE INDEX IF NOT EXISTS todo_draft_notices_target ON todo_draft_notices(target)',
  );
}

export function todoDraftAddress(
  providerId: string,
  notice: Pick<DraftNotice, 'id' | 'sessionId'>,
) {
  return {
    capability: ResourceViewV1.capability,
    providerId,
    resourceType: 'draft',
    resourceId: `${notice.id}:${notice.sessionId}`,
    surface: 'modal' as const,
  };
}

function noticeKey(notice: DraftNotice): string {
  return `draft:${notice.id}:${notice.sessionId}`;
}

type PublishDraftNoticeProps = {
  db: Database;
  publisher: NotificationPublisher | undefined;
  providerId: string;
  alias: string;
  id: number;
};

export async function publishDraftNotice({
  db,
  publisher,
  providerId,
  alias,
  id,
}: PublishDraftNoticeProps): Promise<boolean> {
  const draft = getDraft(db, id);

  if (!publisher || !draft) {
    return false;
  }

  const target =
    draft.kind === 'create' ? (draft.input.parent_id ?? null) : draft.input.id;

  const notice = { id, sessionId: draft.sessionId, target };

  try {
    await publisher.publish({
      ...formatDraftNotice(draft, target === null ? null : getTodo(db, target)),
      action: {
        label: 'Review draft',
        address: todoDraftAddress(providerId, notice),
      },
      actions: todoDraftDecisionActions(alias, draft),
      dedupeKey: noticeKey(notice),
      dismissible: false,
    });

    if (getDraft(db, id)?.sessionId !== draft.sessionId) {
      await publisher.close(noticeKey(notice));

      return false;
    }

    db.run(
      'INSERT OR IGNORE INTO todo_draft_notices (id, sessionId, target) VALUES (?, ?, ?)',
      [id, draft.sessionId, target],
    );

    if (target !== null) {
      publishTodoItemChange(target);
    }

    return true;
  } catch (err) {
    // The draft is already saved; keep returning its ID so callers do not retry.
    log.warn(`Could not publish draft #${id} notification: ${String(err)}`);

    return false;
  }
}

export function readTodoDraftNotice(
  db: Database,
  target: number,
): DraftNotice | null {
  return db
    .query<DraftNotice, [number]>(
      `SELECT n.* FROM todo_draft_notices n
    JOIN todo_drafts d ON d.id = n.id AND d.session_id = n.sessionId
    WHERE n.target = ? ORDER BY d.created_at DESC, d.id DESC LIMIT 1`,
    )
    .get(target);
}

export function listTodoDraftActions(
  db: Database,
  target: number,
): Array<{ label: string; action: WebAction }> {
  return db
    .query<DraftNotice, [number]>(
      `SELECT n.* FROM todo_draft_notices n
    JOIN todo_drafts d ON d.id = n.id AND d.session_id = n.sessionId
    WHERE n.target = ? ORDER BY d.created_at DESC, d.id DESC`,
    )
    .all(target)
    .map((notice) => ({
      label: `Review draft #${notice.id}`,
      action: todoDraftAction(notice),
    }));
}

export function readTodoDraftAction(
  db: Database,
  target: number,
): WebAction | null {
  const notice = readTodoDraftNotice(db, target);

  if (!notice) {
    return null;
  }

  return todoDraftAction(notice);
}

function todoDraftAction(notice: DraftNotice): WebAction {
  return {
    type: 'capability',
    operation: ResourceViewV1.operations.open.id,
    consumerAlias: 'core:search',
    providerId: todoResourceProviderId,
    input: {
      resourceType: 'draft',
      resourceId: todoDraftAddress(todoResourceProviderId, notice).resourceId,
    },
    selection: 'auto',
    surface: 'modal',
    modalTitle: `Review Todo draft #${notice.id}`,
  };
}

export async function closeResolvedDraftNotices(
  db: Database,
  publisher: NotificationPublisher | undefined,
): Promise<void> {
  if (!publisher) {
    return;
  }

  const resolved = db
    .query<DraftNotice, []>(
      `SELECT n.* FROM todo_draft_notices n
    WHERE NOT EXISTS (SELECT 1 FROM todo_drafts d WHERE d.id = n.id AND d.session_id = n.sessionId)`,
    )
    .all();

  for (const notice of resolved) {
    if (notice.target !== null) {
      publishTodoItemChange(notice.target);
    }

    try {
      await publisher.close(noticeKey(notice));

      db.run('DELETE FROM todo_draft_notices WHERE id = ? AND sessionId = ?', [
        notice.id,
        notice.sessionId,
      ]);
    } catch (err) {
      log.warn(
        `Could not close draft #${notice.id} notification: ${String(err)}`,
      );
    }
  }
}
