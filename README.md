# WorkChoir

**One place for people and agents to work together.**

WorkChoir lets a team define what it takes to finish a piece of work. A developer might finish a patch today, a reviewer might decide tomorrow, and a deployment might follow next week. Keep those decisions and their evidence in one Case. Each Domain can define its own stages, owners and completion criteria.

[Home Lab](examples/home-lab/README.md) is the example web UI. The same local API can serve a different interface or run on its own.

## Try it locally

Use Git and Node.js 22.13 or newer. From the repository root, run

```sh
npm ci --ignore-scripts
npm start
```

Open [Home Lab](http://127.0.0.1:4318). With no private configuration, the five demo Domains use synthetic data. Pick **Platform Kit**, start Development work from **Handle whitespace in greeting names**, then inspect the proposed patch and test evidence. The demo needs no provider account. If port 4318 is occupied, run `HOMELAB_PORT=4320 npm start` and open [port 4320](http://127.0.0.1:4320).

To start only the API, use a separate terminal.

```sh
npm run start:api
```

The API starts with an empty workspace on port 4319. Requests require a local session. The [API walkthrough](docs/platform.md) shows how to create a Domain and connect another UI.

| Entry point | Default state | Configuration |
| --- | --- | --- |
| `npm run start:api` | `.workchoir/` | `WORKCHOIR_PORT`, `WORKCHOIR_DATA_DIR`, `WORKCHOIR_CONFIG` |
| `npm start` | `.home-lab/` | `HOMELAB_PORT`, `HOMELAB_DATA_DIR`, `HOMELAB_CONFIG` |

Both servers listen on loopback. Keep them on different ports and state directories. A new clone has no access to another installation's Domain records by default.

## How work moves

```mermaid
flowchart LR
  S[Sources and observations] --> G[Cited Domain guide]
  G -->|Owner selects a gap| I[Backlog Idea]
  I -->|Select work| C[Case with a versioned Lifecycle]
  C --> A[Agent workflow or manual step]
  A --> R{Required evidence and decisions}
  R -->|Rework| A
  R -->|Waiting| W[External result or review]
  W --> R
  R -->|Verified| D[Outcome complete]
```

A Workflow describes what agents can do within a stage. The Lifecycle defines what the Domain accepts as complete. A finished workflow can still leave the Case waiting for a decision, a release or other evidence.

## Find your way around

| Goal | Start here |
| --- | --- |
| Embed WorkChoir, add a UI or use HTTP | [Platform interface](docs/platform.md) and [server](server.mjs) |
| Understand decisions, work and evidence | [Platform modules](lib/) |
| Run the example or configure Domains | [Home Lab guide](examples/home-lab/README.md) and [launcher](examples/home-lab/server.mjs) |
| Explore product boundaries with synthetic data | [Capability examples](domain-examples/README.md) |
| Configure optional workers | [Agent runtime](agent-runtime.md) and [Temporal deployment](deployment/README.md) |
| Make a change and check the source inventory | [Contributing](CONTRIBUTING.md) and [release guide](release.md) |

## Scope

This is an early, single-owner implementation. SQLite holds local records. Temporal coordinates scheduled workflows when configured. Real repository changes, external actions and publishing have separate review boundaries. The example uses simulated work by default. See the [run guide](examples/home-lab/README.md) for supported providers and recovery limits.

The repository is private while the project prepares for distribution. No open-source license has been selected. The package is for local use and has not been published to a registry.
