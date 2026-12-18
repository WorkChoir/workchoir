import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { materializeContext, normalizeAttachments, readAttachment, verifyContext, verifyStoredContext } from '../lib/attachments.mjs';

const attachment = (path, content) => ({ path, contentBase64: Buffer.from(content).toString('base64') });
const changed = { code: 'context_changed', status: 409 };

async function unlockDirectories(path) {
  const info = await lstat(path);
  if (!info.isDirectory()) return;
  await chmod(path, 0o700);
  for (const entry of await readdir(path, { withFileTypes: true })) {
    if (entry.isDirectory()) await unlockDirectories(join(path, entry.name));
  }
}

async function fixture(t, attachments) {
  const root = await mkdtemp(join(tmpdir(), 'homelab-context-files-test-'));
  const store = new Store(':memory:');
  t.after(async () => { store.close(); await unlockDirectories(root); await rm(root, { recursive: true, force: true }); });
  const normalized = normalizeAttachments(attachments);
  store.saveContextFiles(normalized.files);
  return { root, store, directory: join(root, 'context', 'case'), ...normalized };
}

test('materialized context preserves nested Unicode names and exact binary bytes as read-only files', async t => {
  const client = await fixture(t, [
    attachment('cafe\u0301/研究/🧪.bin', Buffer.from([0x00, 0xff, 0x80, 0x0a])),
    attachment('café/résumé.md', 'Résumé of the supplied reference.\n'),
    attachment('café/研究/empty.txt', Buffer.alloc(0))
  ]);
  assert(client.bundle.files.some(file => file.path === 'café/研究/🧪.bin'));
  await materializeContext(client.store, client.bundle, client.directory);
  await verifyStoredContext(client.store, client.bundle);
  await verifyContext(client.bundle, client.directory);
  assert.equal((await lstat(client.directory)).mode & 0o777, 0o500);
  for (const file of client.files) {
    const path = join(client.directory, file.path);
    assert.deepEqual(await readFile(path), file.content);
    assert.equal((await lstat(path)).mode & 0o777, 0o400);
    assert.equal((await lstat(dirname(path))).mode & 0o777, 0o500);
  }
});

test('corrupted original blobs fail download and materialization integrity checks', async t => {
  const client = await fixture(t, [attachment('reference.txt', 'original bytes')]);
  await materializeContext(client.store, client.bundle, client.directory);
  const file = client.bundle.files[0];
  // Retain the expected size to require a content-hash check, not only a length check.
  client.store.db.prepare('UPDATE context_blobs SET content = ? WHERE sha256 = ?').run(Buffer.alloc(file.size, 0x78), file.sha256);
  assert.throws(() => readAttachment(client.store, client.bundle, 0), changed);
  await assert.rejects(verifyStoredContext(client.store, client.bundle), changed);
  const nextDirectory = join(client.root, 'context', 'next-case');
  await assert.rejects(materializeContext(client.store, client.bundle, nextDirectory), changed);
  await assert.rejects(lstat(nextDirectory), { code: 'ENOENT' });
  assert.equal(await readFile(join(client.directory, file.path), 'utf8'), 'original bytes');
  await verifyContext(client.bundle, client.directory);
});

test('context verification rejects extra entries and external file or directory symlinks', async t => {
  const bytes = Buffer.from('Reference bytes that an external target could imitate.\n');
  const client = await fixture(t, [attachment('reference/note.txt', bytes)]);
  await materializeContext(client.store, client.bundle, client.directory);
  const extra = join(client.directory, 'unexpected.txt');
  await chmod(client.directory, 0o700);
  await writeFile(extra, 'Unadmitted reference', { mode: 0o400 });
  await chmod(client.directory, 0o500);
  await assert.rejects(verifyContext(client.bundle, client.directory), changed);
  await chmod(client.directory, 0o700);
  await unlink(extra);
  await chmod(client.directory, 0o500);
  await verifyContext(client.bundle, client.directory);

  const file = join(client.directory, 'reference', 'note.txt');
  const externalFile = join(client.root, 'external-note.txt');
  await writeFile(externalFile, bytes, { mode: 0o400 });
  await chmod(dirname(file), 0o700);
  await unlink(file);
  await symlink(externalFile, file);
  await chmod(dirname(file), 0o500);
  // Matching bytes and permissions would pass if verification followed the link.
  await assert.rejects(verifyContext(client.bundle, client.directory), changed);
  await chmod(dirname(file), 0o700);
  await unlink(file);
  await writeFile(file, bytes, { mode: 0o400 });
  await chmod(dirname(file), 0o500);
  await verifyContext(client.bundle, client.directory);

  const externalDirectory = join(client.root, 'external-reference');
  await mkdir(externalDirectory, { mode: 0o700 });
  await writeFile(join(externalDirectory, 'note.txt'), bytes, { mode: 0o400 });
  await chmod(externalDirectory, 0o500);
  await chmod(client.directory, 0o700);
  await chmod(dirname(file), 0o700);
  await rename(dirname(file), join(client.root, 'preserved-reference'));
  await symlink(externalDirectory, dirname(file));
  await chmod(client.directory, 0o500);
  await assert.rejects(verifyContext(client.bundle, client.directory), changed);
  assert.deepEqual(await readFile(externalFile), bytes);
  assert.deepEqual(await readFile(join(externalDirectory, 'note.txt')), bytes);
});
