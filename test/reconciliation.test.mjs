import test from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createDemoRepository, inspectEvidence, prepareCheckout, runProcess, snapshot } from '../lib/executor.mjs';
import { GitReleaseAdapter } from '../lib/git-release.mjs';
import { applyPreparedPatch } from '../lib/patch.mjs';
import { Store } from '../lib/store.mjs';
import { inspectReconciliation, synchronizeRepository } from '../lib/reconciliation.mjs';

async function command(cwd, ...args) {
  const result = await runProcess('git', ['-c', 'core.hooksPath=/dev/null', ...args], { cwd });
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim();
}

async function setup(t, apply = true) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-sync-')));
  const store = new Store(':memory:');
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const source = join(root, 'source'), remote = join(root, 'remote.git');
  const project = { enabled: true, repositoryPath: source, githubRepository: 'example/site', release: { enabled: true, baseBranch: 'main' } };
  const origin = 'https://github.com/example/site.git';
  await createDemoRepository(source);
  const local = (...args) => command(source, ...args);
  await local('config', 'user.name', 'Local Test');
  await local('config', 'user.email', 'test@example.invalid');
  await local('remote', 'add', 'origin', origin);
  await local('update-ref', 'refs/remotes/origin/main', 'HEAD');
  await command(root, 'init', '--bare', remote);
  const git = new GitReleaseAdapter({ run: (program, args, opts) => {
    // All GitHub reads are mapped to a temporary bare repository.
    if (args.some(arg => arg.includes('https://'))) assert.ok(args.includes(origin));
    return runProcess(program, args.map(arg => arg === origin ? remote : arg), opts);
  } });
  const { id } = store.create({ workflowId: 'development' }, 'reconciliation-test').record;
  const paths = await prepareCheckout(project, join(root, 'worker'));
  await writeFile(join(paths.checkoutPath, 'article.md'), 'New article\n');
  await writeFile(join(paths.checkoutPath, 'README.md'), 'Reviewed text\n');
  const evidence = await inspectEvidence(paths.checkoutPath, paths.baseCommit, [], '', paths.reviewGitPath);
  const actionDigest = evidence.digest;
  const record = store.update(id, { ...paths, status: 'accepted', evidence, decision: { choice: 'accept', actionDigest } });
  if (apply) await applyPreparedPatch({ project, record, store, runProcess, verifyEvidence: async () => {} });
  const branch = 'codex/homelab-' + id + '-' + actionDigest.slice(0, 12);
  const commit = await git.prepare({ project, record, directory: join(root, 'release'), branch });
  const publish = async tree => {
    const remoteHead = await command(commit.directory, '-c', 'user.name=Remote', '-c', 'user.email=test@example.invalid',
      'commit-tree', tree, '-p', paths.baseCommit, '-m', 'Squash merge');
    await command(commit.directory, 'push', remote, remoteHead + ':refs/heads/main');
    return remoteHead;
  };
  const mergeSha = await publish(commit.treeSha);
  const release = { ...commit, state: 'merged', actionDigest, repository: project.githubRepository, baseBranch: 'main',
    pr: { number: 1, merged: true, headSha: commit.commitSha, mergeSha, baseBranch: 'main', headBranch: branch, headRepository: project.githubRepository } };
  store.update(id, { release });
  const scope = () => ({ record: store.get(id), store, project, git });
  return { source, local, mergeSha, release, git, store, id, actionDigest, base: paths.baseCommit,
    inspect: () => inspectReconciliation(scope()), sync: input => synchronizeRepository({ ...scope(), input }),
    input: { expectedRevision: store.get(id).revision, actionDigest, localHead: paths.baseCommit, remoteHead: mergeSha } };
}

for (const applied of [true, false]) test('explicit synchronization ' + (applied ? 'adopts exact applied files without rewriting them' : 'fast-forwards a clean checkout'), async t => {
  const f = await setup(t, applied);
  const index = join(f.source, '.git', 'index'), existing = await readFile(index);
  const article = join(f.source, 'article.md');
  const before = applied ? await lstat(article) : null;
  const plan = await f.inspect();
  assert.equal(plan.state, 'ready', JSON.stringify(plan));
  assert.equal(plan.mode, applied ? 'adopt_applied' : 'fast_forward');
  assert.equal(plan.localHead, f.base);
  assert.equal(plan.remoteHead, f.mergeSha);
  assert.equal(await f.local('rev-parse', 'HEAD'), f.base);
  assert.deepEqual(await readFile(index), existing);
  const result = await f.sync(f.input);
  assert.equal(result.reconciliation.state, 'synchronized');
  assert.equal(JSON.stringify(result.reconciliation).includes(f.source), false);
  assert.equal(await f.local('rev-parse', 'HEAD'), f.mergeSha);
  assert.equal(await f.local('rev-parse', 'refs/remotes/origin/main'), f.mergeSha);
  assert.equal(await f.local('status', '--porcelain'), '');
  assert.equal(await readFile(article, 'utf8'), 'New article\n');
  if (before) assert.equal((await lstat(article)).mtimeMs, before.mtimeMs);
  assert.equal((await f.inspect()).state, 'synchronized');
  assert.equal((await f.sync(f.input)).revision, result.revision);
});

test('preserves changed and unrelated files, staged work and hidden index entries', async t => {
  const f = await setup(t);
  const path = join(f.source, 'article.md');
  await writeFile(path, 'Draft edits\n');
  const before = await snapshot(f.source);
  assert.equal((await f.inspect()).state, 'manual');
  await assert.rejects(f.sync(f.input), { code: 'sync_unavailable' });
  assert.deepEqual(await snapshot(f.source), before);
  await writeFile(path, 'New article\n');
  await writeFile(join(f.source, 'notes.txt'), 'Keep these\n');
  assert.match((await f.inspect()).reason, /Untracked/);
  await f.local('add', 'notes.txt');
  assert.match((await f.inspect()).reason, /staged/);
  assert.equal(await f.local('rev-parse', 'HEAD'), f.base);
  assert.equal(await readFile(join(f.source, 'notes.txt'), 'utf8'), 'Keep these\n');
});

test('refuses untracked collisions without an application receipt, hidden changes, other branches and stale requests', async t => {
  const f = await setup(t, false);
  const path = join(f.source, 'article.md');
  await writeFile(path, 'New article\n');
  assert.equal((await f.inspect()).state, 'manual');
  await writeFile(join(f.source, '.git', 'info', 'exclude'), 'article.md\n');
  assert.match((await f.inspect()).reason, /destination/);
  await rm(path);
  await f.local('update-index', '--skip-worktree', 'README.md');
  assert.match((await f.inspect()).reason, /hidden/);
  await f.local('update-index', '--no-skip-worktree', 'README.md');
  for (const change of [{ expectedRevision: 0 }, { actionDigest: 'another' }, { localHead: 'another' }, { remoteHead: 'another' }]) {
    await assert.rejects(f.sync({ ...f.input, ...change }), { code: 'sync_stale' });
  }
  await f.local('checkout', '-b', 'other');
  assert.match((await f.inspect()).reason, /main branch/);
  assert.equal(await f.local('rev-parse', 'HEAD'), f.base);
});

test('rechecks remote and local state under the apply lock, including edits made during object import', async t => {
  const f = await setup(t);
  const lock = join(f.source, '.git', 'homelab-apply.lock');
  await writeFile(lock, 'existing');
  await assert.rejects(f.sync(f.input), { code: 'sync_unavailable' });
  assert.equal(await readFile(lock, 'utf8'), 'existing');
  await rm(lock);
  const remote = f.git.remoteHead.bind(f.git);
  f.git.remoteHead = async () => 'a'.repeat(40);
  assert.match((await f.inspect()).reason, /Remote main/);
  f.git.remoteHead = remote;
  const original = f.git.importMerge.bind(f.git);
  f.git.importMerge = async (...args) => {
    await original(...args);
    await writeFile(join(f.source, 'README.md'), 'A concurrent edit\n');
  };
  await assert.rejects(f.sync(f.input), { code: 'sync_manual' });
  assert.equal(await f.local('rev-parse', 'HEAD'), f.base);
  assert.equal(await readFile(join(f.source, 'README.md'), 'utf8'), 'A concurrent edit\n');
  assert.equal(f.store.get(f.id).reconciliation, undefined);
});

test('retains the lock and records uncertainty after an interrupted synchronization', async t => {
  const f = await setup(t);
  const git = f.git.git.bind(f.git);
  f.git.git = async (target, args, options) => {
    if (args.includes('update-ref')) throw new Error('injected interruption');
    return git(target, args, options);
  };
  await assert.rejects(f.sync(f.input), { code: 'sync_reconciliation_required' });
  assert.equal(f.store.get(f.id).reconciliation.state, 'reconciliation_required');
  assert.equal((await f.inspect()).state, 'manual');
  assert.equal(await f.local('rev-parse', 'HEAD'), f.base);
  assert.ok(await lstat(join(f.source, '.git', 'homelab-apply.lock')));
});

test('rejects a changed release identity or a merged tree differing from the accepted patch', async t => {
  const f = await setup(t);
  const old = await readFile(join(f.source, '.git', 'index'));
  f.store.update(f.id, { release: { ...f.release, pr: { ...f.release.pr, headBranch: 'replaced' } } });
  await assert.rejects(f.inspect(), { code: 'sync_unavailable' });
  const changed = f.store.update(f.id, { release: { ...f.release, treeSha: 'b'.repeat(40) } });
  await assert.rejects(f.sync({ ...f.input, expectedRevision: changed.revision }), { code: 'sync_manual' });
  assert.equal(await f.local('rev-parse', 'HEAD'), f.base);
  assert.deepEqual(await readFile(join(f.source, '.git', 'index')), old);
  assert.equal(f.store.get(f.id).reconciliation, undefined);
});

test('synchronization does not run source hooks, filters or URL rewrites', async t => {
  const f = await setup(t, false);
  const marker = join(f.source, 'ran-local-command');
  await f.local('config', 'filter.local.clean', 'touch ran-local-command');
  await f.local('config', 'filter.local.smudge', 'touch ran-local-command');
  await f.local('config', 'url.https://invalid.invalid/.insteadOf', 'https://github.com/');
  await writeFile(join(f.source, '.git', 'info', 'attributes'), '* filter=local\n');
  await writeFile(join(f.source, '.git', 'hooks', 'reference-transaction'), '#!/bin/sh\ntouch ran-local-command\nexit 1\n', { mode: 0o755 });
  assert.equal((await f.sync(f.input)).reconciliation.state, 'synchronized');
  await assert.rejects(lstat(marker), { code: 'ENOENT' });
});
