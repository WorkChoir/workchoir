import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { DomainAPI } from '../lib/domain-api.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { outcomeTestExample } from '../examples/home-lab/public/outcome-checks.js';
import { OutcomeChecks } from '../lib/outcome-checks.mjs';
import { readHeading, webVerdict } from '../lib/outcome-web.mjs';
import { TeamTools } from '../lib/team-tools.mjs';

const domainId = 'docs';
const merge = 'a'.repeat(40), head = 'b'.repeat(40), later = 'c'.repeat(40);
const repository = 'example/pages';
const home = { domainId, id: 'landing', repositoryBindingId: 'site', url: 'https://docs.example.org/' };
const page = '<h1>Welcome</h1>';
const pull = { number: 87, headSha: head, mergeSha: merge };
const release = { pr: pull, state: 'merged', baseBranch: 'main', commitSha: head, actionDigest: 'proof' };
function setup(t, overrides = {}) {
  const cases = new Store(':memory:'), store = new PlatformStore(':memory:');
  t.after(() => { store.close(); cases.close(); });
  const domains = new DomainDirectory({ store, configured: [{ id: domainId, name: 'Docs', enabled: true, resources: [
    { id: 'site', kind: 'repository', enabled: true, githubRepository: repository, bindingDigest: 'binding' }
  ] }] });
  const created = cases.create({ domainId, projectId: domainId, workflowId: 'development', repositoryBindingId: 'site', bindingDigest: 'binding' }, 'check-it').record;
  const record = cases.update(created.id, { status: 'accepted', decision: { choice: 'accept', actionDigest: 'proof' },
    evidence: { digest: 'proof' }, release });
  const calls = [];
  const responses = {
    ['actions/runs?head_sha=' + merge + '&per_page=5']: { workflow_runs: [{ id: 5, head_sha: merge, repository: { full_name: repository }, conclusion: 'success' }] },
    'deployments?environment=production&per_page=1': [{ id: 7, environment: 'production', sha: merge }],
    'deployments/7/statuses?per_page=1': [{ state: 'success', environment_url: home.url }],
    pages: { html_url: home.url },
    'pages/builds/latest': { status: 'built', commit: merge }
  };
  const options = { targets: [home], readPage: async () => ({ status: 200, html: page }), github: {
    async request(path) {
      calls.push(path);
      assert.ok(path.startsWith('repos/' + repository + '/'));
      return { value: responses[path.slice(('repos/' + repository + '/').length)] };
    }
  }, ...overrides };
  const checks = new OutcomeChecks({ store, cases, domains, options });
  const command = async (input, key = crypto.randomUUID()) => (await checks.command(input, key)).check;
  const define = extra => command({ action: 'create', method: 'web', domainId, caseId: record.id, expectedRevision: record.revision,
    title: 'The reader heading', expected: 'Welcome', targetId: home.id, requireRevision: true, ...extra });
  const act = (check, extra = {}, key) => command({ action: 'read', approved: true, domainId, checkId: check.id,
    expectedRevision: check.revision, expectedSubjectRevision: check.subjectRevision, ...extra }, key);
  const ready = () => checks.assertReady({ caseId: record.id });
  return { cases, store, domains, calls, responses, record, define, act, command, checks, ready };
}

test('green Actions and a recent deployment cannot override a stale page, missing ancestry, or changed approval', async t => {
  const f = setup(t, { targets: [{ ...home, pages: true }], readPage: async () => ({ status: 200, html: '<h1>Old</h1>' }) });
  let check = await f.define();
  assert.throws(f.ready, { status: 409 });
  assert.equal(f.calls.length, 0);
  check = await f.act(check);
  assert.equal(check.status, 'mismatch');
  assert.match(check.nextAction, /routing/);
  assert.equal(check.facts.build, 'success');
  assert.equal(check.facts.pagesSha, merge);
  f.checks.readPage = async () => ({ status: 200, html: page });
  f.responses['pages/builds/latest'].commit = later;
  check = await f.act(check);
  assert.equal(check.status, 'unknown');
  f.responses['deployments?environment=production&per_page=1'][0].sha = later;
  check = await f.act(check);
  assert.equal(check.status, 'unknown');
  const compare = 'compare/' + merge + '...' + later + '?per_page=1';
  f.responses[compare] = { base_commit: { sha: merge }, merge_base_commit: { sha: merge }, status: 'ahead' };
  check = await f.act(check);
  assert.equal(check.status, 'match');
  assert.equal(check.observations.length, 4);
  f.ready();
  f.cases.update(f.record.id, { evidence: { digest: 'changed' } });
  assert.equal(f.checks.snapshot().outcomeChecks[0].status, 'stale');
  assert.throws(f.ready, { status: 409 });
  await assert.rejects(f.act(check), { status: 409 });
});

test('Vercel reads require a current grant, use the actual alias, recheck access on replay and never leak a token', async t => {
  const tool = { domainId, id: 'site', kind: 'vercel', name: 'Production', tokenEnv: 'WC_OUTCOME_MOCK_TOKEN',
    projectId: 'prj_example', teamId: 'team_docs', productionHost: new URL(home.url).hostname };
  const prior = process.env[tool.tokenEnv];
  process.env[tool.tokenEnv] = 'test-fixture-credential';
  t.after(() => { if (prior === undefined) delete process.env[tool.tokenEnv]; else process.env[tool.tokenEnv] = prior; });
  const f = setup(t, { targets: [{ ...home, toolId: 'site:production' }] });
  const domainAPI = new DomainAPI({ domains: f.domains, store: f.store, runtime: {} });
  const squad = f.domains.addSquad(domainId, { name: 'Web' });
  const developer = f.store.create('agents', { ...domainAPI.draft({ domainId, squadId: squad.id, roleTemplateId: 'developer',
    name: 'Developer', purpose: 'Diagnose deployments', provider: 'codex', runtime: 'docker-microvm' }), state: 'active' });
  const requests = [];
  let deployed = head;
  const team = new TeamTools({ domains: f.domains, store: f.store, domainAPI, tools: [tool], fetch: async url => {
    requests.push(url);
    return Response.json(url.includes('/aliases/') ? { alias: tool.productionHost, projectId: tool.projectId, deploymentId: 'dpl_old' }
      : { id: 'dpl_old', projectId: tool.projectId, readyState: 'READY', gitSource: { sha: deployed } });
  } });
  f.checks.teamTools = team;
  const grant = action => {
    const access = team.view().access[0];
    return team.command({ action, toolId: access.id, agentId: developer.id, expectedRevision: developer.revision,
      grantRevision: access.revision, binding: access.binding }, crypto.randomUUID());
  };
  const access = { agentId: developer.id, grantRevision: 1 };
  await assert.rejects(f.define(access), { status: 403 });
  grant('grant');
  f.responses['compare/' + merge + '...' + head + '?per_page=1'] = {
    base_commit: { sha: merge }, merge_base_commit: { sha: head }, status: 'behind'
  };
  let check = await f.act(await f.define(access));
  assert.equal(check.status, 'mismatch');
  assert.match(check.nextAction, /alias/);
  deployed = merge;
  const old = check;
  check = await f.act(old, {}, 'once-per-read');
  assert.equal(check.status, 'match');
  assert.equal(requests.length, 4);
  assert.doesNotMatch(JSON.stringify(check), /WC_OUTCOME_MOCK_TOKEN|test-fixture-credential/);
  grant('revoke');
  const replay = await f.act(old, {}, 'once-per-read');
  assert.equal(replay.status, 'stale');
  assert.doesNotMatch(JSON.stringify(replay), /dpl_old/);
  assert.equal(requests.length, 4);
  assert.throws(f.ready, { status: 409 });
  await assert.rejects(f.act(check), { status: 403 });
});

test('an external PR is a scoped candidate and cannot substitute for a reviewed merge', async t => {
  const f = setup(t);
  await assert.rejects(f.define({ pullNumber: 40 }), { status: 409 });
  const item = f.cases.update(f.record.id, { release: null });
  const initial = await f.define({ expectedRevision: item.revision, pullNumber: 40 });
  const pr = { number: 40, merged: true, merge_commit_sha: merge, base: { ref: 'main', repo: { full_name: 'other/site' } } };
  f.responses['pulls/40'] = pr;
  const missing = await f.act(initial);
  assert.equal(missing.status, 'unknown');
  pr.base.repo.full_name = repository;
  const accepted = await f.act(missing);
  assert.equal(accepted.status, 'match');
  assert.equal(accepted.facts.pullNumber, 40);
  assert.equal(f.cases.get(item.id).release, null);
});

test('a concurrent read cannot grant closure or replace evidence after the approved merge changes', async t => {
  let complete;
  const f = setup(t, { readPage: () => new Promise(resolve => { complete = resolve; }) });
  const check = await f.define();
  const reading = f.act(check);
  while (!complete) await new Promise(resolve => setImmediate(resolve));
  assert.throws(f.ready, { status: 409 });
  await assert.rejects(f.act(check), { status: 409 });
  f.cases.update(f.record.id, { release: { ...release, mergeSha: later } });
  complete({ html: page, status: 200 });
  await assert.rejects(reading, { status: 409 });
  assert.equal(f.checks.snapshot().outcomeChecks[0].status, 'unknown');
});

test('optional checks stay separate, revisions invalidate earlier proof, and manual assertions cannot override automated checks', async t => {
  const f = setup(t);
  const initial = await f.define({ required: false });
  f.ready();
  await assert.rejects(f.act(initial, { action: 'record', note: 'Trust me', status: 'match' }), { status: 400 });
  await assert.rejects(f.act(initial, { approved: false }), { status: 403 });
  const observed = await f.act(initial);
  const edited = await f.act(observed, { action: 'revise', title: 'New heading', method: 'manual',
    expected: 'Open now', required: true, note: 'Changed the approved heading' });
  assert.equal(edited.status, 'unknown');
  assert.equal(edited.observations.length, 2);
  assert.equal(edited.revisions[0].required, false);
  assert.throws(f.ready, { status: 409 });
  await assert.rejects(f.act(edited, { action: 'record', note: 'Owner receipt', status: 'match', observedAt: '2100-01-01T00:00:00Z' }), { status: 400 });
  await assert.rejects(f.act(edited, { action: 'record', note: 'Missing pin', status: 'match', expectedSubjectRevision: undefined }), { status: 409 });
  const result = await f.act(edited, { action: 'record', note: 'Owner receipt', status: 'match' });
  assert.equal(result.observations.at(-1).reason, 'Owner receipt');
  assert.doesNotMatch(JSON.stringify(f.checks.snapshot()), /Owner receipt|Changed the approved heading/);
  f.ready();
});

test('web verifiers handle unknowns and reject hidden, wrong, ambiguous, redirected and unavailable content', async () => {
  for (const [html, verdict] of [[page, 'match'], [page + '<article><h2>Latest</h2></article>', 'match'], ['<h1>Old</h1>', 'mismatch'], ['<h1 hidden>Welcome</h1>', 'unknown'],
    ['<main hidden>' + page + '</main>', 'unknown'], ['<style>h1 {display:none}</style>' + page, 'unknown'],
    ['<h1><span hidden>Welcome</span></h1>', 'unknown'], ['<template>' + page + '</template>', 'unknown'],
    [page + page, 'unknown'], ['<link rel="canonical" href="https://elsewhere.example.org/">' + page, 'unknown']]) {
    const result = await readHeading(home, 'Welcome', async () => ({ html, status: 200 }));
    assert.equal(result.content, verdict, html);
  }
  for (const result of [{ html: page, status: 404 }, { html: page, status: 200, redirect: home.url }]) {
    assert.equal((await readHeading(home, 'Welcome', async () => result)).content, 'unknown');
  }
  for (const url of ['http://example.org/', 'https://127.0.0.1/', 'https://example.org/?key=secret']) {
    assert.throws(() => new OutcomeChecks({ options: { targets: [{ ...home, url }] } }));
  }
  assert.equal(webVerdict({ content: 'match', requireRevision: true }).status, 'unknown');
  assert.equal(webVerdict({ content: 'match', requireRevision: false }).status, 'match');
});

test('a web example exports only the original decision inputs and verdict', async t => {
  const f = setup(t);
  const old = await f.act(await f.define());
  const revised = await f.act(old, { action: 'revise', title: 'Page only', method: 'web', expected: 'Welcome',
    targetId: home.id, requireRevision: false, note: 'Content changed separately' });
  const result = await f.act(revised);
  const [first, edit, last] = result.observations;
  assert.deepEqual(outcomeTestExample(first), {
    format: 'workchoir.eval/v1', input: { content: 'match', deployment: 'match', requireRevision: true }, expected: 'match'
  });
  assert.deepEqual(outcomeTestExample(last), {
    format: 'workchoir.eval/v1', input: { content: 'match', deployment: 'unknown', requireRevision: false }, expected: 'match'
  });
  assert.equal(outcomeTestExample(edit), undefined);
  for (const unsafe of [{ method: 'manual' }, { requireRevision: 'no' }, { status: 'private' },
    { facts: { content: 'secret' } }, { facts: { content: 'match', deployment: home.url } }]) {
    assert.equal(outcomeTestExample({ ...first, ...unsafe }), undefined);
  }
});

test('a linked retry invalidates Stage evidence and stale tabs while preserving read-only history', async t => {
  const f = setup(t);
  f.checks.planning = { idea: () => ({}) };
  const stageId = 'public', deliverableId = 'weekly';
  const stage = { id: stageId, attempt: 1, caseIds: [f.record.id], deliverables: [{ id: deliverableId }] };
  const outcome = f.store.create('outcomes', { domainId, ideaId: 'published', stages: [stage], activeRevisionId: 'current' });
  const create = { action: 'create', method: 'manual', domainId, title: 'Reviewed', expected: 'Public', required: true };
  const attached = await f.command({ ...create, caseId: f.record.id, expectedRevision: f.record.revision });
  const check = await f.command({ ...create, expectedRevision: outcome.revision, outcomeId: outcome.id, stageId, deliverableId });
  const record = { action: 'record', note: 'Checked', status: 'match' };
  const approved = await f.act(check, record);
  const old = await f.act(attached, record);
  f.checks.assertReady({ outcomeId: outcome.id });
  f.cases.create({ domainId, projectId: domainId, workflowId: 'development', repositoryBindingId: 'site',
    bindingDigest: 'binding', recoveryOf: f.record.id }, 'retry-after-observation');
  const views = f.checks.snapshot().outcomeChecks;
  assert.equal(views.find(c => c.id === attached.id).readOnly, true);
  const changed = views.find(c => c.id === check.id);
  assert.equal(changed.status, 'stale');
  assert.notEqual(changed.subjectRevision, approved.subjectRevision);
  assert.throws(() => f.checks.assertReady({ outcomeId: outcome.id }), { status: 409 });
  await assert.rejects(f.act(approved, record), { status: 409 });
  await assert.rejects(f.act(old, record), { status: 409 });
  const latest = await f.act(changed, record);
  assert.equal(latest.status, 'match');
  assert.equal(latest.observations.length, 2);
});
