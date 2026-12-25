import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm, chmod } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const application = dirname(dirname(fileURLToPath(import.meta.url)));
const env = { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' };
function run(command, args, cwd) { return spawnSync(command, args, { cwd, env, encoding: 'utf8' }); }
function git(directory, ...args) {
  const result = run('git', args, directory);
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim();
}
async function fixture(t, nested = true) {
  const repository = await mkdtemp(join(tmpdir(), 'home-lab-hook-'));
  t.after(() => rm(repository, { recursive: true, force: true }));
  git(repository, 'init', '-q');
  const app = nested ? join(repository, 'examples/home-lab') : repository;
  await mkdir(join(app, 'scripts'), { recursive: true });
  await mkdir(join(app, '.githooks'), { recursive: true });
  await mkdir(join(app, 'node_modules/eslint/bin'), { recursive: true });
  for (const file of ['scripts/install-hooks.mjs', 'scripts/pre-commit.mjs', '.githooks/pre-commit']) await copyFile(join(application, file), join(app, file));
  await writeFile(join(app, 'node_modules/eslint/bin/eslint.js'), '');
  await writeFile(join(app, '.gitignore'), 'node_modules/\nverified.txt\n');
  await writeFile(join(app, 'package.json'), JSON.stringify({ type: 'module', scripts: { verify: 'node scripts/verify-fixture.mjs' } }));
  await writeFile(join(app, 'scripts/verify-fixture.mjs'), "import { writeFileSync } from 'node:fs'; writeFileSync('verified.txt', 'checked');\n");
  return { repository, app };
}

test('hook installer is repository-local and refuses to replace another hooks path', async t => {
  const { repository, app } = await fixture(t);
  const install = () => run(process.execPath, ['scripts/install-hooks.mjs'], app);
  const result = install();
  assert.equal(result.status, 0, result.stderr);
  assert.equal(git(repository, 'config', '--local', '--get', 'core.hooksPath'), 'examples/home-lab/.githooks');
  git(repository, 'config', '--local', 'core.hooksPath', '.existing-hooks');
  const rejected = install();
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /will not replace/);
  assert.equal(git(repository, 'config', '--local', '--get', 'core.hooksPath'), '.existing-hooks');
});

test('hook installer refuses to shadow an active default Git hook', async t => {
  const { repository, app } = await fixture(t);
  const existing = join(repository, '.git/hooks/pre-commit');
  await writeFile(existing, '#!/bin/sh\nexit 0\n');
  await chmod(existing, 0o755);
  const result = run(process.execPath, ['scripts/install-hooks.mjs'], app);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /active default Git hook/);
  assert.equal(run('git', ['config', '--local', '--get', 'core.hooksPath'], repository).status, 1);
  assert.equal(await readFile(existing, 'utf8'), '#!/bin/sh\nexit 0\n');
});

test('pre-commit rejects an unstaged tracked dependency of a staged change', async t => {
  const { repository, app } = await fixture(t);
  git(repository, 'add', '--', app);
  git(repository, '-c', 'user.name=Hook fixture', '-c', 'user.email=fixture@example.invalid', 'commit', '-qm', 'Fixture baseline');
  await writeFile(join(app, 'source.mjs'), 'export const value = 1;\n');
  git(repository, 'add', '--', join(app, 'source.mjs'));
  await writeFile(join(app, 'scripts/verify-fixture.mjs'), 'process.exitCode = 0;\n');
  const result = run(process.execPath, ['scripts/pre-commit.mjs'], app);
  assert.equal(result.status, 1);
  assert.match(result.stderr, /unstaged tracked changes/);
});

test('pre-commit rejects an untracked dependency until the reviewed file is staged', async t => {
  const { repository, app } = await fixture(t);
  await writeFile(join(app, 'source.mjs'), "import './dependency.mjs';\n");
  git(repository, 'add', '--', app);
  await writeFile(join(app, 'dependency.mjs'), 'export const value = 1;\n');
  const invoke = () => run(process.execPath, ['scripts/pre-commit.mjs'], app);
  const rejected = invoke();
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /nonignored untracked files/);
  await assert.rejects(readFile(join(app, 'verified.txt')), { code: 'ENOENT' });
  git(repository, 'add', '--', join(app, 'dependency.mjs'));
  const accepted = invoke();
  assert.equal(accepted.status, 0, accepted.stderr);
  assert.equal(await readFile(join(app, 'verified.txt'), 'utf8'), 'checked');
});

for (const nested of [true, false]) {
  test(`pre-commit verifies ${nested ? 'nested workspace' : 'exported root'} changes and rejects partial staging`, async t => {
    const { repository, app } = await fixture(t, nested);
    await writeFile(join(app, 'source.mjs'), 'export const value = 1;\n');
    git(repository, 'add', '--', app);
    const invoke = () => run(process.execPath, ['scripts/pre-commit.mjs'], app);
    const initial = invoke();
    assert.equal(initial.status, 0, initial.stderr);
    assert.equal(await readFile(join(app, 'verified.txt'), 'utf8'), 'checked');
    await writeFile(join(app, 'source.mjs'), 'export const value = 2;\n');
    const partial = invoke();
    assert.equal(partial.status, 1);
    assert.match(partial.stderr, /partially staged/);
    git(repository, 'add', '--', app);
    await writeFile(join(app, 'scripts/verify-fixture.mjs'), 'process.exitCode = 7;\n');
    git(repository, 'add', '--', app);
    const failed = invoke();
    assert.equal(failed.status, 7, failed.stderr);
  });
}

test('verification run by a commit in a linked worktree cannot change the real repository', async t => {
  const { repository, app } = await fixture(t, false);
  await writeFile(join(app, 'scripts/verify-fixture.mjs'), `import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
const directory = mkdtempSync(join(tmpdir(), 'hook-verify-'));
const git = (...args) => execFileSync('git', args, { cwd: directory });
git('init', '-q');
git('config', 'core.bare', 'true');
git('config', 'core.bare', 'false');
git('config', 'fixture.marker', 'leaked');
git('-c', 'user.name=Inner', '-c', 'user.email=inner@example.invalid', 'commit', '--allow-empty', '-qm', 'Inner fixture commit');
rmSync(directory, { recursive: true, force: true });
writeFileSync('verified.txt', 'checked');
`);
  git(repository, 'add', '--', app);
  const identity = ['-c', 'user.name=Hook fixture', '-c', 'user.email=fixture@example.invalid'];
  git(repository, ...identity, 'commit', '-qm', 'Fixture baseline');
  const parent = await mkdtemp(join(tmpdir(), 'home-lab-worktree-'));
  t.after(() => rm(parent, { recursive: true, force: true }));
  const linked = join(parent, 'linked');
  git(repository, 'worktree', 'add', '-q', '-b', 'linked', linked);
  await mkdir(join(linked, 'node_modules/eslint/bin'), { recursive: true });
  await writeFile(join(linked, 'node_modules/eslint/bin/eslint.js'), '');
  await chmod(join(linked, '.githooks/pre-commit'), 0o755);
  git(repository, 'config', '--local', 'core.hooksPath', '.githooks');
  await writeFile(join(linked, 'source.mjs'), 'export const value = 1;\n');
  git(linked, 'add', '--', 'source.mjs');
  git(linked, ...identity, 'commit', '-qm', 'Reviewed change');
  assert.equal(await readFile(join(linked, 'verified.txt'), 'utf8'), 'checked');
  assert.equal(git(linked, 'log', '--format=%s'), 'Reviewed change\nFixture baseline');
  assert.equal(run('git', ['config', '--local', '--get', 'fixture.marker'], repository).status, 1);
});
