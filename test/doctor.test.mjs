import test from 'node:test';
import assert from 'node:assert/strict';
import { access, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { inspectEnvironment } from '../lib/doctor.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';

const loopback = async () => {};
function fakeRun(calls, unsupported = false) {
  return async (command, args) => {
    calls.push([command, ...args]);
    if (args.join(' ') === '--help') return { code: 0, stdout: '--no-daemon --ask-for-approval' };
    if (args.join(' ') === 'exec --help') return { code: 0, stdout: unsupported ? '--json' : '--ignore-user-config --ephemeral --json --output-schema --sandbox --disable --config --cd' };
    if (args.join(' ') === 'features list') return { code: 0, stdout: ['apps', 'plugins', 'hooks', 'browser_use', 'browser_use_external', 'computer_use', 'multi_agent', 'shell_snapshot'].map(feature => `${feature} stable true`).join('\n') };
    return { code: 0, stdout: 'PRIVATE_DIAGNOSTIC_MARKER' };
  };
}

test('doctor checks demo prerequisites without invoking agent or GitHub tooling', async () => {
  const calls = [];
  const report = await inspectEnvironment({ run: fakeRun(calls), loopback });
  assert.equal(report.ok, true);
  assert.deepEqual(calls, [['git', '--version']]);
  assert.equal(report.mode, 'demo-prerequisites');
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_DIAGNOSTIC/);
});

test('doctor distinguishes loopback permissions from an application failure', async () => {
  const report = await inspectEnvironment({ run: fakeRun([]), loopback: async () => { throw Object.assign(new Error('PRIVATE_DIAGNOSTIC_MARKER'), { code: 'EPERM' }); } });
  assert.equal(report.ok, false);
  assert.match(report.checks.find(check => check.id === 'loopback').message, /denies loopback listening/);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_DIAGNOSTIC/);
});

test('doctor checks required flags and local auth only when explicitly selected', async () => {
  const calls = [];
  const report = await inspectEnvironment({ live: true, run: fakeRun(calls), loopback });
  assert.equal(report.ok, true);
  assert.equal(report.checks.find(check => check.id === 'codex-flags').status, 'pass');
  assert(!calls.some(call => call.includes('login')));
  const authCalls = [];
  const withAuth = await inspectEnvironment({ auth: true, run: fakeRun(authCalls), loopback });
  assert(authCalls.some(call => call.join(' ') === 'codex login status'));
  assert.equal(withAuth.checks.find(check => check.id === 'codex-auth').status, 'pass');
  assert(!authCalls.some(call => call.includes('api') || call.includes('--json')));
  assert.doesNotMatch(JSON.stringify(withAuth), /PRIVATE_DIAGNOSTIC/);
});

test('doctor rejects incompatible adapter flags and distinguishes a missing CLI', async () => {
  const incompatible = await inspectEnvironment({ live: true, run: fakeRun([], true), loopback });
  assert.equal(incompatible.ok, false);
  assert.equal(incompatible.checks.find(check => check.id === 'codex-flags').status, 'fail');
  const missing = await inspectEnvironment({ live: true, loopback, run: async command => {
    if (command === 'codex') throw Object.assign(new Error('PRIVATE_DIAGNOSTIC_MARKER'), { code: 'ENOENT' });
    return { code: 0, stdout: '' };
  } });
  assert.equal(missing.ok, false);
  assert.match(missing.checks.find(check => check.id === 'codex').message, /missing from PATH/);
  assert.doesNotMatch(JSON.stringify(missing), /PRIVATE_DIAGNOSTIC/);
});

test('doctor verifies only enabled repository HEADs without exposing private bindings', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homelab-doctor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, 'projects.local.json');
  await writeFile(configPath, JSON.stringify({ projects: [
    { id: 'enabled-project', name: 'Private project', repositoryPath: join(directory, 'PRIVATE_PATH_MARKER') },
    { id: 'disabled-project', name: 'Disabled project', enabled: false }
  ] }));
  const calls = [];
  const report = await inspectEnvironment({ configPath, loopback, run: async (command, args) => {
    calls.push([command, ...args]);
    return { code: args.includes('HEAD') ? 1 : 0, stdout: 'PRIVATE_DIAGNOSTIC_MARKER' };
  } });
  assert.equal(report.ok, false);
  assert.equal(calls.filter(call => call.includes('HEAD')).length, 1);
  assert.match(report.checks.find(check => check.id === 'repository-1').message, /no committed HEAD/);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_PATH|PRIVATE_DIAGNOSTIC|Private project|Disabled project/);
});

test('doctor and Home Lab accept the distributed repository-free Domain and skip its disabled neighbor', async () => {
  const calls = [];
  const report = await inspectEnvironment({ configPath: fileURLToPath(new URL('../domains.example.json', import.meta.url)), loopback, run: fakeRun(calls) });
  assert.equal(report.ok, true);
  assert.deepEqual(calls, [['git', '--version']]);
  assert.match(report.checks.find(item => item.id === 'config').message, /enabled 1, disabled 1/);
});

test('doctor inspects every enabled repository binding and rejects duplicate resource IDs', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homelab-doctor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const configPath = join(directory, 'domains.local.json');
  const resources = [
    { id: 'api', kind: 'repository', repositoryPath: join(directory, 'PRIVATE_API') },
    { id: 'ui', kind: 'repository', repositoryPath: join(directory, 'PRIVATE_UI') },
    { id: 'archived', kind: 'repository', enabled: false },
    { id: 'spec', kind: 'document', name: 'PRIVATE_SPEC' },
    { id: 'tool', kind: 'tool', name: 'PRIVATE_TOOL' }
  ];
  const check = async () => {
    await writeFile(configPath, JSON.stringify({ domains: [{ id: 'app', name: 'PRIVATE_DOMAIN', resources }] }));
    return inspectEnvironment({ configPath, loopback, run: fakeRun(calls) });
  };
  const calls = [];
  const report = await check();
  assert.equal(report.ok, true);
  assert.deepEqual(calls.filter(call => call.includes('HEAD')).map(call => call[call.indexOf('-C') + 1]), resources.slice(0, 2).map(item => item.repositoryPath));
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_/);
  resources.push(resources[0]);
  const invalid = await check();
  assert.equal(invalid.ok, false);
  assert.equal(invalid.checks.find(item => item.id === 'config').status, 'fail');
  assert.doesNotMatch(JSON.stringify(invalid), /PRIVATE_/);
});

function probes({ inventory = [], stale = false, credential = true } = {}) {
  const calls = [], queues = [];
  const run = async (command, args) => {
    if (command !== 'sbx') return fakeRun(calls)(command, args);
    calls.push([command, ...args]);
    const [action, detail, name] = args.slice(1);
    const ok = value => ({ code: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value) });
    if (action === 'version') return ok('sbx version v0.57.0');
    if (action === 'daemon' && detail === 'status') return ok({ status: 'running' });
    if (action === 'settings' && detail === 'get') return ok(name === 'ssh.agentForwardingEnabled' ? 'false' : '');
    if (action === 'policy' && detail === 'ls') return ok({ rules: args.includes('http') ? [] : [
      { id: 'default-deny-all', scope: 'global', resource_type: 'network', decision: 'deny', resources: ['**'], actions: ['net:connect:tcp', 'net:connect:udp'] },
      { scope: 'global', resource_type: 'network', decision: 'allow', resources: ['chatgpt.com:443'], actions: ['net:connect:tcp'] }
    ] });
    if (action === 'secret' && detail === 'ls') return ok(credential ? 'PRIVATE_CREDENTIAL_METADATA' : '');
    if (action === 'ls') return ok(inventory);
    throw new Error('Unexpected sbx command.');
  };
  const connect = async () => ({
    withDeadline: (_, operation) => operation(), close: async () => {},
    workflowService: {
      describeNamespace: async ({ namespace }) => ({ namespaceInfo: { name: namespace, state: 1 } }),
      describeTaskQueue: async ({ taskQueueType }) => {
        queues.push(taskQueueType);
        const seconds = Math.floor(Date.now() / 1000) - (stale && taskQueueType === 2 ? 300 : 0);
        return { pollers: [{ identity: 'PRIVATE_POLLER', lastAccessTime: { seconds } }] };
      }
    }
  });
  return { run, connect, calls, queues, address: 'test.invalid:7233', all: true, loopback };
}

test('all checks inspect runtime metadata, both pollers and a real journal without dispatching pending commands', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-doctor-'));
  const store = new PlatformStore(join(dataDir, 'platform.sqlite'));
  t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }); });
  store.create('workflowSlots', { status: 'claimed', attemptId: 'attempt', runId: 'r', deadline: new Date(Date.now() + 60_000).toISOString() }, 'global');
  store.create('workflowRuns', { attempts: [{ id: 'attempt', status: 'executing' }], results: ['PRIVATE_RESULTS'] }, 'r');
  store.create('environments', { name: 'PRIVATE_SANDBOX', kind: 'attempt', attemptId: 'attempt' });
  store.addOutbox('workflow.start', { runId: 'PRIVATE_RUN' }, 'pending');
  const options = probes({ inventory: [{ name: 'PRIVATE_SANDBOX', status: 'running' }] });
  const report = await inspectEnvironment({ dataDir, ...options });
  assert.equal(report.ok, true);
  assert.deepEqual(options.queues, [1, 2]);
  assert.equal(report.checks.find(check => check.id === 'outbox').status, 'warn');
  assert.equal(store.listOutbox().length, 1);
  assert.equal(store.get('workflowSlots', 'global').revision, 1);
  assert(!options.calls.some(call => call.includes('create') || call.includes('stop') || call.includes('set') || call.includes('printenv')));
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_/);
});

test('doctor reports stale polling, missing model enrollment, orphaned VMs and expired reservations independently', async () => {
  const options = probes({ stale: true, credential: false, inventory: [{ name: 'PRIVATE_SANDBOX', status: 'running' }] });
  const report = await inspectEnvironment({ ...options, operations: () => ({
    outbox: [], executionCapacity: { status: 'claimed', attemptId: 'old', deadline: '2020-01-01T00:00:00.000Z' },
    workflowRuns: [], environments: [{ name: 'PRIVATE_SANDBOX', kind: 'attempt', attemptId: 'old' }]
  }) });
  assert.equal(report.ok, false);
  for (const id of ['temporal-worker', 'sbx-auth', 'execution-slot', 'orphaned-environments']) assert.equal(report.checks.find(check => check.id === id).status, 'fail', id);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_/);
});

test('missing journal and inaccessible coordinator remain distinct and create no state', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'homelab-doctor-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const dataDir = join(directory, 'PRIVATE_MISSING');
  const report = await inspectEnvironment({ ...probes(), dataDir, connect: async () => { throw new Error('PRIVATE_ENDPOINT'); } });
  assert.equal(report.ok, false);
  for (const id of ['journal', 'temporal']) assert.equal(report.checks.find(check => check.id === id).status, 'fail', id);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_/);
  await assert.rejects(access(dataDir), { code: 'ENOENT' });
});
