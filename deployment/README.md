# Domain workflow runtime

Domain workflows use the real Temporal TypeScript SDK for sequence progress, weekly schedules, durable review waits and activity timeouts. The application journal remains the additive local `platform.sqlite` store; existing case SQLite files are unchanged. PostgreSQL below holds Temporal execution history and visibility. A PostgreSQL **business-journal** adapter is not implemented. Do not describe this deployment as a fully PostgreSQL-backed Home Lab application.

## Local coordinator installation

The Compose file supplies one Temporal server, PostgreSQL, schema initialization, the `home-lab` namespace and an optional operator UI. It follows Temporal's [small self-hosted deployment](https://docs.temporal.io/self-hosted-guide/small-deployment) and [official Compose example](https://github.com/temporalio/temporal-server-operations/blob/main/compose/docker-compose-postgres.yml). Images use explicit version tags. The read-only dynamic-config file keeps server defaults and supplies the file required by the server image. This is a single-host deployment with no high availability; PostgreSQL durability does not provide backups by itself.

From the WorkChoir repository root, set `HOMELAB_TEMPORAL_DB_PASSWORD` privately in the deployment environment, then validate and start:

```sh
docker compose -f deployment/compose.temporal.yml config --quiet
docker compose -f deployment/compose.temporal.yml up -d
```

Keep the password stable across restarts of the persistent PostgreSQL volume. Store it outside public source and exports. The supplied profile binds Temporal at `127.0.0.1:7233` and the operator UI at `127.0.0.1:8233`; PostgreSQL has no published host port. No host Docker socket is passed to agents. This deployment is not the Docker **microVM agent runtime**: it supplies the coordinator only. Install and verify the separate `sbx` runtime before enabling a microVM Agent.

Start the application with `HOMELAB_TEMPORAL_ADDRESS=127.0.0.1:7233` and optionally `HOMELAB_TEMPORAL_NAMESPACE=home-lab`. The integration calls `createTemporalRuntime`, starts its Worker and drains the application outbox. The relay interval only delivers persisted intents; it never implements recurring schedules. Without a configured/available Temporal service, queued work is retained and readiness remains unavailable. There is no timer/cron fallback.

Remote deployments need a separately designed private network, TLS/client authentication and access-controlled UI; do not expose these loopback-oriented ports directly. Keep the application journal and artifact directory on a persistent local filesystem accessible to its process. Use one application host per journal. The two-worker option coordinates independent Domains on that host. Separate SQLite copies cannot coordinate reservations.

## Execution and review semantics

Workflow activation pins normalized steps, Agent revisions, explicit repository binding digests, output contracts, source policy, calendar/timezone and limits. Changes require another exact preview/activation. Agent and binding revocations are rechecked before execution and handoff. Custom code-preparation steps require an explicit `repositoryBindingId` and a trusted host adapter; they retain the existing code-case review/application/release boundary.

The workflow supports sequential Agent steps and a final owner-review step. It rejects unsupported branching/custom executable expressions and publication/release/admin steps. It allows up to two owner-requested rework cycles and twenty minutes per Agent step, with narrower configured limits permitted. The default is one shared model worker. Home Lab can admit two independent Domains subject to a shared provider limit, repository conflicts and unconfirmed reservations. Owner review releases the slot; unknown remote execution keeps it reserved until termination is reconciled. Model execution activities have one attempt, so a lost completion never silently repeats a possibly paid invocation. Control-plane activities use stable IDs and safe retries.

Handoffs are immutable, same-Domain records with hashes, explicit producer/recipient, output contracts and current grants. Collected artifact bytes live outside disposable workspaces. Symlinks, hardlinks, executables, traversal, unexpected media and excessive sizes are rejected. Text/JSON and PNG/JPEG signatures are checked; this is not a comprehensive malware scanner or full image-decoder verification. Render text safely and raster images without executing active document content. Deterministic output checks do not establish factual truth or editorial quality.

Research capabilities use the trusted approved-source fetcher and copy bounded snapshots into read-only context. Output citations must refer to captured sources. Worker prompts and files receive no publication token. Acceptance records **reviewed preparation**; LinkedIn publication is not implemented by this workflow engine.

Weekly schedules use Temporal calendar expressions with an explicit IANA timezone, `SKIP` overlap and a default one-day catch-up window. The activated preview may narrow/expand that window within supported bounds. Revisions apply from their activation time; old queued occurrences are checked again for freshness. A waiting owner-review is still an active workflow, so later weekly occurrences are skipped until that review finishes. Temporal retains schedule overlap/missed-occurrence counters; this module does not synthesize per-missed-tick business records. DST follows Temporal calendar semantics: missing wall-clock times are skipped and repeated times can match twice. Select an ordinary daytime weekly time unless that behavior is intended. [Temporal schedules](https://docs.temporal.io/develop/typescript/workflows/schedules).

The owner may pause a schedule independently of Agent readiness or a new workflow activation. The local pause immediately prevents new scheduled admission and retains existing runs; its outbox delivery pauses Temporal when the coordinator is reachable. `dispatchStatus: pending` means the request is recorded, while `confirmed` means Temporal has accepted it. Pausing future scheduling does not cancel an already admitted run.

## Verification and recovery

The dedicated durability CI job runs on pushes, pull requests and manual workflow starts. To reproduce it locally, install the locked dependencies and start Docker with Compose 2.24.4 or newer. Run from the Home Lab application directory on Linux or macOS.

```sh
npm run test:durability
```

The test starts a disposable Compose project with its own PostgreSQL volume, generated password, random loopback port and temporary SQLite journal. It delivers a manual start twice, installs and triggers a weekly schedule, pauses future occurrences, then restarts the Worker, Temporal server and PostgreSQL while the scheduled run waits for review. The test checks the original review record and paused schedule after restart, accepts that synthetic result and verifies one Agent invocation per run. It removes only the generated project and its volume on teardown. No provider credentials or personal Home Lab configuration are needed.

The same job also runs the SDK's ephemeral Worker recovery test. To run just that test without Docker, use

```sh
HOMELAB_TEST_TEMPORAL=1 node --test --test-name-pattern='Temporal resumes' test/workflow-engine.test.mjs
```

The SDK may download the official ephemeral Temporal CLI test server to its temporary cache. This test starts a real Workflow, shuts down its Worker during owner review, starts another Worker, delivers the decision and verifies the Agent was invoked once. It uses an in-memory **test service**, not the persistent PostgreSQL deployment. It proves workflow/worker recovery behavior, not PostgreSQL backup/restore or production host availability.

On 2026-12-18, the supplied Compose stack was also exercised with Temporal 1.32.2 and PostgreSQL 16.11. A synthetic workflow reached owner review, its Worker stopped, the application journal was reopened, and the actual Temporal server was restarted with the PostgreSQL named volume intact. A new Worker recovered the same review digest and completed the accepted run with exactly one synthetic invocation. The namespace registered with seven-day retention and the loopback UI returned HTTP 200. This is evidence for same-volume server restart recovery; it does not establish backup restore, host failure recovery, or model-provider containment.

Back up the Temporal PostgreSQL volume/databases, `platform.sqlite` with its WAL through a consistent SQLite backup, the legacy case database, and `workflow-artifacts/` together with private configuration. Verify restore before relying on scheduled work. Keep exact workflow code versions compatible with histories; do not remove or rewrite an in-flight workflow's control flow without a replay-compatible migration. Upgrade Temporal one minor release at a time with the matching schema tools and release notes. The schema setup service is for initial setup/current-version schema maintenance, not permission to skip supported upgrade sequences.

Do not delete the Compose volume during an ordinary stop. If a reservation passes its deadline, inspect the runtime environment, confirm termination and reconcile outputs before releasing capacity. A step timer is not an enforceable provider monetary cap. Live microVM/authentication, source freshness/quality, backup restore and actual host containment remain separate verification gates.
