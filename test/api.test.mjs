import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { get } from 'node:http';
import { createHomeLab } from '../examples/home-lab/server.mjs';

test('local HTTP workflow enforces intake, isolation and exact review', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-api-test-'));
  const app = await createHomeLab({ dataDir, port: 0 });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { token } = await (await fetch(`${app.url}/api/session`)).json();
  const api = async (path, method = 'GET', value, key) => {
    const response = await fetch(app.url + path, { method, headers: { Authorization: `Bearer ${token}`, ...(value ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: value ? JSON.stringify(value) : undefined });
    return { status: response.status, body: await response.json() };
  };
  await t.test('rejects unauthenticated and foreign-origin access', async () => {
    assert.equal((await fetch(`${app.url}/api/bootstrap`)).status, 401);
    assert.equal((await fetch(`${app.url}/api/session`, { headers: { Origin: 'https://unrelated.example' } })).status, 403);
    const hostStatus = await new Promise((resolve, reject) => {
      get(`${app.url}/api/session`, { headers: { Host: 'unrelated.example' } }, response => { response.resume(); resolve(response.statusCode); }).on('error', reject);
    });
    assert.equal(hostStatus, 403);
  });
  let project;
  await t.test('bootstrap provides only synthetic public projects and separate product contracts', async () => {
    const response = await api('/api/bootstrap'); assert.equal(response.status, 200);
    assert.equal(response.body.mode, 'demo'); assert.equal(response.body.projects.length, 5);
    assert(response.body.productExamples.every(item => item.status === 'contract-example'));
    assert(response.body.projects.every(item => !Object.hasOwn(item, 'repositoryPath')));
    project = response.body.projects[0];
  });
  let work;
  const intake = { projectId: 'platform-kit', workflowId: 'development', title: 'Handle whitespace', objective: 'Trim the greeting name and add regression coverage.', issue: { number: 1 } };
  await t.test('starts one case with authoritative issue data and idempotent admission', async () => {
    assert.equal((await api(`/api/projects/${project.id}/issues`)).status, 200);
    const first = await api('/api/cases', 'POST', { ...intake, issue: { number: 1, body: 'forged' }, executor: 'arbitrary', repositoryPath: '/unapproved' }, 'case-command-001');
    assert.equal(first.status, 202); work = first.body.case;
    assert.equal(work.executor, 'demo'); assert.notEqual(work.issue.body, 'forged');
    const duplicate = await api('/api/cases', 'POST', intake, 'case-command-001');
    assert.equal(duplicate.status, 200); assert.equal(duplicate.body.case.id, work.id); assert.equal(duplicate.body.duplicate, true);
    assert.equal((await api('/api/cases', 'POST', { ...intake, title: 'Changed' }, 'case-command-001')).status, 409);
  });
  await t.test('produces a real diff and independent fixture validation without editing the source', async () => {
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      work = (await api(`/api/cases/${work.id}`)).body;
      if (['review_ready', 'failed'].includes(work.status)) break;
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(work.status, 'review_ready', work.error);
    assert.match(work.evidence.diff, /name\.trim/);
    assert(work.evidence.checks.some(check => check.name === 'Synthetic regression tests' && check.independent && check.status === 'pass'));
    assert(!Object.hasOwn(work, 'reviewGitPath')); assert(!Object.hasOwn(work, 'sourceRepository'));
    assert.doesNotMatch(await readFile(join(dataDir, 'demo-repository', 'greeting.mjs'), 'utf8'), /trim/);
  });
  await t.test('rejects stale review and accepts exactly one concurrent current review', async () => {
    const decision = { choice: 'accept', expectedRevision: work.revision, actionDigest: work.evidence.digest };
    assert.equal((await api(`/api/cases/${work.id}/review`, 'POST', { ...decision, actionDigest: 'wrong' })).status, 409);
    const results = await Promise.all([api(`/api/cases/${work.id}/review`, 'POST', decision), api(`/api/cases/${work.id}/review`, 'POST', decision)]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 409]);
    const accepted = results.find(result => result.status === 200).body.case;
    assert.equal(accepted.status, 'accepted'); assert.equal(accepted.decision.scope, 'prepared-result-review-only');
    assert.equal((await api(`/api/cases/${work.id}/merge`, 'POST', {})).status, 404);
    const patch = await fetch(`${app.url}/api/cases/${work.id}/patch`, { headers: { Authorization: `Bearer ${token}` } });
    assert.equal(await patch.text(), work.evidence.diff);
  });
});

test('private configuration cannot run the host demo writer on an arbitrary repository', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-private-demo-test-'));
  const configPath = join(dataDir, 'private-config.json');
  let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  await writeFile(configPath, JSON.stringify({ projects: [{ id: 'private-fixture', name: 'Private fixture', executor: 'demo', repositoryPath: join(dataDir, 'untrusted-repository') }] }));
  await assert.rejects(async () => { app = await createHomeLab({ dataDir, configPath, port: 0 }); }, /Private projects require the Codex executor/);
});

test('a full queue preserves idempotent receipts and rejects only new admissions', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-capacity-test-'));
  const app = await createHomeLab({ dataDir, port: 0 });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  // Hold all admissions pending so capacity is deterministic, without a model or timer race.
  await app.executor.stop();
  const { token } = await (await fetch(`${app.url}/api/session`)).json();
  const input = { projectId: 'platform-kit', workflowId: 'development', title: 'Capacity fixture', objective: 'Prepare a bounded fixture change.' };
  const create = async key => {
    const response = await fetch(`${app.url}/api/cases`, {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(input)
    });
    return { status: response.status, body: await response.json() };
  };
  let first;
  for (let index = 0; index < 10; index++) {
    const response = await create(`capacity-${index}`);
    assert.equal(response.status, 202);
    assert.equal(response.body.case.status, 'queued');
    first ??= response.body.case;
  }
  const records = app.store.list();
  const events = records.map(record => app.store.events(record.id));
  const replay = await create('capacity-0');
  assert.equal(replay.status, 200);
  assert.equal(replay.body.duplicate, true);
  assert.equal(replay.body.case.id, first.id);
  const rejected = await create('capacity-next');
  assert.equal(rejected.status, 429);
  assert.equal(rejected.body.error.code, 'queue_full');
  assert.deepEqual(app.store.list(), records);
  assert.deepEqual(records.map(record => app.store.events(record.id)), events);

  app.executor.cancel(first.id, first.revision);
  const retryNew = await create('capacity-next');
  assert.equal(retryNew.status, 202);
  assert.equal(retryNew.body.duplicate, false);
  assert.equal(app.store.list().filter(record => record.status === 'queued').length, 10);
});
