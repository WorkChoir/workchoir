import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { recordDiagnostic } from '../lib/diagnostics.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { readOperations } from '../lib/operations.mjs';
import { Store } from '../lib/store.mjs';

test('operational inspection never initializes a missing journal or modifies a reservation', t => {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-ops-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => readOperations(dir));
  assert.deepEqual(readdirSync(dir), []);
  const store = new PlatformStore(join(dir, 'platform.sqlite'));
  t.after(() => store.close());
  const slot = store.create('workflowSlots', { status: 'claimed', attemptId: 'legacy:case', runId: 'case', generation: 1 }, 'global');
  store.create('workflowRuns', {
    status: 'running', workflowId: 'w', input: { file: 'confidential' },
    results: [{ summary: 'confidential' }], attempts: [{ id: 'a', status: 'executing', note: 'confidential' }],
  }, 'r');
  store.create('schedules', { enabled: false, configuration: { cron: '0 9 * * 1', secret: 'confidential' } }, 's');
  store.create('environments', { name: 'probe', ready: true, workspacePath: 'confidential', providerSessionId: 'confidential' });
  store.create('diagnostics', { operation: 'workflow.schedule', code: 'schedule_calendar', cause: 'confidential', workflowId: 'w' });
  store.create('diagnostics', { operation: 'workflow.start', code: 'confidential' });
  store.addOutbox('workflow.signal', { runId: 'r', privateData: 'confidential' }, 'signal');
  store.transaction(() => {
    store.put('workflowSlots', { ...slot, status: 'idle' }, slot.revision);
    const snapshot = readOperations(dir);
    assert.deepEqual(snapshot.executionCapacity, slot);
    assert.equal(snapshot.schedules[0].enabled, false);
    assert.equal(snapshot.schedules[0].cron, '0 9 * * 1');
    assert.equal(snapshot.environments[0].ready, true);
    assert.equal(snapshot.diagnostics.length, 1);
    assert.match(snapshot.diagnostics[0].recovery, /weekday/);
    assert.equal(snapshot.workflowRuns[0].attempts[0].status, 'executing');
    assert.equal(snapshot.outbox[0].runId, 'r');
    assert.doesNotMatch(JSON.stringify(snapshot), /confidential/);
  });
  assert.equal(readOperations(dir).executionCapacity.status, 'idle');
  assert.equal(store.listOutbox().length, 1);
});

test('diagnose filters historical failures and pending work without leaking submitted content', t => {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-diagnose-'));
  const store = new PlatformStore(join(dir, 'platform.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  for (const id of ['one', 'two']) {
    store.create('workflows', { name: 'sensitive text' }, id);
    store.create('workflowRuns', { workflowId: id, stepIndex: 0, status: 'queued', error: 'sensitive text' }, 'run-' + id);
    store.addOutbox('workflow.start', { runId: 'run-' + id }, 'start-' + id);
    recordDiagnostic(store, 'workflow.schedule', new TypeError('Invalid CalendarSpec sensitive text'), { workflowId: id });
  }
  const invoke = id => JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('../scripts/diagnose.mjs', import.meta.url)), '--workflow', id, '--json',
  ], { env: { ...process.env, HOMELAB_DATA_DIR: dir }, encoding: 'utf8' }));
  const report = invoke('one');
  assert.deepEqual(invoke('run-one'), report);
  assert.equal(report.pendingCommands, 1);
  assert.deepEqual(report.runs.map(run => run.id), ['run-one']);
  assert.deepEqual(report.history.map(event => event.code), ['schedule_calendar']);
  assert.doesNotMatch(JSON.stringify(report), /sensitive text/);
  const secret = 'sk-' + 'confidential'.repeat(3);
  store.create('workflowRuns', { workflowId: 'one', status: 'confidential', stepIndex: 'confidential' }, secret);
  recordDiagnostic(store, 'workflow.start', new Error(), { workflowId: 'one', agentId: secret });
  const malformed = invoke('one');
  assert.equal(malformed.runs[0].id, 'redacted');
  assert.equal(malformed.runs[0].status, 'unknown');
  assert.doesNotMatch(JSON.stringify(malformed), /confidential/);
});

test('diagnose follows a focused case or single workflow run through release, publication and social handoff', t => {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-outcome-'));
  const platform = new PlatformStore(join(dir, 'platform.sqlite'));
  const cases = new Store(join(dir, 'homelab.sqlite'));
  t.after(() => { cases.close(); platform.close(); rmSync(dir, { recursive: true, force: true }); });
  function invoke(...args) {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/diagnose.mjs', import.meta.url)), ...args],
      { env: { ...process.env, HOMELAB_DATA_DIR: dir }, encoding: 'utf8' });
    assert.ok(!(result.stdout + result.stderr).includes(dir));
    assert.doesNotMatch(result.stdout + result.stderr, /confidential/);
    return result;
  }
  function report(...args) {
    const result = invoke(...args, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  const domainId = 'studio', runId = 'run:topics';
  platform.create('workflowRuns', { domainId, workflowId: 'ideas', status: 'accepted', input: { note: 'confidential' } }, runId);
  const { id } = cases.create({ domainId, workflowId: 'development', article: { runId, url: 'https://confidential' } }, 'create-case').record;
  cases.update(id, { status: 'accepted', application: { state: 'applied' } });
  const accepted = report('--case', id).outcome;
  assert.equal(accepted.release, 'not_requested');
  assert.equal(accepted.publication, 'not_checked');
  assert.equal(accepted.social, 'waiting_for_publication');
  assert.equal(accepted.application, 'applied');
  cases.update(id, { release: { repository: 'sample/blog', state: 'merged', pr: { number: 7 }, reason: 'confidential' } });
  const event = recordDiagnostic(platform, 'publication.check', { status: 404 }, { runId, domainId });
  const receipt = platform.create('publications', { domainId, state: 'awaiting_publication', attempts: 2,
    code: event.code, cause: 'confidential', recovery: 'confidential', nextCheckAt: '2026-03-01T00:00:00.000Z' }, id);
  const waiting = report('--case', id);
  assert.deepEqual(report('--workflow', runId), waiting);
  assert.deepEqual(report('--workflow', 'ideas'), waiting);
  assert.equal(waiting.outcome.caseId, id);
  assert.equal(waiting.outcome.prNumber, 7);
  assert.equal(waiting.outcome.release, 'merged');
  assert.equal(waiting.outcome.correlationId, event.correlationId);
  assert.equal(waiting.outcome.recovery, event.recovery);
  assert.match(invoke('--case', id).stdout, /HTTP 404/);
  const socialRunId = 'run:social';
  platform.create('workflowRuns', { domainId, workflowId: 'social', status: 'waiting_review',
    input: { developerCaseId: id, text: 'confidential' } }, socialRunId);
  platform.put('publications', { id, domainId, state: 'published', socialRunId }, receipt.revision);
  const published = report('--case', id).outcome;
  assert.equal(published.social, 'waiting_review');
  assert.equal(published.socialRunId, socialRunId);
  assert.equal(published.publication, 'published');
  assert.deepEqual(report('--workflow', socialRunId).outcome, published);
  const standalone = cases.create({ domainId, workflowId: 'development' }, 'standalone').record;
  assert.deepEqual(report('--case', standalone.id), { outcome: { domainId, caseId: standalone.id, developer: 'queued' } });
  assert.equal(invoke('--case', 'missing').status, 1);
  assert.equal(invoke('--case', '/confidential').status, 2);
  assert.equal(invoke('--case', id, '--workflow', 'ideas').status, 2);
});
