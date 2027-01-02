<p align="center"><img src="docs/workchoir.svg" width="116" alt="WorkChoir singers holding a shared score"></p>

# WorkChoir

**One place for people and agents to work together.**

Start with a problem in your own words. “The public site still shows the old version.” A Domain advisor can check approved sources, ask a follow-up question and suggest a specialist. Review the resulting plan, run it once or save it for reuse.

Agents use **Skills** to approach a task and **capabilities** to determine what they can do. When the work spans several decisions, a **Case** keeps the evidence together from the first check through release and verification.

[Home Lab](examples/home-lab/README.md) is the example web UI. The same local API can serve a different interface or run on its own.

[Get started](https://workchoir.github.io/workchoir/) · [Examples](examples/README.md) · [Build your own UI](docs/platform.md) · [Data and privacy](docs/data-and-privacy.md) · [Contribute](CONTRIBUTING.md) · [Apache-2.0](LICENSE)

## What’s new in 0.5.0

Open [Guided setup](docs/guided-setup.md) and try the stale homepage sample without accounts. Choose a job, rehearse a specialist and follow [a request through verification](docs/verified-work.md). **Needs me** shows outstanding decisions across Domains. [Outcome checks](docs/outcome-checks.md) separate a successful build, a production rollout and what someone can see.

See what waits on you without opening Home Lab. [Connect a Cookout board](docs/cookout.md) and each pending decision gets its own thread. Your replies come back as notes, and every decision stays in Home Lab. If a canceled Case leaves its worker slot held, [release it from Workers](examples/home-lab/README.md#release-a-held-worker). [Data and privacy](docs/data-and-privacy.md) explains what a workspace stores and who receives it.

## Start with a question

Try a [conversation and a Skill](examples/first-platform/README.md) with no model account. Install an editable starter team and preview tickets from a tracker before you import them. [Follow a Case](https://workchoir.github.io/workchoir/workflows.html) through verified merges and an owner check of the outcome. [When work needs attention](examples/home-lab/README.md#when-work-needs-attention), Home Lab explains what can safely resume.

Read the [release notes and upgrade instructions](CHANGELOG.md) before opening an existing installation. This experimental, single-owner release is distributed as source on GitHub.

## Set up a team

Try these steps in [Home Lab](examples/home-lab/README.md) with no provider credentials.

1. Choose **Create Domain → Software product**. [Preview the starter team](docs/starter-teams.md) and install a Product Manager, Designer and Developer as drafts. Add **Editorial** to the same Domain or start with **Blank**.
2. Open **Team & tools** to see who can do what. [Assign a persona](docs/team-tools.md) to another Domain or inspect its separate tool permissions.
3. In a sample Domain, open **Backlog → Sync sources**. Preview the sample tickets and confirm to see the board. [Connect your tracker](docs/backlog-sync.md) when you are ready.

Installing a starter never activates an Agent or schedule. Real connections use [host configuration and explicit Domain choices](docs/platform.md#organization-settings).

## Build your first workspace

```sh
git clone https://github.com/WorkChoir/workchoir.git
cd workchoir
npm ci --ignore-scripts
npm run tutorial
```

Open [the tutorial](http://127.0.0.1:4320). Visitors keep arriving after closing. The starter creates a Community library Domain, a Squad, a draft Researcher, one Idea and a local conversation. Open the planning sheet link in the terminal, reply with the conflicting hours and download your brief. No model or account is required. Stop with Ctrl+C. Run it again to recover the same records.

## Try a conversation and a Skill

```sh
npm run example:conversation
npm run example:conversation -- --save
```

The [scripted walkthrough](examples/first-platform/README.md) combines **Record decisions** with an [importable Skill](examples/first-platform/compare-notices/SKILL.md). The first example runs once and stops at owner review. The second saves a reusable draft. Both use fictional data in memory and leave your installation untouched.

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
  Q[Question or symptom] --> T[Conversation with an Agent]
  T --> P{Review the plan}
  P -->|Run once| O[One-time run and owner review]
  P -->|Save| F[Reusable Workflow draft]
  P -->|Needs code| B[Developer Case brief]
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

Use **Workflows** for reusable steps on demand and **Automations** for weekly schedules. A **Lifecycle** defines which milestones and evidence a Case needs. For example, a Workflow can compare releases while the Lifecycle still requires someone to check what visitors actually see. You can ask a question or run a one-time plan without designing a Lifecycle.

## Find your way around

| Goal | Start here |
| --- | --- |
| Start with a symptom, follow a Case or find a missing decision | [Field guide](docs/field-guide.md) |
| Pass on a design or verify what reached production | [Agent handoffs and publication Skill](docs/agent-handoffs.md) |
| Recover missing Domains or switch releases | [Home Lab upgrades](docs/home-lab-upgrades.md) |
| Ask an advisor, import a Skill or review a plan | [First workspace](examples/first-platform/README.md) and [Home Lab walkthrough](examples/home-lab/README.md#start-with-a-problem) |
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
