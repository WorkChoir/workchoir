import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { readTrace } from '../lib/trace.mjs';

const domainId = 'editorial';
const runId = 'run:topics';
const socialRunId = 'run:distribution';
const release = { repository: 'sample/site', pr: { number: 7, url: 'https://untrusted.invalid/private' },
  state: 'merged', draft: true, autoMerge: false, reason: 'private', directory: '/private' };
const decision = (choice, targetStepId) => ({ choice, targetStepId, note: 'private feedback', at: new Date().toISOString() });
const step = (stepId, reworkOrdinal, output) => ({
  stepId, attemptId: stepId + reworkOrdinal, reworkOrdinal, output: { status: 'completed', summary: 'private work', ...output },
});

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-trace-'));
  const cases = new Store(join(dir, 'homelab.sqlite'));
  const platform = new PlatformStore(join(dir, 'platform.sqlite'));
  t.after(() => { cases.close(); platform.close(); rmSync(dir, { recursive: true, force: true }); });
  const create = (fields = {}) => cases.create({ domainId, workflowId: 'development', title: 'private', ...fields },
    'test-case-' + cases.list().length).record.id;
  const trace = query => readTrace(query, dir);
  const cli = (...args) => spawnSync(process.execPath, [fileURLToPath(new URL('../scripts/trace.mjs', import.meta.url)), ...args],
    { env: { ...process.env, HOMELAB_DATA_DIR: dir }, encoding: 'utf8' });
  return { dir, cases, platform, create, trace, cli };
}

test('all four trace entry points return the same ordered evidence without exposing raw output', t => {
  const { cases, platform, create, trace, cli } = fixture(t);
  const results = [step('research', 0), step('proposal', 0), step('social-drafts', 0), step('social-drafts', 1)];
  platform.create('workflowRuns', {
    domainId, status: 'accepted', results, decisions: [decision('rework', 'social-drafts'), decision('accept')],
    attempts: results.map(({ attemptId }) => ({ id: attemptId, status: 'completed', completedAt: new Date().toISOString() })),
    definition: { steps: [{ id: 'social-drafts', outputContract: { requiredFields: ['topics'] }, name: 'private name' }] },
  }, runId);
  const id = create({ article: { runId, url: 'https://private.invalid/', brief: 'private' } });
  cases.update(id, { status: 'accepted', decision: decision('accept'), application: { state: 'applied', files: ['private'] },
    release, reconciliation: { state: 'synchronized' } });
  platform.create('publications', { domainId, state: 'published', socialRunId, code: 'private', verifiedAt: new Date().toISOString() }, id);
  platform.create('workflowRuns', {
    domainId, status: 'accepted', input: { developerCaseId: id, article: { text: 'private' } }, decisions: [decision('accept')],
    results: [step('distribution', 0, { socialDrafts: [{ channel: 'LinkedIn', text: 'private' }, { channel: 'X', text: 'private' }] })],
  }, socialRunId);
  const report = trace({ run: runId });
  for (const selector of [{ case: id }, { pr: 'SAMPLE/site#7' }, { run: socialRunId }]) assert.deepEqual(trace(selector), report);
  assert.equal(report.pr.url, 'https://github.com/sample/site/pull/7');
  assert.equal(report.socialRunId, socialRunId);
  assert.deepEqual(report.stages.map(item => item.status), ['accepted', 'completed', 'completed', 'completed', 'rework',
    'completed', 'accepted', 'accepted', 'applied', 'merged', 'synchronized', 'published', 'accepted', 'completed', 'prepared', 'prepared', 'accepted']);
  assert.equal(report.stages[4].targetStepId, 'social-drafts');
  assert.equal(report.stages[0].at, null);
  assert.equal(report.stages[0].startedAt, platform.get('workflowRuns', runId).createdAt);
  assert.equal(report.stages[3].label, 'Social preparation V1');
  assert.equal(report.stages[5].label, 'Social preparation V2');
  assert.equal(report.stages[9].autoMerge, false);
  assert.deepEqual(report.stages.filter(item => item.kind === 'draft').map(item => item.channel), ['X', 'LinkedIn']);
  assert.doesNotMatch(JSON.stringify(report), /private|untrusted/);
  const json = cli('--pr', 'sample/site#7', '--json');
  assert.equal(json.status, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), report);
  assert.match(cli('--case', id).stdout, /Owner review\s+rework\s+social-drafts/);
  assert.match(cli('--run', socialRunId).stdout, /Social review\s+accepted/);
});

test('an accepted or applied local case cannot imply a PR, a publication or delivery of social copy', t => {
  const { cases, platform, create, trace } = fixture(t);
  platform.create('workflowRuns', { domainId, status: 'accepted' }, runId);
  const id = create({ article: { runId } });
  cases.update(id, { status: 'accepted', application: { state: 'applied' } });
  assert.deepEqual(trace({ run: runId }).stages.map(stage => stage.status),
    ['accepted', 'accepted', 'applied', 'not_requested', 'not_checked', 'waiting_for_publication']);
  cases.update(id, { release });
  const nextCheckAt = new Date().toISOString();
  platform.create('publications', { domainId, state: 'awaiting_publication', nextCheckAt }, id);
  const result = trace({ pr: 'sample/site#7' });
  assert.equal(result.stages.at(-2).nextCheckAt, nextCheckAt);
  assert.equal(result.stages.at(-1).status, 'waiting_for_publication');
  assert.equal(result.socialRunId, null);
});

test('standalone cases, active runs and multiple Developer attempts remain separately identifiable', t => {
  const { cases, platform, create, trace } = fixture(t);
  const standalone = create();
  assert.equal(trace({ case: standalone }).runId, null);
  platform.create('workflowRuns', { domainId, status: 'running', input: { developerCaseId: standalone },
    attempts: [{ status: 'executing', stepId: 'build', startedAt: 'private' }] }, runId);
  const before = trace({ run: runId });
  assert.equal(before.caseId, null);
  assert.equal(before.stages.at(-1).status, 'executing');
  assert.equal(before.stages.at(-1).at, null);
  const first = create({ workflowRunId: runId });
  cases.update(first, { status: 'interrupted' });
  const second = create({ workflowRunId: runId });
  const stages = trace({ run: runId }).stages.filter(stage => stage.kind === 'developer');
  assert.deepEqual(stages.map(stage => stage.caseId), [first, second]);
  assert.equal(trace({ case: first }).runId, runId);
});

test('traces reject ambiguous PRs and cross-Domain records instead of stitching unrelated work together', t => {
  const { cases, platform, create, trace } = fixture(t);
  platform.create('workflowRuns', { domainId, status: 'accepted' }, runId);
  cases.update(create({ domainId: 'foreign', article: { runId } }), { release });
  assert.throws(() => trace({ run: runId }), { code: 'trace_inconsistent' });
  cases.update(create(), { release });
  assert.throws(() => trace({ pr: 'sample/site#7' }), { code: 'trace_inconsistent' });
  assert.throws(() => trace({ pr: 'different/site#7' }), { status: 404 });
});

test('invalid selectors and missing journals report safe errors without initialization or recovery', t => {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-trace-empty-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  assert.throws(() => readTrace({ run: runId }, dir), { code: 'trace_unavailable' });
  assert.deepEqual(readdirSync(dir), []);
  const { cli, trace, cases, create } = fixture(t);
  const id = create();
  assert.equal(trace({ case: id }).stages[0].status, 'queued');
  assert.equal(cases.get(id).revision, 1);
  for (const query of [{}, { run: runId, case: id }, { pr: 'sample/site#-1' }, { case: '../private' }]) {
    assert.throws(() => trace(query), { status: 400 });
  }
  const bad = cli('--pr', 'private');
  assert.equal(bad.status, 2);
  assert.doesNotMatch(bad.stderr, /private/);
});

test('Developer questions appear in traces without revealing the worker message', t => {
  const { cases, create, trace } = fixture(t);
  const id = create({ deliveryPart: { parentId: 'plan' }, context: 'project-work' });
  for (const failureCode of ['no_change', 'agent_failed']) {
    cases.update(id, { status: 'failed', stage: 2, failureCode, summary: 'WORKCHOIR_BLOCKED — private question' });
    const result = trace({ case: id });
    assert.equal(result.stages[0].status, failureCode === 'no_change' ? 'waiting_answer' : 'failed');
    assert.doesNotMatch(JSON.stringify(result), /private question/);
  }
});
