import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DomainDirectory } from '../lib/domains.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Planning } from '../lib/planning.mjs';

const issues = { id: 'issues', provider: 'github-issues', repository: 'sample/blog', domains: ['site'], intervalMinutes: 60 };
const pick = { connectionId: 'issues', repositoryBindingId: 'primary' };
const target = source => ({ sourceId: source.id, expectedRevision: source.revision });
const reply = data => new Response(JSON.stringify(data));
const issue = { number: 7, title: 'Review first visit', state: 'open' };

function fixture(t, { config = [issues], fetch, repo, file = ':memory:' } = {}) {
  const store = new PlatformStore(file);
  t.after(() => store.close());
  const domains = new DomainDirectory({ store, configured: ['site', 'other'].map(id => ({
    id, mode: 'private', name: id, enabled: true, resources: [{ id: 'primary', kind: 'repository', enabled: true,
      bindingDigest: 'sample-binding', githubRepository: 'sample/blog', repositoryPath: repo }],
  })) });
  const calls = [];
  const planning = new Planning({ store, domains, backlogConnections: config,
    backlogAdapters: { fetch: async (url, opts) => {
      calls.push({ url, opts });
      return fetch ? fetch(url, opts) : reply([issue]);
    } } });
  let n = 0;
  const send = (action, input, domain = 'site', key = 'command-' + (++n)) => planning.execute(domain, action, input, key);
  const connect = async (input = pick) => {
    const { previewId } = await send('sync-preview', input);
    return send('sync-confirm', { previewId });
  };
  return { planning, store, calls, domains, send, connect, view: () => planning.snapshot('site') };
}

function credentials(t) {
  process.env.BACKLOG_TEST_KEY = 'synthetic-only-token';
  process.env.BACKLOG_TEST_ACCOUNT = 'example@example.org';
  t.after(() => { delete process.env.BACKLOG_TEST_KEY; delete process.env.BACKLOG_TEST_ACCOUNT; });
}

test('permission scopes, exact preview and source revisions prevent cross-Domain reads and stale decisions', async t => {
  const { calls, planning, send, domains, view } = fixture(t);
  const settings = () => view().backlog.available.find(c => c.id === 'issues');
  assert.equal(settings().intervalMinutes, 60);
  planning.backlog.defaultInterval = () => 1440;
  assert.equal(settings().intervalMinutes, 1440);
  assert.equal(planning.backlog.catalog().find(c => c.id === 'issues').intervalMinutes, 1440);
  assert.equal(planning.snapshot('other').backlog.available.some(c => c.id === 'issues'), false);
  await assert.rejects(send('sync-preview', pick, 'other'), { status: 404 });
  await assert.rejects(send('sync-preview', { ...pick, intervalMinutes: 2 }));
  await assert.rejects(send('sync-preview', { ...pick, repositoryBindingId: 'unknown' }));
  assert.equal(calls.length, 0);
  const { previewId } = await send('sync-preview', { ...pick, label: 'good first issue' });
  assert.equal(view().backlog.sources.length, 0);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /^https:\/\/api\.github\.com\/repos\/sample\/blog\/issues\?/);
  assert.equal(new URL(calls[0].url).searchParams.get('labels'), 'good first issue');
  assert.equal(calls[0].opts.method, 'GET');
  assert.equal(calls[0].opts.redirect, 'error');
  await assert.rejects(send('sync-confirm', { previewId }, 'other'));
  const input = { previewId, intervalMinutes: 60 };
  await send('sync-confirm', input, 'site', 'confirm-1');
  assert.equal((await send('sync-confirm', input, 'site', 'confirm-1')).duplicate, true);
  await assert.rejects(send('sync-confirm', input), { status: 409 });
  const [source] = view().backlog.sources;
  assert.equal(source.intervalMinutes, 0);
  assert.equal(source.nextSync, null);
  const add = { ...target(source), key: source.rows[0].key };
  await assert.rejects(send('sync-link', add, 'other'), { status: 404 });
  await send('sync-link', add);
  await assert.rejects(send('sync-link', add), { status: 409 });
  assert.equal(view().ideas.length, 1);
  assert.equal(view().outcomes.length, 0);
  assert.equal(calls.length, 1);
  await send('sync-refresh', target(source));
  await assert.rejects(send('sync-refresh', target(source)), { status: 409 });
  domains.configured.get('site').resources[0].bindingDigest = 'replacement';
  assert.equal(view().backlog.sources.length, 0);
  assert.equal(view().ideas.length, 0);
  assert.deepEqual(view().backlog.cards, []);
  assert.equal(calls.length, 2);
});

test('read-only refresh leaves priority, completed work and linked Cases untouched, even on failure', async t => {
  let payload = [issue, { ...issue, number: 8, pull_request: {} }];
  const { store, planning, calls, connect, view, send } = fixture(t, { fetch: () => {
    if (!payload) throw new Error('confidential transport details');
    return reply(payload);
  } });
  await connect({ ...pick, intervalMinutes: 15 });
  const { idea } = await send('idea', { title: 'My roadmap', priority: 1 });
  const source = () => view().backlog.sources[0];
  assert.equal(source().rows.length, 1);
  await send('sync-link', { ...target(source()), key: source().rows[0].key, ideaId: idea.id, ideaRevision: idea.revision });
  const saved = store.put('ideas', { ...idea, status: 'selected', outcomeId: 'case-1' }, idea.revision);
  const outcome = store.create('outcomes', { domainId: 'site', ideaId: idea.id, selection: { evidence: [] },
    status: 'active', stages: [{ status: 'active' }, { status: 'waiting' }] }, 'case-1');
  const markDue = () => store.put('backlogSources', { id: source().id, nextSync: '2020-01-01T00:00:00Z' }, source().revision);
  payload = [{ ...issue, state: 'closed', title: 'Changed upstream' }];
  markDue();
  await Promise.all([planning.backlog.tick(), planning.backlog.tick()]);
  assert.equal(calls.length, 2);
  assert.equal(source().rows[0].lane, 'done');
  assert.equal(source().rows[0].ideaId, saved.id);
  const card = () => view().backlog.cards[0];
  assert.equal(card().lane, 'progress');
  assert.equal(card().tickets[0].lane, 'done');
  assert.deepEqual(store.get('ideas', saved.id), saved);
  assert.deepEqual(store.get('outcomes', outcome.id), outcome);
  payload = null;
  markDue();
  await planning.backlog.tick();
  assert.ok(source().error);
  assert.equal(JSON.stringify(source()).includes('confidential'), false);
  assert.equal(source().rows.length, 1);
  await send('sync-pause', target(source()));
  assert.equal(source().nextSync, null);
  await planning.backlog.tick();
  assert.equal(calls.length, 3);
  assert.equal(store.listOutbox().length, 0);
  assert.equal(card().tickets[0].stale, true);
  assert.equal(card().lane, 'progress');
  for (const stages of [['active', 'blocked'], ['choice'], ['review'], ['satisfied']]) {
    store.put('outcomes', { id: outcome.id, stages: stages.map(status => ({ status })) }, view().outcomes[0].revision);
    assert.equal(card().lane, 'waiting');
  }
  store.put('outcomes', { id: outcome.id, status: 'completed' }, view().outcomes[0].revision);
  assert.equal(card().lane, 'done');
});

test('GraphQL project status wins over overlapping GitHub Issues, supports drafts and follows cursors', async t => {
  credentials(t);
  const project = { id: 'board', provider: 'github-projects', owner: 'sample', ownerType: 'organization',
    projectNumber: 42, tokenEnv: 'BACKLOG_TEST_KEY', statuses: { Designing: 'progress' } };
  const { connect, view, calls, planning } = fixture(t, { config: [issues, project], fetch: (url, opts) => {
    if (!url.endsWith('graphql')) return reply([issue]);
    const second = Boolean(JSON.parse(opts.body).variables.after);
    return reply({ data: { owner: { projectV2: { items: {
      pageInfo: { hasNextPage: !second, endCursor: 'next-page' },
      nodes: second ? [{ id: 'draft', content: { title: 'Plan a test' }, fieldValueByName: { name: 'Designing' } }]
        : [{ id: 'ticket', content: { ...issue, repository: { nameWithOwner: 'sample/blog' } },
          fieldValueByName: { name: 'In review' } }],
    } } } } });
  } });
  await connect();
  await connect({ connectionId: 'board' });
  assert.equal(calls.length, 3);
  assert.match(JSON.parse(calls[1].opts.body).query, /query Board/);
  assert.equal(JSON.parse(calls[2].opts.body).variables.after, 'next-page');
  const { cards, sources } = view().backlog;
  assert.equal(cards.length, 2);
  const overlap = cards.find(card => card.tickets[0].sourceIds.length === 2);
  assert.equal(overlap.lane, 'waiting');
  assert.equal(overlap.tickets[0].disputed, false);
  assert.deepEqual(overlap.tickets[0].sourceIds, [sources[1].id, sources[0].id]);
  assert.equal(cards.find(card => card !== overlap).lane, 'progress');
  assert.doesNotMatch(JSON.stringify([view(), planning.backlog.catalog()]), /BACKLOG_TEST|synthetic-only-token/);
});

test('Jira Cloud uses a fixed project and only reads bounded summaries and statuses', async t => {
  credentials(t);
  const jira = { id: 'jira', provider: 'jira', site: 'team.atlassian.net', projectKey: 'TEAM',
    tokenEnv: 'BACKLOG_TEST_KEY', emailEnv: 'BACKLOG_TEST_ACCOUNT' };
  const { calls, connect, view } = fixture(t, { config: [jira], fetch: (url, opts) => {
    const second = Boolean(JSON.parse(opts.body).nextPageToken);
    return reply({ issues: [{ id: second ? '11' : '10', key: second ? 'TEAM-11' : 'TEAM-10',
      fields: { summary: 'Test', status: { name: 'Complete' } } }], ...(second ? { isLast: true } : { nextPageToken: 'cursor' }) });
  } });
  await connect({ connectionId: 'jira', jql: 'untrusted', projectKey: 'OTHER' });
  assert.equal(calls[0].url, 'https://team.atlassian.net/rest/api/3/search/jql');
  assert.equal(calls[0].opts.method, 'POST');
  assert.equal(JSON.parse(calls[0].opts.body).jql, 'project = "TEAM" ORDER BY updated DESC');
  assert.equal(JSON.parse(calls[1].opts.body).nextPageToken, 'cursor');
  assert.equal(view().backlog.sources[0].rows[1].lane, 'done');
  assert.doesNotMatch(JSON.stringify(view()), /BACKLOG_TEST|synthetic-only-token|example@example/);
});

test('Markdown sync reads ordinary committed files in the approved folder only and reopens from SQLite', async t => {
  const repo = mkdtempSync(join(tmpdir(), 'workchoir-backlog-'));
  t.after(() => rmSync(repo, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', repo, ...args], {
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' },
  });
  git('init', '-q');
  mkdirSync(join(repo, 'tickets'));
  const ticket = join(repo, 'tickets/main.md');
  writeFileSync(ticket, '# Test the journey\nStatus: In progress');
  symlinkSync('main.md', join(repo, 'tickets/symlink.md'));
  git('add', 'tickets');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.test', 'commit', '-qm', 'Fixture');
  writeFileSync(ticket, '# Dirty update\nStatus: Closed');
  const options = { repo, file: join(repo, 'board.sqlite'), config: [{ provider: 'markdown', id: 'files', folder: 'tickets' }] };
  const { send, connect, view } = fixture(t, options);
  const spec = { connectionId: 'files', repositoryBindingId: 'primary' };
  await assert.rejects(send('sync-preview', { ...spec, folder: '../other' }));
  await assert.rejects(send('sync-preview', { ...spec, folder: 'sibling' }));
  await connect(spec);
  const [source] = view().backlog.sources;
  assert.equal(source.rows.length, 1);
  assert.equal(source.rows[0].title, 'Test the journey');
  assert.equal(source.rows[0].lane, 'progress');
  assert.deepEqual(fixture(t, options).view().backlog.sources[0].rows, source.rows);
});

function projects(t) {
  credentials(t);
  const boards = [1, 2].map(n => ({ id: 'board-' + n, provider: 'github-projects', owner: 'sample',
    ownerType: 'organization', projectNumber: n, tokenEnv: 'BACKLOG_TEST_KEY' }));
  const reports = { 1: [[7, 'In progress']], 2: [[7, 'In review']] };
  const failed = new Set();
  const options = { config: [issues, ...boards], fetch: (url, opts) => {
    const n = url.endsWith('graphql') ? JSON.parse(opts.body).variables.number : 0;
    if (failed.has(n)) throw new Error('Unavailable');
    if (!n) return reply([{ ...issue, state: 'closed' }]);
    const nodes = reports[n].map(([number, status]) => ({
      id: 'row-' + number, fieldValueByName: { name: status }, content: status && {
        number, title: 'Board ' + n, repository: { nameWithOwner: 'SAMPLE/blog' },
      },
    }));
    return reply({ data: { owner: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes } } } } });
  } };
  return { options, reports, failed };
}

test('adding a competing report or refreshing a peer invalidates Add but permits linking without capture', async t => {
  const { options } = projects(t);
  const { connect, view, send, store } = fixture(t, options);
  await connect({ connectionId: 'board-1' });
  const card = () => view().backlog.cards[0];
  const [chosen] = view().backlog.sources;
  const input = { ...target(chosen), key: chosen.rows[0].key };
  const initial = card().captureRevision;
  await connect({ connectionId: 'board-2' });
  assert.equal(card().tickets[0].disputed, true);
  await assert.rejects(send('sync-link', input), { status: 409 });
  await assert.rejects(send('sync-link', { ...input, captureRevision: initial }), { status: 409 });
  const disputed = card().captureRevision;
  await send('sync-refresh', target(view().backlog.sources[1]));
  await assert.rejects(send('sync-link', { ...input, captureRevision: disputed }), { status: 409 });
  assert.deepEqual(view().ideas, []);
  const { idea } = await send('idea', { title: 'Local work' });
  await send('sync-link', { ...input, ideaId: idea.id, ideaRevision: idea.revision });
  assert.deepEqual(view().ideas, [idea]);
  assert.equal(card().lane, 'waiting');
  store.put('ideas', { id: idea.id, status: 'selected', outcomeId: 'case-1' }, idea.revision);
  store.create('outcomes', { domainId: 'site', ideaId: idea.id, selection: { evidence: [] },
    status: 'active', stages: [{ status: 'active' }] }, 'case-1');
  assert.equal(card().lane, 'progress');
  assert.equal(card().tickets[0].disputed, true);
});

test('disputed observations have stable presentation, and Add captures the chosen authorized source only', async t => {
  const { options } = projects(t);
  let first;
  for (const order of [[0, 1, 2], [2, 1, 0]]) {
    const { connect, view, send, planning } = fixture(t, options);
    for (const n of order) await connect(n ? { connectionId: 'board-' + n } : pick);
    const { cards, sources } = view().backlog;
    const source = id => sources.find(item => item.name === id);
    assert.equal(cards.length, 1);
    const [ticket] = cards[0].tickets;
    assert.equal(cards[0].lane, 'waiting');
    assert.equal(ticket.disputed, true);
    assert.equal(ticket.displaySourceId, source('board-1').id);
    assert.deepEqual(ticket.sourceIds, ['board-1', 'board-2', 'issues'].map(id => source(id).id));
    if (first) assert.deepEqual(cards, first);
    first = cards;
    const chosen = source('board-2');
    const capture = { ...target(chosen), key: ticket.key, captureRevision: cards[0].captureRevision };
    await send('sync-refresh', target(chosen));
    await assert.rejects(send('sync-link', capture), { status: 409 });
    assert.equal(view().ideas.length, 0);
    const current = view().backlog.sources.find(s => s.id === chosen.id);
    await send('sync-link', { ...target(current), key: ticket.key, captureRevision: view().backlog.cards[0].captureRevision });
    const [idea] = view().ideas;
    assert.equal(idea.ticket.sourceId, chosen.id);
    assert.equal(idea.title, 'Board 2');
    assert.equal(idea.ticket.status, 'In review');
    assert.equal(view().backlog.cards[0].ideaId, idea.id);
    assert.deepEqual(view().backlog.cards[0].tickets, [ticket]);
    assert.ok(view().backlog.sources.every(s => s.rows[0].ideaId === idea.id));
    await send('sync-disconnect', target(current));
    assert.equal(view().ideas.length, 1);
    assert.equal(view().backlog.cards[0].lane, 'progress');
    planning.backlog.config = planning.backlog.config.filter(item => item.id !== 'board-2');
    assert.deepEqual(view().ideas, []);
    assert.deepEqual(view().backlog.cards, []);
    assert.ok(view().backlog.sources.every(s => !s.rows.length));
  }
});

test('same-lane labels agree, fresh beats failed, all failed keeps the last observations', async t => {
  const { options, reports, failed } = projects(t);
  reports[2] = [[7, 'Working']];
  const { connect, view, send } = fixture(t, options);
  await connect({ connectionId: 'board-2' });
  await connect();
  await connect({ connectionId: 'board-1' });
  const source = n => view().backlog.sources.find(s => s.name === (n ? 'board-' + n : 'issues'));
  const ticket = () => view().backlog.cards[0].tickets[0];
  assert.equal(ticket().disputed, false);
  assert.equal(ticket().lane, 'progress');
  failed.add(1);
  await send('sync-refresh', target(source(1)));
  assert.equal(ticket().displaySourceId, source(2).id);
  failed.add(2);
  await send('sync-refresh', target(source(2)));
  assert.equal(ticket().displaySourceId, source(0).id);
  assert.equal(ticket().lane, 'done');
  assert.equal(ticket().stale, false);
  failed.add(0);
  await send('sync-refresh', target(source(0)));
  assert.equal(ticket().stale, true);
  assert.equal(ticket().lane, 'progress');
  assert.equal(ticket().sourceIds.length, 3);
  assert.equal(view().ideas.length, 0);
});

test('separate linked tickets roll up by status, preserving priority and preventing implied completion', async t => {
  const { options, reports, failed } = projects(t);
  reports[1] = [[7, 'Open'], [9, 'Done']];
  const { connect, view, send } = fixture(t, options);
  await connect({ connectionId: 'board-1' });
  await send('idea', { title: 'Later', priority: 2 });
  const { idea } = await send('idea', { title: 'First', priority: 1 });
  const source = () => view().backlog.sources[0];
  const card = () => view().backlog.cards[0];
  for (const row of source().rows) {
    await send('sync-link', { ...target(source()), key: row.key, ideaId: idea.id, ideaRevision: idea.revision });
  }
  assert.equal(card().ideaId, idea.id);
  assert.equal(card().tickets.length, 2);
  assert.equal(card().lane, 'future');
  for (const [a, b, lane] of [
    ['In progress', 'In review', 'waiting'], ['In progress', 'open', 'progress'], ['closed', 'closed', 'done'],
  ]) {
    reports[1] = [[7, a], [9, b]];
    await send('sync-refresh', target(source()));
    assert.equal(card().lane, lane);
    const before = card();
    reports[1].reverse();
    await send('sync-refresh', target(source()));
    assert.deepEqual(card(), before);
  }
  failed.add(1);
  await send('sync-refresh', target(source()));
  assert.equal(card().lane, 'future');
  assert.equal(card().tickets.every(ticket => ticket.stale), true);
  failed.clear();
  reports[1] = [[7, 'Done'], [9, null]];
  await send('sync-refresh', target(source()));
  assert.equal(source().partial, true);
  assert.equal(card().tickets.length, 1);
  assert.equal(card().incomplete, true);
  assert.equal(card().lane, 'future');
  assert.deepEqual(view().ideas[0], idea);
  assert.deepEqual(view().outcomes, []);
  await send('update', { ideaId: idea.id, expectedRevision: idea.revision, status: 'deferred' });
  assert.equal(card().lane, 'waiting');
});
