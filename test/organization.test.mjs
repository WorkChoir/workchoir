import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { connectionExample } from '../examples/home-lab/public/organization.js';
import { createWorkChoir } from '../server.mjs';
import { readConnections } from '../lib/organization.mjs';

test('organization suggestions persist across restarts without sharing credentials, connecting a Domain or starting work', async t => {
  const root = await mkdtemp(join(tmpdir(), 'wc-organization-'));
  let app;
  t.after(async () => { await app?.close(); await rm(root, { recursive: true, force: true }); });
  const path = join(root, 'connections.json');
  await writeFile(path, 'not-json-private');
  await assert.rejects(readConnections(undefined, path), e => e.message.includes('WORKCHOIR_CONNECTIONS') && !e.message.includes('not-json-private'));
  await assert.rejects(readConnections({ tokens: [] }));
  const configPath = join(root, 'domains.json');
  await writeFile(configPath, JSON.stringify({ domains: [{ id: 'product', name: 'Product' }, { id: 'ops', name: 'Operations' }] }));
  const backlog = ['github-issues', 'github-projects', 'jira', 'markdown'].flatMap(p => connectionExample(p, 'product').backlog);
  const tools = ['vercel', 'mcp'].flatMap(p => connectionExample(p, 'product').tools);
  const { boards } = connectionExample('cookout', 'product');
  await writeFile(path, JSON.stringify({ backlog, tools, boards }));
  const start = async () => {
    app = await createWorkChoir({ dataDir: root, configPath, connections: await readConnections(undefined, path) });
    const { token } = await (await fetch(app.url + '/api/session')).json();
    return async (route, body) => {
      const response = await fetch(app.url + '/api/' + route, {
        method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        body: JSON.stringify(body)
      });
      return { status: response.status, data: await response.json() };
    };
  };
  let api = await start();
  assert.equal((await fetch(app.url + '/api/organization')).status, 401);
  const view = (await api('organization')).data;
  assert.equal(view.backlog.length, 4);
  const team = (await api('team')).data;
  assert.equal(team.tools.length, 2);
  assert.deepEqual(team.access, []);
  assert.doesNotMatch(JSON.stringify({ view, team }), /GITHUB_READ_TOKEN|VERCEL_READ_TOKEN|TOOLS_TOKEN|tokenEnv|emailEnv|endpoint/);
  const change = { id: 'jira-source', expectedRevision: 0, intervalMinutes: 45 };
  for (const intervalMinutes of [null, 1, 10081, 20.5, '60']) {
    assert.equal((await api('organization', { ...change, intervalMinutes })).status, 400);
  }
  assert.equal((await api('organization', { ...change, id: 'missing' })).status, 404);
  assert.equal((await api('organization', change)).status, 200);
  assert.equal((await api('organization', change)).status, 409);
  await app.close(); app = null;
  api = await start();
  const result = (await api('domains/product/planning')).data;
  assert.equal(result.backlog.available.find(c => c.id === change.id).intervalMinutes, 45);
  assert.deepEqual(result.backlog.sources, []);
  assert.deepEqual((await api('domains/ops/planning')).data.backlog.available, []);
  assert.deepEqual(app.platformStore.listOutbox(), []);
});
