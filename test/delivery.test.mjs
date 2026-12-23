import test from 'node:test';
import assert from 'node:assert/strict';
import { developerModels, developerSelection } from '../lib/developer-models.mjs';
import { Store } from '../lib/store.mjs';
import { Delivery, phased, planDigest, planPrompt, readScope, revisionTarget, readResearch, researchSchema, readDesign, requirePriorMerge, deliveryProgress, confirmedOutcome, canPlan } from '../lib/delivery.mjs';
import { outcomeChecks, recoverCase, recoveryOptions } from '../lib/development.mjs';
import { codexArguments, Executor } from '../lib/executor.mjs';

const project = { enabled: true, githubRepository: 'example-owner/demo', executor: 'codex', release: { enabled: true } };
const task = { projectId: 'site', domainId: 'site', repositoryBindingId: 'one', bindingDigest: 'bound',
  context: 'project-work', workflowId: 'development', expectedOutcome: 'implementation', deliveryMode: 'phased',
  executor: 'codex', objective: 'Implement a feature', title: 'Feature', baseCommit: 'a'.repeat(40) };
const change = { title: 'Add API', objective: 'Implement the new handler', files: ['handler.js', 'test.js'], validation: 'Exercise the handler' };
const design = { decisions: 'Use an independently testable handler.', changes: [change, { ...change, title: 'Integrate the handler' }] };

function fixture(t) {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const queued = [];
  const executor = { store, enqueue: id => queued.push(id), projectFor: () => project, verifyAttachments: async () => {},
    sources: { verify: async () => {} }, applications: new Set(), reviews: new Set() };
  const root = store.create(task, 'design-fixture').record;
  const research = { findings: 'There is a single handler.', sources: ['handler.js'] };
  const plan = store.update(root.id, { status: 'design_review', design, research, planDigest: planDigest({ ...root, design, research }) }, 'Ready');
  const service = new Delivery(executor, true);
  const approve = { expectedRevision: plan.revision, action: 'approve', actionDigest: plan.planDigest };
  function merged(id, mergeSha) {
    const patch = 'scope-' + id;
    const commitSha = 'c'.repeat(40);
    return store.update(id, { status: 'accepted', decision: { choice: 'accept', actionDigest: patch },
      evidence: { digest: patch }, release: { state: 'merged', actionDigest: patch, baseBranch: 'main', commitSha,
        pr: { number: 10, headSha: commitSha, mergeSha } } }, 'Simulated merge');
  }
  return { store, executor, queued, plan, service, approve, merged };
}

test('planning is read-only and requires actual source references, reviewable scope and a supported profile', () => {
  assert.ok(codexArguments('/checkout', true).includes('read-only'));
  assert.ok(codexArguments('/checkout').includes('workspace-write'));
  assert.deepEqual(phased(project, task), { deliveryMode: 'phased' });
  assert.throws(() => phased({ ...project, release: {} }, task), { code: 'phased_unavailable' });
  assert.throws(() => readResearch('{"findings":"x","sources":["invented"]}', []), { code: 'invalid_research' });
  assert.throws(() => readResearch('{"findings":"x","sources":["file.js"]}', [{ path: 'file.js' }], { files: [{ path: 'brief.md' }] }),
    { code: 'invalid_research' });
  assert.deepEqual(readDesign(JSON.stringify(design)), design);
  for (const files of [['../outside.js'], ['.git/config'], ['src/**'], ['audit.md'], ['credentials'], ['.env'], []]) {
    assert.throws(() => readDesign(JSON.stringify({ decisions: 'x', changes: [{ ...change, files }] })), { code: 'invalid_plan' });
  }
  assert.throws(() => readDesign('Only an audit'), { code: 'invalid_plan' });
  assert.throws(() => readDesign(JSON.stringify({ ...design, changes: Array(9).fill(change) })), { code: 'invalid_plan' });
});

test('phased questions require a fresh owner answer and continue only the current change once', async t => {
  const { store, executor, queued, plan, service, approve } = fixture(t);
  await service.decide(plan.id, approve);
  const id = queued[0];
  const summary = 'WORKCHOIR_BLOCKED\n\n' + 'context '.repeat(600) + 'Which label should be used?';
  const blocked = store.update(id, { status: 'waiting_answer', summary, feedback: 'An earlier answer' });
  assert.equal(revisionTarget(store.get(plan.id), store).changeId, id);
  service.advance();
  assert.deepEqual(queued, [id]);
  const input = { expectedBase: plan.baseCommit, expectedRevision: blocked.revision, mode: 'prepare' };
  const respond = note => recoverCase({ executor, id, codexAvailable: true, input: { ...input, note },
    releases: { running: new Set() }, editorial: { pending: new Set() } });
  for (const note of [undefined, '', '  ']) await assert.rejects(respond(note), { code: 'answer_required' });
  const result = await respond('  Use the short label. ');
  assert.equal(result.record.feedback, 'Use the short label.');
  assert.equal(result.record.priorSummary, summary);
  assert.equal(result.record.recoveryOf, id);
  assert.deepEqual(result.record.deliveryPart, blocked.deliveryPart);
  assert.equal(result.record.decision, null);
  assert.equal((await respond('  Use the short label. ')).duplicate, true);
  await assert.rejects(respond('Different answer'), { code: 'already_continued' });
  assert.deepEqual(queued, [id, result.record.id]);
});

test('one approved queue entry per change across polls and restarts, no decisions or releases copied', async t => {
  const { store, executor, queued, plan, service, approve, merged } = fixture(t);
  service.advance();
  assert.equal(queued.length, 0);
  assert.deepEqual(recoveryOptions(plan), []);
  await assert.rejects(service.decide(plan.id, { ...approve, actionDigest: 'wrong' }), { code: 'stale_plan' });
  await service.decide(plan.id, approve);
  await assert.rejects(service.decide(plan.id, approve), { code: 'stale_plan' });
  const first = store.get(queued[0]);
  assert.equal(first.expectedBase, plan.baseCommit);
  assert.equal(first.deliveryPart.index, 0);
  assert.equal(first.decision, null);
  assert.equal(first.release, undefined);
  const failures = files => outcomeChecks(first, { files }).filter(item => item.status === 'fail').map(item => item.name);
  assert.ok(failures(['audit.md']).includes('Implementation scope'));
  assert.ok(failures(['other.js']).includes('Approved change scope'));
  assert.deepEqual(failures(['handler.js']), []);
  for (const state of ['waiting_ci', 'waiting_review', 'blocked', 'closed', 'reconciliation_required']) {
    store.update(first.id, { release: { state } }, 'Observation');
    service.advance();
    assert.equal(queued.length, 1);
  }
  const merge = 'd'.repeat(40);
  merged(first.id, merge);
  const restarted = new Delivery(executor, true);
  restarted.advance();
  restarted.advance();
  assert.equal(queued.length, 2);
  const second = store.get(queued[1]);
  assert.equal(second.deliveryPart.previousMerge, merge);
  assert.equal(second.expectedBase, undefined);
  assert.equal(second.decision, null);
  assert.equal(second.release, undefined);
  merged(second.id, 'e'.repeat(40));
  restarted.advance();
  const pending = store.get(plan.id);
  assert.equal(pending.status, 'outcome_review');
  const verify = { ...approve, action: 'verify', expectedRevision: pending.revision, merge: 'e'.repeat(40),
    observed: 'The site responds with the new greeting.', evidence: 'Smoke report 12' };
  await assert.rejects(restarted.decide(plan.id, { ...verify, evidence: ' ' }), { code: 'outcome_evidence' });
  await assert.rejects(restarted.decide(plan.id, { ...verify, merge }), { code: 'stale_plan' });
  const result = await new Delivery(executor, false).decide(plan.id, verify);
  assert.equal(result.status, 'delivered');
  assert.equal(result.outcomeReview.evidence, verify.evidence);
  assert.equal(result.outcomeReview.merge, verify.merge);
  assert.equal(canPlan(result), false);
  await assert.rejects(restarted.decide(plan.id, verify), { code: 'stale_plan' });
  assert.equal(queued.length, 2);
});

test('Developer selection uses only listed models, supported effort values and explicit CLI overrides', async () => {
  const models = await developerModels([{ slug: 'test-codex', visibility: 'list', description: 'private',
    supported_reasoning_levels: [{ effort: 'high' }, { effort: 'high' }, { effort: 'unknown' }] },
  { slug: 'hidden', visibility: 'hide' }, { slug: '--invalid', visibility: 'list' }]);
  assert.deepEqual(models, [{ model: 'test-codex', efforts: ['high'] }]);
  const chosen = { model: 'test-codex', reasoningEffort: 'high' };
  assert.deepEqual(developerSelection({ developerModel: chosen }, models), { developerModel: chosen });
  assert.deepEqual(developerSelection({ developerModel: null }, models, chosen), {});
  assert.deepEqual(developerSelection({}, models, chosen), { developerModel: chosen });
  for (const bad of [{ model: 'hidden' }, { ...chosen, reasoningEffort: 'xhigh' }, { model: '--invalid' }]) {
    assert.throws(() => developerSelection({ developerModel: bad }, models), { code: 'invalid_developer_model' });
  }
  assert.ok(!codexArguments('/checkout').includes('--model'));
  for (const readOnly of [true, false]) {
    const args = codexArguments('/checkout', readOnly, undefined, chosen);
    assert.deepEqual(args.slice(args.indexOf('--model'), -3), ['--model', 'test-codex', '-c', 'model_reasoning_effort="high"']);
  }
});

test('a missing outcome can start a fresh read-only plan from legacy merged history without copying approvals', async t => {
  const { service, store, executor, queued, plan, approve, merged } = fixture(t);
  await service.decide(plan.id, approve);
  merged(queued[0], 'b'.repeat(40));
  service.advance();
  merged(queued[1], 'c'.repeat(40));
  service.advance();
  const old = store.update(plan.id, { status: 'delivered' }, 'Legacy record');
  assert.ok(canPlan(old));
  const command = { expectedRevision: old.revision, expectedBase: 'd'.repeat(40),
    implementationGoal: 'Connect the handler to the public page.', note: 'The preview was private.' };
  await assert.rejects(service.startFrom(plan.id, { ...command, note: '' }), { code: 'direction_required' });
  const selection = { model: 'demo', reasoningEffort: 'high' };
  executor.developerModels = [{ model: 'demo', efforts: ['high'] }];
  const followup = await service.startFrom(plan.id, { ...command, developerModel: selection });
  assert.deepEqual(followup.developerModel, selection);
  assert.equal(followup.implementationGoal, command.implementationGoal);
  assert.equal(followup.planContext.previousMerge, 'c'.repeat(40));
  assert.equal(followup.planApproval, undefined);
  assert.equal(followup.recoveryOf, plan.id);
  assert.ok(planPrompt(followup).includes(command.implementationGoal));
  assert.notEqual(planDigest(followup), planDigest({ ...followup, developerModel: undefined }));
  assert.notEqual(planDigest(followup), planDigest({ ...followup, implementationGoal: undefined }));
});

test('a missing merge identity or an altered head pauses the series without scheduling a worker', async t => {
  const { store, queued, plan, service, approve, merged } = fixture(t);
  await service.decide(plan.id, approve);
  const item = merged(queued[0], null);
  assert.throws(() => requirePriorMerge(item), { code: 'merge_unverified' });
  item.release.pr.mergeSha = 'a'.repeat(40);
  item.release.pr.headSha = 'f'.repeat(40);
  assert.throws(() => requirePriorMerge(item), { code: 'merge_unverified' });
  service.advance();
  assert.equal(store.get(plan.id).status, 'delivery_paused');
  assert.equal(queued.length, 1);
});

test('a merged standalone brief can seed a plan without reopening the release or copying approval', async t => {
  const { service, store, queued, merged } = fixture(t);
  const source = store.create({ ...task, deliveryMode: 'single' }, 'merged-source').record;
  const original = merged(source.id, 'd'.repeat(40));
  const command = { expectedBase: 'd'.repeat(40), expectedRevision: original.revision };
  const plan = await service.startFrom(original.id, command);
  assert.equal((await service.startFrom(original.id, command)).id, plan.id);
  assert.equal(queued.length, 1);
  assert.equal(plan.briefFrom, source.id);
  assert.equal(plan.deliveryMode, 'phased');
  assert.equal(plan.decision, null);
  assert.equal(plan.release, undefined);
  assert.deepEqual(store.get(source.id), original);
  assert.equal(canPlan({ ...original, release: { state: 'reconciliation_required' } }), false);
  assert.equal(canPlan({ ...original, article: {} }), false);
});

test('research uses the captured checkout, verified dependency paths and separate brief references', () => {
  const repository = [{ path: 'README.md' }, { path: 'site.js' }, { path: 'alias', type: 'symlink' }];
  const context = { files: [{ path: 'README.md' }, { path: 'spec.md' }] };
  const options = { checkoutPath: '/private/copy', contextPath: '/private/context',
    dependencies: [{ path: 'themes/layout', pin: 'a'.repeat(40), files: ['post.html'] }] };
  const schema = researchSchema(repository, context, options.dependencies);
  assert.deepEqual(schema.properties.sources.items.enum, ['README.md', 'site.js', 'themes/layout/post.html']);
  assert.deepEqual(schema.properties.attachments.items.enum, ['README.md', 'spec.md']);
  const cite = (sources, attachments) => readResearch(JSON.stringify({ findings: 'Evidence', sources, attachments }), repository, context, options);
  const proof = cite(['./README.md', '/private/copy/site.js:3:7', 'themes/layout/post.html#L1-L5', 'site.js'], ['/private/context/README.md']);
  assert.deepEqual(proof.sources, ['README.md', 'site.js', 'themes/layout/post.html']);
  assert.deepEqual(proof.attachments, ['README.md']);
  assert.deepEqual(proof.pins, [{ path: 'themes/layout', pin: 'a'.repeat(40) }]);
  assert.deepEqual(cite(['site.js', 'spec.md']).attachments, ['spec.md']);
  assert.throws(() => readResearch('not JSON', repository), { code: 'invalid_research' });
  assert.throws(() => readResearch('{"sources":["site.js"]}', repository), { code: 'invalid_research' });
  assert.throws(() => cite(['README.md']), { code: 'invalid_research' });
  assert.throws(() => cite(['site.js'], ['site.js']), { code: 'invalid_research' });
  assert.throws(() => cite(['site.js'], []), { code: 'invalid_research' });
  for (const bad of ['alias', 'unrelated/README.md', '/private/copy-other/site.js', '../site.js', 'themes/layout/unknown.html',
    '/private/owner/private-diagnostic-marker', 'themes/layout', 'themes/layout/*.html', 'https://example.org/site.js', { path: 'site.js' }]) {
    assert.throws(() => cite(['site.js', bad], ['spec.md']), error =>
      error.code === 'invalid_research' && /source 2/.test(error.message) && !error.message.includes('private-diagnostic-marker'));
  }
  assert.throws(() => cite(Array(50).fill('site.js'), ['spec.md']), { code: 'invalid_research' });
});

test('large catalogs omit the enum while still checking every file in the response', () => {
  const repository = Array.from({ length: 400 }, (_, i) => ({ path: 'src/' + i + '.js' }));
  assert.deepEqual(researchSchema(repository).properties.sources.items, { type: 'string' });
  assert.deepEqual(readResearch('{"findings":"x","sources":["src/399.js"]}', repository).sources, ['src/399.js']);
  assert.throws(() => readResearch('{"findings":"x","sources":["src/400.js"]}', repository), { code: 'invalid_research' });
});

test('planning preserves long findings, decisions and verification instructions within a per-response limit', () => {
  const long = 'Detailed evidence. '.repeat(800) + 'Résumé ✓';
  const research = { findings: long, sources: ['handler.js'] };
  const proposal = { decisions: long, changes: [{ ...change, objective: long, validation: long }] };
  assert.deepEqual(readResearch(JSON.stringify(research), [{ path: 'handler.js' }]), research);
  assert.deepEqual(readDesign(JSON.stringify(proposal)), proposal);
  for (const [parse, code] of [[readResearch, 'invalid_research'], [readDesign, 'invalid_plan']]) {
    const raw = 'private'.padEnd(65537, 'x');
    assert.throws(() => parse(raw, []), error =>
      error.code === code && /65537.*65536/.test(error.message) && !error.message.includes('private'));
  }
});

test('missing, non-text and blank findings are distinguishable from broken JSON or oversized responses', () => {
  const parse = findings => readResearch(JSON.stringify({ findings, sources: ['handler.js'] }), [{ path: 'handler.js' }]);
  assert.throws(() => parse(undefined), { code: 'invalid_research', message: /missing/i });
  assert.throws(() => parse([]), { code: 'invalid_research', message: /text/i });
  assert.throws(() => parse('   '), { code: 'invalid_research', message: /blank/i });
  assert.throws(() => readResearch('', []), { code: 'invalid_research', message: /no response/i });
  assert.throws(() => readResearch('{"findings":', []), { code: 'invalid_research', message: /unreadable/i });
});

test('unavailable Codex leaves the original plan ready for approval and explains how to recover', async t => {
  const { store, executor, queued, plan, approve, service } = fixture(t);
  const offline = new Delivery(executor, false);
  const unavailable = { code: 'executor_unavailable', message: /Codex.*restart/i };
  await assert.rejects(offline.startFrom(plan.id, { expectedRevision: plan.revision }), unavailable);
  await assert.rejects(offline.decide(plan.id, approve), unavailable);
  assert.deepEqual(store.get(plan.id), plan);
  assert.equal(queued.length, 0);
  await service.decide(plan.id, approve);
  assert.equal(queued.length, 1);
  const current = store.get(plan.id);
  const paused = await offline.decide(plan.id, { ...approve, action: 'pause', expectedRevision: current.revision });
  await assert.rejects(offline.decide(plan.id, { ...approve, action: 'resume', expectedRevision: paused.revision }), unavailable);
  assert.equal(store.get(plan.id).status, 'delivery_paused');
  assert.equal(queued.length, 1);
});

test('uncertain or missing scope replies cannot authorize implementation', () => {
  for (const invalid of ['', 'null', 'retry', '{}', '{"action":"retry"}', '{"action":"retry","reason":""}', '{"action":"approve","reason":"ok"}']) {
    assert.throws(() => readScope(invalid), { code: 'invalid_scope' });
  }
  assert.deepEqual(readScope('{"action":"retry","reason":"  Fits.  "}'), { action: 'retry', reason: 'Fits.' });
});

test('a revised plan retires the prior decision and change and needs fresh approval even after restart', async t => {
  const { store, service, executor, queued, plan, approve } = fixture(t);
  const root = await service.decide(plan.id, approve);
  const child = store.update(queued[0], { status: 'review_ready', summary: 'WORKCHOIR_BLOCKED — old build missing.' }, 'Stopped');
  const note = 'Replace the old framework with a statically checked site.';
  const revise = revisionTarget(root, store);
  const input = { expectedBase: 'b'.repeat(40), expectedRevision: root.revision, note };
  await assert.rejects(service.startFrom(root.id, input), { code: 'plan_source' });
  await assert.rejects(service.startFrom(root.id, { ...input, revise, note: ' ' }), { code: 'invalid_plan' });
  for (const tampered of [{ changeRevision: 42 }, { changeId: root.id }, { planDigest: 'wrong' }]) {
    await assert.rejects(service.startFrom(root.id, { ...input, revise: { ...revise, ...tampered } }), { code: 'stale_change' });
  }
  assert.equal(queued.length, 1);
  const next = await service.startFrom(root.id, { ...input, revise });
  assert.equal(next.expectedBase, input.expectedBase);
  assert.equal(next.revisesChange, child.id);
  assert.equal(next.planApproval, undefined);
  assert.equal(next.deliveryPart, undefined);
  assert.equal(next.planContext.direction, note);
  assert.equal(next.planContext.priorResult, child.summary);
  for (const research of [undefined, plan.research]) {
    const prompt = planPrompt(next, research);
    assert.ok(prompt.includes(note) && prompt.includes('supersedes') && prompt.includes('Read only.'));
  }
  for (const id of [root.id, child.id]) {
    assert.equal(store.successor(id).id, next.id);
    assert.throws(() => store.update(id, { status: 'accepted' }), { code: 'already_continued' });
  }
  assert.equal(store.get(root.id).planApproval.actionDigest, root.planDigest);
  assert.deepEqual(store.implementing(), []);
  const restarted = new Delivery(executor, true);
  restarted.advance();
  assert.equal(queued.length, 2);
  assert.equal(store.deliveryParts(next.id).length, 0);
  const proposal = { ...next, baseCommit: input.expectedBase, status: 'design_review', design, research: plan.research };
  const actionDigest = planDigest(proposal);
  assert.notEqual(actionDigest, planDigest({ ...proposal, planContext: { ...proposal.planContext, direction: 'Changed' } }));
  const ready = store.update(next.id, { ...proposal, planDigest: actionDigest }, 'Ready');
  await assert.rejects(restarted.decide(next.id, { ...approve, expectedRevision: ready.revision }), { code: 'stale_plan' });
  await restarted.decide(next.id, { action: 'approve', expectedRevision: ready.revision, actionDigest });
  const worker = store.get(queued[2]);
  assert.equal(worker.deliveryPart.direction, note);
  assert.equal(worker.deliveryPart.parentId, ready.id);
  assert.equal(worker.expectedBase, input.expectedBase);
  assert.equal(worker.decision, null);
});

test('plan revision refuses active changes, publication, uncertain application and races during preflight', async t => {
  const { store, service, executor, queued, plan, approve } = fixture(t);
  const root = await service.decide(plan.id, approve);
  assert.equal(revisionTarget(root, store), undefined);
  const [id] = queued;
  for (const unsafe of [{ release: { state: 'waiting_ci' } }, { application: { state: 'applying' } },
    { reconciliation: { state: 'reconciliation_required' } }, { bindingDigest: 'different' }]) {
    store.update(id, { status: 'review_ready', ...unsafe });
    assert.equal(revisionTarget(root, store), undefined);
    store.update(id, { release: null, application: null, reconciliation: null, bindingDigest: root.bindingDigest });
  }
  const input = { expectedBase: plan.baseCommit, expectedRevision: root.revision, revise: revisionTarget(root, store), note: 'New goal' };
  executor.reviews.add(id);
  await assert.rejects(service.startFrom(plan.id, input), { code: 'stale_change' });
  executor.reviews.clear();
  executor.sources.verify = async () => { store.update(id, { status: 'rework' }, 'Concurrent review'); };
  await assert.rejects(service.startFrom(plan.id, input), { code: 'stale_change' });
  assert.equal(store.successor(root.id), undefined);
  assert.equal(store.successor(id), undefined);
  assert.deepEqual(store.implementing(), [root.id]);
});

test('revision of a paused later change retains confirmed merge ancestry through a planning retry', async t => {
  const { store, service, queued, plan, approve, merged } = fixture(t);
  const root = await service.decide(plan.id, approve);
  const sha = 'e'.repeat(40);
  merged(queued[0], sha);
  service.advance();
  store.update(queued[1], { status: 'failed' });
  const paused = await service.decide(root.id, { ...approve, action: 'pause', expectedRevision: root.revision });
  const revised = await service.startFrom(root.id, { expectedBase: sha, expectedRevision: paused.revision,
    revise: revisionTarget(paused, store), note: 'Rework remaining tasks' });
  assert.equal(revised.planContext.previousMerge, sha);
  assert.equal(revised.planContext.priorChange, 2);
  const failed = store.update(revised.id, { status: 'failed' });
  const retry = await service.startFrom(failed.id, { expectedBase: sha, expectedRevision: failed.revision });
  assert.deepEqual(retry.planContext, revised.planContext);
  assert.equal(store.successor(queued[1]).id, revised.id);
  assert.equal(store.successor(queued[0]), undefined);
});

test('only consecutive verified changes advance and local checkout drift stays separate', async t => {
  const { store, service, queued, plan, approve, merged } = fixture(t);
  await service.decide(plan.id, approve);
  const first = merged(queued[0], 'b'.repeat(40));
  store.update(first.id, { reconciliation: { state: 'reconciliation_required' } });
  const read = () => deliveryProgress(store.get(plan.id), store);
  assert.equal(read().changes[0].syncPending, true);
  assert.equal(read().verifiedCount, 1);
  service.advance();
  assert.equal(queued.length, 2);
  assert.equal(store.get(queued[1]).deliveryPart.previousMerge, 'b'.repeat(40));
  merged(queued[1], 'c'.repeat(40));
  assert.equal(read().finalMerge, 'c'.repeat(40));
  for (const actionDigest of [null, undefined, '', '   ']) {
    const bad = { ...first, evidence: { digest: actionDigest }, decision: { choice: 'accept', actionDigest },
      release: { ...first.release, actionDigest } };
    assert.throws(() => requirePriorMerge(bad), { code: 'merge_unverified' });
  }
  store.update(first.id, { release: { ...first.release, actionDigest: 'another-patch' } });
  const broken = read();
  assert.equal(broken.verifiedCount, 0);
  assert.ok(broken.changes.every(item => item.reported && !item.verified));
  assert.equal(broken.finalMerge, undefined);
  assert.throws(() => confirmedOutcome(store.get(plan.id), store), { code: 'merge_unverified' });
  service.advance();
  assert.equal(store.get(plan.id).status, 'delivery_paused');
  assert.equal(queued.length, 2);
});

test('old unverified history can seed only an independent fresh plan, rechecked after preflight', async t => {
  const { store, service, executor, queued, plan, approve, merged } = fixture(t);
  await service.decide(plan.id, approve);
  const first = merged(queued[0], 'b'.repeat(40));
  const incomplete = { release: { ...first.release, actionDigest: undefined },
    decision: { choice: 'accept' }, evidence: {} };
  store.update(first.id, incomplete);
  service.advance();
  const original = store.get(plan.id);
  assert.equal(original.status, 'delivery_paused');
  assert.ok(deliveryProgress(original, store).canStartFresh);
  const input = { expectedRevision: original.revision, expectedBase: 'c'.repeat(40), note: 'Inspect the deployed version.' };
  await assert.rejects(service.startFrom(plan.id, input), { code: 'plan_source' });
  executor.sources.verify = async () => { store.update(first.id, { release: first.release, decision: first.decision, evidence: first.evidence }); };
  await assert.rejects(service.startFrom(plan.id, { ...input, fresh: true }), { code: 'plan_source' });
  store.update(first.id, incomplete);
  executor.sources.verify = async (_, task) => { assert.equal(task.expectedBase, input.expectedBase); };
  const proposal = await service.startFrom(plan.id, { ...input, fresh: true });
  assert.equal(proposal.briefFrom, original.id);
  assert.equal(proposal.recoveryOf, undefined);
  assert.equal(proposal.planContext.previousMerge, undefined);
  assert.equal(proposal.planApproval, undefined);
  assert.equal(proposal.deliveryMode, 'phased');
  assert.equal(proposal.decision, null);
  assert.equal(proposal.release, undefined);
  assert.equal(deliveryProgress(original, store).freshPlanId, proposal.id);
  assert.deepEqual(store.get(original.id), original);
  assert.equal(queued.length, 2);
});

test('a queued change and a stale Resume cannot outrun lost merge proof', async t => {
  const { store, service, queued, plan, approve, merged, executor } = fixture(t);
  await service.decide(plan.id, approve);
  const first = merged(queued[0], 'b'.repeat(40));
  service.advance();
  const next = store.get(queued[1]);
  const paused = await service.decide(plan.id, { ...approve, action: 'pause', expectedRevision: store.get(plan.id).revision });
  executor.verifyAttachments = async () => {
    store.update(first.id, { decision: null });
  };
  await assert.rejects(service.decide(plan.id, { ...approve, action: 'resume', expectedRevision: paused.revision }),
    { code: 'merge_unverified' });
  assert.equal(store.get(plan.id).revision, paused.revision);
  let dispatched = false;
  const worker = new Executor({ store, projectFor: () => { dispatched = true; return project; } });
  await worker.execute(next);
  assert.equal(dispatched, false);
  assert.equal(store.get(next.id).failureCode, 'merge_unverified');
  assert.match(store.get(next.id).error, /approval/);
});
