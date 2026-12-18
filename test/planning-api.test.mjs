import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHomeLab } from '../examples/home-lab/server.mjs';

async function fixture(t, { ticketAdapter, domains } = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-planning-http-'));
  let server, token, sequence = 0, configPath;
  if (ticketAdapter || domains) {
    configPath = join(dataDir, 'config.json');
    await writeFile(configPath, JSON.stringify({ domains: domains ?? ['editorial', 'library'].map(id => ({
      id, name: id, resources: [{ id: 'primary', kind: 'repository', githubRepository: 'example-owner/' + id,
        allowTicketReplies: id === 'editorial' }],
    })) }));
  }
  async function restart(updatedDomains) {
    await server?.close();
    if (updatedDomains) await writeFile(configPath, JSON.stringify({ domains: updatedDomains }));
    server = await createHomeLab({ dataDir, port: 0, configPath, ticketAdapter });
    token = (await (await fetch(server.url + '/api/session')).json()).token;
  }
  t.after(async () => {
    try { await server?.close(); } finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  await restart();
  async function api(route, input, { key = 'api-command-' + ++sequence, auth = true, origin } = {}) {
    const response = await fetch(server.url + '/api/domains/' + route, {
      method: input ? 'POST' : 'GET',
      headers: {
        ...(auth && { Authorization: 'Bearer ' + token }),
        ...(origin && { Origin: origin }),
        ...(input && { 'Content-Type': 'application/json' }),
        ...(input && key && { 'Idempotency-Key': key }),
      },
      body: input ? JSON.stringify(input) : undefined,
    });
    return { status: response.status, body: await response.json() };
  }
  async function ok(...args) {
    const { status, body } = await api(...args);
    assert.ok(status >= 200 && status < 300, args[0] + ' returned ' + status + ' ' + JSON.stringify(body.error));
    return body;
  }
  return { api, ok, restart };
}

async function markdownFixture(t) {
  const repositoryPath = await mkdtemp(join(tmpdir(), 'home-lab-tickets-'));
  t.after(() => rm(repositoryPath, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', ['-C', repositoryPath, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
    '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
  const ticket = { source: 'markdown', repositoryBindingId: 'handbook', externalId: 'tickets/ABC.md' };
  const edit = text => writeFile(join(repositoryPath, ticket.externalId), text);
  git('init', '--quiet');
  await mkdir(join(repositoryPath, 'tickets'));
  await mkdir(join(repositoryPath, 'private'));
  await edit('---\nstate: open\n---\n# Update navigation\n\nCheck the release notes.\n\n# Additional context');
  await writeFile(join(repositoryPath, 'private/ABC.md'), '# Unavailable details');
  await writeFile(join(repositoryPath, 'tickets/ABC.txt'), '# A non-Markdown file');
  await writeFile(join(repositoryPath, 'tickets/.internal.md'), '# Unavailable details');
  await symlink('../private/ABC.md', join(repositoryPath, 'tickets/alias.md'));
  git('add', 'private', 'tickets');
  git('commit', '--quiet', '-m', 'Initial tickets');
  await writeFile(join(repositoryPath, 'tickets/draft.md'), '# Untracked ticket');
  await edit('# Uncommitted title\nDo not read working tree content.');
  const resource = { id: ticket.repositoryBindingId, kind: 'repository', repositoryPath };
  const domains = [{ id: 'editorial', name: 'Documentation', resources: [resource, { ...resource, id: 'disabled', enabled: false }] }];
  const server = await fixture(t, { domains });
  return { ...server, ticket, edit, git, domains };
}

test('a bound Markdown ticket reads committed evidence, refreshes without losing rank and vanishes on binding removal', async t => {
  const { ok, api, restart, ticket, edit, git, domains } = await markdownFixture(t);
  const route = 'editorial/planning';
  const link = () => api(route + '/idea', { ticket, priority: 2 }, { key: 'first-link' });
  const { status, body } = await link();
  assert.ok(status >= 200 && status < 300, JSON.stringify(body.error));
  const first = body.idea;
  assert.equal(first.title, 'Update navigation');
  for (const [field, value] of Object.entries(ticket)) assert.equal(first.ticket[field], value);
  assert.equal(first.ticket.title, first.title);
  assert.match(first.ticket.body, /Check the release notes/);
  assert.ok(first.ticket.revision);
  assert.doesNotMatch(JSON.stringify(first), /Uncommitted|working tree content|repositoryPath/);
  const duplicate = (await ok(route + '/idea', { ticket })).idea;
  assert.equal(duplicate.id, first.id);
  assert.deepEqual(duplicate.evidence, first.evidence);
  assert.equal((await ok(route)).ideas.length, 1);
  await edit('# Revised navigation\nInclude the new index.');
  git('add', ticket.externalId);
  git('commit', '--quiet', '-m', 'Revise the original ticket');
  const refresh = { ideaId: first.id, expectedRevision: first.revision };
  const { idea } = await ok(route + '/refresh', refresh);
  assert.equal(idea.id, first.id);
  assert.equal(idea.priority, 2);
  assert.equal(idea.ticket.title, 'Revised navigation');
  assert.match(idea.ticket.body, /Include the new index/);
  assert.notEqual(idea.ticket.revision, first.ticket.revision);
  assert.deepEqual(idea.evidence.map(e => e.ticket.revision), [first.ticket.revision, idea.ticket.revision]);
  assert.equal((await api(route + '/refresh', refresh)).status, 409);
  assert.equal(git('status', '--porcelain', '--untracked-files=no'), '');
  await restart(domains.map(domain => ({ ...domain, resources: [] })));
  assert.deepEqual((await ok(route)).ideas, []);
  const replay = await link();
  assert.ok(replay.status >= 400 && replay.status < 500);
  assert.doesNotMatch(JSON.stringify(replay), /Update navigation|Revised navigation|release notes/);
});

test('a repository ticket cannot substitute forged metadata for a forbidden, missing or untracked file', async t => {
  const { api, ok, ticket } = await markdownFixture(t);
  const route = 'editorial/planning';
  for (const spec of [
    { externalId: 'tickets/../private/ABC.md' }, { externalId: 'private/ABC.md' }, { externalId: 'tickets/alias.md' },
    { externalId: 'tickets/draft.md' }, { externalId: 'tickets/ABC.txt' }, { externalId: 'tickets/missing.md' },
    { externalId: 'tickets/.internal.md' },
    { repositoryBindingId: 'unknown' }, { repositoryBindingId: 'disabled' },
  ]) {
    const request = { ...ticket, ...spec, title: 'Forged', revision: 'forged' };
    const { status, body } = await api(route + '/idea', { ticket: request });
    assert.ok(status >= 400 && status < 500, JSON.stringify(spec) + ' returned ' + status);
    assert.doesNotMatch(JSON.stringify(body), /Unavailable details|Untracked ticket|A non-Markdown file/);
  }
  assert.deepEqual((await ok(route)).ideas, []);
});

test('planning and guide API require a local session, same-origin commands and a real Domain', async t => {
  const { api, ok } = await fixture(t);
  for (const resource of ['planning', 'guide']) {
    const endpoint = 'fieldnotes/' + resource;
    const action = endpoint + (resource === 'planning' ? '/idea' : '/ask');
    assert.equal((await api(endpoint, null, { auth: false })).status, 401);
    assert.equal((await api(action, {}, { auth: false })).status, 401);
    assert.equal((await api(action, {}, { origin: 'https://other.invalid' })).status, 403);
    assert.equal((await api('unknown-domain/' + resource)).status, 404);
    assert.equal((await api(endpoint + '/unknown-command', {})).status, 404);
    const snapshot = await ok(endpoint);
    assert.doesNotMatch(JSON.stringify(snapshot), /repositoryPath|reviewGitPath|HOMELAB_/);
  }
  const input = { title: 'Verify the article link' };
  assert.equal((await api('fieldnotes/planning/idea', input, { key: null })).status, 400);
  assert.equal((await ok('fieldnotes/planning')).ideas.length, 0);
});

test('same Domain selections converge on one Case over HTTP, survive restart and never admit a foreign lifecycle', async t => {
  const { api, ok, restart } = await fixture(t);
  const post = (action, input, opts) => ok('fieldnotes/planning/' + action, input, opts);
  const request = { title: 'Check the release process' };
  const key = 'create-check-idea';
  const { idea } = await post('idea', request, { key });
  const changed = await api('fieldnotes/planning/idea', { title: 'Changed' }, { key });
  assert.equal(changed.status, 409);
  const definition = { name: 'Release check', objective: 'Verify a published article.',
    stages: [{ id: 'check', name: 'Check the article', owner: 'Owner', evidence: 'Public page', review: true }] };
  const { lifecycle } = await post('draft', { definition });
  const version = { lifecycleId: lifecycle.id, expectedRevision: lifecycle.revision };
  const { digest } = await post('preview', version);
  const { lifecycle: activated } = await post('activate', { ...version, digest });
  const select = { lifecycleId: activated.id, activeRevisionId: activated.activeRevisionId, ideaId: idea.id, expectedRevision: idea.revision };
  const foreign = (await ok('hearth/planning/idea', { title: 'Only in this Domain' })).idea;
  const cross = await api('hearth/planning/select', { ...select, ideaId: foreign.id, expectedRevision: foreign.revision });
  assert.equal(cross.status, 404);
  assert.doesNotMatch(JSON.stringify(cross.body), /Release check|Verify a published article/);
  const selections = await Promise.all(['first', 'second'].map(client =>
    api('fieldnotes/planning/select', select, { key: 'http-select-' + client })));
  const success = selections.filter(result => result.status >= 200 && result.status < 300);
  assert.ok(success.length, JSON.stringify(selections.map(x => x.body.error)));
  for (const result of selections) {
    if (result.status !== 409) assert.equal(result.body.outcome.id, success[0].body.outcome.id);
  }
  await restart();
  assert.equal((await post('idea', request, { key })).idea.id, idea.id);
  const saved = await ok('fieldnotes/planning');
  assert.equal(saved.ideas.length, 1);
  assert.equal(saved.outcomes.length, 1);
  assert.equal(saved.outcomes[0].id, success[0].body.outcome.id);
  assert.equal(saved.outcomes[0].ideaId, idea.id);
  assert.doesNotMatch(JSON.stringify(saved), /Only in this Domain/);
  assert.deepEqual((await ok('hearth/planning')).outcomes, []);
});

test('C31 GitHub comments need an exact, current approval and an ambiguous send is never retried', async t => {
  const calls = [];
  const item = { id: 21, number: 7, state: 'open', title: 'Update the guide', body: 'Original request',
    updated_at: '2026-03-16T00:00:00Z', comments: [] };
  const ticketAdapter = {
    read: async (project, number) => {
      assert.equal(number, item.number);
      return structuredClone(item);
    },
    send: async (project, number, text) => {
      calls.push({ repo: project.githubRepository, number, text });
      if (text === 'Request received') throw Error('Transport lost after dispatch');
      return { id: 31 };
    },
  };
  const { api, ok, restart } = await fixture(t, { ticketAdapter });
  const primary = { repositoryBindingId: 'primary', externalId: '7' };
  const input = { ...primary, text: 'Thank you for the report' };
  const grant = reply => ({ replyId: reply.id, expectedRevision: reply.revision, digest: reply.digest });
  const path = 'editorial/tickets/';
  const command = { title: 'Check the guide', priority: 2, ticket: { ...primary, source: 'github', title: 'Untrusted title', revision: 'forged' } };
  const { idea } = await ok('editorial/planning/idea', command, { key: 'ticket-original' });
  assert.equal(idea.ticket.title, item.title);
  assert.notEqual(idea.ticket.revision, 'forged');
  const disabled = await ok('library/tickets/preview', input);
  assert.equal((await api('library/tickets/approve', grant(disabled.reply))).status, 403);
  const old = await ok(path + 'preview', input);
  assert.equal(old.reply.status, 'pending');
  assert.equal((await api(path + 'approve', { ...grant(old.reply), digest: 'altered' })).status, 409);
  item.comments.push({ id: 3, body: 'More details', updated_at: '2026-03-17T00:00:00Z' });
  assert.equal((await api(path + 'approve', grant(old.reply))).status, 409);
  const updated = await ok('editorial/planning/refresh', { ideaId: idea.id, expectedRevision: idea.revision });
  assert.notEqual(updated.idea.ticket.revision, idea.ticket.revision);
  assert.equal(updated.idea.priority, 2);
  const { source } = await ok('editorial/guide/add', { kind: 'ticket', ...primary });
  assert.equal(source.status, 'ready');
  const { version } = await ok('editorial/guide/read', { versionId: source.versionId });
  assert.equal(version.version, updated.idea.ticket.revision);
  assert.match(version.files.find(f => f.path === 'Issue #7').text, /Original request/);
  assert.equal(version.files.find(f => f.path === 'Issue #7/comment/3').text, 'More details');
  assert.equal((await api('library/guide/read', { versionId: version.id })).status, 404);
  assert.deepEqual(calls, []);
  const current = await ok(path + 'preview', input);
  assert.equal((await ok(path + 'approve', grant(current.reply))).reply.status, 'sent');
  await ok(path + 'approve', grant(current.reply));
  assert.deepEqual(calls, [{ repo: 'example-owner/editorial', number: 7, text: input.text }]);
  const pending = await ok(path + 'preview', { ...input, text: 'Request received' });
  assert.equal((await ok(path + 'approve', grant(pending.reply))).reply.status, 'reconciliation_required');
  await restart();
  assert.equal((await ok(path + 'approve', grant(pending.reply))).reply.status, 'reconciliation_required');
  assert.equal(calls.length, 2);
  await restart([{ id: 'editorial', name: 'Documentation', enabled: false, resources: [
    { id: 'primary', kind: 'repository', githubRepository: 'example-owner/editorial', allowTicketReplies: true },
  ] }]);
  assert.deepEqual((await ok('editorial/planning')).ideas, []);
  for (const key of ['ticket-original', 'ticket-relink']) {
    const request = await api('editorial/planning/idea', command, { key });
    assert.equal(request.status, 404);
    assert.doesNotMatch(JSON.stringify(request), /Original request|More details/);
  }
});

test('C35 guide question and Idea retain exact authorized citations after restart without crossing Domain boundaries', async t => {
  const { api, ok, restart } = await fixture(t);
  const add = { kind: 'upload', name: 'Press rules', claimKind: 'design', files: [
    { path: 'rules/schedule.md', contentBase64: Buffer.from('The weekly digest publishes on Wednesday.').toString('base64') },
  ] };
  const root = 'fieldnotes/guide';
  const { source } = await ok(root + '/add', add);
  const question = { question: 'When does the weekly digest publish?' };
  const answer = await ok(root + '/ask', question, { key: 'query-once' });
  assert.match(answer.answer, /Wednesday/);
  const claim = answer.claims.find(c => c.text.includes('Wednesday'));
  assert.equal(claim.citation.versionId, source.versionId);
  const request = { title: 'Confirm publication schedule', claimIds: [claim.id] };
  await ok(root + '/idea', request);
  assert.equal((await api('hearth/guide/read', { versionId: source.versionId })).status, 404);
  assert.equal((await api('hearth/guide/add', { domainId: 'fieldnotes', ...add })).status, 400);
  await restart();
  const saved = await ok('fieldnotes/planning');
  assert.deepEqual(saved.ideas[0].guideRefs, [claim.id]);
  assert.equal(saved.outcomes.length, 0);
  assert.deepEqual((await ok('hearth/planning')).ideas, []);
  await ok(root + '/remove', { sourceId: source.id, expectedRevision: source.revision });
  const repeated = await ok(root + '/ask', question, { key: 'query-once' });
  assert.doesNotMatch(JSON.stringify(repeated), /Wednesday|Press rules/);
  assert.doesNotMatch(JSON.stringify(await ok('fieldnotes/planning')), /Wednesday|Press rules/);
});
