import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../lib/store.mjs';
import { createDemoRepository, Executor, inspectEvidence, prepareCheckout, runProcess, snapshot } from '../lib/executor.mjs';

const caseInput = { projectId: 'fixture', workflowId: 'development', executor: 'demo', title: 'Trim names', objective: 'Handle surrounding whitespace.' };

async function git(directory, ...args) {
  const result = await runProcess('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=Test Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: directory });
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim();
}

async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), 'home-lab-executor-'));
  const source = join(directory, 'source');
  await createDemoRepository(source);
  const project = { id: 'fixture', repositoryPath: source };
  t.after(() => rm(directory, { recursive: true, force: true }));
  return { directory, source, project };
}

async function prepared(t, beforePrepare) {
  const result = await fixture(t);
  if (beforePrepare) {
    await beforePrepare(result.source);
    await git(result.source, 'add', '--all');
    await git(result.source, 'commit', '-m', 'Extend controlled fixture');
  }
  const preparation = await prepareCheckout(result.project, join(result.directory, 'worker'), new AbortController().signal);
  return { ...result, ...preparation };
}

const inspect = prepared => inspectEvidence(prepared.checkoutPath, prepared.baseCommit, [], '', prepared.reviewGitPath);

async function waitFor(predicate, message) {
  const deadline = Date.now() + 15_000;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.fail(message);
}

async function completedDemo(t) {
  const result = await fixture(t);
  const store = new Store(':memory:');
  const executor = new Executor({ store, dataDir: result.directory, projectFor: () => result.project });
  t.after(async () => { await executor.stop(); store.close(); });
  const { record } = store.create(caseInput, 'demo-development');
  executor.enqueue(record.id);
  await waitFor(() => !['queued', 'preparing', 'running', 'validating'].includes(store.get(record.id).status), 'Demo execution did not finish.');
  const current = store.get(record.id);
  assert.equal(current.status, 'review_ready', current.error ?? 'Expected reviewable evidence.');
  return { ...result, store, executor, record: current };
}

function decision(record, changes = {}) {
  return { choice: 'accept', expectedRevision: record.revision, actionDigest: record.evidence.digest, ...changes };
}

test('preparation isolates the committed source and leaves local source edits untouched', async t => {
  const f = await fixture(t);
  await writeFile(join(f.source, '.gitattributes'), '*.mjs filter=sourceproof\n');
  await git(f.source, 'add', '--all');
  await git(f.source, 'commit', '-m', 'Declare source filter fixture');
  const marker = join(f.directory, 'source-filter-executed');
  await git(f.source, 'config', 'filter.sourceproof.clean', `touch '${marker}'; cat`);
  const committed = await readFile(join(f.source, 'greeting.mjs'), 'utf8');
  await writeFile(join(f.source, 'greeting.mjs'), 'uncommitted source content\n');
  await writeFile(join(f.source, 'untracked.txt'), 'source-only content\n');
  const p = await prepareCheckout(f.project, join(f.directory, 'worker'), new AbortController().signal);
  assert.equal(await readFile(join(p.checkoutPath, 'greeting.mjs'), 'utf8'), committed);
  await assert.rejects(access(join(p.checkoutPath, 'untracked.txt')), { code: 'ENOENT' });
  assert.equal(await readFile(join(f.source, 'greeting.mjs'), 'utf8'), 'uncommitted source content\n');
  assert.ok(p.reviewGitPath && !p.reviewGitPath.startsWith(`${p.checkoutPath}/`));
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('review ignores worker Git config and index tricks without executing a clean filter', async t => {
  const p = await prepared(t);
  const marker = join(p.directory, 'filter-executed');
  await writeFile(join(p.checkoutPath, '.gitattributes'), '*.mjs filter=proof\n');
  await git(p.checkoutPath, 'config', 'filter.proof.clean', `touch '${marker}'; cat`);
  await git(p.checkoutPath, 'update-index', '--assume-unchanged', 'greeting.mjs');
  await writeFile(join(p.checkoutPath, 'greeting.mjs'), 'export const prepared = "review me";\n');
  await writeFile(join(p.checkoutPath, '.git', 'index'), 'invalid worker-owned index');
  // The fixture's own update-index may refresh entries and run this filter.
  // Only inspection after worker completion is under test here.
  await rm(marker, { force: true });
  const evidence = await inspect(p);
  assert.ok(evidence.files.includes('greeting.mjs'));
  assert.match(evidence.diff, /review me/);
  await assert.rejects(access(marker), { code: 'ENOENT' });
});

test('evidence includes ignored new text and complete binary patches', async t => {
  const p = await prepared(t, source => writeFile(join(source, '.gitignore'), 'artifacts/\n'));
  await mkdir(join(p.checkoutPath, 'artifacts'));
  await writeFile(join(p.checkoutPath, 'artifacts', 'note.txt'), 'This ignored artifact must be reviewed.\n');
  await writeFile(join(p.checkoutPath, 'artifacts', 'image.bin'), Buffer.from([0, 1, 2, 255, 0, 128, 12, 42]));
  const evidence = await inspect(p);
  assert.deepEqual(evidence.files, ['artifacts/image.bin', 'artifacts/note.txt']);
  assert.match(evidence.diff, /GIT binary patch/);
  assert.match(evidence.diff, /This ignored artifact must be reviewed/);
  assert.equal(evidence.checks.find(check => check.name === 'Raw file coverage')?.status, 'pass');
});

test('credential-like ignored artifacts are rejected before evidence is returned', async t => {
  const p = await prepared(t, source => writeFile(join(source, '.gitignore'), '.env\n'));
  await writeFile(join(p.checkoutPath, '.env'), 'SYNTHETIC_SECRET=fixture-only\n');
  await assert.rejects(inspect(p), { code: 'sensitive_artifact' });
});

test('raw normalization changes alter the approval digest and cannot silently pass coverage', async t => {
  const p = await prepared(t, async source => {
    await writeFile(join(source, '.gitattributes'), '*.txt text\n');
    await writeFile(join(source, 'normalized.txt'), 'one\ntwo\n');
  });
  const before = await inspect(p);
  await writeFile(join(p.checkoutPath, 'normalized.txt'), 'one\r\ntwo\r\n');
  const after = await inspect(p);
  assert.notEqual(after.digest, before.digest);
  assert.ok(after.files.includes('normalized.txt'));
  if (!after.diff.includes('normalized.txt')) assert.equal(after.checks.find(check => check.name === 'Raw file coverage')?.status, 'fail');
});

test('preparation rejects checkout normalization that would fabricate an unchanged-file diff', async t => {
  const f = await fixture(t);
  await writeFile(join(f.source, '.gitattributes'), '*.txt text eol=crlf\n');
  await writeFile(join(f.source, 'windows.txt'), 'one\r\ntwo\r\n');
  await git(f.source, 'add', '--all');
  await git(f.source, 'commit', '-m', 'Add CRLF checkout fixture');
  const worker = join(f.directory, 'worker');
  await assert.rejects(prepareCheckout(f.project, worker, new AbortController().signal), { code: 'normalized_checkout' });
  assert.match(await git(worker, 'ls-files', '--eol', '--', 'windows.txt'), /^i\/lf\s+w\/crlf\s/);
  assert.equal(await git(worker, 'diff', '--name-only', 'HEAD', '--'), '');
  assert.equal(await readFile(join(f.source, 'windows.txt'), 'utf8'), 'one\r\ntwo\r\n');
});

test('filesystem inspection records symlink targets without reading outside files and rejects nested repositories', async t => {
  const p = await prepared(t);
  const outside = join(p.directory, 'outside.txt');
  await writeFile(outside, 'outside content');
  await symlink(outside, join(p.checkoutPath, 'reference.txt'));
  const before = await snapshot(p.checkoutPath);
  const reference = before.find(entry => entry.path === 'reference.txt');
  assert.deepEqual(reference, { path: 'reference.txt', type: 'symlink', value: outside });
  await writeFile(outside, 'changed outside content');
  assert.deepEqual(await snapshot(p.checkoutPath), before);
  await mkdir(join(p.checkoutPath, 'nested', '.git'), { recursive: true });
  await assert.rejects(inspect(p), { code: 'nested_repository' });
});

test('demo execution runs regression tests and acceptance records only the prepared result', async t => {
  const f = await completedDemo(t);
  const check = f.record.evidence.checks.find(check => check.name === 'Synthetic regression tests');
  assert.equal(check?.independent, true);
  assert.equal(check?.status, 'pass');
  assert.match(check.detail, /tests 4/);
  assert.match(f.record.evidence.diff, /name\.trim\(\)/);
  assert.match(f.record.summary, /not model-generated/);
  const accepted = await f.executor.review(f.record.id, decision(f.record));
  assert.equal(accepted.status, 'accepted');
  assert.equal(accepted.decision.scope, 'prepared-result-review-only');
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), f.record.baseCommit);
  assert.doesNotMatch(await readFile(join(f.source, 'greeting.mjs'), 'utf8'), /name\.trim\(\)/);
});

test('review rejects stale revisions, altered evidence, and a second decision', async t => {
  const f = await completedDemo(t);
  await assert.rejects(f.executor.review(f.record.id, decision(f.record, { expectedRevision: f.record.revision - 1 })), { code: 'stale_review' });
  await assert.rejects(f.executor.review(f.record.id, decision(f.record, { actionDigest: 'wrong-digest' })), { code: 'stale_review' });
  await writeFile(join(f.record.checkoutPath, 'later.txt'), 'Added after the human review snapshot.\n');
  await assert.rejects(f.executor.review(f.record.id, decision(f.record)), { code: 'evidence_changed' });
  assert.equal(f.store.get(f.record.id).status, 'review_ready');
  await rm(join(f.record.checkoutPath, 'later.txt'));
  const reworked = await f.executor.review(f.record.id, decision(f.record, { choice: 'rework', note: 'Revise the proposal.' }));
  assert.equal(reworked.status, 'rework');
  await assert.rejects(f.executor.review(f.record.id, decision(f.record)), { code: 'not_reviewable' });
});

test('review rejects an advanced source commit and independently failing checks', async t => {
  const f = await completedDemo(t);
  const failed = f.store.update(f.record.id, { evidence: { ...f.record.evidence, checks: [...f.record.evidence.checks, { name: 'Required check', independent: true, status: 'fail' }] } });
  await assert.rejects(f.executor.review(f.record.id, decision(failed)), { code: 'checks_failed' });
  await writeFile(join(f.source, 'source-advance.txt'), 'A newer source change.\n');
  await git(f.source, 'add', '--all');
  await git(f.source, 'commit', '-m', 'Advance temporary source fixture');
  await assert.rejects(f.executor.review(f.record.id, decision(failed)), { code: 'source_changed' });
  assert.equal(f.store.get(f.record.id).status, 'review_ready');
});

test('queued and active cancellation preserve canceled state and do not offer evidence', async t => {
  const f = await fixture(t);
  const store = new Store(':memory:');
  let activeId;
  const executor = new Executor({ store, dataDir: f.directory, projectFor: () => f.project, onChange() {
    if (activeId && store.get(activeId).status === 'preparing') executor.cancel(activeId, store.get(activeId).revision);
  } });
  t.after(async () => { await executor.stop(); store.close(); });
  const queued = store.create(caseInput, 'cancel-queued').record;
  assert.throws(() => executor.cancel(queued.id, queued.revision - 1), { code: 'revision_conflict' });
  assert.equal(executor.cancel(queued.id, queued.revision).status, 'canceled');
  executor.enqueue(queued.id);
  activeId = store.create(caseInput, 'cancel-active').record.id;
  executor.enqueue(activeId);
  await waitFor(() => executor.active === null, 'Canceled execution did not stop.');
  assert.equal(store.get(activeId).status, 'canceled');
  assert.equal(store.get(activeId).evidence, null);
  assert.equal(store.get(queued.id).status, 'canceled');
});

test('process output preserves Unicode characters split between stdout and stderr chunks', async () => {
  let observed = '';
  const code = `process.stdout.write(Buffer.from([0xf0, 0x9f])); process.stderr.write(Buffer.from([0xc3])); setTimeout(() => { process.stdout.write(Buffer.from([0x8c, 0xb1])); process.stderr.write(Buffer.from([0xa9])); }, 80);`;
  const result = await runProcess(process.execPath, ['-e', code], { onStdout: chunk => { observed += chunk; } });
  assert.equal(result.stdout, '🌱');
  assert.equal(observed, '🌱');
  assert.equal(result.stderr, 'é');
});

test('process cancellation rejects promptly after the child has started', async () => {
  const controller = new AbortController();
  const start = Date.now();
  const execution = runProcess(process.execPath, ['-e', 'process.stdout.write("ready\\n"); setInterval(() => {}, 1000);'], {
    signal: controller.signal,
    onStdout: () => controller.abort()
  });
  await assert.rejects(execution, { code: 'canceled' });
  assert.ok(Date.now() - start < 5000);
});

test('successful process exit terminates background children in its process group', { skip: process.platform === 'win32' }, async t => {
  const directory = await mkdtemp(join(tmpdir(), 'home-lab-process-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const marker = join(directory, 'late-write');
  const childCode = `setTimeout(() => { require('node:fs').writeFileSync(${JSON.stringify(marker)}, 'late mutation'); }, 400);`;
  const parentCode = `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(childCode)}], { stdio: 'ignore' }).unref();`;
  const result = await runProcess(process.execPath, ['-e', parentCode]);
  assert.equal(result.code, 0);
  await new Promise(resolve => setTimeout(resolve, 650));
  await assert.rejects(access(marker), { code: 'ENOENT' });
});
