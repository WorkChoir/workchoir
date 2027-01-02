# Changelog

## Unreleased

## 0.5.0 · From a question to a checked result

- [Guided setup](docs/guided-setup.md) can rehearse a job offline, inspect a registered workspace, resume setup and preview reversible job templates. Optional Claude specialist questions and a [host-supplied ACP reviewer](docs/acp-review.md) have separate runtime requirements.
- [Verified work](docs/verified-work.md) connects Ask, specialist briefs, Cases, checks and decisions across the graph and inbox. Export redacted history for read-only inspection. Replay synthetic observations with `npm run evaluate`.
- [Outcome checks](docs/outcome-checks.md) add scoped web observations, static previews, manual receipts, staged checks and existing-article corrections. [Team tools](docs/team-tools.md) add nine subject-specific reads with optional Linear and Slack intake.

### Upgrade and rollback

**Upgrading from 0.3.0 or 0.4.0**

[Record the baseline and back up the stopped installation](docs/home-lab-upgrades.md) before opening it with this version. Keep the same configuration, journal directory and Temporal namespace. Review outstanding worker slots and any custom runtime before resuming. New provider reads require explicit configuration and grants. Existing work keeps its history.

**Rollback.** Stop the new host, save its state separately and restore the previous release, configuration and matching pre-upgrade snapshot together. Reconcile any later external operations and outstanding Temporal work before starting one host. Never replay a publication to reconstruct a missing receipt.

## 0.4.0 · See what waits on you

- Connect a [Cookout board](docs/cookout.md) to post what waits on you and read your replies as notes. It is off by default, and decisions stay in Home Lab. Cookout 0.37 is supported.
- **Workers** can release a slot held by a live Case. WorkChoir checks that the recorded process has ended, then you confirm. The Case keeps a record.
- Canceling a live Case before its worker starts now frees the worker slot. Before, the slot stayed held, which with the default limit of one worker stopped every other Case. After a restart, a Case slot is also freed when no worker had launched.
- **Custom runtimes:** a workflow step now holds its slot unless `execute` returns `executionStopped: true`, as the [Agent runtime guide](agent-runtime.md) already required. A missing value used to count as stopped.
- Text in Home Lab meets WCAG AA contrast on the screens the browser test covers, and no text is smaller than 11px. Each view has its own page title.
- [Data and privacy](docs/data-and-privacy.md) explains what a workspace stores, which services receive it and how to erase everything. The conversation composer says when a message goes to OpenAI.
- Corrected the **Remove source** dialog. It referred to retention rules that do not exist.
- Committing from a linked Git worktree no longer lets the pre-commit tests change the real repository.
- The public site states its privacy practice and contact. Copy buttons have distinct names and announce their result.

### Upgrade and rollback

Stop the host after active work settles and back up the state directory, artifacts and private configuration together. Existing workspaces need no import or migration. If you wrote an `agentRuntime`, return `executionStopped: true` after a confirmed shutdown before you upgrade. A slot that 0.3.0 left held stays held. Open **Workers**, look for leftover processes and choose **Release worker**.

To roll back, restore the backup with the matching source version. 0.3.0 rejects a connections file that has a `boards` entry, so remove it first. Posts already on a Cookout board stay there.

## 0.3.0 · From a question to a verified outcome

- Ask a Domain advisor or specialist, combine Skills, review a one-time plan or save a reusable Workflow. Try the [library example](examples/first-platform/README.md) without a provider account.
- Track only consecutive verified merges. Each new preparation checks fresh main. Review the observed outcome after the last merge or plan what is missing. Incomplete historical evidence can seed a separate read-only plan without carrying over approvals.
- Keep unsent questions queued and cancellable across restarts. Inspect uncertain reservations in Workers. Calls that may have started require explicit Retry.
- Archive an inactive revision without deciding a pending review. Conflicting continuations stay visible and pause affected actions. A foreign link cannot retire another Domain’s work.
- Compare reports on one Backlog card and choose which source supplies disputed Evidence. A linked Case controls its column.

- Preview and install Software product and Editorial teams, including a Product Manager, draft Skills and owner-reviewed workflows. Ask a specialist or route a reviewed design to Developer planning.
- Connect GitHub Issues, GitHub Projects, Jira Cloud or committed Markdown to a Domain backlog. Preview and opt in to read-only refresh. The board distinguishes external progress from local Cases.
- Manage personas, Domain assignments, Vercel and remote MCP reads in Team & tools. Connections and per-Agent grants are separate.
- Added the pinned `@napi-rs/canvas` dependency to render design previews locally. Install from the lockfile with `npm ci --ignore-scripts`.

### Upgrade and rollback

Stop the host after active work settles and back up the state directory, artifacts and private configuration together. Existing workspaces require no automatic import or permissions migration. New connection settings are optional. Starter teams, grants, conversations, source mirrors and refresh choices use new journal records. Existing tutorial workspaces receive a starter conversation on next launch. Earlier phased plans can return to outcome review. A reservation without proof of shutdown stays held. For rollback, stop new schedules and workers, preserve the current state, then restore the earlier revision, dependencies and matching backup. Do not replay old commands against a newer external state.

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
