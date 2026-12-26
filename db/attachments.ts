import type { Database } from 'bun:sqlite';

export const attachmentModes = [
  'wait_for_review',
  'keep_working',
  'allow_status_updates',
  'review_completion_and_deletion',
] as const;

export type AttachmentMode = (typeof attachmentModes)[number];

export type TodoAttachment = {
  todoId: number;
  sessionId: string;
  mode: AttachmentMode;
};

export const attachmentOverlapMessage =
  'This Todo subtree overlaps an existing session attachment.';

const descendants = `
  SELECT NEW.id
  UNION
  SELECT todos.id FROM todos JOIN descendants ON todos.parent_id = descendants.id
`;

function ancestors(parent: string): string {
  return `SELECT ${parent} UNION
    SELECT todos.parent_id FROM todos JOIN ancestors ON todos.id = ancestors.id`;
}

export function createTodoAttachmentsTable(db: Database): void {
  const tableDefinition = `(
      todo_id INTEGER PRIMARY KEY REFERENCES todos(id) ON DELETE CASCADE,
      session_id TEXT NOT NULL,
      mode TEXT NOT NULL CHECK (mode IN ('${attachmentModes.join("', '")}'))
    )`;

  db.transaction(() => {
    const existing = db
      .query<{ sql: string }, []>(
        "SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = 'todo_attachments'",
      )
      .get();

    if (
      existing &&
      !existing.sql.includes("'review_completion_and_deletion'")
    ) {
      db.exec(`
        DROP TRIGGER IF EXISTS todo_move_no_attachment_overlap;
        CREATE TABLE todo_attachments_next ${tableDefinition};
        INSERT INTO todo_attachments_next (todo_id, session_id, mode)
          SELECT todo_id, session_id, mode FROM todo_attachments;
        DROP TABLE todo_attachments;
        ALTER TABLE todo_attachments_next RENAME TO todo_attachments;
      `);
    }

    db.exec(`
    CREATE TABLE IF NOT EXISTS todo_attachments ${tableDefinition};

    CREATE INDEX IF NOT EXISTS idx_todo_attachments_session
      ON todo_attachments(session_id);

    CREATE TRIGGER IF NOT EXISTS todo_attachment_no_overlap
    BEFORE INSERT ON todo_attachments
    WHEN EXISTS (
      WITH RECURSIVE
        ancestors(id) AS (${ancestors('NEW.todo_id')}),
        descendants(id) AS (${descendants.replace('NEW.id', 'NEW.todo_id')})
      SELECT 1 FROM todo_attachments
      WHERE todo_id IN (SELECT id FROM ancestors)
         OR todo_id IN (SELECT id FROM descendants)
    )
    BEGIN
      SELECT RAISE(ABORT, '${attachmentOverlapMessage}');
    END;

    CREATE TRIGGER IF NOT EXISTS todo_move_no_attachment_overlap
    BEFORE UPDATE OF parent_id ON todos
    WHEN NEW.parent_id IS NOT OLD.parent_id AND NEW.parent_id IS NOT NULL
      AND EXISTS (
        WITH RECURSIVE
          ancestors(id) AS (${ancestors('NEW.parent_id')}),
          descendants(id) AS (${descendants})
        SELECT 1 FROM todo_attachments AS a, todo_attachments AS d
        WHERE a.todo_id IN (SELECT id FROM ancestors)
          AND d.todo_id IN (SELECT id FROM descendants)
      )
    BEGIN
      SELECT RAISE(ABORT, '${attachmentOverlapMessage}');
    END;
  `);
  }).immediate();
}

export function getTodoAttachment(
  db: Database,
  todoId: number,
): TodoAttachment | null {
  return db
    .query<TodoAttachment, [number]>(
      `SELECT todo_id AS todoId,
    session_id AS sessionId, mode FROM todo_attachments WHERE todo_id = ?`,
    )
    .get(todoId);
}

/** IDs of todos with a direct session attachment. */
export function getAttachedTodoIds(db: Database): Set<number> {
  return new Set(
    db
      .query<{ todoId: number }, []>(
        'SELECT todo_id AS todoId FROM todo_attachments',
      )
      .all()
      .map((row) => row.todoId),
  );
}

export function getTodoAttachmentsBySession(
  db: Database,
  sessionId: string,
): TodoAttachment[] {
  return db
    .query<TodoAttachment, [string]>(
      `SELECT todo_id AS todoId,
    session_id AS sessionId, mode FROM todo_attachments
    WHERE session_id = ? ORDER BY todo_id`,
    )
    .all(sessionId);
}

export function getTodoAttachmentBySession(
  db: Database,
  sessionId: string,
): TodoAttachment | null {
  return getTodoAttachmentsBySession(db, sessionId)[0] ?? null;
}

export function isTodoInAttachmentSubtree(
  db: Database,
  attachment: TodoAttachment,
  todoId: number,
): boolean {
  return (
    db
      .query(
        `WITH RECURSIVE ancestors(id) AS (${ancestors('?1')})
      SELECT 1 FROM ancestors WHERE id = ?2
      LIMIT 1`,
      )
      .get(todoId, attachment.todoId) !== null
  );
}

export function isTodoInAttachedSubtree(db: Database, todoId: number): boolean {
  return (
    db
      .query(
        `WITH RECURSIVE ancestors(id) AS (${ancestors('?')})
      SELECT 1 FROM todo_attachments WHERE todo_id IN (SELECT id FROM ancestors)
      LIMIT 1`,
      )
      .get(todoId) !== null
  );
}

export function hasTodoAttachmentOverlap(
  db: Database,
  todoId: number,
): boolean {
  return (
    db
      .query(
        `WITH RECURSIVE
    ancestors(id) AS (${ancestors('?1')}),
    descendants(id) AS (${descendants.replace('NEW.id', '?1')})
    SELECT 1 FROM todo_attachments
    WHERE todo_id IN (SELECT id FROM ancestors)
       OR todo_id IN (SELECT id FROM descendants)
    LIMIT 1`,
      )
      .get(todoId) !== null
  );
}

export function saveTodoAttachment(
  db: Database,
  attachment: TodoAttachment,
): void {
  db.transaction(() => {
    const existing = getTodoAttachment(db, attachment.todoId);

    if (existing?.sessionId === attachment.sessionId) {
      db.run('UPDATE todo_attachments SET mode = ? WHERE todo_id = ?', [
        attachment.mode,
        attachment.todoId,
      ]);

      return;
    }

    if (existing) {
      throw new Error('Detach the current session before attaching another.');
    }

    // One session may hold several attachments as long as their subtrees
    // stay disjoint (siblings qualify); the overlap trigger enforces this
    // on insert too, this pre-check just gives a clear error first.
    if (hasTodoAttachmentOverlap(db, attachment.todoId)) {
      throw new Error(attachmentOverlapMessage);
    }

    db.run(
      'INSERT INTO todo_attachments (todo_id, session_id, mode) VALUES (?, ?, ?)',
      [attachment.todoId, attachment.sessionId, attachment.mode],
    );
  }).immediate();
}

export function detachTodoSession(
  db: Database,
  attachment: TodoAttachment,
): boolean {
  return (
    db.run(
      'DELETE FROM todo_attachments WHERE todo_id = ? AND session_id = ?',
      [attachment.todoId, attachment.sessionId],
    ).changes > 0
  );
}
