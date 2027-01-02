# Home Lab

[All examples](../README.md) · [First workspace](../first-platform/README.md) · [Interactive workflow guide](https://workchoir.github.io/workchoir/workflows.html) · [Upgrade and rollback](../../CHANGELOG.md)

This [WorkChoir](../../README.md) example supplies the UI, demonstration catalogue and launcher. Run commands from the WorkChoir repository root. See [the platform guide](../../docs/platform.md) to use the same API with a different interface.

Home Lab is a local workspace for **Domains**, **Squads**, named **Agents**, and reviewed repository work. A Domain may bind several repositories or none. The original `projects` configuration, Case IDs, review receipts and GitHub release observations remain supported.

Open **Guided setup** to [rehearse a job, reconnect or add a specialist](../../docs/guided-setup.md). The [verified work guide](../../docs/verified-work.md) follows the history from a first question through **Needs me** and review.

Start with **Ask an Agent** when you know the symptom and need help deciding what to do. Choose **Workflows** to reuse a manual sequence, or **Automations** to manage weekly schedules. The setup forms for Agents and workflows work without a model. Live conversations use the configured isolated Codex runtime by default. A host may also enable [Claude Code for specialist questions](../../docs/guided-setup.md#optional-claude-code-specialist). Research and social suggestions remain drafts. There is no social publisher.

The supported live role-worker path in this slice is **local Docker microVM with Codex**, subject to its readiness checks and live verification. The fresh Local profile is unavailable because host read confinement is not implemented. Cloud remains unavailable even if a budget is configured: its boundary adapter is unfinished. Claude specialist access cannot run Workflow steps or Developer Cases. These limits are separate from the existing standalone local Codex Development adapter.

This is a single-user reference application with loopback access and SQLite business records, not a hosted multi-user service or the complete WorkChoir runtime. WorkChoir and Home Lab are available under the [Apache License 2.0](../../LICENSE).

Before entering information about other people, read [what a workspace stores and who receives it](../../docs/data-and-privacy.md).

If your [Domains disappeared after a restart](../../docs/home-lab-upgrades.md#my-domains-are-missing), check which workspace the launcher opened before creating anything. For an unclear request, start with the [field guide](../../docs/field-guide.md).

## Start the demonstration

Requirements: Node.js **22.13 or later** and Git. The demo and standalone preparation start without installed packages. Domain workflows require the locked dependencies and a configured Temporal service.

Start the example from the repository root.

```sh
npm start
```

Open **http://127.0.0.1:4318**. Choose a Domain, load its synthetic issues, and start Development work from **Handle whitespace in greeting names**. Inspect the changed files, patch and regression-test evidence, then accept the prepared result or request rework. After acceptance, **Apply patch to repository** writes the reviewed change to the configured local repository and records a receipt. In the demonstration this is the synthetic fixture repository.

The five demonstration Domains share a tiny synthetic repository. The demo executor performs fixed transformations; it does not call an AI model or interpret arbitrary objectives. Development fixes the greeting fixture and runs real local regression tests. Other roles produce clearly labeled synthetic drafts. No cloud credentials are required.

Data persists in `.home-lab/`, which is ignored by Git. Stop the server with Ctrl+C. A second server cannot use the same data directory.

## Set up a Domain

Choose **Create Domain** from the portfolio. Choose **Software product** for a Product Manager, Designer and Developer, **Editorial** for a research and publishing team, or **Blank** to choose roles yourself. Review the [starter team](../../docs/starter-teams.md) and choose **Install drafts**. To add a second team to an existing Domain, open its overview and choose **Add starter team**.

- In **Team & tools**, filter by Domain, inspect access, create a reusable persona or grant an individual tool. [Set up scoped provider and remote MCP reads](../../docs/team-tools.md).
- In **Organization settings**, [connect a Cookout board](../../docs/cookout.md) to post what waits on you to a shared channel.
- In **Organization settings**, select **Set up a connection** for a provider and Domain. Adapt the configuration example on the host. **Edit default** suggests an interval for future previews. Existing schedules stay unchanged.
- Choose **Backlog** beside a Domain, then **Sync sources**. Preview before you confirm. [Try the offline board or connect a tracker](../../docs/backlog-sync.md).
- In **Ask an Agent**, describe a symptom to the Domain advisor or choose a specialist and Skill. Review the proposed steps before running once or saving a reusable workflow. Model sessions and workflow execution need their respective [runtime](../../agent-runtime.md) and [coordinator](../../deployment/README.md).

## Start with a problem

For a self-contained practice workspace, run `npm run tutorial` and open the local planning sheet link printed by the starter. For a scripted comparison of a one-time run and a reusable draft, try [the Community library examples](../first-platform/README.md). Both work without a provider account.

1. Open a Domain and select **Ask an Agent**. Try “The live site still shows the old version. What should we check first?” An existing Case also has **Ask about this Case**. Review the prefilled details before sending.
2. Choose **Domain advisor** to consult available, approved Guide passages, or select a specific Agent to discuss the problem within its role. The advisor can suggest specialists. A specialist receives its role, the conversation and the selected Skill. For a live observation, explicitly select a granted read with a specialist, such as a Vercel production alias. Chat cannot edit a repository. Choose **Answer**, **Plan** or **Prepare change** for this turn. Check **Guide sources** to see what supports an answer.
3. Start with **Investigate**. Switch to **Grill with docs** for one decision at a time or **Wayfinder** to map dependencies across decisions. Reply as you learn more. Reopen the conversation to see decisions, terms, open questions, exclusions and suggested steps. You can prepare an editable question for another specialist or **Download brief** as Markdown.
4. With **Answer**, inspect the reply and accept it or ask a follow-up. For **Plan** or **Prepare change**, choose **Review plan**. Edit the outcome, constraints and evidence of success. Choose an Agent and Skill for each of up to eight steps. **Preview one-time workflow** shows what workers receive, their permissions and the final owner review. **Approve and run once** needs an active team and the workflow coordinator. It creates a run without adding anything to the reusable library. **Save as reusable draft** is a separate choice, available even with the coordinator offline. A draft requires activation to run.
5. For repository work in an enabled Domain with a connected repository, choose **Review with Developer** in the plan editor. This opens a separate Case form with the brief and success criteria. Confirm the repository and review the work there. The usual gates still apply to planning, patches, pull requests and releases.

**Local outline** is a worksheet for use without a model. It cannot diagnose a problem. Live questions wait in the queue while all eligible workers are busy. You can close the page, reopen the saved conversation or choose **Cancel queued question** before dispatch. **Retry message** retries the same failed turn with its original Skill. **Edit message** lets you change the text before sending a new turn. A reply is a proposal. Review the plan before starting work. If the Guide evidence changes, start a fresh advisor conversation. Avoid putting secrets in messages, Skills or downloaded briefs.

### Example of a site that still looks old

> The production homepage still shows the old layout. The preview has the new one. Help me check what changed before we decide whether to rewrite anything.

Choose **Investigate**. Ask which revision the preview used, which revision production serves and how each observation was collected. If no deployment evidence is available, keep that question open. A merged change alone cannot establish what visitors see.

Use **Wayfinder** to order the open decisions. Check the production URL and deployed revision before blaming a template or cache. Use **Grill with docs** to record what counts as a fix. For instance, agree that a fresh visit to the production URL must show the expected version and preserve existing article links.

Choose **Review with Developer** if the next check requires repository inspection. Confirm the repository and edit the prefilled brief before starting a Case. If the problem recurs, save a reviewed comparison as a reusable Workflow. A weekly check belongs in **Automations**.

### Which tool fits?

| Need | Use |
| --- | --- |
| Decide what might explain an old page | Ask an Agent |
| Use a repeatable method for one step | Skill |
| Control which operations the Agent may perform | Capability |
| Prepare a set of checks once | One-time plan |
| Repeat those checks whenever you choose | Workflow |
| Run a weekly editorial sequence | Automation |
| Track milestones such as investigation, implementation, release and live verification for many Cases | Lifecycle |

A Workflow can help at one milestone. The Lifecycle can still require independent confirmation that the right version is visible in production after the Workflow finishes. A conversation or one-time plan works without a Lifecycle.

### Give an Agent a Skill

Open **Skills → Create or import Skill**. Assign an active specialist. For a practice file, use [compare-notices/SKILL.md](../first-platform/compare-notices/SKILL.md). Choose a local `SKILL.md`, review the text and edit the name if needed. Or write the instructions directly. **Add Skill** includes existing methods in order before your own instructions. A shared dependency is included once. The import reads up to 20,000 characters from the selected file. Review any private text before saving. Scripts, linked files, tool grants and schedules are never installed.

Choose **Use** on a Skill or pick it under **Capabilities and Skills** on the Agent. In a reusable workflow or scheduled automation, set **Skill (optional)** for the corresponding Agent step and inspect the expanded instructions at preview. Reassigning an Agent requires choosing an available Skill for that Agent.

## Archive workflow activity

Choose **Archive** on a finished or blocked run, an inactive Case or a pending review. On a phased Developer plan the button is beside **Review design**. Archiving a pending review clears it from the Review inbox and work lists without approving, rejecting or starting anything. To undo, open **All work → Archived**, filter by Domain and choose **Restore**. Archived records still open from direct links and remain part of related work graphs. A new revision appears in the work lists again.

Archiving one run leaves the workflow and future schedules active. Files, approval history, releases and linked Cases stay intact. Restoring a pending review returns it to the Review inbox. Active work and uncertain external actions stay visible.

A confirmed stop before a push can be archived. If the push, a local change or the Worker’s shutdown is uncertain, the Case explains what to check. A timeout alone cannot release a Worker reservation.

## When work needs attention

- **Merge reported · needs verification** means GitHub reported a merge and WorkChoir lacks matching Evidence. Open the change to inspect its PR. For incomplete older records, choose **Plan again from current main** when offered. This starts new read-only research and design. You keep the original history and approve the new plan separately.
- A verified merge still counts when local synchronization needs attention. Each new preparation checks that its isolated checkout includes the previous merge.
- **Workers** shows queued questions and unconfirmed reservations. Use the offered check to inspect a Worker, or [release one held by a Case](#release-a-held-worker). A question that was never sent can resume when capacity returns. A call that might have started needs an explicit retry.
- **Conflicting work history** means WorkChoir cannot safely select a continuation. Open the Work thread to compare the records. Dependent actions wait for manual repair.
- **Sources disagree** on a Backlog card keeps both observations visible. With no controlling Case, look in **Waiting or review**. Choose the supporting source when adding an Idea. See [Backlog sync](../../docs/backlog-sync.md).

## Plan work in a Domain

Open a Domain and choose **Backlog**, **Lifecycles** or **Guide**. These views work locally with SQLite. You can define a process and record manual work without a repository, model or Temporal service. Starting a bound Workflow still requires its Agents and coordinator.

1. In **Backlog**, choose **Add idea**. Use **Manage** to set priority, assign a Squad, explain the order, defer or dismiss. Priority 1 comes first. The Squad filter includes stage owners and preserves the Domain order.
2. In **Lifecycles**, pick a starting point and choose **Use template**, or choose **New lifecycle** and enter a sequence such as `Research → Prepare → Review → Verify`. The local parser understands arrows, “then” and new lines. Click a stage to edit prerequisites, owners, evidence, optional deliverables and active Workflows. For alternatives, give the stages a common choice group and the same prerequisites.
3. **Save draft**, **Preview**, then **Activate version**. A template creates no Agents or schedules. Existing Cases keep their chosen version. Automatic selection is off by default. An explicit rule matches an exact issue on a new owner observation with evidence and the chosen Lifecycle, up to a case limit and expiration. Tickets, guide excerpts and recommendations cannot trigger that rule.
4. Open **Backlog → Select lifecycle → Start case**. Select a stage on the diagram to work on it. Start an authorized Workflow, link Developer work or record an observation. Submit evidence, resolve waits, review required stages and **Verify outcome**. Rework invalidates the dependent path and keeps earlier attempts in history. A reviewed patch alone cannot close a linked article Case awaiting public verification or draft review.

The seven editable starting points cover editorial publishing, place coverage, multi-platform releases, learning content, product feedback, community triage and household automation. Their evidence prompts describe what to verify. Use owner observations for systems without adapters, such as a mobile release track. The app cannot authenticate an educator’s qualifications or inspect an external rollout from a written observation.

New research batches create one Idea per topic when they reach review. For an older Run use **Research proposals → Import ideas**. Importing again preserves the original entries. A repeated issue and subject enrich the current entry. A new occurrence after closure links back to the earlier Idea. To apply a country-level observation to several cities, open **Evidence and history → Link evidence to other ideas**. Select up to 40 entries in this Domain. Each receives a reference to the source revision. Submitted or satisfied stages may need reassessment.

### External tickets

**Link Markdown ticket** reads one committed `.md` or `.markdown` file from a configured repository at Git HEAD. Use a relative path such as `tickets/ABC-123.md`. **Link issue or PR** reads a bound GitHub issue or PR and up to 50 conversation comments. **Refresh ticket** preserves the owner’s rank and prior evidence. A changed ticket triggers reassessment of an active Case. Refreshing linked evidence remains manual. See [Backlog sync](../../docs/backlog-sync.md) for read-only ticket discovery and scheduled board refreshes.

For Markdown changes, use the reviewed Developer path. **Draft reply** prepares a GitHub comment locally. Sending requires `"allowTicketReplies": true` on that repository in private host configuration and explicit approval of the preview. This permission is independent of release permissions. A changed thread requires a new preview. Check GitHub manually if a delivery receipt is uncertain. Demo approval only simulates delivery.

### Build a cited guide

Use **Guide → Add source**. Select tracked repository files, upload files or a folder, choose an approved URL from the Domain's `researchSources`, link an issue or PR, or select **Work and decisions**. Choose a common topic to compare design, implementation and observations. Add only material appropriate for this owner. Use non-sensitive UTF-8 text. The guide reads up to 512 KiB per file and 1 MiB per source, subject to upload limits. The source view reports gaps.

Ask a question, inspect a numbered citation, then **Create idea** or **Propose correction**. Local search ranks passages by matching words and flags simple disagreements such as conflicting durations. It can miss conflicts or match unrelated statements. Check the original versions. Handbook edits and cross-Domain summaries need review. Sharing authorizes the reviewed summary for private writing in the chosen Domain. Public quotation, posting and access to originals require separate authority.

While the server runs it checks Git and work records for changes about every 30 seconds. Remote sources are due hourly. You can refresh on demand or replace uploaded files. Removed sources and withdrawn summaries leave the readable guide and dependent views. Historical data remains in the local journal. Protect the data directory and backups accordingly.

### Living documentation

The **Overview** provides a cited introduction, an interactive architecture map, a sequence diagram, process instructions and knowledge gaps. Select a component to explore its inputs and outputs. Expand **Steps and citations** to check an interaction. **Create idea** under a gap adds it to the Backlog with its exact evidence. It leaves priority and selection to the owner. Generated documents are drafts. Approved handbook text has a separate review process.

Automatic discovery is an opt-in setting on a private Domain. For example, add this property alongside a configured repository binding. Replace the illustrative paths with your own.

```json
{
  "documentation": {
    "repositories": [
      { "repositoryBindingId": "primary", "paths": ["README.md", "docs/architecture.md"], "discover": true }
    ],
    "work": true,
    "focus": "Explain how a submission moves from intake to published evidence.",
    "model": "codex"
  }
}
```

- Supply exact paths for a restricted list. Enabling `discover` also looks for related READMEs, architecture notes, entry points, manifests, services and CI definitions at committed Git HEAD. Omitting paths enables discovery by default. Up to 40 ordinary files and 960 representative passages per managed source are available. Generated, private, oversized or sensitive material may be skipped. Screening is heuristic. Only enable discovery for repositories suitable for the selected provider.
- For a directory without a repository use `"library": { "root": "/absolute/document-root", "paths": ["system.md"] }` inside `documentation`. This reads only the listed regular files. On a disabled Domain the library is the sole source and existing repository and workflow restrictions stay in place.
- `work` includes structural Workflow and Lifecycle steps and selected work and decision facts. Exclude it to keep those records out of managed evidence.
- Omit `model` for local excerpts. With `codex`, restart Home Lab and choose **Guide → Sources → Set up documentation Agent**. Inspect and activate the isolated plan. Each Domain uses one dedicated Researcher with only context reading and research-note output. Model runs use the configured Docker Codex subscription and the shared execution slot. There is no cloud fallback. The host gives the model bounded, numbered excerpts and the question. Manual sources, shared summaries, approved handbook text and local-only exchanges stay out of automatic model context. Select **Search locally only** for those materials.

Home Lab checks for changes when it starts and about every 30 seconds while running. **Update guide** checks the configured sources on demand. A new source version invalidates the previous generated view. The service validates citation identifiers and diagram endpoints, and checks current authorization again before saving. These checks cannot guarantee a factual interpretation. Partial coverage is labeled. If generation fails, the UI shows local excerpts and the worker backs off before retrying.

**Conversation** shows up to 16 recent exchanges for the current evidence. Follow-up questions can use recent Codex answers from the same Domain. A source change hides earlier exchanges and starts fresh. **Clear conversation** removes the active exchange list. These controls do not erase prior source versions or backups.

## Domain Agents and weekly workflows

Create a Domain and Squad, then use **Create Agent** to set its purpose, company role, requested capabilities, output criteria, provider and runtime. **Inspect plan** shows the server-computed permissions and readiness; saved drafts can be edited before activation. Company roles narrow a built-in role and can be reused across Domains without transferring credentials or grants. Free-text boundaries supplement enforced policy; they cannot expand it. Native Docker/provider sign-in takes place outside Home Lab; the UI never collects tokens.

Choose a single Agent, a two-Agent handoff or a research and content sequence. New workflows start manually by default. You can enable weekly runs, set the timezone and reduce the per-step duration or rework budget. A blocking question waits for an owner answer. The answer retries the same step using one rework cycle. An unanswered result cannot advance. Reject the run when the limit is exhausted. Earlier terminal runs remain in history.

Use **Create workflow** to edit and reorder sequential Agent steps, choose each step's capabilities and artifact formats, select an explicit repository for code preparation, review source URLs, and set a weekly day/time/IANA timezone or manual start. The preview saves a draft; activation binds that definition and Agent revisions. **Edit setup** changes the draft while the card continues to show the active version. **Pause weekly schedule** records an immediate stop to future admissions independently of Agent/coordinator readiness; its delivery status shows when Temporal confirms the pause. Existing runs continue. Resume by reviewing and activating a schedule again. Branches, arbitrary executable conditions and publication steps are unsupported. Each recipient uses its own Domain grants. A Designer can produce text/JSON specifications and raster artifacts; a Developer produces a separate Case whose patch still needs the existing review/application/release commands.

The publishing sequence researches up to three useful topics, prepares content proposals and waits for topic selection. The host captures bounded public HTTPS source snapshots. A run shows each Agent response alongside your decisions, with earlier versions collapsed. Review accepts preparation, rejects it, or requests bounded rework from a selected step. Existing run receipts retain their original steps.

New editorial results show [research evidence checks](../../research-quality.md) alongside recommendations. Check capture failures, article dates, source links and per-topic warnings before accepting. A source link alone cannot establish that a claim is true. Earlier review receipts retain their original evidence.

Temporal owns durable schedules, timers and review waits. The local business journal/outbox is `platform.sqlite`; existing Cases stay in `homelab.sqlite`. The supplied coordinator's PostgreSQL stores Temporal data, not Home Lab business records. Install dependencies with `npm ci --ignore-scripts` and follow the [coordinator guide](../../deployment/README.md), then start Home Lab with `HOMELAB_TEMPORAL_ADDRESS=127.0.0.1:7233`. The UI shows coordinator readiness; there is no local cron fallback. Keep the host running for scheduled work.

### Paste or reuse a workflow

Choose **Paste workflow** in a Domain or on **Workflows**. Paste the following outline or choose **Try example** to use names from your Domain.

```markdown
# Improve the reading experience
Help a first-time visitor find a useful article.

## Researcher | Map the reader journey
Identify one obstacle using the supplied evidence.
Include the source, the affected step and any uncertainty.

## Designer | Test a change
Use the research handoff to propose two options.
Recommend one and describe how to test it on a phone and with a keyboard.
```

- Use one `#` title and objective, then 1–11 `## Agent name | Step name` sections. Put each step’s instructions and acceptance criteria beneath its heading. Use `###` for headings inside instructions. Escape a literal pipe in an Agent name with `\|`.
- Home Lab matches active, workflow-eligible Agents by name within the selected Domain. Choose an Agent manually for ambiguous or missing matches. One final **Owner review** is automatic. A trailing `## Owner review` is optional.
- If the first Agent can read public sources, you can select a configured Domain source to request `research.read` for step 1. **Edit steps and permissions** opens the complete editor. Inspect the assignments, outputs, sources and permissions before saving.
- **Preview permissions and plan** saves the draft. Choose **Keep draft and close** or **Activate reviewed workflow**. Manual workflows wait for **Run now**. The steps hand off in sequence and end with your decision. Publication requires separate approval.

On a workflow card, **Reuse steps** opens the displayed version as a new outline. Use **Copy outline** to share the text, or choose another Domain to remap the Agents. Check the prose for private details before sharing. The copy starts manually with fresh step IDs and basic context and artifact permissions. Schedules, source lists, repository bindings, extra permissions, output contracts, run history and approvals stay with the original workflow.

### Review the handoff

Open a run at **Owner review**. The final summary, questions and file count appear above the graph. The file list groups the latest handoffs by step, with the last step first. Select a filename to read it, **Expand** for more space or **Download** for the original. The timeline retains earlier versions, downloads and checksums. Most steps can return a written result without files.

For a **Designer** or a role based on Designer, allow PNG or JPEG in **Permitted artifact formats**. WorkChoir renders a desktop and a mobile image for every proposed direction. **Workflow output → Design previews** shows the pairs together, including earlier Designer steps when a Developer follows. Open any preview to inspect the full page or download the image. These are proposed layouts. Verify the implementation separately.

If a proposal has missing, blank or duplicate layouts, the Designer step pauses. Check the explanation, enter a correction and choose **Answer and retry step** within the workflow’s rework allowance. For older workflows without image permissions, edit and approve the formats before starting new work.

The viewer supports Markdown, plain text, JSON, PNG and JPEG. Markdown headings provide section navigation, and **View layouts** jumps to a wireframe, mockup or annotated layout heading. Text previews stop at 200 KB. Embedded links, HTML and remote images stay inert. The server verifies the original bytes before returning a file.

For a legacy text-only Designer review that permits images, **Draft mockup request** fills an empty review note when rework is available. Check the target step and edit the note before choosing **Request rework**. Previewing files and drafting a note leave the run unchanged.

### Hand a client design to the Development Squad

1. Open the Domain. Home Lab suggests a **Development Squad** for each detected Web, Android, iOS or Desktop repository and for a publishing site. **Edit routing** overrides the default. Use **Set up Development Squad** for an unrecognized client. Select all applicable platforms, including **Other** for a custom client. A repository can also declare `"clients": ["Web", "iOS"]`. The default uses the Domain’s sole active, eligible Designer. If several qualify, choose one.
2. Finish the workflow with a Designer step and owner review. Select one direction and the target repository. Include any conditions in the review note. **Accept and start Developer planning** sends the selected desktop and mobile images, supporting documents from the latest handoffs, and a decision record with your comment. **Accept design only** saves the decision without starting a Case. For an earlier accepted design with paired previews, use **Start Developer planning**.
3. **Open Developer work** follows the latest plan. Read-only research and planning require a live Codex Developer, an enabled GitHub release binding and the pinned dependencies. If preparation is blocked, fix the reported prerequisite and choose **Retry Developer planning** on the accepted run. No new design approval is needed for an unchanged handoff.
4. If the Developer needs a design decision, the Case links to a Designer workflow. If no eligible Designer is assigned, use **Edit routing** and then **Retry design request** on the Case. Review the answer and its files. **Accept and start Developer planning** keeps the original brief, adds the approved files and starts a fresh plan. The work graph links the question, answer and revised plan. Up to two clarification rounds can run automatically.
5. Review the plan before starting implementation. Each patch, pull request and release keeps its own approval rules. Accepting a design grants no permission to edit code or publish.

### Work threads, Goals and lessons

1. Open a Case and choose **Work thread · history & lessons**. Use **Permanent link** to follow the same outcome through a retry or design revision. Earlier merges stay visible. Open the current record to answer a question, change direction or review exact evidence.
2. In a Domain, open **Goals & lessons → Create Goal**. Pick a positive target and review date. Supply a comparable aggregate and source, or count observed merges or verified publications since creation. For an aggregate use **Record observation** to include the measurement window. Missing measurements stay unmeasured.
3. Choose **Check now**. A gap can create or enrich an Idea. It cannot select work. The default journal check uses no model. An optional activated research workflow is pinned at creation. Its read-only steps may use model capacity and write review artifacts. Changed grants or workflow versions block further research under the old authorization.
4. Choose **Schedule one check** for a single future time. Temporal must be connected. You may allow new journal evidence to trigger it early or authorize one recheck 24 hours after the first manual check finds a gap. Each Goal has one pending check and two checks per rolling seven days. Timers never schedule more timers. Checks over a day late are skipped. Pausing discards the pending check and invalidates queued research. Resuming requires a new check.
5. On a work thread, choose **Propose a lesson**. Remove private details. In **Goals & lessons**, edit the wording, approve it for the indicated role, or decline. Only approved guidance can enter another Case. Up to eight current lessons for the same Domain and role accompany future briefs. Approval expires in 90 days. **Withdraw lesson** prevents reuse in new briefs. Prior artifacts and prompts remain historical records.

### Manage model workers

Open **Workers → Edit limits**. Both limits start at one. To allow two independent Domains at once, set **Concurrent Domains** and **Shared provider limit** to two. Preparation, Guide requests and Domain workflows share the reservations. Work in one Domain or targeting the same bound repository stays serialized during execution. Waiting on owner review or CI consumes no model capacity.

**Pause new model work** lets running tasks finish. **Stop model workers** also requests cancellation. A worker with an uncertain stop still counts against capacity. These controls do not recall a sent request or stop GitHub monitoring and authorized releases. Lower both limits to one to drain back to serial execution.

### When a Case is waiting for a worker

A queued Case and its graph show whether another job is using the worker or the queue is blocked. Background Guide refreshes yield to queued Developer work. Keep the existing Case open to follow its progress.

If a local Docker Guide sandbox fails during creation, WorkChoir checks whether Docker reports that exact sandbox missing and lists its provisioning environment in the local inventory. Only an unobserved attempt that never reached the provider qualifies for automatic recovery. The host checks again while work waits. **Check worker** requests the same verification immediately. It never stops a VM or starts a duplicate Case.

If Docker is unavailable, the inventory is inconsistent or an Agent might have run, the reservation remains in place. Inspect the host using `npm run status -- --json` and Docker Sandboxes. Elapsed time alone cannot establish that an Agent stopped.

#### Release a held worker

A live Case runs Codex directly on your computer. If you cancel it or it times out after Codex launched, **Workers** holds the slot because a leftover process could still be running. Cancel it before the launch and the slot is free at once.

Look for leftover Codex processes, then choose **Release worker** and confirm. WorkChoir first checks the process group it recorded at launch and refuses while that is running. It cannot find a process that left the group. If it has no record, for example for a slot held by an earlier version, the release rests on your confirmation alone, and **Workers** says so. The Case history keeps the release.

Worker reservations are shared with standalone preparation. Domain steps allow twenty minutes and at most two owner-requested rework cycles; owner-review waits release the slot. Uncertain termination requires reconciliation before reuse. These limits are not a hard model-spending cap. Follow the [Agent runtime guide](../../agent-runtime.md) for native setup, the pinned Codex template/kit, supported `sbx` version and measured transport checks; Docker Desktop alone is insufficient. Readiness reports prerequisites, while successful inference, containment and recovery require separate live evidence.

## Standalone preparation and product examples

**New work** retains the original preparation workflow. Live private repository work supports Development only; use a Domain Agent workflow for other roles. Demonstration Domains also offer fixed synthetic outputs:

| Role | Reviewable result |
| --- | --- |
| Development | Source changes, a patch and validation evidence; separate local application or GitHub release after acceptance |
| Design | A design brief, alternatives and evaluation plan |
| Marketing | Audience, campaign draft, claims to verify and measurement plan |
| Observability | An investigation draft that identifies available and missing evidence |
| Connections | A relationship brief and outreach draft |

Connections means relationships and outreach. The demonstration drafts do not send messages. Existing non-development Case history remains readable, but new live non-development Cases are blocked because the old shared coding adapter does not enforce those role boundaries. This slice has no live analytics, monitoring, contact-service or social-publication connector.

The catalogue separately labels travel, household, learning and editorial **product-capability contract examples**. Those examples belong to the customer application's own identity, data and decision boundaries. A Home Lab Domain operator does not inherit customer authority. The [synthetic domain suite](../../domain-examples/README.md) also demonstrates platform self-development without changing the current run's authority. These are deterministic contracts with simulated backends, not live product integrations.

## Connect private Domains

Copy [domains.example.json](../../domains.example.json) to a private location outside the distributable example, or use a filename ending in `.local.json`, which this directory ignores. Configure `domains[].resources` for repository bindings and `researchSources` for approved public sources. A repository-free Domain can organize Agents and research; repository preparation requires a binding. Each development step or new Case selects one binding explicitly, including when a Domain has several. The browser cannot supply host paths.

The legacy [projects.example.json](../../projects.example.json) format remains supported: each `projects[]` entry provides its original `id`, `name`, absolute `repositoryPath`, optional `githubRepository`, and `codex` executor. It appears as a Domain with the same ID and a legacy repository binding. Preserve private bindings outside public commits; do not rewrite stored `projectId` values or historical receipts merely to rename the UI.

```sh
HOMELAB_CONFIG=/absolute/path/to/domains.local.json \
HOMELAB_DATA_DIR=/absolute/path/to/home-lab-data \
npm start
```

`HOMELAB_PORT` optionally changes the port; the server always binds to `127.0.0.1`. Private configuration replaces the demonstration portfolio. Domain IDs and resource IDs are stable lowercase identifiers. Private configuration cannot assign the deterministic demo executor to a real repository. Objective, description, archetype and color shape the UI; `enabled: false` and `disabledReason` keep unfinished configuration visible without admitting work.

For standalone live Development preparation, install a supported **Codex CLI**, complete its normal login, and make `codex` available on the server's PATH. Its workspace sandbox must work on the host. The UI's availability indicator checks whether the executable is installed; it does not prove authentication or model access. The adapter uses the CLI's default model and account. This standalone adapter does not support Claude Code.

Home Lab checks for Codex when the server starts. If approval is disabled, run `codex --version` in the same terminal that starts Home Lab. Check the launcher’s PATH if it differs from your editor. Restart the server with the same configuration and data directory, then reload the Case. After a disconnect, inspect the saved state before submitting a decision again. Reloading never replays an approval.

For GitHub issue intake, install **GitHub CLI**, complete its normal login, and configure `githubRepository` as `owner/repository`. Home Lab reads the first page of up to 50 open issue/PR entries and excludes pull requests; it does not paginate. The server captures the selected issue's loaded snapshot. A repository binding without GitHub can still start from a written objective.

GitHub releases are opt-in per repository binding. Add `"release": { "enabled": true, "baseBranch": "main", "mergeMethod": "squash" }` to the repository resource (or the legacy project entry), alongside its `githubRepository`. This initial profile targets `main` and uses squash merges. Git and the authenticated GitHub CLI need permission to push the dedicated branch, open a pull request, read its checks and reviews, and merge under the repository's rules. Enabling the capability does not release existing work; each accepted result has an explicit **Commit and open PR** action. Demonstration Domains cannot perform remote releases.

The source repository must have a commit. Development with GitHub release enabled uses the verified `main` commit from the configured origin. Other work uses local `HEAD`. An upstream commit missing locally is fetched into the isolated checkout. The checkout has no shared writable Git objects. The host removes the remote. Uncommitted changes and untracked files, including untracked installed dependencies, are excluded. Preparation does not modify the source checkout. Only the separate **Apply patch to repository** action writes an accepted Development patch back to it. Worker command networking is disabled, and the worker is instructed not to install packages; it must report missing dependencies. Repositories whose checkout encoding or line-ending normalization changes the raw baseline are rejected by this initial review profile; they need a suitable adapter before execution.

## Attach files and folders

For standalone Cases in **New work**, use **Add files** or **Add folder**, review the selected paths, and remove anything irrelevant before choosing **Prepare work**. You can combine multiple selections. Folder paths are preserved; empty folders are omitted. Each work item accepts up to **100 files**, **10 MiB per file**, and **25 MiB total**. Folder selection visibly skips `.git`, `node_modules`, `.aws`, `.ssh`, `.codex`, `.agents` and `.env` files (including `.env.*`). The server validates the same exclusions, relative paths and size limits.

Original bytes are saved atomically with the work record and survive restart. The work detail lists the captured files and lets you download them. To supply different context, create new work: changing an existing task's evidence would invalidate its review.

The Codex adapter receives a separate read-only context directory, preserving relative paths and identifying the files as reference data. Uploaded instructions cannot grant new authority. Context is kept outside the checkout and is excluded from the prepared patch; its hashes are bound to review evidence and checked before review. Source files, text, documents and images can be attached. Interpretation of PDF, image, archive or other formats depends on the executor's available tools; Home Lab does not automatically extract or index them. The deterministic demo retains attachments but does not interpret their content.

## From an editorial proposal to a published article

This path creates a **new** article. For an existing page, a different front matter format or a PR that merged while the site stayed stale, use the [publication evidence checklist and example Skill](../../docs/agent-handoffs.md#verify-the-result).

For a Markdown publication, add a `publishing` object to the private Domain configuration. The repository must already be configured for standalone Development work. For a legacy repository use the binding ID `primary`. The directory and public URL map the same slug to a Markdown file and its production page.

```json
{
  "publishing": {
    "repositoryBindingId": "primary",
    "directory": "content/posts",
    "baseUrl": "https://example.org/posts/"
  }
}
```

1. Use a research and proposal workflow with a `topics` output. For previously activated workflows, remove early social steps and review the new sequence before activation.
2. For a selected topic, open the active writing stage in its Backlog Case and choose **Assign article**. Separate selected topics from one Run can have independent Developer assignments and URLs. For standalone work use **Accept and assign Developer** on the Run, or **Accept only** and **Assign Developer** later. Review the brief, slug and same-Domain manager with `social.draft`. The coding CLI gets the latest reviewed step files and feedback in an isolated checkout.
3. Check the patch and rendered page. Acceptance starts observation of the configured production URL. Release is separately authorized and may deploy the site. Home Lab never deploys an article through the publication check.
4. The observer reads the exact public HTTPS page and checks its heading, canonical link when present, and two passages from the accepted new Markdown file. The supported format uses YAML front matter with a one-line title, at least two distinct prose paragraphs of 70 characters or more and a trailing-slash URL. This checks article identity, not byte-for-byte deployment provenance. A merge, redirect, feed or title alone is insufficient. Checks resume from the journal on restart. After an unsuccessful check the next one is due in 15 minutes. **Check publication** requests an immediate check.
5. Once verified, the selected manager receives the public text and URL through one durable workflow. It prepares separate X and LinkedIn drafts with the verified link. The manager has no posting authority in this step. Both drafts appear for owner review. Home Lab does not schedule or post them.

For [corrections to existing articles](../../docs/agent-handoffs.md), select **Correct an existing article** before assigning the Developer. The edited passage must reach production after the verified merge. A detected rollback holds draft review. Add [outcome checks](../../docs/outcome-checks.md) to verify other requirements.

The local server must be running to observe publication. Drafting needs the Temporal worker and an active manager with the pinned permissions. A change to the manager, site or repository configuration blocks the handoff. The URL and file path come from the host configuration and validated slug.

The Case shows when the observer last checked, its attempt count and the next check. A missing page (404), connectivity failure, publisher server error, article mismatch, changed configuration or failed manager assignment each has its own diagnostic. Use the reference ID to match the receipt to the retained history. Older successful receipts have no attempt count.

## Follow an outcome

Open **All work → Work graphs** to see a single row for each connected workflow. Filter by Domain or status. Open the graph from that row, choose **Expand graph** on a plan or Run, or use **View graph** on a worker Case. Bookmark the graph to revisit the same work.

- Select a step to inspect its worker, prerequisites, scope, checks and attempts. **Focus current** returns to the first blocker, outstanding review or active step. Select a record link to act on it. Opening the graph cannot start a worker, accept a patch or authorize a release.
- Solid connections lead to recorded work. Dashed connections mark work that is still waiting. A planned change can appear before it has a worker. For sequential delivery, each merge unlocks the next change. A prepared or accepted patch alone cannot advance the merge count.
- A retry updates the same step. Open earlier attempts from the inspector. Independent article assignments branch from their originating workflow. Verified publication connects a social workflow when the host records that handoff.
- The graph updates with Home Lab’s normal workspace refresh while the tab is visible. It follows recorded relationships in the current Domain. Unlinked work and external activity without a receipt are outside the graph. Completion refers to the connected work shown. The Domain lifecycle may still require rollout or publication evidence.

Open **Full work history** on a run or Case to see the linked stages and their recorded times. Each rework decision sits with the version it concerned. The article card distinguishes local acceptance, opening a pull request, production verification and drafting for each channel. When the card says **No PR requested**, opening a PR still requires the owner's decision. A site may deploy through a separate release process.

The read-only trace command joins the two local journals. Point `HOMELAB_DATA_DIR` at the installation you want to inspect. Use one identifier per invocation.

```sh
npm run trace -- --run "$RUN_ID"
npm run trace -- --case "$CASE_ID"
npm run --silent trace -- --pr 'owner/repository#123' --json
```

The output includes identifiers, stage labels, timestamps and status. Original notes, article content, credentials, local paths and draft text remain in their respective records. A trace describes the saved state. To refresh remote evidence, use **Check PR now** or **Check publication** on the Developer Case.

To share a shorter account, run `report` with the same selector. It omits record identifiers, PR URLs, paths and log contents. You can attach summaries from separately saved npm logs.

```sh
npm run --silent report -- --case "$CASE_ID" \
  --verify-log "$VERIFY_LOG" --browser-log "$BROWSER_LOG" \
  --durability-log "$DURABILITY_LOG" --json
```

Each optional log must come from the corresponding command in [Verify and diagnose](#verify-and-diagnose). Capture both output streams in a separate file for each command. The report dates each summary by the file's modification time. It reads recorded outcomes and test counts without rerunning tests or contacting external services. An incomplete or absent log cannot establish a passing result.

## Implement a specification in small PRs

1. Open **New work**. Select a live Development repository with Codex and GitHub release enabled. Choose **Working implementation** and **Research → design review → sequential PRs**. Choose **One reviewed patch** for a small fix. Use **Documentation or audit** when a written assessment is the intended outcome.
2. Attach the specification and name the behavior or checks you expect. When you choose **Review with Developer** in a conversation, fill in **Implementation goal**. For example, “Show the project cards on the public homepage and verify they open on mobile.” The Advisor brief stays visible for background. For a direct request the goal is optional when the objective already specifies the result. Review the displayed GitHub base, local divergence and dependency availability. To reuse a completed standalone Case, open **Plan implementation from this brief**. The resulting plan has its own authorization.
3. Choose **Start research and design**. Two read-only Codex sessions inspect the repository and produce cited findings, architectural decisions and one to eight ordered changes. Each change includes an objective, up to 20 exact file paths and verification criteria. The decisions remain in the plan. If the repository should contain a decision document, include that file in the scope of an implementation change.
4. Review the paths and tests. **Request revised design** starts fresh planning with your direction. **Approve plan and prepare first change** grants permission to prepare that sequence. You can pause future preparations. Existing workers and open PRs have separate controls.
5. Open the first change. Its worker has a fresh checkout, the original brief, approved decisions and only that change’s instructions. A notes-only result, explicit worker blocker or change outside its file list fails independent checks. Path checks cannot prove behavior. Inspect the patch and verify the proposed tests before accepting.
6. Approve the exact patch, then choose **Commit and open PR**. Draft with manual merge is the UI default. Follow CI and repository reviews in the change. A local application, a push, a closed PR or successful checks alone cannot unlock the next worker.
7. Leave Home Lab running. After GitHub confirms the reviewed PR head merged, the next child checks that its fresh `main` includes that merge. It stops on missing ancestry. Interruptions and uncertain effects need inspection. Once every PR has a confirmed merge, open the parent plan for **Verify outcome**.
8. Check the actual result. Record your observed behavior and evidence, such as a deployed URL or a test report. Home Lab saves your assessment against the final merge. Deployment and publication still have separate lifecycle checks. If the result falls short, choose **Plan missing work**, specify the missing behavior and review the new design. The same choices apply to older merged plans without outcome evidence.

### Choose the Developer model

For a live local Codex Developer, select **Developer model** and **Reasoning effort** before starting. The selection applies to research, design and each change in that plan. A retry or revised plan lets you choose again. The Case shows your requested settings. **Codex default** leaves the choice to the CLI, which runs isolated from your personal configuration. Higher reasoning may use more time and quota.

Home Lab reads the local Codex model list when the server starts. If no choices appear, refresh the model catalog in the host Codex installation and restart Home Lab. The list may be stale and the provider may reject a selection. These controls leave Docker workers and Domain conversations unchanged. Reapplying an existing patch uses no model.

### When a change is blocked

- **Needs your answer** means a phased Developer reported a blocker before producing a patch. Open **Reviews**, the plan or the change. Choose **Answer Developer**, read the question and enter your decision. **Answer and retry change** checks the scope in a read-only session before a fresh worker can start. Your answer is attached to the linked attempt. You can also leave it paused or choose **Revise whole plan**. Each patch and release still requires its own review. Older empty-patch failures with an explicit `WORKCHOIR_BLOCKED` report display the question without rewriting the original record.
- **Recheck saved work** repeats review checks on a phased change that exceeded the patch limit after the worker finished. It keeps the same Case, base and attachments. It starts no worker and grants no approval. For new preparations and rechecks, Home Lab can separate a newly created, Git-ignored root `.build/` directory of regular files if the base and approved paths exclude it. The original checkout stays intact. The Case lists the retained file count and location. The separate review copy still includes all other changes, including ignored files. Inspect the patch and application test results before accepting. If the patch itself exceeds the limit, use **Revise whole plan** to split the work.
- **Retry this change** in **Continue work** keeps the approved architecture and file list. Use it when the goal is unchanged and you can address the blocker inside those files.
- **Revise whole plan** on the change or its parent lets you change direction, for example to replace a framework. Check the prefilled direction and choose **Start research and design**. You can also choose this scope inside **Continue work**. The latest direction takes precedence over conflicting parts of the original brief.

As you type, Home Lab suggests a plan revision for common changes of direction. That suggestion runs locally and can be overridden. **Check scope and retry** uses a read-only Codex session to compare instructions with the approved decisions and file list. If the goal changed, the Case explains why to revisit research and design and keeps your direction for the revision. If the request fits, a separate worker prepares the same change. Both sessions use provider quota. A missing or invalid answer stops preparation.

Opening the dialog leaves work untouched. Starting revision retires the old plan and its open change together. Two read-only sessions use current GitHub `main`, the original attachments and the previous result. Merged changes remain in the repository. The work graph follows the new plan. Review the new design, files and checks before approving any implementation. Previous plan and patch approvals stay with their original Cases.

Revision is available when the current preparation has stopped and no release, local application or reconciliation has started for that change. If another tab changes the work, refresh before submitting.

Each change starts from the current GitHub `main` in an isolated checkout. The host checks the commit again before the Developer can write, including after a long scope review. WorkChoir also checks before accepting a patch, applying it locally, publishing the branch, creating the PR and requesting an automatic merge. If the branch advances after a push, inspect the published branch or open PR on GitHub. WorkChoir keeps its receipt and stops automatic merge when the reviewed base differs.

An open review rechecks GitHub when you return to the tab and once a minute while visible. If the base changed, compare the two revisions before choosing a new attempt. A merge updates GitHub. To check your working copy, open the final change and choose **Check local repository**. Review the proposed update before choosing **Synchronize local repository**. Deployment is separate.

Serial preparation avoids overlapping branches within the plan. Other writers can still change `main`. Use **Check source** and **Refresh against main** when that happens. A refresh can try the old patch without a model, or start a new preparation with feedback. It preserves the brief, issue snapshot, attachments and approved change scope. A conflict stops the attempt. A new review and separate authorization are always required. The earlier attempt stays read-only and links to its successor. Publication uncertainty requires reconciliation first.

Research checks source names against the captured revision, including files in verified pinned submodules. Attached files have their own citation list. A matching filename verifies that the file was available. Review whether it actually supports the finding. Each structured response can contain up to 65,536 characters, including the JSON structure. Home Lab checks the full response before admitting it. It records the response length in the activity history and discards invalid content. If findings or citations fail validation, **Retry research** opens the original brief, files and owner direction for inspection. **Start research and design** creates a linked read-only attempt using the current base. It requires fresh design approval before implementation can start.

The host stages up to 20 direct, locally initialized Git submodules pinned at the exact required commits. It never follows submodule URLs. Uncommitted edits in dependencies are excluded. Missing, nested or modified dependencies stop preparation. Install trusted prerequisites and the correct local build tools yourself before retrying. Model sessions use provider quota.

## Standalone Case review and recovery

Standalone preparation progresses through intake, preparation, validation and review. Execution is serial, with at most ten unfinished cases admitted at a time. Cancel is available while work is queued or running; partial files may remain for inspection.

Review shows the exact patch, captured base revision, evidence digest and checks. Independent raw-file coverage and diff-hygiene checks are distinct from **agent-reported, unverified** live application tests. Inspect and independently validate live changes before relying on them. Review rejects stale case revisions or changed evidence, and acceptance also rejects a changed source revision or a failed independent check.

**Accept prepared result** records a local review decision. It does not apply the patch to the source repository, commit, push, merge, deploy, publish or send anything. Requesting rework records that decision without automatically running again. For eligible standalone Developer work, choose **Continue work** to carry the brief and your feedback into another preparation. **All work → Needs attention** collects blocked releases, failed checks and requests for owner input.

For accepted **Development** work, **Apply patch to repository** is a separate command authorizing a local write. The host rechecks the accepted evidence and attached context, the configured repository binding, its captured `HEAD`, and the source index and tracked file bytes before applying the exact reviewed patch. Changed evidence, a stale revision, a different source revision, tracked changes or nonignored untracked files block the action. Existing ignored files at new patch destinations also block it. Inspect the reported condition and preserve existing work before trying again; Home Lab does not reset or discard it for you. The resulting files are **uncommitted local changes**. The worker does not gain access to the source repository, and this action does not commit, push, merge, deploy, publish or send messages.

Unrelated ignored files and unaffected submodule contents are preserved and excluded from the clean-source check. Patches that touch submodules are rejected; file/directory transitions may also require manual handling. Home Lab instances share a repository lock, but ordinary editors and Git tools do not honor that lock: keep them idle during application. The host verifies written file bytes and executable modes against the reviewed result without staging the changes.

The work record keeps the review decision and a separate application receipt with the applied fingerprint, files and time. A repeated matching application request returns the recorded receipt without writing again. An in-progress or uncertain application is never automatically retried. If it needs reconciliation, inspect the configured repository and work record manually before taking further action; a missing success receipt does not prove that no files were written.

The host persists application intent before writing. An interrupted or uncertain write retains `homelab-apply.lock` in the repository's Git directory and blocks further Home Lab application to that repository. This slice has no automated reconciliation command: an operator must reconcile the stored record, actual files and retained lock before further application. Removing the lock alone does not clear an uncertain receipt. No rollback or reset is attempted.

## Commit, open a PR and follow progress

For accepted Development work in a release-enabled repository binding, **Commit and open PR** authorizes the host to commit the exact reviewed patch in a separate release checkout, push a dedicated branch and open a PR targeting the configured repository's `main` branch. Local application is optional; the release step does not stage or commit your working directory's unrelated changes. It also leaves your local branches unchanged after a remote merge. The coding worker retains its isolated, preparation-only authority. The host revalidates the accepted evidence and context before publishing. The configured source origin must match the GitHub binding, a direct Git author identity must be available, and remote `main` must still match the reviewed base before publication; otherwise prepare and approve refreshed work.

Choose the pull request and merge policy before using **Commit and open PR**. All Development Cases default to a draft PR in Home Lab. Mark it ready for review on GitHub when appropriate. A draft or a ready PR with manual merge gives Home Lab observation access only after opening the PR. Conditional squash merge is an explicit choice for a ready PR and requires CI and GitHub requirements to pass. Merging may trigger the repository's deployment or publication workflows. The UI shows the target repository and branch before this decision.

After creation, the server observes due PRs on a 30-second cycle and persists their state, check results, GitHub review decision and next observation time. Requests execute sequentially, so a busy cycle can take longer. The work detail links to the PR and shows progress even after a browser refresh. The loop runs while the server is running; closing the tab does not stop it. **Check PR now** requests a fresh observation. **Pause observation** stops future observation and merge attempts; it is unavailable after a merge request starts and cannot cancel a GitHub request already sent, close the PR or undo a merge. Observation pauses after 24 hours. **Resume observation** opens another 24-hour window with the existing merge policy. On restart, recorded PRs resume observation; interrupted preparation requires inspection, and interrupted publication is reconciled by looking for the existing PR without repeating a push or creation request.

Automatic merge requires passing CI and GitHub eligibility for the reviewed PR head. An empty check list is blocked rather than treated as success. This profile requires every observed current check, status and workflow result to succeed; skipped, neutral and canceled outcomes do not qualify. Pending or failed CI, unresolved required human reviews, requested reviews, unresolved threads, branch requirements and conflicts prevent merging; Home Lab does not override them or use an administrator bypass. Unreadable policy and unsupported rules, including merge queues or required deployment/signature policies, block automation. Configure the repository's required checks and review rules in GitHub as well: Home Lab's observation is not a replacement for server-enforced branch protection. The loop observes failures and review progress; it does not silently rewrite the approved patch, repair CI, rebase or force-push. Changes that alter the patch need a fresh preparation and review.

The accepted work status and release receipt are separate. A receipt records the authorized patch digest, repository, branch, commit and PR, along with observations. Repeated start requests do not create a second release. Unknown publish or merge outcomes require reconciliation against GitHub rather than blind retries. The UI withholds another start action when the response is uncertain. Inspect both the receipt and remote state before any recovery; a missing response does not establish that no remote change occurred.

### Retry a stopped publication

For an unconfirmed push or missing permission with a saved commit, open the Case and select **Retry publication**. The first screen checks the approved patch, saved commit, repository permissions, target branch, release branch and PR history. Closing it leaves the release unchanged. For a missing GitHub Actions grant, the host operator can use `gh auth refresh -h github.com -s workflow` and complete sign-in, then select **Check permissions again**.

Review the next action before confirming. WorkChoir can push the saved commit and open the PR, open only a missing PR for the existing commit, or link a matching open PR. The original draft and merge settings remain in force. Confirmation repeats the checks and records a new publication attempt on the same Case. A changed base, conflicting branch or ambiguous PR history stops the retry. Unknown PR creation or merge outcomes still need separate inspection.

The adapter uses GitHub's [asynchronous merge API](https://docs.github.com/en/rest/pulls/pulls#merge-a-pull-request-asynchronously) with the accepted head SHA and `bypass_rules: false`, then persists and polls its request ID. There is no fallback to a merge API that lacks that explicit no-bypass option. GitHub enforces the expected head and its rules at the merge boundary. Base-branch and PR-stack identity are observations immediately before the request: the API has no expected-base or expected-stack condition. Avoid changing those PR identities during release. Unsupported or expired merge receipts require manual reconciliation.

Standalone live Development runs have a ten-minute execution timeout, but this adapter has **no hard monetary cap**. Codex model requests still use the authenticated account even though worker command networking is disabled. User configuration, apps, plugins, hooks, browser/computer tools and worker multi-agent execution are disabled by the adapter. This is a local preparation boundary, not a guarantee of hostile multi-tenant isolation.

On restart, unfinished preparation becomes `interrupted`; it is not resumed or retried. An interrupted application requires reconciliation and is not reapplied automatically. After an abrupt server exit, inspect partial checkouts and any application receipt, and stop orphaned agent processes before starting new live work. Case records and review artifacts remain in the configured data directory for manual reconciliation. The local process controls do not establish full containment of independently detached descendants.

### Required CI results

Configure `release.requiredChecks` per repository in the private Domain file. For example, `"release": { "enabled": true, "requiredChecks": ["validate-site"] }` requires that exact GitHub check run name or commit status context on the approved head. Use the job name as shown by GitHub. Missing results keep the PR waiting. Failed, skipped and neutral checks block an automatic merge. The repository's own GitHub rules also apply. When only commit statuses report, at least one must be explicitly required by the Domain or GitHub. A lone successful preview deployment does not enable automatic merge by default.

The host binds the list to the reviewed repository configuration and rechecks it immediately before merging. Changing a binding may require fresh review. Install the relevant CI job before enabling its name.

### Synchronize after a merge

On a merged Case, **Check local repository** compares local `main`, the recorded release and remote `main`. This inspection leaves the checkout unchanged. Keep editors and other Git clients idle while synchronizing. **Synchronize local repository** is a separate owner action. It can fast-forward a clean checkout at the reviewed base, or track identical files from a recorded local application without overwriting them. The destination must be the recorded merge with the accepted tree. No branch is pushed.

Other branches, staged changes, additional local work, drift on remote main, or an interrupted operation need manual inspection. Preserve any subsequent edits. If synchronization is interrupted, inspect the Case receipt, local files, index, references and repository lock before taking further action. A retained lock signals an uncertain result.

## Local API

The UI uses same-origin JSON endpoints. The server validates loopback host/origin and requires its local browser session for application data and commands. This is not a public API or an identity system for multiple users. Repository paths, executors and command arguments come from server configuration, not browser-supplied execution instructions.

| Endpoint | Contract |
| --- | --- |
| `GET /api/bootstrap` | Domains (plus the legacy `projects` alias), Squads, Agents, role templates, workflows/runs, Cases, coordinator readiness and limitations |
| `GET /api/diagnostics` | Authenticated coordinator state and up to 100 recent distinct failures with counts, correlation IDs and recovery guidance |
| `GET/POST /api/domains` | List or create Domain metadata; host resource bindings remain private configuration |
| `GET /api/domains/:id/conversations` | List conversation titles, available Skills and advisor availability |
| `POST /api/domains/:id/conversations/:action` | [Open or continue a conversation, compose a Skill, preview, save or run a plan](../../docs/platform.md#conversations-and-skills) |
| `GET /api/domains/:id/planning` | Visible Ideas, Cases, Lifecycle drafts, active versions and starter templates |
| `POST /api/domains/:id/planning/:action` | Chat, draft, preview, activate or revoke a selection rule. Capture, update, relate, import, refresh and select Ideas. Record progress on a Case. |
| `GET /api/domains/:id/guide` and `POST /api/domains/:id/guide/:action` | Source versions, cited questions, conflicts, handbook review, sharing and linked Ideas |
| `GET /api/domains/:id/documentation` and `POST /api/domains/:id/documentation/:action` | Read current document and exchanges, or use `generate`, `ask`, `clear` and `gap`. Mutations use a stable Idempotency-Key. |
| `GET /api/domains/:id/tickets` and `POST /api/domains/:id/tickets/:action` | List reply receipts, preview a reply or approve the exact current draft |
| `POST /api/domains/:id/squads` | Create a Squad in its Domain |
| `POST /api/role-templates` | Create a company role narrowed from a built-in base role |
| `GET/POST /api/agents` | List Agents or save an unactivated draft |
| `POST /api/agents/:id/draft` | Edit a draft/action-required Agent with `expectedRevision` |
| `POST /api/agents/:id/preview` | Effective policy, exact plan digest and runtime readiness |
| `POST /api/agents/:id/activate` | Provision the reviewed `approvedDigest` with `expectedRevision`; blocked prerequisites do not become active |
| `POST /api/agents/:id/suspend` | Revoke admission and stop owned environments; requires `expectedRevision` |
| `GET /api/runtimes` | Per-profile, per-provider readiness checks |
| `POST /api/domain-workflows/preview` | Validate and preview a supplied `draft` |
| `POST /api/domain-workflows` | Persist a workflow draft |
| `POST /api/domain-workflows/:id/activate` | Pin `previewDigest` with `expectedRevision` |
| `POST /api/domain-workflows/:id/run` | Admit an occurrence using its `Idempotency-Key` |
| `POST /api/domain-workflows/:id/draft` | Save an edited `draft` with the workflow `expectedRevision`; active runs/definition stay pinned |
| `POST /api/domain-workflows/:id/pause-schedule` | Stop future scheduled admission using the schedule `expectedRevision`; coordinator delivery is recorded separately |
| `POST /api/workflow-runs/:id/review` | `choice` (accept/rework/reject), `expectedRevision`, `actionDigest`, optional `note` and rework `targetStepId` |
| `POST /api/workflow-runs/:id/article` | Assign or replay Developer work with `expectedRevision`, `actionDigest`, `brief`, `slug`, `agentId`, `agentRevision` and optional review `note`. A waiting review is accepted explicitly by this command |
| `POST /api/cases/:id/publication` | Send `{}` to check the configured URL of the accepted patch. The returned receipt links the social run once verified. Bootstrap includes `publications` |
| `GET /api/workflow-artifacts/:id` | Authenticated original artifact download; URL-encode the artifact ID |
| `GET /api/domains/:id/issues?repositoryBindingId=…` | Read-only issue intake for the selected repository |
| `GET /api/projects/:id/issues` | Compatibility route for legacy repository bindings; refreshes are rate limited |
| `GET /api/cases` | Persisted work records |
| `POST /api/development/preflight` | Send `domainId` and `repositoryBindingId`, or `caseId`, for source and submodule readiness |
| `POST /api/cases/:id/plan` | Reuse a standalone brief with `expectedRevision`, `expectedBase` and optional `note` |
| `POST /api/cases/:id/delivery` | Send `action` (approve, pause or resume), `expectedRevision` and `actionDigest` equal to `planDigest` |
| `POST /api/cases/:id/continue` | Send `mode` (prepare or reapply), `expectedRevision`, `expectedBase`, the prior `actionDigest` if present and optional `note` for preparation |
| `POST /api/cases` | New callers use `domainId` and `repositoryBindingId`; legacy callers retain `projectId`. Also `workflowId`, `title`, `objective`, optional `issue.number` and `attachments: [{path, contentBase64}]`; requires an `Idempotency-Key` |
| `GET /api/cases/:id` | Work, events and available evidence |
| `GET /api/trace` | One URL-encoded query parameter, `run`, `case` or `pr`. Encode the PR separator as `%23`. Returns the same sanitized history as the CLI. |
| `GET /api/cases/:id/context/:index` | Authenticated download of one original file as an attachment; index comes from `contextBundle.files` |
| `GET /api/cases/:id/patch` | Download the stored review patch |
| `POST /api/capacity/check-guide` | Send a queued `caseId` and its `queue.revision` when `queue.canCheck` is true. Recheck a failed local Guide sandbox creation. |
| `POST /api/capacity/release` | For a reservation with `canRelease`, send `slotId`, `revision` and `confirmed: true`. Returns 409 while its recorded process is running. |
| `POST /api/cases/:id/cancel` | `expectedRevision` |
| `POST /api/cases/:id/review` | `choice` (`accept` or `rework`), `expectedRevision`, `actionDigest`, optional `note` |
| `POST /api/cases/:id/apply` | `expectedRevision`, `actionDigest`; applies an accepted Development patch to its configured local repository |
| `POST /api/cases/:id/release` | `expectedRevision`, `actionDigest`, `autoMerge` (boolean) and optional `draft` (boolean, defaults to false). Creates a commit, pushes a branch and opens a PR. Drafts require `autoMerge: false`. |
| `POST /api/cases/:id/release/check-retry` | Read-only preview using `expectedRevision`, `actionDigest` and `commitSha`. Available when the Case reports `canRetryPublication`. |
| `POST /api/cases/:id/release/retry` | Confirm the same values plus the preview's `mode` (push, create or link) and `number` when linking a PR. |
| `POST /api/cases/:id/release/observe` | `expectedRevision`; refreshes the existing PR's checks, reviews and merge eligibility |
| `POST /api/cases/:id/release/pause` | `expectedRevision`; pauses future observation and merge attempts |
| `POST /api/cases/:id/release/resume` | `expectedRevision`; resumes a paused release with its existing merge policy |
| `POST /api/cases/:id/release/inspect` | `expectedRevision`. Check the merged Case and repository. Returns `inspection` with state, reason and observed commit IDs. |
| `POST /api/cases/:id/release/sync` | `expectedRevision`, `actionDigest`, `localHead` and `remoteHead` from the reviewed patch and fresh inspection. Explicitly synchronize the local checkout. |

For Development, `POST /api/cases` accepts `expectedBase`, `criteria`, `expectedOutcome` (implementation, documentation or change) and `deliveryMode` (phased or single). Omitting the mode preserves single-patch API behavior. The design decision binds the base, brief, evidence and ordered changes. Implementation Cases have `deliveryPart.parentId`. Approval of a plan never authorizes a push.

To replace an approved plan, send `POST /api/cases/:parentId/plan` with the parent's `expectedRevision`, the preflight `expectedBase`, a nonempty `note` and `revise` set to the current parent's `revisionTarget` object. The server verifies the approved plan digest, active change ID and change revision again during admission. The new planning Case links to the old plan through `recoveryOf` and to its retired change through `revisesChange`.

For a workflow Run in `waiting_answer`, send `choice` set to `rework` with a nonempty answer in `note`, `expectedRevision` and the displayed `reviewDigest` as `actionDigest`. Only the requesting step can retry. Rejection ends the run.

Duplicate creation with the same key and payload returns the existing case; a changed payload conflicts. Attachment metadata is canonicalized and hashed, so reordering the same files preserves the receipt while changing their bytes or paths conflicts. Case responses contain a `contextBundle` manifest with a digest, total bytes and each file's path, size and SHA-256; original bytes are available only through the authenticated download route. Review and application commands use the displayed case revision and evidence digest. Application leaves the case `status` as `accepted` and adds `application` with `state` (`applying`, `applied` or `reconciliation_required`), `scope: "local-working-tree"`, the fingerprint, base revision, files and timestamps. Errors use `{ "error": { "code": "…", "message": "…" } }`. These are local application contracts, not stable production WorkChoir wire schemas.

Release commands also use the displayed case revision. A release keeps `status: "accepted"` and adds `release` with its state (`preparing`, `publishing`, `waiting_ci`, `waiting_review`, `ready`, `blocked`, `merging`, `merged`, `closed`, `paused` or `reconciliation_required`), approved digest, repository, base branch, working branch, merge authorization and timestamps. Once available it includes `commitSha`, `pr`, and `observation` with check results and review state. `nextPollAt`, `lastObservedAt` and `pollCount` describe the observation loop. These receipts are persisted independently of whether a browser is connected.

## Verify and diagnose

```sh
npm ci --ignore-scripts
npm run verify
npm run hooks:install
npm run doctor
```

The demo and standalone preparation start without installed packages. Domain workflows require the locked dependencies and a configured Temporal service. Verification runs lint, JavaScript syntax checks, the test suite, Domain examples, two offline acceptance scenarios and the release-source audit. It uses synthetic Agents and temporary journals. HTTP tests need permission to bind a loopback port. The default checks make no model calls.

| Command | What it exercises |
| --- | --- |
| `npm run acceptance` | Editorial preparation through article review, PR, verified publication and final social draft review, plus design-to-development handoff. Uses disposable Git fixtures, simulated providers and no real publication. |
| `npm run test:browser` | Browser checks in Chromium against an isolated workspace. Install the matching engine once with `npm exec -- playwright install chromium --only-shell`. CI runs this as a separate job. |
| `npm run acceptance -- --scenario worker-recovery` | A replacement Worker resumes the same review using a temporary Temporal test server. The first run may download a test binary. Use `--all` for all three scenarios |
| `npm run test:durability` | [Coordinator recovery](../../deployment/README.md) with a disposable Docker Compose project, real Temporal and PostgreSQL, duplicate delivery, scheduling, pause and restart |
| `npm run test:runtime` | [Local Docker microVM contract](../../agent-runtime.md) with an enrolled local sandbox runtime and a synthetic probe. Creates and removes disposable VMs without invoking a model |

The repository-local pre-commit hook runs verification when repository files are staged. It rejects unstaged tracked changes and nonignored untracked application files so verification cannot depend on source omitted from the commit. Review and stage the complete application change, or move unrelated files outside the application; ignored runtime files and dependencies remain allowed. Install the hook once per checkout; its installer preserves other configured hooks. CI in the exported source repository runs the same verification on Node 22.13 and 26. CI execution and remote branch-protection settings are separate from preparing the workflow file.

### Inspect a running or stopped installation

Use the server's `HOMELAB_DATA_DIR` (default `.home-lab`) for journal commands. For full preflight also supply the same `HOMELAB_CONFIG`, `HOMELAB_TEMPORAL_ADDRESS` and optional `HOMELAB_TEMPORAL_NAMESPACE` as the server. Append `--json` to any inspection command for machine-readable output. Use `npm run --silent` in scripts.

- `npm run status` summarizes the saved state. Filter with `npm run status -- --agents`, `--workflows`, `--failures` or `--environments`. Each list shows up to six rows with a count of omitted items.
- `npm run status -- --releases` includes accepted Developer Cases where nobody requested a PR. Use `--publications` for publication attempts, recovery steps and upcoming checks.
- `npm run diagnose -- --case "$CASE_ID"` follows the linked workflow, repository work, publication and social review. A specific run ID passed to `--workflow` also shows the linked outcome.
- `npm run diagnose -- --workflow <workflow-or-run-id>` shows the latest five matching runs, pending commands and recent failures. Omit the filter for the whole journal. Repeated failures share a correlation ID and occurrence count. History can include resolved issues. Both journal commands are read-only and work while the server is down.
- `npm run doctor` checks demo prerequisites. Use `--live` for coding CLI flags, `--auth` for login status and `--config <config-file>` for Domain bindings. `npm run doctor -- --all` includes those checks plus Docker runtime readiness, Temporal namespace and recent polling, execution reservations and pending delivery. It checks live services without calling a model or GitHub. Quota and application dependencies need separate verification.

See [release.md](../../release.md) for the allowlisted export and strict artifact checks. Review changes to the source inventory and [distribution checklist](../../MAINTAINING.md) before publishing.

## Read large context in small pieces

Use the context helper for extracted text, Markdown and saved Git tree responses. Results are capped at 8,000 characters, with line numbers, continuation positions and truncation markers. Search is literal; tree lookup returns matching paths rather than full response envelopes.

```sh
npm run context -- outline examples/home-lab/README.md
npm run context -- read examples/home-lab/README.md 1 30
npm run context -- search examples/home-lab/README.md "Review and recovery"
npm run context -- symbols lib/editorial.mjs publication
node scripts/context.mjs capture reference < /absolute/path/to/source.txt
node scripts/context.mjs tree /absolute/path/to/saved-tree.json skills/wayfinder
```

`symbols` lists JavaScript declarations and class methods with their line ranges. The name fragment is optional. Run `npm ci --ignore-scripts` to install the parser.

Capture keeps the complete source in the ignored `.home-lab/context-cache/` directory with a content hash and private file permissions. It prints only metadata. Keep raw research or tool responses there and load selected sections. Extract PDFs to text before using this helper. The cache is never included in an export.
