import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { request } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHomeLab } from '../examples/home-lab/server.mjs';

const intake = { projectId: 'platform-kit', workflowId: 'development', title: 'Use uploaded context', objective: 'Prepare a change using the attached reference material.' };
const attachment = (path, content) => ({ path, contentBase64: Buffer.from(content).toString('base64') });
const sha256 = content => createHash('sha256').update(content).digest('hex');

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-attachments-test-'));
  let app;
  let token;
  const start = async () => {
    app = await createHomeLab({ dataDir, port: 0 });
    // Hold admissions without starting a worker or depending on execution timing.
    await app.executor.stop();
    ({ token } = await (await fetch(`${app.url}/api/session`)).json());
  };
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  await start();
  const request = (path, options = {}) => fetch(app.url + path, { ...options, headers: { Authorization: `Bearer ${token}`, ...options.headers } });
  return {
    get app() { return app; },
    request,
    async restart() { await app.close(); await start(); },
    async create(attachments, key, extra = {}) {
      const response = await request('/api/cases', {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key },
        body: JSON.stringify({ ...intake, ...(attachments === undefined ? {} : { attachments }), ...extra })
      });
      return { status: response.status, body: await response.json() };
    },
    blobs() { return app.store.db.prepare('SELECT COUNT(*) AS count FROM context_blobs').get().count; }
  };
}

test('uploaded folders and binary files are immutable, authenticated case context across restarts', async t => {
  const client = await fixture(t);
  const sources = [
    { path: 'requirements/brief.md', bytes: Buffer.from('# Reference\nUse the supplied acceptance criteria.\n') },
    { path: 'requirements/diagrams/plan.pdf', bytes: Buffer.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37, 0x0a, 0x00, 0xff, 0x80]) },
    { path: 'requirements/diagrams/screen.png', bytes: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0xfe]) }
  ];
  const attachments = sources.map(source => attachment(source.path, source.bytes));
  const created = await client.create(attachments, 'attachments-persisted');
  assert.equal(created.status, 202);
  const work = created.body.case;
  assert.equal(work.status, 'queued');
  assert.match(work.contextBundle.digest, /^[a-f0-9]{64}$/);
  assert.equal(work.contextBundle.totalBytes, sources.reduce((sum, source) => sum + source.bytes.length, 0));
  assert.deepEqual([...work.contextBundle.files].sort((a, b) => a.path.localeCompare(b.path)), sources.map(source => ({ path: source.path, size: source.bytes.length, sha256: sha256(source.bytes) })).sort((a, b) => a.path.localeCompare(b.path)));
  assert.equal(client.blobs(), sources.length);
  assert.doesNotMatch(JSON.stringify(work), /contentBase64/);
  for (const source of sources) assert(!JSON.stringify(work).includes(source.bytes.toString('base64')));

  const firstUrl = `/api/cases/${work.id}/context/0`;
  assert.equal((await fetch(client.app.url + firstUrl)).status, 401);
  assert.equal((await client.request(firstUrl, { headers: { Origin: 'https://unrelated.example' } })).status, 403);
  assert.equal((await client.request(firstUrl, { headers: { 'Sec-Fetch-Site': 'cross-site' } })).status, 403);
  assert.equal((await client.request(`/api/cases/${work.id}/context/999`)).status, 404);
  assert.equal((await client.request(`/api/cases/${work.id}/context`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ attachments }) })).status, 404);

  async function checkDownloads() {
    const response = await client.request(`/api/cases/${work.id}`);
    assert.equal(response.status, 200);
    const record = await response.json();
    assert.deepEqual(record.contextBundle, work.contextBundle);
    for (const [index, file] of record.contextBundle.files.entries()) {
      const download = await client.request(`/api/cases/${work.id}/context/${index}`);
      assert.equal(download.status, 200);
      assert.match(download.headers.get('content-disposition'), /^attachment;/);
      assert.equal(download.headers.get('content-type'), 'application/octet-stream');
      assert.equal(download.headers.get('cache-control'), 'no-store');
      assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
      assert.deepEqual(Buffer.from(await download.arrayBuffer()), sources.find(source => source.path === file.path).bytes);
    }
  }
  await checkDownloads();
  const records = client.app.store.list();
  const events = client.app.store.events(work.id);
  const duplicate = await client.create([...attachments].reverse(), 'attachments-persisted');
  assert.equal(duplicate.status, 200);
  assert.equal(duplicate.body.duplicate, true);
  assert.equal(duplicate.body.case.id, work.id);
  assert.deepEqual(client.app.store.list(), records);
  assert.deepEqual(client.app.store.events(work.id), events);
  const changed = attachments.map((file, index) => index === 0 ? attachment(file.path, 'Changed content') : file);
  assert.equal((await client.create(changed, 'attachments-persisted')).status, 409);
  assert.equal(client.blobs(), sources.length);

  await client.restart();
  await checkDownloads();
  assert.equal(client.blobs(), sources.length);
  const replay = await client.create(attachments, 'attachments-persisted');
  assert.equal(replay.status, 200);
  assert.equal(replay.body.case.id, work.id);
  assert.equal(replay.body.case.status, 'interrupted');
});

test('invalid upload paths, encodings and limits reject the whole intake before retaining blobs', async t => {
  const client = await fixture(t);
  const valid = attachment('references/valid.txt', 'Keep only when the complete upload is accepted.');
  const invalidPaths = [
    '../escape.txt', 'notes/../../escape.txt', '/absolute.txt', 'C:/absolute.txt', 'notes\\file.txt',
    'notes/./file.txt', 'notes//file.txt', 'notes/', '', 'notes/line\nbreak.txt', 'notes/zero\0byte.txt', 'notes/\ud800.txt', 'notes/\udfff.txt',
    '.git/config', 'nested/.git/config', '.env', 'nested/.env', '.aws/credentials', '.ssh/id_rsa',
    '.codex/config.toml', '.agents/rules.md', 'node_modules/package/index.js'
  ];
  const invalidUploads = invalidPaths.map(path => [valid, attachment(path, 'Rejected')]);
  invalidUploads.push(
    [attachment('same.txt', 'one'), attachment('same.txt', 'two')],
    [attachment('Folder/Note.txt', 'one'), attachment('folder/note.txt', 'two')],
    [attachment('Folder/one.txt', 'one'), attachment('folder/two.txt', 'two')],
    [attachment('Folder/Nested/one.txt', 'one'), attachment('Folder/nested/two.txt', 'two')],
    [attachment('caf\u00e9.txt', 'one'), attachment('cafe\u0301.txt', 'two')],
    [attachment('folder', 'one'), attachment('folder/file.txt', 'two')],
    [attachment('folder/file.txt', 'one'), attachment('folder', 'two')],
    null, {}, [{ path: 'file.txt' }], [{ path: 12, contentBase64: 'Zg==' }],
    ...['Zg', 'Zg=', 'Zg===', 'Zh==', 'Zg==\n', '_w==', 'not base64!', 12].map(contentBase64 => [{ path: 'file.txt', contentBase64 }]),
    Array.from({ length: 101 }, (_, index) => attachment(`files/${index}.txt`, 'Small'))
  );
  for (const [index, attachments] of invalidUploads.entries()) {
    const response = await client.create(attachments, `invalid-upload-${index}`);
    assert([400, 413].includes(response.status), `Invalid upload ${index} returned ${response.status}`);
    assert.equal(client.app.store.list().length, 0);
    assert.equal(client.blobs(), 0);
  }

  const oversized = attachment('oversized.bin', Buffer.alloc(10 * 1024 * 1024 + 1));
  assert.equal((await client.create([valid, oversized], 'oversized-file')).status, 413);
  assert.equal(client.blobs(), 0);
  const large = Buffer.alloc(9 * 1024 * 1024, 1);
  const total = await client.create(['one.bin', 'two.bin', 'three.bin'].map(path => attachment(path, large)), 'oversized-total');
  assert.equal(total.status, 413);
  assert.equal(total.body.error.code, 'body_too_large');
  assert.equal(client.blobs(), 0);
  assert.equal(client.app.store.list().length, 0);
});

test('a finite upload over the JSON limit can finish writing and read the 413 before close', async t => {
  const client = await fixture(t);
  const { token } = await (await fetch(client.app.url + '/api/session')).json();
  const payload = Buffer.alloc(8 * 1024 * 1024, 32);
  const upload = request(client.app.url + '/api/domains', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json',
      'Content-Length': payload.length, Connection: 'close' },
    signal: AbortSignal.timeout(5000),
  });
  try {
    const responsePromise = once(upload, 'response');
    upload.end(payload);
    const [response] = await responsePromise;
    assert.equal(upload.writableFinished, true);
    assert.equal(response.statusCode, 413);
    let text = '';
    for await (const chunk of response) text += chunk;
    assert.equal(JSON.parse(text).error.code, 'body_too_large');
  } finally { upload.destroy(); }
});

test('a chunked request over the JSON limit receives a 413 without waiting for the sender to finish', async t => {
  const client = await fixture(t);
  const { token } = await (await fetch(client.app.url + '/api/session')).json();
  // The same body reader handles uploads and smaller commands. Leave the
  // request open after exceeding the command limit to exercise early refusal.
  const upload = request(client.app.url + '/api/domains', {
    method: 'POST', headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', Connection: 'keep-alive' },
    signal: AbortSignal.timeout(5000),
  });
  try {
    upload.write(' '.repeat(40_001));
    const [response] = await once(upload, 'response');
    assert.equal(response.statusCode, 413);
    assert.equal(response.headers.connection, 'close');
    let text = '';
    for await (const chunk of response) text += chunk;
    assert.equal(JSON.parse(text).error.code, 'body_too_large');
  } finally { upload.destroy(); }
});

test('absent and empty attachments preserve existing intake behavior', async t => {
  const client = await fixture(t);
  const created = await client.create(undefined, 'no-attachments');
  assert.equal(created.status, 202);
  assert.equal(created.body.case.contextBundle?.files?.length ?? 0, 0);
  const empty = await client.create([], 'empty-attachments');
  assert.equal(empty.status, 202);
  assert.equal(empty.body.case.contextBundle?.files?.length ?? 0, 0);
  assert.equal(client.blobs(), 0);
  assert.equal((await client.create(undefined, 'no-attachments')).status, 200);
  assert.equal((await client.create([], 'empty-attachments')).status, 200);
  assert.equal((await client.request(`/api/cases/${created.body.case.id}/context/0`)).status, 404);

  const hundred = await client.create(Array.from({ length: 100 }, (_, index) => attachment(`empty-files/🧪-${index}.txt`, Buffer.alloc(0))), 'hundred-empty-files');
  assert.equal(hundred.status, 202);
  assert.equal(hundred.body.case.contextBundle.files.length, 100);
  assert.equal(hundred.body.case.contextBundle.totalBytes, 0);
  assert.equal(client.blobs(), 1);
  const download = await client.request(`/api/cases/${hundred.body.case.id}/context/0`);
  assert.equal(download.status, 200);
  assert.equal((await download.arrayBuffer()).byteLength, 0);
});

test('a full queue replays uploaded context and rolls back rejected uploads atomically', async t => {
  const client = await fixture(t);
  const attachments = [attachment('reference.txt', 'The same context is shared by these cases.')];
  let first;
  for (let index = 0; index < 10; index++) {
    const created = await client.create(attachments, `attachment-capacity-${index}`);
    assert.equal(created.status, 202);
    first ??= created.body.case;
  }
  assert.equal(client.blobs(), 1);
  const records = client.app.store.list();
  const replay = await client.create(attachments, 'attachment-capacity-0');
  assert.equal(replay.status, 200);
  assert.equal(replay.body.case.id, first.id);
  assert.equal(replay.body.duplicate, true);
  const next = [attachment('new-reference.txt', 'These bytes must not survive a rejected admission.')];
  const rejected = await client.create(next, 'attachment-capacity-next');
  assert.equal(rejected.status, 429);
  assert.equal(rejected.body.error.code, 'queue_full');
  assert.deepEqual(client.app.store.list(), records);
  assert.equal(client.blobs(), 1);
  client.app.executor.cancel(first.id, first.revision);
  const retry = await client.create(next, 'attachment-capacity-next');
  assert.equal(retry.status, 202);
  assert.equal(retry.body.duplicate, false);
  assert.equal(client.blobs(), 2);
});
