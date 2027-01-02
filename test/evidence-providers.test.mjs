import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformStore } from '../lib/platform-store.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { DomainAPI } from '../lib/domain-api.mjs';
import { Conversations } from '../lib/conversations.mjs';
import { TeamTools } from '../lib/team-tools.mjs';

const teamId = 'c0decafe-1200-4400-9800-100000000000';
const buildId = 'b00cface-1300-4500-9800-100000000001';
const when = '2026-03-19T13:00:00.000Z';
const privateText = 'Unrelated private content';
const issue = { identifier: 'SITE-12', team: { id: teamId }, title: 'Broken view', state: { name: 'Blocked' }, updatedAt: when, description: privateText };
const mention = { user: 'U0000321', ts: '1700000000.000123', team: 'T0000123', text: '<@U0000789> check the view', reply_count: 7 };
const task = { id: 'task', contextId: 'ctx', status: { state: 'TASK_STATE_COMPLETED', message: privateText }, artifacts: [{ name: privateText }] };
const build = { id: buildId, type: 'builds', attributes: { version: '24', expired: false, processingState: 'VALID' } };
const release = { track: 'internal', activeArtifacts: [{ versionCode: 18 }], releaseLifecycleState: 'COMPLETED' };
const report = count => ({ metricHeaders: [{ name: 'activeUsers' }], rows: [{ metricValues: [{ value: String(count) }] }] });

const cases = [
  {
    kind: 'a2a', role: 'developer', scope: { endpoint: 'https://agents.example.org', contextId: 'ctx', taskId: 'task' },
    url: 'https://agents.example.org/tasks/task', header: ['A2A-Version', '1.0'],
    result: task, values: { task: 'task', state: 'TASK_STATE_COMPLETED', artifactCount: '1' },
    rejected: [{ ...task, id: 'other' }, { ...task, contextId: 'other' }, { ...task, artifacts: privateText }, { ...task, status: {} }],
    invalid: { endpoint: 'http://agents.example.org' }
  },
  {
    kind: 'linear', role: 'developer', scope: { issue: 'SITE-12', teamId },
    url: 'https://api.linear.app/graphql',
    inspect(body) {
      assert.deepEqual(body.variables, { id: 'SITE-12' });
      assert.match(body.query, /^query /);
      assert.doesNotMatch(body.query, /mutation|description/i);
    },
    result: { data: { issue } }, values: { issue: 'SITE-12', title: 'Broken view', status: 'Blocked', updated: when },
    rejected: [{ data: { issue: { ...issue, team: { id: buildId } } } }, { data: { issue }, errors: [{ message: privateText }] }],
    invalid: { issue: 'SITE' }
  },
  {
    kind: 'slack', role: 'researcher', scope: { workspace: mention.team, channel: 'C0000123', sender: mention.user, thread: mention.ts, bot: 'U0000789' },
    url: 'https://slack.com/api/conversations.replies?channel=C0000123&ts=' + mention.ts + '&limit=1',
    result: { ok: true, messages: [mention] }, values: { channel: 'C0000123', thread: mention.ts, mention: mention.text, replies: '7' },
    rejected: [{ user: 'U0000999' }, { team: 'T0000002' }, { ts: '1700000000.000124' }, { text: 'No mention' }, { bot_id: 'B0000123' }]
      .map(change => ({ ok: true, messages: [{ ...mention, ...change }] })),
    invalid: { bot: mention.user }
  },
  {
    kind: 'figma', role: 'designer', scope: { fileKey: 'file123', nodeId: '5:2' },
    url: 'https://api.figma.com/v1/files/file123/nodes?ids=5%3A2&depth=1',
    result: { version: '47', nodes: { '5:2': { document: { id: '5:2', name: 'Home', type: 'FRAME', absoluteBoundingBox: { width: 390, height: 900 }, children: [privateText] } } } },
    values: { node: '5:2', name: 'Home', type: 'FRAME', version: '47', width: '390', height: '900' },
    rejected: [{ nodes: { '5:2': { document: { id: '5:3', name: 'Other', type: 'FRAME' } } }, version: '48' }],
    invalid: { nodeId: 'all' }
  },
  {
    kind: 'sentry', role: 'developer', scope: { organization: 'example', project: 'site', issue: '12' },
    url: 'https://sentry.io/api/0/organizations/example/issues/12/',
    result: { id: '12', project: { slug: 'site' }, shortId: 'SITE-12', status: 'unresolved', lastSeen: when, count: '9', lastRelease: { version: 'v1' }, events: [privateText] },
    values: { issue: 'SITE-12', status: 'unresolved', lastSeen: when, count: '9', release: 'v1' },
    rejected: [{ id: '12', project: { slug: 'other' }, shortId: 'OTHER-12', status: 'resolved', lastSeen: when, count: '8' }],
    invalid: { issue: 'SITE-12' }
  },
  {
    kind: 'testflight', role: 'developer', scope: { groupId: teamId, buildId },
    url: 'https://api.appstoreconnect.apple.com/v1/betaGroups/' + teamId + '/builds?limit=100',
    result: { data: [build], included: [privateText] },
    values: { group: teamId, build: buildId, version: '24', expired: 'false', processing: 'VALID',
      evidence: 'Group membership only. Confirm tester availability separately.' },
    rejected: [{ data: [build, build] }, { data: [{ ...build, id: teamId }] }],
    invalid: { groupId: 'any' }
  },
  {
    kind: 'google-play', role: 'developer', scope: { packageName: 'org.example.notes', track: 'internal', versionCode: 18 },
    url: 'https://androidpublisher.googleapis.com/androidpublisher/v3/applications/org.example.notes/tracks/internal/releases',
    result: { releases: [release] },
    values: { version: '18', track: 'internal', state: 'COMPLETED', evidence: 'Check rollout and availability for the intended audience separately.' },
    rejected: [{ releases: [release, release] }, { releases: [{ ...release, track: 'beta' }] }, { releases: [{ ...release, activeArtifacts: [{ versionCode: 17 }] }] }],
    invalid: { versionCode: -1 }
  },
  {
    kind: 'notion', role: 'researcher', scope: { pageId: teamId },
    url: 'https://api.notion.com/v1/pages/' + teamId, header: ['Notion-Version', '2025-09-03'],
    result: { object: 'page', id: teamId, last_edited_time: when, in_trash: false, properties: { notes: privateText } },
    values: { page: teamId, lastEdited: when },
    rejected: [{ object: 'page', id: teamId, last_edited_time: when, in_trash: true }, { object: 'page', id: buildId, last_edited_time: when, in_trash: false }],
    invalid: { pageId: 'any' }
  },
  {
    kind: 'ga4', role: 'researcher', scope: { property: '123', days: 7 },
    url: 'https://analyticsdata.googleapis.com/v1beta/properties/123:runReport',
    inspect: body => assert.deepEqual(body, { dateRanges: [{ startDate: '7daysAgo', endDate: 'yesterday' }], metrics: [{ name: 'activeUsers' }] }),
    result: report(10), values: { days: '7', activeUsers: '10' },
    rejected: [{ ...report(20), dimensionHeaders: [{ name: 'city' }] }, { ...report(20), metadata: { subjectToThresholding: true } }, report(-1)],
    invalid: { days: 91 }
  }
];

// Exercise the same entry point as Ask. Only transport is simulated.
function fixture(t, item) {
  const credential = crypto.randomUUID();
  const tokenEnv = 'WORKCHOIR_TEST_OBSERVER_' + credential.slice(0, 8).toUpperCase();
  const config = { id: 'pinned', name: 'Observer', kind: item.kind, tokenEnv, domainId: 'journal', ...item.scope };
  const store = new PlatformStore(':memory:');
  process.env[tokenEnv] = credential;
  t.after(() => { delete process.env[tokenEnv]; store.close(); });
  const domains = new DomainDirectory({ store, configured: [{ id: 'journal', name: 'Journal', enabled: true }] });
  const domainAPI = new DomainAPI({ domains, store, runtime: {} });
  const squad = domains.addSquad('journal', { name: 'Product' });
  function specialist(roleTemplateId) {
    const draft = domainAPI.draft({ domainId: 'journal', squadId: squad.id, roleTemplateId, name: roleTemplateId,
      purpose: 'Review selected facts', runtime: 'docker-microvm', provider: 'codex' });
    return store.create('agents', { ...draft, state: 'active' });
  }
  const calls = [];
  let result = item.result;
  const fetch = async (url, opts) => {
    calls.push({ url, opts });
    return Response.json(result);
  };
  const open = changes => new TeamTools({ store, domains, domainAPI, tools: [{ ...config, ...changes }], fetch });
  const team = open();
  const agent = specialist(item.role);
  const grant = (action = 'grant', who = agent) => {
    const rule = team.view().access.find(a => a.agentId === who.id);
    return team.command({ action, agentId: who.id, toolId: rule.id, expectedRevision: who.revision,
      grantRevision: rule.revision, binding: rule.binding }, crypto.randomUUID());
  };
  const read = pin => team.read('journal', agent.id, pin);
  return { store, domains, team, credential, tokenEnv, calls, grant, read, open, specialist, reply: data => { result = data; } };
}

for (const item of cases) test(item.kind + ' scopes reads to a reviewed subject, strips credentials and rejects stale grants', async t => {
  const { team, credential, tokenEnv, calls, grant, read, open, specialist, reply } = fixture(t, item);
  assert.throws(() => open(item.invalid), { code: 'invalid_connection' });
  assert.deepEqual(team.choices('journal'), []);
  assert.throws(() => grant('grant', specialist(item.role === 'developer' ? 'designer' : 'developer')), { code: 'team_access' });
  await assert.rejects(read({ id: 'pinned:read', revision: 1 }), { code: 'team_access' });
  assert.equal(calls.length, 0);
  grant();
  const [pin] = team.choices('journal');
  assert.ok(pin);
  await assert.rejects(team.read('other', pin.agentId, pin), { code: 'team_access' });
  const evidence = await read({ ...pin, endpoint: 'https://other.example.org', scope: { issue: 'OTHER-3' } });
  assert.deepEqual(evidence.values, item.values);
  assert.equal(calls.length, 1);
  const [{ url, opts }] = calls;
  assert.equal(url, item.url);
  assert.equal(opts.redirect, 'error');
  const headers = new Headers(opts.headers);
  assert.equal(headers.get('Authorization'), 'Bearer ' + credential);
  if (item.header) assert.equal(headers.get(item.header[0]), item.header[1]);
  assert.equal(opts.method || 'GET', item.inspect ? 'POST' : 'GET');
  if (item.inspect) item.inspect(JSON.parse(opts.body));
  else assert.equal(opts.body, undefined);
  const visible = JSON.stringify([team.view(), evidence, pin, opts.body]);
  for (const hidden of [tokenEnv, credential, privateText]) assert.ok(!visible.includes(hidden));
  for (const payload of [...item.rejected, { ...item.result, debug: credential }]) {
    reply(payload);
    await assert.rejects(read(pin), e => e.code === 'tool_read' && !e.message.includes(credential) && !e.message.includes(privateText));
  }
  const count = calls.length;
  grant('revoke');
  grant();
  await assert.rejects(read(pin), { code: 'team_access' });
  assert.equal(calls.length, count);
});

test('GA4 withholds small totals even in a dimensionless report', async t => {
  const { grant, team, read, reply } = fixture(t, cases.find(c => c.kind === 'ga4'));
  grant();
  reply(report(9));
  assert.deepEqual((await read(team.choices('journal')[0])).values, { days: '7', activeUsers: 'Withheld' });
});

for (const item of cases.filter(c => ['linear', 'slack'].includes(c.kind))) {
  test(item.kind + ' intake opens one thread per subject, then rechecks access before resuming', async t => {
    const { team, grant, calls, credential, store, domains } = fixture(t, item);
    const prompts = [];
    const model = async ({ prompt }) => {
      prompts.push(prompt);
      return { reply: 'This needs review.', question: '', recommendation: '', refs: [], goal: 'Confirm status',
        decisions: [], terms: [], open: [], excluded: [], success: 'Review complete', steps: [] };
    };
    const service = new Conversations({ store, domains, teamTools: team, model });
    grant();
    const [tool] = team.choices('journal');
    const input = { agentId: tool.agentId, message: 'Triage the item', skillId: 'investigate', intent: 'answer', workType: 'triage', intake: true, tool };
    const send = (request, key = crypto.randomUUID()) => service.execute('journal', 'send', request, key);
    assert.throws(() => send({ ...input, tool: undefined }), { code: 'conversation' });
    const first = send(input, 'entry-key');
    assert.equal(send(input, 'entry-key').id, first.id);
    assert.throws(() => send(input), { code: 'conversation', status: 409 });
    await service.pending.get(first.id);
    const saved = service.view('journal', first.id);
    assert.equal(saved.turns[0].state, 'answered');
    assert.deepEqual(saved.turns[0].toolEvidence.values, item.values);
    assert.equal(team.view().tools[0].conversationId, saved.id);
    assert.equal(calls.length, 1);
    assert.equal(prompts.length, 1);
    for (const hidden of [credential, privateText]) assert.ok(!JSON.stringify([saved, prompts]).includes(hidden));
    const resume = { ...input, intake: false, id: saved.id, expectedRevision: saved.revision, message: 'Check the same item again' };
    grant('revoke');
    assert.throws(() => send(resume), { code: 'team_access' });
    grant();
    assert.throws(() => send(resume), { code: 'team_access' });
    assert.equal(calls.length, 1);
    const [renewed] = team.choices('journal');
    assert.throws(() => send({ ...input, tool: renewed }), { code: 'conversation', status: 409 });
    send({ ...resume, tool: renewed });
    await service.pending.get(saved.id);
    assert.deepEqual(service.view('journal', saved.id).turns.map(turn => turn.state), ['answered', 'answered']);
    assert.equal(calls.length, 2);
    assert.ok(!prompts.at(-1).includes('This needs review.'), 'The renewed grant does not redistribute replies from a revoked read.');
    assert.equal(store.list('conversations').length, 1);
    assert.deepEqual(store.list('workflowRuns'), []);
  });
}

test('a remote task status is evidence only and cannot start intake', t => {
  const { team, grant, calls, store, domains } = fixture(t, cases.find(c => c.kind === 'a2a'));
  const service = new Conversations({ store, domains, teamTools: team });
  grant();
  const [tool] = team.choices('journal');
  assert.throws(() => service.execute('journal', 'send', { agentId: tool.agentId, message: 'Check status', skillId: 'investigate',
    tool, intake: true }, 'intake-task'), { code: 'conversation' });
  assert.equal(calls.length, 0);
  assert.deepEqual(store.list('conversations'), []);
});

test('revoking a read also isolates summaries and handoffs across restart while preserving owner history', async t => {
  const { team, grant, store, domains, calls } = fixture(t, cases.find(c => c.kind === 'linear'));
  grant();
  const [tool] = team.choices('journal');
  const prompts = [];
  const model = async ({ prompt }) => {
    prompts.push(prompt);
    return { reply: prompt.includes(issue.title) ? issue.title : 'Fresh answer', question: '', recommendation: '', refs: [],
      goal: 'Confirm status', decisions: [], terms: [], open: [], excluded: [], success: 'Review complete', steps: [] };
  };
  const open = () => new Conversations({ store, domains, teamTools: team, model });
  let service = open();
  const ask = (message, more = {}) => service.execute('journal', 'send', {
    agentId: tool.agentId, skillId: 'investigate', intent: 'answer', message, ...more
  }, crypto.randomUUID());
  const view = id => service.view('journal', id);
  const follow = id => ({ id, expectedRevision: view(id).revision });
  const first = ask('Check the title', { tool });
  await service.pending.get(first.id);
  ask('Summarize', follow(first.id));
  await service.pending.get(first.id);
  assert.equal(view(first.id).turns[1].answer.reply, issue.title);
  const from = { from: first.id, fromRevision: view(first.id).revision };
  const handoff = ask(issue.title, { ...from, agentId: 'local' });
  await service.pending.get(handoff.id);
  grant('revoke');
  grant();
  service = open();
  assert.ok(view(first.id).toolAccessChanged);
  assert.ok(view(handoff.id).toolAccessChanged);
  assert.throws(() => ask('Review this', from), { status: 409 });
  assert.throws(() => ask('Review this', { from: handoff.id, fromRevision: view(handoff.id).revision }), { status: 409 });
  assert.throws(() => service.execute('journal', 'resolve', follow(first.id), crypto.randomUUID()), { status: 409 });
  ask('Change the framework', follow(first.id));
  await service.pending.get(first.id);
  assert.ok(!prompts.at(-1).includes(issue.title));
  const history = view(first.id);
  assert.equal(history.turns[0].toolEvidence.values.title, issue.title);
  assert.equal(history.turns[1].answer.reply, issue.title);
  assert.equal(history.turns[2].contextReset, true);
  assert.equal(history.turns[2].direction, undefined);
  assert.ok(!history.changed);
  service = open();
  ask('Continue', follow(first.id));
  await service.pending.get(first.id);
  assert.match(prompts.at(-1), /Fresh answer/);
  assert.ok(!prompts.at(-1).includes(issue.title));
  assert.equal(calls.length, 1);
});

test('a summary cannot return or pass on evidence revoked during its model call', async t => {
  const { team, grant, store, domains } = fixture(t, cases.find(c => c.kind === 'linear'));
  grant();
  const [tool] = team.choices('journal');
  let calls = 0;
  const model = async ({ prompt }) => {
    if (++calls === 2) {
      assert.ok(prompt.includes(issue.title));
      grant('revoke');
    }
    return { reply: issue.title, question: '', recommendation: '', refs: [], goal: 'Confirm status',
      decisions: [], terms: [], open: [], excluded: [], success: 'Review complete', steps: [] };
  };
  const service = new Conversations({ store, domains, teamTools: team, model });
  const send = more => service.execute('journal', 'send', { agentId: tool.agentId, skillId: 'investigate',
    message: 'Summarize', ...more }, crypto.randomUUID());
  const { id } = send({ tool });
  await service.pending.get(id);
  send({ id, expectedRevision: service.view('journal', id).revision });
  await service.pending.get(id);
  const latest = service.view('journal', id);
  assert.equal(latest.turns[1].state, 'failed');
  assert.match(latest.turns[1].error, /access changed/);
  assert.equal(latest.turns[1].answer, undefined);
  assert.throws(() => send({ from: id, fromRevision: latest.revision }), { status: 409 });
  assert.equal(calls, 2);
});
