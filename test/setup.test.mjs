import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DomainDirectory } from '../lib/domains.mjs';
import { Store } from '../lib/store.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { DomainAPI } from '../lib/domain-api.mjs';
import { TeamTools } from '../lib/team-tools.mjs';
import { createSkill } from '../lib/skills.mjs';
import { installJob, jobLibrary, reviewJob, parseJobTemplate } from '../lib/setup-jobs.mjs';
import { workTypes } from '../lib/job-starters.mjs';
import { checkWorkspace, handleSetup, previewSetup, setupCommand, setupPractice } from '../lib/setup.mjs';
import { inferLabels } from '../examples/home-lab/public/setup.js';

const start = { name: 'Field guide', question: 'Why is production stale?', metadata: 'Web' };
function setup(t, configured = [], tools = []) {
  const store = new PlatformStore(':memory:');
  const domains = new DomainDirectory({ store, configured });
  const domainAPI = new DomainAPI({ domains, store, runtime: {} });
  const teamTools = new TeamTools({ store, domains, domainAPI, tools, fetch: () => assert.fail('Unexpected network request') });
  const context = { domainAPI, teamTools, dataDir: '/example/workspace' };
  const reviewed = input => ({ ...input, previewDigest: previewSetup(context, input).previewDigest });
  const install = (input, key = 'setup-change') => setupCommand(context, 'install', input, key);
  t.after(() => store.close());
  return { context, store, domains, reviewed, install };
}

test('rehearsal covers mismatched, matching, missing and denied evidence. All ten jobs suggest real roles and no external action', t => {
  const { context, store } = setup(t);
  assert.deepEqual(setupPractice().map(item => item.status), ['mismatch', 'match', 'unknown', 'denied']);
  for (const type of workTypes) {
    const plan = previewSetup(context, { ...start, type: type.id });
    assert.equal(plan.role, type.role);
    assert.deepEqual(plan.specialist.capabilities, ['context.read', 'artifact.write']);
  }
  assert.equal(previewSetup(context, start).role, 'developer');
  assert.equal(previewSetup(context, { ...start, question: 'Find new topics' }).type, 'research');
  assert.equal(store.list('domains').length, 0);
  assert.deepEqual(store.listOutbox(), []);
});

test('local labels suggest checks, targets and owners without copying shell commands, secrets or document text', () => {
  const pkg = inferLabels('package.json', '{"name":"docs","scripts":{"build":"secret command","start":"runs"},"devDependencies":{"vite":"1"}}');
  assert.deepEqual(pkg, { title: 'docs', hints: ['Name · docs', 'Checks · build', 'Target · Web'] });
  assert.deepEqual(inferLabels('ci.yml', 'name: Build\njobs:\n  secret: npm run verify').hints, ['Workflow · Build', 'Checks · verify']);
  assert.deepEqual(inferLabels('catalog-info.yaml', '  owner: Operations').hints, ['Owner · Operations']);
  assert.deepEqual(inferLabels('reference.md', '# Public\nsecret').hints, ['Name · Public', 'Source · Document']);
  assert.deepEqual(inferLabels('.env', 'secret').hints, []);
});

test('save, reopen, reject stale revision, install once and resume without duplicate Domain or automatic grants', async t => {
  const { context, store, domains, reviewed, install } = setup(t);
  const draft = setupCommand(context, 'save', { question: start.question }, 'draft-one').result;
  const before = reviewed({ ...start, draftId: draft.draftId, expectedRevision: draft.revision });
  setupCommand(context, 'save', before, 'draft-two');
  assert.throws(() => install(before), { status: 409 });
  async function snapshot() {
    let output;
    await handleSetup({ method: 'GET' }, '/api/setup', { ...context, json: (response, status, result) => { output = result; } });
    return output;
  }
  const workspace = await snapshot();
  assert.equal(workspace.name, 'workspace');
  assert.equal(workspace.drafts[0].revision, 2);
  assert.equal(workspace.drafts[0].data.question, start.question);
  const current = reviewed({ ...start, draftId: draft.draftId, expectedRevision: 2 });
  assert.throws(() => install({ ...current, read: true }), { status: 409 });
  const receipt = install(current);
  assert.deepEqual(install(current), { ...receipt, duplicate: true });
  assert.throws(() => install(current, 'another-key'), { status: 409 });
  assert.equal((await snapshot()).drafts.length, 0);
  assert.equal((await snapshot()).recent[0].result.agentId, receipt.result.agentId);
  assert.equal(domains.list().length, 1);
  assert.equal(store.list('agents').length, 1);
  assert.equal(store.list('agents')[0].state, 'draft');
  assert.deepEqual(store.list('agents')[0].capabilities, ['context.read', 'artifact.write']);
  assert.throws(() => previewSetup(context, { ...start, name: 'FIELD GUIDE' }), { status: 409 });
  for (const type of ['toolGrants', 'conversations', 'workflowRuns', 'schedules', 'environments']) assert.deepEqual(store.list(type), []);
});

test('reuse, ambiguity, persona assignment, Domain isolation and stale permissions fail safely', t => {
  const { context, store, domains, reviewed, install } = setup(t);
  const { domainId, agentId } = install(reviewed(start)).result;
  const existing = { question: start.question, domainId };
  const before = reviewed(existing);
  const first = store.get('agents', agentId);
  const second = store.create('agents', { ...first, name: 'Other Developer' }, 'second');
  assert.throws(() => install(before, 'reuse-existing'), { status: 409 });
  assert.equal(previewSetup(context, existing).chooseAgent, true);
  assert.throws(() => install(reviewed(existing), 'new-choice'));
  const selected = reviewed({ ...existing, assignment: 'agent:' + second.id });
  assert.equal(install(selected, 'second-selected').result.agentId, second.id);
  assert.deepEqual(store.get('agents', second.id), second);
  const other = domains.create({ name: 'Project B' });
  assert.throws(() => previewSetup(context, { ...selected, domainId: other.id }));
  const { personaId } = context.teamTools.command({ action: 'persona', agentId, name: 'Shared', purpose: 'Review a result.', expectedRevision: first.revision }, 'save-persona');
  const copy = reviewed({ question: start.question, domainId: other.id, assignment: 'persona:' + personaId });
  const next = store.get('agents', install(copy, 'assign-persona').result.agentId);
  assert.equal(next.domainId, other.id);
  assert.equal(next.name, 'Shared');
  assert.notEqual(next.squadId, first.squadId);
  assert.equal(next.state, 'draft');
  assert.deepEqual(next.capabilities, ['context.read', 'artifact.write']);
  assert.throws(() => install(copy, 'duplicate-persona'), { status: 409 });
  assert.deepEqual(store.list('toolGrants'), []);
});

test('preview discloses only selected binding labels, tools and missing access, with no arbitrary path or stale binding', t => {
  const resource = { id: 'public', enabled: true, kind: 'repository', repositoryPath: '/private/fixture', name: 'Public', bindingDigest: 'a', clients: ['Web'] };
  const { context, install, reviewed } = setup(t, [{ id: 'books', name: 'Books', enabled: true, resources: [resource] }],
    [{ kind: 'vercel', id: 'web', domainId: 'books', projectId: 'prj_one', teamId: 'team_one', productionHost: 'books.example', tokenEnv: 'WC_SETUP_FIXTURE_TOKEN', name: 'Public' }]);
  const input = { question: start.question, domainId: 'books', resourceIds: ['public'] };
  const plan = previewSetup(context, input);
  assert.equal(plan.selected[0].clients[0], 'Web');
  assert.match(plan.tools[0].reason, /research.read/);
  assert.doesNotMatch(JSON.stringify(plan), /private\/fixture|FIXTURE_TOKEN/);
  assert.throws(() => previewSetup(context, { ...input, resourceIds: ['missing'] }), { status: 409 });
  const previous = reviewed(input);
  resource.bindingDigest = 'b';
  assert.throws(() => install(previous), { status: 409 });
});

test('reconnect only checks registered readable journals, returns counts and leaves absent paths alone', t => {
  const dataDir = mkdtempSync(join(tmpdir(), 'wc-reconnect-'));
  t.after(() => rmSync(dataDir, { recursive: true, force: true }));
  const candidates = [{ id: 'example', name: 'Example', dataDir }];
  assert.throws(() => checkWorkspace(candidates, '/tmp/other'));
  assert.equal(checkWorkspace(candidates, 'example').compatible, false);
  assert.equal(existsSync(join(dataDir, 'platform.sqlite')), false);
  const platform = new PlatformStore(join(dataDir, 'platform.sqlite'));
  const cases = new Store(join(dataDir, 'homelab.sqlite'));
  platform.create('domains', { name: 'Hidden' });
  platform.close();
  cases.close();
  assert.deepEqual(checkWorkspace(candidates, 'example'), { compatible: true, domains: 1, cases: 0 });
});

test('job templates round-trip text and exercise fixture verdicts without importing any authority', t => {
  const { store } = setup(t);
  const items = jobLibrary(store).builtIn;
  assert.equal(items.length, 10);
  for (const item of items) {
    assert.deepEqual(parseJobTemplate(JSON.parse(JSON.stringify(item))), item);
    assert.deepEqual(item.fixtures.map(f => f.status), ['match', 'mismatch', 'unknown']);
  }
  const sample = items[0];
  for (const extra of [{ format: 'workchoir.job/v2' }, { role: 'team-admin' }, { runtime: 'local' },
    { command: 'start' }, { approval: true }, { schedule: 'weekly' }, { capabilities: ['code.prepare'] },
    { fixtures: sample.fixtures.map(r => ({ ...r, status: 'match' })) },
    { fixtures: [{ ...sample.fixtures[0], unexpected: true }, ...sample.fixtures.slice(1)] }]) {
    assert.throws(() => parseJobTemplate({ ...sample, ...extra }), { code: 'job_template' });
  }
  assert.deepEqual(store.list('setupJobs'), []);
});

test('starter preview is revision-bound and reversible, including uninstall. Existing team stays unchanged', t => {
  const { store, reviewed, install } = setup(t);
  install(reviewed(start));
  const assignments = store.list('agents');
  const template = jobLibrary(store).builtIn[0];
  function pin(input) { return { ...input, previewDigest: reviewJob(store, input).previewDigest }; }
  const first = pin({ action: 'import', template });
  const result = installJob(store, first, 'first-version');
  assert.deepEqual(installJob(store, first, 'first-version'), { ...result, duplicate: true });
  const rollback = pin({ action: 'rollback', id: template.id, revision: 1 });
  const upgrade = pin({ action: 'import', template: { ...template, version: 2, migration: 'Update the first question', example: 'Which change reached production?' } });
  assert.throws(() => installJob(store, { ...upgrade, template: { ...upgrade.template, name: 'Altered' } }, 'stale-input'), { status: 409 });
  installJob(store, upgrade, 'second-version');
  assert.equal(jobLibrary(store).local[0].job.version, 2);
  assert.throws(() => installJob(store, rollback, 'stale-rollback'), { status: 409 });
  installJob(store, pin({ action: 'rollback', id: template.id, revision: 2 }), 'undo-upgrade');
  assert.deepEqual(jobLibrary(store).local[0].job, template);
  installJob(store, pin({ action: 'rollback', id: template.id, revision: 3 }), 'undo-install');
  assert.deepEqual(jobLibrary(store).local, []);
  assert.throws(() => installJob(store, first, 'old-version'), { status: 409 });
  assert.deepEqual(store.list('agents'), assignments);
  assert.deepEqual(store.listOutbox(), []);
});

test('imported Skill script references are flagged even when nested and never grant capabilities', t => {
  const { store, reviewed, install } = setup(t);
  const { domainId, agentId } = install(reviewed(start)).result;
  const before = store.get('agents', agentId);
  const save = (name, instructions, parts) => createSkill(store, domainId, { agentId, name, instructions, parts }, { allowDraft: true });
  const child = save('Build', 'Use scripts/compile.sh to produce an artifact.');
  assert.equal(child.executableRequirements, true);
  assert.equal(save('Combined', '', [child.id]).executableRequirements, true);
  assert.equal(save('No tools', 'Ask one question.').executableRequirements, undefined);
  assert.deepEqual(store.get('agents', agentId), before);
});

test('Claude only becomes a draft on explicit provider choice and setup discloses the per-question estimate', async t => {
  const { context, store, reviewed, install } = setup(t);
  const input = { ...start, provider: 'claude' };
  const withoutBudget = reviewed(input);
  assert.equal(previewSetup(context, input).specialist.budget, null);
  context.domainAPI.runtime.config = { claudeAskBudgetUsd: 0.35 };
  assert.equal(previewSetup(context, input).specialist.budget, 0.35);
  assert.throws(() => install(withoutBudget), { status: 409 });
  const result = install(reviewed(input));
  const agent = store.get('agents', result.result.agentId);
  assert.equal(agent.provider, 'claude');
  assert.equal(agent.state, 'draft');
  store.put('agents', { ...agent, state: 'active' }, agent.revision);
  const existing = { question: start.question, domainId: agent.domainId };
  const askReady = async () => {
    let ids;
    await handleSetup({ method: 'GET' }, '/api/setup', { ...context, json: (response, status, result) => { ids = result.askReady; } });
    return ids;
  };
  assert.equal(previewSetup(context, existing).specialist.canAsk, true);
  assert.deepEqual(await askReady(), [agent.id]);
  context.domainAPI.runtime.config = {};
  assert.equal(previewSetup(context, existing).specialist.canAsk, false);
  assert.deepEqual(await askReady(), []);
});
