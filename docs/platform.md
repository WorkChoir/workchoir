# Build on WorkChoir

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
