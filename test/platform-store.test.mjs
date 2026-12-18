import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PlatformStore } from '../lib/platform-store.mjs';

test('business records and dispatch intent commit together and survive reopening', t => {
  const dir = mkdtempSync(join(tmpdir(), 'homelab-platform-'));
  let store = new PlatformStore(join(dir, 'platform.sqlite'));
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  assert.throws(() => store.transaction(() => {
    store.create('runs', { state: 'queued' }, 'run-one');
    store.addOutbox('run.start', { runId: 'run-one' }, 'dispatch-one');
    throw new Error('injected crash before commit');
  }), /injected/);
  assert.deepEqual(store.list('runs'), []); assert.deepEqual(store.listOutbox(), []);
  store.transaction(() => {
    store.create('runs', { state: 'queued' }, 'run-one');
    store.addOutbox('run.start', { runId: 'run-one' }, 'dispatch-one');
  });
  store.close(); store = new PlatformStore(join(dir, 'platform.sqlite'));
  assert.equal(store.get('runs', 'run-one').state, 'queued');
  assert.equal(store.listOutbox().length, 1);
  store.acknowledgeOutbox('dispatch-one');
  store.addOutbox('run.start', { runId: 'run-one' }, 'dispatch-one');
  assert.deepEqual(store.listOutbox(), []);
  assert.throws(() => store.addOutbox('run.start', { runId: 'other' }, 'dispatch-one'), { code: 'outbox_conflict' });
});

test('stale revisions and changed command payloads cannot alter existing records', t => {
  const store = new PlatformStore(':memory:'); t.after(() => store.close());
  const input = { name: 'Research' };
  const first = store.command('create-agent-1', input, () => store.create('agents', input));
  const replay = store.command('create-agent-1', input, () => assert.fail('must not rerun'));
  assert.equal(replay.result.id, first.result.id); assert.equal(replay.duplicate, true);
  assert.throws(() => store.command('create-agent-1', { name: 'Publish' }, () => {}), { code: 'idempotency_conflict' });
  store.put('agents', { ...first.result, name: 'Changed' }, 1);
  assert.throws(() => store.put('agents', { ...first.result, name: 'Stale' }, 1), { code: 'revision_conflict' });
  assert.equal(store.get('agents', first.result.id).name, 'Changed');
  assert.throws(() => store.transaction(async () => 1), /synchronous/);
});

test('a failed transaction begin does not corrupt subsequent journal transactions', t => {
  const dir = mkdtempSync(join(tmpdir(), 'homelab-platform-lock-'));
  const first = new PlatformStore(join(dir, 'platform.sqlite'));
  const second = new PlatformStore(join(dir, 'platform.sqlite'));
  t.after(() => { first.close(); second.close(); rmSync(dir, { recursive: true, force: true }); });
  second.db.exec('PRAGMA busy_timeout=1');
  first.db.exec('BEGIN IMMEDIATE');
  try { assert.throws(() => second.create('runs', {}, 'contended'), /locked/); }
  finally { first.db.exec('ROLLBACK'); }
  assert.equal(second.depth, 0);
  second.create('runs', { state: 'queued' }, 'after-contention');
  assert.equal(first.get('runs', 'after-contention').state, 'queued');
});
