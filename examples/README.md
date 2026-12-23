# Run the WorkChoir examples

Start at the **repository root** with Git and Node.js 22.13 or later. Run `npm ci --ignore-scripts` once. Choose one command below. Both examples work with fictional data and no model account.

| Example | Command | Open | Default state |
| --- | --- | --- | --- |
| [First platform](first-platform/README.md) | `npm run tutorial` | [Community library](http://127.0.0.1:4320/) | `.workchoir/tutorial` |
| [Home Lab](home-lab/README.md) | `npm start` | [Five demo Domains](http://127.0.0.1:4318/) | `.home-lab` |

Use **First platform** to learn the API calls that create a workspace. Use **Home Lab** to explore the interface, compare evidence or review a simulated patch. Stop with Ctrl+C. A restart with the same configuration and state path reopens the same records. For an existing installation, use its original launcher and state path. A fresh clone opens a new workspace by default.

## Try the team features

Open Home Lab and choose **Create Domain**. [Preview a Software product or Editorial team](../docs/starter-teams.md) and inspect its draft Agents under **Team & tools**. In the **Fieldnotes** demonstration Domain, [preview sample tickets](../docs/backlog-sync.md) and add one as an Idea. This walkthrough needs no external accounts. [Connecting an Agent to a tool](../docs/team-tools.md) is a separate, optional step.

## Follow one outcome

1. In the library, find the Idea about Saturday hours. Decide what would prove the notices are accurate. Follow the [tutorial](https://workchoir.github.io/workchoir/) to create a Lifecycle and record the decision.
2. In Home Lab, try **Platform Kit** and the greeting example in the [demo instructions](home-lab/README.md). Open the Case and inspect the evidence before approving anything.
3. Use **Goals & lessons** in a Domain to record an aggregate and run a journal check. Open **Workers** to inspect capacity. The [workflow guide](https://workchoir.github.io/workchoir/workflows.html) explains queues, handoffs and recovery.

## Build a different UI

[The starter client](first-platform/start.mjs) provisions data with local HTTP calls. [Home Lab’s launcher](home-lab/server.mjs) mounts an interface on the platform. Run `npm run start:api` for the [API alone](../docs/platform.md) on port 4319. For model-free simulations across other types of work, run `npm run examples` and see [Domain examples](../domain-examples/README.md).

Live model work, recurring schedules and GitHub changes need separate setup and authorization. Keep private configuration, credentials and state outside the source tree.
