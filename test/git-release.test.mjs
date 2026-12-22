import test from 'node:test';
import assert from 'node:assert/strict';
import { access, chmod, mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { GitReleaseAdapter } from '../lib/git-release.mjs';
import { createDemoRepository, inspectEvidence, prepareCheckout, runProcess, snapshot } from '../lib/executor.mjs';

const canonical = 'https://github.com/example/project.git';
async function git(directory, ...args) {
  const result = await runProcess('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'user.name=Release Fixture', '-c', 'user.email=fixture@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd: directory });
  assert.equal(result.code, 0, result.stderr);
  return result.stdout.trim();
}

async function fixture(t, baseline) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-git-release-')));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'source');
  await createDemoRepository(source);
  await git(source, 'config', '--local', 'user.name', 'Actual Author');
  await git(source, 'config', '--local', 'user.email', 'author@example.invalid');
  await git(source, 'remote', 'add', 'origin', canonical);
  if (baseline) {
    await baseline(source);
    await git(source, 'add', '--all');
    await git(source, 'commit', '-m', 'Extend release fixture baseline');
  }
  const project = { id: 'fixture', repositoryPath: source, githubRepository: 'example/project', enabled: true };
  const preparation = await prepareCheckout(project, join(directory, 'worker'));
  const bare = join(directory, 'remote.git');
  await git(directory, 'init', '--bare', bare);
  const calls = [];
  const run = async (command, args, configuration) => {
    calls.push({ command, args, configuration });
    assert.ok(!args.some(argument => /https:\/\/[^/]*@github\.com/.test(argument)), 'credentials must not appear in URLs');
    const mapped = args.map(argument => argument === canonical ? bare : argument);
    return runProcess(command, mapped, configuration);
  };
  return { directory, source, project, bare, preparation, calls, run };
}

async function accepted(f, change = checkout => writeFile(join(checkout, 'README.md'), '# Accepted work\n')) {
  await change(f.preparation.checkoutPath);
  const evidence = await inspectEvidence(f.preparation.checkoutPath, f.preparation.baseCommit, [], '', f.preparation.reviewGitPath);
  const record = { id: 'test-case', title: 'Implement reviewed changes', status: 'accepted', workflowId: 'development', ...f.preparation, evidence };
  const branch = `codex/homelab-${record.id}-${evidence.digest.slice(0, 12)}`;
  return { record, project: f.project, directory: join(f.directory, 'release'), branch };
}

test('release commits only accepted raw files and modes in isolation while preserving dirty source work', async t => {
  const f = await fixture(t, async source => {
    await writeFile(join(source, 'delete.txt'), 'Remove this file.\n');
    await writeFile(join(source, 'executable.sh'), '#!/bin/sh\nexit 0\n');
  });
  const input = await accepted(f, async checkout => {
    await writeFile(join(checkout, 'README.md'), '# Accepted work\n');
    await rm(join(checkout, 'delete.txt'));
    await chmod(join(checkout, 'executable.sh'), 0o755);
    await mkdir(join(checkout, 'assets'));
    await writeFile(join(checkout, 'assets', 'sample.bin'), Buffer.from([0, 255, 13, 10, 128, 0, 42]));
    await symlink('README.md', join(checkout, 'guide'));
  });
  await writeFile(join(f.source, 'README.md'), '# Accepted work\n'); // Already applied locally.
  await writeFile(join(f.source, 'greeting.mjs'), 'Unrelated staged user work.\n');
  await git(f.source, 'add', 'greeting.mjs');
  await writeFile(join(f.source, 'personal.txt'), 'Untracked user work.\n');
  const sourceFiles = await snapshot(f.source);
  const sourceIndex = await readFile(join(f.source, '.git', 'index'));
  const sourceHead = await git(f.source, 'rev-parse', 'HEAD');
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  assert.deepEqual(await snapshot(release.directory), await snapshot(input.record.checkoutPath));
  assert.deepEqual(await snapshot(f.source), sourceFiles);
  assert.deepEqual(await readFile(join(f.source, '.git', 'index')), sourceIndex);
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), sourceHead);
  assert.equal(await git(release.directory, 'log', '-1', '--format=%an <%ae>'), 'Actual Author <author@example.invalid>');
  assert.equal(await git(release.directory, 'log', '-1', '--format=%P'), input.record.baseCommit);
  assert.equal(await git(release.directory, 'symbolic-ref', '--short', 'HEAD'), input.branch);
  assert.equal(await git(release.directory, 'status', '--porcelain'), '');
  assert.equal(await git(release.directory, 'remote'), '');
  assert.equal(await git(release.directory, 'diff', '--binary', input.record.baseCommit, release.commitSha), input.record.evidence.diff.trim());
  assert.ok(f.calls.some(call => call.args.includes('--no-local') && call.args.includes('--no-hardlinks')));
  assert.ok(!f.calls.some(call => call.args.includes('push')));
});

test('worker Git configuration, hooks, index flags and filters cannot influence the release', async t => {
  const f = await fixture(t);
  const marker = join(f.directory, 'unsafe-command-executed');
  const input = await accepted(f, async checkout => {
    await writeFile(join(checkout, 'README.md'), '# Accepted work\n');
    await writeFile(join(checkout, '.gitattributes'), '* filter=unsafe\n');
    await writeFile(join(checkout, '.git', 'config'), `[core]\nrepositoryformatversion=0\nworktree=${f.source}\nhooksPath=${join(checkout, '.git', 'hooks')}\n[filter "unsafe"]\nclean=touch ${marker}\nsmudge=touch ${marker}\nrequired=true\n`);
    await writeFile(join(checkout, '.git', 'hooks', 'pre-commit'), `#!/bin/sh\ntouch ${marker}\n`, { mode: 0o755 });
  });
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  assert.equal(await readFile(join(release.directory, 'README.md'), 'utf8'), '# Accepted work\n');
  await assert.rejects(access(marker), error => error.code === 'ENOENT');
  assert.ok(!f.calls.some(call => call.args.includes('commit')), 'commit-tree bypasses commit hooks');
});

test('release refuses stale evidence, mismatched source or remote bindings, unsafe branches and reused directories', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: f.run });
  await assert.rejects(adapter.prepare({ ...input, branch: 'main' }), error => error.code === 'release_branch_invalid');
  await assert.rejects(adapter.prepare({ ...input, project: { ...input.project, githubRepository: 'other/project' } }), error => error.code === 'github_binding_mismatch');
  await assert.rejects(adapter.prepare({ ...input, record: { ...input.record, sourceRepository: '/another/repository' } }), error => error.code === 'source_binding_changed');
  await writeFile(join(input.record.checkoutPath, 'README.md'), '# Changed after approval\n');
  await assert.rejects(adapter.prepare(input), error => error.code === 'evidence_changed');
  await writeFile(join(input.record.checkoutPath, 'README.md'), '# Accepted work\n');
  await mkdir(input.directory);
  await writeFile(join(input.directory, 'preserve.txt'), 'Unreconciled partial release.\n');
  await assert.rejects(adapter.prepare(input), error => error.code === 'release_directory_exists');
  assert.equal(await readFile(join(input.directory, 'preserve.txt'), 'utf8'), 'Unreconciled partial release.\n');
});

test('missing configured author identity fails actionably without inventing an identity', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: async (command, args, configuration) => {
    if (args.includes('config') && args.some(argument => /^user\.(name|email)$/.test(argument))) return { code: 1, stdout: '', stderr: '' };
    return f.run(command, args, configuration);
  } });
  await assert.rejects(adapter.prepare(input), error => error.code === 'git_identity_missing' && error.message.includes('user.name'));
  await assert.rejects(access(input.directory), error => error.code === 'ENOENT');
});

test('direct global identity values are a fallback while config includes stay disabled', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: async (command, args, configuration) => {
    if (args.includes('config') && args.includes('--get') && args.some(argument => /^user\.(name|email)$/.test(argument))) {
      assert.ok(args.includes('--no-includes'));
      if (args.includes('--local')) return { code: 1, stdout: '', stderr: '' };
      return { code: 0, stdout: args.at(-1) === 'user.name' ? 'Global Author\n' : 'global@example.invalid\n', stderr: '' };
    }
    return f.run(command, args, configuration);
  } });
  const release = await adapter.prepare(input);
  assert.equal(await git(release.directory, 'log', '-1', '--format=%an <%ae>'), 'Global Author <global@example.invalid>');
});

test('push publishes only the isolated branch, uses explicit credential helper and returns the same receipt on replay', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  assert.equal(await adapter.remoteHead({ repository: f.project.githubRepository, branch: input.branch }), null);
  assert.deepEqual(await adapter.push({ release, project: f.project }), { headSha: release.commitSha });
  assert.deepEqual(await adapter.push({ release, project: f.project }), { headSha: release.commitSha });
  const pushes = f.calls.filter(call => call.args.includes('push'));
  assert.equal(pushes.length, 1, 'replay must not write again');
  assert.ok(pushes[0].args.includes(`--force-with-lease=refs/heads/${input.branch}:`));
  assert.ok(pushes[0].args.includes('credential.helper='));
  assert.ok(pushes[0].args.includes('credential.https://github.com.helper=!gh auth git-credential'));
  assert.equal(pushes[0].configuration.env.GIT_TERMINAL_PROMPT, '0');
  assert.equal(pushes[0].configuration.env.GIT_CONFIG_GLOBAL, '/dev/null');
  assert.equal(pushes[0].configuration.env.GH_HOST, 'github.com');
  assert.equal(await git(f.bare, 'for-each-ref', '--format=%(refname)'), `refs/heads/${input.branch}`);
  assert.equal(await git(f.source, 'rev-parse', 'HEAD'), input.record.baseCommit);
});

test('only GitHub network operations receive explicit host authentication environment', async t => {
  const keys = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR', 'GH_HOST'];
  const previous = Object.fromEntries(keys.map(key => [key, process.env[key]]));
  t.after(() => { for (const key of keys) { if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key]; } });
  process.env.GH_TOKEN = 'fixture-gh-token';
  process.env.GITHUB_TOKEN = 'fixture-github-token';
  process.env.GH_CONFIG_DIR = '/fixture/auth-directory';
  process.env.GH_HOST = 'unintended-host.example';
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  await adapter.push({ release, project: f.project });
  for (const call of f.calls) {
    const network = call.args.includes('ls-remote') || call.args.includes('push');
    for (const key of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR']) assert.equal(call.configuration.env[key], network ? process.env[key] : undefined);
    if (network) {
      assert.equal(call.configuration.env.GH_HOST, 'github.com');
      assert.equal(call.configuration.env.GH_PROMPT_DISABLED, '1');
    }
    assert.ok(!call.args.some(argument => argument.includes('fixture-gh-token') || argument.includes('fixture-github-token')));
  }
  const config = await readFile(join(release.directory, '.git', 'config'), 'utf8');
  assert.ok(!config.includes('fixture-gh-token') && !config.includes('fixture-github-token'));
});

test('push refuses an existing different branch and atomically refuses a racing branch writer', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  await git(f.source, 'push', f.bare, `${input.record.baseCommit}:refs/heads/${input.branch}`);
  await assert.rejects(adapter.push({ release, project: f.project }), error => error.code === 'release_branch_conflict');
  assert.equal(f.calls.filter(call => call.args.includes('push')).length, 0);
  await git(f.bare, 'update-ref', '-d', `refs/heads/${input.branch}`);
  const racingAdapter = new GitReleaseAdapter({ run: async (command, args, configuration) => {
    if (args.includes('push')) await git(f.source, 'push', f.bare, `${input.record.baseCommit}:refs/heads/${input.branch}`);
    return f.run(command, args, configuration);
  } });
  await assert.rejects(racingAdapter.push({ release, project: f.project }), error => error.code === 'release_branch_conflict');
  assert.equal(await git(f.bare, 'rev-parse', `refs/heads/${input.branch}`), input.record.baseCommit);
});

test('push blocks a changed isolated branch and never accepts main as a release branch', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  await assert.rejects(adapter.push({ release: { ...release, branch: 'main' }, project: f.project }), error => error.code === 'release_commit_invalid');
  await git(release.directory, 'update-ref', `refs/heads/${release.branch}`, release.baseCommit);
  await assert.rejects(adapter.push({ release, project: f.project }), error => error.code === 'release_commit_changed');
  assert.equal(f.calls.filter(call => call.args.includes('push')).length, 0);
});

test('remote observation validates configured destinations and exact ref responses', async () => {
  const adapter = new GitReleaseAdapter({ run: async () => ({ code: 0, stdout: `${'1'.repeat(40)}\trefs/heads/another\n`, stderr: '' }) });
  await assert.rejects(adapter.remoteHead({ repository: 'https://example.com/other', branch: 'main' }), error => error.code === 'github_binding_missing');
  await assert.rejects(adapter.remoteHead({ repository: 'example/project', branch: '../main' }), error => error.code === 'release_branch_invalid');
  await assert.rejects(adapter.remoteHead({ repository: 'example/project', branch: 'main' }), error => error.code === 'release_remote_invalid');
});

test('retained publication validates the reviewed diff and branch before retrying', async t => {
  const f = await fixture(t);
  const input = await accepted(f);
  const adapter = new GitReleaseAdapter({ run: f.run });
  const release = await adapter.prepare(input);
  await adapter.verifyPrepared({ ...input, release });
  const evidence = { ...input.record.evidence, diff: 'outdated patch' };
  await assert.rejects(adapter.verifyPrepared({ ...input, record: { ...input.record, evidence }, release }), { code: 'release_patch_mismatch' });
  await git(release.directory, 'update-ref', 'refs/heads/' + release.branch, input.record.baseCommit);
  await assert.rejects(adapter.verifyPrepared({ ...input, release }), { code: 'release_commit_changed' });
  assert.equal(f.calls.filter(call => call.args.includes('push')).length, 0);
});
