# Synthetic domain capability examples

From the WorkChoir repository root, run `npm run examples` with Node.js 22.13 or newer. The command runs the capability checks below and both [Community library conversation examples](../examples/first-platform/README.md#compare-two-decisions-in-the-terminal). All use in-memory state and scripted inputs without a provider or network service.

Run `node domain-examples/run.mjs` for only the capability checks. That runner reports each assertion as `PASS` or `FAIL` and exits nonzero on failure.

These are deterministic contract examples, not live integrations, AI-generated output, a production authorization service, or WorkChoir wire schemas. All identifiers and content are newly authored synthetic fixtures. There are no customer or learner records. The fixtures do not load the private installation or research files.

| Fixture | Typed preparation | Separate owning-backend action | Conformance evidence |
| --- | --- | --- | --- |
| Travel | `TravelProposal`, fictional indoor replacement | Simulated itinerary update after exact traveler review | Project identity cannot invoke product scope; resource changes stale acceptance |
| Household | `GroceryProposal`, one pantry-derived item | Simulated list update after household-manager review | Permitted member cannot approve; revocation blocks preparation, disclosure and apply; no purchase/messages |
| Learning | Bilingual `LessonDraft`, content-only sources | Record qualified human review of an exact draft | Missing locale and invented review fields rejected; expired reviewer authority blocks apply; no publication |
| Editorial/outreach | `EditorialPackage`, original text, social/outreach drafts and local HTML evidence | Record editorial review of the exact package | Changed recipients stale approval; publishing, hosting, release-branch push, scheduling and messages unavailable |
| Platform development | `PlatformChange`, candidate diff, policy and verifier | Record code review of an inactive candidate | Active policy/verifier stay pinned; candidate cannot activate itself or deploy |

`fixtures.mjs` declares each domain's distinct scope, plane, roles, output type and permitted effect. `contract.mjs` is a small in-memory fake owning backend. `run.mjs` exercises the invariants with Node assertions. The suite maps to Home Lab's synthetic archetype requirement and the specification's development/customer isolation, stale evidence, revocation, teacher review and platform self-development acceptance cases; it does not claim complete specification conformance.

The harness's `login` selects fixed synthetic identities and issues opaque object handles. Its `admin` control represents external trusted administration for fault injection; neither is an agent capability. In a real adapter, verified identities and current grants must come from the owning backend. Copying a handle's visible labels cannot grant authority. Every domain checks scope, plane, context version, role version and grant version at execution. Approval additionally binds the exact proposal, evidence, resource revision and expiry. Decisions are backend-issued opaque objects; workers cannot write their own approvals. Reviewer authority is rechecked before apply, including before receipt replay.

Preparation and review never mutate the fake domain store. An approved apply writes once and produces an explicitly simulated receipt; retry returns that receipt. The teacher/editorial/platform receipts describe review milestones only. The editorial HTML comes from a labeled local fixture renderer, with its digest, not a site build or hosted page. No external effect adapter exists here. Current revocation also blocks artifact delivery. Updating authority invalidates pending work even when a fresh session is issued.

These examples verify local contract behavior only. They do not implement authentication, real domain databases, qualified-reviewer verification, household eligibility, provider delivery/reconciliation, process durability, concurrent transactions, or platform deployment. A future adapter must provide and test those boundaries separately.
