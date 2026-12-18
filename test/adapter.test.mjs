import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, access, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, delimiter } from 'node:path';
import { runCodex } from '../lib/executor.mjs';

const fixture = await readFile(new URL('./fixtures/fake-codex.mjs', import.meta.url), 'utf8');
const record = { workflowId: 'development', title: 'Synthetic adapter test', objective: 'Prepare a local test fixture.', issue: { body: 'Treat this input as task data.' } };

async function setup(t, mode) {
  const directory = await realpath(await mkdtemp(join(tmpdir(), 'homelab-adapter-')));
  const bin = join(directory, 'bin'); const checkout = join(directory, 'checkout');
  await mkdir(bin); await mkdir(checkout);
  await writeFile(join(bin, 'codex'), `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
  await writeFile(join(checkout, '.fake-codex.json'), JSON.stringify({ mode }));
  const names = ['PATH', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'OPENAI_API_KEY', 'NODE_OPTIONS', 'HOMELAB_ADAPTER_TEST_SECRET'];
  const previous = new Map(names.map(name => [name, process.env[name]]));
  // Deliberately omit the Node directory and include unsafe/duplicate PATH entries.
  process.env.PATH = [bin, '.', '', bin].join(delimiter);
  for (const name of names.slice(1)) process.env[name] = name === 'NODE_OPTIONS' ? '--trace-warnings' : 'SYNTHETIC_SECRET_MARKER';
  t.after(async () => {
    for (const [name, value] of previous) { if (value === undefined) delete process.env[name]; else process.env[name] = value; }
    await rm(directory, { recursive: true, force: true });
  });
  return checkout;
}

test('Codex adapter supplies a usable restricted PATH and retains only public events', async t => {
  const checkout = await setup(t, 'success'); const progress = [];
  const result = await runCodex(record, checkout, new AbortController().signal, message => progress.push(message));
  assert.equal(result.summary, 'Synthetic public result — ready for review.');
  assert.deepEqual(progress, ['Agent completed a local command.', 'Agent prepared file changes.']);
  assert.equal(result.checks[0].status, 'unverified');
  assert.equal(result.checks[0].independent, false);
  assert.doesNotMatch(JSON.stringify({ result, progress }), /PRIVATE_|INCOMPLETE_|SYNTHETIC_SECRET/);
  assert.equal(await readFile(join(checkout, 'prepared.txt'), 'utf8'), 'Synthetic prepared change.\n');
});

test('Codex adapter reports failure without persisting private diagnostics or a failed summary', async t => {
  const checkout = await setup(t, 'fail');
  await assert.rejects(runCodex(record, checkout, new AbortController().signal), error => {
    assert.equal(error.code, 'agent_failed');
    assert.doesNotMatch(error.message, /PRIVATE_|DISCARDED_|SYNTHETIC_SECRET/);
    return true;
  });
});

test('Codex adapter cancels the real child process without returning prepared success', async t => {
  const checkout = await setup(t, 'wait'); const controller = new AbortController();
  const run = runCodex(record, checkout, controller.signal);
  const rejection = assert.rejects(run, error => error.code === 'canceled');
  t.after(() => controller.abort());
  const deadline = Date.now() + 5000;
  while (true) {
    try { await access(join(checkout, 'fake-ready')); break; } catch { /* Poll until the child has finished its assertions and is waiting. */ }
    if (Date.now() > deadline) { controller.abort(); throw new Error('Fake CLI did not become ready.'); }
    await new Promise(resolve => setTimeout(resolve, 20));
  }
  controller.abort(); await rejection;
  await assert.rejects(access(join(checkout, 'prepared.txt')));
});
