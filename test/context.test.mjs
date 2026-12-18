import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { inspectText, captureSource, MAX_RESULT_CHARS } from '../scripts/context.mjs';

test('context excerpts keep line numbers and bound oversized results', () => {
  const source = Array.from({ length: 250 }, (_, index) => `Line ${index + 1}: ${'x'.repeat(2000)}`).join('\n');
  const result = inspectText('read', source, { start: 5, lines: 100 });
  assert(JSON.stringify(result).length < MAX_RESULT_CHARS);
  assert.equal(result.entries[0].line, 5);
  assert.equal(result.entries[0].clipped, true);
  assert.equal(result.truncated, true);
  assert.equal(result.nextLine, 5 + result.shown);
  assert.throws(() => inspectText('read', source, { start: 0 }));
  assert.throws(() => inspectText('read', source, { lines: 101 }));
});

test('context lookup returns literal matches and headings without unrelated content', () => {
  const source = '# One\nalpha.*beta\nplain alpha\n## Two\nother';
  assert.deepEqual(inspectText('search', source, { match: '.*' }).entries.map(entry => entry.line), [2]);
  assert.deepEqual(inspectText('outline', source).entries.map(entry => entry.line), [1, 4]);
  assert.throws(() => inspectText('search', source), /literal/);
});

test('symbols lists module declarations and class method ranges without evaluating or printing bodies', () => {
  const source = [
    'throw Error("confidential");',
    '/* function confidential() {} */',
    'const note = "confidential";',
    'export async function inspect() { const confidential = note; }',
    'export class Post {',
    '  async observe() {',
    '    return "confidential";',
    '  }',
    '  #finish() {}',
    '}',
  ].join('\n');
  const report = inspectText('symbols', source);
  assert.deepEqual(report.entries.map(entry => entry.name), ['note', 'inspect', 'Post', 'Post.observe', 'Post.#finish']);
  assert.deepEqual(inspectText('symbols', source, { match: '.observe' }).entries,
    [{ kind: 'method', line: 6, endLine: 8, name: 'Post.observe' }]);
  assert(!JSON.stringify(report).includes('confidential'));
  assert.throws(() => inspectText('symbols', 'const confidential ='), /valid JavaScript module/);
  const many = inspectText('symbols', Array.from({ length: 300 }, (_, i) => 'const binding' + i + ' = 0;').join('\n'));
  assert.equal(many.totalMatches, 300);
  assert.equal(many.truncated, true);
  assert(JSON.stringify(many).length < MAX_RESULT_CHARS);
});

test('tree lookup filters raw or wrapped responses and preserves upstream truncation', () => {
  const payload = { truncated: true, tree: [{ path: 'skills/target/SKILL.md', type: 'blob' }, { path: 'unrelated/file', type: 'blob' }] };
  const wrapped = JSON.stringify({ structuredContent: { content: JSON.stringify(payload) } });
  const result = inspectText('tree', wrapped, { match: 'target' });
  assert.equal(result.upstreamTruncated, true);
  assert.deepEqual(result.entries, [{ path: 'skills/target/SKILL.md', type: 'blob' }]);
  assert.throws(() => inspectText('tree', '{}'), /tree array/);
});

test('search includes a late match with its excerpt column', () => {
  const source = `${'x'.repeat(700)} needle ${'y'.repeat(900)}`;
  const result = inspectText('search', source, { match: 'needle' });
  const [entry] = result.entries;
  assert.equal(entry.line, 1);
  assert(entry.text.includes('needle'));
  assert.equal(entry.text, source.slice(entry.column - 1, entry.column - 1 + 600));
  assert.equal(entry.clipped, true);
  assert(JSON.stringify(result).length < MAX_RESULT_CHARS);
});

test('source capture stores content privately, reports only metadata and is content-addressed', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homelab-context-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const content = 'Long source data stays in the file.';
  const first = await captureSource('source', Readable.from([content]), directory);
  const second = await captureSource('source', Readable.from([content]), directory);
  assert.deepEqual(second, first);
  assert.equal(await readFile(first.path, 'utf8'), content);
  assert(!JSON.stringify(first).includes(content));
  if (process.platform !== 'win32') assert.equal((await stat(first.path)).mode & 0o777, 0o600);
  await assert.rejects(() => captureSource('../escape', Readable.from(['x']), directory), /label/);
  await assert.rejects(() => captureSource('large', Readable.from([Buffer.alloc(20_000_001)]), directory), /20 MB/);
});

test('capture rejects altered, linked or nonprivate cache entries instead of returning false metadata', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homelab-context-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const content = 'original content';
  const capture = () => captureSource('source', Readable.from([content]), directory);
  const first = await capture();
  await writeFile(first.path, 'modified content');
  await assert.rejects(capture, /Cached source/);
  await writeFile(first.path, content);
  if (process.platform !== 'win32') {
    await chmod(first.path, 0o644);
    await assert.rejects(capture, /Cached source/);
  }
  await rm(first.path);
  const target = join(directory, 'elsewhere.txt');
  await writeFile(target, content, { mode: 0o600 });
  await symlink(target, first.path);
  await assert.rejects(capture, /Cached source/);
  assert.equal(await readFile(target, 'utf8'), content);
});
