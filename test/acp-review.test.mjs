import test from 'node:test';
import assert from 'node:assert/strict';
import { createACPReviewer } from '../lib/acp-review.mjs';

const agent = { name: 'practice', version: '1.2.3' };
const packet = { domainId: 'demo', requestId: 'r1', question: 'Does the sample meet the goal?', context: 'SAMPLE-ONLY' };
const never = () => new Promise(() => {});
function fixture(overrides = {}) {
  const events = [], sessionId = 's1';
  let approved, contract;
  const reviewer = createACPReviewer({
    agent, domainId: 'demo', budgetUsd: 0.1, timeoutMs: 2000,
    authorize(scope) {
      approved = scope;
      return { digest: scope.digest, basis: 'synthetic' };
    },
    openTransport(scope, client) {
      contract = scope;
      overrides.onOpen?.(client);
      return {
        isolated: true, toolsDisabled: true, budgetUsd: 0.1, agent,
        request(method, params) {
          events.push([method, params]);
          if (method === 'initialize') return { protocolVersion: 1, agentInfo: agent,
            agentCapabilities: { sessionCapabilities: { close: {} } }, ...overrides.init };
          if (method === 'session/new') return { sessionId };
          if (method === 'session/prompt') {
            if (overrides.prompt) return overrides.prompt(client);
            for (const [kind, text] of [['agent_message_chunk', 'First '], ['agent_thought_chunk', 'OMIT'],
              ['agent_message_chunk', 'last.']]) {
              client.onNotification('session/update', { sessionId, update: { sessionUpdate: kind, content: { type: 'text', text } } });
            }
            return { stopReason: overrides.stopReason || 'end_turn' };
          }
          if (method === 'session/close') return overrides.onClose?.(client) ?? {};
          throw new Error('Unsupported request.');
        },
        notify(method, params) { events.push([method, params]); },
        close() { events.push(['dispose']); return { stopped: true, costUsd: 0.04, ...overrides.receipt }; },
        ...overrides.transport,
      };
    },
    ...overrides.host,
  });
  return { reviewer, events, methods: () => events.map(e => e[0]), approved: () => approved,
    contract: () => contract };
}

test('ACP runs a single approved v1 turn in an empty session and returns bounded advice after host shutdown', async () => {
  const f = fixture();
  const result = await f.reviewer.review(packet);
  assert.deepEqual(result, { domainId: 'demo', requestId: 'r1', agent, digest: f.approved().digest,
    costUsd: 0.04, advice: 'First last.' });
  assert.equal(f.approved().context, packet.context);
  assert.equal(f.approved().question, packet.question);
  assert.equal(f.approved().budgetUsd, 0.1);
  assert.equal(f.contract().basis, 'synthetic');
  assert.equal(f.contract().context, undefined);
  assert.equal(f.contract().digest, result.digest);
  assert.deepEqual(f.methods(), ['initialize', 'session/new', 'session/prompt', 'session/close', 'dispose']);
  assert.deepEqual(f.events[0][1].clientCapabilities, { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.deepEqual(f.events[1][1], { cwd: '/workspace/empty', mcpServers: [] });
  assert.equal(f.events[2][1].sessionId, 's1');
  assert.equal(f.events[2][1].prompt.length, 1);
  assert.match(f.events[2][1].prompt[0].text, /SAMPLE-ONLY/);
  await assert.rejects(f.reviewer.review(packet), { code: 'acp_consumed' });
  const noClose = fixture({ init: { agentCapabilities: {} } });
  await noClose.reviewer.review(packet);
  assert.deepEqual(noClose.methods(), ['initialize', 'session/new', 'session/prompt', 'dispose']);
});

test('authorization must come from the host and cover the exact input, version, request and spend', async () => {
  assert.throws(() => fixture({ host: { budgetUsd: 0 } }), { code: 'acp_configuration' });
  const f = fixture();
  for (const change of [{ domainId: 'other' }, { approved: true }, { context: '' }, { context: '🐈'.repeat(8193) },
    { command: 'ignored' }, { budgetUsd: 999 }, { question: ' ' }, { agent }]) {
    await assert.rejects(f.reviewer.review({ ...packet, ...change }), { code: 'acp_scope' });
    assert.equal(f.approved(), undefined);
  }
  const { digest } = await f.reviewer.review(packet);
  const approval = { digest, basis: 'owner-approved' };
  const host = { authorize: () => approval };
  for (const change of [{ context: 'Changed' }, { requestId: 'r2' }, { question: 'Other' }]) {
    const replay = fixture({ host });
    await assert.rejects(replay.reviewer.review({ ...packet, ...change }), { code: 'acp_approval' });
    assert.equal(replay.contract(), undefined);
  }
  for (const change of [{ agent: { ...agent, version: '2' } }, { budgetUsd: 1 }, { timeoutMs: 4000 },
    { authorize: () => ({ digest, basis: 'agent-approved' }) }]) {
    const replay = fixture({ host: { ...host, ...change } });
    await assert.rejects(replay.reviewer.review(packet), { code: 'acp_approval' });
    assert.equal(replay.contract(), undefined);
  }
  const approved = fixture({ host });
  await approved.reviewer.review(packet);
  assert.equal(approved.contract().basis, 'owner-approved');
});

test('transport isolation, cost cap, tools and both identities are checked before disclosing the excerpt', async () => {
  for (const transport of [{ isolated: false }, { toolsDisabled: false }, { budgetUsd: 9 }, { agent: { name: 'different' } }]) {
    const f = fixture({ transport });
    await assert.rejects(f.reviewer.review(packet), { code: 'acp_transport' });
    assert.deepEqual(f.methods(), ['dispose']);
  }
  for (const init of [{ protocolVersion: 2 }, { agentInfo: undefined }, { agentInfo: { ...agent, version: '2' } }]) {
    const f = fixture({ init });
    await assert.rejects(f.reviewer.review(packet), { code: 'acp_identity' });
    assert.deepEqual(f.methods(), ['initialize', 'dispose']);
  }
});

test('no file, terminal, permission or extension request succeeds, even when the peer hangs', async () => {
  for (const method of ['session/request_permission', 'fs/read_text_file', 'fs/write_text_file', 'terminal/create', '_other']) {
    let reply;
    const f = fixture({ prompt(client) {
      reply = client.onRequest(method, { sessionId: 's1', options: [{ kind: 'allow_always' }] });
      return never();
    } });
    await assert.rejects(f.reviewer.review(packet), { code: 'acp_operation' });
    if (method === 'session/request_permission') assert.deepEqual(reply.result, { outcome: { outcome: 'cancelled' } });
    else assert.equal(reply.error.code, -32601);
    assert.deepEqual(f.events.slice(-3), [['session/cancel', { sessionId: 's1' }], ['session/close', { sessionId: 's1' }], ['dispose']]);
  }
});

test('partial, misrouted, tool and oversized replies are withheld', async () => {
  const chunk = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'a' } };
  for (const params of [{ sessionId: 'other', update: chunk }, { update: { sessionUpdate: 'tool_call' } },
    { update: { ...chunk, content: { type: 'image' } } },
    { update: { ...chunk, content: { type: 'text', text: 'x'.repeat(16385) } } }]) {
    const f = fixture({ prompt(client) {
      client.onNotification('session/update', { sessionId: 's1', ...params });
      return { stopReason: 'end_turn' };
    } });
    await assert.rejects(f.reviewer.review(packet), { code: 'acp_operation' });
    assert.equal(f.methods().at(-1), 'dispose');
  }
  const partial = fixture({ stopReason: 'max_tokens' });
  await assert.rejects(partial.reviewer.review(packet), { code: 'acp_incomplete' });
});

test('timeouts and owner cancellation attempt peer cancellation and always reach host shutdown', async () => {
  const controller = new AbortController();
  const f = fixture({ prompt() { controller.abort(); return never(); } });
  await assert.rejects(f.reviewer.review({ ...packet, signal: controller.signal }), { code: 'acp_cancelled' });
  assert.deepEqual(f.methods().slice(-3), ['session/cancel', 'session/close', 'dispose']);
  const before = fixture();
  await assert.rejects(before.reviewer.review({ ...packet, signal: controller.signal }), { code: 'acp_cancelled' });
  assert.equal(before.contract(), undefined);
  const timeout = fixture({ host: { timeoutMs: 10 }, prompt: never });
  await assert.rejects(timeout.reviewer.review(packet), { code: 'acp_timeout' });
  assert.deepEqual(timeout.methods().slice(-3), ['session/cancel', 'session/close', 'dispose']);
});

test('unconfirmed exits and unaccounted cost override any answer. Provider errors stay private', async () => {
  for (const receipt of [{ costUsd: -1 }, { costUsd: undefined }, { costUsd: 0.2 }, { stopped: false }]) {
    const f = fixture({ receipt });
    await assert.rejects(f.reviewer.review(packet), { code: receipt.stopped === false ? 'acp_stop_unknown' : 'acp_budget' });
  }
  const f = fixture({ prompt() { throw new Error('PRIVATE'); } });
  await assert.rejects(f.reviewer.review(packet), err => err.code === 'acp_failed' && !err.message.includes('PRIVATE'));
  assert.equal(f.methods().at(-1), 'dispose');
});

test('denials during setup prevent initialization and late denials invalidate a completed turn', async () => {
  const request = client => client.onRequest('terminal/create', {});
  const early = fixture({ onOpen: request });
  await assert.rejects(early.reviewer.review(packet), { code: 'acp_operation' });
  assert.deepEqual(early.methods(), ['dispose']);
  const late = fixture({ onClose: request });
  await assert.rejects(late.reviewer.review(packet), { code: 'acp_operation' });
  assert.deepEqual(late.methods(), ['initialize', 'session/new', 'session/prompt', 'session/close', 'dispose']);
});
