<p align="center"><img src="docs/workchoir.svg" width="116" alt="WorkChoir singers holding a shared score"></p>

# WorkChoir

**One place for people and agents to work together.**

WorkChoir lets a team define what it takes to finish a piece of work. A developer might finish a patch today, a reviewer might decide tomorrow, and a deployment might follow next week. Keep those decisions and their evidence in one Case. Each Domain can define its own stages, owners and completion criteria.

[Home Lab](examples/home-lab/README.md) is the example web UI. The same local API can serve a different interface or run on its own.

[Get started](https://workchoir.github.io/workchoir/) · [Examples](examples/README.md) · [Build your own UI](docs/platform.md) · [Contribute](CONTRIBUTING.md) · [Apache-2.0](LICENSE)

## Set up a team

Try these steps in [Home Lab](examples/home-lab/README.md) with no provider credentials.

1. Choose **Create Domain → Software product**. [Preview the starter team](docs/starter-teams.md) and install a Product Manager, Designer and Developer as drafts. Add **Editorial** to the same Domain or start with **Blank**.
2. Open **Team & tools** to see who can do what. [Assign a persona](docs/team-tools.md) to another Domain or inspect its separate tool permissions.
3. In a sample Domain, open **Backlog → Sync sources**. Preview the sample tickets and confirm to see the board. [Connect your tracker](docs/backlog-sync.md) when you are ready.

Installing a starter never activates an Agent or schedule. Real connections use [host configuration and explicit Domain choices](docs/platform.md#organization-settings).

## What’s new in 0.2.0

Follow a [piece of work from design to delivery](https://workchoir.github.io/workchoir/workflows.html). Inspect the work graph to see which change needs a decision. A permanent thread keeps earlier attempts and merged changes together. Track an ongoing Goal, propose a Lesson for review and control how many Domains can use a model at once.

See the [release notes and upgrade instructions](CHANGELOG.md) before opening an existing installation. This is an experimental, single-owner release distributed as source on GitHub.

## Build your first workspace

```sh
git clone https://github.com/WorkChoir/workchoir.git
cd workchoir
npm ci --ignore-scripts
npm run tutorial
```

Open [the tutorial](http://127.0.0.1:4320). The door sign and newsletter disagree about closing time. The walkthrough creates a Domain, a Squad, a draft Researcher and one Idea. Decide what evidence would settle the question. No model or account is required. Stop with Ctrl+C. Run it again to recover the same records.

## Try Home Lab locally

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

WorkChoir is distributed under [Apache-2.0](LICENSE). See [NOTICE](NOTICE) for attribution. Install from source. The package is marked private to prevent accidental registry publication.

Questions and feedback are welcome. [Tell us about your use case](https://github.com/WorkChoir/workchoir/issues/new/choose), [get help](SUPPORT.md) or [report a security concern privately](SECURITY.md). See [governance](GOVERNANCE.md) and our [code of conduct](CODE_OF_CONDUCT.md).
