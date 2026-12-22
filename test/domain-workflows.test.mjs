import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../lib/platform-store.mjs';
import { WorkflowService, normalizeWorkflow, workflowDigest } from '../lib/domain-workflows.mjs';

function fixture(t, { filename = ':memory:', steps = 1, schedule, clock } = {}) {
  const store = new PlatformStore(filename); t.after(() => store.close());
  store.create('domains', { name: 'Synthetic publishing domain' }, 'domain-a');
  store.create('domains', { name: 'Other domain' }, 'domain-b');
  store.create('agents', { domainId: 'domain-a', name: 'Research', state: 'active', capabilities: ['research.read', 'context.read', 'artifact.write'] }, 'research');
  store.create('agents', { domainId: 'domain-a', name: 'Drafting', state: 'active', capabilities: ['social.draft', 'context.read', 'artifact.write'] }, 'drafting');
  store.create('agents', { domainId: 'domain-b', name: 'Other', state: 'active', capabilities: ['research.read', 'context.read', 'artifact.write'] }, 'other');
  const service = new WorkflowService({ store, ...(clock ? { now: clock } : {}) });
  const draft = { domainId: 'domain-a', name: 'Weekly preparation', objective: 'Prepare cited topics and drafts, without publication.', steps: [
    { id: 'research', name: 'Research', agentId: 'research', capabilities: ['research.read', 'context.read', 'artifact.write'], outputContract: { requiredFields: ['summary', 'topics'], maxTopics: 3 } },
    ...(steps > 1 ? [{ id: 'draft', name: 'Draft', agentId: 'drafting', capabilities: ['social.draft', 'context.read', 'artifact.write'] }] : []),
    { id: 'review', name: 'Owner review', kind: 'owner-review' }
  ], ...(schedule ? { schedule } : {}) };
  const saved = service.saveDraft(draft), preview = service.preview(saved.id);
  assert.equal(preview.valid, true);
  const workflow = service.activate(saved.id, { expectedRevision: saved.revision, previewDigest: preview.digest });
  return { store, service, workflow, draft };
}
function finish(service, runId, output = {}) {
  const claim = service.claim(runId); assert.equal(claim.status, 'claimed');
  const executing = service.markExecuting(runId, claim.attempt.id);
  return service.handoff(runId, { expectedRevision: executing.revision, attemptId: claim.attempt.id, result: { status: 'completed', summary: 'Cited preparation', topics: [], artifacts: [], ...output } });
}

test('activation binds the preview to current Agent grants and rejects cross-Domain routes', t => {
  const f = fixture(t);
  const changed = f.service.saveDraft({ ...f.draft, name: 'Changed' }, { id: f.workflow.id, expectedRevision: f.workflow.revision });
  const preview = f.service.preview(changed.id);
  const agent = f.store.get('agents', 'research'); f.store.put('agents', { ...agent, capabilities: [] }, agent.revision);
  assert.throws(() => f.service.activate(changed.id, { expectedRevision: changed.revision, previewDigest: preview.digest }), { code: 'workflow_not_ready' });
  const bad = f.service.preview({ ...f.draft, steps: [{ ...f.draft.steps[0], agentId: 'other' }, f.draft.steps.at(-1)] });
  assert.equal(bad.valid, false); assert.equal(bad.errors[0].code, 'cross_domain_agent');
});

test('unsupported privileges, active outputs, loops and widened limits fail validation', () => {
  const base = { domainId: 'a', name: 'Preparation', objective: 'Draft', steps: [{ id: 'a', name: 'Prepare', agentId: 'a' }, { id: 'review', name: 'Review', kind: 'owner-review' }] };
  assert.throws(() => normalizeWorkflow({ ...base, limits: { stepSeconds: 1201 } }), { code: 'invalid_workflow' });
  assert.throws(() => normalizeWorkflow({ ...base, limits: { maxRework: 3 } }), { code: 'invalid_workflow' });
  assert.throws(() => normalizeWorkflow({ ...base, steps: [{ ...base.steps[0], capabilities: ['social.publish'] }, base.steps[1]] }), { code: 'publication_out_of_scope' });
  assert.throws(() => normalizeWorkflow({ ...base, steps: [{ ...base.steps[0], outputContract: { mediaTypes: ['text/html'] } }, base.steps[1]] }), { code: 'unsafe_output_type' });
  assert.throws(() => normalizeWorkflow({ ...base, steps: [{ ...base.steps[0], kind: 'branch' }, base.steps[1]] }), { code: 'unsupported_workflow' });
});

test('admission and outbox are idempotent and active definitions stay pinned after draft edits', t => {
  const f = fixture(t), run = f.service.start(f.workflow.id, { idempotencyKey: 'same-request', input: { a: 1, b: 2 } });
  assert.equal(f.service.start(f.workflow.id, { idempotencyKey: 'same-request', input: { b: 2, a: 1 } }).id, run.id);
  assert.throws(() => f.service.start(f.workflow.id, { idempotencyKey: 'same-request', input: { a: 2 } }), { code: 'idempotency_conflict' });
  f.service.saveDraft({ ...f.draft, objective: 'Different draft objective' }, { id: f.workflow.id, expectedRevision: f.workflow.revision });
  assert.equal(f.service.getRun(run.id).definition.objective, f.draft.objective);
  assert.equal(f.store.listOutbox().filter(item => item.type === 'workflow.start').length, 1);
});

test('one fenced slot prevents concurrent runs and is held for unknown execution', t => {
  const f = fixture(t), a = f.service.start(f.workflow.id, { idempotencyKey: 'first-run' }), b = f.service.start(f.workflow.id, { idempotencyKey: 'second-run' });
  const claim = f.service.claim(a.id);
  const replay = f.service.claim(a.id);
  assert.equal(replay.attempt.id, claim.attempt.id); assert.equal(replay.attempt.deadline, claim.attempt.deadline); assert.equal(replay.attempt.fence, claim.attempt.fence);
  f.service.markExecuting(a.id, claim.attempt.id);
  assert.equal(f.service.claim(b.id).status, 'busy');
  assert.throws(() => f.service.markExecuting(a.id, claim.attempt.id), { code: 'stale_attempt' });
  f.service.failAttempt(a.id, claim.attempt.id, { message: 'Lost remote response' });
  assert.equal(f.service.claim(b.id).status, 'busy');
  assert.equal(f.store.get('workflowSlots', 'global').status, 'reconciliation_required');
  f.service.failAttempt(a.id, claim.attempt.id, { message: 'Operator confirmed termination', executionStopped: true });
  assert.equal(f.service.claim(b.id).status, 'claimed');
});

test('automatic handoff seals immutable evidence, rechecks recipient and never grants its powers to producer', t => {
  const f = fixture(t, { steps: 2 }), run = f.service.start(f.workflow.id, { idempotencyKey: 'handoff-run' });
  const next = finish(f.service, run.id);
  assert.equal(next.status, 'queued'); assert.equal(next.stepIndex, 1);
  const sealed = f.store.get('handoffs', next.results[0].handoffId);
  assert.equal(sealed.sourceAgentId, 'research'); assert.equal(sealed.targetAgentId, 'drafting');
  const { id, revision, createdAt, updatedAt, digest, status, ...spec } = sealed;
  assert.equal(workflowDigest(spec), digest);
  const recipient = f.store.get('agents', 'drafting'); f.store.put('agents', { ...recipient, state: 'suspended' }, recipient.revision);
  assert.throws(() => f.service.claim(run.id), { code: 'workflow_authority_changed' });
  assert.deepEqual(f.store.get('agents', 'research').capabilities, ['research.read', 'context.read', 'artifact.write']);
});

test('exact owner review survives journal reopen and does not authorize publication', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'home-lab-workflows-')); t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, 'platform.sqlite');
  const f = fixture(t, { filename }), run = f.service.start(f.workflow.id, { idempotencyKey: 'durable-review' });
  const waiting = finish(f.service, run.id);
  const otherStore = new PlatformStore(filename); t.after(() => otherStore.close());
  const service = new WorkflowService({ store: otherStore });
  assert.equal(service.getRun(run.id).reviewDigest, waiting.reviewDigest);
  assert.throws(() => service.review(run.id, { expectedRevision: waiting.revision, actionDigest: 'forged', choice: 'accept' }), { code: 'stale_review' });
  const accepted = service.review(run.id, { expectedRevision: waiting.revision, actionDigest: waiting.reviewDigest, choice: 'accept' });
  assert.equal(accepted.status, 'accepted'); assert.equal(accepted.publication, undefined);
  assert.equal(otherStore.listOutbox().filter(item => item.type === 'workflow.signal').length, 1);
});

test('rework preserves history and stops after the activated two-cycle limit', t => {
  const f = fixture(t), run = f.service.start(f.workflow.id, { idempotencyKey: 'bounded-rework' });
  let waiting = finish(f.service, run.id);
  for (let index = 0; index < 2; index++) {
    f.service.review(run.id, { expectedRevision: waiting.revision, actionDigest: waiting.reviewDigest, choice: 'rework', note: 'Revise the proposal.' });
    waiting = finish(f.service, run.id);
  }
  assert.equal(waiting.results.length, 3); assert.equal(new Set(waiting.attempts.map(item => item.id)).size, 3);
  assert.throws(() => f.service.review(run.id, { expectedRevision: waiting.revision, actionDigest: waiting.reviewDigest, choice: 'rework' }), { code: 'rework_exhausted' });
});

test('deadline is fixed across attempts and late or blocking output cannot auto-handoff', t => {
  let now = new Date('2026-12-18T10:00:00Z'); const f = fixture(t, { clock: () => now });
  const run = f.service.start(f.workflow.id, { idempotencyKey: 'deadline-test' }), claim = f.service.claim(run.id);
  now = new Date('2026-12-18T10:21:00Z');
  assert.throws(() => f.service.handoff(run.id, { expectedRevision: claim.run.revision, attemptId: claim.attempt.id, result: { status: 'completed', summary: 'Late', topics: [] } }), { code: 'step_deadline' });
  f.service.failAttempt(run.id, claim.attempt.id, { executionStopped: true });
  const second = f.service.start(f.workflow.id, { idempotencyKey: 'blocking-test' });
  const waiting = finish(f.service, second.id, { openQuestions: [{ question: 'Source missing', blocking: true }] });
  assert.equal(waiting.status, 'waiting_answer');
  assert.equal(f.service.claim(second.id).status, 'waiting_answer');
  assert.equal(f.store.get('handoffs', waiting.results[0].handoffId).status, 'blocked');
  const review = changes => f.service.review(second.id, { expectedRevision: waiting.revision, actionDigest: waiting.reviewDigest, choice: 'rework', ...changes });
  assert.throws(() => review({ choice: 'accept' }), { code: 'answer_required' });
  assert.throws(() => review({ note: '   ' }), { code: 'answer_required' });
  assert.throws(() => review({ note: 'Try again', targetStepId: 'other' }), { code: 'answer_required' });
  assert.throws(() => review({ note: 'Try again', actionDigest: 'another' }), { code: 'stale_review' });
  const queued = review({ note: 'Use only available sources' });
  assert.equal(queued.status, 'queued');
  assert.equal(queued.stepIndex, 0);
  assert.equal(queued.reworkCount, 1);
  assert.equal(queued.decisions[0].answersAttemptId, waiting.results[0].attemptId);
  assert.throws(() => review({ note: 'Again' }), { code: 'revision_conflict' });
  assert.equal(finish(f.service, second.id).status, 'waiting_review');
  assert.equal(f.store.get('workflowSlots', 'global').attemptId, null);
});

test('weekly schedules use explicit timezone and stale or superseded occurrences do not run', t => {
  const now = new Date('2026-12-18T10:00:00Z'); const f = fixture(t, { clock: () => now, schedule: { cron: '0 9 * * 1', timezone: 'Europe/Madrid' } });
  const schedule = f.store.list('schedules')[0];
  assert.equal(schedule.configuration.timezone, 'Europe/Madrid');
  const args = { scheduleId: schedule.id, workflowRevisionId: schedule.workflowRevisionId, occurrenceId: 'first', scheduledAt: '2026-12-18T09:00:00Z', engineWorkflowId: 'schedule-run' };
  const admitted = f.service.admitScheduled(args);
  assert.equal(f.service.admitScheduled(args).id, admitted.id);
  assert.equal(f.service.admitScheduled({ ...args, occurrenceId: 'old', scheduledAt: '2026-12-15T09:00:00Z' }).reason, 'stale_occurrence');
  assert.equal(f.service.admitScheduled({ ...args, workflowRevisionId: 'other' }).reason, 'schedule_superseded');
});

test('owner can pause scheduling after an Agent is suspended without changing historical runs', t => {
  const f = fixture(t, { schedule: { cron: '0 9 * * 1', timezone: 'Europe/Madrid' } });
  const run = f.service.start(f.workflow.id, { idempotencyKey: 'preserve-review' });
  const waiting = finish(f.service, run.id);
  const agent = f.store.get('agents', 'research');
  f.store.put('agents', { ...agent, state: 'suspended' }, agent.revision);
  const previous = f.store.list('schedules')[0];
  const paused = f.service.pauseSchedule(f.workflow.id, { expectedRevision: previous.revision });
  assert.equal(paused.enabled, false); assert.equal(paused.status, 'paused');
  assert.equal(paused.dispatchStatus, 'pending');
  assert.equal(paused.workflowRevisionId, previous.workflowRevisionId);
  assert.deepEqual(f.service.getRun(run.id), waiting);
  assert.deepEqual(f.store.get('workflows', f.workflow.id), f.workflow);
  const delivery = f.store.listOutbox().filter(entry => entry.type === 'workflow.schedule').at(-1);
  assert.deepEqual(delivery.input, { scheduleId: paused.id, revision: paused.revision });
  assert.throws(() => f.service.pauseSchedule(f.workflow.id, { expectedRevision: previous.revision }), { code: 'revision_conflict' });
  assert.equal(f.service.admitScheduled({ scheduleId: paused.id, workflowRevisionId: paused.workflowRevisionId, occurrenceId: 'paused-tick', scheduledAt: new Date().toISOString() }).reason, 'schedule_superseded');
});
