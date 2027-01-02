// Live check against a real Cookout board, started on loopback with synthetic
// data. Set COOKOUT_BIN to the installed binary. See docs/cookout.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createWorkChoir } from '../server.mjs';

const bin = process.env.COOKOUT_BIN;

test('a real Cookout board accepts posts, returns replies and survives lost answers and outages', { skip: !bin && 'Set COOKOUT_BIN to run', timeout: 60_000 }, async t => {
  const dir = await mkdtemp(join(tmpdir(), 'wc-real-board-'));
  const port = 20000 + Math.floor(Math.random() * 20000), origin = 'http://127.0.0.1:' + port;
  const start = () => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [bin, 'board', 'start', '--host', '127.0.0.1', '--port', String(port), '--db', join(dir, 'board.db')],
      { cwd: dir, env: { PATH: process.env.PATH, HOME: dir, COOKOUT_STATE_DIR: join(dir, 'state'), COOKOUT_SECRETS_KEY: secrets } });
    let out = '';
    const timer = setTimeout(() => reject(new Error('no start: ' + out)), 15000);
    for (const s of [child.stdout, child.stderr]) s.on('data', d => { out += d; if (/"listening"/.test(out)) { clearTimeout(timer); resolve({ child, out }); } });
  });
  const stop = child => new Promise(done => { child.once('exit', done); child.kill('SIGTERM'); });
  const secrets = randomBytes(32).toString('hex');
  let server = await start(), app;
  const log = (...a) => t.diagnostic(a.join(' '));
  try {
    const link = /"setupLink":"([^"]+)"/.exec(server.out)[1];
    const secret = decodeURIComponent(link.split(/[/=]/).at(-1));
    let cookie;
    const call = async (path, body, method = body ? 'POST' : 'GET', headers = {}) => {
      const r = await fetch(origin + path, { method, headers: { ...(cookie && { cookie }), 'content-type': 'application/json', origin, ...headers }, body: body && JSON.stringify(body) });
      const text = await r.text();
      assert.ok(r.ok, method + ' ' + path + ' ' + r.status + ' ' + text);
      if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
      return text ? JSON.parse(text) : null;
    };
    await call('/v1/setup-links/redeem', { secret, name: 'ada' });
    await call('/v1/identities', { kind: 'agent', name: 'workchoir', displayName: 'WorkChoir' });
    const { token } = await call('/v1/identities/workchoir/agent-keys', { name: 'local', expiresIn: '1d' });
    process.env.REAL_BOARD_KEY = token;
    await call('/v1/channels', { name: 'launch' });
    const configPath = join(dir, 'domains.json');
    await writeFile(configPath, JSON.stringify({ domains: [{ id: 'site', name: 'Library site' }] }));
    const boards = [{ id: 'team', kind: 'cookout', name: 'Team', url: origin, tokenEnv: 'REAL_BOARD_KEY', owner: 'ada', domains: { site: 'launch' } }];
    let drop = null;
    const boardFetch = async (url, o) => { const r = await fetch(url, o); if (drop?.(o)) { await r.text(); throw new TypeError('lost'); } return r; };
    app = await createWorkChoir({ dataDir: join(dir, 'wc'), configPath, connections: { boards }, boardFetch });
    const session = (await (await fetch(app.url + '/api/session')).json()).token;
    const api = async (path, body) => { const r = await fetch(app.url + '/api/' + path, { method: body ? 'POST' : 'GET', headers: { authorization: 'Bearer ' + session, 'content-type': 'application/json' }, body: body && JSON.stringify(body) }); const d = await r.json(); assert.ok(r.ok, JSON.stringify(d)); return d; };
    const add = (n, patch) => { const { record } = app.store.create({ projectId: 'site', domainId: 'site', workflowId: 'development', title: n, objective: 'x' }, 'real-' + n.replace(/\W/g, '') + '-0001'); return app.store.update(record.id, { stage: 3, ...patch }); };
    const c = add('Trim names for @ada', { status: 'review_ready', evidence: { digest: 'one', checks: [], files: [] } });
    const [d] = (await api('board')).domains;
    await api('board', { action: 'enable', domainId: 'site', expectedRevision: 0, binding: d.binding });
    const page = async () => (await call('/v1/channels/launch/messages')).messages;
    let [m] = await page();
    log('posted:', JSON.stringify({ title: m.title, text: m.text, mentions: m.mentions }));
    assert.deepEqual(m.mentions, ['ada']);
    assert.ok((await call('/v1/inbox')) , 'inbox reads');
    await call('/v1/messages', { channel: 'launch', text: 'Looks fine', replyTo: m.id });
    await api('board', { action: 'check' });
    assert.deepEqual((await api('cases/' + c.id)).boardReplies.map(r => r.text), ['Looks fine']);
    app.store.update(c.id, { status: 'waiting_answer', designQuestion: 'Ask @workchoir or @ada about spaces?' });
    await api('board', { action: 'check' });
    let th = await call('/v1/messages/' + m.id + '/thread');
    log('update:', JSON.stringify(th.replies.at(-1).text), th.replies.at(-1).mentions);
    assert.deepEqual(th.replies.at(-1).mentions, ['ada']);
    drop = o => o.method === 'POST';
    app.store.update(c.id, { status: 'accepted' });
    await api('board', { action: 'check' });
    const second = add('Second', { status: 'review_ready', evidence: { digest: 'two', checks: [], files: [] } });
    await api('board', { action: 'check' });
    drop = null;
    await api('board', { action: 'check' }); await api('board', { action: 'check' });
    th = await call('/v1/messages/' + m.id + '/thread');
    assert.equal(th.replies.filter(r => r.text.startsWith('No longer')).length, 1);
    assert.ok(th.parent.closedAt, 'closed');
    assert.equal((await page()).filter(x => x.title === 'Review ready: Second').length, 1);
    log('lost answers: one closing note, one new thread, thread closed');
    await stop(server.child);
    app.store.update(second.id, { status: 'accepted' });
    log('down:', (await api('board', { action: 'check' })).board.problem);
    server = await start();
    const back = (await api('board', { action: 'check' })).board;
    assert.equal(back.problem, null);
    assert.ok((await page()).every(x => x.closedAt));
    log('back: caught up, both threads closed');
    await call('/v1/messages/' + m.id, undefined, 'DELETE');
    await api('board', { action: 'check' });
    assert.equal((await page()).length, 1);
    const keys = await call('/v1/identities/workchoir/agent-keys');
    await call('/v1/identities/workchoir/agent-keys/' + keys.agentKeys[0].id, undefined, 'DELETE');
    log('revoked:', (await api('board', { action: 'check' })).board.problem);
    log('Cookout version', (await (await fetch(origin + '/v1/health')).json()).version);
  } finally { await app?.close(); await stop(server.child); await rm(dir, { recursive: true, force: true }); }
});
