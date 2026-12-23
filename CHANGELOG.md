# Changelog

## Unreleased

- Preview and install Software product and Editorial teams, including a Product Manager, draft Skills and owner-reviewed workflows. Ask a specialist or route a reviewed design to Developer planning.
- Connect GitHub Issues, GitHub Projects, Jira Cloud or committed Markdown to a Domain backlog. Preview and opt in to read-only refresh. The board distinguishes external progress from local Cases.
- Manage personas, Domain assignments, Vercel and remote MCP reads in Team & tools. Connections and per-Agent grants are separate.
- Added the pinned `@napi-rs/canvas` dependency to render design previews locally. Install from the lockfile with `npm ci --ignore-scripts`.

### Upgrade and rollback

Stop the host after active work settles and back up the state directory, artifacts and private configuration together. Existing workspaces require no automatic import or permissions migration. New connection settings are optional. Starter teams, grants, conversations, source mirrors and refresh choices use new journal records. For rollback, stop new schedules and workers, preserve the current state, then restore the earlier revision, dependencies and matching backup. Do not replay old commands against a newer external state.

## 0.2.0 · Persistent work and reviewed delivery

- Permanent work threads and interactive graphs connect retries, plan revisions, child Cases, approvals and GitHub observations.
- Goals track evidence, suggest backlog Ideas and allow bounded follow-ups. Lessons require explicit review before reuse within a Domain and role.
- Shared worker capacity, queue reasons, pause and stop controls. The default remains one active model worker.
- Recovery tools for stale bases, blocked changes, oversized patches and unconfirmed publication. A saved commit can be checked before a retry.
- Updated Home Lab, API reference and library tutorial. The [examples guide](examples/README.md) explains how to run each one.
- Updated Playwright to 1.66.0 for browser verification.

- Phased Developer delivery with read-only research and design, one plan approval, sequential implementation Cases and individually reviewed PRs.
- Repository readiness, isolated pinned dependencies, linked retries, draft PR defaults and a Home Lab attention filter.
- Manual workflow starters, editable execution budgets and bounded replies to blocking Agent questions.
### Upgrade and rollback

1. Save your current revision and configuration. Pause admissions, inspect outstanding approvals, scheduled work and GitHub releases, and let active work settle. Stopping model workers leaves authorized GitHub actions independent.
2. Stop the host. Back up the entire state directory, including both SQLite journals and artifacts, and the matching coordinator state if you use Temporal. Keep backups private. Use a separate checkout of the new version and run `npm ci --ignore-scripts` there.
3. Restart one host with your previous configuration, state path and coordinator namespace. Verify a known Case, scheduled work, pending reviews and worker limits before resuming. Starting a fresh demo uses separate data. Keep one worker until you choose to increase capacity.
4. To roll back, stop the new host and preserve its state separately. Restore the earlier checkout and matching backup together. Reconcile any PRs, external actions and timers since the backup before resuming. Restoring local records cannot undo external changes.

## 0.1.0 · Initial source

- A single-owner local API with Domain planning, versioned Lifecycles, bounded Agent workflows, decisions and cited Guides.
- Home Lab as an example interface, plus a starter project with a draft Researcher.
- Optional Temporal coordination and a Docker microVM adapter for supported Codex accounts.

Pin a tag or commit for reproducible experiments. The HTTP contract and SQLite layout may change. Back up the state directory before upgrading.
