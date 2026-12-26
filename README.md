# Todos plugin (todo)

Todo list management: hierarchical todos, drafts, and AI-assisted revise.

**Command:** `/todo` (alias for the `todo` plugin)

## Features and showcase media

See the [feature inventory](FEATURES.md) for stable feature IDs, supported
surfaces, and implementation references. The first lightweight animation pilot
is champions filtering; its [implementation plan](docs/FEATURE_MEDIA_PLAN.md)
tracks sanitized captures, standalone CSS/JS playback, and optional video export.
The inventory is not yet consumed by the landing generator.

## Demo

[Interactive Demo](https://getappweaver.com/apps/todo)

![Create todos with AI](landing/assets/todo-add-by-ai.gif)

![Create todos with AI on mobile](landing/assets/todo-add-by-ai-mobile.gif)

![Add todos on mobile](landing/assets/todo-add-mobile.gif)

## Commands

| Command | Description |
|--------|-------------|
| `/todo ai <text>` | Ask AI to create or manage todos |
| `/todo add <text>` | Add a top-level todo |
| `/todo add <text> under <parent_id>` | Add a sub-todo under a parent |
| `/todo add <text> --status <pending\|in_progress\|done>` | Add a todo with an initial status (default pending) |
| `/todo list [pending\|done\|all]` | List todos as a tree (default: pending and in progress) |
| `/todo list --flat` | Flat list of todos |
| `/todo list --has-attachment` | Show only todos with a direct session attachment |
| `/todo show <id>` | Show todo detail |
| `/todo assignment <id>` | View or manage the Todo's session attachment |
| `/todo done <id>` | Mark todo done (cascades to children) |
| `/todo move <id> --up` or `--down` | Move one position among active siblings |
| `/todo order --parent <id>` | Show the active child order and its revision |
| `/todo order --parent <id> --revision <rev> --items <id> …` | Reorder the supplied active children (repeat `--items`) |
| `/todo update <id> <field> <value>` | Update a field (todo, status, description) |
| `/todo delete <id>` | Delete todo and all descendants |
| `/todo accept <draft_id>` | Confirm a draft and execute it |
| `/todo accept all` | Accept all pending drafts |
| `/todo revise <draft_id> <text>` | Ask AI to revise a pending create draft |
| `/todo decline <draft_id>` | Discard a draft |
| `/todo drafts [draft_id]` | List all drafts or show one in detail |
| `/todo help` | Show command summary |

## Drafts

Create and update operations can be stored as **drafts** so you can review before applying:

- When the bot suggests a create/update/delete (e.g. from `/todo ai`), you get a draft ID.
- Use `/todo accept <draft_id>` to apply the change, or `/todo decline <draft_id>` to discard.
- For **create** drafts only, `/todo revise <draft_id> <corrections>` sends your corrections to the AI and replaces the draft with a revised one.
- When a Todo agent tool saves a draft, the inbox notification names the Todo and summarizes the proposal, including the old and new statuses for a status update. Choose **Review draft** to see the full proposal, or **Accept** or **Reject** directly from the inbox. The affected Todo row shows a clickable 🔔 while a notified draft is pending. A proposed subtask shows the bell on its parent; a proposed root has only the inbox entry until it exists.
- When a notification is saved, the tool returns a short confirmation with the draft ID. If the tool cannot publish a notification, it returns the full preview and review commands using the configured command prefix.
- Accepting a draft from the review dialog shows a short, selectable confirmation with the affected Todo ID.

## Session attachments

Open a Todo's row menu and choose **Session attachment…**. Pick an AppWeaver
session and confirm the preselected **Review completion and deletion** mode, or
choose a different mode, then click **Attach to a session**. The same dialog lets you
open the session, change the mode, or detach it; when the session is attached
to more than one item, the dialog also lists those items with per-item mode
and detach controls. The session picker shows up to
100 recent sessions in the active workspace. For an older session, use
`/todo assignment <id> --session <session_id> --mode <mode>`.

The recommended **Review completion and deletion** (`review_completion_and_deletion`)
mode lets the agent add subtasks anywhere in the attached branch and edit
descendants directly, including changing them to Pending or In progress. The
attached item itself can go from Pending to In progress with a status-only
update, without a draft or review notification. Marking any item Done, deleting
any item, or making another change to the attached item creates a review draft.
If one request combines edits with marking an item Done, the whole request goes
to review. The tool returns the draft ID without waiting; unrelated work can
continue while you review it.

Use **Assign a new session** to choose backend (OpenCode or any installed ACP
profile), model source (for OpenCode), model, attachment mode, and initial
prompt. Changing backend or model source refreshes the available model
suggestions; for ACP profiles, model selection is optional (leaving it blank
uses the profile's default model, and selecting one applies it before the first
prompt). **Create and start session** saves the attachment before the first
prompt starts; your prompt is sent as the task under generated attachment
instructions (Todo ID/title/description, mode rules, and a direction to use the
todo skill). The selected backend, source, and model apply to that first prompt
without changing the current chat's model selection. Use **Open session** to see
the new session's conversation.

A 🔗 beside a Todo title marks a direct attachment and opens the same dialog.
Descendants in the attached subtree do not get their own icon.
When an attached session asks a question, the Todo's 🔔 opens the same form as
the [AppWeaver inbox](../../docs/NOTIFICATIONS.md). The bell counts open questions
and pending drafts for the item. Answering a question clears its notice without
approving any Todo draft. The initial prompt for **Assign a new session** explains
how the agent should use the question tool to get a decision before continuing.

In an attached session, click **↓** in the Todo card header to expand the
attached item's parents, scroll to its row, and highlight it. The board keeps
its scope and filters. If they hide the item, the board shows a hint. If the
session has multiple attachments, each click moves to the next one.

Each session can be attached to several Todos at once when their subtrees
are disjoint (siblings qualify); the selected mode is saved per attachment.
To attach another item to an already-attached session, open that item's
dialog and pick the session. An attached Todo reserves its
subtree; the app rejects conflicting attachments and moves. Marking an
attached item **done** detaches only that item from its session. Agent review behavior is tracked in the
[implementation plan](../../docs/SESSION_LINKED_DRAFTS_IMPLEMENTATION_PLAN.md).

## Status and list filters

- **pending** — not started
- **in_progress** — in progress
- **done** — completed (and descendants when using `done`)

`/todo list` with no argument shows pending and in progress. Use `/todo list done` or `/todo list all` for other views.

`/todo list --has-attachment`, or **Show only session attachments** under **View Options** in the web list, shows only todos with a direct session attachment (the 🔗 items). Like **Show only champions**, ancestor rows are retained in the tree view so attached items keep their branch context; the status filter still applies first.

Live web lists fetch up to 16 rows at a time via the
[widget fragments API](../../docs/WEB_RENDERER.md#widget-fragment-transport).
Additional rows load automatically. Expand a Todo to load its subtasks;
collapsed branches do not fetch, and failed loads offer **Retry**.
Each web chat session remembers the list scope, expanded branches, dock scroll
position where the current rows allow it, and any open Todo details. The list's
**Focus** and **unfocus** controls navigate within that session's widget; the
text commands still set the shared default focus for new views. Returning to a
session or reloading reads current Todo data. If a saved scope was deleted, the
widget shows the whole list with an explanation. Deleted details show a
not-found message that can be dismissed.
Status filters apply before paging; the text filter searches loaded rows.
Move choices load when requested. Very large clipboard payloads are excluded
from paged results: a row can still copy its own text, and the board-copy button
is available when the full filtered board fits. The drag-to-prioritize views
(root and branch) keep the complete order they reorder inline.

In the regular tree, open a branch's row menu and choose **Pick a winner**.
The branch opens in a bordered picker. Its header has one action on the left:
**Keep** if the branch already has an active winner, or **Skip** if it doesn't.
An active previous winner stays highlighted in the list and remains on the
displayed trophy path while its branch awaits a re-pick. Other eligible
subtasks have **Pick** actions. Choosing an action restores the normal branch
in place and updates the trophy across the winner path. Opening the picker
clears any local text search so the branch can be expanded; the server-side
list filters still apply. The standalone
priority flow remains available for views such as **Show only champions**.

In the unfiltered tree, use a child's row menu to **Move up** or **Move down**
among its active siblings. The active branch winner stays pinned first and can
only be replaced through **Pick a winner**. For bulk ordering, open the
branch's row menu and choose **Prioritize this branch…**: the branch opens
in place with drag handles and **↑**/**↓** buttons on its active children
(the winner has neither and stays first), and **Done Prioritize** returns to
the normal list. The same mode is available from the CLI as
`/todo list --prioritize-branch <id>`. For scripted ordering, use the revision
from `/todo order --parent <id>` and omit the winner or include it first.

### In-place updates

In a list showing both **Pending** and **In Progress**, switching between them
refreshes the item's status control, including on unattached Todos. For an
attached subtree it also refreshes that control in connected tabs showing it.
Add, rename, delete, move, and status changes affecting membership reload the
affected branch or filtered results section in the regular list. Adding a
subtask refreshes its destination branch when possible and falls back to the
results section if the branch cannot refresh or the view needs to be rebuilt.
Structural subtask changes also invalidate the affected parent tree item in
connected widgets, so the first visible child adds an expand toggle and the
last visible child's removal hides it. Draft approvals publish these updates
after the database transaction commits.
Adding a Todo completes without waiting for a chat duel prompt. In the web
list, an eligible branch opens its in-place picker after the refreshed rows arrive.
Completing a subtask updates the loaded rows in place. If the completed item
was the branch winner and at least two eligible subtasks remain, the refreshed
branch opens directly in the winner picker.
Attach and detach refresh the open list's subscriptions.

To verify, attach a Todo in tab A and then switch chats with the widget open.
In tab B, set the same Todo or a descendant to **In Progress**. The matching
status control should refresh in tab A. An unrelated Todo should stay unchanged
in tab A, and detaching should stop cross-tab status updates for that subtree.

## Browserless UI checks

From the AppWeaver root, run this suite when changing Todo list actions,
winner selection, or fragment refresh behavior:

```sh
DEBUG=0 bun test plugins/todo/commands/list/web-fragments.test.ts
```

The suite uses an in-memory Todo database, executes the commands attached to
rendered WebNodes, reads and validates server fragments, and checks the client
reconciler's row identity. Browser checks still cover DOM visibility, focus,
and loading flicker.

## Plugin data

- **Database:** Plugin uses its own SQLite DB (e.g. `src/plugins/todo/db.sqlite`).
- **Tables:** Todos and todo drafts are stored in that DB; they are separate from any core-bot todo state.
- **Legacy comparisons:** `todo_comparisons` and `todo_comparison_skips` are retained without a data migration. The app no longer uses them to rank items or pick winners.
