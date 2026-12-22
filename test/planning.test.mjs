import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readTrace } from '../lib/trace.mjs';
import { EditorialService } from '../lib/editorial.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { Guide } from '../lib/guide.mjs';
import { Store } from '../lib/store.mjs';
import { Planning } from '../lib/planning.mjs';

const definition = {
  name: 'Listing correction', objective: 'Publish an accurate listing.',
  stages: [{ id: 'check', name: 'Verify listing', owner: 'Owner', evidence: 'Public listing receipt', review: true }],
};
const issue = { title: 'Validate summer hours', subject: 'place-13', issue: 'hours', evidence: 'Visitor centre update' };
const selected = (idea, lifecycle) => ({
  lifecycleId: lifecycle.id, activeRevisionId: lifecycle.activeRevisionId, ideaId: idea.id, expectedRevision: idea.revision,
});
const version = lifecycle => ({ lifecycleId: lifecycle.id, expectedRevision: lifecycle.revision });
const target = idea => ({ ideaId: idea.id, expectedRevision: idea.revision });
const rejected = error => Number.isInteger(error.status) && error.status >= 400 && error.status < 500;

function fixture(t, disk = false) {
  const dir = disk && mkdtempSync(join(tmpdir(), 'home-lab-article-plans-'));
  const store = new PlatformStore(disk ? join(dir, 'platform.sqlite') : ':memory:');
  const cases = new Store(disk ? join(dir, 'homelab.sqlite') : ':memory:');
  t.after(() => {
    store.close();
    cases.close();
    if (disk) rmSync(dir, { recursive: true, force: true });
  });
  const domains = new DomainDirectory({ store, configured: [] });
  const a = domains.create({ name: 'Local guides' }).id;
  const b = domains.create({ name: 'Developer tools' }).id;
  const workflows = new WorkflowService({ store, domainFor: id => domains.get(id) });
  const planning = new Planning({ store, domains, cases, workflows });
  workflows.onReview = run => planning.collect(run);
  let seq = 0;
  const send = async (action, input, domain = a, key = 'command-' + ++seq) => planning.execute(domain, action, input, key);
  const snapshot = (id = a) => planning.snapshot(id);
  async function activate(value = definition, before) {
    const { lifecycle } = await send('draft', { definition: value, ...(before && version(before)) });
    const { digest } = await send('preview', version(lifecycle));
    assert.ok(digest);
    return (await send('activate', { ...version(lifecycle), digest })).lifecycle;
  }
  async function progress(outcome, action, fields = {}) {
    return (await send('progress', { outcomeId: outcome.id, expectedRevision: outcome.revision, action, ...fields })).outcome;
  }
  return { store, cases, domains, a, b, send, snapshot, activate, progress, dir, planning, workflows };
}

test('starter definitions can each be reviewed and activated without installing agents or selecting work', async t => {
  const { snapshot, activate, store, b } = fixture(t);
  const { templates } = snapshot();
  assert.equal(templates.length, 7);
  assert.deepEqual(snapshot().lifecycles, []);
  for (const template of templates) {
    const active = await activate(template);
    assert.deepEqual(active.activeDefinition, template);
    assert.ok(!active.activeDefinition.autoSelect);
    assert.ok(template.stages.every(s => s.owner && s.evidence && !s.workflowIds.length));
    assert.ok(template.stages.some(s => s.review));
  }
  assert.equal(snapshot().lifecycles.length, templates.length);
  assert.deepEqual(snapshot(b).lifecycles, []);
  assert.deepEqual(snapshot().outcomes, []);
  assert.deepEqual(store.list('agents'), []);
  assert.deepEqual(store.listOutbox(), []);
});

test('the editorial starter keeps published work open until both drafts receive review and never posts them', async t => {
  const { snapshot, activate, send, progress, store } = fixture(t);
  const lifecycle = await activate(snapshot().templates.find(item => item.name === 'Editorial publishing'));
  const { idea } = await send('idea', { title: 'Field guide to public transit' });
  let { outcome } = await send('select', selected(idea, lifecycle));
  const social = { stageId: 'social' };
  await assert.rejects(progress(outcome, 'evidence', { ...social, note: 'Unverified public link' }), rejected);
  for (const [stageId, note] of [['brief', 'Cited route map'], ['write', 'Reviewed diagrams'], ['release', 'Public page shows the current map']]) {
    outcome = await progress(outcome, 'evidence', { stageId, note });
    outcome = await progress(outcome, 'submit', { stageId });
    outcome = await progress(outcome, 'approve', { stageId, note: 'Reviewed' });
  }
  assert.equal(outcome.stages.find(stage => stage.id === 'release').status, 'satisfied');
  await assert.rejects(progress(outcome, 'complete'), rejected);
  outcome = await progress(outcome, 'evidence', { ...social, deliverableId: 'x', note: 'X draft ready' });
  await assert.rejects(progress(outcome, 'submit', social), rejected);
  outcome = await progress(outcome, 'evidence', { ...social, deliverableId: 'linkedin', note: 'LinkedIn draft ready' });
  outcome = await progress(outcome, 'submit', social);
  await assert.rejects(progress(outcome, 'complete'), rejected);
  outcome = await progress(outcome, 'approve', { ...social, note: 'Reviewed both drafts' });
  await progress(outcome, 'complete');
  assert.equal(snapshot().outcomes[0].status, 'completed');
  assert.deepEqual(store.listOutbox(), []);
});

test('C27 imports three distinct proposals once, preserves evidence and starts only the selected idea', async t => {
  const { send, snapshot, store, a, b, activate } = fixture(t);
  const topics = ['Accessible routes', 'Walkable districts', 'Local transit'].map(title => ({ title, angle: 'Investigate ' + title }));
  const run = store.create('workflowRuns', {
    domainId: a, workflowId: 'research', status: 'accepted',
    results: [{ stepId: 'sources', output: { topics: [{ title: 'Prior attempt' }] } }, { stepId: 'propose', output: { topics } }],
  });
  const lifecycle = await activate();
  const first = await send('import', { runId: run.id });
  assert.equal(first.ideas.length, 3);
  await send('import', { runId: run.id });
  await assert.rejects(send('import', { runId: run.id }, b), rejected);
  const ideas = snapshot().ideas;
  assert.equal(ideas.length, 3);
  assert.deepEqual(ideas.map(i => i.title).sort(), topics.map(i => i.title).sort());
  assert.ok(ideas.every(i => i.runId === run.id && i.evidence.length));
  assert.deepEqual(snapshot().outcomes, []);
  const [picked, later, dropped] = ideas;
  await send('update', { ...target(later), status: 'deferred', note: 'Revisit in summer' });
  await send('update', { ...target(dropped), status: 'dismissed', note: 'Out of scope' });
  const choose = selected(picked, lifecycle);
  const { outcome } = await send('select', choose, a, 'selection-once');
  assert.equal((await send('select', choose, a, 'selection-once')).outcome.id, outcome.id);
  await send('import', { runId: run.id });
  assert.deepEqual(snapshot().ideas.map(i => i.status).sort(), ['deferred', 'dismissed', 'selected']);
  assert.deepEqual(snapshot().outcomes.map(item => item.ideaId), [picked.id]);
  assert.deepEqual(store.listOutbox(), []);
});

test('a later empty batch supersedes older research proposals without reviving them', async t => {
  const { send, store, a, snapshot } = fixture(t);
  const run = store.create('workflowRuns', {
    domainId: a, workflowId: 'research', status: 'accepted',
    results: [{ stepId: 'research', output: { topics: [{ title: 'Unsupported suggestion' }] } },
      { stepId: 'revise', output: { topics: [] } }],
  });
  await assert.rejects(send('import', { runId: run.id }), { status: 409 });
  assert.deepEqual(snapshot().ideas, []);
});

test('C28 owner rank, agent suggestions and schedule eligibility are distinct from selection authority', async t => {
  const { send, snapshot, activate, store } = fixture(t);
  const lifecycle = await activate({ ...definition, autoSelect: {
    issue: 'hours', limit: 1, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  } });
  const { idea } = await send('idea', { ...issue, issue: 'access', lifecycleId: lifecycle.id, priority: 2 });
  const ranked = (await send('update', { ...target(idea), suggestion: 'High priority due to new reports.' })).idea;
  assert.equal(ranked.priority, 2);
  assert.deepEqual(snapshot().outcomes, []);
  await assert.rejects(send('select', selected(idea, lifecycle)), { status: 409 });
  await send('idea', { ...issue, lifecycleId: lifecycle.id });
  const eligible = snapshot().ideas.find(i => i.issue === 'hours');
  assert.equal(eligible.status, 'selected');
  assert.equal(snapshot().outcomes[0].ideaId, eligible.id);
  await send('idea', { ...issue, lifecycleId: lifecycle.id, subject: 'place-14' });
  assert.equal(snapshot().outcomes.length, 1, 'limit applies across different subjects');
  const current = snapshot().lifecycles[0];
  await send('revoke', version(current));
  await send('idea', { ...issue, lifecycleId: lifecycle.id, subject: 'place-15' });
  assert.equal(snapshot().outcomes.length, 1);
  assert.deepEqual(store.listOutbox(), []);
});

test('revocation of an automatic selection rule stops eligible work before its budget runs out', async t => {
  const { send, snapshot, activate } = fixture(t);
  const lifecycle = await activate({ ...definition, autoSelect: {
    issue: 'hours', limit: 5, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  } });
  await send('revoke', version(lifecycle));
  await send('idea', { ...issue, lifecycleId: lifecycle.id });
  assert.deepEqual(snapshot().outcomes, []);
  assert.equal(snapshot().ideas[0].status, 'open');
});

test('C29 distinguishes replay, more evidence, unrelated issues and successor work after closure', async t => {
  const { send, snapshot, activate, progress } = fixture(t);
  const lifecycle = await activate();
  const proposal = { ...issue, occurrenceId: 'spring-hours' };
  const { idea } = await send('idea', proposal);
  await send('idea', proposal);
  const same = snapshot().ideas[0];
  assert.equal(same.evidence.length, idea.evidence.length);
  const { idea: updated } = await send('idea', { ...issue, evidence: 'Municipality bulletin', occurrenceId: 'summer-hours' });
  assert.equal(updated.id, idea.id);
  assert.ok(updated.evidence.length > idea.evidence.length);
  await send('idea', { ...issue, issue: 'entrance', title: 'Entrance relocated' });
  assert.equal(snapshot().ideas.length, 2);
  let { outcome } = await send('select', selected(updated, lifecycle));
  const stageId = 'check';
  assert.equal(outcome.ideaId, idea.id);
  await send('idea', { ...issue, evidence: 'Operator confirmation', occurrenceId: 'verified-hours' });
  assert.equal(snapshot().ideas.length, 2);
  assert.match(JSON.stringify(snapshot().ideas.find(i => i.id === idea.id).evidence), /Operator confirmation/);
  outcome = snapshot().outcomes[0];
  await assert.rejects(progress(outcome, 'submit', { stageId }), rejected);
  outcome = await progress(outcome, 'evidence', { stageId, note: 'Public page shows the confirmed hours' });
  outcome = await progress(outcome, 'submit', { stageId });
  await assert.rejects(progress(outcome, 'complete'), rejected);
  outcome = await progress(outcome, 'approve', { stageId, note: 'Reviewed the listing' });
  outcome = await progress(outcome, 'complete', { note: 'Verified current listing' });
  assert.equal(outcome.status, 'completed');
  const { idea: next } = await send('idea', { ...issue, occurrenceId: 'autumn-hours' });
  assert.notEqual(next.id, idea.id);
  assert.equal(next.predecessorId, idea.id);
  assert.equal(snapshot().outcomes.length, 1);
  assert.deepEqual(snapshot().outcomes[0], outcome);
  await assert.rejects(progress(outcome, 'rework', { stageId, note: 'Reopen' }), rejected);
});

test('one country change links versioned evidence across open, deferred and selected cities without duplicating text or work', async t => {
  const { send, snapshot, activate, a, store } = fixture(t);
  const { idea: country } = await send('idea', { title: 'Country-level hours change', evidence: 'Restricted national bulletin',
    ticket: { source: 'markdown', externalId: 'National circular', title: 'Holiday amendment', revision: 'v1' } });
  const city = async name => (await send('idea', { title: name, issue: 'hours', subject: name })).idea;
  const open = await city('Westport');
  const { idea: deferred } = await send('update', { ...target(await city('Hilltown')), status: 'deferred', note: 'Next quarter' });
  const { idea: active } = await send('select', selected(await city('Riverview'), await activate()));
  const cities = [open, deferred, active];
  const command = { ...target(country), targets: cities.map(target) };
  const apply = () => send('relate', command, a, 'country-evidence');
  const result = await apply();
  assert.equal(result.idea.id, country.id);
  assert.equal(result.ideas.length, 3);
  for (const original of cities) {
    const updated = result.ideas.find(item => item.id === original.id);
    assert.equal(updated.status, original.status);
    assert.equal(updated.evidence.length, original.evidence.length + 1);
    const ref = updated.evidence.at(-1);
    assert.equal(ref.relatedIdeaId, country.id);
    assert.equal(ref.relatedRevision, country.revision);
    assert.ok(ref.at);
    assert.equal(ref.note, 'Linked evidence from another Idea.');
    assert.doesNotMatch(JSON.stringify(updated), /Country-level|national bulletin|National circular|Holiday amendment/);
    assert.ok(!ref.ticket && !ref.guideRefs);
  }
  const before = snapshot();
  assert.equal((await apply()).duplicate, true);
  await send('relate', { ...target(result.idea), targets: result.ideas.map(target) });
  assert.deepEqual(snapshot(), before);
  assert.equal(before.outcomes.length, 1);
  assert.deepEqual(store.listOutbox(), []);
  const { idea: updated } = await send('update', { ...target(result.idea), evidence: 'Updated national bulletin' });
  const next = await send('relate', { ...target(updated), targets: [target(result.ideas[0])] });
  const revisions = next.ideas[0].evidence.filter(e => e.relatedIdeaId === country.id).map(e => e.relatedRevision);
  assert.deepEqual(revisions, [country.revision, updated.revision]);
});

test('country references enforce the batch limit and reject stale, duplicate, self, closed and foreign targets atomically', async t => {
  const { send, snapshot, b } = fixture(t);
  const { idea: country } = await send('idea', { title: 'Regional transit change' });
  const cities = [];
  for (let index = 0; index < 41; index++) cities.push(target((await send('idea', { title: 'City ' + index })).idea));
  const { idea: foreign } = await send('idea', { title: 'Another Domain' }, b);
  const stale = target((await send('idea', { title: 'Old candidate' })).idea);
  const { idea: dismissed } = await send('update', { ...stale, status: 'dismissed', note: 'Out of scope' });
  const before = snapshot();
  const [first, second] = cities;
  const relate = targets => send('relate', { ...target(country), targets });
  await assert.rejects(relate([first, { ...second, expectedRevision: second.expectedRevision + 1 }]), { status: 409 });
  for (const targets of [[], cities, [first, first], [first, target(country)], [first, target(dismissed)], [first, target(foreign)]]) {
    await assert.rejects(relate(targets), rejected);
  }
  assert.deepEqual(snapshot(), before);
  assert.deepEqual(snapshot(b).ideas, [foreign]);
  assert.equal((await relate(cities.slice(0, 40))).ideas.length, 40);
});

test('withdrawing country evidence removes the reference on snapshots and retries while leaving the city accessible', async t => {
  const f = fixture(t);
  const { send, snapshot, planning, a } = f;
  const guide = new Guide(f);
  planning.guide = guide;
  const { source } = await guide.execute(a, 'add', { kind: 'upload', name: 'Local hours',
    files: [{ path: 'hours.md', contentBase64: Buffer.from('Country hours start at noon.').toString('base64') }] }, 'add-source');
  const guideRefs = (await guide.snapshot(a)).claims.map(claim => claim.id);
  assert.ok(guideRefs.length);
  const { idea: origin } = await send('idea', { title: 'New country guidance', guideRefs });
  const city = () => send('idea', { title: 'Review city hours' }, a, 'city-record');
  const { idea } = await city();
  const relate = () => send('relate', { ...target(origin), targets: [target(idea)] }, a, 'shared-link');
  await relate();
  assert.equal((await city()).idea.evidence.at(-1).relatedIdeaId, origin.id);
  const choice = selected((await city()).idea, await f.activate());
  const select = () => send('select', choice, a, 'choose-city');
  const { outcome } = await select();
  assert.equal(outcome.selection.evidence.at(-1).relatedIdeaId, origin.id);
  await guide.execute(a, 'remove', { sourceId: source.id, expectedRevision: source.revision }, 'remove-source');
  await assert.rejects(relate(), rejected);
  for (const projection of [snapshot().ideas, [(await city()).idea]]) {
    assert.deepEqual(projection.map(row => row.id), [idea.id]);
    assert.ok(!JSON.stringify(projection).includes(origin.id));
    assert.doesNotMatch(JSON.stringify(projection), /New country guidance|Country hours|hours.md/);
  }
  for (const visible of [snapshot().outcomes[0], (await select()).outcome]) {
    assert.equal(visible.id, outcome.id);
    assert.ok(!JSON.stringify(visible).includes(origin.id));
    assert.deepEqual(visible.selection.evidence, idea.evidence);
  }
});

test('C30 pinned lifecycle enforces dependencies, deliverables, decision, rework and optional scope', async t => {
  const { send, snapshot, progress, activate } = fixture(t);
  const stable = await activate({ name: 'Feature release', stages: [
    { id: 'api', name: 'Roll out API', evidence: 'API rollout receipt' },
    { id: 'client', name: 'Release apps', dependsOn: ['api'], review: true, deliverables: [
      { id: 'android', name: 'Android track', required: true },
      { id: 'ios', name: 'iOS track', required: true },
      { id: 'web', name: 'Web rollout', required: false },
    ] },
  ] });
  const { idea } = await send('idea', { title: 'Offline maps' });
  let { outcome } = await send('select', selected(idea, stable));
  const api = { stageId: 'api' }, client = { stageId: 'client' };
  const state = id => outcome.stages.find(s => s.id === id).status;
  assert.equal(state('api'), 'active');
  assert.equal(state('client'), 'waiting');
  await assert.rejects(progress(outcome, 'submit', client), rejected);
  outcome = await progress(outcome, 'wait', { ...api, note: 'Await deployment' });
  assert.equal(state('api'), 'blocked');
  await assert.rejects(progress(outcome, 'submit', api), rejected);
  outcome = await progress(outcome, 'resume', api);
  outcome = await progress(outcome, 'evidence', { ...api, note: 'API v3 live on production' });
  outcome = await progress(outcome, 'submit', api);
  assert.equal(state('api'), 'satisfied');
  assert.equal(state('client'), 'active');
  outcome = await progress(outcome, 'evidence', { ...client, deliverableId: 'android', note: 'Android build 3 available' });
  await assert.rejects(progress(outcome, 'submit', client), rejected);
  await assert.rejects(progress(outcome, 'complete'), rejected);
  outcome = await progress(outcome, 'evidence', { ...client, deliverableId: 'ios', note: 'iOS build 3 available' });
  outcome = await progress(outcome, 'submit', client);
  assert.equal(state('client'), 'review');
  const changed = await activate(definition, stable);
  assert.notEqual(changed.activeRevisionId, stable.activeRevisionId);
  assert.deepEqual(snapshot().outcomes[0].definition, stable.activeDefinition);
  const other = (await send('idea', { title: 'New work' })).idea;
  await assert.rejects(send('select', selected(other, stable)), { status: 409 });
  assert.deepEqual((await send('select', selected(other, changed))).outcome.definition, changed.activeDefinition);
  outcome = await progress(outcome, 'rework', { ...api, note: 'Incompatible API version' });
  assert.equal(state('api'), 'active');
  assert.equal(state('client'), 'waiting');
  assert.match(JSON.stringify(outcome.history), /Incompatible API version/);
  await assert.rejects(progress(outcome, 'approve', client), rejected);
  outcome = await progress(outcome, 'evidence', { ...api, note: 'API v4 compatible rollout' });
  outcome = await progress(outcome, 'submit', api);
  await assert.rejects(progress(outcome, 'submit', client), rejected);
  for (const deliverableId of ['android', 'ios']) {
    outcome = await progress(outcome, 'evidence', { ...client, deliverableId, note: deliverableId + ' build 4 available' });
  }
  outcome = await progress(outcome, 'submit', client);
  outcome = await progress(outcome, 'approve', { ...client, note: 'Both required targets verified' });
  outcome = await progress(outcome, 'complete', { note: 'Delivered' });
  assert.equal(outcome.status, 'completed');
});

test('C31 refreshing an external ticket preserves priority, prior evidence and invalidated decisions', async t => {
  const { send, snapshot, progress, activate } = fixture(t);
  const lifecycle = await activate();
  const ticket = { source: 'markdown', externalId: 'CAT-19', revision: 'revision-one', title: 'Season dates' };
  const { idea } = await send('idea', { ...issue, priority: 3, ticket });
  let { outcome } = await send('select', selected(idea, lifecycle));
  const stageId = 'check';
  outcome = await progress(outcome, 'evidence', { stageId, note: 'Checked source revision one' });
  outcome = await progress(outcome, 'submit', { stageId });
  outcome = await progress(outcome, 'approve', { stageId, note: 'Accepted first revision' });
  const selectedIdea = snapshot().ideas[0];
  await send('refresh', { ...target(selectedIdea), ticket: { ...ticket, revision: 'revision-two', title: 'Corrected season dates' } });
  const saved = snapshot();
  assert.equal(saved.ideas[0].priority, 3);
  assert.equal(saved.ideas[0].ticket.revision, 'revision-two');
  assert.match(JSON.stringify(saved.ideas[0]), /revision-one/);
  assert.match(JSON.stringify(saved.outcomes[0].history), /Accepted first revision/);
  assert.equal(saved.outcomes[0].stages[0].status, 'active');
  await assert.rejects(progress(outcome, 'complete'), { status: 409 });
  await assert.rejects(progress(saved.outcomes[0], 'complete'), rejected);
});

test('one choice opens exactly one path and its join waits for the selected alternative', async t => {
  const { send, progress, activate } = fixture(t);
  const lifecycle = await activate({ name: 'First import or correction', stages: [
    { id: 'import', name: 'Import', branch: 'kind', dependsOn: [] },
    { id: 'revision', name: 'Update', branch: 'kind', dependsOn: [] },
    { id: 'verify', name: 'Verify indexing', dependsOn: ['import', 'revision'] },
  ] });
  const { idea } = await send('idea', issue);
  let { outcome } = await send('select', selected(idea, lifecycle));
  assert.deepEqual(outcome.stages.map(s => s.status), ['choice', 'choice', 'waiting']);
  outcome = await progress(outcome, 'choose', { stageId: 'revision' });
  assert.deepEqual(outcome.stages.map(s => s.status), ['skipped', 'active', 'waiting']);
  await assert.rejects(progress(outcome, 'choose', { stageId: 'import' }), rejected);
  outcome = await progress(outcome, 'evidence', { stageId: 'revision', note: 'Verified approved revision' });
  outcome = await progress(outcome, 'submit', { stageId: 'revision' });
  assert.deepEqual(outcome.stages.map(s => s.status), ['skipped', 'satisfied', 'active']);
});

test('authoring does not activate a suggested diagram or allow invalid dependencies, stale digests or foreign squads', async t => {
  const { send, domains, b, snapshot } = fixture(t);
  const { definition: suggested } = await send('chat', { prompt: 'Prepare a correction then review it' });
  assert.ok(suggested.stages.length >= 2);
  assert.deepEqual(snapshot().lifecycles, []);
  const { lifecycle } = await send('draft', { definition: suggested });
  const { digest } = await send('preview', version(lifecycle));
  const { lifecycle: edited } = await send('draft', { ...version(lifecycle), definition });
  await assert.rejects(send('activate', { ...version(edited), digest }), rejected);
  const foreignSquad = domains.addSquad(b, { name: 'Engineering' });
  for (const stages of [
    [{ id: 'bad', name: 'Missing', dependsOn: ['absent'] }],
    [{ id: 'cycle', name: 'Circular', dependsOn: ['cycle'] }],
    [{ id: 'wrong', name: 'Wrong Domain', squadId: foreignSquad.id }],
  ]) {
    await assert.rejects(async () => {
      const { lifecycle: invalid } = await send('draft', { definition: { name: 'Invalid', stages } });
      await send('preview', version(invalid));
    }, rejected);
  }
  assert.ok(snapshot().lifecycles.every(item => !item.activeRevisionId));
});

test('a linked Developer Case cannot settle an unresolved external effect or bypass article and social review', async t => {
  const { send, a, b, cases, store, activate, progress, snapshot } = fixture(t);
  const lifecycle = await activate();
  const { idea } = await send('idea', issue);
  let { outcome } = await send('select', selected(idea, lifecycle));
  const stageId = 'check';
  const foreign = cases.create({ domainId: b, workflowId: 'development' }, 'foreign-code').record;
  await assert.rejects(progress(outcome, 'link', { stageId, caseId: foreign.id }), rejected);
  const record = cases.create({ domainId: a, workflowId: 'development', article: { runId: 'editorial' } }, 'local-code').record;
  await assert.rejects(progress(outcome, 'evidence', { stageId, caseId: record.id }), rejected);
  cases.update(record.id, { status: 'accepted', evidence: { digest: 'exact' }, decision: { choice: 'accept', actionDigest: 'exact' },
    release: { state: 'reconciliation_required' } }, 'Approval and uncertain release');
  outcome = await progress(outcome, 'evidence', { stageId, caseId: record.id });
  outcome = await progress(outcome, 'submit', { stageId });
  outcome = await progress(outcome, 'approve', { stageId, note: 'Reviewed the patch' });
  await assert.rejects(progress(outcome, 'complete'), rejected);
  cases.update(record.id, { release: { state: 'merged' } }, 'Merged');
  await assert.rejects(progress(outcome, 'complete'), rejected);
  const social = store.create('workflowRuns', { domainId: a, status: 'waiting_review', input: { developerCaseId: record.id } });
  store.create('publications', { domainId: a, state: 'published', socialRunId: social.id }, record.id);
  await assert.rejects(progress(outcome, 'complete'), rejected);
  store.put('workflowRuns', { ...social, status: 'accepted' }, social.revision);
  await progress(outcome, 'complete');
  assert.equal(snapshot().outcomes[0].status, 'completed');
  assert.equal(cases.list().length, 2);
  assert.equal(cases.get(record.id).release.state, 'merged');
});

test('Developer evidence requires the exact approval and rechecks the digest at outcome completion', async t => {
  const { send, a, cases, activate, progress, snapshot } = fixture(t);
  const lifecycle = await activate();
  const { idea } = await send('idea', issue);
  let { outcome } = await send('select', selected(idea, lifecycle));
  const stageId = 'check';
  const { record } = cases.create({ domainId: a, workflowId: 'development' }, 'approved-work');
  const approval = actionDigest => ({ decision: { choice: 'accept', actionDigest } });
  const proof = { stageId, caseId: record.id };
  cases.update(record.id, { status: 'accepted', evidence: { digest: 'first' }, ...approval('unrelated') }, 'Different approval');
  await assert.rejects(progress(outcome, 'evidence', proof), { status: 409 });
  cases.update(record.id, approval('first'), 'Correct approval');
  outcome = await progress(outcome, 'evidence', proof);
  outcome = await progress(outcome, 'submit', { stageId });
  outcome = await progress(outcome, 'approve', { stageId, note: 'Verified the first revision' });
  cases.update(record.id, { evidence: { digest: 'later' }, ...approval('later') }, 'Different approved change');
  await assert.rejects(progress(outcome, 'complete'), { status: 409 });
  assert.equal(snapshot().outcomes[0].status, 'active');
});

test('two tickets for the same issue and subject enrich one Idea while an altered replay is rejected', async t => {
  const { send, snapshot } = fixture(t);
  const ticket = { source: 'markdown', externalId: 'CAT-19', revision: 'one', title: 'Season dates' };
  const proposal = { ...issue, occurrenceId: 'one', ticket };
  await send('idea', proposal);
  await assert.rejects(send('idea', { ...proposal, title: 'A different intent' }), rejected);
  await assert.rejects(send('idea', { ...proposal, evidence: 'A changed report' }), rejected);
  await send('idea', { ...issue, occurrenceId: 'two', ticket: { ...ticket, externalId: 'CAT-29' } });
  assert.equal(snapshot().ideas.length, 1);
  const evidence = JSON.stringify(snapshot().ideas[0].evidence);
  assert.match(evidence, /CAT-19/);
  assert.match(evidence, /CAT-29/);
});

function researchWorkflow({ store, workflows, a }) {
  const capabilities = ['context.read', 'artifact.write'];
  const agent = { domainId: a, name: 'Editor', roleTemplateId: 'content-editor', state: 'active', capabilities };
  store.create('agents', agent, 'editor');
  store.create('agents', { ...agent, capabilities: [...capabilities, 'social.draft'] }, 'manager');
  const draft = workflows.saveDraft({ domainId: a, name: 'Topics', objective: 'Suggest topics.',
    steps: [{ id: 'topics', agentId: 'editor', name: 'Topics', capabilities }, { id: 'review', name: 'Review', kind: 'owner-review' }] });
  workflows.activate(draft.id, { expectedRevision: draft.revision, previewDigest: workflows.preview(draft.id).digest });
  return draft.id;
}

test('launch records one dispatch only for the bound workflow and cannot expose unrelated planning inputs', async t => {
  const f = fixture(t);
  const workflowId = researchWorkflow(f);
  const lifecycle = await f.activate({ name: 'Editorial', stages: [{ id: 'research', name: 'Research', workflowIds: [workflowId] }] });
  const { idea } = await f.send('idea', { ...issue, description: 'Private planning discussion' });
  let { outcome } = await f.send('select', selected(idea, lifecycle));
  const stageId = 'research';
  await assert.rejects(f.progress(outcome, 'launch', { stageId, workflowId: 'unbound' }), rejected);
  outcome = await f.progress(outcome, 'launch', { stageId, workflowId });
  await assert.rejects(f.progress(outcome, 'launch', { stageId, workflowId }), rejected);
  const run = f.workflows.getRun(outcome.stages[0].runs[0].runId);
  assert.equal(run.input.planning.outcomeId, outcome.id);
  assert.doesNotMatch(JSON.stringify(run.input), /Private planning discussion/);
  assert.deepEqual(f.store.listOutbox().map(item => item.input.runId), [run.id]);
  outcome = await f.progress(outcome, 'evidence', { stageId, note: 'Owner prepared a suggestion' });
  await assert.rejects(f.progress(outcome, 'submit', { stageId }), rejected);
});

test('one accepted research Run supports multiple article assignments with independent histories and stable retries', async t => {
  const f = fixture(t, true);
  const { store, cases, planning, workflows, domains, a, dir, send, snapshot, activate } = f;
  domains.configured.set(a, {
    id: a, enabled: true, executor: 'codex', mode: 'private',
    resources: [{ id: 'primary', kind: 'repository', enabled: true, repositoryPath: join(dir, 'site'), bindingDigest: 'example' }],
    publishing: { repositoryBindingId: 'primary', directory: 'content/posts', baseUrl: 'https://example.org/posts/' },
  });
  const queued = [];
  const service = new EditorialService({ journal: store, cases, planning, workflows, domains, executor: { enqueue: id => queued.push(id) } });
  const run = workflows.start(researchWorkflow(f), { idempotencyKey: 'topic-batch', dispatch: false });
  const claim = workflows.claim(run.id);
  const topics = [{ title: 'City paths' }, { title: 'Seasonal hours' }, { title: 'Accessibility' }];
  const ready = workflows.handoff(run.id, { expectedRevision: claim.run.revision, attemptId: claim.attempt.id,
    result: { status: 'completed', summary: 'Three ideas', topics, artifacts: [] } });
  assert.equal(snapshot().ideas.length, 3);
  const accepted = workflows.review(run.id, { expectedRevision: ready.revision, actionDigest: ready.reviewDigest, choice: 'accept' });
  const lifecycle = await activate();
  const inputs = [];
  for (const [index, slug] of ['city-paths', 'seasonal-hours'].entries()) {
    const idea = snapshot().ideas.find(i => i.title === topics[index].title);
    const { outcome } = await send('select', selected(idea, lifecycle));
    const plan = { outcomeId: outcome.id, stageId: 'check', expectedRevision: outcome.revision };
    const input = { plan, slug, brief: idea.title, agentId: 'manager', agentRevision: 1,
      actionDigest: ready.reviewDigest, expectedRevision: accepted.revision };
    inputs.push(input);
    await assert.rejects(service.assign(run.id, { ...input, plan: { ...plan, stageId: 'unknown' } }), rejected);
    const { record } = await service.assign(run.id, input);
    assert.equal(record.article.plan.ideaId, idea.id);
    assert.equal(record.article.plan.topicIndex, index);
    assert.equal(record.article.slug, slug);
    assert.deepEqual(snapshot().outcomes.find(item => item.id === outcome.id).stages[0].caseIds, [record.id]);
    assert.equal((await service.assign(run.id, input)).duplicate, true);
  }
  assert.equal(new Set(queued).size, 2);
  assert.equal(queued.length, 2);
  assert.equal(snapshot().ideas.filter(i => i.status === 'open').length, 1);
  assert.equal((await service.assign(run.id, inputs[0])).record.id, queued[0]);
  const developerIds = query => readTrace(query, dir).stages.filter(s => s.kind === 'developer').map(s => s.caseId);
  assert.deepEqual(developerIds({ run: run.id }), queued);
  for (const id of queued) assert.deepEqual(developerIds({ case: id }), [id]);
});

test('automatic selection cannot treat a recommendation or agent rationale alone as evidence', async t => {
  const { send, activate, snapshot } = fixture(t);
  const lifecycle = await activate({ ...definition, autoSelect: {
    issue: 'hours', limit: 3, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
  } });
  const result = await send('idea', { title: 'Unconfirmed hours', issue: 'hours', lifecycleId: lifecycle.id, suggestion: 'High priority' });
  assert.equal(result.idea.status, 'open');
  assert.equal(snapshot().outcomes.length, 0);
});

test('rejects invalid input and cannot reopen a dismissed Idea over a newer open item for the same issue', async t => {
  const { send, snapshot } = fixture(t);
  for (const input of [{ title: ' ' }, { title: ['not a title'] }, { ...issue, priority: -1 }, { ...issue, priority: 2.5 }]) {
    await assert.rejects(send('idea', input), rejected);
  }
  const { idea } = await send('idea', { ...issue, occurrenceId: 'original' });
  const { idea: dismissed } = await send('update', { ...target(idea), status: 'dismissed', note: 'Previous report declined' });
  const { idea: successor } = await send('idea', { ...issue, occurrenceId: 'latest', evidence: 'New information' });
  assert.notEqual(successor.id, dismissed.id);
  await assert.rejects(send('update', { ...target(dismissed), status: 'open' }), rejected);
  assert.deepEqual(snapshot().ideas.filter(i => i.status === 'open').map(i => i.id), [successor.id]);
});

test('a linked Case follows the next attempt and cannot reuse approval of a prior attempt', async t => {
  const { send, a, cases, activate, progress, dir } = fixture(t, true);
  const lifecycle = await activate();
  const { idea } = await send('idea', issue);
  let { outcome } = await send('select', selected(idea, lifecycle));
  const stageId = 'check';
  const base = { domainId: a, projectId: a, workflowId: 'development' };
  const makeApproval = digest => ({ status: 'accepted', evidence: { digest }, decision: { choice: 'accept', actionDigest: digest } });
  const first = cases.create(base, 'first-attempt').record;
  cases.update(first.id, makeApproval('first'), 'Initial approval');
  outcome = await progress(outcome, 'evidence', { stageId, caseId: first.id });
  const next = cases.create({ ...base, recoveryOf: first.id }, 'next-attempt').record;
  await assert.rejects(progress(outcome, 'submit', { stageId }), { status: 409 });
  cases.update(next.id, makeApproval('second'), 'Updated approval');
  await assert.rejects(progress(outcome, 'submit', { stageId }), { status: 409 });
  assert.equal(readTrace({ case: first.id }, dir).continuedBy, next.id);
  assert.equal(readTrace({ case: next.id }, dir).recoveryOf, first.id);
});
