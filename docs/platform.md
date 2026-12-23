# Build on WorkChoir

[Run the examples](../examples/README.md) · [Read the HTTP starter](../examples/first-platform/start.mjs) · [Follow a Case through review](https://workchoir.github.io/workchoir/workflows.html) · [Upgrade to 0.2.0](../CHANGELOG.md)

The public entry point for a local host is `createWorkChoir` from `workchoir`. The browser contract is the same-origin HTTP API under `/api`. Hosts own the process, state directory, trusted files and adapter settings. The browser requests work through the API. It never needs a database handle, provider credential or repository path.

```mermaid
flowchart TB
  H[Home Lab] -->|HTTP| API[WorkChoir API]
  O[Your UI or local client] -->|HTTP| API
  API --> P[Backlog, Lifecycles and Cases]
  API --> G[Sources, citations and review]
  API --> A[Agents, roles and workflows]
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
| [Team and tools](team-tools.md) | Inspect access and change assignments or tool grants under `/api/team`. |
| `GET /api/domains/:id/conversations` | Read conversations, Skills and eligible specialists. Use `POST` on the same path with an action suffix such as `/send`, `/open`, `/preview`, `/save` or `/run`. |

For a software change, a Designer hands off images, acceptance criteria and component decisions. With an eligible client repository, owner acceptance can start read-only Developer planning. Missing details can go back to the Designer. Each subsequent patch and release retains its own review. For a planning conversation, a tool observation is evidence from the selected Agent and Domain. It does not give a Developer session the host credential.

## Phased Developer work

For a child change, `GET /api/cases/:id` includes `revisionPlan`. Use this snapshot to offer a plan revision even if the workspace list still shows a running worker. A null value means no revision is available. The host checks both the plan and the current change again on submission. Refresh stale decisions before retrying.

For [an implementation spanning several PRs](../examples/home-lab/README.md#implement-a-specification-in-small-prs), submit a Development Case with `deliveryMode` set to `phased` and `expectedOutcome` set to `implementation`. Display the research, design and ordered file lists before requesting a plan decision. Each linked change requires its own independent review and release authorization.

```mermaid
sequenceDiagram
    actor Owner
    participant Host as WorkChoir
    participant Worker as Isolated sessions
    participant GitHub
    Owner->>Host: Brief and acceptance criteria
    Host->>Worker: Read-only research, then design
    Worker-->>Owner: Decisions and ordered changes
    Owner->>Host: Approve plan digest
    loop One change at a time
        Host->>GitHub: Check main
        Host->>Worker: Verify ancestry and prepare one change
        Worker-->>Owner: Patch and checks
        Owner->>Host: Accept exact patch, then authorize PR
        Host->>GitHub: Open PR and observe checks
        GitHub-->>Host: Confirm merged head and merge commit
    end
```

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
