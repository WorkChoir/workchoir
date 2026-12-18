import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../lib/platform-store.mjs';
import { listDiagnostics, recordDiagnostic, safeDiagnostic } from '../lib/diagnostics.mjs';
import { createWorkflowActivities, TemporalWorkflowEngine } from '../lib/workflow-engine.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';
import { createHomeLab } from '../examples/home-lab/server.mjs';

const privateDetail = '/sensitive/provider-cache?token=private-canary';
async function temporaryDirectory(t) {
  const dir = await mkdtemp(join(tmpdir(), 'home-lab-diagnostics-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('diagnostic journal bounds retention, survives reopening and excludes raw exceptions and unknown fields', async t => {
  const filename = join(await temporaryDirectory(t), 'platform.sqlite');
  let store = new PlatformStore(filename);
  t.after(() => store.close());
  for (let index = 0; index < 106; index++) recordDiagnostic(store, 'workflow.start', new Error(privateDetail), { runId: 'run-' + index });
  const failure = Object.assign(new Error(privateDetail), { code: 'ECONNREFUSED' });
  const event = recordDiagnostic(store, 'temporal.startup', failure, {
    domainId: privateDetail, agentId: 'sk-' + 'private-canary'.repeat(3), url: privateDetail,
  });
  store.close();
  store = new PlatformStore(filename);
  const again = recordDiagnostic(store, 'temporal.startup', failure);
  assert.equal(again.correlationId, event.correlationId);
  assert.equal(again.occurrences, 2);
  assert.equal(again.code, 'temporal_unavailable');
  assert.ok(again.retryable);
  assert.equal(store.list('diagnostics').length, 100);
  assert.doesNotMatch(JSON.stringify(store.list('diagnostics')), /private-canary/);
  assert.doesNotMatch(JSON.stringify(safeDiagnostic({ ...again, recovery: privateDetail, cause: privateDetail })), /private-canary/);
  assert.equal(safeDiagnostic({ ...again, code: privateDetail }), null);
});

test('a calendar rejection diagnoses the schedule, leaves it pending and allows an independent start during the same flush', async t => {
  const store = new PlatformStore(':memory:'); t.after(() => store.close());
  const service = new WorkflowService({ store });
  const schedule = store.create('schedules', { workflowId: 'editorial', domainId: 'studio', enabled: true, configuration: { cron: '0 9 * * 1', timezone: 'Europe/Madrid', catchupSeconds: 86400 } }, 'schedule-1');
  store.addOutbox('workflow.schedule', { scheduleId: schedule.id, revision: schedule.revision }, 'dispatch-schedule');
  store.create('workflowRuns', { engineWorkflowId: 'manual' }, 'run-1');
  store.addOutbox('workflow.start', { runId: 'run-1' }, 'dispatch-start');
  const calls = [];
  let rejectCalendar;
  const pending = new Promise((resolve, reject) => { rejectCalendar = reject; });
  const client = {
    schedule: { getHandle: () => ({}), create: () => { calls.push('calendar'); return pending; } },
    workflow: { start: async () => { calls.push('start'); } }
  };
  const engine = new TemporalWorkflowEngine({ service, client });
  const first = engine.flush(), overlapping = engine.flush();
  const checks = [first, overlapping].map(promise => assert.rejects(promise, error => {
    assert.equal(error.diagnostic.code, 'schedule_calendar');
    assert.equal(error.diagnostic.workflowId, 'editorial');
    assert.equal(error.diagnostic.domainId, 'studio');
    assert.equal(error.diagnostic.scheduleId, schedule.id);
    assert.equal(error.diagnostic.retryable, false);
    assert.match(error.diagnostic.recovery, /weekday/);
    return true;
  }));
  rejectCalendar(new TypeError('Invalid CalendarSpec component for field dayOfWeek ' + privateDetail));
  await Promise.all(checks);
  assert.deepEqual(calls, ['calendar', 'start']);
  assert.deepEqual(store.listOutbox().map(item => item.id), ['dispatch-schedule']);
  assert.equal(listDiagnostics(store).length, 1);
  assert.doesNotMatch(JSON.stringify(listDiagnostics(store)), /private-canary/);
  client.schedule.create = async () => {};
  await engine.flush();
  assert.deepEqual(store.listOutbox(), []);
  assert.equal(store.get('schedules', schedule.id).dispatchStatus, 'confirmed');
});

test('an uncertain runtime failure retains authority fencing and exposes only safe attempt identifiers', async t => {
  const dataDir = await temporaryDirectory(t);
  const store = new PlatformStore(':memory:'); t.after(() => store.close());
  store.create('domains', { name: 'Editorial' }, 'studio');
  const capabilities = ['artifact.write', 'context.read'];
  store.create('agents', { domainId: 'studio', state: 'active', capabilities }, 'editor');
  const service = new WorkflowService({ store });
  const draft = service.saveDraft({ domainId: 'studio', name: 'Draft', objective: 'Prepare a proposal.', steps: [
    { id: 'write', name: 'Write', agentId: 'editor', capabilities },
    { id: 'review', name: 'Review', kind: 'owner-review' }
  ] });
  service.activate(draft.id, { expectedRevision: draft.revision, previewDigest: service.preview(draft.id).digest });
  const run = service.start(draft.id, { idempotencyKey: 'example-request' });
  const runtime = { execute: async () => { throw new Error(privateDetail); } };
  const activities = createWorkflowActivities({ service, runtime, dataDir });
  const { attempt } = activities.claimWorkflowStep(run.id);
  const result = await activities.executeWorkflowStep({ runId: run.id, attemptId: attempt.id });
  assert.equal(result.status, 'reconciliation_required');
  assert.equal(store.get('workflowSlots', 'global').attemptId, attempt.id);
  const [event] = listDiagnostics(store);
  assert.equal(event.agentId, 'editor');
  assert.equal(event.workflowId, draft.id);
  assert.equal(event.runId, run.id);
  assert.equal(event.stepId, 'write');
  assert.equal(event.attemptId, attempt.id);
  assert.equal(event.code, 'execution_unknown');
  assert.equal(event.retryable, false);
  assert.doesNotMatch(JSON.stringify({ event, result }), /private-canary/);
});

test('authenticated diagnostics report the startup cause and correlation while withholding private details', async t => {
  const dataDir = await temporaryDirectory(t);
  const createRuntime = async () => { throw Object.assign(new Error(privateDetail), { name: 'NamespaceNotFoundError' }); };
  const app = await createHomeLab({ dataDir, port: 0, configPath: '', temporal: { address: 'synthetic', createRuntime } });
  t.after(() => app.close());
  const url = app.url + '/api/diagnostics';
  assert.equal((await fetch(url)).status, 401);
  const { token } = await (await fetch(app.url + '/api/session')).json();
  const result = await (await fetch(url, { headers: { Authorization: 'Bearer ' + token } })).json();
  assert.equal(result.workflowEngine.state, 'action_required');
  assert.equal(result.workflowEngine.code, 'temporal_namespace');
  assert.equal(result.workflowEngine.correlationId, result.diagnostics[0].correlationId);
  assert.doesNotMatch(JSON.stringify(result), /private-canary/);
});
