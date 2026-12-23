import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { ReleaseManager, canRetryPublication } from '../lib/release.mjs';
import { AppError, Store } from '../lib/store.mjs';

function deferred() {
  let resolve, reject;
  const promise = new Promise((accept, refuse) => { resolve = accept; reject = refuse; });
  return { promise, resolve, reject };
}

async function releaseFixture(t) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-release-manager-')));
  const source = join(directory, 'source'); await mkdir(source);
  const store = new Store(':memory:');
  const project = { id: 'release-fixture', enabled: true, mode: 'live', executor: 'codex', repositoryPath: source, githubRepository: 'example-owner/example-project', release: { enabled: true, baseBranch: 'main', mergeMethod: 'squash' } };
  const f = { directory, source, store, project, time: Date.parse('2026-12-18T10:00:00Z'), calls: [], handlers: {}, observations: [{ state: 'waiting_ci', reason: 'CI is running.', checks: [{ name: 'test', state: 'pending' }] }], mergeResult: { pending: true, requestId: 'merge-request-fixture' }, mergeStatus: { pending: true } };
  const baseCommit = 'a'.repeat(40), commitSha = 'b'.repeat(40), actionDigest = 'c'.repeat(64);
  let record = store.create({ projectId: project.id, workflowId: 'development', executor: 'codex', title: 'Reviewed change', objective: 'Publish only the reviewed fixture patch.' }, 'release-fixture-command').record;
  record = store.update(record.id, { status: 'accepted', sourceRepository: source, baseCommit, evidence: { digest: actionDigest, diff: 'approved fixture patch', files: ['README.md'], checks: [{ name: 'Review integrity', independent: true, status: 'pass' }] }, decision: { choice: 'accept', actionDigest } });
  f.id = record.id;
  f.current = () => store.get(f.id);
  f.input = (autoMerge = true) => ({ expectedRevision: f.current().revision, actionDigest, autoMerge });
  const call = async (name, args, fallback) => {
    f.calls.push({ name, args: structuredClone(args) });
    return f.handlers[name] ? f.handlers[name](args) : fallback();
  };
  f.pr = () => ({ number: 17, url: 'https://github.com/example-owner/example-project/pull/17', headSha: commitSha, headRepository: project.githubRepository, baseBranch: 'main', headBranch: f.current().release.branch });
  f.git = {
    prepare: args => call('prepare', args, () => ({ commitSha, checkoutPath: join(directory, 'release-checkout') })),
    push: args => call('push', args, () => ({ pushed: true })),
  };
  f.github = {
    getBase: args => call('getBase', args, () => ({ sha: baseCommit })),
    findPullRequest: args => call('findPullRequest', args, () => null),
    createPullRequest: args => call('createPullRequest', args, () => f.pr()),
    observe: args => call('observe', args, () => ({ ...(f.observations.length > 1 ? f.observations.shift() : f.observations[0]), pr: f.pr() })),
    merge: args => call('merge', args, () => f.mergeResult),
    getMergeResult: args => call('getMergeResult', args, () => f.mergeStatus),
  };
  const options = { store, dataDir: directory, projectFor: () => f.project, verifyEvidence: args => call('verifyEvidence', args, () => undefined), git: f.git, github: f.github, now: () => f.time, pollIntervalMs: 1000, watchDurationMs: 10_000 };
  f.manager = new ReleaseManager(options);
  f.replaceManager = async () => { await f.manager.stop(); f.manager = new ReleaseManager(options); };
  f.count = name => f.calls.filter(item => item.name === name).length;
  f.start = async autoMerge => { const admitted = await f.manager.start(f.id, f.input(autoMerge)); await f.manager.wait(); return admitted; };
  f.observe = () => f.manager.observe(f.id, f.current().revision);
  t.after(async () => { await f.manager.stop(); store.close(); await rm(directory, { recursive: true, force: true }); });
  return f;
}

const readyObservation = { state: 'ready', reason: 'CI and GitHub requirements passed.', checks: [{ name: 'test', state: 'success' }], reviewDecision: 'APPROVED' };

test('release requires accepted Development, its exact digest, current revision and explicit merge scope', async t => {
  const f = await releaseFixture(t);
  const valid = f.current();
  for (const patch of [{ status: 'review_ready' }, { workflowId: 'marketing' }, { decision: { choice: 'rework', actionDigest: valid.evidence.digest } }]) {
    f.store.update(f.id, patch);
    await assert.rejects(f.manager.start(f.id, f.input()), { code: 'release_not_approved' });
    f.store.update(f.id, { status: valid.status, workflowId: valid.workflowId, decision: valid.decision });
  }
  await assert.rejects(f.manager.start(f.id, { ...f.input(), expectedRevision: 0 }), { code: 'stale_release' });
  await assert.rejects(f.manager.start(f.id, { ...f.input(), actionDigest: 'another-patch' }), { code: 'release_scope_required' });
  await assert.rejects(f.manager.start(f.id, { ...f.input(), autoMerge: undefined }), { code: 'release_scope_required' });
  f.project.release.enabled = false;
  await assert.rejects(f.manager.start(f.id, f.input()), { code: 'release_disabled' });
  assert.equal(f.current().release, undefined);
  assert.equal(f.calls.length, 0, 'No Git or GitHub operation is permitted before authorization.');
});

test('an accepted patch is published once without local application; replay cannot replace the merge policy', async t => {
  const f = await releaseFixture(t); const original = f.input();
  const admitted = await f.start();
  assert.equal(admitted.release.state, 'preparing');
  assert.equal(f.current().status, 'accepted');
  assert.equal(f.current().application, undefined);
  assert.equal(f.current().release.state, 'waiting_ci');
  assert.equal(f.current().release.actionDigest, original.actionDigest);
  assert.match(f.current().release.branch, /^codex\/homelab-/);
  assert.equal(f.count('prepare'), 1); assert.equal(f.count('push'), 1); assert.equal(f.count('createPullRequest'), 1);
  const receipt = f.current().release;
  const replay = await f.manager.start(f.id, original);
  assert.deepEqual(replay.release, receipt);
  await assert.rejects(f.manager.start(f.id, { ...original, autoMerge: false }), { code: 'release_exists' });
  assert.equal(f.count('push'), 1); assert.equal(f.count('createPullRequest'), 1);
  const preparation = f.calls.find(call => call.name === 'prepare').args;
  assert.equal(preparation.record.evidence.diff, 'approved fixture patch');
  assert.equal(preparation.record.decision.actionDigest, original.actionDigest);
  assert.equal(f.count('merge'), 0);
});

test('observation loops through CI and human review, then follows one asynchronous merge receipt', async t => {
  const f = await releaseFixture(t);
  f.observations = [f.observations[0], { state: 'waiting_review', reason: 'An approval is required.', checks: [{ name: 'test', state: 'success' }], reviewDecision: 'REVIEW_REQUIRED' }, readyObservation];
  await f.start(); assert.equal(f.current().release.state, 'waiting_ci');
  await f.observe(); assert.equal(f.current().release.state, 'waiting_review'); assert.equal(f.count('merge'), 0);
  await f.observe(); assert.equal(f.current().release.state, 'merging'); assert.equal(f.current().release.mergeRequestId, 'merge-request-fixture');
  assert.equal(f.count('merge'), 1);
  await f.observe(); assert.equal(f.current().release.state, 'merging'); assert.equal(f.count('getMergeResult'), 1);
  f.mergeStatus = { merged: true, sha: 'd'.repeat(40) };
  await f.observe(); assert.equal(f.current().release.state, 'merged'); assert.equal(f.current().release.nextPollAt, null);
  assert.equal(f.current().release.mergeSha, 'd'.repeat(40)); assert.equal(f.count('merge'), 1);
  assert.equal(f.calls.find(call => call.name === 'merge').args.expectedHead, 'b'.repeat(40));
  assert.equal(f.calls.find(call => call.name === 'merge').args.method, 'squash');
});

test('observe-only authorization never merges even when all GitHub gates pass', async t => {
  const f = await releaseFixture(t); f.observations = [readyObservation];
  await f.start(false); await f.observe();
  assert.equal(f.current().release.state, 'ready'); assert.equal(f.current().release.autoMerge, false);
  assert.equal(f.count('merge'), 0); assert.equal(f.count('getMergeResult'), 0);
  assert.equal(f.current().release.pollCount, 2);
});

test('pausing an in-flight observation prevents its ready result from requesting a merge; resume rechecks', async t => {
  const f = await releaseFixture(t); await f.start();
  const entered = deferred(), result = deferred();
  f.handlers.observe = () => { entered.resolve(); return result.promise; };
  const observing = f.observe(); await entered.promise;
  f.manager.pause(f.id, f.current().revision);
  result.resolve({ ...readyObservation, pr: f.pr() }); await observing;
  assert.equal(f.current().release.state, 'paused'); assert.equal(f.current().release.nextPollAt, null); assert.equal(f.count('merge'), 0);
  delete f.handlers.observe; f.observations = [readyObservation];
  f.manager.resume(f.id, f.current().revision); await f.observe();
  assert.equal(f.current().release.state, 'merging'); assert.equal(f.count('merge'), 1);
});

test('an observation failure cannot unpause a release or schedule future automatic work', async t => {
  const f = await releaseFixture(t); await f.start();
  const entered = deferred(), result = deferred();
  f.handlers.observe = () => { entered.resolve(); return result.promise; };
  const observing = f.observe(); await entered.promise;
  f.manager.pause(f.id, f.current().revision);
  result.reject(new Error('Synthetic connection failure.')); await observing;
  assert.equal(f.current().release.state, 'paused'); assert.equal(f.current().release.nextPollAt, null); assert.equal(f.count('merge'), 0);
});

test('changed project bindings and changed approved evidence stop observation before remote calls', async t => {
  for (const change of ['repository', 'digest']) {
    const f = await releaseFixture(t); await f.start(); const before = f.count('observe');
    if (change === 'repository') f.project.githubRepository = 'example-owner/another-project';
    else f.store.update(f.id, current => ({ evidence: { ...current.evidence, digest: 'e'.repeat(64) } }));
    await f.observe();
    assert.equal(f.current().release.state, 'blocked'); assert.equal(f.count('observe'), before); assert.equal(f.count('merge'), 0);
  }
});

test('remote base drift blocks before Git preparation or publication', async t => {
  const f = await releaseFixture(t); f.handlers.getBase = () => ({ sha: 'f'.repeat(40) });
  await f.start();
  assert.equal(f.current().release.state, 'blocked'); assert.equal(f.count('prepare'), 0); assert.equal(f.count('push'), 0); assert.equal(f.count('createPullRequest'), 0);
});

test('a push to main during branch publication stops PR creation and keeps the branch receipt', async t => {
  const f = await releaseFixture(t);
  f.handlers.push = () => { f.handlers.getBase = () => ({ sha: 'f'.repeat(40) }); };
  await f.start();
  const { release } = f.current();
  assert.ok(release.pushedAt);
  assert.equal(f.count('createPullRequest'), 0);
  assert.equal(release.state, 'blocked');
  assert.equal(release.observedBase, 'f'.repeat(40));
  assert.equal(release.beforePush, false);
});

test('passing CI on the approved head cannot authorize a merge on a different main', async t => {
  const f = await releaseFixture(t);
  await f.start();
  f.handlers.observe = args => {
    assert.equal(args.expectedBase, f.current().baseCommit);
    return { ...readyObservation, pr: { ...f.pr(), baseSha: 'e'.repeat(40) } };
  };
  await f.observe();
  assert.equal(f.count('merge'), 0);
  assert.equal(f.current().release.state, 'blocked');
  assert.equal(f.current().release.observedBase, 'e'.repeat(40));
  assert.ok(!f.current().release.mergeRequestedAt);
  f.handlers.observe = () => ({ state: 'merged', pr: { ...f.pr(), baseSha: 'e'.repeat(40) } });
  await f.observe();
  assert.equal(f.current().release.state, 'merged');
});

test('base movement during final checks blocks the open PR without an uncertain merge receipt', async t => {
  for (const phase of ['manager', 'adapter']) {
    const f = await releaseFixture(t);
    await f.start();
    const newer = 'd'.repeat(40);
    f.observations = [readyObservation];
    if (phase === 'manager') f.handlers.getBase = () => ({ sha: newer });
    else f.handlers.merge = args => {
      assert.equal(args.expectedBase, f.current().baseCommit);
      throw Object.assign(new Error('Main moved before submission'), { code: 'remote_base_changed', observedBase: newer });
    };
    await f.observe();
    const { release } = f.current();
    assert.equal(f.count('merge'), phase === 'manager' ? 0 : 1);
    assert.equal(release.state, 'blocked');
    assert.equal(release.observedBase, newer);
    assert.ok(!release.mergeRequestedAt);
    assert.ok(!release.mergeRequestId);
  }
});

test('lost push, PR-create and merge responses retain uncertainty and never replay remote writes', async t => {
  for (const operation of ['push', 'createPullRequest', 'merge']) {
    const f = await releaseFixture(t); f.handlers[operation] = () => { throw new Error('Synthetic response lost after possible remote effect.'); };
    if (operation === 'merge') f.observations = [readyObservation];
    await f.start();
    assert.equal(f.current().release.state, 'reconciliation_required', operation);
    const before = f.calls.length;
    await f.manager.start(f.id, f.input()); await f.manager.recover();
    assert.equal(f.calls.length, before, `${operation} must not be retried.`);
    assert.equal(f.count(operation), 1);
  }
});

test('restart finds an existing matching PR without replaying publication; missing or changed PR needs inspection', async t => {
  for (const match of [true, false]) {
    const f = await releaseFixture(t); await f.start();
    f.store.update(f.id, current => ({ release: { ...current.release, state: 'publishing', pr: undefined } }));
    f.handlers.findPullRequest = () => match ? f.pr() : { ...f.pr(), headSha: 'e'.repeat(40) };
    await f.replaceManager(); await f.manager.recover();
    assert.equal(f.current().release.state, match ? 'waiting_ci' : 'reconciliation_required');
    assert.equal(f.count('push'), 1); assert.equal(f.count('createPullRequest'), 1);
  }
});

test('restart resumes an acknowledged asynchronous merge by reading its receipt, without submitting again', async t => {
  const f = await releaseFixture(t); f.observations = [readyObservation]; await f.start();
  assert.equal(f.current().release.state, 'merging');
  await f.replaceManager(); await f.manager.recover();
  f.mergeStatus = { merged: true, sha: 'd'.repeat(40) }; await f.observe();
  assert.equal(f.current().release.state, 'merged'); assert.equal(f.count('merge'), 1); assert.equal(f.count('getMergeResult'), 1);
});

test('a bounded observation window pauses before remote reads and requires explicit resume', async t => {
  const f = await releaseFixture(t); await f.start(); const before = f.count('observe');
  f.time += 10_000; await f.observe();
  assert.equal(f.current().release.state, 'paused'); assert.equal(f.count('observe'), before); assert.equal(f.count('merge'), 0);
  f.manager.resume(f.id, f.current().revision); await f.observe();
  assert.equal(f.current().release.state, 'waiting_ci'); assert.equal(f.count('observe'), before + 1);
  assert.equal(Date.parse(f.current().release.deadlineAt), f.time + 10_000);
});

test('changed attachment or patch bytes detected at merge time prevent the remote merge', async t => {
  const f = await releaseFixture(t); await f.start(); f.observations = [readyObservation];
  f.handlers.verifyEvidence = () => { throw new AppError(409, 'evidence_changed', 'Reviewed bytes changed.'); };
  await f.observe(); assert.equal(f.current().release.state, 'blocked'); assert.equal(f.count('merge'), 0);
});

test('shutdown during final evidence verification prevents a new merge request', async t => {
  const f = await releaseFixture(t); await f.start(); f.observations = [readyObservation];
  const entered = deferred(), verified = deferred();
  f.handlers.verifyEvidence = () => { entered.resolve(); return verified.promise; };
  const observing = f.observe(); await entered.promise;
  const stopping = f.manager.stop();
  verified.resolve(); await Promise.all([observing, stopping]);
  assert.equal(f.count('merge'), 0, 'Shutdown must be rechecked after the awaited evidence verifier.');
  assert.equal(f.count('getMergeResult'), 0);
  assert.equal(f.current().release.mergeRequestedAt, undefined);
  assert.notEqual(f.current().release.state, 'merging');
});

test('shutdown during final publication checks preserves the commit without pushing or opening a PR', async t => {
  for (const phase of ['verifyEvidence', 'getBase']) {
    const f = await releaseFixture(t); const entered = deferred(), checked = deferred();
    const result = phase === 'getBase' ? { sha: f.current().baseCommit } : undefined;
    f.handlers[phase] = () => {
      if (f.count(phase) === 1) return result;
      entered.resolve(); return checked.promise;
    };
    await f.manager.start(f.id, f.input()); await entered.promise;
    const stopping = f.manager.stop(); checked.resolve(result); await stopping;
    assert.equal(f.count('prepare'), 1);
    assert.equal(f.count('push'), 0, `Shutdown during ${phase} must prevent branch publication.`);
    assert.equal(f.count('createPullRequest'), 0);
    assert.equal(f.current().release.state, 'reconciliation_required');
    assert.equal(f.current().release.commitSha, 'b'.repeat(40));
    assert.equal(f.current().release.pushedAt, undefined);
  }
});

test('disabled and rebound projects still reach observation expiry after authority blocks polling', async t => {
  for (const change of ['disabled', 'rebound']) {
    const f = await releaseFixture(t); await f.start(); const before = f.count('observe');
    if (change === 'disabled') f.project.release.enabled = false;
    else f.project.githubRepository = 'example-owner/another-project';
    await f.observe();
    assert.equal(f.current().release.state, 'blocked');
    assert.ok(f.current().release.nextPollAt);
    f.time += 10_000; await f.observe();
    assert.equal(f.current().release.state, 'paused', `${change} authority must not prevent the observation deadline.`);
    assert.equal(f.current().release.nextPollAt, null);
    assert.equal(f.count('observe'), before, 'Expired or unauthorized observation must not read GitHub.');
    assert.equal(f.count('merge'), 0);
  }
});

test('concurrent start requests cannot publish the approved patch twice', async t => {
  const f = await releaseFixture(t); const entered = deferred(), prepared = deferred();
  f.handlers.prepare = () => { entered.resolve(); return prepared.promise; };
  const input = f.input(); await f.manager.start(f.id, input); await entered.promise;
  await assert.rejects(f.manager.start(f.id, input), { code: 'release_busy' });
  prepared.resolve({ commitSha: 'b'.repeat(40), directory: join(f.directory, 'release-checkout') }); await f.manager.wait();
  assert.equal(f.current().release.state, 'waiting_ci'); assert.equal(f.count('prepare'), 1); assert.equal(f.count('push'), 1); assert.equal(f.count('createPullRequest'), 1);
});

test('the server loop observes a due PR and merges without a browser command', async t => {
  const f = await releaseFixture(t); await f.start(); f.observations = [readyObservation]; f.time += 1000;
  const submitted = deferred();
  f.handlers.merge = () => { submitted.resolve(); return { merged: true, sha: 'd'.repeat(40) }; };
  const timeout = setTimeout(() => submitted.reject(new Error('Scheduled PR observation did not run.')), 2000);
  try { f.manager.startLoop(); await submitted.promise; await f.manager.wait(); }
  finally { clearTimeout(timeout); }
  assert.equal(f.current().release.state, 'merged'); assert.equal(f.count('merge'), 1);
});

async function stoppedPush(t) {
  const f = await releaseFixture(t);
  const directory = join(f.directory, 'releases', f.id);
  await mkdir(directory, { recursive: true });
  const commitSha = 'b'.repeat(40);
  f.handlers.prepare = () => ({ directory, commitSha, treeSha: 'd'.repeat(40) });
  f.handlers.push = () => { throw new AppError(409, 'release_push_failed', 'Unconfirmed push.'); };
  f.git.verifyPrepared = async () => {};
  f.git.remoteHead = async () => null;
  f.github.publicationAccess = async () => ({ workflowScope: true });
  await f.manager.start(f.id, { ...f.input(false), draft: true });
  await f.manager.wait();
  delete f.handlers.push;
  f.retry = { expectedRevision: f.current().revision, actionDigest: f.current().release.actionDigest, commitSha, mode: 'push' };
  return f;
}

test('a concurrent publication retry reuses one retained commit and preserves draft and manual merge', async t => {
  const f = await stoppedPush(t);
  const before = f.current();
  assert.ok(canRetryPublication(before));
  assert.equal((await f.manager.checkRetry(f.id, f.retry)).mode, 'push');
  assert.deepEqual(f.current(), before);
  const attempts = await Promise.allSettled([f.manager.retry(f.id, f.retry), f.manager.retry(f.id, f.retry)]);
  await f.manager.wait();
  assert.equal(attempts.filter(x => x.status === 'fulfilled').length, 1);
  assert.equal(f.count('prepare'), 1);
  assert.equal(f.count('push'), 2);
  assert.equal(f.count('createPullRequest'), 1);
  assert.equal(f.current().release.state, 'waiting_ci');
  assert.equal(f.current().release.draft, true);
  assert.equal(f.current().release.autoMerge, false);
  assert.equal(f.current().release.commitSha, before.release.commitSha);
  assert.equal(f.current().release.retryCount, 1);
  await assert.rejects(f.manager.retry(f.id, f.retry), { code: 'retry_unavailable' });
});

test('retry checks reject stale authorization, altered checkout, changed main and uncertain branch history before writing', async t => {
  const f = await stoppedPush(t);
  const before = f.current();
  for (const mismatch of [{ expectedRevision: 0 }, { actionDigest: 'another' }, { commitSha: 'other' }]) {
    await assert.rejects(f.manager.retry(f.id, { ...f.retry, ...mismatch }), { code: 'retry_unavailable' });
  }
  for (const patch of [{ pr: f.pr() }, { pushedAt: 'earlier' }, { mergeRequestId: 'earlier' }, { state: 'merged' },
    { failureCode: 'pr_create_failed' }, { branch: 'other' }, { autoMerge: true }, { actionDigest: 'different' }]) {
    assert.equal(canRetryPublication({ ...before, release: { ...before.release, ...patch } }), false);
  }
  f.handlers.verifyEvidence = () => { throw new AppError(409, 'evidence_changed', 'Files changed'); };
  await assert.rejects(f.manager.retry(f.id, f.retry), { code: 'evidence_changed' });
  delete f.handlers.verifyEvidence;
  f.handlers.getBase = () => ({ sha: 'f'.repeat(40) });
  await assert.rejects(f.manager.retry(f.id, f.retry), { code: 'remote_base_changed' });
  delete f.handlers.getBase;
  f.git.remoteHead = async () => 'd'.repeat(40);
  await assert.rejects(f.manager.retry(f.id, f.retry), { code: 'release_branch_conflict' });
  f.git.remoteHead = async () => f.retry.commitSha;
  f.handlers.findPullRequest = () => ({ ...f.pr(), state: 'closed' });
  await assert.rejects(f.manager.retry(f.id, f.retry), { code: 'release_pr_conflict' });
  assert.equal(f.count('push'), 1);
  assert.equal(f.count('createPullRequest'), 0);
  assert.deepEqual(f.current(), before);
});

test('retry distinguishes a confirmed remote commit from a matching open PR and never pushes either', async t => {
  for (const exists of [true, false]) {
    const f = await stoppedPush(t);
    f.git.remoteHead = async () => f.retry.commitSha;
    if (exists) f.handlers.findPullRequest = () => ({ ...f.pr(), state: 'open' });
    const check = await f.manager.checkRetry(f.id, f.retry);
    assert.equal(check.mode, exists ? 'link' : 'create');
    await assert.rejects(f.manager.retry(f.id, f.retry), { code: 'retry_changed' });
    await f.manager.retry(f.id, { ...f.retry, mode: check.mode, number: check.number });
    await f.manager.wait();
    assert.equal(f.count('push'), 1);
    assert.equal(f.count('createPullRequest'), exists ? 0 : 1);
    assert.equal(f.current().release.pr.number, 17);
    assert.equal(f.current().release.state, 'waiting_ci');
  }
});

test('workflow permission failure keeps the prepared commit for an explicit retry before any push', async t => {
  const f = await releaseFixture(t);
  const directory = join(f.directory, 'releases', f.id);
  await mkdir(directory, { recursive: true });
  f.store.update(f.id, { evidence: { ...f.current().evidence, files: ['.github/workflows/test.yml'] } });
  f.handlers.prepare = () => ({ directory, commitSha: 'b'.repeat(40), treeSha: 'c'.repeat(40) });
  f.github.publicationAccess = async () => { throw new AppError(409, 'release_workflow_permission', 'Missing workflow scope'); };
  await f.start(false);
  assert.equal(f.count('push'), 0);
  assert.equal(f.current().release.beforePush, true);
  assert.ok(canRetryPublication(f.current()));
  await f.manager.recover();
  assert.equal(f.count('push'), 0);
});
