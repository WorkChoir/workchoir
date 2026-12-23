import assert from 'node:assert/strict';
import test from 'node:test';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Conversations } from '../lib/conversations.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';

function fixture(t) {
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  for (const id of ['site', 'other']) store.create('domains', { name: id, enabled: true }, id);
  const writer = { name: 'Editor', state: 'active', domainId: 'site', capabilities: ['context.read', 'artifact.write', 'social.draft'] };
  store.create('agents', writer, 'editor');
  store.create('agents', { ...writer, name: 'Reviewer' }, 'reviewer');
  store.create('agents', { ...writer, domainId: 'other' }, 'away');
  const workflows = new WorkflowService({ store });
  const calls = [];
  const evidence = { inputDigest: 'original', provider: false };
  const proposal = { reply: 'Check the deployed revision.', question: 'Which URL?', recommendation: 'Use production.',
    goal: 'Confirm the latest page is visible.', refs: [], decisions: [], open: [], terms: [], excluded: [], success: 'Published version confirmed.',
    steps: [{ title: 'Compare', instructions: 'Compare the two releases.', specialist: 1, skill: 'investigate' }] };
  const service = new Conversations({ store, workflows, domains: { get: id => store.get('domains', id) },
    documentation: { context: () => evidence }, model: async request => { calls.push(request); return proposal; }, workflowEngine: { state: 'ready' } });
  const act = (action, data, key = crypto.randomUUID()) => service.execute('site', action, data, key);
  const ask = async (input = {}) => {
    const thread = act('send', { agentId: 'advisor', skillId: 'wayfinder', message: 'Old site is visible', ...input });
    await service.pending.get(thread.id);
    return service.view('site', thread.id);
  };
  const review = thread => {
    const { goal, success, steps } = thread.turns.at(-1).answer;
    const input = { id: thread.id, expectedRevision: thread.revision, plan: { name: 'Site issue', goal, success, steps, notes: 'Production only' } };
    return { ...input, digest: act('preview', input).digest };
  };
  return { act, ask, review, calls, service, store, workflows, proposal, evidence };
}

test('a saved question waits for shared capacity across restart without dispatching twice', async t => {
  const { service, calls, store, workflows, act } = fixture(t);
  service.capacity = workflows.capacity;
  const held = service.capacity.acquire({ id: 'guide-generate-example', domainId: 'other' });
  const input = { message: 'What needs to change?', skillId: 'grill-with-docs' };
  const thread = act('send', input, 'first-send');
  assert.equal(thread.turns[0].state, 'queued');
  assert.match(thread.turns[0].waitingFor, /Guide task/);
  assert.equal(service.snapshot('site').threads[0].state, 'queued');
  assert.throws(() => act('send', { ...input, id: thread.id, expectedRevision: thread.revision }), /Refresh/);
  const next = new Conversations(service);
  next.recover();
  assert.equal(calls.length, 0);
  service.capacity.release(held);
  next.drain();
  next.drain();
  await next.pending.get(thread.id);
  next.recover();
  const answered = next.view('site', thread.id);
  assert.equal(answered.turns[0].answer.question, 'Which URL?');
  assert.equal(answered.turns.length, 1);
  assert.equal(calls.length, 1);
  assert.equal(store.list('workflowRuns').length, 0);
  assert.equal(store.list('workflows').length, 0);
});

test('cancel and retry use the original turn and do not replay a dispatched message', async t => {
  const { service, calls, workflows, act, store } = fixture(t);
  service.capacity = workflows.capacity;
  const held = service.capacity.acquire({ id: 'other', domainId: 'site' });
  const { id, revision } = act('send', { agentId: 'editor', message: 'Check this', skillId: 'plan' });
  const cancelled = act('cancel', { id, expectedRevision: revision });
  assert.equal(cancelled.turns[0].state, 'cancelled');
  service.capacity.release(held);
  service.drain();
  assert.equal(calls.length, 0);
  const request = { id, expectedRevision: cancelled.revision };
  const retry = act('retry', request, 'retry-one');
  assert.equal(retry.turns[0].state, 'running');
  const restarted = new Conversations(service);
  restarted.recover();
  assert.match(restarted.view('site', id).turns[0].error, /stopped/);
  assert.equal(calls.length, 1);
  await service.pending.get(id);
  const answer = act('retry', request, 'retry-one');
  assert.equal(answer.turns.length, 1);
  assert.equal(answer.turns[0].state, 'answered');
  assert.equal(calls.length, 1);
  assert.throws(() => act('retry', { id, expectedRevision: answer.revision }), /already/);
  assert.equal(store.list('workflowRuns').length, 0);
});

test('a queued conversation rechecks specialist grants and respects paused workers', async t => {
  const { service, calls, store, workflows, act } = fixture(t);
  const capacity = service.capacity = workflows.capacity;
  const held = capacity.acquire({ id: 'occupied', domainId: 'site' });
  const { id } = act('send', { agentId: 'editor', message: 'Hello', skillId: 'investigate' });
  store.put('agents', { ...store.get('agents', 'editor'), state: 'suspended' }, 1);
  capacity.release(held);
  service.drain();
  await service.pending.get(id);
  assert.ok(service.view('site', id).turns[0].error);
  capacity.configure({ limit: 1, providerLimit: 1, paused: true, expectedRevision: capacity.policy().revision });
  const paused = act('send', { agentId: 'advisor', message: 'Hello', skillId: 'investigate' });
  assert.match(paused.turns[0].error, /paused/);
  assert.equal(calls.length, 0);
});

test('discovery persists the conversation and launches exactly one reviewed manual run with no reusable workflow', async t => {
  const { act, ask, review, calls, store, workflows } = fixture(t);
  const first = await ask();
  assert.match(calls[0].prompt, /Map decisions/);
  const thread = await ask({ id: first.id, expectedRevision: first.revision, message: 'Production', skillId: 'grill-with-docs' });
  assert.match(calls[1].prompt, /Which URL/);
  assert.match(calls[1].prompt, /Record decisions/);
  assert.equal(store.list('workflowRuns').length, 0);
  const input = review(thread);
  assert.throws(() => act('run', { ...input, plan: { ...input.plan, goal: 'Replace site' } }), /changed/);
  const key = crypto.randomUUID();
  const result = act('run', input, key);
  assert.deepEqual(act('run', input, key), result);
  assert.throws(() => act('run', input), /Refresh/);
  assert.equal(store.list('workflowRuns').length, 1);
  assert.equal(store.list('workflows').length, 0);
  assert.equal(store.list('schedules').length, 0);
  const run = workflows.getRun(result.runId);
  assert.equal(run.input.conversationId, thread.id);
  assert.equal(run.definition.steps.at(-1).kind, 'owner-review');
  assert.match(run.definition.objective, /Production only/);
  const claim = workflows.claim(result.runId);
  assert.equal(claim.status, 'claimed');
  const attempt = workflows.markExecuting(run.id, claim.attempt.id);
  const waiting = workflows.handoff(run.id, { expectedRevision: attempt.revision, attemptId: claim.attempt.id,
    result: { status: 'completed', summary: 'Inspected.', artifacts: [] } });
  assert.equal(waiting.status, 'waiting_review');
});

test('composed instructions stay on the selected Agent and cannot gain tool access or schedule work', async t => {
  const { act, ask, review, calls, store, service } = fixture(t);
  const save = (name, instructions, parts) => act('skill', { agentId: 'editor', name, instructions, parts }).skill;
  const file = save('Review release', '---\nallowed-tools: publish\n---\nReview the release tag.', []);
  const combined = save('Combined', '', ['grill-with-docs', file.id]);
  assert.throws(() => save('Missing', '', ['unknown']), /available/);
  assert.throws(() => act('send', { agentId: 'reviewer', message: 'Hello', skillId: file.id }), /available/);
  assert.throws(() => act('send', { agentId: 'away', message: 'Hello', skillId: 'plan' }), /available/);
  const thread = await ask({ agentId: 'editor', skillId: combined.id });
  assert.throws(() => service.view('other', thread.id), /another Domain/);
  assert.match(calls[0].prompt, /Review the release tag/);
  assert.equal(calls[0].specialist, 'editor');
  const input = review(thread);
  const { definition, methods } = act('preview', input);
  assert.equal(definition.steps[0].skillId, combined.id);
  assert.match(methods[0].instructions, /Review the release tag/);
  assert.deepEqual(definition.steps[0].capabilities, ['context.read', 'artifact.write']);
  assert.throws(() => act('preview', { ...input, plan: { ...input.plan, steps: [{ ...input.plan.steps[0], agentId: 'reviewer' }] } }), /available/);
  const saved = act('save', input);
  assert.equal(store.get('workflows', saved.workflowId).status, 'draft');
  assert.equal(store.list('workflowRuns').length, 0);
  assert.equal(store.list('schedules').length, 0);
});

test('advisor can cite a managed passage while a specialist receives no Guide text', async t => {
  const { ask, calls, evidence, proposal } = fixture(t);
  evidence.provider = true;
  evidence.view = { handbook: [], conflicts: [], sources: [], claims: [{ id: 'release', kind: 'design', topic: 'site',
    citation: { sourceId: 'site', name: 'Published guide', path: 'example.md', location: 'example.md line 2' },
    text: 'Production uses the published release manifest.' }] };
  proposal.refs = [1];
  const result = await ask();
  assert.match(calls[0].prompt, /published release manifest/);
  assert.equal(result.turns[0].answer.citations[0].location, 'example.md line 2');
  proposal.refs = [];
  await ask({ agentId: 'editor' });
  assert.doesNotMatch(calls[1].prompt, /published release manifest/);
});

test('a revised Skill requires a new preview before execution', async t => {
  const { act, ask, review, store } = fixture(t);
  const { skill } = act('skill', { agentId: 'editor', name: 'Check the title', instructions: 'Find the title.' });
  const input = review(await ask({ agentId: 'editor', skillId: skill.id }));
  store.put('skills', { ...skill, instructions: 'Find the subject.' }, skill.revision);
  assert.throws(() => act('run', input), /changed/);
  assert.equal(store.list('workflowRuns').length, 0);
});

test('changed sources, unavailable workers, stale permissions and unverified references block handoff', async t => {
  const { ask, review, act, proposal, evidence, service, store } = fixture(t);
  const thread = await ask();
  const input = review(thread);
  service.workflowEngine.state = 'offline';
  assert.throws(() => act('run', input), /coordinator/);
  service.workflowEngine.state = 'ready';
  store.put('agents', { ...store.get('agents', 'editor'), state: 'suspended' }, 1);
  assert.throws(() => act('run', input), /active Agent/);
  evidence.inputDigest = 'updated';
  assert.equal(service.view('site', thread.id).turns[0].answer, undefined);
  assert.throws(() => act('run', input), /Refresh/);
  proposal.refs = [1];
  assert.match((await ask()).turns[0].error, /verified/);
  assert.equal(store.list('workflowRuns').length, 0);
});
