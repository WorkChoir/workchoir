import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../lib/platform-store.mjs';
import { requestIndex } from '../lib/requests.mjs';
import { selectedDesignFiles } from '../examples/home-lab/public/inbox.js';
import { createHomeLab } from '../examples/home-lab/server.mjs';

const directory = '/api/domains/directory/planning';
const checks = '/api/outcome-checks';
const stageId = 'published';

async function workspace(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'wc-receipts-'));
  const configPath = join(dataDir, 'config.json');
  await writeFile(configPath, JSON.stringify({
    domains: [{ id: 'directory', name: 'Directory' }, { id: 'other', name: 'Other' }]
  }));
  let app, token;
  async function restart() {
    await app?.close();
    app = await createHomeLab({ ...options, dataDir, configPath, port: 0 });
    token = (await (await fetch(app.url + '/api/session')).json()).token;
  }
  t.after(async () => {
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  async function api(path, input, { key = crypto.randomUUID(), statuses = [200, 201], auth = true } = {}) {
    const response = await fetch(app.url + path, {
      method: input ? 'POST' : 'GET',
      headers: { ...(auth && { Authorization: 'Bearer ' + token }), 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      body: input ? JSON.stringify(input) : undefined
    });
    const data = await response.json();
    assert.ok(statuses.includes(response.status), path + ' returned ' + response.status + ' ' + JSON.stringify(data.error));
    return data;
  }
  await restart();
  return { api, restart };
}

// Exercise only the documented owner API. No repository or model is configured.
async function openCase(api) {
  const post = (action, input) => api(directory + '/' + action, input);
  const { idea } = await post('idea', { title: 'Correct opening hours for Maple Park' });
  const { lifecycle } = await post('draft', {
    definition: {
      name: 'Directory correction', objective: 'Visitors see the corrected time wherever they look.',
      stages: [{ id: stageId, name: 'Check the directory and search', review: true, evidence: 'Public listing and index' }]
    }
  });
  const version = { lifecycleId: lifecycle.id, expectedRevision: lifecycle.revision };
  const { digest } = await post('preview', version);
  const { lifecycle: activated } = await post('activate', { ...version, digest });
  return (await post('select', {
    lifecycleId: activated.id, activeRevisionId: activated.activeRevisionId, ideaId: idea.id, expectedRevision: idea.revision
  })).outcome;
}

const current = async api => (await api(directory)).outcomes[0];
async function progress(api, action, options) {
  const outcome = await current(api);
  return api(directory + '/progress', {
    outcomeId: outcome.id, expectedRevision: outcome.revision, stageId, action, note: 'Checked the listing separately.'
  }, options);
}

const attach = (outcome, title, extra = {}) => ({
  action: 'create', method: 'manual', title, required: true, expected: 'Maple Park opens at nine',
  domainId: outcome.domainId, outcomeId: outcome.id, stageId, expectedRevision: outcome.revision, ...extra
});
const receipt = (check, status, note) => ({
  action: 'record', domainId: check.domainId, checkId: check.id, expectedRevision: check.revision, expectedSubjectRevision: check.subjectRevision, status, note
});

test('one visible listing cannot close a Case with conflicting search results, including after a restart', async t => {
  const { api, restart } = await workspace(t);
  const outcome = await openCase(api);
  const input = attach(outcome, 'Directory entry');
  await api(checks, input, { auth: false, statuses: [401] });
  await api(checks, { ...input, domainId: 'other' }, { statuses: [403, 404] });
  const { check: listing } = await api(checks, input);
  const { check: search } = await api(checks, attach(await current(api), 'Search result'));
  await api(checks, receipt(listing, 'match', 'Public detail shows nine.'));
  const lag = receipt(search, 'mismatch', 'The index still says eight.');
  const { check: failed } = await api(checks, lag, { key: 'search-observation' });
  await api(checks, receipt(search, 'match', 'A stale tab attempts a correction.'), { statuses: [409] });
  await api(checks, { ...receipt(failed, 'match', 'From another Domain.'), domainId: 'other' }, { statuses: [403, 404] });
  await api(checks, { ...lag, status: 'match' }, { key: 'search-observation', statuses: [409] });
  await progress(api, 'evidence');
  await restart();
  const replay = await api(checks, lag, { key: 'search-observation' });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.check.revision, failed.revision);
  const { outcomeChecks, cases } = await api('/api/bootstrap');
  assert.deepEqual(outcomeChecks.map(c => c.status).sort(), ['match', 'mismatch']);
  assert.deepEqual(cases, [], 'No code Case was needed.');
  assert.equal((await api('/api/domains/other/planning')).outcomes.length, 0);
  await progress(api, 'submit', { statuses: [409] });
  const { check: fixed } = await api(checks, receipt(replay.check, 'match', 'Public search now also says nine.'));
  await progress(api, 'submit');
  await progress(api, 'approve');
  const { check: reviewed } = await api(checks + '/' + fixed.id);
  const { check: rolledBack } = await api(checks, receipt(reviewed, 'mismatch', 'The index reverted before closing.'));
  await progress(api, 'complete', { statuses: [409] });
  await api(checks, receipt(rolledBack, 'match', 'Checked search after the correction was restored.'));
  assert.equal((await progress(api, 'complete')).outcome.status, 'completed');
});

test('a live check requires explicit approval and replay cannot repeat an external read', async t => {
  const calls = [];
  let html = '<main><h1>Maple Park opens at eight</h1></main>';
  const target = { id: 'directory-home', domainId: 'directory', url: 'https://directory.example.org/' };
  const { api, restart } = await workspace(t, {
    outcomeChecks: { targets: [target], readPage: async url => { calls.push(String(url)); return { html, status: 200 }; } }
  });
  const outcome = await openCase(api);
  const { check } = await api(checks, attach(outcome, 'Public page', { method: 'web', targetId: target.id }));
  const read = { action: 'read', domainId: 'directory', checkId: check.id, expectedRevision: check.revision, expectedSubjectRevision: check.subjectRevision };
  await api(checks, read, { statuses: [400, 403, 409, 422] });
  await api(checks, { ...read, approved: true, domainId: 'other' }, { statuses: [403, 404] });
  assert.deepEqual(calls, []);
  const key = 'read-site-once';
  const { check: old } = await api(checks, { ...read, approved: true }, { key });
  assert.equal(old.status, 'mismatch');
  assert.deepEqual(calls, [target.url]);
  html = '<main><h1>Maple Park opens at nine</h1></main>';
  await restart();
  const replay = await api(checks, { ...read, approved: true }, { key });
  assert.equal(replay.duplicate, true);
  assert.equal(replay.check.status, 'mismatch');
  assert.equal(calls.length, 1);
  const { check: live } = await api(checks, { ...read, expectedRevision: old.revision, approved: true });
  assert.equal(live.status, 'match');
  html = '<main hidden><h1>Maple Park opens at nine</h1></main>';
  const { check: hidden } = await api(checks, { ...read, expectedRevision: live.revision, approved: true });
  assert.notEqual(hidden.status, 'match');
  assert.deepEqual(calls, [target.url, target.url, target.url]);
  assert.equal((await current(api)).status, 'active', 'Owner review is still required.');
});

test('a change in direction reopens an accepted answer without transferring its authority or transcript', async t => {
  const { api, restart } = await workspace(t);
  const thread = '/api/domains/directory/conversations/';
  const start = { agentId: 'local', skillId: 'investigate', message: 'Should we keep the framework?', intent: 'answer', workType: 'diagnose' };
  const answered = await api(thread + 'send', start);
  const ref = { id: answered.id, expectedRevision: answered.revision };
  assert.deepEqual(answered.turns[0].answer.steps, []);
  await api(thread + 'preview', { ...ref, plan: { steps: [{}] } }, { statuses: [409] });
  const accepted = await api(thread + 'resolve', ref);
  const byId = async id => (await api('/api/bootstrap')).requests.find(r => r.id === id);
  const initial = await byId(answered.id);
  assert.equal(initial.group, 'verified');
  assert.doesNotMatch(JSON.stringify(initial), /Local planning sheet/);
  const followup = { ...start, ...ref, message: 'Replace the framework and keep the accessible mobile menu.', intent: 'prepare', workType: 'deliver' };
  await api(thread + 'send', followup, { statuses: [409] });
  const revised = await api(thread + 'send', { ...followup, expectedRevision: accepted.revision });
  assert.equal(revised.turns.at(-1).direction.kind, 'revise');
  assert.ok(!revised.resolvedAt);
  await api(thread + 'resolve', { id: revised.id, expectedRevision: revised.revision }, { statuses: [409] });
  const handoff = { ...start, message: 'Check the mobile reading order.', from: revised.id, fromRevision: revised.revision };
  const denied = await api('/api/domains/other/conversations/send', handoff, { statuses: [404] });
  assert.ok(!JSON.stringify(denied).includes(start.message));
  const child = await api(thread + 'send', handoff);
  await restart();
  const parentRow = await byId(revised.id), childRow = await byId(child.id);
  assert.equal(parentRow.group, 'needs-me');
  assert.ok(parentRow.links.some(l => l.href === childRow.href));
  assert.ok(childRow.links.some(l => l.href === parentRow.href));
  const view = await api(thread + 'open', { id: child.id });
  assert.ok(!JSON.stringify(view).includes(start.message));
  assert.equal(view.turns.length, 1);
  assert.deepEqual(view.from, { id: revised.id, revision: revised.revision });
  const { cases, workflowRuns, schedules } = await api('/api/bootstrap');
  assert.deepEqual([cases, workflowRuns, schedules], [[], [], []]);
});

test('a delivered Case with lost or changed merge proof returns to the inbox for inspection', t => {
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  const merge = 'a'.repeat(40);
  const review = { merge, at: '2026-03-19T13:00:00Z' };
  const display = (delivery, outcomeReview = review) => {
    const record = { id: 'release', revision: 3, projectId: 'site', title: 'Update the reader journey',
      deliveryMode: 'phased', status: 'delivered', delivery, outcomeReview };
    return requestIndex({ agents: [], domains: [{ id: 'site' }], cases: [record], workflowRuns: [] }, { store })[0];
  };
  assert.equal(display({ finalMerge: merge }).group, 'verified');
  for (const result of [display({ reason: 'Missing merge proof.' }), display({ finalMerge: 'b'.repeat(40) }),
    display({ reason: 'Missing merge proof.' }, { at: review.at })]) {
    assert.equal(result.group, 'needs-me');
    assert.equal(result.visible, true);
    assert.ok(result.reason && result.nextAction);
  }
});

test('design comparison preserves attachment indices for the selected pair in the current handoff', () => {
  const designSource = { runId: 'run:' + '7'.repeat(52) + '012345abcdef' };
  const dir = 'design-012345abcdef/selected/';
  const desktop = dir + 'desktop.png';
  const mobile = dir + 'mobile.jpeg';
  const paths = [
    'design-012345abcdee/selected/desktop.png', desktop, 'design-012345abcdef/option-b/mobile.jpg',
    dir + 'notes.txt', dir + 'history/mobile.jpg', dir + 'draft.webp', mobile, 'archive/' + desktop,
    dir + 'sample.jpg.json', 'design-012345abcdef/selected-backup/desktop.png'
  ];
  const record = paths => ({ designSource, contextBundle: { files: paths.map(path => ({ path })) } });
  assert.deepEqual(selectedDesignFiles(record(paths)), [{ path: desktop, index: 1 }, { path: mobile, index: 6 }]);
  const jpg = dir + 'mobile.jpg';
  assert.deepEqual(selectedDesignFiles(record([desktop, jpg])), [{ path: desktop, index: 0 }, { path: jpg, index: 1 }]);
  for (const bad of [null, undefined, {}, { designSource }, { contextBundle: record(paths).contextBundle },
    { ...record(paths), designSource: { runId: 7 } }, { designSource, contextBundle: { files: {} } },
    record([]), record([desktop]), record([desktop, desktop]), record([desktop, null]), record([desktop, mobile, jpg]),
    record(['design-012345abcdee/selected/desktop.png', 'design-012345abcdee/selected/mobile.jpg'])]) {
    assert.deepEqual(selectedDesignFiles(bad), []);
  }
});
