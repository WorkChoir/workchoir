# Follow a request to a verified result

Start with the symptom. In Home Lab, open **Guided setup → Try a sample**. The public homepage says *Archives*. Your approved heading says *Field notes*. A new patch would be premature. The page differs, and the sample lacks a production deployment record. The next check belongs to whoever can inspect the production alias. This exercise runs offline.

## Choose a starting point

1. Open a Domain and choose **Investigate**, **Make a change** or **Check a result**. **Explore all work types** shows examples and what would count as success. A repository is optional. [Guided setup](guided-setup.md) explains how to start a new Domain, add a specialist and save an incomplete setup.
2. In **Ask an Agent**, choose an intent. **Answer** can finish with an accepted answer. **Plan** proposes steps, owners and evidence. **Prepare change** drafts a handoff for a change. Sending the message starts no implementation. **Local outline** is an offline worksheet with no inference. Accepting a worksheet records only that decision.
3. Pick the Domain advisor for approved Guide context or a specialist for a particular role and [authorized read](team-tools.md). To change specialists, select **Prepare question**, read the proposed brief and edit it before sending. The new conversation links back to the original. It receives only the message you send and the new specialist’s selected context.
4. For a plan, edit the proposed work and inspect its preview. Run it once, save a manual Workflow draft or use **Review with Developer** for repository work. Reuse and schedules are separate choices. An answered question can lead to a plan through **Plan a follow-up**.
5. If the goal changes, say so in a follow-up. For example, “Replace the framework” flags earlier decisions and steps for review. A short “Change it” asks for clarification. This suggestion uses a small set of English phrases and can miss intent. Inspect the agreement, use the [revision path](agent-handoffs.md) for existing Developer work and review the new plan. A message cannot revoke a merge or carry an earlier approval to the new plan.

A **Skill** supplies a method. A **Workflow** runs an ordered sequence with a final review. A **Lifecycle** describes the milestones that prove an outcome, including waits, manual evidence and multiple Workflows. A **Case** holds the work and evidence for a particular request. A recurring automation is optional.

## Start with the check you need

| Work type | First specialist to consider | Example evidence |
| --- | --- | --- |
| Diagnose a problem | Developer | A mismatch and the missing observation that would distinguish two causes |
| Research and recommend | Researcher | Supported alternatives with sources, uncertainties and an owner selection |
| Triage and respond | Product manager | A disposition, linked issue and reviewed reply draft |
| Decide or design | Designer | A chosen version, owner comment, desktop and mobile views, component states and accessibility criteria |
| Implement and deliver | Developer | Reviewed changes, verified merges and an observation of the requested behavior |
| Publish or correct content | Content editor | A verified public passage and separate review of any requested social drafts |
| Reconcile and refresh | Content editor | Separate receipts for the record and downstream results |
| Onboard or transfer responsibility | Product manager | An independent repeat using the recipient’s own access and an escalation path |
| Experiment and learn | Product manager | An agreed baseline, aggregate result and decision, including inconclusive results |
| Operate and monitor | Developer | A target, threshold, dated observation and escalation owner |

These are versioned starting instructions and suggested evidence. They grant no tools. The Domain’s assignments, model configuration and individual grants determine what can actually run. Use [job starters](guided-setup.md#share-a-job-starter) to customize wording without copying credentials, work or schedules.

## Find the next decision

**Needs me** opens the Decision inbox at `#inbox`. Filter by Domain or switch to **Waiting elsewhere**, **Working** or **Recently verified**. Each visible record names the next actor, reason, action and next scheduled check when known. A conversation, run and Case can have different owners. **Related work** follows explicit links within one Domain. **Execution details** on a run or Case exposes available provider, model, effort, recorded attempt times, rework and cost information. Missing cost is unknown. A configured default is not evidence of which model a provider resolved.

- A queued question has not been dispatched. It can be canceled. Inspect a possibly started attempt before retrying. Look in **Workers** if shutdown is uncertain.
- A saved draft still needs activation. A paused or unconfirmed release needs inspection of the existing PR and history first. A record with missing merge proof cannot count toward a verified sequence.
- An accepted design can pass the selected image pair, specification and owner note to Developer planning. Use **Compare design and result** in the Case to inspect the current approved pair beside the latest available static previews. Use a manual check for interactive states, assistive technology or content rendered with JavaScript. If the Developer needs a missing state, answer through the Designer and review the new handoff.
- Keep reusable lessons inside the current Case until an owner reviews them in **Goals & lessons**. A check or example file can never update policy or grant a capability.

### Verify an existing page

In **Outcome checks**, add a required web check for the exact [host-configured page](outcome-checks.md#configure-an-exact-public-page). Compare the expected H1 to the public HTML. Require a revision if provenance matters. Inspect the GitHub merge, Actions run and production deployment separately. Optional Pages or Vercel reads can narrow the diagnosis. A candidate PR that merged elsewhere supplies evidence for the check only.

| Finding | Safe next step |
| --- | --- |
| CI passed, production still serves an earlier build | Inspect production routing and rollout before preparing another patch. |
| Correct revision, wrong heading | Inspect rendering, routing and cache behavior. |
| Correct heading, deployment unknown | Accept a content-only criterion if that was the agreement. Keep any revision requirement open. |
| A later check detects rollback | Review the new observation and the earlier match in **History**. Required failures bring the work back for attention. |

For a correction, follow the [existing-article walkthrough](agent-handoffs.md). Confirm the revised passage reached readers before preparing drafts. Approving drafts cannot post them.

### Verify a directory without a repository

Select an Idea, start a Lifecycle Case and open the relevant Stage. Create two required manual checks for “The listing shows the new hours” and “Search shows those hours in both cities”. Record the sources, observation time and result separately. If the listing is right and search is stale, review remains open. Record a fresh search observation when available and submit the milestone for review. The [HTTP tests](../test/verified-work.test.mjs) exercise this path across restart and replay.

## Transfer a review

At the bottom of **Needs me**, expand **Transfer redacted history**. Choose a Domain and root record, then **Export history**. The selected record becomes record 1. Reopening the panel keeps that selection. After switching Domains, check the selected record again. On the destination installation select the destination Domain, load the JSON and choose **Import as read-only**. Open the history to follow the numbered relationships. Importing the same file again in that Domain reuses the saved copy.

The `workchoir.history/v1` file carries revision numbers, record kinds, status groups, historical decision flags, required check states, relationship indices and available artifact fingerprints. It excludes user-authored text, file contents, source paths, provider details, original IDs and authority. The checksum detects accidental changes. It cannot authenticate the exporter or prove the original work occurred. Check the sender separately. The importer accepts at most 500 reachable records and validates structure and size. Retain the original installation for the full audit trail.

Home Lab has one local owner. Embedding hosts can use `ReviewHistory(store, roles)` from the [server entry point](../server.mjs). Supply a synchronous function `roles(actor, domainId)` that resolves current membership for each call. The API checks roles on each list, restore and read. Call `authorize(actor, domainId, 'export')` before building any export and scope the snapshot on the server.

| Role | List counts | Read imported detail | Restore inert records | Export |
| --- | --- | --- | --- | --- |
| Viewer or requester | Yes | No | No | No |
| Operator | Yes | No | Yes | No |
| Reviewer | Yes | Yes | No | No |
| Owner | Yes | Yes | Yes | Yes |

This boundary applies to review history only. It does not provide sign-in or turn the rest of Home Lab into a multi-user server. The local owner API accepts `POST /api/review-history` with `domainId` and an `action`. Use `list`, `read` with an imported ID, `restore` with a `bundle`, or `export` with current `kind`, `id` and `revision`.

## Repeat an evaluation

Run `npm run evaluate` from the source checkout. It exercises web verdicts, setup, changed intent, documentation-only patches and every built-in starter without accounts. In the history of a web check, choose **Export test example**. Inspect the file and independently label the correct expected result before adding it to a test corpus. The export initializes the label with what the check reported. Copying that label uncritically can preserve a bug.

```json
{
  "format": "workchoir.eval/v1",
  "input": { "content": "match", "deployment": "unknown", "requireRevision": true },
  "expected": "unknown"
}
```

Run `npm run evaluate -- example.json` or supply several files including exported job starters. Invalid data and unexpected verdicts return a nonzero exit code. The evaluator compares finite facts. It never sends prompts, scores a live model or measures user satisfaction.

To contribute a verifier, implement the decision as a pure function like [webVerdict](../lib/outcome-web.mjs). Add a bounded reader behind a reviewed target and current authorization, keep its receipt separate from the verdict, and test match, mismatch, missing evidence, replay, revoked access, restart and rollback. Add deterministic examples to [the evaluation command](../scripts/evaluate.mjs). Run `npm run verify`, then `npm run test:browser` with Chromium. The [maintainer checklist](../MAINTAINING.md) covers the optional local runtime and durability suites.

### Field trial protocol

Use five independent owners with synthetic inputs. Rotate Home Lab, a direct coding assistant with a checklist, and an equivalent task tracker or agent platform. Give each the same evidence. Record setup time separately. Try a passing build with an old live page, a framework change after design approval and a directory correction with stale search results. Repeat after a restart.

Record anonymous trial ID, tool order, correct result, active minutes, elapsed minutes, interventions, rework, setup time, recovery time, incomplete attempts, cost when reported and voluntary return for a second job within 14 days. Compare median active time per correct result and report failures separately. Proposed targets are four of five finding the next check within five minutes and recovering within one minute, a 25% reduction in median active effort and three of five returning. Any false completion, unauthorized action, lost instruction without a hold, duplicate dispatch or cross-Domain disclosure blocks that path. These targets require human observation. Automated checks cannot establish them.
