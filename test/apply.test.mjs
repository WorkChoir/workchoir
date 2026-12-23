import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DevelopmentSources } from '../lib/development.mjs';
import { Store } from '../lib/store.mjs';
import { materializeContext, normalizeAttachments } from '../lib/attachments.mjs';
import { createDemoRepository, Executor, inspectEvidence, prepareCheckout, runProcess, snapshot } from '../lib/executor.mjs';
import { applyPreparedPatch } from '../lib/patch.mjs';

async function git(directory, ...args) {
  const result = await runProcess('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=Apply Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: directory });
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim();
}

async function fixture(t, baseline) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-apply-')));
  const source = join(directory, 'source');
  await createDemoRepository(source);
  if (baseline) {
    await baseline(source, directory);
    await git(source, 'add', '--all');
    await git(source, 'commit', '-m', 'Extend apply fixture baseline');
  }
  const project = { id: 'fixture', repositoryPath: source, enabled: true };
  const f = { directory, source, project, store: new Store(join(directory, 'fixture.sqlite')), contextDirectories: [] };
  f.executor = new Executor({ store: f.store, dataDir: directory, projectFor: () => f.project });
  t.after(async () => {
    await f.executor.stop(); f.store.close();
    for (const contextDirectory of f.contextDirectories) await chmod(contextDirectory, 0o700).catch(() => {});
    await rm(directory, { recursive: true, force: true });
  });
  return f;
}

async function prepare(f, change = checkout => writeFile(join(checkout, 'README.md'), '# Reviewed result\n'), { accepted = true, attached = false } = {}) {
  const attachments = normalizeAttachments(attached ? [{ path: 'brief.txt', contentBase64: Buffer.from('Reference context.\n').toString('base64') }] : undefined);
  let record = f.store.create({ projectId: 'fixture', workflowId: 'development', executor: 'demo', title: 'Apply reviewed work', objective: 'Prepare a local change for review.', ...(attachments.bundle ? { contextBundle: attachments.bundle } : {}) }, `apply-case-${f.store.list().length}`, () => f.store.saveContextFiles(attachments.files)).record;
  const preparation = await prepareCheckout(f.project, join(f.directory, 'checkouts', record.id));
  const contextPath = attached ? join(f.directory, 'context', record.id) : undefined;
  if (attached) { await materializeContext(f.store, attachments.bundle, contextPath); f.contextDirectories.push(contextPath); }
  await change(preparation.checkoutPath);
  const evidence = await inspectEvidence(preparation.checkoutPath, preparation.baseCommit, [], '', preparation.reviewGitPath, undefined, attachments.bundle?.digest);
  record = f.store.update(record.id, { ...preparation, ...(contextPath ? { contextPath } : {}), status: 'review_ready', evidence });
  if (accepted) record = await f.executor.review(record.id, { choice: 'accept', expectedRevision: record.revision, actionDigest: evidence.digest });
  return record;
}

const command = record => ({ expectedRevision: record.revision, actionDigest: record.evidence.digest });
const conflict = error => [409, 422].includes(error.status);

test('a remote push after acceptance prevents local application even when local HEAD still matches', async t => {
  const f = await fixture(t);
  const base = await git(f.source, 'rev-parse', 'HEAD');
  const before = await snapshot(f.source);
  let current = base;
  f.project.release = { enabled: true, baseBranch: 'main' };
  f.executor.sources = new DevelopmentSources({ github: { getBase: async () => ({ sha: current }) }, git: {} });
  const record = await prepare(f);
  current = 'a'.repeat(40);
  await assert.rejects(f.executor.apply(record.id, command(record)), { code: 'source_changed' });
  assert.equal(f.store.get(record.id).application, undefined);
  assert.deepEqual(await snapshot(f.source), before);
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), base);
});

test('only an explicit apply writes the exact reviewed files, without staging or committing, and retries return the receipt', async t => {
  const f = await fixture(t, async source => {
    await writeFile(join(source, 'remove.txt'), 'Remove this file.\n');
    await writeFile(join(source, 'executable.sh'), '#!/bin/sh\nexit 0\n');
  });
  const before = await snapshot(f.source);
  const record = await prepare(f, async checkout => {
    await writeFile(join(checkout, 'README.md'), '# Reviewed result\n');
    await rm(join(checkout, 'remove.txt'));
    await chmod(join(checkout, 'executable.sh'), 0o755);
    await mkdir(join(checkout, 'assets'));
    await writeFile(join(checkout, 'assets', 'sample.bin'), Buffer.from([0, 255, 13, 10, 128, 0, 42]));
  });
  assert.deepEqual(await snapshot(f.source), before, 'acceptance must leave the source checkout unchanged');
  const applied = await f.executor.apply(record.id, command(record));
  assert.equal(applied.status, 'accepted');
  assert.equal(applied.application.state, 'applied');
  assert.equal(applied.application.scope, 'local-working-tree');
  assert.equal(applied.application.actionDigest, record.evidence.digest);
  assert.equal(applied.application.baseCommit, record.baseCommit);
  assert.deepEqual([...applied.application.files].sort(), [...record.evidence.files].sort());
  assert.ok(Number.isFinite(Date.parse(applied.application.startedAt)));
  assert.ok(Number.isFinite(Date.parse(applied.application.appliedAt)));
  assert.deepEqual(await snapshot(f.source), await snapshot(record.checkoutPath));
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), record.baseCommit);
  assert.equal(await git(f.source, 'diff', '--cached', '--name-only'), '');
  const events = f.store.events(record.id);
  const replay = await f.executor.apply(record.id, command(record));
  assert.deepEqual(replay.application, applied.application);
  assert.equal(replay.revision, applied.revision);
  assert.deepEqual(f.store.events(record.id), events);
  await assert.rejects(f.executor.apply(record.id, { ...command(record), actionDigest: 'different-review' }), conflict);
});

test('apply requires an accepted development result and its exact current approval', async t => {
  const f = await fixture(t);
  let record = await prepare(f, undefined, { accepted: false });
  const before = await snapshot(f.source);
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  record = await f.executor.review(record.id, { ...command(record), choice: 'accept' });
  await assert.rejects(f.executor.apply(record.id, { ...command(record), expectedRevision: record.revision - 1 }), conflict);
  await assert.rejects(f.executor.apply(record.id, { ...command(record), actionDigest: 'wrong' }), conflict);
  const wrongWorkflow = f.store.update(record.id, { workflowId: 'marketing' });
  await assert.rejects(f.executor.apply(record.id, command(wrongWorkflow)), conflict);
  const wrongDecision = f.store.update(record.id, { workflowId: 'development', decision: { ...record.decision, actionDigest: 'different-review' } });
  await assert.rejects(f.executor.apply(record.id, command(wrongDecision)), conflict);
  assert.deepEqual(await snapshot(f.source), before);
  assert.equal(f.store.get(record.id).application, undefined);
});

test('apply rechecks prepared bytes and attached context after acceptance', async t => {
  const f = await fixture(t);
  const record = await prepare(f, undefined, { attached: true });
  const before = await snapshot(f.source);
  await writeFile(join(record.checkoutPath, 'README.md'), 'Changed after acceptance.\n');
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  await writeFile(join(record.checkoutPath, 'README.md'), '# Reviewed result\n');
  const contextFile = join(record.contextPath, 'brief.txt');
  await chmod(contextFile, 0o600);
  await writeFile(contextFile, 'Changed context.\n');
  await chmod(contextFile, 0o400);
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  await chmod(contextFile, 0o600);
  await writeFile(contextFile, 'Reference context.\n');
  await chmod(contextFile, 0o400);
  const originalRead = f.store.readContextFile.bind(f.store);
  f.store.readContextFile = () => Buffer.from('Corrupted stored original.');
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  f.store.readContextFile = originalRead;
  assert.deepEqual(await snapshot(f.source), before);
  assert.equal(f.store.get(record.id).application, undefined);
});

test('apply refuses a moved source HEAD or a changed project repository binding', async t => {
  const f = await fixture(t);
  const record = await prepare(f);
  await git(f.source, 'commit', '--allow-empty', '-m', 'Advance source after acceptance');
  const head = await git(f.source, 'rev-parse', 'HEAD');
  const before = await snapshot(f.source);
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), head);
  assert.deepEqual(await snapshot(f.source), before);
  const replacement = join(f.directory, 'replacement');
  await createDemoRepository(replacement);
  f.project = { ...f.project, repositoryPath: replacement };
  const replacementBefore = await snapshot(replacement);
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  assert.deepEqual(await snapshot(replacement), replacementBefore);
  assert.deepEqual(await snapshot(f.source), before);
});

for (const kind of ['unstaged', 'staged', 'untracked']) {
  test(`apply preserves ${kind} user work and refuses to modify a dirty checkout`, async t => {
    const f = await fixture(t);
    const record = await prepare(f);
    const path = kind === 'untracked' ? 'personal-note.txt' : 'greeting.mjs';
    await writeFile(join(f.source, path), 'User work must survive.\n');
    if (kind === 'staged') await git(f.source, 'add', '--', path);
    const before = await snapshot(f.source);
    const indexBefore = await git(f.source, 'diff', '--cached', '--binary');
    await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
    assert.deepEqual(await snapshot(f.source), before);
    assert.equal(await git(f.source, 'diff', '--cached', '--binary'), indexBefore);
    assert.equal(f.store.get(record.id).application, undefined);
  });
}

test('ignored files cannot be overwritten by a reviewed new file, while unrelated ignored files are preserved', async t => {
  const f = await fixture(t, source => writeFile(join(source, '.gitignore'), 'artifacts/\ncache/\n'));
  const record = await prepare(f, async checkout => {
    await mkdir(join(checkout, 'artifacts'));
    await writeFile(join(checkout, 'artifacts', 'proposal.txt'), 'Reviewed artifact.\n');
  });
  await mkdir(join(f.source, 'artifacts'));
  await writeFile(join(f.source, 'artifacts', 'proposal.txt'), 'Existing ignored user work.\n');
  await mkdir(join(f.source, 'cache'));
  await writeFile(join(f.source, 'cache', 'local.txt'), 'Keep the unrelated cache.\n');
  const before = await snapshot(f.source);
  assert.equal(await git(f.source, 'status', '--porcelain'), '');
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  assert.deepEqual(await snapshot(f.source), before);
  await rm(join(f.source, 'artifacts', 'proposal.txt'));
  const applied = await f.executor.apply(record.id, command(record));
  assert.equal(applied.application.state, 'applied');
  assert.equal(await readFile(join(f.source, 'artifacts', 'proposal.txt'), 'utf8'), 'Reviewed artifact.\n');
  assert.equal(await readFile(join(f.source, 'cache', 'local.txt'), 'utf8'), 'Keep the unrelated cache.\n');
});

test('an ignored symlink parent cannot redirect the application outside the source checkout', async t => {
  const f = await fixture(t, source => writeFile(join(source, '.gitignore'), 'assets\n'));
  const record = await prepare(f, async checkout => {
    await mkdir(join(checkout, 'assets'));
    await writeFile(join(checkout, 'assets', 'reviewed.txt'), 'Reviewed file.\n');
  });
  const outside = join(f.directory, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'personal.txt'), 'Preserve outside work.\n');
  await symlink(outside, join(f.source, 'assets'));
  const sourceBefore = await snapshot(f.source);
  const outsideBefore = await snapshot(outside);
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  assert.deepEqual(await snapshot(f.source), sourceBefore);
  assert.deepEqual(await snapshot(outside), outsideBefore);
  await assert.rejects(access(join(outside, 'reviewed.txt')), { code: 'ENOENT' });
});

test('concurrent accepted cases cannot both apply to the same repository', async t => {
  const f = await fixture(t);
  const first = await prepare(f);
  const second = await prepare(f, checkout => writeFile(join(checkout, 'second.txt'), 'Another accepted change.\n'));
  const results = await Promise.allSettled([f.executor.apply(first.id, command(first)), f.executor.apply(second.id, command(second))]);
  const success = results.filter(result => result.status === 'fulfilled');
  assert.equal(success.length, 1);
  const rejected = results.find(result => result.status === 'rejected');
  assert.ok(conflict(rejected.reason));
  const winner = success[0].value;
  assert.deepEqual(await snapshot(f.source), await snapshot(winner.checkoutPath));
  assert.equal(f.store.list().filter(record => record.application?.state === 'applied').length, 1);
  assert.equal(await git(f.source, 'diff', '--cached', '--name-only'), '');
});

for (const state of ['unchanged', 'locally modified']) {
  test(`unrelated application preserves ${state} initialized submodule contents`, async t => {
    const f = await fixture(t, async (source, directory) => {
      const dependency = join(directory, 'dependency');
      await createDemoRepository(dependency);
      await git(source, '-c', 'protocol.file.allow=always', 'submodule', 'add', '--', dependency, 'themes/fixture');
    });
    const record = await prepare(f);
    const submodule = join(f.source, 'themes', 'fixture');
    if (state === 'locally modified') {
      await writeFile(join(submodule, 'README.md'), 'Local submodule changes outside this patch.\n');
      await writeFile(join(submodule, 'personal.txt'), 'Untracked submodule work.\n');
    }
    const submoduleHead = await git(submodule, 'rev-parse', 'HEAD');
    const submoduleBefore = await snapshot(submodule);
    const applied = await f.executor.apply(record.id, command(record));
    assert.equal(applied.application.state, 'applied');
    assert.equal(await git(submodule, 'rev-parse', 'HEAD'), submoduleHead);
    assert.deepEqual(await snapshot(submodule), submoduleBefore);
    assert.equal(await git(f.source, 'diff', '--cached', '--name-only'), '');
    assert.equal(await readFile(join(f.source, 'README.md'), 'utf8'), '# Reviewed result\n');
  });
}

test('a failed effect after durable intent preserves concurrent user work and blocks automatic replay', async t => {
  const f = await fixture(t);
  const record = await prepare(f);
  f.executor.onChange = () => {
    if (f.store.get(record.id).application?.state === 'applying') writeFileSync(join(f.source, 'README.md'), 'Concurrent user edit after application started.\n');
  };
  await assert.rejects(f.executor.apply(record.id, command(record)), conflict);
  const failed = f.store.get(record.id);
  assert.equal(failed.status, 'accepted');
  assert.equal(failed.application.state, 'reconciliation_required');
  assert.equal(await readFile(join(f.source, 'README.md'), 'utf8'), 'Concurrent user edit after application started.\n');
  assert.equal(await git(f.source, 'diff', '--cached', '--name-only'), '');
  const lock = JSON.parse(await readFile(join(f.source, '.git', 'homelab-apply.lock'), 'utf8'));
  assert.equal(lock.caseId, record.id);
  assert.equal(lock.actionDigest, record.evidence.digest);
  const before = await snapshot(f.source);
  await assert.rejects(f.executor.apply(record.id, command(failed)), conflict);
  assert.deepEqual(await snapshot(f.source), before);
});

test('a process failure reported after writing retains the exact changes and an unresolved application lock', async t => {
  const f = await fixture(t);
  const record = await prepare(f);
  let written = false;
  await assert.rejects(applyPreparedPatch({
    record, project: f.project, store: f.store,
    verifyEvidence: async current => {
      const evidence = await inspectEvidence(current.checkoutPath, current.baseCommit, [], '', current.reviewGitPath);
      assert.equal(evidence.digest, current.evidence.digest);
    },
    runProcess: async (executable, args, options) => {
      const result = await runProcess(executable, args, options);
      if (executable === 'git' && args.includes('apply') && !args.includes('--check')) {
        assert.equal(result.code, 0, result.stderr);
        written = true;
        return { ...result, code: 1 };
      }
      return result;
    }
  }), conflict);
  assert.equal(written, true);
  const uncertain = f.store.get(record.id);
  assert.equal(uncertain.application.state, 'reconciliation_required');
  assert.deepEqual(await snapshot(f.source), await snapshot(record.checkoutPath));
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), record.baseCommit);
  assert.equal(await git(f.source, 'diff', '--cached', '--name-only'), '');
  const lock = JSON.parse(await readFile(join(f.source, '.git', 'homelab-apply.lock'), 'utf8'));
  assert.equal(lock.caseId, record.id);
  const beforeRetry = await snapshot(f.source);
  await assert.rejects(f.executor.apply(record.id, command(uncertain)), conflict);
  assert.deepEqual(await snapshot(f.source), beforeRetry);
});

test('restart preserves an unfinished application as reconciliation-required and never retries its effect', async t => {
  const f = await fixture(t);
  const record = await prepare(f);
  f.store.update(record.id, { application: { state: 'applying', actionDigest: record.evidence.digest, baseCommit: record.baseCommit, files: record.evidence.files, startedAt: new Date().toISOString(), scope: 'local-working-tree' } });
  f.store.close();
  f.store = new Store(join(f.directory, 'fixture.sqlite'));
  f.executor = new Executor({ store: f.store, dataDir: f.directory, projectFor: () => f.project });
  f.store.recover();
  const recovered = f.store.get(record.id);
  assert.equal(recovered.status, 'accepted');
  assert.equal(recovered.application.state, 'reconciliation_required');
  assert.equal(recovered.application.actionDigest, record.evidence.digest);
  const before = await snapshot(f.source);
  await assert.rejects(f.executor.apply(record.id, command(recovered)), conflict);
  assert.deepEqual(await snapshot(f.source), before);
  const events = f.store.events(record.id);
  f.store.recover();
  assert.deepEqual(f.store.events(record.id), events);
});
