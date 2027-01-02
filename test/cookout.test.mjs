import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../lib/platform-store.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { CookoutBoard, notice } from '../lib/cookout.mjs';
import { boardConnection } from '../lib/cookout-client.mjs';
import { needsOwner, ownerItem } from '../lib/owner-queue.mjs';
import { createWorkChoir } from '../server.mjs';
import { fakeBoard } from './fixtures/board.mjs';

const key = 'TEST_WORKCHOIR_BOARD', secret = 'fixture-board-key';
const connection = { id: 'team', kind: 'cookout', name: 'Team board', url: 'https://board.example.org', tokenEnv: key, owner: 'ada', domains: { site: 'launch' } };
const developerCase = { id: 'c1', domainId: 'site', workflowId: 'development', title: 'Trim names', status: 'review_ready', evidence: { digest: 'one' } };

function setKey(t) {
  const previous = process.env[key];
  process.env[key] = secret;
  t.after(() => { if (previous === undefined) delete process.env[key]; else process.env[key] = previous; });
}
function fixture(t, { config = connection } = {}) {
  setKey(t);
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  const domains = new DomainDirectory({ store, configured: ['site', 'other'].map(id => ({ id, name: id, enabled: true })) });
  const remote = fakeBoard({ channels: ['launch', 'second'] });
  const f = { store, domains, remote, records: [{ ...developerCase }], time: Date.parse('2027-01-02T10:00:00Z') };
  f.open = (settings = config) => new CookoutBoard({ store, domains, config: [settings], dataDir: '/srv/private-data', fetch: remote.fetch,
    now: () => f.time, waiting: () => f.records.map(c => ownerItem('case', c)).filter(Boolean) });
  f.board = f.open();
  f.setting = (id = 'site', board = f.board) => board.view().domains.find(d => d.id === id);
  f.command = (action, id = 'site', board = f.board) => {
    const { revision, binding } = f.setting(id, board);
    return board.command({ action, domainId: id, expectedRevision: revision, binding });
  };
  f.posts = () => remote.calls.filter(c => c.method === 'POST');
  f.notes = () => f.board.notes()('case:c1', () => ownerItem('case', f.records[0] ?? { ...developerCase, status: 'accepted' })) ?? [];
  return f;
}

test('the owner queue matches the Review inbox and carries only the fields a notice may share', () => {
  for (const status of ['design_review', 'review_ready', 'outcome_review', 'waiting_answer']) assert.equal(needsOwner('case', { status }), true);
  for (const status of ['failed', 'interrupted', 'rework', 'delivery_paused', 'running', 'accepted']) assert.equal(needsOwner('case', { status }), false);
  assert.equal(needsOwner('case', { status: 'review_ready', continuedBy: 'c2' }), false);
  assert.equal(needsOwner('case', { status: 'review_ready', historyConflict: true }), false);
  assert.equal(needsOwner('run', { status: 'waiting_review' }), true);
  assert.equal(needsOwner('run', { status: 'review_ready' }), false);
  assert.equal(ownerItem('case', { ...developerCase, archive: { archived: true } }), null);
  const item = ownerItem('case', { ...developerCase, summary: 'private summary', objective: 'private objective', error: 'private error', evidence: { digest: 'one', diff: 'private diff' } });
  assert.doesNotMatch(JSON.stringify(item), /private/);
  const run = { id: 'r1', domainId: 'site', status: 'waiting_answer', stepIndex: 0, reviewDigest: 'd', definition: { name: 'Weekly notes', steps: [{ kind: 'agent', agentId: 'a1' }, { kind: 'owner-review' }] },
    results: [{ output: { summary: 'private', openQuestions: [{ question: 'Which topic?', blocking: true }, { question: 'Optional?', blocking: false }] } }] };
  const waiting = ownerItem('run', run, () => 'Researcher');
  assert.equal(waiting.question, 'Which topic?');
  assert.equal(waiting.agent, 'Researcher');
  assert.doesNotMatch(JSON.stringify(waiting), /private|Optional/);
});

test('notices match the agreed wording, notify only the owner and drop local paths', () => {
  const to = { owner: 'ada', domain: 'Platform Kit', localPaths: ['/srv/private-data', homedir()] };
  const review = notice({ ...ownerItem('case', developerCase) }, to);
  assert.equal(review.title, 'Review ready: Trim names');
  assert.equal(review.text, '@ada A prepared change is ready for your review.\nDomain: Platform Kit · Agent: Developer\n' +
    'Decide in Home Lab on your computer. Replies here are saved as notes and don’t approve anything.');
  const question = notice(ownerItem('case', { ...developerCase, status: 'waiting_answer', title: 'Ask @grace\nabout ' + 'x'.repeat(200),
    question: 'Should @grace read ' + join(homedir(), 'work/secret.txt') + ' or /srv/private-data/checkouts/a? ' + 'y'.repeat(3000) }), to);
  assert.match(question.text, /^@ada Developer has a question before it can continue\./);
  assert.match(question.text, /don’t resume the work\.$/);
  assert.equal(question.text.match(/@(?=[a-z0-9-])/g).length, 1);
  assert.doesNotMatch(question.title, /@(?=[a-z0-9-])|\n/);
  assert.ok(question.title.length <= 100);
  assert.equal(question.text.match(/\[local path\]/g).length, 2);
  assert.doesNotMatch(question.text, /secret\.txt|private-data/);
  assert.ok(question.text.length < 2400);
});

test('the host file accepts one safe destination and never reveals its key', t => {
  assert.equal(boardConnection(), null);
  for (const change of [{ url: 'http://board.example.org' }, { url: 'https://user@board.example.org' }, { url: 'https://board.example.org/path' },
    { url: 'nope' }, { tokenEnv: 'not a name' }, { owner: 'Ada Lovelace' }, { owner: '../whoami' }, { domains: {} }, { domains: { site: '#launch' } }, { domains: { site: 'a/b' } }, { kind: 'slack' }]) {
    assert.throws(() => boardConnection([{ ...connection, ...change }]), { code: 'invalid_connection' }, JSON.stringify(change));
  }
  assert.throws(() => boardConnection([connection, connection]), { code: 'invalid_connection' });
  for (const url of ['http://localhost:4000', 'http://127.0.0.1:4000', 'http://[::1]:4000']) assert.equal(boardConnection([{ ...connection, url }]).origin, url);
  const { board } = fixture(t);
  assert.doesNotMatch(JSON.stringify(board.view()), new RegExp(key + '|' + secret));
});

test('nothing is sent until the owner switches a listed Domain on, and pausing stops it', async t => {
  const f = fixture(t);
  await f.board.check();
  assert.equal(f.remote.calls.length, 0);
  assert.deepEqual(f.board.view().domains.map(d => [d.id, d.channel, d.state, d.waiting]), [['site', 'launch', 'off', 1]]);
  await assert.rejects(f.board.command({ action: 'enable', domainId: 'other', expectedRevision: 0 }), { code: 'board_domain' });
  await assert.rejects(f.board.command({ action: 'enable', domainId: 'site', expectedRevision: 0, binding: 'old' }), { code: 'board_changed' });
  await f.command('enable');
  const [thread] = f.remote.threads();
  assert.equal(thread.title, 'Review ready: Trim names');
  assert.ok(f.remote.calls.every(c => c.options.redirect === 'error' && c.options.signal));
  assert.ok(f.remote.calls.every(c => c.path === '/v1/health' ? !c.options.headers.Authorization : c.options.headers.Authorization === 'Bearer ' + secret));
  await f.board.check();
  assert.equal(f.posts().length, 1);
  await f.command('pause');
  const before = f.remote.calls.length;
  f.records = [];
  await f.board.check();
  assert.equal(f.remote.calls.length, before);
  assert.equal(thread.closed, undefined);
});

test('a wrong channel, account, key owner or version is explained and posts nothing', async t => {
  const f = fixture(t, { config: { ...connection, domains: { site: 'missing' } } });
  await assert.rejects(f.command('enable'), /no channel named missing/);
  const good = f.open();
  const attempt = () => f.command('enable', 'site', good);
  const { me, person } = f.remote;
  for (const [change, message] of [[{ version: '0.38.0' }, /supports Cookout 0\.37\. The board runs 0\.38\.0/], [{ version: null }, /unknown version/],
    [{ me: { kind: 'human', name: 'ada' } }, /belongs to a person/], [{ me: { ...me, owner: 'grace' } }, /does not belong to ada/],
    [{ person: { ...person, kind: 'agent' } }, /not an active person/], [{ person: { ...person, deactivated: true } }, /not an active person/]]) {
    Object.assign(f.remote, { version: '0.37.0', me, person }, change);
    await assert.rejects(attempt(), message);
  }
  Object.assign(f.remote, { version: '0.37.9', me, person });
  f.remote.fail = () => Response.json({ error: { code: 'token_revoked', message: secret } }, { status: 401 });
  await assert.rejects(attempt(), error => /revoked/.test(error.message) && !error.message.includes(secret));
  assert.equal(f.posts().length, 0);
  assert.deepEqual(f.store.list('boardDomains'), []);
});

test('an item keeps one thread while it changes, closes and returns', async t => {
  const f = fixture(t);
  await f.command('enable');
  const [thread] = f.remote.threads();
  f.records[0] = { ...f.records[0], revision: 9, updatedAt: 'later' };
  await f.board.check();
  assert.equal(f.posts().length, 1, 'an unrelated edit posts nothing');
  f.records[0] = { ...f.records[0], status: 'waiting_answer', question: 'Reject or ignore?' };
  await f.board.check();
  assert.match(f.remote.replies(thread.id)[0].text, /“Reject or ignore\?”/);
  f.records = [];
  await f.board.check();
  const closing = f.remote.replies(thread.id).at(-1);
  assert.equal(closing.text, 'No longer waiting on you. This was handled in Home Lab.');
  assert.equal(thread.closed, true);
  await f.board.check();
  assert.equal(f.posts().length, 3);
  f.records = [{ ...developerCase, evidence: { digest: 'two' } }];
  await f.board.check();
  assert.equal(thread.closed, false);
  assert.equal(f.remote.threads().length, 1);
});

test('only the owner’s replies become notes, and they change nothing else', async t => {
  const f = fixture(t);
  await f.command('enable');
  const [thread] = f.remote.threads();
  const reply = (text, author) => f.remote.add({ channel: 'launch', replyTo: thread.id, text, author });
  reply('Approve it from me', { name: 'grace' });
  reply('I am an agent', { name: 'helper', owner: 'ada' });
  reply('approved');
  reply('z'.repeat(5000));
  const before = structuredClone(f.records);
  await f.board.check();
  await f.board.check();
  assert.deepEqual(f.notes().map(n => [n.text.slice(0, 8), n.text.length, n.shortened, n.earlier]), [['approved', 8, false, false], ['zzzzzzzz', 4000, true, false]]);
  assert.deepEqual(f.records, before);
  assert.equal(f.posts().length, 1, 'WorkChoir does not answer');
  assert.ok(!f.remote.calls.some(c => c.path.includes('ack')));
  f.records[0] = { ...f.records[0], evidence: { digest: 'two' } };
  await f.board.check();
  reply('about the new one');
  await f.board.check();
  assert.deepEqual(f.notes().map(n => n.earlier), [true, true, false]);
});

test('late replies are kept for seven days after closing and reopen nothing', async t => {
  const f = fixture(t);
  await f.command('enable');
  const [thread] = f.remote.threads();
  f.records = [];
  await f.board.check();
  f.remote.add({ channel: 'launch', replyTo: thread.id, text: 'Thanks' });
  f.time += 6 * 86_400_000;
  await f.board.check();
  assert.deepEqual(f.notes().map(n => [n.text, n.earlier]), [['Thanks', true]]);
  assert.equal(f.posts().length, 2);
  f.time += 2 * 86_400_000;
  f.remote.calls.length = 0;
  await f.board.check();
  assert.ok(!f.remote.calls.some(c => c.path.endsWith('/thread')));
});

test('a lost answer is looked up before retrying, for new threads and replies, across a restart', async t => {
  const f = fixture(t);
  let mode = 'after';
  f.remote.fail = c => c.method === 'POST' && mode;
  await f.command('enable');
  assert.equal(f.remote.threads().length, 1);
  assert.match(f.board.view().board.problem, /did not answer/);
  for (let i = 0; i < 60; i++) f.remote.add({ channel: 'launch', text: 'Other thread', author: { name: 'grace' } });
  mode = null;
  await f.board.close();
  f.board = f.open();
  await f.board.check();
  assert.equal(f.posts().length, 1, 'found on a later page instead of posting again');
  const [thread] = f.remote.threads();
  mode = 'after';
  f.records = [];
  await f.board.check();
  mode = null;
  f.time += 60_000;
  await f.board.check();
  assert.equal(f.remote.replies(thread.id).length, 1);
  mode = 'before';
  f.records = [{ ...developerCase, evidence: { digest: 'two' } }];
  await f.board.check();
  mode = null;
  f.time += 60_000;
  await f.board.check();
  assert.equal(f.remote.replies(thread.id).length, 2, 'a post that never arrived is sent again');
});

test('an outage slows retries, hides network detail, and skips items that came and went', async t => {
  const f = fixture(t);
  f.records = [];
  await f.command('enable');
  f.remote.fail = () => 'before';
  const attempts = [];
  for (let m = 0; m < 50; m++) {
    const before = f.remote.calls.length;
    await f.board.check();
    if (f.remote.calls.length > before) attempts.push(m);
    if (m === 5) f.records = [{ ...developerCase }];
    if (m === 20) f.records = [];
    f.time += 60_000;
  }
  assert.deepEqual(attempts, [0, 1, 3, 7, 15, 30, 45]);
  assert.doesNotMatch(JSON.stringify(f.board.view()), /secret detail/);
  f.remote.fail = null;
  f.records = [{ ...developerCase, id: 'c2' }];
  await f.board.command({ action: 'check' });
  assert.equal(f.remote.threads().length, 1);
  assert.equal(f.board.view().board.problem, null);
});

test('a reply that lands first is saved before WorkChoir posts again', async t => {
  const f = fixture(t);
  await f.command('enable');
  const [thread] = f.remote.threads();
  let raced = false;
  f.remote.fail = c => {
    if (c.method === 'POST' && !raced) { raced = true; f.remote.add({ channel: 'launch', replyTo: thread.id, text: 'One moment' }); }
  };
  f.records = [];
  await f.board.check();
  assert.equal(f.remote.replies(thread.id).length, 1);
  assert.equal(f.board.view().board.problem, null);
  await f.board.check();
  assert.equal(thread.closed, true);
  assert.deepEqual(f.notes().map(n => n.text), ['One moment']);
});

test('a removed thread stays removed and does not hold back other items', async t => {
  const f = fixture(t);
  await f.command('enable');
  f.remote.messages.length = 0;
  f.records = [{ ...developerCase, evidence: { digest: 'two' } }, { ...developerCase, id: 'c2', title: 'Second' }];
  await f.board.check();
  await f.board.check();
  assert.deepEqual(f.remote.threads().map(m => m.title), ['Review ready: Second']);
});

test('changing the board, channel or owner needs a new confirmation', async t => {
  const f = fixture(t);
  await f.command('enable');
  for (const change of [{ domains: { site: 'second' } }, { url: 'https://other.example.org' }, { owner: 'grace' }]) {
    const board = f.open({ ...connection, ...change });
    f.remote.calls.length = 0;
    await board.check();
    assert.equal(board.view().domains[0].state, 'changed');
    assert.equal(f.remote.calls.length, 0);
  }
  const moved = f.open({ ...connection, domains: { site: 'second' } });
  await f.command('enable', 'site', moved);
  assert.deepEqual(f.remote.threads().map(m => m.channel), ['launch', 'second']);
});

test('pausing or closing during a check stops the next post', async t => {
  const f = fixture(t);
  f.records = ['c1', 'c2', 'c3'].map(id => ({ ...developerCase, id }));
  let paused;
  f.remote.fail = c => { if (c.method === 'POST' && !paused) paused = f.command('pause'); };
  await f.command('enable');
  await paused;
  assert.equal(f.posts().length, 1);
  assert.equal(f.setting().state, 'off');
  await f.board.close();
  await f.board.check(true);
  assert.equal(f.posts().length, 1);
});

test('the server posts a waiting Case, returns the reply with it, and keeps the Case unchanged', async t => {
  setKey(t);
  const dataDir = await mkdtemp(join(tmpdir(), 'wc-cookout-'));
  let app;
  t.after(async () => { await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  const configPath = join(dataDir, 'domains.json');
  await writeFile(configPath, JSON.stringify({ domains: [{ id: 'site', name: 'Site' }] }));
  const remote = fakeBoard();
  app = await createWorkChoir({ dataDir, configPath, connections: { boards: [connection] }, boardFetch: remote.fetch });
  const { token } = await (await fetch(app.url + '/api/session')).json();
  const api = async (path, body) => {
    const response = await fetch(app.url + '/api/' + path, { method: body ? 'POST' : 'GET',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: body && JSON.stringify(body) });
    assert.ok(response.ok, path + ' ' + response.status);
    return response.json();
  };
  assert.equal((await fetch(app.url + '/api/board')).status, 401);
  const { record } = app.store.create({ projectId: 'site', domainId: 'site', workflowId: 'development', title: 'Trim names', objective: 'private objective' }, 'board-case-001');
  const ready = app.store.update(record.id, { status: 'review_ready', summary: 'private summary', evidence: { digest: 'one', diff: 'private diff', checks: [], files: [] } });
  const [domain] = (await api('board')).domains;
  assert.equal(domain.waiting, 1);
  const choice = { domainId: 'site', expectedRevision: 0, binding: domain.binding };
  await api('board', { ...choice, action: 'enable' });
  assert.equal(remote.threads().length, 1);
  assert.doesNotMatch(JSON.stringify(remote.messages), /private/);
  remote.add({ channel: 'launch', replyTo: remote.threads()[0].id, text: 'Looks right, approved' });
  await api('board', { action: 'check' });
  const detail = await api('cases/' + record.id);
  assert.equal(detail.needsOwner, true);
  assert.deepEqual(detail.boardReplies.map(r => [r.text, r.earlier]), [['Looks right, approved', false]]);
  assert.equal((await api('bootstrap')).cases[0].boardReplies.length, 1);
  assert.deepEqual(app.store.get(record.id), ready);
});
