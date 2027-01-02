import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { PlatformStore } from '../lib/platform-store.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';
import { createWorkflowActivities, TemporalWorkflowEngine } from '../lib/workflow-engine.mjs';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { ScheduleClient } from '@temporalio/client';

async function fixture(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-engine-')); t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new PlatformStore(join(dataDir, 'platform.sqlite')); t.after(() => store.close());
  store.create('domains', { name: 'Publishing', resources: [{ id: 'repository-a', kind: 'repository', enabled: true, repositoryPath: '/synthetic/repository', bindingDigest: 'approved-binding' }] }, 'domain-a');
  store.create('agents', { domainId: 'domain-a', name: 'Writer', purpose: 'Prepare practical engineering proposals.', boundaries: 'Label uncertainty.', roleTemplateSnapshot: { purpose: 'Communicate evidence.', boundaries: 'Keep source attribution.' }, state: 'active', ...(options.designer ? { roleTemplateId: 'custom', roleTemplateSnapshot: { baseRoleTemplateId: 'designer' } } : {}), capabilities: ['artifact.write', 'context.read', 'research.read', 'code.prepare'] }, 'writer');
  const service = new WorkflowService({ store });
  const record = service.saveDraft({ domainId: 'domain-a', name: 'Editorial', objective: 'Prepare reviewable content.', steps: [
    { id: 'prepare', name: 'Prepare', agentId: 'writer', capabilities: ['context.read', 'artifact.write', ...(options.research ? ['research.read'] : []), ...(options.code ? ['code.prepare'] : [])], ...(options.code ? { repositoryBindingId: 'repository-a' } : {}), outputContract: { mediaTypes: options.designer ? ['text/markdown', 'image/png'] : ['text/markdown'], requiredFields: ['summary'] } },
    ...(options.steps === 2 ? [{ id: 'draft', name: 'Draft from evidence', agentId: 'writer', capabilities: ['context.read', 'artifact.write'], outputContract: { mediaTypes: ['text/markdown'], requiredFields: ['summary'] } }] : []),
    { id: 'review', name: 'Review', kind: 'owner-review' }
  ], ...(options.research ? { sourcePolicy: { urls: ['https://example.invalid/source'] } } : {}), ...(options.schedule ? { schedule: { cron: '30 9 * * 1', timezone: 'Europe/Madrid' } } : {}) });
  const preview = service.preview(record.id), workflow = service.activate(record.id, { expectedRevision: record.revision, previewDigest: preview.digest });
  const run = service.start(workflow.id, { idempotencyKey: 'fixture-run' });
  return { dataDir, store, service, workflow, run };
}
const output = { status: 'completed', summary: 'A reviewable content proposal', artifacts: [{ path: 'proposal.md', mediaType: 'text/markdown' }] };
function writer(change = async () => {}) {
  return { async execute(agent, input) { await writeFile(join(input.outputPath, 'proposal.md'), '# Proposal\n\nSynthetic content.\n'); await writeFile(join(input.outputPath, 'result.json'), JSON.stringify(output)); await change(input); return { code: 0, executionStopped: true }; } };
}

function proposedLayout(title, background = '#ffffff') {
  function page(width) {
    return { height: 900, background, layers: [
      { x: 0, y: 0, width, height: 80, color: '#06361E' },
      { x: 18, y: 22, text: title, weight: 600, size: 36, color: '#FFFFFF' },
      { x: 20, y: 124, text: 'Read the story', size: 20, color: '#003344' }
    ] };
  }
  return { title, desktop: page(1280), mobile: page(390) };
}

test('Designer proposals render distinct desktop and mobile images and bind them to the receipt', async t => {
  const f = await fixture(t, { designer: true });
  const definition = structuredClone(f.run.definition);
  definition.steps[0].outputContract.mediaTypes = ['text/markdown'];
  assert.ok(f.service.preview(definition).errors.some(e => e.code === 'designer_images_required'));
  const runtime = writer(async input => {
    assert.match(input.prompt, /Every proposed design needs actual desktop and phone images/);
    const designs = [proposedLayout('Read first'), proposedLayout('Browse first', '#AAAAAA')];
    await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ ...output, designs }));
  });
  const activities = createWorkflowActivities({ ...f, runtime });
  const claim = activities.claimWorkflowStep(f.run.id);
  const attemptId = claim.attempt.id;
  assert.throws(() => f.service.handoff(f.run.id, { expectedRevision: claim.run.revision, attemptId,
    result: { status: 'completed', summary: 'Only text', artifacts: [] } }), { code: 'designer_images_required' });
  const waiting = await activities.executeWorkflowStep({ runId: f.run.id, attemptId });
  assert.equal(waiting.status, 'waiting_review', waiting.error);
  const receipt = waiting.results[0];
  const images = receipt.output.artifacts.filter(a => a.design);
  assert.deepEqual(images, f.store.get('designRenders', attemptId).designs);
  assert.ok(receipt.evaluation.criteria.includes('rendered_mockups'));
  assert.equal(new Set(images.map(image => image.sha256)).size, 4);
  const { loadImage } = await import('@napi-rs/canvas');
  for (const image of images) {
    const file = f.store.get('workflowArtifacts', image.id);
    const bitmap = await loadImage(await readFile(file.path));
    assert.equal(bitmap.width, image.design.viewport === 'mobile' ? 390 : 1280);
    assert.equal(bitmap.height, 900);
    assert.equal(file.sha256, image.sha256);
  }
  assert.deepEqual(await activities.executeWorkflowStep({ runId: f.run.id, attemptId }), waiting);
});

test('Designer text alone and repeated layouts pause until a valid pair arrives on retry', async t => {
  const f = await fixture(t, { designer: true });
  const runId = f.run.id;
  const repeated = proposedLayout('Copy');
  for (const designs of [undefined, [repeated, { ...repeated, title: 'Duplicate' }], [proposedLayout('Revision')]]) {
    const runtime = writer(async input => {
      await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ ...output, designs }));
    });
    const activities = createWorkflowActivities({ ...f, runtime });
    const attemptId = activities.claimWorkflowStep(runId).attempt.id;
    const run = await activities.executeWorkflowStep({ runId, attemptId });
    if (designs?.length === 1) {
      assert.equal(run.status, 'waiting_review', run.error);
      assert.equal(run.results.at(-1).output.artifacts.filter(a => a.design).length, 2);
    } else {
      assert.equal(run.status, 'waiting_answer', run.error);
      assert.equal(run.stepIndex, 0);
      assert.equal(f.store.list('designRenders').length, 0);
      assert.equal(f.store.list('workflowArtifacts').filter(a => a.mediaType === 'image/png').length, 0);
      const review = { expectedRevision: run.revision, actionDigest: run.reviewDigest };
      assert.throws(() => f.service.review(runId, { ...review, choice: 'accept' }), { code: 'answer_required' });
      f.service.review(runId, { ...review, choice: 'rework', note: 'Draw both views.' });
    }
  }
});

test('real activity boundary collects hashed artifacts and releases execution during owner review', async t => {
  const f = await fixture(t), activities = createWorkflowActivities({ ...f, runtime: writer() });
  const claim = activities.claimWorkflowStep(f.run.id);
  const waiting = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(waiting.status, 'waiting_review', waiting.error);
  const artifact = waiting.results[0].output.artifacts[0], stored = f.store.get('workflowArtifacts', artifact.id);
  assert.equal(stored.sha256, artifact.sha256); assert.match(await readFile(stored.path, 'utf8'), /Synthetic content/);
  assert.equal(f.store.get('workflowSlots', 'global').attemptId, null);
  assert.deepEqual(await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id }), waiting);
});

test('collector rejects symlinks and does not advance malicious output', async t => {
  const f = await fixture(t), outside = join(f.dataDir, 'outside.txt'); await writeFile(outside, 'private canary');
  const runtime = writer(async input => { await rm(join(input.outputPath, 'proposal.md')); await symlink(outside, join(input.outputPath, 'proposal.md')); });
  const activities = createWorkflowActivities({ ...f, runtime }), claim = activities.claimWorkflowStep(f.run.id);
  const result = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(result.status, 'failed'); assert.equal(result.results.length, 0); assert.equal(f.store.list('workflowArtifacts').length, 0);
});

test('execution narrows Agent grants and only the trusted code adapter can attach a prepared case', async t => {
  const f = await fixture(t); let receivedAgent, receivedCapabilities;
  const runtime = writer(async input => {
    receivedCapabilities = input.executionCapabilities;
    const context = JSON.parse(await readFile(join(input.contextPath, 'context.json'), 'utf8'));
    assert.equal(context.agentInstructions.purpose, 'Prepare practical engineering proposals.');
    assert.equal(context.agentInstructions.roleBoundaries, 'Keep source attribution.');
    assert.match(input.prompt, /Label uncertainty/);
    await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ ...output, preparedCaseId: 'agent-forged-case' }));
  });
  const activities = createWorkflowActivities({ ...f, runtime: { async execute(agent, input) { receivedAgent = agent; return runtime.execute(agent, input); } } });
  const claim = activities.claimWorkflowStep(f.run.id);
  const result = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(receivedAgent.capabilities.includes('code.prepare'), true);
  assert.deepEqual(receivedCapabilities, ['context.read', 'artifact.write']);
  assert.equal(result.results[0].output.preparedCaseId, undefined);

  const code = await fixture(t, { code: true }); let receivedBinding;
  const codeActivities = createWorkflowActivities({ ...code, runtime: { execute() { throw new Error('Bypassed trusted code bridge'); } }, codePrepare: async input => {
    receivedBinding = input.step.repositoryBindingId;
    await writer().execute(input.agent, input);
    return { code: 0, preparedCaseId: 'trusted-prepared-case' };
  } });
  const codeClaim = codeActivities.claimWorkflowStep(code.run.id);
  const prepared = await codeActivities.executeWorkflowStep({ runId: code.run.id, attemptId: codeClaim.attempt.id });
  assert.equal(receivedBinding, 'repository-a'); assert.equal(prepared.status, 'waiting_review', prepared.error);
  assert.equal(prepared.results[0].output.preparedCaseId, 'trusted-prepared-case');
  assert.equal(code.store.get('handoffs', prepared.results[0].handoffId).output.preparedCaseId, 'trusted-prepared-case');
});

test('missing code bridge and changed binding block dispatch and release unused capacity', async t => {
  const f = await fixture(t, { code: true }); let calls = 0;
  const activities = createWorkflowActivities({ ...f, runtime: { execute() { calls++; } } });
  const claim = activities.claimWorkflowStep(f.run.id);
  const result = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(result.status, 'failed'); assert.equal(calls, 0); assert.equal(f.store.get('workflowSlots', 'global').attemptId, null);
  const next = f.service.start(f.workflow.id, { idempotencyKey: 'binding-revoked' });
  activities.claimWorkflowStep(next.id);
  const domain = f.store.get('domains', 'domain-a');
  f.store.put('domains', { ...domain, resources: domain.resources.map(resource => ({ ...resource, bindingDigest: 'replacement-binding' })) }, domain.revision);
  const blocked = activities.claimWorkflowStep(next.id);
  assert.equal(blocked.status, 'blocked'); assert.equal(f.store.get('workflowSlots', 'global').attemptId, null);
});

test('a runtime that does not confirm a stop holds the slot, and Workers says why', async t => {
  for (const reply of [{ code: 0 }, { code: 0, executionStopped: false }]) {
    const f = await fixture(t);
    const activities = createWorkflowActivities({ ...f, runtime: { execute: async () => reply } });
    const claim = await activities.claimWorkflowStep(f.run.id);
    const result = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
    assert.equal(result.status, 'reconciliation_required');
    const [held] = f.service.capacity.snapshot().reservations;
    assert.match(held.reason, /did not confirm that the worker stopped/);
    assert.ok(!held.canRelease);
  }
});

test('lost execution response retains global capacity and never automatically repeats a model invocation', async t => {
  const f = await fixture(t); let calls = 0;
  const runtime = { async execute() { calls++; throw new Error('Connection lost after request'); } };
  const activities = createWorkflowActivities({ ...f, runtime }), claim = activities.claimWorkflowStep(f.run.id);
  const result = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(result.status, 'reconciliation_required');
  await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(calls, 1);
  assert.equal(f.store.get('workflowSlots', 'global').status, 'reconciliation_required');
});

test('canceled activities and modified captured evidence cannot reach another Agent', async t => {
  const canceled = await fixture(t); let calls = 0;
  const activities = createWorkflowActivities({ ...canceled, runtime: { execute() { calls++; } }, activityContext: () => ({ cancellationSignal: AbortSignal.abort() }) });
  const claim = activities.claimWorkflowStep(canceled.run.id);
  const failed = await activities.executeWorkflowStep({ runId: canceled.run.id, attemptId: claim.attempt.id });
  assert.equal(failed.status, 'failed'); assert.equal(calls, 0);

  const f = await fixture(t, { research: true, steps: 2 });
  const sourceCapture = async () => ({ sources: [{ url: 'https://example.invalid/source', text: 'Original evidence' }], failures: [] });
  const execution = createWorkflowActivities({ ...f, sourceCapture, runtime: writer(async () => { calls++; }) });
  const first = execution.claimWorkflowStep(f.run.id);
  const queued = await execution.executeWorkflowStep({ runId: f.run.id, attemptId: first.attempt.id });
  assert.equal(queued.status, 'queued', queued.error);
  const captured = f.store.get('workflowSourceSnapshots', queued.results[0].output.sourceSnapshotId);
  f.store.put('workflowSourceSnapshots', { ...captured, sources: [{ url: 'https://example.invalid/source', text: 'Altered evidence' }] }, captured.revision);
  const next = execution.claimWorkflowStep(f.run.id);
  const stopped = await execution.executeWorkflowStep({ runId: f.run.id, attemptId: next.attempt.id });
  assert.equal(stopped.status, 'failed'); assert.match(stopped.error, /source evidence/); assert.equal(calls, 1);
  assert.equal(f.store.get('workflowSlots', 'global').attemptId, null);
});

test('research captures approved evidence before invocation and rejects uncaptured citations', async t => {
  const f = await fixture(t, { research: true }); let received;
  const sourceCapture = async () => ({ capturedAt: new Date().toISOString(), sources: [{ url: 'https://example.invalid/source', text: 'Primary source', sha256: 'a'.repeat(64) }], failures: [] });
  const runtime = writer(async input => { received = JSON.parse(await readFile(join(input.contextPath, 'context.json'), 'utf8')); await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ ...output, citations: [{ url: 'https://unapproved.invalid/claim' }] })); });
  const activities = createWorkflowActivities({ ...f, runtime, sourceCapture }), claim = activities.claimWorkflowStep(f.run.id);
  const result = await activities.executeWorkflowStep({ runId: f.run.id, attemptId: claim.attempt.id });
  assert.equal(received.capturedSources.sources[0].text, 'Primary source');
  assert.equal(result.status, 'failed'); assert.match(result.error, /citation/);
});

test('outbox relay reconciles duplicate starts and installs a real Temporal calendar with explicit policy', async t => {
  const f = await fixture(t, { schedule: true }), seen = { starts: 0, schedules: [] };
  const client = { workflow: { async start() { seen.starts++; throw Object.assign(new Error('existing'), { name: 'WorkflowExecutionAlreadyStartedError' }); } }, schedule: { getHandle: () => ({}), async create(options) { seen.schedules.push(options); } } };
  const engine = new TemporalWorkflowEngine({ service: f.service, client }); await engine.flush(); await engine.flush();
  assert.equal(seen.starts, 1); assert.equal(f.store.listOutbox().length, 0);
  assert.deepEqual(seen.schedules[0].spec.calendars, [{ minute: 30, hour: 9, dayOfWeek: 'MONDAY' }]);
  assert.equal(seen.schedules[0].spec.timezone, 'Europe/Madrid'); assert.equal(seen.schedules[0].policies.overlap, 'SKIP');
  assert.equal(seen.schedules[0].policies.catchupWindow, 86400000);
});

test('weekly calendar reaches the installed Temporal SDK wire encoder with a valid weekday', async t => {
  const f = await fixture(t, { schedule: true }); let request;
  const schedule = new ScheduleClient({ namespace: 'home-lab', connection: { workflowService: { async createSchedule(input) { request = input; return {}; } } } });
  const engine = new TemporalWorkflowEngine({ service: f.service, client: { schedule } });
  await engine.dispatch(f.store.listOutbox().find(entry => entry.type === 'workflow.schedule'));
  assert.equal(request.namespace, 'home-lab');
  assert.deepEqual(request.schedule.spec.structuredCalendar[0].dayOfWeek, [{ start: 1, end: 1, step: 1 }]);
  assert.equal(request.schedule.spec.timezoneName, 'Europe/Madrid');
  assert.equal(request.schedule.action.startWorkflow.workflowType.name, 'domainWorkflow');
});

test('pause delivery records coordinator confirmation only after Temporal accepts the pause', async t => {
  const f = await fixture(t, { schedule: true });
  const before = f.store.list('schedules')[0];
  const paused = f.service.pauseSchedule(f.workflow.id, { expectedRevision: before.revision });
  const entry = f.store.listOutbox().filter(item => item.type === 'workflow.schedule').at(-1);
  let unavailable = true, calls = 0;
  const client = { schedule: { getHandle: () => ({ async pause() { calls++; if (unavailable) throw new Error('Coordinator unavailable'); } }) } };
  const engine = new TemporalWorkflowEngine({ service: f.service, client });
  await assert.rejects(engine.dispatch(entry), /Coordinator unavailable/);
  assert.equal(f.store.get('schedules', paused.id).dispatchStatus, 'pending');
  assert.ok(f.store.listOutbox().some(item => item.id === entry.id));
  unavailable = false;
  await engine.dispatch(entry);
  assert.equal(calls, 2);
  assert.equal(f.store.get('schedules', paused.id).dispatchStatus, 'confirmed');
  assert.equal(f.store.get('schedules', paused.id).enabled, false);
});

test('a stopped Temporal Worker stays unavailable after successful outbox delivery', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-worker-health-'));
  let stopWorker, flushes = 0;
  const running = new Promise((resolve, reject) => { stopWorker = reject; });
  const temporal = { start: () => running, close: async () => {}, engine: { async flush() { flushes++; } } };
  const app = await createHomeLab({ dataDir, configPath: '', port: 0, temporal: { address: 'synthetic-coordinator', createRuntime: async () => temporal } });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { token } = await (await fetch(app.url + '/api/session')).json();
  const state = async () => (await (await fetch(app.url + '/api/bootstrap', { headers: { Authorization: `Bearer ${token}` } })).json()).workflowEngine;
  assert.equal((await state()).state, 'ready');
  stopWorker(new Error('Synthetic fatal Worker failure'));
  const previous = flushes, deadline = Date.now() + 3000;
  while (flushes === previous) { assert.ok(Date.now() < deadline, 'outbox relay did not run again'); await new Promise(resolve => setTimeout(resolve, 20)); }
  const observed = await state();
  assert.equal(observed.state, 'action_required'); assert.match(observed.reason, /worker stopped/);
});

test('Temporal resumes an owner-review wait on a new Worker without repeating completed agent work', { skip: process.env.HOMELAB_TEST_TEMPORAL !== '1', timeout: 120000 }, async t => {
  const { TestWorkflowEnvironment } = await import('@temporalio/testing');
  const { Worker, bundleWorkflowCode } = await import('@temporalio/worker');
  const env = await TestWorkflowEnvironment.createLocal(process.env.TEMPORAL_CLI_PATH ?
    { server: { executable: { type:'existing-path', path:process.env.TEMPORAL_CLI_PATH } } } : {});
  t.after(() => env.teardown());
  const f = await fixture(t); let calls = 0;
  let clarification;
  const runtime = writer(async input => {
    calls++;
    if (calls === 1) {
      await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ ...output,
        openQuestions: [{ question: 'Which audience?', blocking: true }] }));
    } else clarification = JSON.parse(await readFile(join(input.contextPath, 'context.json'), 'utf8')).clarification;
  });
  const activities = createWorkflowActivities({ ...f, runtime });
  const taskQueue = `test-${f.run.id}`;
  const workflowBundle = await bundleWorkflowCode({ workflowsPath: fileURLToPath(new URL('../lib/temporal/workflows.cjs', import.meta.url)) });
  const first = await Worker.create({ connection: env.nativeConnection, taskQueue, workflowBundle, activities });
  let handle;
  await first.runUntil(async () => {
    handle = await env.client.workflow.start('domainWorkflow', { workflowId: f.run.engineWorkflowId, taskQueue, args: [{ runId: f.run.id }] });
    const deadline = Date.now() + 20000;
    while (f.service.getRun(f.run.id).status !== 'waiting_answer') {
      assert.ok(Date.now() < deadline, 'workflow did not wait for an answer');
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const question = f.service.getRun(f.run.id);
    assert.equal(calls, 1);
    f.service.review(question.id, { expectedRevision: question.revision, actionDigest: question.reviewDigest,
      choice: 'rework', note: 'Address new contributors.' });
    await handle.signal('reviewChanged');
    while (f.service.getRun(f.run.id).status !== 'waiting_review') { assert.ok(Date.now() < deadline, 'workflow did not reach review'); await new Promise(resolve => setTimeout(resolve, 20)); }
  });
  assert.equal(calls, 2);
  assert.deepEqual(clarification, { questions: ['Which audience?'], answer: 'Address new contributors.' });
  const waiting = f.service.getRun(f.run.id);
  f.service.review(waiting.id, { expectedRevision: waiting.revision, actionDigest: waiting.reviewDigest, choice: 'accept' });
  const second = await Worker.create({ connection: env.nativeConnection, taskQueue, workflowBundle, activities });
  const final = await second.runUntil(async () => { await handle.signal('reviewChanged'); return handle.result(); });
  assert.equal(final.status, 'accepted'); assert.equal(calls, 2);
});
