import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { DomainDirectory, loadDomainConfiguration, safeDomain } from '../lib/domains.mjs';
import { validateWorkflow } from '../lib/domain-workflows.mjs';
import { validateAgentDraft } from '../lib/agent-policy.mjs';
import { ExecutionCapacity } from '../lib/execution-capacity.mjs';
import { Conversations } from '../lib/conversations.mjs';
import { documentationModel } from '../lib/documentation-model.mjs';
import { Documentation } from '../lib/documentation.mjs';
import { Guide } from '../lib/guide.mjs';
import { Planning } from '../lib/planning.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Store } from '../lib/store.mjs';
import { archived, domainId, gapTitle, localModel, publicText, question, response, workspace } from './fixtures/documentation.mjs';
import { fixture as sandboxFixture, okay, provision } from './fixtures/sandbox-runtime.mjs';

const denied = error => error.status >= 400 && error.status < 500;
const read = (guide, source, domain = domainId) => guide.execute(domain, 'read', { versionId: source.versionId }, 'read-' + source.versionId);

async function services(t, host, configured) {
  const store = new PlatformStore(':memory:');
  const cases = new Store(':memory:');
  t.after(() => { store.close(); cases.close(); });
  const domains = new DomainDirectory({ store, configured: configured ?? await loadDomainConfiguration(host.configPath) });
  const planning = new Planning({ store, cases, domains });
  const guide = new Guide({ store, domains, cases, planning, capture: async () => assert.fail('Unexpected retrieval') });
  planning.guide = guide;
  return { store, domains, cases, planning, guide };
}

test('managed discovery is opt-in and follows committed documentation additions and removals without exposing private paths', async t => {
  const host = await workspace(t);
  const { domain, repo, configure, put, commit } = host;
  const other = { ...domain, id: 'unmanaged', documentation: undefined };
  const subset = { ...domain, id: 'subset', documentation: { repositories: [{ repositoryBindingId: 'primary', paths: ['README.md'] }] } };
  await configure([domain, other, subset]);
  const headings = Array.from({ length: 1000 }, (_, i) => '## Reference ' + i);
  await put('README.md', [publicText, ...headings, 'Contact: visitor@example.invalid', 'Corrections must cite the original notice.'].join('\n'));
  await put('docs/releases.md', 'Release notices are included in weekly summaries.');
  const imports = Array.from({ length: 500 }, (_, i) => 'import routine' + i + ' from "./helper";');
  await put('src/services/publish.ts', [...imports, 'api_key = synthetic-example-only', 'return publishApprovedNotice();'].join('\n'));
  await put('.github/workflows/check.yml', 'name: Verify notices');
  for (const path of ['private/notes.md', 'docs/.private/notes.md', 'docs/fixtures/article.md']) await put(path, 'Excluded passage.');
  await put('docs/config.md', 'api_key = synthetic-example-only');
  await put('docs/authors.md', 'Contact: visitor@example.invalid');
  await put('docs/derived.md', '@generated\nAutomatically derived material.');
  await symlink('../private/notes.md', join(repo, 'docs/alias.md'));
  const sha = commit();
  await put('docs/releases.md', 'Uncommitted content.');
  await put('docs/draft.md', 'Untracked content.');
  const { guide } = await services(t, host);
  await guide.discover(other.id);
  assert.deepEqual((await guide.snapshot(other.id)).sources, []);
  await guide.discover(subset.id);
  const scoped = await guide.snapshot(subset.id);
  assert.deepEqual((await read(guide, scoped.sources[0], subset.id)).version.files.map(f => f.path), ['README.md']);
  await guide.discover(domainId);
  const first = await guide.snapshot(domainId);
  assert.equal(first.sources.length, 1);
  const [source] = first.sources;
  assert.ok(source.managed);
  assert.equal(source.kind, 'repository');
  assert.ok(first.claims.length > 0 && first.claims.length < headings.length);
  const behavior = first.claims.find(claim => claim.text.includes('publishApprovedNotice'));
  assert.equal(behavior.citation.line, imports.length + 2);
  assert.equal(behavior.kind, 'implementation');
  assert.equal(first.claims.find(claim => claim.text.includes('Corrections must cite')).citation.line, headings.length + 3);
  assert.equal(source.status, 'partial');
  const { version } = await read(guide, source);
  assert.equal(version.version, sha);
  for (const path of ['README.md', 'docs/releases.md', 'src/services/publish.ts', '.github/workflows/check.yml']) {
    assert.ok(version.files.some(f => f.path === path), path);
    assert.ok(first.claims.some(c => c.citation.location.includes(path)), 'No passage from ' + path);
  }
  assert.doesNotMatch(JSON.stringify({ version, first }), /Excluded passage|synthetic-example-only|Uncommitted content|Untracked content|visitor@example|Automatically derived/);
  assert.ok(!JSON.stringify({ version, first }).includes(repo));
  await guide.discover(domainId);
  assert.equal((await guide.snapshot(domainId)).sources[0].versions.length, 1);
  await rm(join(repo, 'docs/releases.md'));
  await put('docs/rules.md', 'Each release needs a receipt.');
  const next = commit();
  await guide.discover(domainId);
  const latest = await guide.snapshot(domainId);
  assert.equal(latest.sources.length, 1);
  assert.equal(latest.sources[0].id, source.id);
  assert.equal(latest.sources[0].versions.length, 2);
  assert.ok(latest.claims.every(c => c.citation.version === next));
  assert.doesNotMatch(JSON.stringify(latest.claims), /weekly summaries/);
  assert.match(JSON.stringify(latest.claims), /Each release needs a receipt/);
});

test('pinned files and opt-in discovery can combine, flag partial coverage and revoke archived citations on scope change', async t => {
  const host = await workspace(t);
  const { domain } = host;
  const selected = domain.documentation.repositories[0];
  selected.paths = ['support/request.md', 'support/missing.md'];
  selected.discover = true;
  await host.configure([domain]);
  await host.put('support/request.md', 'Communications staff validate the audience.');
  host.commit();
  const servicesUnderTest = await services(t, host);
  const { domains, guide } = servicesUnderTest;
  await guide.discover(domainId);
  const { sources, claims } = await guide.snapshot(domainId);
  assert.equal(sources[0].status, 'partial');
  assert.ok(claims.some(claim => claim.citation.path === 'support/request.md'));
  assert.ok(claims.some(claim => claim.citation.path === 'README.md'));
  const prompts = [];
  const documentation = new Documentation({ ...servicesUnderTest, model: async request => { prompts.push(request.prompt); return localModel(request); } });
  const result = await documentation.maintain(domainId);
  assert.equal(result.state, 'ready');
  assert.equal(result.partial, true);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /incomplete coverage/i);
  assert.match(result.message, /partial|incomplete|limited/i);
  const config = domains.configured.get(domainId).documentation.repositories[0];
  config.paths = ['README.md'];
  config.discover = false;
  await assert.rejects(read(guide, sources[0]), denied);
  await guide.discover(domainId);
  const next = await guide.snapshot(domainId);
  assert.deepEqual(next.claims.map(item => item.citation.path), ['README.md']);
  assert.equal(documentation.snapshot(domainId).document, null);
});

test('managed work cites active workflow and lifecycle steps without draft instructions or out-of-Domain details', async t => {
  const host = await workspace(t);
  await host.configure([{ ...host.domain, documentation: { work: true } }]);
  const { guide, store } = await services(t, host);
  const hidden = 'Never include these operations.';
  const workflow = store.create('workflows', { domainId, status: 'active', name: 'Publish an article', activeRevisionId: 'current',
    draft: { name: hidden, steps: [] } });
  store.create('workflowRevisions', { domainId, workflowId: workflow.id, definition: { name: workflow.name, steps: [
    { id: 'write', name: 'Prepare illustrations', kind: 'agent', instructions: hidden },
    { id: 'verify', name: 'Inspect the public site', kind: 'owner-review' },
  ] } }, 'current');
  store.create('workflows', { domainId: 'other', name: hidden, activeRevisionId: 'other-revision' });
  store.create('lifecycles', { domainId, name: 'Editorial lifecycle', activeRevisionId: 'active', activeDefinition: {
    name: 'Editorial lifecycle', stages: [{ id: 'check', name: 'Approve visuals', dependsOn: [] },
      { id: 'publish', name: 'Confirm publication', dependsOn: ['check'] }] } });
  await guide.discover(domainId);
  const { sources, claims } = await guide.snapshot(domainId);
  assert.deepEqual(sources.map(item => item.kind), ['work']);
  const { version } = await read(guide, sources[0]);
  const current = version.files.find(item => item.path.startsWith('Workflow/'));
  assert.match(current.text, /Prepare illustrations/);
  assert.match(current.text, /Inspect the public site/);
  assert.match(version.files.find(item => item.path.startsWith('Lifecycle/')).text, /Confirm publication/);
  assert.ok(!JSON.stringify({ version, claims }).includes(hidden));
});

test('a disabled Domain exposes only its exact library allowlist and withholds local roots, symlinks and other actions', async t => {
  const host = await workspace(t);
  const { domain, library, configure, put } = host;
  await put('other.md', 'Excluded page.', library);
  await symlink('other.md', join(library, 'alias.md'));
  await symlink('.', join(library, 'link'));
  const documentation = { library: { root: library, paths: ['overview.md', 'alias.md', 'link/other.md'] } };
  await configure([{ ...domain, id: archived, enabled: false, documentation }]);
  const { store, domains, guide, cases, planning } = await services(t, host);
  cases.create({ domainId: archived, title: 'Private work metadata' }, 'archived-case');
  await guide.discover(archived);
  const visible = safeDomain(domains.get(archived));
  assert.equal(visible.guideEnabled, true);
  assert.equal(visible.enabled, false);
  const snapshot = await guide.snapshot(archived);
  assert.deepEqual(snapshot.sources.map(item => item.kind), ['library']);
  const [source] = snapshot.sources;
  assert.ok(source.managed);
  const { version } = await read(guide, source, archived);
  assert.deepEqual(version.files.map(item => item.path), ['overview.md']);
  assert.match(JSON.stringify(snapshot.claims), /Archived handbooks/);
  const persisted = store.db.prepare('SELECT payload FROM platform_records').all();
  const data = JSON.stringify({ visible, snapshot, version, persisted });
  assert.ok(!data.includes(host.root), 'Host path leaked');
  assert.doesNotMatch(data, /Excluded page|Private work metadata|sends approved notices/);
  const sourceRef = { sourceId: source.id, expectedRevision: source.revision };
  const claimIds = snapshot.claims.map(item => item.id);
  for (const [action, input] of [['add', { kind: 'work' }], ['remove', sourceRef], ['propose', { claimIds, text: 'Change guidance' }]]) {
    await assert.rejects(guide.execute(archived, action, input, 'blocked-' + action), denied);
  }
  const { idea } = await guide.execute(archived, 'idea', { title: 'Review archival guidance', claimIds }, 'library-idea');
  assert.deepEqual(idea.guideRefs, claimIds);
  assert.deepEqual(planning.snapshot(archived).outcomes, []);
  await rename(library, library + '-offline');
  await guide.discover(archived);
  const stale = await guide.snapshot(archived);
  assert.equal(stale.sources[0].status, 'stale');
  assert.ok(stale.claims.every(item => item.stale));
  domains.configured.get(archived).documentation = undefined;
  await assert.rejects(read(guide, source, archived), denied);
  assert.deepEqual(planning.snapshot(archived).ideas, []);
});

const file = text => ({ path: 'bulletin.md', contentBase64: Buffer.from(text).toString('base64') });
const upload = text => ({ kind: 'upload', name: 'Editorial policy', files: [file(text)] });
async function documented(t, { model = localModel, configured = true, seed = true } = {}) {
  const host = await workspace(t);
  const { domain } = host;
  if (!configured) delete domain.documentation.model;
  if (!seed) delete domain.documentation.repositories;
  await host.configure([domain, { id: archived, name: 'Other Domain' }]);
  const f = await services(t, host);
  const calls = [];
  const documentation = new Documentation({ ...f, model: async request => { calls.push(request); return model(request); } });
  let n = 0;
  const command = (action, input = {}, key = 'docs-command-' + ++n) => documentation.execute(domainId, action, input, key);
  const snapshot = () => documentation.snapshot(domainId);
  await f.guide.discover(domainId);
  const revise = async text => {
    await host.put('README.md', text);
    host.commit();
    await f.guide.discover(domainId);
  };
  return { ...f, documentation, command, snapshot, calls, revise };
}

test('generated architecture, sequence, steps and gaps carry current citations, and a reviewed gap only opens one Idea', async t => {
  const { guide, command, snapshot, calls, documentation, store, planning } = await documented(t);
  await guide.execute(archived, 'add', upload('Other Domain guidance.'), 'archive-policy');
  const { claims } = await guide.snapshot(domainId);
  const generate = () => command('generate', {}, 'manual-generate');
  const result = await generate();
  assert.equal(result.state, 'ready');
  assert.equal(result.document.engine, 'codex');
  const doc = result.document;
  assert.equal(doc.overview, publicText);
  assert.deepEqual(doc.overviewClaimIds, [claims[0].id]);
  assert.equal(doc.architecture.nodes.length, 2);
  assert.equal(doc.sequence.actors.length, 2);
  assert.equal(doc.sections[0].steps.length, 2);
  for (const element of [...doc.architecture.nodes, ...doc.architecture.edges, ...doc.sequence.messages, ...doc.sections, ...doc.gaps]) {
    assert.deepEqual(element.claimIds, doc.overviewClaimIds);
  }
  assert.equal(doc.gaps[0].title, gapTitle);
  assert.equal((await generate()).duplicate, true);
  await documentation.maintain(domainId);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].domainId, domainId);
  assert.equal(calls[0].kind, 'generate');
  assert.ok(calls[0].schema);
  assert.match(calls[0].prompt, /Trace public notices/);
  assert.match(calls[0].prompt, /sends approved notices/);
  assert.doesNotMatch(calls[0].prompt, /Other Domain guidance/);
  assert.deepEqual(planning.snapshot(domainId).ideas, []);
  const gap = { documentId: doc.id, gapId: doc.gaps[0].id };
  await assert.rejects(documentation.execute(archived, 'gap', gap, 'foreign-gap'), denied);
  await assert.rejects(command('gap', { ...gap, documentId: 'stale-document' }), denied);
  const create = () => command('gap', gap, 'reviewed-gap');
  const { ideaId } = await create();
  assert.equal((await create()).ideaId, ideaId);
  assert.equal(snapshot().document.gaps[0].ideaId, ideaId);
  const plan = planning.snapshot(domainId);
  assert.equal(plan.ideas.length, 1);
  assert.equal(plan.ideas[0].id, ideaId);
  assert.deepEqual(plan.ideas[0].guideRefs, doc.gaps[0].claimIds);
  assert.deepEqual(plan.outcomes, []);
  assert.deepEqual(store.listOutbox(), []);
});

test('questions retain cited turns until clear, deduplicate retries, and never redisclose withdrawn sources', async t => {
  const { command, calls, domains, snapshot } = await documented(t);
  await command('generate');
  const ask = () => command('ask', { question }, 'original-question');
  const first = await ask();
  assert.equal(first.messages.length, 1);
  assert.equal(first.messages[0].answer, response);
  assert.deepEqual(first.messages[0].claimIds, first.document.overviewClaimIds);
  assert.equal((await ask()).duplicate, true);
  assert.equal(calls.filter(item => item.kind === 'ask').length, 1);
  await assert.rejects(command('ask', { question: 'Button changed' }, 'original-question'), { status: 409 });
  await assert.rejects(command('ask', { question: ' ' }), denied);
  await assert.rejects(command('ask', { question: 'x'.repeat(1001) }), denied);
  const followup = await command('ask', { question: 'Who approves them?' });
  assert.equal(followup.messages.length, 2);
  assert.ok(calls.at(-1).prompt.includes(question));
  assert.ok(calls.at(-1).prompt.includes(response));
  const cleared = await command('clear');
  assert.deepEqual(cleared.messages, []);
  assert.equal(cleared.document.id, first.document.id);
  await command('ask', { question: 'Who is responsible?' });
  assert.ok(!calls.at(-1).prompt.includes(question));
  domains.configured.get(domainId).resources = [];
  const after = snapshot();
  assert.equal(after.state, 'empty');
  assert.equal(after.document, null);
  assert.deepEqual(after.messages, []);
  assert.doesNotMatch(JSON.stringify(after), /public bulletin|Who is responsible/);
  const count = calls.length;
  const replay = await ask();
  assert.equal(calls.length, count);
  assert.deepEqual(replay.messages, []);
  assert.equal(replay.document, null);
});

test('without usable input or model opt-in the documentation service does not call the model', async t => {
  const { guide, calls, documentation, snapshot } = await documented(t, { configured: false, seed: false });
  await documentation.maintain(domainId);
  assert.equal(snapshot().state, 'empty');
  assert.deepEqual(calls, []);
  await guide.execute(domainId, 'add', upload(publicText), 'local-evidence');
  await documentation.maintain(domainId);
  assert.equal(snapshot().document.engine, 'local');
  assert.ok(snapshot().document.architecture.edges.length > 0);
  assert.ok(snapshot().document.sequence.messages.length > 0);
  assert.deepEqual(calls, []);
});

test('model opt-in never authorizes forwarding private uploads or local-only questions', async t => {
  const { guide, command, calls, documentation } = await documented(t, { seed: false });
  await guide.execute(domainId, 'add', upload('A private note records who approves notices.'), 'manual-upload');
  await documentation.maintain(domainId);
  const result = await command('ask', { question: 'Who approves notices?', local: true });
  assert.equal(result.messages[0].engine, 'local');
  assert.deepEqual(calls, []);
});

test('model prompts exclude local guide passages, local turns, host paths and sensitive metadata in a mixed Domain', async t => {
  const { guide, command, calls, domains, revise } = await documented(t);
  const host = domains.configured.get(domainId);
  const root = host.resources[0].repositoryPath;
  host.documentation.focus = 'api_key = synthetic-focus-probe';
  await revise(publicText + '\nBuild in ' + root + '/workspace.\nContact editor@example.invalid for permissions.');
  await guide.execute(domainId, 'add', upload('A private rule requires three green stamps.'), 'manual-only');
  const local = await command('ask', { question: 'How many green stamps?', local: true });
  assert.match(local.messages[0].answer, /green stamps/);
  assert.deepEqual(calls, []);
  await command('generate');
  await command('ask', { question });
  assert.equal(calls.length, 2);
  for (const { prompt } of calls) {
    assert.ok(prompt.includes(publicText));
    assert.ok(!prompt.includes(root));
    assert.doesNotMatch(prompt, /green stamps|private rule|synthetic-focus-probe|editor@example/);
  }
});

test('a provider outage or invented evidence yields a cited local fallback, and an explicit retry can recover', async t => {
  let attempt = 0;
  const { command, calls, documentation, store } = await documented(t, { model: async request => {
    const doc = localModel(request);
    if (++attempt === 1) throw Error('Sensitive provider failure details');
    if (attempt === 2) return { ...doc, overview: 'Unsubstantiated model content', refs: [99999] };
    if (attempt === 3) doc.sequence.messages[0].to = 'unknown-participant';
    return doc;
  } });
  await documentation.maintain(domainId);
  const fallback = documentation.snapshot(domainId);
  assert.equal(fallback.state, 'fallback');
  assert.equal(fallback.document.engine, 'local');
  await documentation.maintain(domainId);
  assert.equal(calls.length, 1, 'automatic retries must respect backoff');
  const invalid = await command('generate');
  assert.equal(invalid.state, 'fallback');
  assert.equal(invalid.document.engine, 'local');
  assert.ok(invalid.document.overviewClaimIds.length);
  const brokenDiagram = await command('generate');
  assert.equal(brokenDiagram.state, 'fallback');
  assert.doesNotMatch(JSON.stringify(brokenDiagram), /unknown-participant/);
  const recovered = await command('generate');
  assert.equal(recovered.state, 'ready');
  assert.equal(recovered.document.engine, 'codex');
  const persisted = store.db.prepare('SELECT payload FROM platform_records').all();
  assert.doesNotMatch(JSON.stringify({ fallback, invalid, persisted }), /Sensitive provider failure|Unsubstantiated model content/);
});

test('new evidence hides the old guide immediately and rejects a generation finishing against stale inputs', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { revise, command, snapshot, documentation } = await documented(t, { model: async request => {
    if (request.kind === 'generate' && request.prompt.includes('Second version')) {
      started.resolve();
      await release.promise;
      return { ...localModel(request), title: 'Obsolete result' };
    }
    return localModel(request);
  } });
  const first = await command('generate');
  await command('ask', { question });
  await revise('Second version of the notices.');
  assert.equal(snapshot().state, 'stale');
  assert.deepEqual(snapshot().messages, []);
  assert.equal(snapshot().document, null);
  const pending = command('generate');
  await started.promise;
  assert.equal(snapshot().state, 'generating');
  await revise('Third version of the notices.');
  release.resolve();
  await assert.rejects(pending, { status: 409 });
  await documentation.maintain(domainId);
  const current = snapshot();
  assert.notEqual(current.inputDigest, first.inputDigest);
  assert.notEqual(current.document.id, first.document.id);
  assert.notEqual(current.document.title, 'Obsolete result');
  assert.ok(!JSON.stringify(current).includes(first.document.overviewClaimIds[0]));
});

test('clearing a conversation cancels an outstanding answer instead of repopulating the exchange', async t => {
  const started = Promise.withResolvers(), release = Promise.withResolvers();
  const { command, snapshot } = await documented(t, { model: async request => {
    if (request.kind === 'ask') {
      started.resolve();
      await release.promise;
    }
    return localModel(request);
  } });
  await command('generate');
  const pending = command('ask', { question });
  await started.promise;
  await command('clear');
  release.resolve();
  await assert.rejects(pending, { status: 409 });
  assert.deepEqual(snapshot().messages, []);
});

const draft = { domainId, name: 'Documentation reviewer', purpose: 'Prepare a cited handbook.', guideOnly: true,
  roleTemplateId: 'researcher', provider: 'codex', runtime: 'docker-microvm',
  capabilities: ['context.read', 'artifact.write'], allowedOutputs: ['research-note'] };

test('only the isolated guide role may operate in a disabled Domain with an enabled library', () => {
  const domain = { id: domainId, enabled: false, guideEnabled: true };
  const validate = (input, config = domain) => validateAgentDraft(input, { domain: config });
  const granted = validate(draft);
  assert.equal(granted.guideOnly, true);
  assert.deepEqual(granted.capabilities, draft.capabilities);
  const agent = { ...granted, id: 'guide-reviewer', state: 'active' };
  const flow = { domainId, name: 'External workflow', objective: 'Research a proposal.', steps: [
    { id: 'research', name: 'Propose', agentId: agent.id, capabilities: draft.capabilities },
    { id: 'review', name: 'Review', kind: 'owner-review' },
  ] };
  const check = validateWorkflow(flow, { domain: { ...domain, enabled: true }, agents: [agent] });
  assert.equal(check.valid, false);
  assert.deepEqual(check.errors.map(error => error.code), ['guide_only']);
  assert.throws(() => validate(draft, { ...domain, guideEnabled: false }), denied);
  for (const patch of [
    { guideOnly: false }, { runtime: 'local' }, { runtime: 'docker-cloud' }, { provider: 'claude' },
    { roleTemplateId: 'developer' }, { capabilities: [...draft.capabilities, 'web.read'] },
    { allowedOutputs: ['research-note', 'patch'] },
  ]) assert.throws(() => validate({ ...draft, ...patch }), denied);
});

async function isolatedModel(t, execute) {
  const host = await workspace(t);
  const domain = { ...host.domain, enabled: true };
  const { store, domains } = await services(t, null, [domain]);
  const capacity = new ExecutionCapacity(store);
  const runtime = { artifactRoot: join(host.root, 'artifacts'), execute };
  const model = documentationModel({ store, domains, runtime, capacity, dataDir: host.root });
  const agent = { ...validateAgentDraft(draft, { domain }), state: 'active' };
  const request = { domainId, kind: 'ask', prompt: question, schema: { type: 'object' } };
  const slot = () => store.get('workflowSlots', 'global');
  return { store, domains, agent, capacity, runtime, request, slot, invoke: () => model(request) };
}

test('the model adapter admits exactly one active scoped Agent and shares the normal execution capacity', async t => {
  const calls = [];
  const { store, domains, agent, capacity, runtime, request, slot, invoke } = await isolatedModel(t, async (actor, run) => {
    calls.push({ actor, run, files: await readdir(run.contextPath), schema: JSON.parse(await readFile(join(run.contextPath, 'schema.json'), 'utf8')) });
    await writeFile(join(run.outputPath, 'response.json'), JSON.stringify(localModel(request)));
    return { code: 0, executionStopped: true };
  });
  const create = fields => store.create('agents', { ...agent, ...fields });
  const inactive = create({ state: 'draft' });
  create({ domainId: 'foreign' });
  create({ capabilities: [...draft.capabilities, 'web.read'] });
  await assert.rejects(invoke(), denied);
  const valid = store.put('agents', { ...inactive, state: 'active' }, inactive.revision);
  const unrelated = capacity.acquire({ id: 'existing-run' });
  await assert.rejects(invoke(), denied);
  assert.equal(slot().attemptId, unrelated.attemptId);
  capacity.release(unrelated);
  assert.equal(calls.length, 0);
  assert.deepEqual(await invoke(), localModel(request));
  assert.equal(slot().status, 'idle');
  assert.equal(calls[0].actor.id, valid.id);
  assert.deepEqual(calls[0].files, ['schema.json']);
  assert.deepEqual(calls[0].schema, request.schema);
  assert.deepEqual(calls[0].run.executionCapabilities, draft.capabilities);
  assert.equal(calls[0].run.prompt, question);
  assert.equal(calls[0].run.workspacePath, undefined);
  assert.deepEqual(await readdir(runtime.artifactRoot), []);
  domains.configured.get(domainId).documentation.model = 'local';
  await assert.rejects(invoke(), denied);
  domains.configured.get(domainId).documentation.model = 'codex';
  create({});
  await assert.rejects(invoke(), denied);
  assert.equal(calls.length, 1);
});

test('the model adapter quarantines the execution slot and ignores output when shutdown is uncertain', async t => {
  let invoked = 0;
  const { store, agent, invoke, runtime, slot } = await isolatedModel(t, async (_actor, run) => {
    invoked++;
    await writeFile(join(run.outputPath, 'response.json'), JSON.stringify({ answer: 'Not confirmed.' }));
    return { code: 0, executionStopped: false };
  });
  store.create('agents', agent);
  await assert.rejects(invoke(), denied);
  assert.equal(slot().status, 'reconciliation_required');
  assert.equal((await readdir(runtime.artifactRoot)).length, 1);
  await assert.rejects(invoke(), denied);
  assert.equal(invoked, 1);
});

test('a lost runtime transport cannot confirm shutdown or release capacity to another Agent', async t => {
  const { store, agent, invoke, slot } = await isolatedModel(t, async () => {
    throw new Error('Unconfirmed runtime transport failure');
  });
  store.create('agents', agent);
  await assert.rejects(invoke(), { code: 'guide_model_unavailable' });
  assert.equal(slot().status, 'reconciliation_required');
});

test('a Guide interrupted before its first runtime call retires only that reservation on restart', async t => {
  const { store, agent, invoke, slot } = await isolatedModel(t, () => assert.fail('No dispatch after recovery'));
  store.create('agents', agent);
  const lost = invoke();
  const old = slot();
  assert.equal(store.get('chatAttempts', old.attemptId).state, 'reserved');
  assert.equal(store.list('environments').length, 0);
  const reopened = new ExecutionCapacity(store);
  const replacement = reopened.acquire({ id: 'case-next', domainId: 'independent' });
  assert.ok(replacement.generation > old.generation);
  await assert.rejects(lost, { code: 'stale_worker' });
  assert.deepEqual(slot(), replacement);
  assert.equal(store.get('chatAttempts', old.attemptId).state, 'unused');
  reopened.recordLaunch(replacement);
  const legacy = new ExecutionCapacity(store);
  assert.equal(legacy.occupied()[0].status, 'reconciliation_required');
  assert.equal(legacy.queueInfo().canCheck, false);
});

test('a mismatched generation or conflicting environment never proves a chat was unused', t => {
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  const capacity = new ExecutionCapacity(store);
  capacity.configure({ limit: 2, providerLimit: 2, paused: false, expectedRevision: capacity.policy().revision });
  const first = capacity.reserveChat({ domainId });
  const second = capacity.reserveChat({ domainId: 'other' });
  const chat = store.get('chatAttempts', first.attemptId);
  store.put('chatAttempts', { ...chat, generation: first.generation + 1 }, chat.revision);
  store.create('environments', { runId: second.runId, kind: 'attempt', state: 'running', createStarted: true });
  const reopened = new ExecutionCapacity(store);
  assert.equal(reopened.occupied().length, 2);
  assert.ok(reopened.snapshot().reservations.every(s => s.status === 'reconciliation_required' && !s.canCheck));
});

for (const stage of ['planned', 'creating', 'stopped']) test('restart at the Docker boundary when the Guide sandbox is ' + stage, async t => {
  const { runtime, store, dataDir, calls } = await sandboxFixture(t);
  const domain = { id: domainId, name: 'Public bulletin', enabled: true, documentation: { model: 'codex' }, resources: [] };
  const domains = new DomainDirectory({ store, configured: [domain] });
  const agent = store.create('agents', { ...validateAgentDraft(draft, { domain }), state: 'active' });
  await provision({ runtime, agent });
  calls.length = 0;
  const capacity = new ExecutionCapacity(store);
  const model = documentationModel({ store, domains, runtime, capacity, dataDir });
  const simulate = runtime.commandRun.bind(runtime);
  const stop = runtime.stop.bind(runtime);
  let reopened;
  runtime.commandRun = async (args, options) => {
    const attempt = store.list('environments').find(row => row.kind === 'attempt');
    if (stage === 'planned' && attempt && args[0] === 'ls') reopened = new ExecutionCapacity(store);
    if (stage === 'creating' && args[0] === 'create') {
      reopened = new ExecutionCapacity(store);
      throw new Error('Lost create response');
    }
    return simulate(args, options);
  };
  runtime.stop = async id => {
    const result = await stop(id);
    if (stage === 'stopped') reopened = new ExecutionCapacity(store);
    return result;
  };
  await assert.rejects(model({ domainId, kind: 'ask', prompt: question, schema: { type: 'object' } }), { code: 'stale_worker' });
  assert.equal(reopened.occupied().length, stage === 'creating' ? 1 : 0);
  assert.equal(calls.filter(({ args }) => args[0] === 'exec' && args.includes('codex')).length, stage === 'stopped' ? 1 : 0);
  if (stage === 'planned') assert.ok(!calls.some(({ args }) => args[0] === 'create'));
  if (stage === 'creating') assert.equal(reopened.occupied()[0].status, 'reconciliation_required');
});

test('specialist chat binds one Attempt through dispatch and requires the original stopped Docker identity after restart', async t => {
  const { runtime, store, dataDir, resources, calls } = await sandboxFixture(t);
  const domain = { id: domainId, name: 'Public bulletin', enabled: true, resources: [] };
  const domains = new DomainDirectory({ store, configured: [domain] });
  const agent = store.create('agents', { ...validateAgentDraft({ ...draft, guideOnly: false }, { domain }), state: 'active' });
  const parent = await provision({ runtime, agent });
  const simulate = runtime.commandRun.bind(runtime);
  runtime.commandRun = async (args, options) => args[0] === 'stop' ? { code: 1 } : simulate(args, options);
  const capacity = new ExecutionCapacity(store);
  const model = documentationModel({ store, domains, runtime, capacity, dataDir });
  const conversations = new Conversations({ store, domains, capacity, model });
  const thread = conversations.execute(domainId, 'send', { agentId: agent.id, skillId: 'investigate', message: question }, 'specialist-check');
  await conversations.pending.get(thread.id);
  const attempt = store.list('environments').find(row => row.kind === 'attempt');
  assert.equal(attempt.attemptId, thread.turns[0].attemptId);
  assert.equal(store.list('chatAttempts').length, 1);
  assert.equal(store.get('chatAttempts', attempt.attemptId).state, 'dispatched');
  assert.equal(calls.filter(({ args }) => args[0] === 'exec' && args.includes('codex')).length, 1);
  const recovered = new ExecutionCapacity(store);
  const slot = recovered.snapshot().reservations[0];
  assert.equal(slot.canCheck, true);
  assert.match(slot.reason, /model may have run/);
  const vm = resources.get(attempt.name);
  for (const observed of [vm, { ...vm, name: parent.name, state: 'stopped' },
    { ...vm, name: attempt.name, id: 'different', state: 'stopped' }]) {
    runtime.commandRun = async () => okay(observed);
    await recovered.checkWorkers(runtime);
    assert.equal(recovered.occupied()[0].attemptId, attempt.attemptId);
  }
  runtime.commandRun = async () => okay({ ...vm, name: attempt.name, state: 'stopped' });
  await recovered.checkWorkers(runtime);
  assert.equal(recovered.occupied().length, 0);
  assert.equal(store.get('environments', attempt.id).observedState, 'stopped');
  assert.deepEqual(store.get('environments', parent.id), parent);
  const restarted = new Conversations({ store, domains, capacity: recovered, model });
  restarted.recover();
  assert.match(restarted.view(domainId, thread.id).turns[0].error, /retry/);
  assert.equal(store.list('chatAttempts').length, 1);
});

test('a confirmed runtime exit frees capacity but a revoked Agent cannot contribute a result', async t => {
  const { store, agent, invoke, slot } = await isolatedModel(t, async (actor, run) => {
    await writeFile(join(run.outputPath, 'response.json'), JSON.stringify({ answer: 'Revoked result.' }));
    store.put('agents', { ...actor, state: 'disabled' }, actor.revision);
    return { code: 0, executionStopped: true };
  });
  store.create('agents', agent);
  await assert.rejects(invoke(), { code: 'guide_model_unavailable' });
  assert.equal(slot().status, 'idle');
});

for (const specialist of [false, true]) test('successive ' + (specialist ? 'specialist' : 'guide') + ' requests dispose only their fresh attempts, preserving the approved provisioning environment', async t => {
  const expected = localModel({ kind: 'ask' });
  const { runtime, store, dataDir, resources, calls } = await sandboxFixture(t, {
    onDispatch: async (_vm, args) => writeFile(join(args[3], 'response.json'), JSON.stringify(expected)),
  });
  const domain = { id: domainId, name: 'Public bulletin', enabled: true, documentation: { model: 'codex' }, resources: [] };
  const domains = new DomainDirectory({ store, configured: [domain] });
  const agent = store.create('agents', { ...validateAgentDraft({ ...draft, guideOnly: !specialist }, { domain }), state: 'active' });
  const simulate = runtime.commandRun.bind(runtime);
  const removed = [];
  runtime.commandRun = async (args, options) => {
    if (args[0] === 'inspect' && resources.has(args[1])) return okay({ ...resources.get(args[1]), name: args[1] });
    if (args[0] === 'rm') {
      removed.push(args[2]);
      resources.delete(args[2]);
      return okay('');
    }
    return simulate(args, options);
  };
  const provisioned = await provision({ runtime, agent });
  const model = documentationModel({ store, domains, runtime, capacity: new ExecutionCapacity(store), dataDir });
  for (const prompt of [question, 'What happens next?']) {
    assert.deepEqual(await model({ domainId, ...(specialist && { specialist: agent.id }), kind: 'ask', prompt, schema: { type: 'object' } }), expected);
    assert.deepEqual([...resources.keys()], [provisioned.name]);
  }
  const attempts = store.list('environments').filter(item => item.kind === 'attempt');
  assert.equal(attempts.length, 2);
  assert.ok(attempts.every(item => item.discardedAt && item.state === 'stopped'));
  assert.deepEqual(removed, attempts.map(item => item.name));
  assert.deepEqual(store.get('environments', provisioned.id), provisioned);
  for (const { args } of calls.filter(call => call.args.includes('codex') && call.args[0] === 'exec')) {
    assert.equal(args[args.indexOf('--sandbox') + 1], 'read-only');
    assert.equal(args[args.indexOf('--output-schema') + 1], '/workspace/context/schema.json');
    assert.equal(args[args.indexOf('--output-last-message') + 1], 'response.json');
    assert.ok(args.includes('--ephemeral'));
  }
});

async function stoppedGuideAttempt(t) {
  const { runtime, store, contextPath, outputPath } = await sandboxFixture(t);
  const domain = store.create('domains', { name: 'Public bulletin', enabled: true }, domainId);
  const agent = store.create('agents', {
    ...validateAgentDraft(draft, { domain }), state: 'active', environmentId: 'provisioning-resource',
  });
  const owned = { agentId: agent.id, domainId, provider: agent.provider, runtime: agent.runtime,
    createStarted: true, resourceObserved: true, state: 'stopped', observedState: 'stopped' };
  const provisioned = store.create('environments', {
    ...owned, kind: 'agent', name: runtime.resourceName(agent, agent.environmentId),
  }, agent.environmentId);
  const id = '7b26cb98-83bd-4dfa-8831-c651a3f0299e';
  const attempt = store.create('environments', {
    ...owned, kind: 'attempt', name: runtime.resourceName(agent, id), parentEnvironmentId: provisioned.id,
    runId: 'guide-generate-' + id, attemptId: id, contextPath, outputPath, executionCapabilities: agent.capabilities,
  }, id);
  const dockerId = 'c5ed76a2-42f3-466e-a570-7592d73178c2';
  const metadata = { id: dockerId, name: attempt.name, state: 'stopped', runtime_mounts: [], mcp_mode: 'static', mcp_servers: [],
    host_mounts: [{ host_path: outputPath, container_target: outputPath, read_only: false },
      { host_path: contextPath, container_target: '/workspace/context', read_only: true }] };
  const calls = [];
  const stub = (inspection = metadata, removal = okay('')) => {
    runtime.commandRun = async args => {
      calls.push(args);
      if (args[0] === 'inspect') return okay(inspection);
      if (args[0] === 'rm') return removal;
      assert.fail('Unexpected runtime operation: ' + args[0]);
    };
  };
  stub();
  const discard = () => runtime.discardGuideAttempt(attempt.id, dockerId);
  return { runtime, store, agent, provisioned, attempt, dockerId, metadata, calls, stub, discard };
}

test('guide cleanup records a successful disposal only after verifying the stopped attempt and its exact mounts', async t => {
  const { store, attempt, provisioned, calls, discard } = await stoppedGuideAttempt(t);
  assert.equal(await discard(), true);
  assert.deepEqual(calls, [['inspect', attempt.name, '--json'], ['rm', '--force', attempt.name]]);
  assert.ok(store.get('environments', attempt.id).discardedAt);
  assert.deepEqual(store.get('environments', provisioned.id), provisioned);
  await discard();
  assert.equal(calls.filter(args => args[0] === 'rm').length, 1);
});

test('guide cleanup refuses provisioning, changed identity, uncertain stop, additional storage and foreign authority', async t => {
  const { runtime, store, agent, provisioned, attempt, dockerId, metadata, calls, stub, discard } = await stoppedGuideAttempt(t);
  assert.equal(await runtime.discardGuideAttempt(provisioned.id, dockerId), false);
  assert.equal(await runtime.discardGuideAttempt('missing', dockerId), false);
  for (const id of ['', null, 123, 'different-id']) assert.equal(await runtime.discardGuideAttempt(attempt.id, id), false);
  const [output, context] = metadata.host_mounts;
  for (const patch of [
    { state: 'running' }, { state: 'unknown' }, { state: undefined }, { id: 'different-id' }, { name: provisioned.name }, { name: undefined },
    { host_mounts: undefined }, { host_mounts: [context] }, { host_mounts: [context, output, output] },
    { host_mounts: [output, { ...context, host_path: output.host_path }] },
    { host_mounts: [output, { ...context, read_only: false }] },
    { host_mounts: [context, { ...output, container_target: '/different' }] },
    { runtime_mounts: [{ target: '/unapproved' }] }, { runtime_mounts: undefined },
  ]) {
    stub({ ...metadata, ...patch });
    assert.equal(await discard(), false, JSON.stringify(patch));
  }
  for (const invalid of ['unreadable inspection', [metadata, metadata]]) {
    stub(invalid);
    assert.equal(await discard(), false);
  }
  stub();
  const other = store.put('agents', { ...agent, domainId: 'foreign' }, agent.revision);
  assert.equal(await discard(), false);
  store.put('agents', { ...other, domainId, guideOnly: false }, other.revision);
  assert.equal(await discard(), false);
  assert.ok(calls.every(args => args[0] === 'inspect'));
  assert.ok(!store.get('environments', attempt.id).discardedAt);
  assert.deepEqual(store.get('environments', provisioned.id), provisioned);
});

test('guide cleanup cannot mark an unconfirmed removal as discarded', async t => {
  const { store, attempt, calls, stub, metadata, discard } = await stoppedGuideAttempt(t);
  stub(metadata, { code: 1, stdout: '', stderr: 'Unavailable.' });
  assert.equal(await discard(), false);
  assert.equal(calls.filter(args => args[0] === 'rm').length, 1);
  assert.ok(!store.get('environments', attempt.id).discardedAt);
});

test('HTTP guide refresh follows HEAD, gates local session writes and persists the current conversation and gap across restart', async t => {
  const { createHomeLab } = await import('../examples/home-lab/server.mjs');
  const host = await workspace(t);
  const calls = [];
  let server, token, seq = 0;
  const start = async () => {
    server = await host.start(createHomeLab, async request => { calls.push(request); return localModel(request); });
    token = (await (await fetch(server.url + '/api/session')).json()).token;
  };
  const request = async (action = '', input, { key = 'documentation-http-' + ++seq, auth = true, origin } = {}) => {
    const url = server.url + '/api/domains/' + domainId + '/documentation' + (action ? '/' + action : '');
    const response = await fetch(url, {
      method: input ? 'POST' : 'GET',
      headers: { ...(auth && { Authorization: 'Bearer ' + token }), ...(origin && { Origin: origin }),
        ...(input && { 'Content-Type': 'application/json' }), ...(input && key && { 'Idempotency-Key': key }) },
      body: input ? JSON.stringify(input) : undefined,
    });
    return { status: response.status, data: await response.json() };
  };
  const ok = async (...args) => {
    const { status, data } = await request(...args);
    assert.equal(status, 200, JSON.stringify(data.error));
    assert.ok(!JSON.stringify(data).includes(host.root));
    return data;
  };
  await start();
  assert.equal((await request('', undefined, { auth: false })).status, 401);
  assert.equal((await request('generate', {}, { auth: false })).status, 401);
  assert.equal((await request('generate', {}, { origin: 'https://other.invalid' })).status, 403);
  assert.equal((await request('generate', {}, { key: null })).status, 400);
  assert.equal((await request('generate', { domainId: 'other' })).status, 400);
  const initial = await ok();
  assert.equal(initial.state, 'ready');
  assert.equal(initial.document.title, localModel({ kind: 'generate' }).title);
  const ask = () => ok('ask', { question }, { key: 'http-question' });
  assert.equal((await ask()).messages[0].answer, response);
  const gap = { documentId: initial.document.id, gapId: initial.document.gaps[0].id };
  const { ideaId } = await ok('gap', gap, { key: 'http-gap' });
  assert.ok(ideaId);
  const count = calls.length;
  await start();
  const restored = await ok();
  assert.equal(restored.document.id, initial.document.id);
  assert.equal(restored.document.gaps[0].ideaId, ideaId);
  assert.equal(restored.messages.length, 1);
  assert.equal((await ask()).duplicate, true);
  assert.equal(calls.length, count);
  assert.deepEqual((await ok('clear', {})).messages, []);
  await host.put('README.md', 'Notices now require a current approval receipt.');
  host.commit();
  const refreshed = await ok('generate', {});
  assert.notEqual(refreshed.document.id, initial.document.id);
  assert.notEqual(refreshed.inputDigest, initial.inputDigest);
  assert.ok(refreshed.version > initial.version);
  assert.match(calls.at(-1).prompt, /current approval receipt/);
  assert.equal((await request('gap', gap, { key: 'http-gap' })).status, 409);
  assert.equal(server.planning.snapshot(domainId).ideas.length, 1);
  assert.deepEqual(server.platformStore.listOutbox(), []);
});

test('a failed specialist chat start frees the slot only after Docker confirms absence', async t => {
  const { slot, env } = await missingGuideSandbox(t, true, true);
  assert.equal(env.discussion, true);
  assert.equal(env.observedState, 'absent');
  assert.equal(slot().status, 'idle');
});

async function missingGuideSandbox(t, missing = true, specialist = false) {
  const { runtime, store, dataDir, calls } = await sandboxFixture(t);
  const domain = { id: domainId, name: 'Public bulletin', enabled: true, documentation: { model: 'codex' }, resources: [] };
  const domains = new DomainDirectory({ store, configured: [domain] });
  const agent = store.create('agents', { ...validateAgentDraft({ ...draft, guideOnly: !specialist }, { domain }), state: 'active' });
  const parent = await provision({ runtime, agent });
  const capacity = new ExecutionCapacity(store);
  const model = documentationModel({ store, domains, runtime, capacity, dataDir });
  const simulate = runtime.commandRun.bind(runtime);
  const inventory = [{ name: parent.name, id: 'existing', status: 'stopped' }];
  const denied = { code: 1, stderr: 'mount denied', stdout: '' };
  let created;
  const absent = () => ({ ...denied, stderr: "error: sandbox '" + created + "' not found\n  try: sbx ls" });
  runtime.commandRun = async (args, options) => {
    if (args[0] === 'create') {
      created = args[args.indexOf('--name') + 1];
      return denied;
    }
    if (args[0] === 'stop') return denied;
    if (args[0] === 'inspect' && args[1] === created) return missing ? absent() : denied;
    if (args[0] === 'ls' && args[1] === '--json') return okay(inventory);
    return simulate(args, options);
  };
  await assert.rejects(model({ domainId, ...(specialist && { specialist: agent.id }), kind: specialist ? 'ask' : 'generate', prompt: question, schema: { type: 'object' } }), { code: 'guide_model_unavailable' });
  const env = store.list('environments').find(row => row.kind === 'attempt');
  assert.equal(env.name, created);
  return { runtime, store, capacity, env, calls, parent, inventory, absent, slot: () => store.get('workflowSlots', 'global') };
}

test('failed Guide creation frees the slot only after Docker confirms the sandbox is absent', async t => {
  const { slot, capacity, store, env, parent, calls } = await missingGuideSandbox(t);
  assert.equal(slot().status, 'idle');
  assert.equal(env.state, 'stopped');
  assert.equal(env.observedState, 'absent');
  assert.ok(env.confirmedAbsentAt);
  assert.deepEqual(store.get('environments', parent.id), parent);
  assert.ok(!calls.some(call => call.args[0] === 'exec' && call.args.includes('codex')));
  assert.ok(capacity.acquire({ id: 'queued-developer' }));
});

test('missing Docker, incomplete inventory, a matching VM and provider uncertainty keep new work blocked', async t => {
  const { slot, capacity, runtime, env, inventory, absent, store } = await missingGuideSandbox(t, false);
  assert.equal(slot().status, 'reconciliation_required');
  assert.equal(capacity.queueInfo().canCheck, true);
  assert.equal(capacity.acquire({ id: 'queued-developer' }), null);
  const revision = slot().revision;
  for (const result of [[], [{}], 'unreadable', [...inventory, { name: env.name, id: 'vm', status: 'running' }]]) {
    runtime.commandRun = async args => args[0] === 'inspect' ? absent() : okay(result);
    assert.equal(await capacity.checkGuide(runtime, revision), false);
    assert.equal(slot().revision, revision);
  }
  runtime.commandRun = async () => { throw new Error('daemon unavailable'); };
  assert.equal(await capacity.checkGuide(runtime, revision), false);
  runtime.commandRun = async args => args[0] === 'inspect' ? absent() : okay(inventory);
  store.put('environments', { ...env, resourceObserved: true, providerSessionId: null }, env.revision);
  assert.equal(await capacity.checkGuide(runtime, revision), false);
  assert.equal(slot().status, 'reconciliation_required');
});

test('a late sandbox result cannot clear a different reservation or resurrect an old attempt', async t => {
  const { slot, capacity, runtime, env, store } = await missingGuideSandbox(t, false);
  const prior = slot();
  runtime.guideSandboxAbsent = async () => {
    capacity.release(prior);
    capacity.acquire({ id: 'another-owner' });
    return true;
  };
  await assert.rejects(capacity.checkGuide(runtime, prior.revision), { code: 'stale_worker' });
  assert.equal(slot().runId, 'another-owner');
  assert.equal(slot().status, 'claimed');
  assert.deepEqual(store.get('environments', env.id), env);
  await assert.rejects(capacity.checkGuide(runtime, prior.revision), { code: 'stale_worker' });
});

test('Workers checks both Domains on startup and exposes a guarded check without any queued Cases', async t => {
  const { createHomeLab } = await import('../examples/home-lab/server.mjs');
  const host = await workspace(t);
  const start = () => host.start(options => createHomeLab({ ...options, agentRuntime: {
    guideSandboxAbsent: async attempt => { checked.push(attempt.name); return confirmed.has(attempt.domainId); }
  } }));
  const checked = [], confirmed = new Set(['other']);
  const { capacity, platformStore: store } = await start();
  capacity.configure({ limit: 2, providerLimit: 2, paused: false, expectedRevision: capacity.policy().revision });
  for (const id of [domainId, 'other']) {
    const agent = store.create('agents', { domainId: id, guideOnly: true, name: 'Documentation', state: 'active' });
    const binding = { runtime: 'docker-microvm', domainId: id, agentId: agent.id };
    const parent = store.create('environments', { ...binding, kind: 'agent', name: 'guide-base-' + id, resourceObserved: true });
    const runId = 'guide-generate-' + id;
    const attemptId = 'attempt-' + id;
    store.create('environments', { ...binding, kind: 'attempt', parentEnvironmentId: parent.id, runId,
      name: 'sandbox-' + attemptId.slice(0, 10), createStarted: true, state: 'unknown',
      contextPath: '/private-context', outputPath: '/private-output' }, attemptId);
    assert.ok(capacity.acquire({ id: runId, domainId: id }));
  }
  const app = await start();
  assert.equal(checked.length, 2);
  assert.equal(app.capacity.occupied().length, 1);
  const { token } = await (await fetch(app.url + '/api/session')).json();
  const request = async (path, body) => fetch(app.url + '/api/' + path, { method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': crypto.randomUUID() },
    body: body && JSON.stringify(body) });
  const bootstrap = async () => (await request('bootstrap')).json();
  const chat = 'domains/' + domainId + '/conversations/';
  const waiting = await (await request(chat + 'send', { message: 'A private saved question', skillId: 'wayfinder' })).json();
  assert.equal(waiting.turns[0].state, 'queued');
  const { workers, cases } = await bootstrap();
  assert.equal(cases.length, 0);
  assert.equal(workers.queuedQuestions[0].id, waiting.id);
  assert.doesNotMatch(JSON.stringify(workers), /private-context|private-output|private saved question/);
  const [reservation] = workers.reservations;
  assert.equal(reservation.canCheck, true);
  assert.match(reservation.reason, /Guide sandbox/);
  const cancel = await request(chat + 'cancel', { id: waiting.id, expectedRevision: waiting.revision });
  assert.equal((await cancel.json()).turns[0].state, 'cancelled');
  const check = () => request('capacity/check-guide', { slotId: reservation.id, revision: reservation.revision });
  assert.equal((await check()).status, 409);
  confirmed.add(domainId);
  assert.equal((await check()).status, 200);
  assert.equal((await check()).status, 409);
  assert.equal((await bootstrap()).workers.reservations.length, 0);
});
