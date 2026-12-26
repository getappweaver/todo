# Changelog

All notable changes for each version are listed under the corresponding `v*.*.*` tag.
Tags and this file are updated by the post-commit hook when you commit with `--patch`, `--minor`, or `--major` (see CONTRIBUTING.md).
You can also run `bun run release:changelog` to rewrite this file from tags.

## [v7.9.0] - 2026-12-26

- feat: add session attachment filter and keep status filters visible (#583) (6692b22)

## [v7.8.1] - 2026-12-26

- fix: allow attached todos to start without review (#584) (ea4dec5)

## [v7.8.0] - 2026-12-26

- feat: add Todo inbox decisions and prompt file suggestions (50930bf)

## [v7.7.3] - 2026-12-24

- fix: made `Review completion and deletion` the default mode (d23ef6e)

## [v7.7.2] - 2026-12-22

- chore: derive Todo branch activity internally (e3792c8)

## [v7.7.1] - 2026-12-21

- fix: prioritize branch button layout (f82fa16)

## [v7.7.0] - 2026-12-21

- feat: review Todo completion and surface attached session questions (dedc759)

## [v7.6.0] - 2026-12-21

- feat: add tabbed Todo session assignment and ACP options (9032b72)

## [v7.5.0] - 2026-12-21

- feat: prioritize Todo branches in place (9bbe920)

## [v7.4.1] - 2026-12-19

- fix: use configured command prefix in revise and focus messages (25ddeee)

## [v7.4.0] - 2026-12-18

- feat: restore Todo views with their session layout (0d18ce5)

## [v7.3.0] - 2026-12-18

- feat: review Todo drafts from notifications (6586304)

## [v7.2.0] - 2026-12-18

- feat: replace chat duels with manual priority and live branch refresh (3c2b15c)

## [v7.1.0] - 2026-12-18

- feat: honor Todo attachment modes for agent changes (13ea006)

## [v7.0.0] - 2026-12-11

- feat: todo is switched to the new fragments api (efbc462)

## [v6.0.1] - 2026-11-16

- fix: pick a winner after winner is done (6df020d)

## [v6.0.0] - 2026-11-15

- feat: added reorder drag n drop replacement of dueling (a9060ed)

## [v5.12.0] - 2026-11-14

- feat: delete details was missing (29594cc)

## [v5.11.0] - 2026-10-26

- feat: implemented universal search via search.v1 capability (995c0fd)

## [v5.10.1] - 2026-10-25

- chore: updated stories for the new landing page video pipeline (9e61261)

## [v5.10.0] - 2026-10-16

- feat: using model-source (c885088)

## [v5.9.0] - 2026-10-07

- chore: required changes for core v14 (4e644fc)

## [v5.8.1] - 2026-10-01

- fix: show only champions filter and together with show flat (cfd0d2b)

## [v5.8.0] - 2026-09-29

- feat: todo item detail modal is introduced, uses workspace-file-view to open files in details view (409076f)

## [v5.7.1] - 2026-08-27

- fix: lint (20877ff)

## [v5.7.0] - 2026-08-27

- feat: Using new PluginContext PluginAgentService (814f88f)

## [v5.6.1] - 2026-08-19

- fix: lint (132322f)

## [v5.6.0] - 2026-07-15

- feat: improve ID-scoped todo context (bc63ea5)

## [v5.5.0] - 2026-06-14

- feat: refresh todo story demos (c3b9ffa)

## [v5.4.3] - 2026-06-09

- fix: add spacing for new root button (f9bfdfe)

## [v5.4.2] - 2026-06-09

- fix: make todo prioritization choices take precedence (7cf1dd9)

## [v5.4.1] - 2026-06-04

- fix: reveal todo tree inline forms below rows (0e355dc)

## [v5.4.0] - 2026-06-02

- feat: champion only filter (6b85e8f)

## [v5.3.1] - 2026-05-31

- fix: pick moved from list to duel (dec819a)

## [v5.3.0] - 2026-05-29

- feat: add todo prioritization flow (0754777)

## [v5.2.2] - 2026-05-26

- fix: highlight todo status refreshes (e1c51a8)

## [v5.2.1] - 2026-05-23

- docs: add demo links (8da7cff)

## [v5.2.0] - 2026-05-23

- feat: add reusable todo story components (fe3e9e7)

## [v5.1.5] - 2026-05-21

- feat: add todo widget help (7efdc45)

## [v5.1.4] - 2026-05-20

- chore: add appweaver plugin metadata (b9ee565)

## [v5.1.3] - 2026-05-20

- chore: add plugin title metadata (ef3e842)

## [v5.1.2] - 2026-05-20

- chore: update appweaver plugin metadata (ec7b9ee)

## [v5.1.1] - 2026-05-19

- fix: improve todo list add controls (ae829e3)

## [v5.1.0] - 2026-05-15

- feat: improve todo status controls (5c24b23)

## [v5.0.2] - 2026-05-13

- fix: lint (80a9c25)

## [v5.0.1] - 2026-05-13

- fix: hide default todo status filter (567a0e4)

## [v5.0.0] - 2026-05-12

- feat: improve todo duel web flow (da48f56)

## [v4.2.0] - 2026-05-08

- feat: add interactive todo list filtering (04306d3)

## [v4.1.1] - 2026-05-03

- licence (42274b8)

## [v4.1.0] - 2026-05-03

- refactor: modularize todo plugin architecture (55cd649)

## [v3.1.0] - 2026-03-31

- duel scoring (230f472)
- new contrib setup script (e0da71f)
- move command, and other fixes (d12cd24)

## [v3.0.1] - 2026-03-22

- documentation (441de84)
- docs (c4e897a)

## [v3.0.0] - 2026-03-20

- Release v3.0.0 for core version 7 (47f1415)

## [v2.0.0] - 2026-03-18

- removed unused file (d79b55d)
- new release for core version 6 (8ae051f)
- lint (3b6aac5)

## [v1.0.1] - 2026-03-16

- fix: added parent_id to draft (6e96702)
- fixed AGENTS.md instructions with tool naming (78fcbee)
- fix: draft parent_id is optional (369c49f)
- trying to explain what to do for nullable/optional parent_id in the schema description (f5de41c)
- bumped version (d32e549)

## [v1.0.0] - 2026-03-15

- initial (fdfbcd5)
- fixed name from todov2 to todo (e8fb594)
