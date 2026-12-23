# Start a Domain with a team

A starter installs a Squad, named Agents, a Skill for each role and reusable workflow drafts. You can preview and save the team without installing a model runtime. Activation and execution are separate decisions.

## Try a software product

1. From the repository root, run `npm start` with Node.js 22.13 or later and Git. Open [Home Lab](http://127.0.0.1:4318). See the [example setup](../examples/home-lab/README.md#start-the-demonstration) for prerequisites.
2. Select **Create Domain**. Enter **Bookshop** as the name and **Help a reader find an available book by title, including the no-results state** as the objective. Workflows include this objective, so use a concrete first problem. Leave private credentials out.
3. Choose **Software product** and **Preview team**. Inspect the proposed Skills, workflow permissions, provider and prerequisites. Expand **Skill instructions** to see how each role approaches the work.
4. Choose **Install drafts**. The **Product** Squad appears with a Product Manager, Designer and Developer. You can leave the drafts here and return after configuring a runtime. Installation starts no workers, schedules, repository writes or publications.
5. For live work, complete [Agent runtime setup](../agent-runtime.md) and [coordinator setup](../deployment/README.md). The supported role runtime uses local Docker microVMs and Codex. Provider sign-in happens outside the browser. Integrations and MCP tools need separate grants in **Team & tools**.
6. On the Product Manager and Designer cards, use **Inspect plan**. Check **Edit setup** to adjust the drafts if necessary. Choose **Activate reviewed plan** for each Agent once its runtime is ready. The Developer can remain a draft until needed for its own workflow. If you want deployment evidence in Ask, enable `research.read` on the Developer draft before activation. Then [configure Vercel and grant access](team-tools.md#verify-what-vercel-serves).
7. Under **Reusable workflows**, find **From product brief to design**. Use **Edit setup** to refine the objective. Choose **Review draft**, verify the steps and permissions, then **Activate reviewed workflow**. Choose **Run now** when the coordinator is ready.

| Workflow | What reaches you |
| --- | --- |
| From product brief to design | The Product Manager defines scope and acceptance criteria. The Designer uses that brief to prepare visual mockups, component details and accessibility checks. You review the result. |
| Developer assessment | A Developer assesses a nonvisual change directly and proposes a testable plan. Activate this Agent and workflow separately. |
| Prepare a technical change | When you explicitly select an enabled repository in the Software preview, this replaces Developer assessment. The Developer prepares a patch for review. |

A Domain can start without a repository. For code work, [configure a repository](../examples/home-lab/README.md#connect-private-domains) and the Development Squad for the relevant client. Accepting a design that needs code can then open read-only Developer planning. Choose design only to stop there. Implementation, applying patches and publishing changes keep their own approval steps. Selecting a repository for direct patch preparation gives a new Developer `code.prepare`, without `git.release`.

## Add Editorial or start blank

Open an existing Domain and choose **Add starter team**. Select **Editorial**. Supply the public HTTPS pages you want the Researcher to use, one per line, or leave sources empty to use supplied material only. Review and install the drafts.

- **Prepare editorial proposals** gives a Researcher and Content editor the objective. For example, ask them to propose up to three articles about making catalogue search more accessible, with supporting evidence for each. You choose which proposal to pursue.
- **Social drafts for a published article** is a separate manual workflow. After verifying publication, use **Edit setup** to supply the article text and live URL in the objective. Review the Social manager’s X and LinkedIn drafts. The starter grants no permission to post.

A Domain may use both starters. The preview identifies eligible Agents in that Domain and the permissions each step will use. Select an existing specialist or create a new draft. Existing Agents keep their Squad assignments and grants. Existing Skills and workflow definitions stay intact. **Update preview** refreshes permissions before installation. Each starter installs once per Domain. Edit its drafts for subsequent changes.

For a custom team, choose **Blank** at Domain creation. Add a starter later, or build your own Squad, Agents and workflows individually.

## Use another interface

Use the [authenticated local API](../examples/home-lab/README.md#local-api). Fetch the catalogue with `GET /api/starter-teams`. Send a request like this to `POST /api/starter-teams/preview`.

```json
{
  "starterId": "software",
  "domain": {
    "name": "Bookshop",
    "objective": "Help readers find available books by title."
  },
  "provider": "codex"
}
```

For an existing Domain, replace the `domain` object with its `domainId` string. Optional fields include `agentIds` keyed by role ID, `repositoryBindingId` for direct software patch preparation and `sourceUrls` for editorial research. An Agent selection can be an eligible ID from the preview or `"new"`.

After review, post the same inputs plus `previewDigest` from the returned `preview` object to `POST /api/starter-teams/install`. Use a unique `Idempotency-Key` for installation. Retry a lost response with the same body and key. A stale digest returns HTTP 409 and requires another preview. The response includes the Domain, Squad, Agent, Skill and workflow identifiers under `team`. A failed installation rolls back all new records.
