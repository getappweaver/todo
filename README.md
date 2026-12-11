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
| `/todo list [pending\|done\|all]` | List todos as a tree (default: pending and in progress) |
| `/todo list --flat` | Flat list of todos |
| `/todo show <id>` | Show todo detail |
| `/todo done <id>` | Mark todo done (cascades to children) |
| `/todo priority <id> <low\|medium\|high>` | Set priority |
| `/todo update <id> <field> <value>` | Update a field (todo, status, priority, description) |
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

## Status and list filters

- **pending** — not started
- **in_progress** — in progress
- **done** — completed (and descendants when using `done`)
- **cancelled**

`/todo list` with no argument shows pending and in progress. Use `/todo list done` or `/todo list all` for other views.

Large live web lists return up to 16 rows at a time via the
[widget fragments API](../../docs/WEB_RENDERER.md#widget-fragment-transport).
Use **Load more** for the next page and expand a todo to load its subtasks.
Status filters apply before paging; the text filter searches loaded rows.
Move choices load when requested. Very large clipboard payloads are excluded
from paged results: a row can still copy its own text, and the board-copy button
is available when the full filtered board fits. The drag-to-prioritize view
keeps the complete root order inline.

## Plugin data

- **Database:** Plugin uses its own SQLite DB (e.g. `src/plugins/todo/db.sqlite`).
- **Tables:** Todos and todo drafts are stored in that DB; they are separate from any core-bot todo state.
