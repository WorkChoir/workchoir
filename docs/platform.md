# Build on WorkChoir

[Run the examples](../examples/README.md) · [Read the HTTP starter](../examples/first-platform/start.mjs) · [Follow a Case through review](https://workchoir.github.io/workchoir/workflows.html) · [Upgrade to 0.3.0](../CHANGELOG.md)

The public entry point for a local host is `createWorkChoir` from `workchoir`. The browser contract is the same-origin HTTP API under `/api`. Hosts own the process, state directory, trusted files and adapter settings. The browser requests work through the API. It never needs a database handle, provider credential or repository path.

```mermaid
flowchart TB
  H[Home Lab] -->|HTTP| API[WorkChoir API]
  O[Your UI or local client] -->|HTTP| API
  API --> P[Backlog, Lifecycles and Cases]
  API --> G[Sources, citations and review]
  API --> T1[Conversations and Skills]
  T1 -->|Reviewed plan| A[Agents, roles and workflows]
  API --> A
  T1 --> J
  P --> J[(Local journals)]
  G --> J
  A --> J
  A --> T[Optional Temporal coordinator]
  T --> X[Bounded worker adapters]
```

## Talk to the standalone API

Start `npm run start:api` in the repository root. Try the following with Node.js in another terminal. It creates a local Domain and lists the Domains visible to the owner.

```sh
node --input-type=module <<'JS'
const base = 'http://127.0.0.1:4319/api/';
const { token } = await (await fetch(base + 'session')).json();
const headers = { Authorization: 'Bearer ' + token };
const response = await fetch(base + 'domains', {
  method: 'POST',
  headers: { ...headers, 'Content-Type': 'application/json', 'Idempotency-Key': 'community-garden-v1' },
  body: JSON.stringify({ name: 'Community garden', objective: 'Coordinate planting and harvests' })
});
if (!response.ok) throw new Error('Domain creation failed with HTTP ' + response.status);
const { domains } = await (await fetch(base + 'domains', { headers })).json();
console.table(domains.map(({ id, name }) => ({ id, name })));
JS
```

Reuse the same command key only for retries of the same request. The session token changes when the process restarts. Keep it in memory. The default local session represents a single owner and assumes a trusted machine. Do not expose this service through a public proxy.

| Request | Purpose |
| --- | --- |
| `GET /api/session` | Obtain a session on the local origin |
| `GET /api/bootstrap` | Read authorized Domains, Squads, Agent states, Cases and runtime status |
| `GET /api/domains/:id/planning` | Read the Backlog and Lifecycle definitions |
| `GET /api/domains/:id/guide` | Inspect available evidence and source status |
| `GET /api/domains/:id/conversations` | List conversations and the Domain Skill catalogue |
| `GET /api/domains/:id/documentation` | Read the current cited draft and exchanges |
| `GET /api/cases/:id` | Follow progress and review evidence for a specific Case |

See [Home Lab's API reference](../examples/home-lab/README.md#local-api) for mutation payloads and review requirements.

## Organization settings

One installation has one owner. A company persona describes a role that can be assigned in multiple Domains. Every assignment has its own Agent ID, permissions and history. Register reusable connections on the host and let each Domain choose its own sources. An Agent gets no tool grants from a starter, Skill or backlog connection.

```mermaid
flowchart LR
  H[Host connections] --> P[Domain preview]
  P -->|Confirm| B[Read-only board]
  B -->|Owner selects| C[Idea and Case]
  T[Starter team] --> D[Draft Agents and workflows]
  D -->|Review and activate| A[Domain Agent]
  H -->|Grant a specific tool| A
  A -->|Ask with evidence| R[Plan for owner review]
  C --> R
```

Set `WORKCHOIR_CONNECTIONS` to an absolute path outside your repository and web root, or supply `createWorkChoir({ connections: { backlog, tools } })`. Each array is optional. Programmatic configuration takes precedence. Restart the host after file changes. Reference environment variables by name and keep their values in the host's secret store. A connection authorizes neither a schedule nor an Agent by itself.

```json
{
  "backlog": [
    { "id": "delivery", "name": "Product issues", "provider": "github-issues", "repository": "example/product", "domains": ["product"], "tokenEnv": "GITHUB_READ_TOKEN" }
  ],
  "tools": [
    { "id": "production", "kind": "vercel", "name": "Production", "domainId": "product", "projectId": "prj_example", "teamId": "team_example", "productionHost": "www.example.org", "tokenEnv": "VERCEL_READ_TOKEN" }
  ]
}
```

| Local API | Owner decision |
| --- | --- |
| `GET /api/organization` | Read allowed Domains, provider, configuration status, interval and revision. |
| `POST /api/organization` | Send `id`, `expectedRevision` and `intervalMinutes` (0 or 15–10080). A changed default returns 409. It affects new previews only. |
| [Starter teams](starter-teams.md) | List, preview and install editable drafts under `/api/starter-teams`. No activation happens during install. |
| [Backlog sync](backlog-sync.md) | Use the Domain's planning endpoints to preview and confirm sources or manage individual links. |
| `GET /api/board` | Read the [Cookout board](cookout.md) status and each listed Domain's channel, switch, `revision` and `binding`. |
| `POST /api/board` | Send `action` as `enable` or `pause` with `domainId`, `expectedRevision` and `binding`. A changed setting returns 409. `check` contacts the board now. |
| [Team and tools](team-tools.md) | Inspect access and change assignments or tool grants under `/api/team`. |
| `GET /api/domains/:id/conversations` | Read conversations, Skills and eligible specialists. Use `POST` on the same path with an action suffix such as `/send`, `/open`, `/preview`, `/save` or `/run`. |

For a software change, a Designer hands off images, acceptance criteria and component decisions. With an eligible client repository, owner acceptance can start read-only Developer planning. Missing details can go back to the Designer. Each subsequent patch and release retains its own review. For a planning conversation, a tool observation is evidence from the selected Agent and Domain. It does not give a Developer session the host credential.

## Conversations and Skills

Use a conversation when the owner knows the symptom and wants to discover the work. The interaction draws on the approach of [Grill with docs](https://www.aihero.dev/skills-grill-with-docs) and [Wayfinder](https://www.aihero.dev/skills-wayfinder) from [Matt Pocock’s Skills](https://github.com/mattpocock/skills). WorkChoir keeps the evolving agreement in the Domain journal. Editing repository documentation requires separate Developer work.

Try the [Community library example](../examples/first-platform/README.md) with `npm run example:conversation`. Compare its one-time run with `npm run example:conversation -- --save`. Both commands use a separate in-memory journal. For a local HTTP client, [the starter](../examples/first-platform/start.mjs) opens a worksheet using the same API as Home Lab.

```mermaid
sequenceDiagram
    actor Owner
    participant UI as Your client
    participant Host as WorkChoir
    participant Agent as Advisor or specialist
    Owner->>UI: Describe a symptom
    loop Until the brief is clear
        UI->>Host: Send message with chosen Skill
        Host-->>UI: Conversation ID and revision
        Host->>Agent: Scoped context and Skill instructions
        Agent-->>Host: Findings, question and proposed steps
        UI->>Host: Open latest turn
        Host-->>UI: Answer or recoverable error
        UI-->>Owner: Review evidence and reply
    end
    Owner->>UI: Edit the plan
    UI->>Host: Preview steps and assignments
    Host-->>UI: Permissions, expanded Skills and digest
    alt Owner approves one run
        UI->>Host: Run reviewed plan
        Host-->>UI: Run ID for tracking through owner review
    else Owner chooses reuse
        UI->>Host: Save reviewed plan
        Host-->>UI: Inactive draft ID
    end
```

The client reads `GET /api/domains/:id/conversations` and submits commands to `POST /api/domains/:id/conversations/:action` with a session and an `Idempotency-Key`. A typical sequence follows.

1. `send` accepts `{agentId, skillId, message}` and optional `intent` and `workType` from the [work catalogue](verified-work.md). The defaults are `plan` and `diagnose`. For `answer`, omit workflow controls and call `resolve` with `{id,expectedRevision}` to record acceptance. A new turn can request a plan. The `prepare` intent drafts a handoff for review. Use `advisor` for the configured Guide Agent, a named specialist ID, or `local` for the offline worksheet. The response includes the conversation `id` and `revision`. Reopen using `open` with `{id}` until the last turn has an `answer` or `error`. Include `id` and `expectedRevision` for subsequent messages. Conversations stay with their original Agent. The advisor uses provider-approved passages only. Changing that evidence invalidates the displayed answers and prevents admission from a stale conversation.
2. Build `plan` from the answer and owner edits. It takes `name`, `goal`, `notes`, `success` and one to eight `steps`, each with `title`, `agentId`, `skillId` and `instructions`. Call `preview` with `{id, expectedRevision, plan}`. Show the definition, methods and permissions to the owner. The server appends owner review and limits each step to `context.read` and `artifact.write`.
3. Send the reviewed input plus the preview `digest` to `run` for one coordinator-backed run, or `save` for a manual draft. Refresh the conversation after either command. One-time runs use an immutable revision, the ordinary workflow journal, outbox and review controls. They create no recurring schedule. The reviewed objective and step instructions carry context to the workers. The chat transcript stays in the conversation.
4. To create a method, send `skill` with `{agentId, name, instructions, parts}`. The client can read `instructions` from a local Markdown file. The ordered `parts` are Skill IDs, resolved in the same Domain and Agent scope. Up to eight direct references, six levels, twelve distinct methods and 24,000 expanded characters are supported. Any Agent step in a regular workflow may also set `skillId`. The preview pins the resolved instructions so an altered method needs a new review. Skill text supplies guidance and cannot expand the step's permissions.

### Track requests across handoffs

Use [guided setup](guided-setup.md) for a rehearsal and installation preview. Read `requests`, `workTypes`, `outcomeChecks` and `outcomeTargets` from the bootstrap response. Render visible requests by `group` with `owner`, `reason`, `nextAction` and nullable `nextCheckAt`. Use the linked IDs and revisions to reopen the current records. Summary labels do not grant permission. A check can change independently of its Case revision. Refresh the check alongside the Case.

For a new specialist turn include the source conversation ID in `from` and its revision in `fromRevision`. To start a question about a Case, supply `caseId`. For an authorized tool read use `tool: {id, revision}`. Only supported [intake connections](team-tools.md#read-a-single-external-subject) accept `intake: true` on a new conversation. Revalidate access on each use. A suggested change of direction is advisory. A fresh plan, patch, external action and verification each have their own decision.

Read the [observation API](outcome-checks.md#use-the-owner-api) for target configuration, public reads, manual receipts and history. See [verified work](verified-work.md#transfer-a-review) for the read-only interchange contract and access roles, and the [ACP reviewer](acp-review.md) for isolated second opinions.

### Carry the right context forward

A Domain advisor can cite the approved Guide passages available to its provider. A direct specialist conversation uses the assigned role and the messages in that conversation. Home Lab lets the owner prepare an editable question for another specialist. The owner chooses what to send. For code changes, **Review with Developer** opens a separate Case form with the objective, constraints, steps and success criteria. The user still selects the repository and authorizes the work.

A successful `send` can return a pending turn. Keep the conversation ID and poll `open` while the last turn has neither `answer` nor `error`. Display `waitingFor` when `state` is `queued`. A queued turn can survive a server restart. WorkChoir never automatically replays an interrupted model call. Use `cancel` while queued or `retry` after an error, each with `{id, expectedRevision}`. Retry uses the saved message and Skill in the same turn. Show the owner the reply before offering a workflow. If a preview is stale, reopen the thread, refresh assignments and show a new preview before requesting another decision. Reuse an idempotency key only for the same command and payload. The same conversation can launch at most one one-time run. Saving a reusable draft is a separate command.

See [the Home Lab walkthrough](../examples/home-lab/README.md#start-with-a-problem) for the UI and the difference between a Workflow and a Lifecycle.

## Phased Developer work

For a child change, `GET /api/cases/:id` includes `revisionPlan`. Use this snapshot to offer a plan revision even if the workspace list still shows a running worker. A null value means no revision is available. The host checks both the plan and the current change again on submission. Refresh stale decisions before retrying.

For [an implementation spanning several PRs](../examples/home-lab/README.md#implement-a-specification-in-small-prs), submit a Development Case with `deliveryMode` set to `phased` and `expectedOutcome` set to `implementation`. Display the research, design and ordered file lists before requesting a plan decision. Each linked change requires its own independent review and release authorization.

```mermaid
sequenceDiagram
    actor Owner
    participant Host as WorkChoir
    participant Worker as Isolated sessions
    participant GitHub
    Owner->>Host: Implementation goal, brief, acceptance criteria and Developer settings
    Host->>Worker: Read-only research, then design
    Worker-->>Owner: Decisions and ordered changes
    Owner->>Host: Approve plan digest
    loop One change at a time
        Host->>GitHub: Check main
        Host->>Host: Verify ancestry and stage dependencies
        Host->>GitHub: Recheck main before granting write access
        Host->>Worker: Prepare one change on the verified commit
        Worker-->>Owner: Patch and checks
        Owner->>Host: Accept exact patch, then authorize PR
        Host->>GitHub: Check main before push and PR creation
        Host->>GitHub: Observe the PR base, head, reviews and CI
        opt Authorized automatic merge
            Host->>GitHub: Recheck main and request merge of the approved head
        end
        GitHub-->>Host: Confirm merged head and merge commit
    end
    Host-->>Owner: All PRs merged, outcome review pending
    alt Goal observed
        Owner->>Host: Confirm final merge, observed behavior and evidence
    else Behavior missing
        Owner->>Host: Describe the missing work and request a new plan
        Host->>Worker: Read-only research and design on current main
        Worker-->>Owner: Fresh design for review
    end
```

Send an `implementationGoal` of up to 2,000 characters for the intended product behavior. Home Lab requires it for implementation from an Advisor brief. The original conversation plan supplies context. The host includes the goal in research, design, plan approval and each worker request.

Local Codex Cases accept `developerModel` with `model` and optional `reasoningEffort` from `capabilities.developerModels`. The host projects only listed identifiers and supported levels from the local Codex model cache at startup. Omit the selection for CLI defaults on new work. A follow-up inherits its prior choice unless the owner supplies a replacement or explicitly sends `null`. A saved selection records the requested CLI arguments. It cannot attest to the model served by a provider. Patch reapplication uses no model.

After all approved changes merge, show `outcome_review`. Older merged plans without owner evidence appear in the same queue. To confirm, send `action` set to `verify` to `POST /api/cases/{id}/delivery` with `expectedRevision`, the plan digest as `actionDigest`, the final merge SHA as `merge`, and nonempty `observed` and `evidence` strings up to 2,000 characters each. Check the approval and merge receipts before recording `outcomeReview` and marking the plan `delivered`. Only the owner assesses the supplied evidence. If work remains, `POST /api/cases/{id}/plan` takes a new `implementationGoal` and `note` along with `expectedRevision` and `expectedBase`. Preserve the earlier merge history and require fresh design approval.

A patch approval covers one base commit and one diff. When the base changes, keep the earlier attempt and request a new review. A published branch or PR may already exist, so check its receipt before starting another release. A local checkout stays separate from the remote merge.

Release adapters receive `expectedBase` and `expectedHead`. Compare the target branch with the reviewed base after CI inspection and immediately before submitting a merge. Remote reads and a merge request are separate operations. Keep GitHub branch rules enabled to enforce merge requirements on the server.

## How Home Lab and embedded clients agree on work

Use the host's decision on each read. A visible control tells the owner which action to request. It cannot authorize an action against an old revision. Commands check the relevant records again, including changes to child Cases, Worker reservations and source tickets.

| Question | Owning module | What a client reads |
| --- | --- | --- |
| Can the Developer prepare another change? | [Delivery](../lib/delivery.mjs) | The plan’s `delivery.verifiedCount`, ordered `changes`, `reason` and `finalMerge`. Each change distinguishes `reported`, `verified` and `syncPending`. |
| Which work continues this Case? | [Case history](../lib/store.mjs) and [Work thread](../lib/work-threads.mjs) | Same-Domain history, including retired attempts. A conflict has `historyConflict` and no trusted current continuation. |
| Can I file this revision? | [Activity history](../lib/work-threads.mjs) | Eligible records include `archive`. An `archiveHold` explains what needs attention. |
| Can a Worker start? | [Execution capacity](../lib/execution-capacity.mjs) and [conversations](../lib/conversations.mjs) | Reservations, reasons, optional checks and queued questions in `workers`. |
| What waits on the owner? | [Owner queue](../lib/owner-queue.mjs) | `needsOwner` on each Case and run. The Review inbox and the board use the same answer. |
| Which column should a ticket occupy? | [Backlog placement](../lib/backlog-placement.mjs) | [Planning](backlog-sync.md) returns `backlog.cards` after applying visibility rules and resolving source disagreements. |

### Verified merges

Only the consecutive verified changes from the start of the approved sequence count. The host checks membership in the approved plan, the accepted patch, the owner decision, the release, the PR head, the merge commit and the target branch. A missing approval fingerprint fails even when every copy is absent. If change 1 loses its proof, a reported merge for change 2 remains in history and the verified count falls to zero. A clean Worker checkout must contain the preceding merge before implementation. The owner's separate checkout can still need synchronization.

For an eligible plan with incomplete proof, `delivery.canStartFresh` allows `POST /api/cases/{id}/plan` with `fresh: true`, `expectedRevision` and the current `expectedBase` from preflight. This starts independent read-only research and design. The new Case retains a reference to the original brief, carries no earlier approval or required merge and needs its own design Decision. Use `delivery.freshPlanId` to navigate to an existing independent plan.

### Work threads and interrupted work

Explicit retries, replaced plans and ordered changes share a Work thread. A copied brief alone starts a separate thread. A foreign claim cannot retire the original Case. For competing continuations in one Domain, preserve the local histories, disable dependent decisions and keep stop controls available. Resolve the underlying records before continuing. The application never chooses a winner by insertion order.

Guide and specialist conversations reserve capacity before dispatch. The host records which Attempt owns the reservation and checks it again before starting external work. A restart can release a reservation with positive proof of non-dispatch or termination. An unknown outcome holds capacity even after its deadline. The [capacity module](../lib/execution-capacity.mjs) alone decides whether a worker may still be running. Callers pass it the work to launch and report errors. A runtime that omits `executionStopped: true` leaves the outcome unknown. A previously queued question can wait, be canceled or resume after capacity and permissions are checked. Retry an interrupted call explicitly. Workers exposes checks only where the runtime can identify the relevant sandbox. Use the displayed slot ID and revision with `POST /api/capacity/check-guide`. A stale response cannot release a replacement Worker.

### Verification

The shared read interface is the test surface. Exercise the same Case through full and compact reads, cursor updates, the graph and the command that would advance it. The SQLite fixtures in `test/delivery.test.mjs`, `test/thread-integrity.test.mjs`, `test/persistent-work.test.mjs`, `test/conversations.test.mjs` and `test/backlog.test.mjs` cover changed links, stale revisions, restarts and reordered inputs. Browser tests use local fixtures and simulated external adapters. See the [contributor checks](../CONTRIBUTING.md).

## Archive and restore activity

The workspace snapshot exposes `archive` on eligible runs and Cases. Use its `archived` flag to filter lists while retaining the complete record set for links and graphs. Send `POST /api/activity/{kind}/{id}/archive` or `POST /api/activity/{kind}/{id}/restore` with `expectedRevision` from the work record and `archiveRevision` from `archive.revision`. Use `run` or `case` for the kind and URL-encode the identifier. A stale revision or ineligible action returns HTTP 409.

The local installation stores visibility separately from workflow and Case history. Exclude archived items from the Review inbox and its counters while preserving pending decisions, including design and outcome reviews. Archiving leaves worker state, schedules and approvals unchanged. Only the selected revision is hidden. Later work surfaces automatically.

## Persistent work in a local installation

The Case journal keeps the outcome and attempts. The platform journal keeps permissions, worker reservations, Goals, follow-ups and Lesson decisions. Workers receive a bounded brief and can exit between steps. Keep the two journals and artifacts together when moving or restoring an installation.

| Read or command | Behavior |
| --- | --- |
| `GET /api/threads/{caseId}` | Resolves explicit retry, design revision and child links in one Domain. Returns the original and current IDs, receipts and the latest 50 events. Pass `?before={next}` for older events. A copied brief starts separate work. |
| `GET /api/bootstrap` | Send `X-WorkChoir-Index: start` for Case summaries, then echo the returned cursor in the same header. A response can contain `unchanged`, `changes` plus `removed` and changed sections, or a full replacement snapshot. Read `GET /api/cases/{id}` before a decision. A cursor confers no authority. |
| `GET /api/domains/{id}/persistent` | Owner view of Goals, remaining checks, evidence and pending or reviewed Lessons. Never pass this owner view into an Agent prompt. |
| `POST /api/domains/{id}/persistent/{action}` | Use `goal`, `measure`, `check`, `schedule`, `pause` or `resume` for Goals. Use `propose`, `edit`, `approve`, `decline` or `withdraw` for Lessons. Target existing records by `id` and `expectedRevision`. |
| `POST /api/capacity` | Set `limit` and `providerLimit` to 1 or 2, `paused` to a Boolean and `expectedRevision` to the policy revision. A separate `action: "stop"` request binds to that revision and the full list of `reservations` with IDs and revisions. |

Use the same local authorization and a distinct `Idempotency-Key` for each decision. Keep that key and payload on transport retry. With a revision conflict, read the current state and ask the owner to review it again. The owner UI is for one trusted local operator. Role-scoped guidance does not establish a multi-user access boundary.

## Mount another UI

From a module in this repository, or a project with the local package installed, point the host at the exact static files to serve.

```js
import { createWorkChoir } from 'workchoir';

const app = await createWorkChoir({
  dataDir: './.workchoir',
  port: 4321,
  assets: new Map([
    ['/', new URL('./index.html', import.meta.url)],
    ['/client.js', new URL('./client.js', import.meta.url)]
  ])
});
console.log(app.url);
process.once('SIGINT', () => app.close());
```

Use a separate script file for browser JavaScript. Serve only trusted application assets. Scripts on this origin can act with the local owner's authority. Routes are matched exactly, `/api` is reserved, and request paths never determine file paths. The supported file extensions are `.html`, `.css`, `.js` and `.svg`. An empty asset map leaves all UI paths unserved.

The factory uses a free loopback port by default. It returns an object with `url` and asynchronous `close()`. Internal service handles used in integration tests may change. Always await shutdown before reopening a state directory. Use an explicit `dataDir` for an embedded application.

## Decide what belongs where

- **WorkChoir** owns authorization, versioned evidence, decisions, persistence, execution and the HTTP handlers. Both entry points use [the same service](../server.mjs).
- **Home Lab** supplies the [asset map](../examples/home-lab/server.mjs), [demo catalogue](../examples/home-lab/catalog.mjs), browser interactions and its existing `HOMELAB_*` environment settings. A private config replaces demo Domains.
- **Your application** supplies its own presentation and trusted configuration. Use `configPath` with the [Domain configuration format](../domains.example.json) to select local resources. Keep private bindings outside source control.

The standalone command reads `WORKCHOIR_CONFIG`, `WORKCHOIR_PORT` and `WORKCHOIR_DATA_DIR`. Optional `WORKCHOIR_TEMPORAL_ADDRESS` and `WORKCHOIR_TEMPORAL_NAMESPACE` enable a coordinator with an existing namespace. The standalone default namespace is `workchoir`. The [example deployment](../deployment/README.md) provisions `home-lab`. Use a separate namespace for each running installation so another worker cannot consume its tasks. The embedded factory accepts these connection values as `temporal.address` and `temporal.namespace`.

The application retains compatibility fields such as `projectId` and the existing SQLite filenames. The API is experimental. The packaged runtime excludes example UIs and demo Domain definitions.
