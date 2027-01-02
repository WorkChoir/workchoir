# Review one excerpt with an ACP Agent

An embedding host can ask a second coding client for advice about an excerpt. This optional server API runs one text turn using Agent Client Protocol (ACP) v1. A successful answer is untrusted advice. It cannot change a repository, certify Evidence, select work, approve a patch or trigger a release.

The adapter ships disabled. It has no command launcher, provider credentials, HTTP endpoint or default peer. The host supplies an authenticated, isolated transport and enforces the spending limit. Skip this integration if your host cannot guarantee those boundaries. See the [runtime isolation guide](../agent-runtime.md).

## Try a synthetic review

Run `node --import ./test/fixtures/isolate.mjs --test test/acp-review.test.mjs` to exercise a [complete in-memory transport](../test/acp-review.test.mjs). No network, external Agent or key is needed. The following example accepts a trusted transport factory from your server. It approves only the fixed synthetic question below.

```js
import { createACPReviewer } from './server.mjs';

export async function practiceReview(openTransport, signal) {
  const sample = Object.freeze({
    domainId: 'demo',
    requestId: 'practice-1',
    question: 'Does the sample meet the stated goal?',
    context: 'Goal: two pages. Sample: one page.'
  });
  const reviewer = createACPReviewer({
    domainId: sample.domainId,
    agent: { name: 'practice', version: '1.2.3' },
    budgetUsd: 0.10,
    timeoutMs: 30000,
    authorize(scope) {
      if (!Object.entries(sample).every(([key, value]) => scope[key] === value)) return null;
      return { digest: scope.digest, basis: 'synthetic' };
    },
    openTransport
  });
  return reviewer.review({ ...sample, signal });
}
```

Successful results include `domainId`, `requestId`, `agent`, the packet `digest`, host-measured `costUsd` and plain-text `advice`. Render advice as text. Never execute it or feed it to a privileged tool.

## Bind a real review

1. On the server, choose one registered Agent name and version, an allowed Domain, a positive dollar cap and a timeout from 1 through 120,000 ms. Reserve capacity and the budget using a unique request ID. The reviewer accepts one attempt. Deduplicate IDs in your durable ledger across processes and restarts.
2. Collect an explicit question of up to 4,096 UTF-8 bytes and a redacted excerpt of up to 32,768 bytes. The adapter does not fetch files, Case history or secrets. Check the recipient, retention policy and source access before sharing.
3. Have the host's `authorize(scope)` compare the immutable packet against a single-use decision from the authenticated owner. The packet binds the operation, Domain, request ID, pinned Agent, budget, deadline duration, question and excerpt. Atomically consume the approved digest and return `{ digest: scope.digest, basis: 'owner-approved' }` only on an exact match. Return null for missing or revoked decisions. Reserve `synthetic` for fixed fixtures. Never accept these fields from a peer, model or web form.
4. Instantiate a new reviewer for each new request. Pass an optional `AbortSignal` to `review`. Use the host ledger to account for failures and partial attempts. Do not retry an uncertain stop automatically.

## Supply an isolated transport

The [adapter](../lib/acp-review.mjs) calls `openTransport(contract, callbacks)` after approval. This synchronous factory returns a disposable handle before starting asynchronous work. Connect lazily on the first request. If construction throws it must leave no live resources. The contract contains the approved identity, Domain, request ID, cost and time limits, approval basis and digest. Excerpt text goes only in the prompt after the identity checks.

- Authenticate and pin the actual peer independently of its self-reported version. Run in a fresh sandbox with an empty `/workspace/empty`, no host files or inherited tools, no ambient credentials and no network beyond the approved model connection. Enforce budget and wall-clock limits outside ACP. Return trusted handle fields `isolated: true`, `toolsDisabled: true`, `agent: { name, version }` and `budgetUsd` only after configuring those protections. Protocol flags alone cannot constrain the Agent's own process.
- Implement `request(method, params)` and `notify(method, params)` over your authenticated JSON-RPC transport. Resolve requests with the decoded result or reject on error. Match IDs, cap frame sizes, reject malformed input and preserve ordering. Forward peer notifications to `callbacks.onNotification(method, params)`. For each client request, send the result or error envelope returned by `callbacks.onRequest(method, params)` with the original ID. No default file, terminal, permission or extension handlers may be active.
- Implement `close()` independently of the peer. Shut down the sandbox and account for usage even after cancellation. Return `{ stopped: true, costUsd }` only after verifying termination and actual spend. Missing stop confirmation (`acp_stop_unknown`) or invalid accounting (`acp_budget`) withholds the answer. Quarantine capacity or budget as appropriate until the host reconciles the ledger. Bound cleanup separately from the review timeout. The adapter waits up to 250 ms each for cancel and optional session close, then up to two seconds for host confirmation.

The client advertises disabled file and terminal capabilities during [initialization](https://agentclientprotocol.com/protocol/v1/initialization) and opens a [new session with no MCP servers](https://agentclientprotocol.com/protocol/v1/session-setup). It accepts only text from the active session, up to 16,384 UTF-8 bytes and 2,048 session updates. Thoughts and metadata are discarded. Tool attempts and [permission requests](https://agentclientprotocol.com/protocol/v1/tool-calls) interrupt the review. Only a complete [prompt turn](https://agentclientprotocol.com/protocol/v1/prompt-turn) ending with `end_turn` qualifies. Interrupted prompts receive a cancellation notification. Session close is requested only when supported. Host shutdown is always required.
