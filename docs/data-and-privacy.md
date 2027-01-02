# Data and privacy

WorkChoir runs on your computer. The project has no hosted service, and its own code sends no telemetry to its maintainers. You choose which outside services to connect, and each one has its own terms.

This page helps you decide what to enter and how to erase it. It is not legal advice.

## Your responsibilities

If you enter information about other people, you are normally the one responsible for it under privacy law. Your employer may be, if you run WorkChoir for work. Use synthetic data to try the examples, and avoid entering personal details a task does not need.

## What is stored on your computer

| Entry point | Default state directory, relative to the checkout |
| --- | --- |
| Home Lab, `npm start` | `.home-lab/`, or the path in `HOMELAB_DATA_DIR` |
| Library tutorial, `npm run tutorial` | `.workchoir/tutorial/` |
| API only, `npm run start:api` | `.workchoir/`, or the path in `WORKCHOIR_DATA_DIR` |

| Location in the state directory | Contents |
| --- | --- |
| `platform.sqlite` | Domains, Agents, conversations, Guide sources, backlog copies, plans, runs, decisions, board replies, saved setup labels, job templates, imported review history, checks and their observation history |
| `homelab.sqlite` | Cases, their briefs, evidence and reviews |
| `context/`, `checkouts/`, `releases/` | Attached files and working copies of your repositories |
| `workflow-artifacts/` | Files that Agents produce and the inputs prepared for them |

Static previews can contain everything visible on the configured public page. Treat them and downloaded history files as workspace data. Review exports omit prompts, source text, account details and files. Artifact hashes can still identify a known file. Test examples contain verdict inputs and expected results. A job template contains editable prose and needs a manual privacy check before sharing. Removing a tool grant prevents future reads. Previously saved messages and evidence can remain on disk.

If you use Temporal, its PostgreSQL volume also holds workflow history. Home Lab uses no cookies or browser storage.

Nothing here expires on a schedule, except that older diagnostic entries are pruned. The files are not encrypted by WorkChoir, so rely on your disk encryption and account permissions.

## Which services receive data

| Service | When | What it receives |
| --- | --- | --- |
| OpenAI, through Codex | You message a live advisor or specialist, or run a live Agent, workflow or Developer Case | Your message or brief, the conversation so far, Agent and Skill instructions, and the evidence supplied for the task, such as Guide passages, tool results or repository files |
| Anthropic, through optional Claude Code | You send a specialist question on a [configured host](guided-setup.md#optional-claude-code-specialist) | The selected conversation, instructions and applicable tool context |
| Optional ACP peer | Your embedding host approves one isolated review | The selected question and excerpt |
| GitHub | You connect a backlog, approve a scoped deployment check or approve a push, pull request or merge | Read requests, or the approved branch and pull request text |
| Jira Cloud | You connect a Jira project | Read requests for that project |
| Vercel | An Agent you authorized reads a deployment | Read requests for the configured project |
| Your Cookout board | You switch a Domain on for the board | The kind of decision, Domain and Agent names, item titles and worker questions. Everyone on that board can read them. See [what is shared](cookout.md#before-you-connect) |
| [Scoped tools](team-tools.md#read-a-single-external-subject) | You select an authorized Linear, Slack, Figma, Sentry, TestFlight, Google Play, Notion, Analytics or A2A read | The configured resource IDs, credential and fixed query for that service. The selected model can receive the filtered result. |
| Remote MCP services | You select a configured read | The arguments set for that read |
| Approved source sites | WorkChoir refreshes a public source or checks a published page | An ordinary web request, including your IP address |

The local worksheet, sample tickets and scripted examples use no model. Docker and Temporal are separate products. Check their own settings and terms, and check whether your OpenAI account allows your content to be used for training.

## What removing or archiving does

**Remove** hides a Guide source and the answers that depend on it. **Archive** hides finished work from lists. Both keep the saved records, because the journal is also the audit trail for reviews and approvals.

WorkChoir cannot yet erase a single conversation, source or Case. Do not edit the SQLite files to work around this. Records refer to each other, and a partial edit can block recovery.

## Erase everything

This permanently removes all work in one workspace. There is no undo.

1. Open **Workers**, stop model workers and let approved GitHub actions finish. Then stop the WorkChoir process.
2. Confirm which directory the launcher used. See [how to identify the workspace](home-lab-upgrades.md#my-domains-are-missing). Copy out anything you must keep.
3. Delete that state directory.
4. If this workspace had its own Temporal deployment, delete its volume with the command below. It erases the history of every workspace that shares the deployment.
5. Run `sbx ls` and remove any sandbox left over from this workspace.
6. Delete your backups of the state directory and the Temporal database.

```sh
docker compose -f deployment/compose.temporal.yml down --volumes
```

Erasing local files does not recall anything already sent. Ask each connected service to delete its copy. Posts deleted on a Cookout board stay in its database. Remove branches or pull requests you no longer want on GitHub. Revoke the tokens you gave WorkChoir.

## If someone asks about their data

Search the workspace for the person, including conversations, Guide sources and backlog copies. You can copy what you find to answer an access request. For an erasure request, the only complete option today is to erase the workspace.

## Questions

Email [me@dolfo.codes](mailto:me@dolfo.codes) about this page or the public site. Report a security problem through [private reporting](../SECURITY.md).
