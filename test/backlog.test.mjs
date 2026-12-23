import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFileSync } from 'node:child_process';
import { DomainDirectory } from '../lib/domains.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Planning } from '../lib/planning.mjs';
import { externalRows, laneFor } from '../examples/home-lab/public/backlog.js';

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
  assert.equal(laneFor(saved, outcome, source().rows), 'progress');
  assert.equal(laneFor(null, null, source().rows), 'done');
  assert.equal(laneFor(null, { stages: [{ status: 'review' }] }), 'waiting');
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
  const items = externalRows(view().backlog.sources);
  assert.equal(items.length, 2);
  assert.deepEqual(items[0].map(item => item.lane), ['waiting', 'future']);
  assert.equal(items[1][0].lane, 'progress');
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
