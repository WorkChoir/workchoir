import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DomainDirectory, loadDomainConfiguration } from '../lib/domains.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Store } from '../lib/store.mjs';
import { editorialWorkflow, WorkflowService } from '../lib/domain-workflows.mjs';
import { createWorkflowActivities } from '../lib/workflow-engine.mjs';
import { EditorialService, matchPublishedArticle } from '../lib/editorial.mjs';
import { readPublicArticle } from '../lib/research-sources.mjs';

const url = 'https://example.org/posts/handovers/';
const first = 'A team can pass a detailed specification between two workspaces and retain the original review criteria throughout.';
const last = "We can see exactly what changed and why. That's the question a future reviewer will need to answer to trust the result.";
const path = 'content/posts/handovers.md';
const diff = ['diff --git a/' + path + ' b/' + path, 'new file mode 100644', '--- /dev/null', '+++ b/' + path, '@@ -0,0 +1,6 @@',
  '+---', '+title: "Making handovers clear"', '+---', '+' + first, '+', '+' + last, ''].join('\n');
const page = async () => readPublicArticle(url, { request: async () => ({
  contentType: 'text/html', content: '<link rel=canonical href=' + url + '><article><h1>Making handovers clear</h1><p>' + first +
    '</p><p>' + last.replace("'", '&rsquo;') + '</p></article>' }) });

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'home-lab-editorial-'));
  const config = join(dir, 'config.json');
  const site = { id: 'editorial', name: 'Editorial', repositoryPath: join(dir, 'source'),
    publishing: { repositoryBindingId: 'primary', directory: 'content/posts', baseUrl: 'https://example.org/posts/' } };
  await writeFile(config, JSON.stringify({ domains: [site] }));
  const db = join(dir, 'platform.sqlite');
  const configured = await loadDomainConfiguration(config);
  const cases = new Store(':memory:'), queued = [];
  const f = { dir, cases, queued, config, site };
  function open() {
    const journal = new PlatformStore(db);
    const domains = new DomainDirectory({ store: journal, configured });
    const workflows = new WorkflowService({ store: journal, domainFor: id => domains.get(id) });
    const service = new EditorialService({ journal, cases, domains, workflows,
      executor: { enqueue: id => queued.push(id) }, readArticle: async () => { throw Object.assign(Error('no article'), { statusCode: 404 }); } });
    Object.assign(f, { journal, workflows, service });
  }
  open();
  t.after(async () => { await f.service.close(); f.journal.close(); cases.close(); await rm(dir, { recursive: true, force: true }); });
  const { journal, workflows } = f;
  const capabilities = ['context.read', 'artifact.write'];
  const agent = { domainId: site.id, name: 'Editor', roleTemplateId: 'content-editor', state: 'active', capabilities };
  journal.create('agents', agent, 'editor');
  journal.create('agents', { ...agent, capabilities: [...capabilities, 'social.draft'] }, 'manager');
  const draft = workflows.saveDraft({ domainId: site.id, name: 'Article topics', objective: 'Suggest one idea.',
    steps: [{ id: 'proposal', agentId: 'editor', name: 'Topics', capabilities }, { id: 'review', name: 'Review', kind: 'owner-review' }] });
  workflows.activate(draft.id, { expectedRevision: draft.revision, previewDigest: workflows.preview(draft.id).digest });
  const run = workflows.start(draft.id, { idempotencyKey: 'editorial-seed', dispatch: false });
  const { attempt } = workflows.claim(run.id);
  const ready = workflows.handoff(run.id, { expectedRevision: workflows.getRun(run.id).revision, attemptId: attempt.id,
    result: { status: 'completed', summary: 'An idea', topics: [{ title: 'Handoffs' }], artifacts: [] } });
  f.run = ready;
  f.command = { expectedRevision: ready.revision, actionDigest: ready.reviewDigest, brief: 'Explain handovers', slug: 'handovers',
    agentId: 'manager', agentRevision: 1, note: 'Use a diagram.' };
  f.reopen = () => { f.journal.close(); open(); };
  f.approve = id => cases.update(id, { status: 'accepted', decision: { choice: 'accept', actionDigest: 'approved' },
    evidence: { digest: 'approved', diff }, release: { state: 'merged' } }, 'Synthetic approval');
  return f;
}

test('topic review opens one Developer case with feedback, then waits for verified publication across restarts', async t => {
  const f = await setup(t);
  const { record } = await f.service.assign(f.run.id, f.command);
  assert.equal(record.workflowId, 'development');
  assert.equal(record.article.url, url);
  assert.equal(record.article.path, path);
  assert.equal(f.workflows.getRun(f.run.id).status, 'accepted');
  assert.equal((await f.service.assign(f.run.id, f.command)).duplicate, true);
  assert.deepEqual(f.queued, [record.id]);
  assert.match(f.cases.readContextFile(record.contextBundle.files[0].sha256).toString(), /Use a diagram/);
  await assert.rejects(f.service.check(record.id), { code: 'article_unapproved' });
  f.approve(record.id);
  await f.service.tick();
  assert.equal(f.journal.get('publications', record.id).state, 'awaiting_publication');
  assert.equal(f.journal.list('workflowRuns').length, 1);
  f.service.readArticle = async () => ({ ...await page(), text: first });
  assert.equal((await f.service.check(record.id)).state, 'article_mismatch');
  assert.equal(f.journal.list('workflowRuns').length, 1);
  f.reopen();
  let requests = 0;
  f.service.readArticle = async target => { assert.equal(target, url); requests++; return page(); };
  const [receipt, duplicate] = await Promise.all([f.service.check(record.id), f.service.check(record.id)]);
  assert.deepEqual(receipt, duplicate);
  assert.equal(requests, 1);
  assert.equal(receipt.state, 'published');
  f.reopen();
  assert.equal((await f.service.check(record.id)).socialRunId, receipt.socialRunId);
  assert.equal(f.journal.listOutbox().filter(item => item.type === 'workflow.start').length, 1);
  const runId = receipt.socialRunId;
  assert.equal(f.workflows.getRun(runId).input.article.url, url);
  const runtime = { async execute(agent, input) {
    const context = JSON.parse(await readFile(join(input.contextPath, 'context.json'), 'utf8'));
    assert.equal(context.input.article.url, url);
    assert.ok(context.input.article.text.includes(first));
    assert.equal(agent.id, 'manager');
    assert.deepEqual([...input.executionCapabilities].sort(), ['artifact.write', 'context.read', 'social.draft']);
    const socialDrafts = [{ channel: 'X', text: 'What makes a handoff work? ' + url }, { channel: 'LinkedIn', text: 'My new article on handovers. ' + url }];
    await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ status: 'completed', summary: 'Two drafts', socialDrafts }));
    return { code: 0, executionStopped: true };
  } };
  const activities = createWorkflowActivities({ service: f.workflows, dataDir: f.dir, runtime });
  const claim = activities.claimWorkflowStep(runId);
  const result = await activities.executeWorkflowStep({ runId, attemptId: claim.attempt.id });
  assert.equal(result.status, 'waiting_review');
  assert.deepEqual(result.results[0].output.socialDrafts.map(post => post.channel), ['X', 'LinkedIn']);
  assert.equal(result.decisions.length, 0);
});

test('publication attempts diagnose distinct failures without leaking responses, across restarts', async t => {
  const f = await setup(t);
  const { record } = await f.service.assign(f.run.id, f.command);
  f.approve(record.id);
  const faults = [
    [{ statusCode: 404, status: 502 }, 'awaiting_publication', 'publication_missing'],
    [{ statusCode: 503 }, 'publisher_unavailable', 'publication_server'],
    [{ code: 'ENOTFOUND' }, 'retry_scheduled', 'publication_network'],
    [{ code: 'ABORT_ERR' }, 'retry_scheduled', 'publication_network'],
    [{ code: 'publication_unconfirmed' }, 'article_mismatch', 'publication_mismatch'],
    [{}, 'check_failed', 'publication_check_failed'],
  ];
  let count = 0;
  for (const [fault, state, code] of faults) {
    f.service.readArticle = async () => { throw Object.assign(new Error('private-canary'), fault); };
    const receipt = await f.service.check(record.id);
    assert.equal(receipt.state, state);
    assert.equal(receipt.code, code);
    assert.ok(receipt.recovery && receipt.cause);
    assert.equal(receipt.attempts, ++count);
    assert.ok(Date.parse(receipt.nextCheckAt) > Date.parse(receipt.checkedAt));
    const event = f.journal.get('diagnostics', receipt.correlationId);
    assert.equal(event.code, code);
    assert.equal(event.operation, 'publication.check');
    assert.equal(event.runId, f.run.id);
    await f.service.tick();
    assert.equal(f.journal.get('publications', record.id).attempts, count);
    assert.doesNotMatch(JSON.stringify([receipt, event]), /private-canary/);
  }
  f.reopen();
  const report = JSON.parse(execFileSync(process.execPath, [
    fileURLToPath(new URL('../scripts/diagnose.mjs', import.meta.url)), '--workflow', f.run.id, '--json',
  ], { env: { ...process.env, HOMELAB_DATA_DIR: f.dir }, encoding: 'utf8' }));
  const network = report.history.find(d => d.code === 'publication_network');
  assert.equal(network.occurrences, 2);
  assert.equal(network.retryable, true);
  assert.equal(report.history.length, 5);
  assert.doesNotMatch(JSON.stringify(report), /private-canary/);
  assert.equal(f.journal.list('workflowRuns').length, 1);
  f.service.readArticle = page;
  const receipt = await f.service.check(record.id);
  assert.equal(receipt.state, 'published');
  assert.equal(receipt.attempts, count + 1);
  assert.equal(receipt.nextCheckAt, null);
  assert.equal(receipt.code, null);
  assert.equal(receipt.correlationId, null);
  assert.equal(receipt.recovery, null);
});

test('polling records unexpected case and journal failures using safe diagnostic descriptions', async t => {
  const f = await setup(t);
  const { record } = await f.service.assign(f.run.id, f.command);
  f.approve(record.id);
  f.service.check = async () => { throw Error('private-canary'); };
  await f.service.tick();
  const [event] = f.journal.list('diagnostics');
  assert.equal(event.code, 'publication_check_failed');
  assert.equal(event.runId, f.run.id);
  const list = f.journal.list.bind(f.journal);
  f.journal.list = type => {
    if (type === 'publications') throw Error('private-canary');
    return list(type);
  };
  f.service.start();
  await f.service.polling;
  const errors = list('diagnostics');
  assert.equal(errors.length, 2);
  assert.ok(errors.every(item => item.operation === 'publication.check'));
  assert.doesNotMatch(JSON.stringify(errors), /private-canary/);
});

test('failed social admission rolls back atomically, persists recovery and retries only once', async t => {
  const f = await setup(t);
  const { record } = await f.service.assign(f.run.id, f.command);
  f.approve(record.id);
  f.service.readArticle = page;
  const admit = f.workflows.admit.bind(f.workflows);
  f.workflows.admit = (...args) => { admit(...args); throw Error('private-canary'); };
  await f.service.tick();
  const receipt = f.journal.get('publications', record.id);
  assert.equal(receipt.state, 'handoff_failed');
  assert.equal(receipt.code, 'publication_handoff');
  assert.doesNotMatch(JSON.stringify(receipt), /private-canary/);
  assert.equal(f.journal.list('workflowRevisions').length, 1);
  assert.equal(f.journal.list('workflowRuns').length, 1);
  assert.equal(f.journal.listOutbox().filter(item => item.type === 'workflow.start').length, 0);
  f.reopen();
  f.service.readArticle = page;
  const [success, duplicate] = await Promise.all([f.service.check(record.id), f.service.check(record.id)]);
  assert.deepEqual(success, duplicate);
  assert.equal(success.state, 'published');
  assert.equal(success.attempts, 2);
  assert.equal(f.journal.listOutbox().filter(item => item.type === 'workflow.start').length, 1);
});

test('older accepted proposals can be assigned independently, with stale or cross-Domain grants rejected', async t => {
  const f = await setup(t);
  const { journal, service, workflows, command, run } = f;
  const { definition } = workflows.preview(run.definition);
  assert.ok(definition);
  const accepted = workflows.review(run.id, { ...command, choice: 'accept' });
  await assert.rejects(service.assign(run.id, command), { code: 'article_review_required' });
  command.expectedRevision = accepted.revision;
  await assert.rejects(service.assign(run.id, { ...command, actionDigest: 'stale' }), { code: 'stale_review' });
  await assert.rejects(service.assign(run.id, { ...command, slug: '../anything' }), { code: 'bad_article_slug' });
  await assert.rejects(service.assign(run.id, { ...command, agentId: 'editor' }), { code: 'draft_agent_changed' });
  const agent = journal.get('agents', 'manager');
  journal.create('agents', { ...agent, domainId: 'other' }, 'foreign');
  await assert.rejects(service.assign(run.id, { ...command, agentId: 'foreign' }), { code: 'draft_agent_changed' });
  const { record } = await service.assign(run.id, command);
  f.approve(record.id);
  await assert.rejects(service.assign(run.id, { ...command, brief: 'Different article' }), { code: 'article_exists' });
  journal.put('agents', { ...agent, state: 'suspended' }, agent.revision);
  f.service.readArticle = page;
  const changed = await service.check(record.id);
  assert.equal(changed.state, 'configuration_changed');
  assert.equal(changed.code, 'publication_configuration');
  assert.equal(journal.list('workflowRuns').length, 1);
});

test('production matcher rejects feeds, redirects, swapped posts and unrelated titles', async () => {
  for (const response of [{ redirect: url }, { content: '<h1>Feed</h1>', contentType: 'application/xml' },
    { content: '<link rel="canonical" href="https://example.org/wrong"><h1>Post</h1>', contentType: 'text/html' }]) {
    await assert.rejects(readPublicArticle(url, { request: async () => response }), { code: 'publication_unconfirmed' });
  }
  const record = { evidence: { diff }, article: { path, url } };
  const live = await page();
  assert.ok(matchPublishedArticle(record, live));
  assert.equal(matchPublishedArticle(record, { ...live, url: 'https://example.org/other/' }), false);
  assert.equal(matchPublishedArticle(record, { ...live, title: 'Another article' }), false);
  assert.equal(matchPublishedArticle(record, { ...live, text: first }), false);
  const prep = editorialWorkflow({ domainId: 'editorial', researchAgentId: 'research', contentAgentId: 'editor' });
  assert.deepEqual(prep.steps.map(s => s.id), ['research', 'proposal', 'owner-review']);
});

test('incomplete drafts and unverified links cannot reach social review', async t => {
  const f = await setup(t);
  const { record } = await f.service.assign(f.run.id, f.command);
  f.approve(record.id);
  f.service.readArticle = page;
  const { socialRunId } = await f.service.check(record.id);
  const claim = f.workflows.claim(socialRunId);
  const x = { channel: 'X', text: 'Here ' + url };
  for (const socialDrafts of [[x], [x, x], [x, { channel: 'LinkedIn', text: 'Read https://example.org/other/' }]]) {
    assert.throws(() => f.workflows.handoff(socialRunId, { expectedRevision: claim.run.revision, attemptId: claim.attempt.id,
      result: { summary: 'Social', status: 'completed', socialDrafts, artifacts: [] } }), { code: 'invalid_result' });
  }
});

test('the app exposes linked work, rejects an early publication check and keeps an accepted receipt unchanged', async t => {
  const { createHomeLab } = await import('../examples/home-lab/server.mjs');
  const f = await setup(t);
  const oldPath = process.env.PATH;
  const command = join(f.dir, 'codex');
  await writeFile(command, '#!/bin/sh\n[ "$1" = "--version" ]\n', { mode: 0o700 });
  const dir = join(f.dir, 'app');
  process.env.PATH = f.dir + ':' + oldPath;
  let app;
  try { app = await createHomeLab({ dataDir: dir, port: 0, configPath: f.config, readArticle: page }); }
  finally { process.env.PATH = oldPath; }
  t.after(() => app.close());
  await app.executor.stop();
  const first = f.workflows.review(f.run.id, { ...f.command, choice: 'accept' });
  app.platformStore.create('agents', f.journal.get('agents', 'manager'), 'manager');
  const run = app.platformStore.create('workflowRuns', first, first.id);
  const { token } = await (await fetch(app.url + '/api/session')).json();
  const post = (path, body, authorized = true) => fetch(app.url + '/api/' + path, { method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(authorized && { Authorization: 'Bearer ' + token }) }, body: JSON.stringify(body) });
  const path = 'workflow-runs/' + encodeURIComponent(run.id) + '/article';
  assert.equal((await post(path, f.command, false)).status, 401);
  const assignment = { ...f.command, expectedRevision: run.revision };
  const response = await post(path, assignment);
  assert.equal(response.status, 202);
  const record = (await response.json()).case;
  assert.equal(record.article.runId, run.id);
  assert.equal(record.status, 'queued');
  assert.equal((await post(path, assignment)).status, 200);
  assert.equal(app.store.list().length, 1);
  assert.equal((await post('cases/' + record.id + '/publication', { url })).status, 409);
  assert.deepEqual(app.platformStore.get('workflowRuns', run.id), run);
  assert.equal(app.platformStore.list('publications').length, 0);
});

test('correcting existing prose checks the merged patch, handles rollback and preserves one scoped draft review', async t => {
  const f = await setup(t);
  const title = 'Making handovers clear';
  const old = 'Earlier teams used an older process which did not preserve the source review instructions for the next handoff.';
  const edit = ['diff --git a/' + path + ' b/' + path, 'index 1111111..2222222 100644',
    '--- a/' + path, '+++ b/' + path, '@@ -4,3 +4,3 @@', '-' + old, '+' + first, ' ', ' ' + last, ''].join('\n');
  const input = { ...f.command, mode: 'correct', expectedTitle: title };
  await assert.rejects(f.service.assign(f.run.id, input), { code: 'article_release' });
  const binding = f.service.domains.configured.get('editorial').resources[0];
  binding.release.enabled = true;
  await assert.rejects(f.service.assign(f.run.id, { ...input, expectedTitle: '' }), { code: 'article_title' });
  const { record } = await f.service.assign(f.run.id, input);
  assert.match(record.objective, /Correct an existing article/);
  assert.equal((await f.service.assign(f.run.id, input)).duplicate, true);
  await assert.rejects(f.service.assign(f.run.id, f.command), { code: 'article_exists' });
  const evidence = { digest: 'reviewed', files: [path], diff: edit };
  const reviewed = f.cases.update(record.id, { status: 'accepted', evidence,
    decision: { choice: 'accept', actionDigest: evidence.digest }, release: { state: 'merged' } });
  const { outcomeChecks } = await import('../lib/development.mjs');
  assert.equal(outcomeChecks(record, evidence)[0].status, 'pass');
  assert.equal(outcomeChecks(record, { ...evidence, files: [path, 'unrelated.md'] })[0].status, 'fail');
  assert.equal(outcomeChecks(record, { ...evidence, diff })[0].status, 'fail');
  assert.equal(outcomeChecks(record, { ...evidence, diff: edit.replace(first, old) })[0].status, 'fail');
  const live = await page();
  const rolledBack = { ...live, text: live.text.replace(first, old) };
  assert.equal(matchPublishedArticle(reviewed, live), true);
  for (const bad of [rolledBack, { ...live, text: live.text + ' ' + old }, { ...live, title: 'Different' }]) {
    assert.equal(matchPublishedArticle(reviewed, bad), false);
  }
  let reads = 0;
  f.service.readArticle = async () => { reads++; return live; };
  assert.equal((await f.service.check(record.id)).state, 'awaiting_merge');
  assert.equal(reads, 0);
  const mergeSha = 'a'.repeat(40), commitSha = 'b'.repeat(40);
  f.cases.update(record.id, { release: { state: 'merged', actionDigest: evidence.digest, commitSha,
    pr: { number: 42, mergeSha, headSha: commitSha }, baseBranch: 'main' } });
  f.service.readArticle = async () => rolledBack;
  assert.equal((await f.service.check(record.id)).state, 'article_mismatch');
  assert.equal(f.journal.list('workflowRuns').length, 1);
  f.service.readArticle = async () => live;
  f.service.planning = { checks: { assertReady() { throw new Error('Pending required observation'); } } };
  assert.equal((await f.service.check(record.id)).state, 'awaiting_checks');
  assert.equal(f.journal.list('workflowRuns').length, 1);
  f.service.planning = undefined;
  f.reopen();
  f.service.readArticle = async () => live;
  const receipt = await f.service.check(record.id);
  assert.equal(receipt.state, 'published');
  assert.equal(receipt.merge, mergeSha);
  const id = receipt.socialRunId;
  const { run, attempt } = f.workflows.claim(id);
  const drafts = f.workflows.handoff(id, { expectedRevision: run.revision, attemptId: attempt.id,
    result: { status: 'completed', summary: 'Updated article', socialDrafts: [
      { channel: 'X', text: 'Read the correction ' + url }, { channel: 'LinkedIn', text: 'An update for teams ' + url }
    ] } });
  const approve = () => f.workflows.review(id, { choice: 'accept', expectedRevision: drafts.revision, actionDigest: drafts.reviewDigest });
  f.service.readArticle = async () => rolledBack;
  const after = await f.service.check(record.id);
  assert.equal(after.state, 'article_mismatch');
  assert.equal(after.socialRunId, id);
  assert.equal(after.history.at(-1).state, 'published');
  assert.throws(approve, { code: 'publication_changed' });
  f.service.readArticle = async () => ({ ...live, text: live.text + ' Changes after handoff.' });
  assert.equal((await f.service.check(record.id)).state, 'article_mismatch');
  assert.throws(approve, { code: 'publication_changed' });
  f.service.readArticle = async () => ({ ...live, sha256: 'changed-header-only' });
  assert.equal((await f.service.check(record.id)).socialRunId, id);
  f.service.planning = { checks: { assertReady() { throw new Error('Pending required observation'); } } };
  assert.throws(approve, /Pending required observation/);
  f.service.planning = undefined;
  assert.equal(approve().status, 'accepted');
  assert.equal(f.journal.list('workflowRuns').length, 2);
  assert.equal(f.journal.listOutbox().filter(item => item.type === 'workflow.start').length, 1);
});
