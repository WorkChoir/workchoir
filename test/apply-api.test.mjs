import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { createDemoRepository, runProcess, snapshot } from '../lib/executor.mjs';

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'home-lab-apply-api-'));
  const dataDir = join(directory, 'data');
  const f = { directory, dataDir, source: join(dataDir, 'demo-repository'), app: await createHomeLab({ dataDir, port: 0 }) };
  async function session() { f.token = (await (await fetch(`${f.app.url}/api/session`)).json()).token; }
  await session();
  f.api = async (path, method = 'GET', value, key) => {
    const response = await fetch(f.app.url + path, { method, headers: { Authorization: `Bearer ${f.token}`, ...(value ? { 'Content-Type': 'application/json' } : {}), ...(key ? { 'Idempotency-Key': key } : {}) }, body: value ? JSON.stringify(value) : undefined });
    return { status: response.status, body: await response.json() };
  };
  f.restart = async () => { await f.app.close(); f.app = await createHomeLab({ dataDir, port: 0 }); await session(); };
  t.after(async () => { await f.app.close(); await rm(directory, { recursive: true, force: true }); });
  return f;
}

async function prepare(f, workflowId = 'development') {
  const response = await f.api('/api/cases', 'POST', { projectId: 'platform-kit', workflowId, title: 'Reviewed application fixture', objective: 'Prepare a scoped local change for human review.' }, `apply-${workflowId}`);
  assert.equal(response.status, 202);
  let record = response.body.case;
  const deadline = Date.now() + 15_000;
  while (['queued', 'preparing', 'running', 'validating'].includes(record.status)) {
    assert.ok(Date.now() < deadline, 'Fixture preparation did not finish.');
    await new Promise(resolve => setTimeout(resolve, 20));
    record = (await f.api(`/api/cases/${record.id}`)).body;
  }
  assert.equal(record.status, 'review_ready', record.error);
  return record;
}

const command = record => ({ expectedRevision: record.revision, actionDigest: record.evidence.digest });

test('authenticated apply uses only the configured repository and persists a replayable local-write receipt', async t => {
  const f = await fixture(t);
  const unrelated = join(f.directory, 'unrelated');
  await createDemoRepository(unrelated);
  const unrelatedBefore = await snapshot(unrelated);
  const sourceBefore = await snapshot(f.source);
  let record = await prepare(f);
  const path = `/api/cases/${record.id}/apply`;
  assert.equal((await f.api(path, 'POST', command(record))).status, 409);
  const acceptance = await f.api(`/api/cases/${record.id}/review`, 'POST', { ...command(record), choice: 'accept' });
  assert.equal(acceptance.status, 200);
  record = acceptance.body.case;
  assert.deepEqual(await snapshot(f.source), sourceBefore);
  const input = { ...command(record), repositoryPath: unrelated, sourceRepository: unrelated, targetDirectory: unrelated, patch: 'untrusted replacement patch', executor: 'arbitrary' };
  const unauthenticated = await fetch(f.app.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(unauthenticated.status, 401);
  const crossOrigin = await fetch(f.app.url + path, { method: 'POST', headers: { Authorization: `Bearer ${f.token}`, Origin: 'https://unrelated.example', 'Content-Type': 'application/json' }, body: JSON.stringify(input) });
  assert.equal(crossOrigin.status, 403);
  assert.equal((await f.api(path, 'POST', { actionDigest: record.evidence.digest })).status, 400);
  assert.equal((await f.api(path, 'POST', { ...command(record), actionDigest: 'different-review' })).status, 409);
  assert.deepEqual(await snapshot(f.source), sourceBefore);
  const result = await f.api(path, 'POST', input);
  assert.equal(result.status, 200, JSON.stringify(result.body));
  assert.equal(result.body.case.status, 'accepted');
  assert.equal(result.body.case.application.state, 'applied');
  assert.equal(result.body.case.application.scope, 'local-working-tree');
  assert.equal(result.body.case.application.actionDigest, record.evidence.digest);
  assert.ok(!Object.hasOwn(result.body.case, 'sourceRepository'));
  assert.ok(!Object.hasOwn(result.body.case, 'reviewGitPath'));
  assert.match(await readFile(join(f.source, 'greeting.mjs'), 'utf8'), /name\.trim\(\)/);
  assert.deepEqual(await snapshot(unrelated), unrelatedBefore);
  const index = await runProcess('git', ['diff', '--cached', '--name-only'], { cwd: f.source });
  assert.equal(index.code, 0, index.stderr);
  assert.equal(index.stdout, '');
  const appliedSnapshot = await snapshot(f.source);
  await f.restart();
  const replay = await f.api(path, 'POST', command(record));
  assert.equal(replay.status, 200, JSON.stringify(replay.body));
  assert.deepEqual(replay.body.case.application, result.body.case.application);
  assert.equal(replay.body.case.revision, result.body.case.revision);
  assert.deepEqual(await snapshot(f.source), appliedSnapshot);
  assert.equal((await f.api(path, 'POST', { ...command(record), actionDigest: 'different-review' })).status, 409);
  for (const action of ['merge', 'push', 'publish', 'deploy']) assert.equal((await f.api(`/api/cases/${record.id}/${action}`, 'POST', command(record))).status, 404);
});

test('accepted content preparation cannot use the development application endpoint', async t => {
  const f = await fixture(t);
  const sourceBefore = await snapshot(f.source);
  const record = await prepare(f, 'marketing');
  const acceptance = await f.api(`/api/cases/${record.id}/review`, 'POST', { ...command(record), choice: 'accept' });
  assert.equal(acceptance.status, 200);
  const applied = await f.api(`/api/cases/${record.id}/apply`, 'POST', command(acceptance.body.case));
  assert.ok([409, 422].includes(applied.status), JSON.stringify(applied.body));
  assert.deepEqual(await snapshot(f.source), sourceBefore);
  const saved = await f.api(`/api/cases/${record.id}`);
  assert.equal(saved.body.status, 'accepted');
  assert.equal(saved.body.application, undefined);
});
