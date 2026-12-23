# From a question to a reviewed plan

People arrive after the library closes on Saturdays. The door sign says 2 pm. The newsletter says 4 pm. How can a volunteer decide what to fix without guessing which time is correct?

Use Git, npm and Node.js 22.13 or newer. Run the commands from the WorkChoir repository root.

## Try the conversation in Home Lab

```sh
npm ci --ignore-scripts
npm run tutorial
```

1. Open the **local planning sheet** link printed by the command. You can also choose **Community library → Ask** and open the starter conversation. The researcher is a draft. **Local outline** is a worksheet with fixed prompts and uses no model.
2. Reply with what you expect. Try “The sign says 2 pm and the newsletter says 4 pm. Both should match the owner’s confirmed hours.”
3. Choose **Review plan**. Keep the two sources separate. For **Evidence of success**, enter “Both notices show the owner’s confirmed hours and effective date.” Choose **Download brief** to keep a Markdown copy.
4. Stop with Ctrl+C. Run the tutorial again to reopen the same conversation and Idea in `.workchoir/tutorial`. A second start does not create duplicates.

The worksheet works without a worker. For a live run you need an active specialist and a connected coordinator. [The starter](start.mjs) shows the HTTP commands, including the explicit `local` selection that keeps the initial prompt offline.

## Compare two decisions in the terminal

Run either command in a second terminal or with Home Lab stopped.

| Command | What you should see |
| --- | --- |
| `npm run example:conversation` | A single comparison reaches `waiting_review`. The owner still needs to confirm the hours. |
| `npm run example:conversation -- --save` | One inactive draft. No Agent step runs. |

[The example](conversation.mjs) calls WorkChoir’s conversation and workflow services with an in-memory journal. The advisor’s replies, approval, coordinator readiness and worker result are scripted. The example checks the permissions, final review, draft state and absence of schedules. Its records disappear at exit. Use the [HTTP contract](../../docs/platform.md#conversations-and-skills) to integrate a real client.

```mermaid
flowchart TD
  A[Visitors arrive after closing] --> B[Advisor asks what visitors see]
  B --> C[Volunteer supplies the two times]
  C --> D[Preview the comparison and its permissions]
  D -->|Run once| E[Researcher records the conflict]
  E --> F[Owner review]
  D -->|Save for reuse| G[Inactive Workflow draft]
```

## Use the same Skill with an active Agent

Follow the [runtime setup](../../agent-runtime.md) and [coordinator guide](../../deployment/README.md) before live use. Live conversations can consume provider quota. The Community library starts with a draft **Hours researcher**. It has no configured Domain advisor. In a Domain with a configured Guide Agent, you can start with the advisor to get a specialist recommendation.

1. Choose **Skills → Create or import Skill** and assign an active specialist. Select [compare-notices/SKILL.md](compare-notices/SKILL.md) from your checkout. Review the instructions and choose **Add Skill → Record decisions**. Save the Skill. Its instructions run after the included method and grant no additional access.
2. Select the specialist in **Talk to**, then **Use compare-notices**. Start a fresh conversation with the symptom and both notices. The local worksheet stays separate. Inspect the proposed steps, any remaining questions and the expected outcome.
3. Choose **Review plan**. Keep one step assigned to that specialist using **compare-notices**. Review the brief, including both times. Choose **Preview one-time workflow**. Expect only `context.read` and `artifact.write` followed by owner review.
4. Choose **Approve and run once** to request a comparison or **Save as reusable draft** to keep the plan in **Workflows**. Use **Automations** for a separately reviewed weekly schedule.

A comparison can finish while the notices still disagree. To track the correction itself, use a Lifecycle with milestones for comparison, owner confirmation and verification. [The full tutorial](https://workchoir.github.io/workchoir/#step-3) walks through that Case.

## Adapt the client

In [start.mjs](start.mjs), `tutorial()` launches [Home Lab](../home-lab/README.md) with the [starter catalogue](domains.json). The `provision()` function uses the [same API](../../docs/platform.md) as a custom interface.

1. Request an in-memory session token from the local host.
2. Create the Domain, then use its ID to create a Squad.
3. Create a draft Researcher with permission requests for reading context and writing a research note.
4. Add an Idea with the two pieces of evidence. The owner chooses when to start a Case.

Each creation uses a stable idempotency key. To try a different fictional example, change the `lesson` values **and** use a fresh `key`. Update the description and evidence in `provision()` to match. Reusing an old key with changed inputs is a conflict. The optional live tutorial requires the [coordinator](../../deployment/README.md) and a [supported runtime](../../agent-runtime.md).
