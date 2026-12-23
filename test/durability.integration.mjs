import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { Connection } from '@temporalio/client';
import { PlatformStore } from '../lib/platform-store.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';
import { createTemporalRuntime } from '../lib/temporal/worker.mjs';

const spec = fileURLToPath(new URL('../deployment/compose.temporal.yml', import.meta.url));

// The Compose health check only tests TCP. Even after namespace creation,
// a fresh server may still reject requests in that namespace. Check the
// actual queue before starting the Worker or sending any schedule commands.
async function waitForNamespace(address) {
  const connection = await Connection.connect({ address });
  const deadline = Date.now() + 30_000;
  try {
    for (;;) {
      try {
        await connection.withDeadline(deadline, () => connection.workflowService.describeTaskQueue({
          namespace: 'home-lab', taskQueue: { name: 'home-lab-domain-workflows' },
        }));
        return;
      } catch (error) {
        if (error.code !== 5 || !/namespace/i.test(error.message) || Date.now() >= deadline) throw error;
        await delay(250);
      }
    }
  } finally { await connection.close(); }
}

async function isolatedStack(t, dataDir) {
  // The test owns its project, random loopback port and volume. Never use a
  // configured server address, user database password or existing project.
  const project = 'home-lab-test-' + randomUUID();
  const override = join(dataDir, 'ports.yml');
  await writeFile(override, 'services:\n  temporal:\n    ports: !override ["127.0.0.1::7233"]\n');
  const env = { PATH: process.env.PATH, HOME: process.env.HOME, HOMELAB_TEMPORAL_DB_PASSWORD: randomBytes(32).toString('hex') };
  const compose = (...args) => new Promise((resolve, reject) => {
    const child = spawn('docker', ['compose', '--project-name', project, '-f', spec, '-f', override, ...args],
      { cwd: dataDir, env, timeout: 240_000, signal: args[0] === 'down' ? undefined : t.signal, stdio: ['ignore', args[0] === 'port' ? 'pipe' : 'ignore', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout?.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr = (stderr + chunk).slice(-2000); });
    child.on('error', reject);
    child.on('close', code => {
      if (code === 0) resolve(stdout.trim());
      else reject(new Error('Compose ' + args[0] + ' failed: ' + stderr.replaceAll(env.HOMELAB_TEMPORAL_DB_PASSWORD, '[redacted]')));
    });
  });
  t.after(async () => {
    try { await compose('down', '--volumes', '--timeout', '10'); }
    finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  await compose('up', '--detach', '--wait', '--wait-timeout', '180', 'temporal');
  await compose('run', '--rm', '--no-deps', 'namespace');
  return {
    async address() {
      const address = await compose('port', 'temporal', '7233');
      assert.match(address, /^127\.0\.0\.1:\d+$/);
      await waitForNamespace(address);
      return address;
    },
    async restart() {
      await compose('stop', 'temporal', 'postgres');
      for (const service of ['postgres', 'temporal']) {
        await compose('up', '--detach', '--no-deps', '--wait', '--wait-timeout', '120', service);
      }
    },
  };
}

async function waitForReview(store, predicate) {
  const deadline = Date.now() + 60_000;
  do {
    const run = store.list('workflowRuns').find(predicate);
    if (run?.status === 'waiting_review') return run;
    if (run) assert.ok(['queued', 'running'].includes(run.status), run.error ?? run.status);
    await delay(100);
  } while (Date.now() < deadline);
  assert.fail('Timed out waiting for the synthetic workflow to reach review');
}

test('Temporal persists scheduled review and pause across a PostgreSQL and server restart', {
  skip: process.env.HOMELAB_TEST_TEMPORAL !== '1', timeout: 540_000,
}, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-durability-'));
  const stack = await isolatedStack(t, dataDir);
  const calls = [];
  const runtime = {
    async execute(agent, input) {
      calls.push(input.runId);
      await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ status: 'completed', summary: 'Synthetic proposal', artifacts: [] }));
      return { code: 0, executionStopped: true };
    }
  };
  let store, service, coordinator;
  const connect = async () => {
    store = new PlatformStore(join(dataDir, 'platform.sqlite'));
    service = new WorkflowService({ store });
    coordinator = await createTemporalRuntime({ service, dataDir, runtime, address: await stack.address() });
    coordinator.start().catch(() => {}); // close() awaits the same Worker promise.
  };
  const disconnect = async () => {
    try { await coordinator?.close(); } finally { coordinator = null; store?.close(); store = null; }
  };
  const accept = async run => {
    service.review(run.id, { expectedRevision: run.revision, actionDigest: run.reviewDigest, choice: 'accept' });
    await coordinator.engine.flush();
    const handle = coordinator.client.workflow.getHandle(run.engineWorkflowId);
    const result = await coordinator.client.connection.withDeadline(Date.now() + 45_000, () => handle.result());
    assert.deepEqual(result, { runId: run.id, status: 'accepted' });
  };
  try {
    await connect();
    const capabilities = ['context.read', 'artifact.write'];
    store.create('domains', { name: 'Test studio', resources: [] }, 'studio');
    store.create('agents', { domainId: 'studio', name: 'Writer', state: 'active', capabilities }, 'writer');
    // Keep the configured weekly firing safely away from this test. Trigger a
    // real occurrence through the schedule handle without waiting for wall time.
    const weekday = (new Date().getUTCDay() + 3) % 7;
    const draft = service.saveDraft({ domainId: 'studio', name: 'Reliability', objective: 'Prepare a proposal for review.',
      schedule: { cron: '30 9 * * ' + weekday, timezone: 'Europe/Madrid' },
      steps: [{ id: 'prepare', name: 'Prepare', agentId: 'writer', capabilities }, { id: 'review', name: 'Review', kind: 'owner-review' }] });
    service.activate(draft.id, { expectedRevision: draft.revision, previewDigest: service.preview(draft.id).digest });
    const manual = service.start(draft.id, { idempotencyKey: 'manual-start' });
    const start = store.listOutbox().find(entry => entry.type === 'workflow.start');
    await coordinator.engine.flush();
    await coordinator.engine.dispatch(start); // Simulate a lost delivery acknowledgement.
    await accept(await waitForReview(store, run => run.id === manual.id));
    assert.deepEqual(calls, [manual.id]);

    const schedule = store.get('schedules', 'schedule:' + draft.id);
    assert.equal(schedule.dispatchStatus, 'confirmed');
    const handle = coordinator.client.schedule.getHandle(schedule.engineScheduleId);
    const observed = await handle.describe();
    assert.equal(observed.spec.timezone, 'Europe/Madrid');
    assert.equal(observed.spec.calendars[0].dayOfWeek[0].start, ['SUNDAY', 'MONDAY', 'TUESDAY', 'WEDNESDAY', 'THURSDAY', 'FRIDAY', 'SATURDAY'][weekday]);
    assert.equal(observed.spec.calendars[0].hour[0].start, 9);
    assert.equal(observed.spec.calendars[0].minute[0].start, 30);
    assert.equal(observed.policies.overlap, 'SKIP');
    assert.equal(observed.policies.catchupWindow, 86_400_000);
    await handle.trigger('SKIP');
    const waiting = await waitForReview(store, run => run.scheduleId === schedule.id);
    assert.equal(waiting.workflowRevisionId, schedule.workflowRevisionId);
    service.pauseSchedule(draft.id, { expectedRevision: schedule.revision });
    await coordinator.engine.flush();
    assert.equal((await handle.describe()).state.paused, true);
    assert.deepEqual(calls, [manual.id, waiting.id]);
    // Simulate the SDK's signal handler winning the race with server.close().
    coordinator.worker.shutdown();
    await disconnect();
    await stack.restart();
    await connect();
    assert.deepEqual(service.getRun(waiting.id), waiting);
    assert.equal((await coordinator.client.schedule.getHandle(schedule.engineScheduleId).describe()).state.paused, true);
    await accept(waiting);
    assert.deepEqual(calls, [manual.id, waiting.id]);
    assert.equal(store.list('workflowRuns').length, 2);
    assert.deepEqual(store.listOutbox(), []);
  } finally { await disconnect(); }
});
