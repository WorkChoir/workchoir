import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { tutorial } from '../examples/first-platform/start.mjs';

test('the tutorial can restart without duplicated work, live calls or elevated permissions', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-lesson-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  let id, threadId;
  for (let attempt = 0; attempt < 2; attempt++) {
    const { app, records } = await tutorial({ dataDir, port: 0 });
    try {
      const { token } = await (await fetch(app.url + '/api/session')).json();
      const headers = { Authorization: 'Bearer ' + token };
      const data = await (await fetch(app.url + '/api/bootstrap', { headers })).json();
      assert.equal(data.domains.length, 1);
      assert.equal(data.agents.length, 1);
      assert.equal(data.squads.length, 1);
      assert.equal(data.workflowRuns.length, 0);
      assert.equal(data.workflowEngine.state, 'unconfigured');
      assert.equal(data.agents[0].state, 'draft');
      assert.deepEqual(data.agents[0].capabilities, ['context.read', 'artifact.write']);
      assert.deepEqual(data.agents[0].allowedOutputs, ['research-note']);
      assert.equal(records.idea.status, 'open');
      threadId ??= records.conversation.id;
      const path = app.url + '/api/domains/' + records.domain.id + '/conversations';
      const { threads } = await (await fetch(path, { headers })).json();
      assert.deepEqual(threads.map(thread => thread.id), [threadId]);
      assert.equal(records.conversation.agentId, 'local');
      assert.equal(records.conversation.turns.length, 1);
      assert.match(records.conversation.turns[0].answer.reply, /Local planning sheet/);
      id ??= records.idea.id;
      assert.deepEqual(app.planning.snapshot(records.domain.id).ideas.map(i => i.id), [id]);
      assert.equal((await fetch(app.url + '/workchoir.svg')).headers.get('content-type'), 'image/svg+xml');
    } finally { await app.close(); }
  }
});
