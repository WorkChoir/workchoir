# Manage your team and its tools

Open **Team & tools** in Home Lab. The local owner manages the organization. Each Agent works in one Domain. Filter the roster by Domain or search for a role, Squad or name. Open an entry to see its current permissions, output types, Skills and available tools.

## Give the same specialist a second assignment

1. Under **Roles**, inspect a built-in role or select **Create role template** to narrow one. A role sets the maximum permissions for an assignment.
2. Select **Create Agent**, pick the Domain and Squad and review the permission plan. Existing Agents appear automatically.
3. Open that Agent on the roster. Select **Save as persona**. Edit the shared name and mission to remove Domain-specific information before saving. The organization can reuse the mission and role.
4. Under **Personas**, choose **Assign to Domain**. Pick a second Domain and an existing Squad. **Create assignment draft** creates a separate Agent with its own identity.
5. On the new roster entry, choose **Edit assignment**. Review the role, allowed actions, outputs, provider and runtime. A new assignment starts with the context and artifact permissions its role permits. Select **Inspect plan** and approve activation when ready.

A persona links the original Agent to its new assignments. The new Agent starts without the original Agent’s personal Skills, conversations, lessons, credentials or tool grants. Company role changes do not silently update active workers. Use **Suspend** to stop an active assignment and replace it with a reviewed draft if the underlying role must change. Suspending one assignment leaves others in place.

## Configure the host once

On the computer running WorkChoir, put the following JSON in a private file outside source control. Set `WORKCHOIR_CONNECTIONS` to its absolute path. If your organization already uses backlog connections, add `tools` to the same object. Supply credentials through the host environment. The values of `tokenEnv` are **variable names**. Never put tokens in the file, the browser, tool arguments or a prompt.

```json
{
  "tools": [
    {
      "id": "public-blog",
      "kind": "vercel",
      "name": "Public site",
      "domainId": "publication",
      "teamId": "team_example",
      "projectId": "prj_example",
      "productionHost": "blog.example.org",
      "tokenEnv": "VERCEL_BLOG_TOKEN"
    },
    {
      "id": "site-reports",
      "kind": "mcp",
      "name": "Site reports",
      "domainId": "publication",
      "endpoint": "https://mcp.example.org/mcp",
      "tokenEnv": "REPORTS_READ_TOKEN",
      "roles": ["developer"],
      "reads": [
        {
          "name": "project_status",
          "title": "Read project status",
          "arguments": { "project": "blog" },
          "fields": ["status", "revision"]
        }
      ]
    }
  ]
}
```

Replace the example IDs, hostnames and token variable names. Use the Domain ID in the Home Lab URL, not its title. Omit connections you do not use. Restart the host. An embedded installation can pass the same object as `createWorkChoir({ connections })`. No tools are configured by default.

### Verify what Vercel serves

Before activating a Developer draft, open **Edit assignment** and check that `context.read`, `artifact.write` and `research.read` are selected. The software starter leaves `research.read` off. After activation, grant Vercel access to that assignment in **Team & tools**.

For Vercel, use a team-scoped token with the least access needed to read the selected project’s aliases and deployments. Set `productionHost` to the exact public hostname without a scheme, port or path. The built-in adapter uses the [Vercel alias API](https://vercel.com/docs/rest-api/aliases/get-an-alias) to identify the deployment behind that hostname. It then reads [deployment details with Git information](https://vercel.com/docs/rest-api/reference/endpoints/deployments/get-a-deployment-by-id-or-url) for the returned ID. Both requests use the configured team. A mismatched alias, project or deployment fails the read. A missing commit appears as **Unknown**. This is a point-in-time routing observation. A successful build alone cannot prove what a visitor sees.

This adapter uses the Vercel REST API. It does not import a personal Vercel MCP session. To connect a different service, configure an operator-reviewed read on a trusted remote MCP server.

### Connect a remote MCP service

WorkChoir supports a limited [Streamable HTTP](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports) client with HTTPS and a host-provided bearer token. Use a trusted endpoint without credentials, query parameters or fragments. Choose a token scoped to the permitted resources and reads. Confirm the service enforces those restrictions independently. A server’s `readOnlyHint` is an assertion, not a permission boundary.

- Declare each read by exact tool name and supply fixed, non-secret arguments. Set `roles` to eligible built-in role IDs. By default only Developer assignments are eligible. Each assignment also needs the research, context and artifact permissions.
- The host negotiates an MCP session, checks the [tool descriptor](https://modelcontextprotocol.io/specification/2025-11-25/server/tools) for `readOnlyHint: true` and calls only the selected operation. It accepts a structured object or a JSON object in text. Only listed top-level scalar fields enter the reply. Choose fields safe to save in the Domain.
- The adapter supports protocol versions `2025-11-25`, `2025-06-18` and `2025-03-26`. It refuses redirects. Reads have a 15-second deadline, a 1 MiB response limit per request and a maximum of eight catalog pages. Interactive OAuth, local stdio processes, dynamic model arguments and write operations are outside this adapter.

## Use a tool in a conversation

1. Open **Tools & MCP** to verify the Domain, target and eligible roles. **Host credential present** only confirms a variable is set. The first read checks the provider.
2. Expand the active Developer under **Roster**. Choose **Grant read** on the exact connection. Each read is independent. A missing role permission, disabled Domain or unavailable credential prevents execution.
3. Choose **Talk to** on that Agent. In **Read with this message**, select the Vercel deployment. Ask “Which revision does production serve, and how can we check why the homepage is stale?” A message defaults to **No tool**. Selecting a read sends the configured request. Retrying that message repeats the selected read if authorization still matches.
4. Expand **Tool evidence** on the reply to inspect the timestamp, URL, deployment status and revision. The host supplies the observation to the specialist as untrusted evidence. It keeps connector credentials outside the worker.
5. Choose **Review plan**. For a Domain with a repository, check the latest observation and whether to include it in the Developer brief. Choose **Review with Developer** and inspect the editable objective. Only evidence travels into the brief. The Case receives no connector authority. Planning, implementation and release approvals remain separate.
6. On the roster choose **Revoke** to remove future access. The host rechecks grants for queued messages, before outbound requests and before saving a reply. Prior observations remain in their original conversation. Configuration or Agent revision changes require a fresh grant.

The owner API uses `GET /api/team` for assignments, scoped tool descriptions and access. Send `POST /api/team` with a unique `Idempotency-Key` and action `persona`, `assign`, `grant` or `revoke`. Grant changes use the displayed `agentId`, `expectedRevision` (Agent revision), `toolId`, `grantRevision` and `binding`. The conversation snapshot lists granted reads. Include `tool: { id, revision }` with one specialist message to use one of them. Clients cannot supply a connection URL, credentials or tool arguments.
