import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { createDemoRepository, inspectEvidence, prepareCheckout, runProcess, snapshot } from '../lib/executor.mjs';

async function fixture(t, { enabled = true, requiredChecks } = {}) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-release-api-')));
  const source = join(directory, 'source'); await createDemoRepository(source);
  const base = await runProcess('git', ['rev-parse', 'HEAD'], { cwd: source }); assert.equal(base.code, 0, base.stderr);
  const project = { id: 'release-fixture', name: 'Release fixture', enabled: true, repositoryPath: source, githubRepository: 'example-owner/example-project', release: { enabled, baseBranch: 'main', mergeMethod: 'squash' } };
  if (requiredChecks) project.release.requiredChecks = requiredChecks;
  const configPath = join(directory, 'projects.local.json'); await writeFile(configPath, JSON.stringify({ projects: [project] }));
  const f = { directory, source, project, dataDir: join(directory, 'data'), calls: [], state: 'waiting_ci', baseCommit: base.stdout.trim(), commitSha: 'b'.repeat(40) };
  const call = (name, args) => f.calls.push({ name, args: structuredClone(args) });
  const releaseAdapters = {
    git: {
      prepare: async args => { call('prepare', args); return { commitSha: f.commitSha, directory: join(f.dataDir, 'release-checkout') }; },
      push: async args => { call('push', args); if (f.pushError) throw f.pushError; return { pushed: true }; },
    },
    github: {
      getBase: async args => { call('getBase', args); return { sha: f.baseCommit }; },
      findPullRequest: async args => { call('findPullRequest', args); return f.pr ?? null; },
      createPullRequest: async args => { call('createPullRequest', args); f.pr = { number: 9, url: 'https://github.com/example-owner/example-project/pull/9', headSha: f.commitSha, headRepository: project.githubRepository, headBranch: args.branch, baseBranch: 'main' }; return f.pr; },
      observe: async args => { call('observe', args); return { state: f.state, reason: f.state === 'ready' ? 'CI passed.' : 'CI is running.', pr: f.pr, checks: [{ name: 'test', state: f.state === 'ready' ? 'success' : 'pending' }], reviewDecision: f.state === 'ready' ? 'APPROVED' : 'REVIEW_REQUIRED' }; },
      merge: async args => { call('merge', args); return { merged: true, sha: 'd'.repeat(40) }; },
      getMergeResult: async args => { call('getMergeResult', args); return { pending: true }; },
    },
  };
  const options = { dataDir: f.dataDir, configPath, port: 0, releaseAdapters };
  f.app = await createHomeLab(options);
  const session = async () => { f.token = (await (await fetch(f.app.url + '/api/session')).json()).token; }; await session();
  f.api = async (path, method = 'GET', value) => {
    const response = await fetch(f.app.url + path, { method, headers: { Authorization: `Bearer ${f.token}`, ...(value ? { 'Content-Type': 'application/json' } : {}) }, body: value ? JSON.stringify(value) : undefined });
    return { status: response.status, body: await response.json() };
  };
  f.current = () => f.app.store.get(f.id);
  f.command = (autoMerge = true) => ({ expectedRevision: f.current().revision, actionDigest: f.current().evidence.digest, autoMerge });
  f.count = name => f.calls.filter(item => item.name === name).length;
  f.restart = async () => { await f.app.close(); f.app = await createHomeLab(options); await session(); await f.app.releases.wait(); };
  t.after(async () => { await f.app.close(); await rm(directory, { recursive: true, force: true }); });
  return f;
}

async function reviewedCase(f, workflowId = 'development') {
  let record = f.app.store.create({ projectId: f.project.id, workflowId, executor: 'codex', title: 'Reviewed release fixture', objective: 'Private objective stays local.' }, `release-api-${workflowId}`).record;
  const preparation = await prepareCheckout(f.project, join(f.dataDir, 'checkouts', record.id));
  await writeFile(join(preparation.checkoutPath, 'README.md'), '# Reviewed release change\n');
  const evidence = await inspectEvidence(preparation.checkoutPath, preparation.baseCommit, [], '', preparation.reviewGitPath);
  record = f.app.store.update(record.id, { ...preparation, status: 'review_ready', evidence });
  record = await f.app.executor.review(record.id, { choice: 'accept', expectedRevision: record.revision, actionDigest: evidence.digest });
  f.id = record.id; return record;
}

test('authenticated release publishes only host-bound reviewed work and preserves a receipt across restart', async t => {
  const f = await fixture(t); await reviewedCase(f); const before = await snapshot(f.source);
  const path = `/api/cases/${f.id}/release`;
  const bootstrap = await f.api('/api/bootstrap');
  assert.deepEqual(bootstrap.body.projects[0].release, { enabled: true, baseBranch: 'main', mergeMethod: 'squash' });
  assert.equal(bootstrap.body.projects[0].repositoryPath, undefined);
  const input = { ...f.command(false), repositoryPath: '/untrusted-target', githubRepository: 'another-owner/untrusted-project', baseBranch: 'untrusted', mergeMethod: 'merge', patch: 'untrusted replacement' };
  const unauthorized = await fetch(f.app.url + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input) }); assert.equal(unauthorized.status, 401);
  const crossOrigin = await fetch(f.app.url + path, { method: 'POST', headers: { Authorization: `Bearer ${f.token}`, 'Content-Type': 'application/json', Origin: 'https://unrelated.example' }, body: JSON.stringify(input) }); assert.equal(crossOrigin.status, 403);
  assert.equal((await f.api(path, 'POST', { actionDigest: input.actionDigest, autoMerge: false })).status, 400);
  assert.equal((await f.api(path, 'POST', { ...input, actionDigest: 'another-review' })).status, 409);
  const response = await f.api(path, 'POST', input); assert.equal(response.status, 202, JSON.stringify(response.body));
  await f.app.releases.wait();
  const result = await f.api(`/api/cases/${f.id}`);
  assert.equal(result.body.status, 'accepted'); assert.equal(result.body.release.state, 'waiting_ci');
  assert.equal(result.body.release.repository, f.project.githubRepository); assert.equal(result.body.release.baseBranch, 'main');
  assert.equal(result.body.release.autoMerge, false); assert.equal(result.body.release.directory, undefined);
  assert.equal(result.body.sourceRepository, undefined); assert.equal(result.body.reviewGitPath, undefined);
  assert.equal(f.calls.find(item => item.name === 'prepare').args.project.repositoryPath, f.source);
  assert.equal(f.calls.find(item => item.name === 'prepare').args.record.evidence.diff, f.current().evidence.diff);
  assert.ok(!f.calls.find(item => item.name === 'createPullRequest').args.body.includes('Private objective stays local.'));
  assert.deepEqual(await snapshot(f.source), before);
  await f.restart();
  const replay = await f.api(path, 'POST', input); assert.equal(replay.status, 202, JSON.stringify(replay.body));
  assert.equal(replay.body.case.release.pr.number, 9); assert.equal(f.count('push'), 1); assert.equal(f.count('createPullRequest'), 1); assert.equal(f.count('merge'), 0);
});

test('authenticated history links a release to its case and keeps synchronization gated by a merge', async t => {
  const f = await fixture(t); await reviewedCase(f);
  const path = `/api/cases/${f.id}/release`;
  const byCase = '/api/trace?case=' + f.id;
  assert.equal((await fetch(f.app.url + byCase)).status, 401);
  assert.equal((await f.api(byCase + '&case=' + f.id)).status, 400);
  const pending = await f.api(byCase);
  assert.equal(pending.status, 200);
  assert.equal(pending.body.stages.find(stage => stage.kind === 'release').status, 'not_requested');
  await f.api(path, 'POST', f.command(false));
  await f.app.releases.wait();
  const linked = await f.api('/api/trace?pr=' + encodeURIComponent(f.project.githubRepository + '#9'));
  assert.equal(linked.status, 200);
  assert.equal(linked.body.caseId, f.id);
  assert.equal(linked.body.pr.number, 9);
  assert.deepEqual(linked.body, (await f.api(byCase)).body);
  assert.ok(!JSON.stringify(linked.body).includes(f.source));
  for (const action of ['inspect', 'sync']) {
    const result = await f.api(path + '/' + action, 'POST', { expectedRevision: f.current().revision });
    assert.equal(result.status, 409);
    assert.equal(result.body.error.code, 'merge_required');
  }
});

test('the configured check names reach both GitHub gates even when the caller tries to replace them', async t => {
  const f = await fixture(t, { requiredChecks: ['validate-site'] }); await reviewedCase(f);
  f.state = 'ready';
  const result = await f.api(`/api/cases/${f.id}/release`, 'POST', { ...f.command(), requiredChecks: [] });
  assert.equal(result.status, 202);
  await f.app.releases.wait();
  assert.deepEqual(f.current().release.requiredChecks, ['validate-site']);
  for (const name of ['observe', 'merge']) assert.deepEqual(f.calls.find(call => call.name === name).args.requiredChecks, ['validate-site']);
});

test('draft authorization survives restart and cannot become a ready PR or automatic merge by replay', async t => {
  const f = await fixture(t); await reviewedCase(f);
  const path = `/api/cases/${f.id}/release`;
  const input = { ...f.command(false), draft: true };
  for (const invalid of [{ ...input, autoMerge: true }, { ...input, draft: 'false' }]) {
    assert.equal((await f.api(path, 'POST', invalid)).status, 409);
  }
  assert.equal(f.count('push'), 0);
  assert.equal((await f.api(path, 'POST', input)).status, 202);
  await f.app.releases.wait();
  assert.equal(f.calls.find(item => item.name === 'createPullRequest').args.draft, true);
  await f.restart();
  assert.equal(f.current().release.draft, true);
  assert.equal((await f.api(path, 'POST', input)).status, 202);
  assert.equal((await f.api(path, 'POST', { ...input, draft: false })).status, 409);
  f.state = 'ready';
  assert.equal((await f.api(path + '/observe', 'POST', { expectedRevision: f.current().revision })).status, 200);
  assert.equal(f.count('createPullRequest'), 1);
  assert.equal(f.count('merge'), 0);
});

test('release controls enforce revisions and pause/resume before an authorized CI-gated merge', async t => {
  const f = await fixture(t); await reviewedCase(f); const path = `/api/cases/${f.id}/release`;
  assert.equal((await f.api(path, 'POST', f.command())).status, 202); await f.app.releases.wait();
  assert.equal((await f.api(path + '/pause', 'POST', { expectedRevision: 0 })).status, 409);
  const paused = await f.api(path + '/pause', 'POST', { expectedRevision: f.current().revision }); assert.equal(paused.status, 200); assert.equal(paused.body.case.release.state, 'paused');
  f.state = 'ready';
  assert.equal((await f.api(path + '/observe', 'POST', { expectedRevision: f.current().revision })).status, 409); assert.equal(f.count('merge'), 0);
  const resumed = await f.api(path + '/resume', 'POST', { expectedRevision: f.current().revision }); assert.equal(resumed.status, 200);
  const observed = await f.api(path + '/observe', 'POST', { expectedRevision: f.current().revision }); assert.equal(observed.status, 200, JSON.stringify(observed.body));
  assert.equal(observed.body.case.release.state, 'merged'); assert.equal(observed.body.case.release.mergeSha, 'd'.repeat(40));
  assert.equal(f.count('merge'), 1); assert.equal(f.calls.find(item => item.name === 'merge').args.expectedHead, f.commitSha);
  assert.equal((await f.api(path + '/resume', 'POST', { expectedRevision: f.current().revision })).status, 409);
});

test('disabled projects, non-development work and changed reviewed bytes cannot publish through the API', async t => {
  const disabled = await fixture(t, { enabled: false }); await reviewedCase(disabled);
  const disabledResult = await disabled.api(`/api/cases/${disabled.id}/release`, 'POST', disabled.command());
  assert.equal(disabledResult.status, 409); assert.equal(disabledResult.body.error.code, 'release_disabled'); assert.equal(disabled.calls.length, 0);
  const otherRole = await fixture(t); await reviewedCase(otherRole, 'marketing');
  const roleResult = await otherRole.api(`/api/cases/${otherRole.id}/release`, 'POST', otherRole.command());
  assert.equal(roleResult.status, 409); assert.equal(roleResult.body.error.code, 'release_not_approved'); assert.equal(otherRole.calls.length, 0);
  const changed = await fixture(t); await reviewedCase(changed);
  assert.deepEqual(changed.calls.map(call => call.name), ['getBase']); // review checked freshness
  changed.calls.length = 0;
  await writeFile(join(changed.current().checkoutPath, 'README.md'), '# Unreviewed replacement\n');
  const changedResult = await changed.api(`/api/cases/${changed.id}/release`, 'POST', changed.command());
  assert.equal(changedResult.status, 409); assert.equal(changedResult.body.error.code, 'evidence_changed'); assert.equal(changed.calls.length, 0);
});

test('lost publication responses remain visible as reconciliation receipts and cannot trigger duplicate pushes', async t => {
  const f = await fixture(t); await reviewedCase(f); f.pushError = new Error('Synthetic push response lost.'); const path = `/api/cases/${f.id}/release`;
  const input = f.command(); assert.equal((await f.api(path, 'POST', input)).status, 202); await f.app.releases.wait();
  const saved = await f.api(`/api/cases/${f.id}`); assert.equal(saved.body.release.state, 'reconciliation_required');
  const replay = await f.api(path, 'POST', input); assert.equal(replay.status, 202); assert.equal(replay.body.case.release.state, 'reconciliation_required');
  assert.equal(f.count('push'), 1); assert.equal(f.count('createPullRequest'), 0);
  assert.equal((await f.api(path + '/observe', 'POST', { expectedRevision: f.current().revision })).status, 409);
});
