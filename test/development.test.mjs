import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { GitReleaseAdapter } from '../lib/git-release.mjs';
import { Store } from '../lib/store.mjs';
import { DevelopmentSources, outcome, outcomeChecks, reapply, recoverCase, recoveryOptions, withDependencies } from '../lib/development.mjs';
import { Executor, createDemoRepository, inspectEvidence, prepareCheckout, runProcess } from '../lib/executor.mjs';

const project = { enabled: true, id: 'editorial', workflowId: 'development', context: 'project-work' };
const commit = ['-c', 'user.name=Owner', '-c', 'user.email=owner@example.org', 'commit', '-m', 'Update'];
async function git(cwd, ...args) {
  const result = await runProcess('git', args, { cwd });
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim();
}
async function repo(t) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'workchoir-development-')));
  t.after(() => rm(root, { force: true, recursive: true }));
  const source = join(root, 'source');
  await createDemoRepository(source);
  return { root, source, config: { ...project, repositoryPath: source } };
}

test('a push during checkout prevents a writable Developer session on the old base', async t => {
  const { root, source, config } = await repo(t);
  const base = await git(source, 'rev-parse', 'HEAD');
  const store = new Store(join(root, 'test.sqlite'));
  const bound = { ...config, release: { enabled: true, baseBranch: 'main' } };
  const executor = new Executor({ store, dataDir: root, projectFor: () => bound });
  t.after(() => store.close());
  let reads = 0;
  executor.sources = new DevelopmentSources({
    github: { getBase: async () => ({ sha: ++reads === 1 ? base : 'f'.repeat(40) }) }, git: {},
  });
  const { record } = store.create({ projectId: config.id, workflowId: 'development', executor: 'demo',
    expectedBase: base, title: 'Update greeting', objective: 'Prepare a change.' }, 'base-race-example');
  await executor.execute(record);
  const stopped = store.get(record.id);
  assert.equal(stopped.failureCode, 'source_changed');
  assert.equal(stopped.evidence, null);
  assert.equal(await readFile(join(stopped.checkoutPath, 'greeting.mjs'), 'utf8'), await readFile(join(source, 'greeting.mjs'), 'utf8'));
});

test('GitHub main is fetched only in the isolated checkout and changes invalidate the selected base', async t => {
  const { root, source, config } = await repo(t);
  const local = await git(source, 'rev-parse', 'HEAD');
  const remote = join(root, 'upstream');
  await git(root, 'clone', '--no-local', source, remote);
  await writeFile(join(remote, 'README.md'), 'New upstream content\n');
  await git(remote, ...commit, '-a');
  const base = await git(remote, 'rev-parse', 'HEAD');
  await writeFile(join(source, 'README.md'), 'Local edit\n');
  const sources = new DevelopmentSources({
    github: { getBase: async () => ({ sha: base }) },
    git: { fetchBase: (p, directory, sha) => git(directory, 'fetch', '--no-recurse-submodules', remote, sha) },
  });
  const bound = { ...config, release: { enabled: true } };
  const status = await sources.inspect(bound);
  assert.deepEqual(status, { base, local, dirty: true, origin: 'github', dependencies: null });
  await assert.rejects(sources.prepare(bound, { expectedBase: local }), { code: 'source_changed' });
  const selection = await sources.prepare(bound, { expectedBase: base });
  const copy = await prepareCheckout(bound, join(root, 'isolated'), undefined, selection);
  assert.equal(copy.baseCommit, base);
  assert.equal(await git(copy.checkoutPath, 'remote'), '');
  assert.equal(await readFile(join(copy.checkoutPath, 'README.md'), 'utf8'), 'New upstream content\n');
  // A commit absent from the source repository must remain releasable from host metadata.
  await git(source, 'remote', 'add', 'origin', 'https://github.com/example-owner/work');
  await git(source, 'config', 'user.name', 'Owner');
  await git(source, 'config', 'user.email', 'owner@example.org');
  await writeFile(join(copy.checkoutPath, 'README.md'), 'Reviewed update\n');
  const evidence = await inspectEvidence(copy.checkoutPath, base, [], '', copy.reviewGitPath);
  const record = { id: 'release-case', ...copy, evidence };
  const branch = 'codex/homelab-release-case-' + evidence.digest.slice(0, 12);
  const prepared = await new GitReleaseAdapter().prepare({ project: { ...bound, githubRepository: 'example-owner/work' },
    directory: join(root, 'release'), record, branch });
  assert.equal(await git(prepared.directory, 'rev-parse', 'HEAD^'), base);
  assert.equal(await git(prepared.directory, 'show', 'HEAD:README.md'), 'Reviewed update');
  assert.equal(await readFile(join(source, 'README.md'), 'utf8'), 'Local edit\n');
  assert.equal(await git(source, 'rev-parse', 'HEAD'), local);
  assert.notEqual((await runProcess('git', ['cat-file', '-e', base], { cwd: source })).code, 0);
});

test('pinned dependencies exclude local edits, Git metadata for Domain workers and generated changes', async t => {
  const { root, source, config } = await repo(t);
  const theme = join(source, 'themes', 'layout');
  await createDemoRepository(theme);
  await git(source, 'add', 'themes/layout');
  await git(source, ...commit);
  const sources = new DevelopmentSources({});
  const original = await readFile(join(theme, 'README.md'), 'utf8');
  await writeFile(join(theme, 'README.md'), 'Uncommitted edit');
  assert.equal((await sources.inspect(config)).dependencies[0].available, true);
  const copy = await prepareCheckout(config, join(root, 'copy'));
  const directory = join(copy.checkoutPath, 'themes', 'layout');
  await withDependencies(copy, undefined, async (paths, dependencies, verify) => {
    assert.deepEqual(paths, ['themes/layout']);
    assert.equal(dependencies[0].pin, await git(theme, 'rev-parse', 'HEAD'));
    assert.ok(dependencies[0].files.includes('README.md'));
    assert.ok(!dependencies[0].files.includes('.git/config'));
    await verify();
    assert.equal(await readFile(join(directory, 'README.md'), 'utf8'), original);
    for (const dir of [copy.checkoutPath, directory]) await assert.rejects(realpath(join(dir, '.git')), { code: 'ENOENT' });
    await writeFile(join(copy.checkoutPath, 'note.md'), 'owner review\n');
  }, { stripMetadata: true });
  const evidence = await inspectEvidence(copy.checkoutPath, copy.baseCommit, [], '', copy.reviewGitPath);
  assert.deepEqual(evidence.files, ['note.md']);
  assert.ok(evidence.checks.every(check => check.status === 'pass'));
  const second = await prepareCheckout(config, join(root, 'second'));
  await assert.rejects(withDependencies(second, undefined, async (paths, dependencies, verify) => {
    await writeFile(join(second.checkoutPath, 'themes', 'layout', 'README.md'), 'Changed');
    await assert.rejects(verify(), { code: 'dependency_changed' });
  }), { code: 'dependency_changed' });
  await rename(theme, join(root, 'unavailable'));
  assert.equal((await sources.inspect(config)).dependencies[0].available, false);
  const third = await prepareCheckout(config, join(root, 'third'));
  await assert.rejects(withDependencies(third, undefined, () => assert.fail('must not launch')), { code: 'dependency_missing' });
});

test('deliverable checks reject audit substitution, code in a documentation task and explicit blockers', () => {
  const fails = (expectedOutcome, files, summary) =>
    outcomeChecks(outcome({ expectedOutcome }), { files, summary }).some(c => c.independent && c.status === 'fail');
  assert.ok(fails('implementation', ['audit.md']));
  assert.ok(fails('documentation', ['docs/script.js']));
  assert.ok(fails('change', ['index.html'], 'WORKCHOIR_BLOCKED missing dependency'));
  assert.equal(fails('implementation', ['src/index.js', 'guide.md']), false);
  assert.equal(fails('documentation', ['guide.md']), false);
  assert.throws(() => outcome({ expectedOutcome: 'ship' }), { code: 'invalid_outcome' });
  assert.throws(() => outcome({ expectedBase: 'main' }), { code: 'invalid_base' });
  assert.throws(() => outcome({ criteria: 'x'.repeat(2001) }), { code: 'invalid_criteria' });
});

test('only unambiguous pre-push stops and eligible standalone attempts allow continuation', () => {
  const record = { ...project, status: 'accepted', evidence: { diff: 'patch', checks: [] } };
  const release = { state: 'blocked', beforePush: true };
  for (const changed of [{ pr: {} }, { pushedAt: 1 }, { state: 'publishing' }, { state: 'reconciliation_required' },
    { state: 'merged' }, { beforePush: false }, { beforePush: undefined }]) {
    assert.deepEqual(recoveryOptions({ ...record, release: { ...release, ...changed } }), []);
  }
  assert.deepEqual(recoveryOptions({ ...record, release }), ['reapply', 'prepare']);
  assert.deepEqual(recoveryOptions({ ...record, workflowRunId: 'run' }), []);
  assert.deepEqual(recoveryOptions({ ...record, status: 'rework' }), ['prepare']);
  assert.deepEqual(recoveryOptions({ ...record, evidence: { diff: 'patch', checks: [{ independent: true, status: 'fail' }] } }), ['prepare']);
});

test('continuation is scoped, idempotent and preserves the prior decision. A conflicting patch never overwrites newer work', async t => {
  const { root, source, config } = await repo(t);
  const store = new Store(':memory:');
  t.after(() => store.close());
  const copy = await prepareCheckout(config, join(root, 'old'));
  const file = join(copy.checkoutPath, 'README.md');
  await writeFile(file, 'Old work\n');
  const evidence = await inspectEvidence(copy.checkoutPath, copy.baseCommit, [], '', copy.reviewGitPath);
  const created = store.create({ ...copy, projectId: config.id, workflowId: 'development', context: 'project-work', title: 'Update', objective: 'Write', issue: { number: 42 } }, 'work-key').record;
  const prior = store.update(created.id, { status: 'accepted', evidence, decision: { choice: 'accept', actionDigest: evidence.digest } }, 'accepted');
  await writeFile(join(source, 'README.md'), 'New work\n');
  await git(source, ...commit, '-a');
  const expectedBase = await git(source, 'rev-parse', 'HEAD');
  const queued = [];
  const executor = { store, sources: new DevelopmentSources({}), projectFor: () => config, verifyAttachments: async () => {},
    reviews: new Set(), applications: new Set(), enqueue: id => queued.push(id) };
  const payload = { expectedBase, expectedRevision: prior.revision, actionDigest: evidence.digest, mode: 'reapply' };
  const request = changes => recoverCase({ executor, releases: { running: new Set() }, editorial: { pending: new Set() },
    id: prior.id, input: { ...payload, ...changes } });
  await assert.rejects(request({ expectedRevision: 0 }), { code: 'recovery_scope' });
  await assert.rejects(request({ actionDigest: 'another' }), { code: 'recovery_scope' });
  await assert.rejects(request({ expectedBase: prior.baseCommit }), { code: 'recovery_scope' });
  await assert.rejects(request({ expectedBase: 'f'.repeat(40) }), { code: 'source_changed' });
  await writeFile(file, 'Changed after review\n');
  await assert.rejects(request(), { code: 'evidence_changed' });
  await writeFile(file, 'Old work\n');
  const next = (await request()).record;
  assert.equal((await request()).duplicate, true);
  assert.deepEqual(queued, [next.id]);
  assert.deepEqual(next.issue, { number: 42 });
  assert.equal(next.decision, null);
  await assert.rejects(request({ mode: 'prepare' }), { code: 'already_continued' });
  assert.throws(() => store.update(prior.id, { status: 'queued' }, 'repeat'), { code: 'already_continued' });
  assert.deepEqual(store.get(prior.id), prior);
  const retry = await prepareCheckout(config, join(root, 'new'));
  await assert.rejects(reapply(executor, next, retry.checkoutPath), { code: 'refresh_conflict' });
  assert.equal(await readFile(join(retry.checkoutPath, 'README.md'), 'utf8'), 'New work\n');
});
