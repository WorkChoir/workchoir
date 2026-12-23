# Sync a Domain backlog

The board answers two questions. What is happening now? What might we choose next? Connect an existing tracker to place that work beside your local ideas and Cases. Sync only reads from the source.

## Try it with sample data

1. Open a sample Domain and choose **Backlog → Sync sources**.
2. Select the sample GitHub issues, choose **Manual only** and click **Preview tickets**. Sample mode uses fixtures and makes no network requests.
3. Review the titles, statuses and columns suggested by this source, then choose **Confirm sync**. Cancelling leaves the board unchanged.
4. Choose **Add as idea** on a card or **Link to idea** to associate a ticket with existing work. If **Sources disagree**, choose which source supplies the new Idea’s title and Evidence. Linking to an existing Idea keeps its original Evidence. One local idea can have several sources. Use **Manage** to set priority and a Squad. Choosing a Lifecycle and starting a Case are separate actions.
5. Switch between **Board** and **List**. Filter by Squad, search for a title or ticket number, or choose **External only** to see unassigned source work.

| Column | External work | Local Case |
| --- | --- | --- |
| Future | Open, queued or unmapped | An open local idea with no Case or external status |
| In progress | Active development | Work has an active stage |
| Waiting or review | Blocked, paused or in review | A decision, review, wait or final verification is pending |
| Done | Closed or released | The owner has verified the outcome |

A linked Case controls its card's column. **Source differs** shows where the source puts it. An upstream closure cannot complete a Case or authorize work. Owner priority, approvals and local history survive a refresh. **Deferred** ideas appear under Waiting or review. Use the **Dismissed** filter or List to find dismissed ideas.

## How the board chooses a column

Board and List use the same placement. The preview shows each row’s own mapping. Connecting another source can add context.

- Reports for the same ticket appear together. A successful read takes precedence over a failed source’s previous snapshot. Among equally fresh reports for the same GitHub ticket, Projects take precedence over Issues. If every read failed, the card shows the last known reports marked **Stale**.
- When the leading reports point to different columns, the ticket goes to **Waiting or review** with **Sources disagree**. Different labels mapped to the same column agree. Every report stays visible. Choosing a source for **Add as idea** saves one report without resolving the disagreement.
- For an open Idea with several different tickets, any disputed, blocked or waiting ticket puts it in **Waiting or review**. Otherwise an active ticket puts it in **In progress**. **Done** requires a current Done report for every linked ticket. Remaining Ideas stay in **Future**, including when the only other reports are missing or stale. These columns never change the Idea’s disposition.
- A linked Case still controls placement, even if its tickets disagree. A pending decision, review, blocker or final verification takes precedence over active work. A later Stage waiting on an active prerequisite does not block the card.

## Connect a real tracker

1. Open **Organization settings → Set up a connection** and select a provider and Domain. Copy the generated example into a host-owned JSON file outside the repository. Merge entries into the existing `backlog` array when configuring several sources. Keep any existing `tools` array.
2. Set the named environment variables on the WorkChoir host using your credential manager. Use read-only credentials scoped to the intended projects. Keep values out of the JSON file. Set `WORKCHOIR_CONNECTIONS` to the absolute path of that file and restart the host with its existing private Domain configuration and data directory. An embedded server can pass the same object as `options.connections`.
3. Check availability in **Organization settings**. **Edit default** suggests an interval for future previews. Zero means manual. Recurring intervals range from 15 to 10,080 minutes. Changing the default leaves current schedules alone.
4. In an eligible Domain use **Backlog → Sync sources**, choose the connection and, if required, its repository. Check the target and cadence before confirming. A preview expires after five minutes or a server restart. Each Domain opts in independently.
5. Use **Sync now**, **Change schedule**, **Pause sync** or **Disconnect** on a connected source. Pausing keeps the last snapshot and allows manual refresh. Disconnecting removes mirrored rows and stops polling. Local ideas and links remain. Removing host access or changing a repository binding also hides previously imported evidence that depended on that access.

This example uses `site` as the configured Domain ID. Change it to match your installation. List every eligible Domain explicitly. Omitting `domains` or using `["*"]` offers the connection to all private Domains.

```json
{
  "backlog": [
    {
      "id": "tickets", "name": "Product tickets", "provider": "markdown",
      "domains": ["site"], "folder": "tickets", "intervalMinutes": 0
    },
    {
      "id": "issues", "name": "Website issues", "provider": "github-issues",
      "domains": ["site"], "repository": "example/product",
      "tokenEnv": "GITHUB_READ_TOKEN", "intervalMinutes": 60
    },
    {
      "id": "roadmap", "name": "Product roadmap", "provider": "github-projects",
      "domains": ["site"], "ownerType": "organization", "owner": "example",
      "projectNumber": 1, "tokenEnv": "GITHUB_READ_TOKEN",
      "statuses": { "Designing": "progress", "For sign-off": "waiting" }
    },
    {
      "id": "support", "name": "Support", "provider": "jira",
      "domains": ["site"], "site": "example.atlassian.net", "projectKey": "APP",
      "emailEnv": "JIRA_EMAIL", "tokenEnv": "JIRA_READ_TOKEN"
    }
  ]
}
```

### What each reader uses

- **Markdown** reads up to 40 ordinary committed Markdown files under the chosen folder in the configured repository's local Git HEAD. It uses the first heading or filename for the title and an optional line such as `Status: In progress`. Uncommitted files and symlinks are excluded. Without a configured Markdown connection, **Repository Markdown** is available for a bound repository. A configured folder restricts selection to that folder or a subfolder.
- **GitHub Issues** reads [repository issues](https://docs.github.com/en/rest/issues/issues#list-repository-issues) through the repository binding. Choose a matching repository and optionally filter by label. The reader excludes pull requests and includes open and closed issues. Public repositories can omit the token. Use a token with Issues read access for private data.
- **GitHub Projects** reads a [ProjectV2 board](https://docs.github.com/en/issues/planning-and-tracking-with-projects/automating-your-project/using-the-api-to-manage-projects) by user or organization and project number. Use `ownerType` of `user` or `organization`. Grant access to the project and intended items. The connection covers the whole project, including drafts and items across repositories. Where Project Status is absent, the reader uses the issue or pull request state.
- **Jira Cloud** reads one project using the [enhanced search endpoint](https://developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/) and [account email and API token](https://developer.atlassian.com/cloud/jira/platform/basic-auth-for-rest-apis/) for the configured Atlassian site. The query requests summary and status, ordered by recent updates.

Use `statuses` on a connection to map exact status names to `future`, `progress`, `waiting` or `done`. Test the mapping in Preview.

## Freshness and limits

The host checks for due refreshes once per minute while running and resumes overdue checks after restart. Each remote scan reads at most four pages of 25 items. **Partial results** signals an incomplete view. Narrow the scope or check the tracker before interpreting counts. Failed reads keep the last successful snapshot and label it stale. Items outside the next successful snapshot can disappear from the mirror. They cannot delete or close local work.

The board mirrors titles, references and status. Use **Link Markdown ticket** or **Link issue or PR** when you need full evidence from a particular file or conversation. Manually refreshing that evidence can require reassessment of an active Case. Scheduled sync never updates the original evidence or sends comments.

## API for an embedded UI

Use the authenticated `GET /api/domains/:id/planning` response. The `backlog.available` and `backlog.sources` arrays describe connections and visible source rows. Use `backlog.cards` for both views. Cards contain the resolved `lane` and `tickets`. Local cards have an `ideaId` and follow owner priority. Their `incomplete` flag indicates a linked ticket without a visible report. External cards follow, with one ticket each.

Each ticket includes its `key`, `reference`, resolved `lane`, `disputed` and `stale` flags, and ordered `sourceIds`. Look up the matching row by ticket key within each source. Use `displaySourceId` for the external title and for linking. When creating an Idea from a disputed ticket, require an explicit choice of source. Send the card’s `captureRevision` with that source’s ID, revision and ticket key. The server checks authorization and the set of reports again before saving the original row. A new source or changed report requires a fresh view.

Post actions to `/api/domains/:id/planning/:action` with an `Idempotency-Key`.

| Action | Input |
| --- | --- |
| `sync-preview` | `connectionId`, `intervalMinutes` and, as appropriate, `repositoryBindingId`, `folder` or `label` |
| `sync-confirm` | `previewId` from this Domain's preview |
| `sync-refresh`, `sync-pause`, `sync-disconnect` | `sourceId` and `expectedRevision` from the current source |
| `sync-link` | `sourceId`, `expectedRevision` and the row `key`. For a new Idea include the external card’s `captureRevision`. For an existing Idea include `ideaId` and `ideaRevision` |

A conflict requires a fresh view. Retry an ambiguous command with its original key and input.
