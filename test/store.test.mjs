import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Store } from '../lib/store.mjs';

const input = { projectId: 'fixture', workflowId: 'development', executor: 'demo', title: 'Trim names', objective: 'Handle whitespace.' };

test('admission retries are idempotent and conflicting commands roll back', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const first = store.create(input, 'admission-1');
  const retry = store.create({ ...input }, 'admission-1');
  assert.equal(first.duplicate, false);
  assert.equal(retry.duplicate, true);
  assert.deepEqual(retry.record, first.record);
  assert.equal(store.list().length, 1);
  assert.equal(store.events(first.record.id).length, 1);
  assert.throws(() => store.create({ ...input, objective: 'Different work.' }, 'admission-1'), { code: 'idempotency_conflict', status: 409 });
  assert.equal(store.list().length, 1);
  assert.equal(store.create(input, 'admission-2').duplicate, false);
});

test('revision checks preserve both the record and event log on conflict', t => {
  const store = new Store(':memory:');
  t.after(() => store.close());
  const { record } = store.create(input, 'revision-1');
  const updated = store.update(record.id, { status: 'running' }, 'Execution started.', record.revision);
  assert.equal(updated.revision, record.revision + 1);
  assert.throws(() => store.update(record.id, { status: 'accepted' }, 'Must not be recorded.', record.revision), { code: 'revision_conflict', status: 409 });
  assert.deepEqual(store.get(record.id), updated);
  assert.equal(store.events(record.id).length, 2);
  const next = store.update(record.id, before => ({ stage: before.stage + 1 }), 'Advanced.', updated.revision);
  assert.equal(next.stage, 1);
});

test('restart recovery interrupts unfinished execution once and preserves review decisions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'home-lab-store-'));
  const filename = join(directory, 'state.sqlite');
  let store = new Store(filename);
  t.after(async () => { store.close(); await rm(directory, { recursive: true, force: true }); });
  const records = new Map();
  for (const status of ['queued', 'preparing', 'running', 'validating', 'review_ready', 'accepted', 'canceled']) {
    const { record } = store.create(input, `recovery-${status}`);
    const saved = status === 'queued' ? record : store.update(record.id, { status, evidence: { digest: 'saved-evidence' } });
    records.set(status, saved);
  }
  store.close();
  store = new Store(filename);
  store.recover();
  for (const [status, record] of records) {
    const recovered = store.get(record.id);
    if (['queued', 'preparing', 'running', 'validating'].includes(status)) {
      assert.equal(recovered.status, 'interrupted');
      assert.equal(recovered.revision, record.revision + 1);
      assert.match(recovered.error, /restart/i);
    } else assert.deepEqual(recovered, record);
  }
  const once = store.list();
  store.recover();
  assert.deepEqual(store.list(), once);
});
