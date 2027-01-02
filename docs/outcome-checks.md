# Check what reached users

A green build can still leave readers looking at yesterday’s page. Give the
Case a specific result to check, then record what you actually find. A
manual check works even in a Domain without a repository or model provider.

## Record a result in Home Lab

1. Open a Case or an active Lifecycle Stage. In **Outcome checks**, choose
   **Add check**. On a Stage, choose the whole Stage or one Deliverable.
2. Name the check and describe one observable result. For example, “The
   corrected park hours appear in search results for both cities.” Keep
   **Required for verification** selected if the Stage must wait for it.
3. Choose **Manual** and **Save check**. Choose **Record observation**,
   select a result and describe the source, what you found and when.
   Use separate checks for a published listing and for its search result.
   Keep names, private data and credentials out of evidence.
4. Open **History** to compare earlier observations. A later rollback
   deserves a new observation, even after review. If the requirement itself
   changes, use **Revise check**, explain the change and gather fresh evidence.

| Result | What to do |
| --- | --- |
| Match | Review the remaining requirements and approvals. |
| Mismatch | Inspect the observed difference. Check routing or deployment before asking for another patch. |
| Unknown | Gather the missing evidence. A failed or interrupted read leaves verification open. |
| Stale | Review the changed decision, Stage attempt, repository, target or grant. Revise any changed settings and run the check again. |

Required checks are additional conditions for verification, Lifecycle
review and completion, and the editorial handoff to social drafts.
An optional check can flag a concern without blocking those steps.
An observation grants no authority to accept a patch, merge, promote,
publish, roll back or post. Rechecking does not reverse earlier actions.
A manual observation can settle only a manual check.

## Configure an exact public page

Add an `outcomeTargets` array to the private
[host connections file](team-tools.md#configure-the-host-once) named by
`WORKCHOIR_CONNECTIONS`. Replace the examples with the Domain ID,
repository binding ID and exact HTTPS URL. Restart the host. Embedded
clients can supply this object as `createWorkChoir({ connections })`.

```json
{
  "outcomeTargets": [
    {
      "id": "park-hours",
      "domainId": "city-guide",
      "url": "https://guide.example.org/parks/maple/"
    },
    {
      "id": "public-home",
      "domainId": "publication",
      "url": "https://blog.example.org/",
      "repositoryBindingId": "website",
      "environment": "production",
      "browser": true,
      "toolId": "public-blog:production"
    }
  ]
}
```

The first entry checks content alone. The second offers both content and
revision checks. It uses the [Vercel example](team-tools.md#verify-what-vercel-serves).
For a GitHub deployment without Vercel, omit `toolId`. For GitHub Pages,
use `"environment": "github-pages"` and `"pages": true` with the actual
environment name and repository binding. Use a distinct ID for each target.

1. Choose **Add check → Public page**. In **Expected result**, enter the
   exact new level-one heading, including case and punctuation. WorkChoir
   normalizes whitespace. Select **Approved URL**. Saving performs no read.
2. If the specific deployed revision matters, select **Also require the
   deployed Git revision**. For a WorkChoir release, leave **External PR
   number** empty. For a Stage or work merged independently, identify the
   PR merged into the configured repository’s `main`. A PR supplied this way
   serves as a comparison point only. It cannot replace WorkChoir merge proof.
3. For Vercel, select the active Developer’s **Production read grant** for
   this exact host. If none appears, check the assignment, credential and
   grant in **Team & tools**.
4. Choose **Check now**, inspect the URL and provider scope, then choose
   **Run check**. This approves one read. Repeat after a deployment or
   suspected rollback. Open **History** to compare evidence across reads.

### Understand the evidence

- **Heading** checks one H1 in the HTML returned by the configured public
  URL. A canonical link, if supplied, must agree. HTTP checks test source
  text only. Redirects, multiple headings, uncertain visibility, unsupported
  content, private addresses and pages larger than 512,000 bytes can leave
  the result unknown. Use a manual check for a signed-in or interactive journey.
- **Previews** are optional. With `browser: true`, install the repository’s
  development dependencies and run `npx playwright install chromium` on
  the host. [Playwright](https://playwright.dev/docs/network) renders the
  downloaded HTML offline at 390 × 900 and 1280 × 900. Inline styles apply.
  Scripts, remote styles, images and other external assets are blocked.
  Both views must have one matching accessible H1 with a visible center
  point. These fixed views cannot establish full browser behavior. History
  stores the two JPEG references and checksums. The local store retains
  the latest 40 preview images across checks. Older observations remain.
- **Actions** shows a matching [workflow run](https://docs.github.com/en/rest/actions/workflow-runs)
  when available. Configure the host’s GitHub CLI with read access to the
  repository, PRs, Actions and deployments. An Actions result alone cannot
  satisfy a revision check.
- **Provenance** compares the expected merge to the latest configured
  [deployment](https://docs.github.com/en/rest/deployments/deployments)
  with a successful [status](https://docs.github.com/en/rest/deployments/statuses)
  for that host. With [Pages](https://docs.github.com/en/rest/pages/pages),
  the site and latest built revision must also agree. With Vercel, the
  scoped production alias supplies the served revision. A newer revision
  can match when [commit comparison](https://docs.github.com/en/rest/commits/commits)
  confirms it contains the expected merge. Missing proof stays unknown.
  A matching revision with the old heading still fails.

## Use the owner API

Send an authenticated `POST /api/outcome-checks` with a fresh
`Idempotency-Key` for each action. Retry an interrupted HTTP request with
the same key and payload to retrieve the stored result without another
external read. For a deliberate recheck, use a fresh key. Responses include
`check` and `duplicate`.

```json
{
  "action": "create",
  "domainId": "city-guide",
  "caseId": "example-case",
  "expectedRevision": 3,
  "title": "Public hours",
  "expected": "Maple Park opens at nine",
  "method": "web",
  "targetId": "park-hours",
  "required": true
}
```

Use the current Case revision for creation. For a Stage use `outcomeId`,
`stageId`, optional `deliverableId` and the outcome revision in place of
the Case fields. Web checks can add `requireRevision: true`, `pullNumber`
and, for Vercel, `agentId` and `grantRevision`. Manual checks use
`method: "manual"` and need no target.

Every subsequent command includes `domainId`, `checkId`, `expectedRevision`
from `check.revision` and `expectedSubjectRevision` from
`check.subjectRevision`. Echo this value unchanged. A retry can change it even
when the Stage itself has no edits. Reload after a conflict.

| Action | Additional fields |
| --- | --- |
| `read` | `approved: true` for the displayed web target and scope |
| `record` | `status` of `match`, `mismatch` or `unknown`, a `note` and optional ISO `observedAt` with timezone |
| `revise` | Replacement definition and a `note` explaining the change |

Read history with `GET /api/outcome-checks/{checkId}`. Retrieve a retained
JPEG as base64 `content` from `GET /api/outcome-checks/{checkId}/{imageId}`.
The server rechecks the target and grant before returning protected evidence.

## Exercise the fixtures

In **History**, choose **Export test example** on a web observation.
The download contains only the two verdict inputs for the heading and
deployment, the original revision requirement, the expected verdict and
the format version. Manual observations, screenshots, URLs, credentials
and names stay out of the example. Replay it from the repository root
with `node scripts/evaluate.mjs /path/to/workchoir-eval.json`.

From the repository root, run `node --test test/outcome-checks.test.mjs test/editorial.test.mjs`.
With Chromium installed, run `node --test test/outcome-captures.integration.mjs`.
The fixtures simulate stale pages, ambiguous evidence, changed credentials
and rollbacks without contacting production services. See
[agent handoffs](agent-handoffs.md#verify-the-result) for article corrections.
