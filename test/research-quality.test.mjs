import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { checkCitations, assessResearch, topicResearch } from '../lib/research-quality.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { editorialWorkflow, WorkflowService, workflowDigest } from '../lib/domain-workflows.mjs';
import { createWorkflowActivities } from '../lib/workflow-engine.mjs';

const url = 'https://research.example/blog/release';
const evidence = 'The team enabled export for all test environments.';
const page = { url, title: 'Release notes', kind: 'article', text: evidence, publishedAt: '2026-06-01', retrievedAt: '2026-06-04T00:00:00Z' };
const capture = { sources: [page], failures: [], capturedAt: page.retrievedAt };
const topic = { title: 'Testing the export workflow', angle: 'Which steps need manual review?', evidence, sourceUrls: [url] };
const output = { status: 'completed', summary: 'A new source for a practical guide.', citations: [{ url }], topics: [topic], artifacts: [] };
const definition = editorialWorkflow({ domainId: 'publisher', researchAgentId: 'editor', contentAgentId: 'editor', sourceUrls: [url] });
const research = definition.steps[0];
function report(result, captured = capture, prior = []) {
  return assessResearch(result, captured, checkCitations(result, captured, research), prior);
}

test('citation coverage uses unique exact source URLs and refuses unknown topic references in later drafts', () => {
  const quality = report({ ...output, citations: [{ url }, { url }] });
  assert.deepEqual(quality, { verdict: 'supported', capturedPages: 1, failedPages: 0, citedPages: 1, articleCitations: 1, datedCitations: 1, warnings: [], topics: [{ index: 1, flags: [] }] });
  const unapproved = { ...output, topics: [{ ...topic, sourceUrls: [url + '/not-captured'] }] };
  // Previously activated sequences may still include a pre-publication draft.
  const legacyDraft = { id: 'social-drafts', outputContract: { requiredFields: ['summary', 'topics'], maxTopics: 3 } };
  for (const step of [...definition.steps.filter(item => item.kind === 'agent'), legacyDraft]) {
    assert.throws(() => checkCitations(unapproved, capture, step), { code: 'unverified_citation' });
  }
  assert.equal(topicResearch({ ...research, outputContract: { requiredFields: ['summary'] } }), false);
  assert.equal(topicResearch(definition.steps[1]), false);
});

test('fresh retrieval cannot turn stale, future or undated pages into fresh evidence', () => {
  const result = { ...output, citations: [{ url, observedAt: page.retrievedAt, publishedAt: page.retrievedAt }] };
  const quality = publishedAt => report(result, { ...capture, sources: [{ ...page, publishedAt }] });
  assert.match(quality('2020-04-04').warnings.join(' '), /90 days/);
  assert.match(quality('2030-04-04').warnings.join(' '), /later than retrieval/);
  const oldSnapshot = report(result, { sources: [{ url, text: evidence }], failures: [{ url: 'https://unavailable.example/' }] });
  assert.equal(oldSnapshot.verdict, 'needs_review');
  assert.equal(oldSnapshot.datedCitations, 0);
  assert.equal(oldSnapshot.failedPages, 1);
  assert.match(oldSnapshot.warnings.join(' '), /Retrieval time/);
  assert.match(oldSnapshot.warnings.join(' '), /article/);
});

test('unsupported numbers, unmatched excerpts and repeated titles flag review without claiming semantic accuracy', () => {
  const suspicious = { title: 'Testing the export workflow!', angle: 'Teams saved 80% of engineering time.', evidence: 'The service delivered 80% faster reviews.', sourceUrls: [url] };
  const feed = { url: 'https://research.example/rss', kind: 'feed', publishedTitles: ['TESTING the export workflow'] };
  const quality = report({ ...output, topics: [topic, suspicious] }, { ...capture, sources: [page, feed] }, ['Testing the export workflow']);
  assert.equal(quality.verdict, 'needs_review');
  const flags = quality.topics[1].flags.join(' ');
  for (const issue of [/percentage/, /verbatim/, /Repeats/, /recent recommendation/, /published overlap/]) assert.match(flags, issue);
  const shared = report({ ...output, topics: ['A legacy recommendation'] });
  assert.equal(shared.verdict, 'needs_review');
  assert.match(shared.topics[0].flags.join(' '), /shared citations/);
});

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-quality-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  store.create('domains', { name: 'Synthetic publishing' }, 'publisher');
  store.create('agents', { domainId: 'publisher', name: 'Editor', state: 'active', capabilities: ['context.read', 'artifact.write', 'research.read', 'social.draft'] }, 'editor');
  const service = new WorkflowService({ store });
  const draft = service.saveDraft(definition);
  const workflow = service.activate(draft.id, { expectedRevision: draft.revision, previewDigest: service.preview(draft.id).digest });
  let count = 0;
  async function execute(result, captured = capture) {
    const run = service.start(workflow.id, { idempotencyKey: 'fixture-run-' + (++count) });
    const runtime = { async execute(_agent, input) {
      await writeFile(join(input.outputPath, 'result.json'), JSON.stringify(result));
      return { code: 0, executionStopped: true };
    } };
    const activities = createWorkflowActivities({ service, dataDir, sourceCapture: async () => captured, runtime });
    const claim = activities.claimWorkflowStep(run.id);
    return activities.executeWorkflowStep({ runId: run.id, attemptId: claim.attempt.id });
  }
  return { execute, store, workflow };
}

test('editorial research abstains on empty proposals or missing evidence and releases capacity before drafting', async t => {
  const { execute, store } = await fixture(t);
  for (const [result, captured] of [
    [{ ...output, topics: [] }, capture],
    [{ ...output, topics: ['Missing references'], citations: [] }, capture],
    [output, { sources: [{ ...page, text: ' ' }] }],
    [{ ...output, status: 'no_change' }, capture],
    [{ ...output, status: 'no_change', topics: [], citations: [] }, capture]
  ]) {
    const finished = await execute(result, captured);
    assert.equal(finished.status, 'no_change', finished.error);
    assert.equal(finished.stepIndex, 0);
    assert.equal(finished.results[0].output.researchQuality.verdict, 'abstained');
    assert.deepEqual(finished.results[0].output.topics, []);
    assert.equal(store.get('workflowSlots', 'global').attemptId, null);
  }
});

test('the host seals the report and ignores forged quality, while scarce source coverage can still advance', async t => {
  const { execute, store } = await fixture(t);
  const result = await execute({ ...output, researchQuality: { verdict: 'supported' } }, { sources: [{ url, text: evidence, kind: 'index' }] });
  assert.equal(result.status, 'queued', result.error);
  const receipt = result.results[0];
  assert.equal(receipt.output.researchQuality.verdict, 'needs_review');
  assert.equal(receipt.outputDigest, workflowDigest(receipt.output));
  assert.deepEqual(store.get('handoffs', receipt.handoffId).output, receipt.output);
});

test('prior title comparison is bounded, Domain and workflow scoped and uses the latest attempt', async t => {
  const { store, workflow, execute } = await fixture(t);
  const previous = { domainId: 'publisher', workflowId: workflow.id, status: 'accepted', results: [{ stepId: 'research', output }] };
  store.create('workflowRuns', previous);
  for (let i = 0; i < 10; i++) store.create('workflowRuns', { ...previous, results: [...previous.results, { stepId: 'research', output: { topics: ['Different topic'] } }] });
  store.create('workflowRuns', { ...previous, domainId: 'other' });
  store.create('workflowRuns', { ...previous, workflowId: 'foreign' });
  store.create('workflowRuns', { ...previous, status: 'failed' });
  const unique = await execute(output);
  assert.equal(unique.results[0].output.researchQuality.verdict, 'supported');
  store.create('workflowRuns', { ...previous, status: 'waiting_review' });
  const repeated = await execute(output);
  assert.match(repeated.results[0].output.researchQuality.topics[0].flags.join(' '), /recent recommendation/);
});
