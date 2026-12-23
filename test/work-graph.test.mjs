import test from 'node:test';
import assert from 'node:assert/strict';
import { graphIndex, workGraph } from '../examples/home-lab/public/graph-model.js';

function delivery() {
  const plan = { id: 'plan', domainId: 'site', deliveryMode: 'phased', status: 'design_review',
    title: 'Release', planDigest: 'frozen', research: { sources: ['main.js'] },
    design: { changes: ['Build', 'Publish'].map(title => ({ title, files: ['main.js'] })) } };
  const state = { cases: [plan] };
  const child = { id: 'part', domainId: 'site', deliveryPart: { parentId: 'plan', index: 0, planDigest: 'frozen' } };
  return { state, plan, child, read: (id = 'plan') => workGraph(state, 'case', id) };
}

test('Designer requests and reviewed answers stay connected to the first design across revisions', () => {
  const { state, plan, read } = delivery();
  const workflow = (id, status) => ({ id, domainId: 'site', definition: { name: id, steps: [
    { id: 'check', kind: 'owner-review', name: 'Owner review' }
  ] }, status, stepIndex: 0 });
  const reply = workflow('answer', 'waiting_review');
  state.workflowRuns = [workflow('layout', 'accepted'), reply];
  state.designRequests = [{ domainId: 'site', caseId: plan.id, runId: reply.id }];
  Object.assign(plan, { designSource: { runId: 'layout', direction: 'A' }, status: 'waiting_answer',
    designQuestion: 'Which focus state?', design: undefined });
  assert.equal(read().focus.href, '#run/answer');
  assert.equal(workGraph(state, 'run', 'answer').href, '#run/layout');
  assert.equal(workGraph(state, 'run', 'layout').focus.tone, 'review');
  reply.status = 'accepted';
  assert.match(read().focus.detail, /accepted separately/);
  const revised = { ...delivery().plan, id: 'next', recoveryOf: plan.id,
    designSource: { runId: 'answer', direction: 'Focus', requestCaseId: plan.id } };
  plan.continuedBy = revised.id;
  state.cases.push(revised);
  state.designRoutes = [{ domainId: 'site', id: reply.id, caseId: revised.id, status: 'linked' }];
  const graph = workGraph(state, 'run', 'layout');
  assert.equal(graph.focus.href, '#case/next');
  assert.equal(graph.focus.key, 'approval');
  assert.deepEqual(read(revised.id), { ...graph, source: '#case/next', view: '#graph/case/next' });
  assert.deepEqual(graph.nodes.slice(0, 5).map(n => n.key), ['start', 'layout/check', 'question/plan', 'answer/check', 'brief']);
  assert.equal(graphIndex(state).length, 1);
  state.designRequests[0].domainId = 'unrelated';
  assert.ok(!read().nodes.find(n => n.href === '#run/answer'));
});

test('a paused implementation points to the question while later changes stay gated', () => {
  const { state, plan, child, read } = delivery();
  plan.planApproval = { actionDigest: 'frozen' };
  plan.status = 'implementing';
  state.cases.push({ ...child, status: 'waiting_answer', question: 'Choose a label.' });
  assert.equal(read().overall.label, 'Needs your answer');
  assert.equal(read().focus.detail, 'Choose a label.');
  assert.equal(read().focus.href, '#case/part');
  assert.equal(read().focus.gates[0].tone, 'review');
  assert.equal(read().nodes.at(-1).tone, 'waiting');
});

test('an oversized child points to recheck and returns to review on the same node', () => {
  const { state, plan, child, read } = delivery();
  plan.planApproval = { actionDigest: 'frozen' };
  plan.status = 'implementing';
  state.cases.push({ ...child, status: 'failed', canRecheck: true });
  assert.equal(read().focus.label, 'Patch too large');
  assert.match(read().focus.detail, /Recheck saved work/);
  Object.assign(state.cases[1], { status: 'review_ready', canRecheck: false });
  assert.equal(read().focus.label, 'Needs review');
  assert.equal(read().focus.href, '#case/part');
  assert.equal(read().progress, '0 of 2 merged');
});

test('planning grows into actual workers, checks and merge dependencies without counting retired retries', () => {
  const { state, plan, child, read } = delivery();
  assert.equal(read().focus.key, 'approval');
  assert.equal(read().nodes.filter(n => n.planned).length, 2);
  plan.planApproval = { actionDigest: 'frozen' };
  plan.status = 'implementing';
  state.cases.push({ ...child, status: 'failed', continuedBy: 'second' });
  const second = { ...child, id: 'second', recoveryOf: child.id, status: 'review_ready',
    summary: 'WORKCHOIR_BLOCKED — Build tool missing.\nPrivate output',
    evidence: { checks: [{ status: 'fail', independent: true, name: 'Reported blocker' }] } };
  state.cases.push(second);
  const graph = read();
  assert.equal(graph.overall.label, 'Blocked');
  assert.equal(graph.focus.detail, 'Build tool missing.');
  assert.equal(graph.focus.attempts.length, 2);
  assert.equal(graph.focus.href, '#case/second');
  assert.equal(graph.nodes.at(-1).detail, 'Waiting for change 1 to merge into main.');
  assert.equal(read(child.id).href, '#case/plan');
  assert.equal(read('second').focus.key, graph.focus.key);
  assert.equal(graph.progress, '0 of 2 merged');
  second.evidence.checks = [];
  assert.equal(read().overall.tone, 'review');
  second.status = 'accepted';
  assert.equal(read().focus.label, 'PR required');
  second.release = { state: 'waiting_ci', pr: { number: 8, headSha: 'head' }, commitSha: 'head',
    observation: { missingChecks: ['build'] } };
  assert.equal(read().focus.label, 'Waiting for CI');
  assert.ok(read().focus.facts.includes('build · Not reported'));
  second.release.state = 'merged';
  assert.equal(read().progress, '0 of 2 merged');
  second.release.pr.mergeSha = 'merge';
  assert.equal(read().progress, '0 of 2 merged', 'PR fields alone cannot prove approval');
  plan.delivery = { verifiedCount: 1, changes: [{ id: second.id, verified: true }, {}] };
  assert.equal(read().progress, '1 of 2 merged');
  assert.equal(read().focus.number, 2);
  assert.equal(read().nodes.find(n => n.number === 1).gates.every(g => g.tone === 'done'), true);
  plan.status = 'delivery_paused';
  assert.equal(read().overall.label, 'Paused');
});

test('the graph keeps the product goal visible and asks for evidence after all merges', () => {
  const { state, plan, child, read } = delivery();
  Object.assign(plan, { implementationGoal: 'Change the public homepage.', objective: 'Prepare a brief.',
    planApproval: { actionDigest: 'frozen' }, status: 'outcome_review' });
  for (const index of [0, 1]) state.cases.push({ ...child, id: 'child-' + index, status: 'accepted',
    deliveryPart: { ...child.deliveryPart, index }, release: { state: 'merged', commitSha: 'head',
      pr: { number: index + 1, headSha: 'head', mergeSha: 'merge-' + index } } });
  plan.delivery = { verifiedCount: 2, finalMerge: 'merge-1', changes: [0, 1].map(i => ({ id: 'child-' + i, verified: true })) };
  assert.equal(read().nodes.find(n => n.key === 'brief').detail, plan.implementationGoal);
  assert.equal(read().progress, '2 of 2 merged');
  assert.equal(read().focus.key, 'outcome');
  assert.equal(read().overall.tone, 'review');
  Object.assign(plan, { status: 'delivered', outcomeReview: { merge: 'merge-1' } });
  assert.equal(read().overall.label, 'Verified');
});

test('an archived root stays reachable from history without hiding an active child', () => {
  const { state, plan, child, read } = delivery();
  plan.archive = { archived: true };
  assert.equal(graphIndex(state).length, 0);
  assert.equal(read().href, '#case/plan');
  state.cases.push({ ...child, status: 'queued' });
  assert.equal(graphIndex(state).length, 1);
  assert.ok(read().nodes.some(node => node.href === '#case/part'));
});

test('missing evidence, ambiguous children, unrelated domains and retry cycles cannot imply progress', () => {
  const { state, child, plan, read } = delivery();
  plan.status = 'implementing';
  state.cases.push({ ...child, domainId: 'other', status: 'failed' });
  assert.equal(read().nodes.at(-2).planned, true);
  assert.equal(read(child.id), null);
  state.cases.push({ ...child, id: 'a' }, { ...child, id: 'b' });
  assert.equal(read().overall.tone, 'blocked');
  plan.continuedBy = 'plan';
  plan.recoveryOf = 'plan';
  assert.equal(read(), null);
  assert.equal(read('missing'), null);
});

function prepared(id) {
  return { id, domainId: 'blog', status: 'accepted', scheduledOccurrence: '2026-01-01', stepIndex: 1,
    definition: { name: 'Research', steps: [{ name: 'Propose', id: 'a', kind: 'agent', agentId: 'writer' },
      { name: 'Decide', id: 'b', kind: 'owner-review' }] },
    attempts: [{ stepId: 'a', id: 'first', status: 'completed' }, { stepId: 'a', id: 'retry', status: 'completed' }],
    results: [{ stepId: 'a', attemptId: 'retry', output: { status: 'completed' } }] };
}

test('one accepted proposal can branch into multiple independent publications, then follow verified social work', () => {
  const source = prepared('proposal');
  const social = { ...prepared('drafts'), status: 'waiting_review', input: { developerCaseId: 'post-a' } };
  const state = { cases: [], workflowRuns: [source, social], publications: [], agents: [{ id: 'writer', domainId: 'blog', name: 'Editor' }] };
  const read = () => workGraph(state, 'run', source.id);
  assert.equal(read().nodes[0].title, 'Scheduled run');
  assert.equal(read().nodes[1].role, 'Editor');
  assert.equal(read().nodes[1].attempts.length, 2);
  assert.equal(read().overall.label, 'Complete');
  for (const id of ['post-a', 'post-b']) state.cases.push({ id, domainId: 'blog', title: 'Post', article: { runId: source.id }, status: 'accepted' });
  const branches = read().nodes.filter(n => n.title === 'Post');
  assert.equal(branches.length, 2);
  assert.deepEqual(branches[0].after, branches[1].after);
  assert.equal(read().overall.tone, 'waiting');
  assert.equal(workGraph(state, 'run', social.id).href, '#run/drafts');
  state.publications.push({ id: 'post-a', domainId: 'blog', state: 'published', socialRunId: 'drafts' });
  assert.equal(workGraph(state, 'run', social.id).href, '#run/proposal');
  assert.equal(workGraph(state, 'case', 'post-b').focus.key, 'drafts/b');
  assert.deepEqual(read().nodes.find(n => n.key === 'drafts/a').after, ['page/post-a']);
  social.input.developerCaseId = 'different';
  assert.equal(read().overall.tone, 'blocked');
  assert.equal(workGraph(state, 'run', social.id).href, '#run/drafts');
});

test('a live workflow follows the pinned steps, owner questions and terminal no-change handoffs', () => {
  const run = prepared('author');
  const state = { workflowRuns: [run] };
  const read = () => workGraph(state, 'run', run.id);
  run.status = 'waiting_answer';
  run.stepIndex = 0;
  run.results[0].output.openQuestions = [{ blocking: true, question: 'Choose a language' }];
  assert.equal(read().focus.detail, 'Choose a language');
  assert.equal(read().nodes.at(-1).tone, 'waiting');
  run.status = 'no_change';
  assert.equal(read().nodes.length, 2);
  assert.equal(read().overall.label, 'No change');
});

test('a code Case branches from its originating worker attempt, not from the last review', () => {
  const run = prepared('dev');
  const state = { workflowRuns: [run], cases: [{ id: 'case', domainId: 'blog', workflowRunId: run.id,
    sourceAttemptId: 'retry', status: 'review_ready', title: 'Patch' }] };
  const graph = workGraph(state, 'case', 'case');
  assert.deepEqual(graph.focus.after, ['dev/a']);
  assert.equal(graph.overall.tone, 'review');
});

test('grouped work links to one root per workflow across retries, even when titles match', () => {
  const { state, plan, child } = delivery();
  state.cases.unshift({ ...child, id: 'later', recoveryOf: child.id, status: 'failed' }, { ...child, continuedBy: 'later' });
  state.cases.push({ ...plan, id: 'other', domainId: 'separate' });
  const all = graphIndex(state);
  assert.equal(all.length, 2);
  assert.equal(graphIndex(state, 'site').length, 1);
  const primary = all.find(g => g.domainId === 'site');
  assert.equal(primary.view, '#graph/case/plan');
  assert.equal(primary.overall.tone, 'blocked');
  assert.equal(primary.focus.attempts.length, 2);
});
