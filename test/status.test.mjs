import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { recordDiagnostic } from '../lib/diagnostics.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Store } from '../lib/store.mjs';

const command = fileURLToPath(new URL('../scripts/status.mjs', import.meta.url));
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-status-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  function invoke(...args) {
    const result = spawnSync(process.execPath, [command, ...args], {
      env: { ...process.env, HOMELAB_DATA_DIR: dir }, encoding: 'utf8',
    });
    assert.ok(!(result.stdout + result.stderr).includes(dir));
    assert.doesNotMatch(result.stdout + result.stderr, /confidential/);
    assert.ok(!(result.stdout + result.stderr).includes('\x1b'));
    return result;
  }
  function status(...args) {
    const result = invoke(...args, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  }
  function initialize() {
    const store = new PlatformStore(join(dir, 'platform.sqlite'));
    t.after(() => store.close());
    return store;
  }
  return { dir, invoke, status, initialize };
}

test('status shows saved blockers and owner reviews separately from closed runs and historical failures', t => {
  const { status, invoke, initialize } = fixture(t);
  const store = initialize();
  const slot = store.create('workflowSlots', { status: 'claimed', runId: 'stuck', deadline: '2021-01-01T00:00:00Z' }, 'global');
  for (const [id, state] of [['stuck', 'blocked'], ['review', 'waiting_review'], ['old', 'failed'], ['done', 'accepted']]) {
    store.create('workflowRuns', { workflowId: 'flow', domainId: 'studio', status: state, stepIndex: 2,
      input: 'confidential', results: [{ summary: 'confidential' }], error: 'confidential' }, id);
  }
  store.addOutbox('workflow.signal', { runId: 'done', note: 'confidential' }, 'signal');
  for (let i = 0; i < 2; i++) recordDiagnostic(store, 'workflow.signal', Error('confidential'), { runId: 'done' });
  const summary = status();
  assert.equal(summary.view, 'summary');
  assert.equal(summary.pendingCommands, 1);
  assert.match(summary.capacity.next, /deadline/);
  assert.equal(summary.totals.waitingReview, 1);
  assert.deepEqual(summary.blockers.items.map(item => item.id), ['stuck']);
  const [review] = summary.reviews.items;
  assert.equal(review.id, 'review');
  assert.equal(review.step, 3);
  assert.ok(review.ageSeconds >= 0);
  assert.match(review.next, /Review/);
  const failures = status('--failures');
  assert.deepEqual(failures.failedRuns.items.map(item => item.id), ['old']);
  assert.equal(failures.history.items[0].runId, 'done');
  assert.equal(failures.history.items[0].occurrences, 2);
  assert.deepEqual(failures.blockers.items.map(item => item.id), ['stuck']);
  assert.match(invoke('--failures').stdout, /Historical diagnostics \(may be resolved\)/);
  assert.deepEqual(store.get('workflowSlots', 'global'), slot);
  assert.equal(store.listOutbox().length, 1);
});

test('status limits every list and keeps an older review visible ahead of newer completed runs', t => {
  const { status, invoke, initialize } = fixture(t);
  const store = initialize();
  store.create('workflowRuns', { workflowId: 'flow', status: 'waiting_review' }, 'waiting');
  for (let i = 0; i < 40; i++) {
    store.create('workflows', { name: 'confidential', status: 'active' }, 'flow-' + i);
    store.create('workflowRuns', { status: 'accepted', workflowId: 'flow-' + i }, 'run-' + i);
    store.create('agents', { name: 'confidential', runtime: 'local', state: 'active' }, 'agent-' + i);
    store.create('environments', { name: 'confidential', agentId: 'agent-' + i, providerSessionId: 'confidential',
      workspacePath: 'confidential', runtime: 'docker-microvm', state: 'stopped' }, 'env-' + i);
  }
  store.create('schedules', { workflowId: 'flow-39', status: 'paused', dispatchStatus: 'pending' }, 'schedule:flow-39');
  const workflows = status('--workflows');
  assert.equal(workflows.workflows.items.length, 6);
  assert.equal(workflows.workflows.omitted, 34);
  assert.equal(workflows.workflows.items[0].schedule, 'paused');
  assert.equal(workflows.workflows.items[0].delivery, 'pending');
  assert.match(workflows.workflows.items[0].next, /schedule/);
  assert.equal(workflows.runs.items[0].id, 'waiting');
  assert.equal(workflows.runs.omitted, 35);
  for (const key of ['agents', 'environments']) {
    const result = status('--' + key);
    assert.equal(result.totals[key], 40);
    assert.equal(result[key].items.length, 6);
    assert.equal(result[key].omitted, 34);
    assert.ok(!result.workflows);
    assert.match(invoke('--' + key).stdout, /34 omitted/);
  }
});

test('status drops malformed identifiers, credentials, arbitrary states and free text', t => {
  const { status, invoke, initialize } = fixture(t);
  const store = initialize();
  const id = 'sk-' + 'confidential'.repeat(3);
  store.create('agents', { name: 'confidential', domainId: '/confidential', runtime: 'confidential', state: 'action_required' }, id);
  store.create('environments', { name: 'confidential', agentId: id, runtime: 'confidential', state: 'confidential' }, 'env\x1b[2J');
  const agent = status('--agents').agents.items[0];
  assert.equal(agent.id, 'redacted');
  assert.equal(agent.runtime, 'unknown');
  const env = status('--environments').environments.items[0];
  assert.equal(env.state, 'unknown');
  assert.equal(env.id, 'redacted');
  assert.match(invoke().stdout, /action_required/);
});

test('status reports usage and unreadable journals without creating any files', t => {
  const { dir, invoke } = fixture(t);
  assert.equal(invoke('--help').status, 0);
  assert.equal(invoke('--confidential').status, 2);
  assert.equal(invoke('--agents', '--workflows').status, 2);
  assert.equal(invoke('--releases', '--publications').status, 2);
  assert.equal(invoke('--releases').status, 1);
  assert.equal(invoke('--publications').status, 1);
  const missing = invoke();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /HOMELAB_DATA_DIR/);
  assert.deepEqual(readdirSync(dir), []);
});

test('release receipts distinguish approved work from an actual PR without requiring a platform journal', t => {
  const { dir, status, invoke } = fixture(t);
  const cases = new Store(join(dir, 'homelab.sqlite'));
  t.after(() => cases.close());
  for (let i = 0; i < 9; i++) {
    const { id } = cases.create({ workflowId: 'development', domainId: 'example', title: 'confidential',
      article: { runId: 'run:' + i, url: 'https://confidential' } }, 'create-' + i).record;
    cases.update(id, { status: 'accepted', release: i === 8 ? null : {
      state: i === 6 ? 'confidential' : 'waiting_ci', reason: 'confidential', autoMerge: false, draft: true,
      pr: { number: i + 1, url: 'https://confidential' }, nextPollAt: '/confidential',
    } });
  }
  cases.create({ workflowId: 'development' }, 'not-approved');
  const { items, omitted } = status('--releases').releases;
  assert.equal(items.length, 6);
  assert.equal(omitted, 3);
  assert.equal(items[0].state, 'not_requested');
  assert.match(items[0].next, /authorize a pull request/);
  assert.equal(items[1].runId, 'run:7');
  assert.equal(items[1].prNumber, 8);
  assert.equal(items[1].openedAsDraft, true);
  assert.equal(items[1].autoMerge, false);
  assert.equal(items[2].state, 'unknown');
  assert.match(invoke('--releases').stdout, /waiting_ci.*prNumber=8/);
});

test('publication receipts limit results and reconstruct advice from allowlisted diagnostics', t => {
  const { status, invoke, initialize } = fixture(t);
  const store = initialize();
  for (let i = 0; i < 7; i++) store.create('publications', {
    domainId: 'studio', state: 'published', socialRunId: 'run:' + i, url: 'https://confidential',
  }, 'case-' + i);
  store.create('publications', { state: 'confidential', domainId: '/confidential', socialRunId: 'sk-confidential',
    code: 'confidential', nextCheckAt: 'confidential', attempts: 'confidential' }, 'case-invalid');
  const previous = store.create('publications', { state: 'awaiting_publication', attempts: 2, domainId: 'studio',
    code: 'publication_missing', recovery: 'confidential', nextCheckAt: '2026-03-01T00:00:00.000Z' }, 'case-review');
  const { items, omitted } = status('--publications').publications;
  assert.equal(items.length, 6);
  assert.equal(omitted, 3);
  assert.equal(items[0].attempts, 2);
  assert.equal(items[0].nextCheckAt, previous.nextCheckAt);
  assert.match(items[0].next, /check again/);
  assert.equal(items[1].state, 'unknown');
  assert.equal(items[1].socialRunId, 'redacted');
  assert.equal(items[2].socialRunId, 'run:6');
  assert.match(invoke('--publications').stdout, /publication_missing/);
  assert.deepEqual(store.get('publications', previous.id), previous);
});
