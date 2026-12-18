import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkArtifact, checkSource, exportRelease, integrityName } from '../scripts/release.mjs';

async function fixture(t, additions = {}) {
  const directory = await mkdtemp(join(tmpdir(), 'home-lab-release-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = join(directory, 'source');
  await mkdir(source);
  const files = { 'README.md': '# Synthetic public application\n', 'scripts/start.mjs': 'process.stdout.write("Fixture ready\\n");\n', ...additions };
  const manifest = { version: 1, files: [...Object.keys(files), 'release-manifest.json'] };
  files['release-manifest.json'] = `${JSON.stringify(manifest, null, 2)}\n`;
  for (const [path, content] of Object.entries(files)) {
    const target = join(source, path);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content);
  }
  return { directory, source, output: join(directory, 'artifact'), manifest };
}

test('release exports only its allowlist and produces a reproducible self-checking inventory', async t => {
  const f = await fixture(t);
  await writeFile(join(f.source, 'private-notes.txt'), 'Excluded source material');
  await writeFile(join(f.source, 'release-exclusions.json'), JSON.stringify([{ path: 'private-notes.txt', reason: 'Working notes' }]));
  await chmod(join(f.source, 'scripts/start.mjs'), 0o755);
  const first = await exportRelease(f.output, f.source);
  const secondPath = join(f.directory, 'second-artifact');
  const second = await exportRelease(secondPath, f.source);
  assert.deepEqual(first, second);
  assert.equal(first.files, 3);
  assert.ok(!(await readdir(f.output)).includes('private-notes.txt'));
  assert.ok(!(await readdir(f.output)).includes('release-exclusions.json'));
  for (const name of ['release-manifest.json', integrityName]) {
    assert.doesNotMatch(await readFile(join(f.output, name), 'utf8'), /private-notes|Working notes/);
  }
  assert.equal(await readFile(join(f.output, integrityName), 'utf8'), await readFile(join(secondPath, integrityName), 'utf8'));
  assert.equal((await checkArtifact(f.output)).length, 3);
  assert.equal((await checkSource(f.source)).find(file => file.path === 'scripts/start.mjs').executable, true);
  assert.deepEqual(await exportRelease(join(f.directory, 'standalone-copy'), f.output), first);
  await writeFile(join(f.source, 'another-note.txt'), 'Unclassified file');
  await assert.rejects(checkSource(f.source), { code: 'unclassified-source-file' });
});

test('unclassified files block checks and exports before the destination is created', async t => {
  const f = await fixture(t);
  for (const path of ['new-task.mjs', 'scripts/adapter.js', 'test/new.test.mjs', 'public/new.css', '.github/workflows/job.yml', 'docs/guide.md']) {
    const target = join(f.source, path);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, 'Confidential fixture text');
    const redacted = error => {
      assert.equal(error.code, 'unclassified-source-file');
      assert.ok(!error.message.includes(path) && !error.message.includes(f.directory));
      assert.doesNotMatch(error.message, /Confidential/);
      return true;
    };
    await assert.rejects(checkSource(f.source), redacted);
    await assert.rejects(exportRelease(f.output, f.source), redacted);
    await assert.rejects(readdir(f.output), { code: 'ENOENT' });
    await rm(target);
  }
});

test('explicit source exclusions must identify distinct existing files with reasons', async t => {
  const f = await fixture(t);
  const target = join(f.source, 'release-exclusions.json');
  const note = { path: 'notes.txt', reason: 'Draft' };
  for (const [entries, code] of [
    [{}, 'invalid-source-exclusions'],
    [[{ path: 'notes.txt', reason: '  ' }], 'invalid-source-exclusion'],
    [[{ path: 'scripts/*', reason: 'Skip a whole folder' }], 'invalid-source-exclusion'],
    [[{ path: '../notes.txt', reason: 'Outside' }], 'invalid-source-exclusion'],
    [[{ path: 'README.md', reason: 'Also listed' }], 'conflicting-source-exclusion'],
    [[note, note], 'conflicting-source-exclusion'],
    [[note], 'unused-source-exclusion'],
    [[{ path: 'scripts', reason: 'Directory' }], 'unused-source-exclusion'],
  ]) {
    await writeFile(target, JSON.stringify(entries));
    await assert.rejects(checkSource(f.source), { code });
  }
  const forbidden = await fixture(t, { 'release-exclusions.json': '[]' });
  await assert.rejects(exportRelease(forbidden.output, forbidden.source), { code: 'source-only-exclusions' });
});

test('standalone source can be exported again after setup without copying generated or private material', async t => {
  const f = await fixture(t);
  const first = await exportRelease(f.output, f.source);
  for (const path of ['node_modules/tool/index.js', '.git/config', '.home-lab/data.sqlite', '.workchoir/local.json', 'private/note.md',
    'projects.local.json', '.env', '.DS_Store', 'run.log', 'dist/index.js', 'coverage/report.html']) {
    const target = join(f.output, path);
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, 'Ignored source material');
  }
  assert.equal((await checkSource(f.output)).length, 3);
  const next = join(f.directory, 'next');
  assert.deepEqual(await exportRelease(next, f.output), first);
  assert.equal((await checkArtifact(next)).length, 3);
  await assert.rejects(checkArtifact(f.output));
});

test('coverage never follows unlisted links or a symlinked exclusions file', async t => {
  const f = await fixture(t);
  const outside = join(f.directory, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, 'config.json'), '[]');
  await symlink(outside, join(f.source, 'extra'));
  await assert.rejects(checkSource(f.source), { code: 'symlink-input' });
  await rm(join(f.source, 'extra'));
  await symlink(join(outside, 'config.json'), join(f.source, 'release-exclusions.json'));
  await assert.rejects(exportRelease(f.output, f.source), { code: 'symlink-input' });
});

test('release refuses destination overwrites and nested destinations', async t => {
  const f = await fixture(t);
  await mkdir(f.output);
  await writeFile(join(f.output, 'keep.txt'), 'Keep existing content');
  await assert.rejects(exportRelease(f.output, f.source), { code: 'destination-already-exists' });
  assert.equal(await readFile(join(f.output, 'keep.txt'), 'utf8'), 'Keep existing content');
  await assert.rejects(exportRelease(join(f.source, 'nested'), f.source), { code: 'destination-inside-source' });
});

test('release rejects traversal and symlink inputs without reading their targets', async t => {
  const f = await fixture(t);
  await writeFile(join(f.source, 'release-manifest.json'), JSON.stringify({ version: 1, files: ['release-manifest.json', '../outside.txt'] }));
  await assert.rejects(checkSource(f.source), { code: 'invalid-allowlist-path' });
  await writeFile(join(f.source, 'release-manifest.json'), JSON.stringify(f.manifest));
  const outside = join(f.directory, 'outside.txt');
  await writeFile(outside, 'Outside source');
  await rm(join(f.source, 'README.md'));
  await symlink(outside, join(f.source, 'README.md'));
  await assert.rejects(exportRelease(f.output, f.source), { code: 'symlink-input' });
  await symlink(f.source, join(f.directory, 'source-link'));
  await assert.rejects(checkSource(join(f.directory, 'source-link')), { code: 'symlink-or-invalid-source' });
});

test('artifact checks reject extra files, changed bytes and changed executable flags', async t => {
  const f = await fixture(t);
  await exportRelease(f.output, f.source);
  const extra = join(f.output, 'extra.txt');
  await writeFile(extra, 'Unexpected but harmless text');
  await assert.rejects(checkArtifact(f.output), { code: 'unexpected-or-missing-artifact-file' });
  await rm(extra);
  const original = await readFile(join(f.output, 'README.md'));
  await writeFile(join(f.output, 'README.md'), 'Different content');
  await assert.rejects(checkArtifact(f.output), { code: 'artifact-integrity-mismatch' });
  await writeFile(join(f.output, 'README.md'), original);
  await chmod(join(f.output, 'README.md'), 0o755);
  await assert.rejects(checkArtifact(f.output), { code: 'artifact-integrity-mismatch' });
});

test('artifact checks scan unexpected files for private material instead of ignoring them', async t => {
  const f = await fixture(t);
  await exportRelease(f.output, f.source);
  await writeFile(join(f.output, '.env'), 'LOCAL_SETTING=synthetic');
  await assert.rejects(checkArtifact(f.output), { code: 'credential-file' });
  await rm(join(f.output, '.env'));
  await writeFile(join(f.output, 'unexpected.txt'), ['', 'Users', 'fixture-person', 'private-project'].join('/'));
  await assert.rejects(checkArtifact(f.output), { code: 'personal-absolute-path' });
  await rm(join(f.output, 'unexpected.txt'));
  await mkdir(join(f.output, '.home-lab'));
  await assert.rejects(checkArtifact(f.output), { code: 'private-or-runtime-path' });
  await rm(join(f.output, '.home-lab'), { recursive: true });
  await symlink(join(f.source, 'README.md'), join(f.output, 'extra-link'));
  await assert.rejects(checkArtifact(f.output), { code: 'symlink-artifact' });
});

test('source checks reject runtime files and configured project bindings', async t => {
  const runtime = await fixture(t, { '.home-lab/record.json': '{}' });
  await assert.rejects(checkSource(runtime.source), { code: 'private-or-runtime-path' });
  const binding = await fixture(t, { 'projects.example.json': JSON.stringify({ projects: [{ enabled: true, repositoryPath: '/private/project', githubRepository: 'team/project' }] }) });
  await assert.rejects(checkSource(binding.source), { code: 'private-project-binding' });
  const renamedBinding = await fixture(t, { 'renamed-config.json': JSON.stringify({ binding: { repositoryPath: '/srv/project', githubRepository: 'team/project' } }) });
  await assert.rejects(checkSource(renamedBinding.source), { code: 'private-project-binding' });
  const generic = await fixture(t, { 'projects.example.json': JSON.stringify({ projects: [{ enabled: false, repositoryPath: '/absolute/path/to/example-project', githubRepository: 'example-owner/example-project' }] }) });
  assert.equal((await checkSource(generic.source)).length, 4);
});

test('recognizable secret checks redact matched values in failures', async t => {
  const candidates = [
    ['github-token', 'gh' + 'p_' + 'A'.repeat(36)],
    ['aws-access-key', 'AK' + 'IA' + 'A'.repeat(16)],
    ['provider-token', 'sk' + '-' + 'B'.repeat(32)],
    ['private-key', ['-----BEGIN', 'PRIVATE KEY-----'].join(' ')],
    ['credential-assignment', `api_key = "${'C'.repeat(32)}"`],
    ['credential-assignment', `AWS_SECRET_ACCESS_KEY=${'D'.repeat(40)}`],
    ['credential-url', ['https://fixture', ':', 'secret-value', '@', 'example.invalid'].join('')],
  ];
  for (const [code, secret] of candidates) {
    const f = await fixture(t, { 'accidental.txt': secret });
    await assert.rejects(checkSource(f.source), error => {
      assert.equal(error.code, code);
      assert.ok(!error.message.includes(secret));
      assert.ok(!error.message.includes(f.directory));
      return true;
    });
  }
});
