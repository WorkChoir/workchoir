# Which part of the work is actually done?

A reader followed a newsletter link and arrived at the library after closing.
The editor says the correction shipped. The newsletter still says 4 pm.

WorkChoir keeps the decisions and evidence. Home Lab is an example interface
for following them. Use this guide when you know what went wrong but have
no idea which Agent to choose.

## Start with the reader

Open the Domain and choose **Ask an Agent**. Start with the **Domain advisor**
if you have a [Guide with sources](../examples/home-lab/README.md#build-a-cited-guide).
Choose a specialist if you already know whose help you need. Try this prompt.

> A reader arrived at 3 pm on Saturday and found the doors locked. The sign
> says 2 pm. The newsletter says 4 pm. Find what we can verify from the
> available sources. Ask me for the one missing decision that would change
> your plan. Wait before editing anything.

Ask for the source, date and audience behind each answer. A handbook describes
the intended hours. A template shows how the site generates its text. A dated
copy of the newsletter shows what the reader saw. Only the person responsible
for opening hours can settle which time applies this Saturday.

**Try it offline.** The [library exercise](../examples/first-platform/README.md)
uses **Local outline**, a worksheet with no model. In the seeded conversation
try the conflicting times, then imagine both notices already say 2 pm. Would
you edit the newsletter, or ask where the reader saw 4 pm? The answer changes
the first step.

In a live conversation choose **Grill with docs** to settle one decision
at a time, or **Wayfinder** to order several open questions. Check the
**Working agreement** for constraints and unresolved decisions before
reviewing the plan. A request to change one branch’s hours should leave
the other branches alone.

## Decide how much process you need

| What you want | What to keep |
| --- | --- |
| Understand a symptom | The conversation. Use **Investigate** to separate observations from explanations. |
| Compare the notices today | **Review plan**. With an active team and coordinator, **Approve and run once** ends at review. |
| Repeat the comparison on demand | **Save as reusable draft**. Review and activate the Workflow separately. A Skill supplies the method for an individual step. |
| Check every Friday | Review the schedule and time zone in **Automations**. A weekly run needs a running coordinator. |
| Finish one correction across several owners | Select the Idea and start a Case with a Lifecycle. Name the evidence that lets each stage finish. |
| Keep all six notices accurate over time | Track a [Goal](../examples/home-lab/README.md#work-threads-goals-and-lessons) with a review date and a measured count. Leave it unknown until someone checks. |

A **Workflow** can compare two notices. The **Lifecycle** still needs the
owner’s answer and a check of both notices. A librarian can perform either
step manually. You can try the conversation before designing any of this.

## Give the next person something to act on

Use **Backlog** to keep each suggestion as an Idea. If a weekly run proposes
three topics and you select one, keep the other two available. Creating three
Developer assignments would turn two possibilities into commitments.

For the library, use **Lifecycles → New lifecycle**. Paste this line into
**Describe the work**, choose **Build diagram** and name the Lifecycle
“Correct a notice”. Edit the stages before **Save draft → Preview → Activate version**.

```text
Compare notices → Confirm hours → Correct the notices → Verify the reader journey
```

| Stage | Who acts | What lets you move on |
| --- | --- | --- |
| Compare notices | Researcher | Two dated passages with source links, including any disagreement |
| Confirm hours | Library owner | A decision naming the branch, time and effective date |
| Correct the notices | Editor and Developer | The editor’s corrected message and the reviewed site change, each with its own evidence |
| Verify the reader journey | Reviewer | Follow the link as a reader, check the right branch and date, and compare the live page with the message people actually received |

Choose **Backlog → Select lifecycle → Start case**. Save the evidence on
the stage it proves. If the newsletter has already gone out, changing the
archive cannot correct a copy in somebody’s inbox. Record who will decide
whether to send a correction. Sending it needs its own authorization.

### When the work turns into design or code

The offline planning sheet cannot start a live Agent. The following actions require a
configured Domain, eligible Agents and, for implementation, a connected
development repository. [Preview a starter team](starter-teams.md) to see
what is missing before activating anything.

- **One missing sentence.** In the plan editor choose **Review with Developer**.
  Check the repository, expected sentence, affected URL and acceptance criteria
  in the Case form. For a live change, verify the current base before writing.
  A [Developer model choice](../examples/home-lab/README.md#choose-the-developer-model)
  applies to the local Developer plan. Check the brief first if the worker
  appears to be solving a different problem.
- **A confusing page.** Start with [a Product Manager and Designer](starter-teams.md).
  In **Workflow output → Design previews**, inspect the desktop and phone
  layouts. Pick one direction and record any conditions. **Accept design only**
  ends there. **Accept and start Developer planning** sends the selected
  previews, supporting files and your comment into read-only planning.
  [Route missing design details back to the Designer](../examples/home-lab/README.md#hand-a-client-design-to-the-development-squad)
  and review the answer before the new plan.
- **A change in direction.** “Use the supported build tool” may fit the
  current change. “Replace the site framework” changes an earlier decision.
  Use [Revise whole plan](../examples/home-lab/README.md#when-a-change-is-blocked)
  for the second request. Starting the revision retires the stopped plan and
  its open change. Merged work remains. Review the replacement design.

### Try a design handoff

For a reusable version, choose **Workflows → Paste workflow** and paste
the Markdown below. Match the names to active Agents in your Domain.
Review the allowed sources and image formats, then preview the diagram.
Home Lab adds the final owner review. A saved draft starts no work.

```markdown
# Make Saturday hours easy to find
Help a reader identify the right branch and hours before leaving home.

## Product Manager | Agree on the journey
Use the supplied notices and the owner's decision. State the branch, date,
approved time and unresolved questions. Describe one check a reader can repeat.
Flag a missing decision instead of guessing the hours.

## Designer | Show the decision on the page
Use the approved hours from the brief. Propose two distinct directions.
Show desktop and phone layouts for each, including the closed-day state.
Explain the branch selector, keyboard order and one way to measure success.
Return the specification and acceptance checks for each direction.
```

If the Designer needs a decision **between** steps, split the work at that
decision and review the first result before starting the next Workflow.
See [how pasted steps are matched](../examples/home-lab/README.md#paste-or-reuse-a-workflow).

## Follow the work after you close the tab

Open **All work → Work graphs → Focus current**. Inspect the selected step’s
question, prerequisites and attempts. From a Case, save **Work thread · history
& lessons → Permanent link** so you can follow retries and revised plans.

| What you see | Check next |
| --- | --- |
| No reply or new work | In the Domain, open **Ask an Agent → Conversations**. Check **Workers** for a queued question. A proposed plan still needs a decision. A saved draft starts nothing. |
| Two boards disagree | Inspect both observations on [one card](backlog-sync.md). A linked Case controls its column. Otherwise a dispute can put it in **Waiting or review**. |
| A run ended with a proposal | Open **Workflow output**. Identify the selected Idea, decision and receiving Case. For new articles use [Assign article](../examples/home-lab/README.md#from-an-editorial-proposal-to-a-published-article) on the writing stage. |
| A patch was accepted but no PR appeared | Check whether **Commit and open PR** was authorized. If a push might have started, [check the existing branch and receipt](../examples/home-lab/README.md#retry-a-stopped-publication) first. |
| A PR merged but the page looks old | Find one distinctive changed sentence. [Compare the approved change, deployed revision and public page](agent-handoffs.md#verify-the-result). |
| The patch exceeds the review limit | Use **Recheck saved work** when offered. If the change is still too large, narrow the scope. The recheck starts no worker. |
| No Retry or Archive action | Read the hold on the current revision. An unresolved push, active worker or competing retry needs investigation. [Check the saved work](../examples/home-lab/README.md#when-work-needs-attention) before trying again. |
| All my Domains disappeared | [Identify the running installation](home-lab-upgrades.md#my-domains-are-missing) before creating anything. |

## Adapt the last check to your Domain

These are examples of evidence to request. Record an authorized observation
when the platform has no connector for the check.

| Work | What can finish independently | What keeps the Case open |
| --- | --- | --- |
| An article | The public page matches the accepted copy | Review of the X and LinkedIn drafts, if required. Posting is a separate action. |
| A place directory | The editor accepts a correction for one place | The public listing and search index still disagree. Link a shared country change to affected cities. |
| A product release | The API rolls out | A required mobile build has yet to appear on its selected track. Optional Web work can follow later. |
| A lesson | Research supports an idea, with missing usage evidence flagged | Qualified review and approval for each release language. Use only approved aggregate signals. |
| Community feedback | A linked issue and PR identify the same problem | Verify the change and review the proposed reply before speaking for the project. |
| A household tool | A tested, documented tool is available with a way to revoke it | Each household decides independently whether to install and enable it. |

For a handoff you can copy into a Case, use the [agent guide](agent-handoffs.md).
For the UI and command reference, see the [Home Lab manual](../examples/home-lab/README.md).
