# Agent runtime adapter

The verified profile is **Docker local microVM + Codex** using standalone `sbx` 0.57.0. Docker Desktop's removed `docker sandbox` command is not used. Local host execution remains unavailable because fresh sessions do not confine host reads. Cloud execution remains unavailable until its filesystem, authentication, budget and termination checks have an implemented adapter; no code silently falls back to another runtime.

## Native setup

The application never installs tools, signs in, reads credential values, or copies provider caches. An owner performs native enrollment:

```sh
brew install docker/tap/sbx
sbx login
sbx secret set openai --oauth
```

Docker documents this OAuth route for ChatGPT subscriptions. It is separate from OpenAI API-key billing. Claude Code's native subscription login and Agent SDK credentials have different terms; this application has not implemented an isolated Claude subscription enrollment path. A Claude choice therefore remains actionable/unavailable until a separately verified kit/template and supported credential route are configured. [Docker installation](https://docs.docker.com/sandboxes-cli/install/), [Docker Codex authentication](https://docs.docker.com/sandboxes-cli/agents/codex/), [OpenAI CLI authentication](https://learn.chatgpt.com/docs/auth), [Claude authentication restrictions](https://code.claude.com/docs/en/legal-and-compliance).

For [direct Claude Code specialist questions](docs/guided-setup.md#optional-claude-code-specialist), a host can explicitly supply isolated image and kit digests, its own API-key enrollment and a per-question budget. Workflow validation and worker dispatch reject non-conversational Claude attempts. No fallback to a different provider is authorized.

For a **new, empty** sbx installation, the local acceptance run initialized the following host configuration after confirming that no network policy or sandbox existed:

```sh
sbx policy init deny-all
sbx settings set ssh.agentForwardingEnabled false
sbx daemon restart
sbx policy allow network api.openai.com:443,chatgpt.com:443
```

These commands affect the user's sbx installation. The adapter only inspects that configuration; it never resets an existing user's global policy, restarts their daemon, or adds broad host rules. A shared installation with additional global network grants is reported unavailable until its effective policy meets the role boundary. Each created sandbox gets explicit denials for non-model destinations inherited from the pinned kit, including GitHub, release downloads and package repositories. [Default security posture](https://docs.docker.com/sandboxes/security/defaults/), [network deny semantics](https://docs.docker.com/reference/cli/sbx/policy/deny/network/).

## Configuration and interface

```js
new RuntimeManager({
  dataDir,
  store,                 // PlatformStore
  runProcess,            // optional test transport; defaults to executor.runProcess
  config: {              // optional; defaults support the verified Codex profile
    sbxCommand: 'sbx',
    artifactRoot,        // defaults to dataDir/workflow-artifacts
    contextRoot,         // additional context root: dataDir/context
    workspaceRoot,       // Developer checkouts: dataDir/checkouts
    templates: { codex: '...@sha256:...' },
    kits: { codex: '...@sha256:...' },
    cloud: { enabled: false, budgetUsd: 0 }
  }
})
```

The shipped immutable Codex references were resolved from Docker's official registry on 2026-12-18:

- Template: `docker.io/docker/sandbox-templates:codex@sha256:2ef10a29ac5e608db28e88d75e40dadde55d1e311d83a68d36c5335d82af701a`.
- Workload kit: `docker.io/sbx/codex@sha256:b9de8fb8388d7d8bbf13b46274d3e1df3819fe0d1037d9b53a4d7a2f5cf83cab`.

Pin both: the `codex` shortcut resolves a mutable kit even when `--template` is pinned. Provider/image upgrades require a new verified adapter configuration and a fresh approval digest. [Create CLI reference](https://docs.docker.com/reference/cli/sbx/create/).

`readiness(runtime, provider)` returns `{ready,status,dimensions}`. Every dimension has `{status,reason}`. Readiness performs metadata checks only; its model-access message explicitly distinguishes a configured route from quota/inference validation.

`preview(agent)` returns `{digest,plan,effectivePolicy,readiness,blockedReasons}`. `provision(agent, approvedDigest)` requires that exact plan, persists an `environments` record before creation, creates a mountless verification environment, verifies it and stops it. Its result has `{id,state,ready,blockedReasons,...}`. The API may activate an Agent only when `ready === true`, with a final Agent revision check.

`execute(agent, {runId,attemptId,prompt,contextPath,outputPath,workspacePath?,executionCapabilities?,signal,onStdout})` creates a **new microVM and ephemeral provider session for every attempt**. `capabilities` is also accepted as an alias for executionCapabilities. It returns `{code,stdout,stderr,environmentId,providerSessionId,executionStopped:true}` only after confirmed shutdown. The provider session identifier is taken from provider output when available; the attempt ID is never presented as a provider-issued identifier. Timeout/cancellation errors carry `executionStopped:true` only after a confirmed stop. Unknown termination retains the workflow slot for reconciliation.

`inspect(environmentId | agent | {attemptId})` reports observed state. `stop(environmentId | {attemptId})` verifies stopped state after the CLI stop request. Suspending an Agent must stop **all** its owned environments, including any active attempt; stopping only its mountless provisioning environment does not revoke a running attempt.

## Enforced boundary

Company role templates narrow built-in capabilities and output contracts. Agent drafts pin the template revision, can narrow it again, and cannot grant a capability or output forbidden by the base role. Textual purpose/boundaries remain instructions, not authority. `compileAgentPolicy` recomputes policy at admission. Developer publishing and Designer code preparation/release are explicitly denied. Publishing and release require a trusted broker loading an unexpired owner approval bound to the exact Agent, Domain, Run, step, resource, operation and artifact bytes.

The worker has model-only credentials and egress, no SSH forwarding, no shared skill mount, no host MCP servers, no published ports, and no original repository mount. Approved research arrives as host-captured source snapshots. Context is read-only at `/workspace/context`; output is a separate writable directory. Only a Developer step granted `code.prepare` can receive an additional prepared checkout, with host Git metadata excluded. Shell/tool permissions inside the VM are not the host boundary. The adapter verifies actual host mounts, kit/image digests, MCP mode, credential names, port inventory and effective network policy before dispatch.

Paths must reside under the configured managed roots. Symlinks, hardlinks, sockets, device files, overlapping context/output directories and nonempty initial output directories are rejected. The trusted workflow collector validates declared `result.json` artifacts after confirmed shutdown; it never promotes arbitrary workspace files. Active Agent revision/state/configuration are checked again immediately before model dispatch.

### Designer proposals

The built-in Designer and custom roles based on it receive a drawing contract in the step prompt. Return one to four named directions in the top-level `designs` array of `result.json`. Each has `title`, `desktop` (1280 pixels wide) and `mobile` (390 pixels wide). A screen has a `height` of 360–3000 pixels, a six-digit hex `background` and 3–200 `layers`. Use integer pixel coordinates, at least two single-line text labels and a rectangle. See [the drawing contract](lib/design-output.mjs) for limits and examples.

After the worker stops, WorkChoir uses `@napi-rs/canvas` locally to paint these primitives. It grants no browser, network or code execution capability to the Designer. Keep normal npm optional dependencies enabled for the platform-specific renderer. The collector adds PNG files, or JPEG when that is the only permitted image format. It records their hashes and verifies the exact set for that attempt before forwarding the result. Do not list these generated files in `artifacts`. A stale handoff, Markdown wireframe or manually declared attachment cannot satisfy this check. A blocking question waits for clarification and a genuine `no_change` ends the run without a proposal. Review illustrations attached separately to historical results are outside the original receipt.

`environments` records distinguish `kind:agent` verification environments from `kind:attempt` execution environments. The persisted identity, create-started flag and CAS revisions precede effects. A lost create response is reconciled by inventory and the application ownership marker. If creation might still finish and inventory does not show the resource, automatic duplicate creation is refused. Replaying a model call for an existing attempt is always refused.

## Repeatable runtime checks

`npm test` runs the shared contract in [test/fixtures/runtime-contract.mjs](test/fixtures/runtime-contract.mjs) through an isolated transport. It checks grants, a fresh execution environment, the context and output files, replay refusal and confirmed shutdown. Simulated changes to credentials, host mounts, metadata or egress policy after provisioning must stop the worker before dispatch.

To check the real local Docker boundary after native setup, run `npm run test:runtime` from Home Lab. The test uses an in-memory store and temporary files. It provisions the pinned kit with the production adapter and replaces the model command with a fixed Node probe. The probe tries to modify the read-only snapshot, copies it to the writable output, checks that a host-only file and SSH forwarding are absent, and attempts a TLS connection to the denied destination `github.com:443`. A successful connection, timeout, DNS failure or certificate error fails the check. The adapter verifies credential metadata, mounts and policy before dispatch.

The test uses local compute only. It makes no model calls and leaves sign-in and policy settings unchanged. It removes the two sandboxes it created and checks that they are gone. Missing prerequisites fail the opt-in command. Normal test discovery skips the live probe.

For another adapter, pass `checkRuntimeContract` an isolated runtime, an active research Agent and private data, context and output directories. Substitute a deterministic worker that copies `context.json` to `echo.json` and add a real boundary probe for that adapter.

## Verification on 2026-12-18

On macOS ARM, the official sbx 0.57.0 binary, live policy JSON schema, live inspect/mount schema and Codex CLI 0.165.0 were checked. Native Docker and OpenAI OAuth enrollment was performed by the owner; no token cache was copied. Two disposable manual microVM probes confirmed read-only context write rejection, writable output, absent host SSH path and denied GitHub networking. Both were stopped afterward.

The actual `RuntimeManager` then provisioned successfully and executed one bounded Codex request through the configured subscription. It produced exactly `{"status":"completed","summary":"Runtime smoke passed","artifacts":[]}`, returned exit code 0, and confirmed the fresh execution sandbox stopped. Its provisioning environment was also stopped. This verifies the transport; it is separate from the application's editorial acceptance workflow.

Focused automated checks cover policy negatives, exact approval, narrowed custom templates/outputs, missing auth, immutable previews, lost-response reconciliation, secret/mount rejection, fresh sessions, timeout/stop uncertainty, revocation before dispatch, symlink/hardlink rejection and Developer workspace separation. New sbx JSON shapes or unrecognized transport rules fail closed and need an adapter update.
