import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { fileActivity, workThread } from '../lib/work-threads.mjs';
import { workGraph } from '../examples/home-lab/public/graph-model.js';
import { progress, startOutcome } from '../lib/planning-progress.mjs';
import { planDigest } from '../lib/delivery.mjs';
import { readTrace } from '../lib/trace.mjs';
import { readReceipts } from '../lib/operations.mjs';

function fixture(t, disk = false) {
  const dir = disk && mkdtempSync(join(tmpdir(), 'work-thread-'));
  const cases = new Store(dir ? join(dir, 'homelab.sqlite') : ':memory:');
  const platform = new PlatformStore(dir ? join(dir, 'platform.sqlite') : ':memory:');
  t.after(() => {
    cases.close();
    platform.close();
    if (dir) rmSync(dir, { recursive: true, force: true });
  });
  const add = (id, fields = {}) => cases.create({ id, title: id, projectId: 'site', domainId: 'site',
    workflowId: 'development', ...fields }, 'fixture-' + id).record;
  const thread = (id, before) => workThread(cases, platform, id, before);
  const graph = id => workGraph({ cases: cases.list().map(row => ({ ...row, ...cases.links(row.id) })) }, 'case', id);
  const archive = id => fileActivity(cases, platform, 'case', id, 'archive',
    { expectedRevision: cases.get(id).revision, archiveRevision: 0 });
  return { cases, platform, add, thread, graph, archive, dir };
}

const plan = { deliveryMode: 'phased', planDigest: 'approved' };
const part = { deliveryPart: { parentId: 'plan', index: 0, planDigest: plan.planDigest } };

test('foreign incoming claims cannot retire, archive or hide a local plan or its change', t => {
  const { add, cases, thread, graph, archive, dir } = fixture(t, true);
  add('plan', { ...plan, domainId: undefined });
  cases.update('plan', { status: 'implementing' });
  add('part', part);
  cases.update('part', { status: 'accepted' });
  add('foreign', { domainId: 'other', recoveryOf: 'plan', revisesChange: 'part' });
  add('other-child', { domainId: 'other', ...part });
  add('other-retry', { domainId: 'other', recoveryOf: 'part' });
  cases.recordEvent('foreign', 'Unrelated event');
  for (const id of ['part', 'plan']) {
    const result = thread(id);
    assert.equal(result.currentId, 'plan');
    assert.equal(result.historyConflict, false);
    assert.deepEqual(result.records.map(r => [r.id, r.superseded]), [['plan', false], ['part', false]]);
    assert.doesNotMatch(JSON.stringify(result), /foreign|Unrelated event|other-child|other-retry/);
    assert.equal(graph(id).href, '#case/plan');
    assert.equal(cases.successor(id), undefined);
    assert.doesNotThrow(() => cases.assertCurrent(id));
    assert.throws(() => readTrace({ case: id }, dir), { code: 'trace_inconsistent' });
  }
  assert.deepEqual(readReceipts('releases', 10, dir).items.map(row => row.id), ['part']);
  assert.deepEqual(cases.implementing(), ['plan']);
  assert.deepEqual(cases.deliveryParts('plan').map(row => row.id), ['part']);
  assert.throws(() => archive('plan'), { code: 'activity_changed' });
  const claim = thread('foreign');
  assert.equal(claim.historyConflict, true);
  assert.equal(claim.currentId, null);
  assert.deepEqual(claim.records.map(r => r.id), ['foreign']);
  assert.equal(claim.records[0].recoveryOf, undefined);
  assert.throws(() => cases.assertCurrent('foreign'), { code: 'ambiguous_thread' });
  assert.throws(() => readTrace({ case: 'foreign' }, dir), { code: 'trace_inconsistent' });
  cases.update('foreign', { status: 'canceled' });
  assert.throws(() => archive('foreign'), { code: 'activity_changed' });
});

test('a revision retires the old plan and open change together in either insertion order', t => {
  for (const order of [['foreign', 'revision'], ['revision', 'foreign']]) {
    const { add, cases, thread, graph, archive } = fixture(t);
    add('plan', plan);
    cases.update('plan', { status: 'implementing' });
    add('part', part);
    add('retry', { ...part, recoveryOf: 'part' });
    for (const id of order) add(id, { domainId: id === 'foreign' ? 'other' : 'site',
      deliveryMode: 'phased', briefFrom: 'plan', recoveryOf: 'plan', revisesChange: 'retry' });
    for (const id of ['plan', 'part', 'retry', 'revision']) {
      assert.equal(thread(id).currentId, 'revision');
      assert.equal(graph(id).href, '#case/revision');
    }
    assert.equal(cases.successor('part').id, 'retry');
    assert.equal(cases.successor('plan').id, 'revision');
    assert.equal(cases.successor('retry').id, 'revision');
    assert.deepEqual(cases.implementing(), []);
    assert.ok(archive('plan').archived);
  }
});

test('copies navigate to a derived plan without combining threads or granting priority to one of two copies', t => {
  const { add, cases, thread, graph } = fixture(t);
  add('brief');
  add('copy', { ...plan, briefFrom: 'brief' });
  assert.equal(thread('brief').currentId, 'brief');
  assert.equal(thread('copy').id, 'copy');
  assert.equal(graph('brief').href, '#case/copy');
  assert.deepEqual(cases.links('brief'), {});
  add('second', { ...plan, briefFrom: 'brief' });
  assert.equal(graph('brief').href, '#case/brief');
});

test('forks, duplicate slots, cycles and unpaired revisions retain the records without a current action', t => {
  for (const extra of [
    [['a', { recoveryOf: 'plan' }], ['b', { recoveryOf: 'plan' }]],
    [['a', { ...part, recoveryOf: 'part' }], ['b', { ...part, recoveryOf: 'part' }]],
    [['a', part]],
    [['a', { ...part, recoveryOf: 'b' }], ['b', { ...part, recoveryOf: 'a' }]],
    [['a', { ...plan, revisesChange: 'part' }]],
    [['a', { ...part, recoveryOf: 'part', deliveryPart: { ...part.deliveryPart, index: 2 } }]],
    [['a', { ...part, recoveryOf: 'part', deliveryPart: { ...part.deliveryPart, planDigest: 'wrong' } }]],
  ]) {
    const { add, cases, thread, graph, archive } = fixture(t);
    add('plan', plan);
    cases.update('plan', { status: 'implementing' });
    add('part', part);
    cases.update('part', { status: 'accepted', release: { state: 'waiting_ci', pr: { number: 7 } } });
    for (const entry of extra) add(...entry);
    for (const id of ['plan', 'part', ...extra.map(([key]) => key)]) {
      const result = thread(id);
      assert.equal(result.historyConflict, true);
      assert.equal(result.currentId, null);
      assert.equal(result.records.length, extra.length + 2);
      assert.equal(result.records.find(row => row.id === 'part').pr, 7);
      assert.equal(cases.successor(id), undefined);
      assert.equal(graph(id), null);
      assert.throws(() => cases.assertCurrent(id), { code: 'ambiguous_thread' });
      assert.throws(() => archive(id), { code: 'activity_changed' });
    }
    assert.deepEqual(cases.implementing(), []);
    assert.deepEqual(cases.deliveryParts('plan'), []);
    assert.throws(() => cases.update('a', { status: 'accepted' }), { code: 'ambiguous_thread' });
    assert.equal(cases.update('part', { release: { state: 'paused', pr: { number: 7 } } }).release.state, 'paused');
    cases.recover(() => true);
    assert.equal(cases.get('a').status, 'interrupted');
  }
});

test('a Stage cannot select an accepted sibling in an ambiguous retry chain in either order', t => {
  for (const order of [['approved', 'pending'], ['pending', 'approved']]) {
    const { add, cases, platform } = fixture(t);
    add('prior');
    for (const id of order) {
      add(id, { recoveryOf: 'prior' });
      if (id === 'approved') {
        // Simulate historical records already present before conflict checks.
        cases.db.prepare(`UPDATE cases SET payload = json_patch(payload, ?) WHERE id = ?`).run(JSON.stringify({
          status: 'accepted', evidence: { digest: 'exact' }, decision: { choice: 'accept', actionDigest: 'exact' }
        }), id);
      }
    }
    const idea = platform.create('ideas', { domainId: 'site', title: 'Update' });
    const lifecycle = { activeDefinition: { stages: [{ id: 'check', deliverables: [], required: true, dependsOn: [] }] } };
    const outcome = platform.create('outcomes', startOutcome(idea, lifecycle));
    for (const caseId of ['prior', 'approved']) {
      assert.throws(() => progress({ cases, store: platform }, idea, outcome, {
        expectedRevision: outcome.revision, action: 'evidence', stageId: 'check', caseId
      }), { code: 'planning_blocked' });
    }
    assert.deepEqual(outcome.stages[0].caseIds, []);
  }
});

test('thread progress distinguishes a reported merge from a verified merge', t => {
  const { add, cases, thread } = fixture(t);
  const root = add('plan', { deliveryMode: 'phased', design: { changes: [{ title: 'Change' }] } });
  const digest = planDigest(root);
  cases.update('plan', { status: 'implementing', planDigest: digest, planApproval: { actionDigest: digest } });
  add('part', { deliveryPart: { ...part.deliveryPart, planDigest: digest } });
  const release = { state: 'merged', actionDigest: 'checked', commitSha: 'a'.repeat(40),
    baseBranch: 'main', pr: { number: 7, headSha: 'a'.repeat(40) } };
  cases.update('part', { status: 'accepted', decision: { choice: 'accept', actionDigest: 'checked' },
    evidence: { digest: 'checked' }, release });
  assert.equal(thread('plan').verifiedCount, 0);
  assert.equal(thread('part').records[1].verified, false);
  assert.ok(thread('part').deliveryReason);
  cases.update('part', { release: { ...release, mergeSha: 'b'.repeat(40) } });
  assert.equal(thread('plan').verifiedCount, 1);
  assert.equal(thread('part').records[1].verified, true);
});

test('cached decisions include writes committed through another connection', t => {
  const { add, cases, dir } = fixture(t, true);
  add('first');
  assert.equal(cases.successor('first'), undefined);
  const writer = new Store(join(dir, 'homelab.sqlite'));
  t.after(() => writer.close());
  writer.create({ id: 'second', projectId: 'site', workflowId: 'development', recoveryOf: 'first' }, 'second-write');
  assert.equal(cases.successor('first').id, 'second');
  writer.update('second', { status: 'accepted' });
  writer.create({ id: 'third', projectId: 'site', workflowId: 'development', recoveryOf: 'first' }, 'third-write');
  assert.ok(cases.links('first').historyConflict);
  assert.equal(cases.successor('first'), undefined);
  assert.match(readReceipts('releases', 10, dir).items[0].next, /conflicting work history/);
});
