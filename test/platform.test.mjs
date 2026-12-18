import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createWorkChoir } from 'workchoir';

async function workspace(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  return dataDir;
}

async function start(t, options) {
  const host = await createWorkChoir({ ...options, port: 0 });
  t.after(() => host.close());
  const get = path => fetch(host.url + path);
  const { token } = await (await get('/api/session')).json();
  assert.ok(token);
  const api = (path, options = {}) => fetch(host.url + '/api/' + path, {
    ...options, headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': 'garden-creation' }
  });
  return { get, api };
}

test('standalone API starts empty and can create a Domain without the example', async t => {
  const dataDir = await workspace(t);
  const { get, api } = await start(t, { dataDir });
  for (const route of ['/', '/app.js', '/examples/home-lab/public/index.html', '/server.mjs']) {
    assert.equal((await get(route)).status, 404);
  }
  assert.equal((await get('/api/bootstrap')).status, 401);
  const data = await (await api('bootstrap')).json();
  assert.deepEqual(data.domains, []);
  assert.deepEqual(data.productExamples, []);
  assert.ok(!(await readdir(dataDir)).includes('demo-repository'));
  const added = await api('domains', { method: 'POST', body: JSON.stringify({ name: 'Community garden' }) });
  assert.equal(added.status, 201);
  const { domains } = await (await api('domains')).json();
  assert.deepEqual(domains.map(d => d.name), ['Community garden']);
  assert.equal(domains[0].mode, 'private');
});

test('a different UI can mount exact files without changing or shadowing the API', async t => {
  const dataDir = await workspace(t);
  const index = join(dataDir, 'readout.html');
  await writeFile(index, '<h1>Team readout</h1>');
  const assets = new Map([['/', pathToFileURL(index)]]);
  const { get, api } = await start(t, { dataDir, assets });
  assets.set('/accidental', pathToFileURL(index));
  const page = await get('/');
  assert.equal(page.headers.get('content-type'), 'text/html; charset=utf-8');
  assert.equal(await page.text(), await readFile(index, 'utf8'));
  assert.equal((await get('/accidental')).status, 404);
  assert.equal((await get('/readout.html')).status, 404);
  assert.equal((await get('/api/domains')).status, 401);
  assert.equal((await api('domains')).status, 200);
});

test('UI routes cannot override API endpoints or mount remote resources', async t => {
  const dataDir = await workspace(t);
  for (const [route, url] of [
    ['/api/session', new URL('file:///index.html')],
    ['/api/domains', new URL('file:///index.html')],
    ['/', new URL('https://example.org/index.html')],
    ['/data', new URL('file:///database.sqlite')]
  ]) {
    await assert.rejects(createWorkChoir({ dataDir, port: 0, assets: new Map([[route, url]]) }), /asset/i);
  }
  assert.deepEqual(await readdir(dataDir), []);
});
