# Navigation

- **Platform** starts in `server.mjs` and `docs/platform.md`. Commands and checks live in `package.json` and `CONTRIBUTING.md`.
- **Home Lab** starts in `examples/home-lab/README.md`. Its launcher, fixtures and web UI live under `examples/home-lab/`.
- **Briefs, plan changes and publication checks** follow [agent handoffs](docs/agent-handoffs.md). For missing Domains or upgrades, see [Home Lab recovery](docs/home-lab-upgrades.md).
- **Agent provisioning and isolation** are documented in `agent-runtime.md`.
- **Scheduling and restart recovery** use the Temporal guide in `deployment/README.md`.
- **Workflow contracts and handoffs** are defined in `lib/domain-workflows.mjs`. For dispatch and artifact collection, see `lib/workflow-engine.mjs`.
- **Editorial handoffs** from a proposal to a Developer Case, publication checks and social drafts live in `lib/editorial.mjs`.
- **GitHub releases and PR monitoring** start in `lib/release.mjs`. See `lib/git-release.mjs` for Git operations, `lib/github-release.mjs` for GitHub calls and `lib/reconciliation.mjs` for local sync after merge.
- **Cookout board** setup and limits are in `docs/cookout.md`. The rule for what waits on the owner is in `lib/owner-queue.mjs`, threads are in `lib/cookout.mjs` and requests are in `lib/cookout-client.mjs`.
- **Guided setup and request history** start in [Verified work](docs/verified-work.md). Read [Outcome checks](docs/outcome-checks.md) before changing evidence rules. Replay fixtures with `npm run evaluate`.
- **Work history** links runs, Cases and PRs in `lib/trace.mjs`. Thread views use `lib/work-threads.mjs`. Goals and reviewed Lessons use `lib/persistence.mjs`. Shared worker limits live in `lib/execution-capacity.mjs`.
- **Code review** uses `CODING_STANDARDS.md`.
- **Source exports** follow `release.md` and the allowlist in `release-manifest.json`.
- **Product capabilities** and simulation limits are in `domain-examples/README.md`.
- **Large source lookups** use the bounded context commands in `examples/home-lab/README.md` before loading whole documents or repository trees.
