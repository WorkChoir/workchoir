import net from 'node:net';
import { loadDomainConfiguration } from './domains.mjs';
import { RuntimeManager } from './agent-runtime.mjs';
import { readOperations, defaultDataDir } from './operations.mjs';
import { codexArguments, runProcess } from './executor.mjs';

export function probeLoopback() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => server.close(error => error ? reject(error) : resolve()));
  });
}

// Diagnostic output is deliberately categorical: child stdout/stderr, auth
// identities, private repository paths and config contents are never returned.
export async function inspectEnvironment({ all = false, live = false, auth = false, configPath, run = runProcess, loopback = probeLoopback,
  dataDir = defaultDataDir(), operations = readOperations, connect = connectTemporal,
  address = process.env.HOMELAB_TEMPORAL_ADDRESS, namespace = process.env.HOMELAB_TEMPORAL_NAMESPACE ?? 'home-lab' } = {}) {
  live ||= all;
  auth ||= all;
  const checks = [];
  const add = (id, status, message) => checks.push({ id, status, message });
  async function command(name, args) {
    try { return await run(name, args, { timeout: 5000 }); }
    catch (error) { return { code: null, errorCode: error.code }; }
  }
  const [major, minor] = process.versions.node.split('.').map(Number);
  add('node', major > 22 || major === 22 && minor >= 13 ? 'pass' : 'fail', 'Node.js 22.13 or newer is required.');
  try {
    const { DatabaseSync } = await import('node:sqlite');
    const database = new DatabaseSync(':memory:'); database.close();
    add('sqlite', 'pass', 'Built-in SQLite is available.');
  } catch { add('sqlite', 'fail', 'This Node runtime cannot open built-in SQLite.'); }
  const git = await command('git', ['--version']);
  add('git', git.code === 0 ? 'pass' : 'fail', git.code === 0 ? 'Git is available.' : git.errorCode === 'ENOENT' ? 'Git is missing from PATH.' : 'Git could not run in this environment.');
  try { await loopback(); add('loopback', 'pass', 'An ephemeral IPv4 loopback listener can open and close.'); }
  catch (error) {
    add('loopback', 'fail', ['EPERM', 'EACCES'].includes(error.code)
      ? 'This environment denies loopback listening. Run Home Lab in a context that permits local server sockets; this is a prerequisite failure, not an application test failure.'
      : 'The loopback listener probe failed. Check local socket availability before starting the server.');
  }
  if (configPath) {
    try {
      const domains = await loadDomainConfiguration(configPath);
      const enabled = domains.filter(domain => domain.enabled);
      const repositories = enabled.flatMap(domain => domain.resources.filter(resource => resource.kind === 'repository' && resource.enabled));
      add('config', 'pass', `Private Domains enabled ${enabled.length}, disabled ${domains.length - enabled.length}. Enabled repositories ${repositories.length}.`);
      for (const [index, repository] of repositories.entries()) {
        const path = repository.repositoryPath;
        if (!path) { add(`repository-${index + 1}`, 'fail', 'An enabled repository binding needs an absolute local repository path.'); continue; }
        const head = await command('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-C', path, 'rev-parse', '--verify', 'HEAD']);
        add(`repository-${index + 1}`, head.code === 0 ? 'pass' : 'fail', head.code === 0 ? 'Enabled repository has a committed HEAD; uncommitted changes will be excluded.' : 'Enabled repository is unavailable or has no committed HEAD.');
      }
      if (repositories.length && !live && !auth) add('private-execution', 'warn', 'Private repositories use Codex. Run doctor --live for coding-agent prerequisites.');
    } catch { add('config', 'fail', 'Check the private Domain configuration and resource bindings. Values are omitted from this report.'); }
  }
  if (live || auth) {
    const version = await command('codex', ['--version']);
    if (version.code !== 0) {
      add('codex', 'fail', version.errorCode === 'ENOENT' ? 'Codex is missing from PATH.' : 'Codex could not run. Check installation and local process permissions.');
    } else {
      add('codex', 'pass', 'Codex is available.');
      const help = await command('codex', ['--help']);
      const execHelp = await command('codex', ['exec', '--help']);
      const features = await command('codex', ['features', 'list']);
      const args = codexArguments(process.cwd());
      const disabledFeatures = args.flatMap((arg, index) => arg === '--disable' ? [args[index + 1]] : []);
      const presentFeatures = new Set((features.stdout ?? '').split('\n').map(line => line.trim().split(/\s+/)[0]));
      const globalFlags = ['--no-daemon', '--ask-for-approval'];
      const execFlags = ['--ignore-user-config', '--ephemeral', '--json', '--output-schema', '--sandbox', '--disable', '--config', '--cd'];
      const supported = help.code === 0 && execHelp.code === 0 && features.code === 0 && globalFlags.every(flag => help.stdout.includes(flag)) && execFlags.every(flag => execHelp.stdout.includes(flag)) && disabledFeatures.every(feature => presentFeatures.has(feature));
      add('codex-flags', supported ? 'pass' : 'fail', supported ? 'CLI help exposes the flags and feature names required by this adapter.' : 'Codex does not expose all required adapter flags/features. Use a compatible CLI; the sandbox profile has not been weakened.');
      if (auth) {
        const status = await command('codex', ['login', 'status']);
        add('codex-auth', status.code === 0 ? 'pass' : 'fail', status.code === 0 ? 'Codex reports local authentication configured; model access was not tested.' : 'Codex did not report usable local authentication. Authenticate outside Home Lab.');
      } else add('codex-auth', 'warn', 'Authentication was not checked. Use --auth for a read-only local login status check.');
    }
    const gh = await command('gh', ['--version']);
    add('github', gh.code === 0 ? 'pass' : 'warn', gh.code === 0 ? 'GitHub CLI is available; repository access was not checked.' : 'GitHub CLI is unavailable. GitHub issue intake will require it; manual task intake does not.');
    add('live-validation', 'warn', 'No model call, sandboxed task or GitHub request was made. These prerequisite checks do not prove live execution readiness.');
  }
  if (all) {
    let snapshot;
    try { snapshot = operations(dataDir); }
    catch { add('journal', 'fail', 'Workflow metadata is unavailable. Check HOMELAB_DATA_DIR and initialize Home Lab before inspecting its journal.'); }
    if (snapshot) inspectJournal(add, snapshot);
    await inspectDocker(add, snapshot, run);
    await inspectTemporal(add, address, namespace, connect);
  }
  return { mode: all ? 'all-prerequisites' : live || auth ? 'live-prerequisites' : 'demo-prerequisites', ok: checks.every(check => check.status !== 'fail'), checks };
}

function inspectJournal(add, { outbox, executionCapacity: slot, executionSlots, workflowRuns, environments }) {
  add('journal', 'pass', 'Workflow metadata is readable.');
  add('outbox', outbox.length ? 'warn' : 'pass', outbox.length
    ? `${outbox.length} pending command(s). Check dispatch diagnostics if the queue does not drain.`
    : 'No undelivered commands.');
  const active = workflowRuns.flatMap(run => run.attempts.filter(attempt => ['claimed', 'executing'].includes(attempt.status)));
  const slots = executionSlots ?? (slot ? [slot] : []);
  const busy = slots.filter(s => s.attemptId);
  const healthy = slots.length && slots.every(s => s.attemptId
    ? s.status === 'claimed' && Date.parse(s.deadline) > Date.now() &&
      (s.attemptId.startsWith('legacy:') || active.some(a => a.id === s.attemptId))
    : s.status === 'idle') && active.every(a => busy.some(s => s.attemptId === a.id));
  if (healthy && !busy.length) add('execution-slot', 'pass', 'Execution capacity is idle.');
  else if (healthy) add('execution-slot', 'pass', busy.length === 1 ? 'One execution reservation is held within its deadline.' : 'Two execution reservations are held within their deadlines.');
  else add('execution-slot', 'fail', 'Execution capacity is missing, expired, inconsistent or awaiting reconciliation. Inspect the owning attempt before reusing it.');
  const uncertain = environments.filter(item => item.state === 'unknown' || item.state === 'reconciliation_required');
  if (uncertain.length) add('uncertain-environments', 'fail', `${uncertain.length} environment(s) have uncertain outcomes. Verify termination before retrying.`);
}

async function inspectDocker(add, snapshot, run) {
  // The metadata probes do not require a live data directory or a writable store.
  const runtime = new RuntimeManager({ dataDir: process.cwd(), runProcess: run });
  const { dimensions } = await runtime.readiness('docker-microvm', 'codex');
  for (const [field, id] of [['host', 'sbx-host'], ['policyEnforcement', 'sbx-policy'], ['providerAuth', 'sbx-auth']]) {
    const { status, reason } = dimensions[field];
    add(id, status === 'ready' ? 'pass' : status === 'unknown' ? 'warn' : 'fail', reason);
  }
  if (!snapshot || dimensions.host.status !== 'ready') {
    add('orphaned-environments', 'warn', 'Sandbox inventory comparison requires a readable journal and running daemon.');
    return;
  }
  try {
    const inventory = await runtime.commandRun(['ls', '--json']);
    if (inventory.code !== 0) throw new Error();
    const items = JSON.parse(inventory.stdout);
    if (!Array.isArray(items) || items.some(item => typeof item.name !== 'string' || typeof item.status !== 'string')) throw new Error();
    const known = new Map(snapshot.environments.map(item => [item.name, item]));
    let orphaned = 0, untracked = 0;
    for (const item of items) {
      if (['stopped', 'exited', 'terminated'].includes(item.status.toLowerCase())) continue;
      const record = known.get(item.name);
      if (!record) {
        // A similar name is a lead only. Other installations can share a daemon.
        if (/-agent-.+-[a-f0-9]{8}-[a-f0-9]$/.test(item.name)) untracked++;
        continue;
      }
      const slot = snapshot.executionSlots?.find(s => s.attemptId === record.attemptId) ?? snapshot.executionCapacity;
      const expected = record.kind === 'attempt'
        ? record.attemptId && record.attemptId === slot?.attemptId && slot.status === 'claimed' && Date.parse(slot.deadline) > Date.now()
        : record.state === 'provisioning' && Date.now() - Date.parse(record.updatedAt) < 180_000;
      if (!expected) orphaned++;
    }
    add('orphaned-environments', orphaned ? 'fail' : 'pass', orphaned
      ? `${orphaned} managed sandbox(es) are active without a current attempt or provisioning request. Inspect before stopping or retrying.`
      : 'No unexpected active managed sandboxes found.');
    if (untracked) add('untracked-environments', 'warn', `${untracked} active sandbox(es) match the naming pattern but have no local record. Check ownership before taking action.`);
  } catch { add('orphaned-environments', 'fail', 'Could not compare sandbox inventory with the journal. Check daemon access and the supported sbx version.'); }
}

async function connectTemporal(address) {
  const { Connection } = await import('@temporalio/client');
  return Connection.connect({ address, connectTimeout: 5000 });
}

async function inspectTemporal(add, address, namespace, connect) {
  if (!address) {
    add('temporal', 'fail', 'Set HOMELAB_TEMPORAL_ADDRESS to the same coordinator used by Home Lab.');
    return;
  }
  let connection;
  try {
    connection = await connect(address);
    add('temporal', 'pass', 'Temporal responded to the SDK connection check.');
  } catch {
    add('temporal', 'fail', 'Check the Temporal service, address and installed SDK dependencies.');
    return;
  }
  try {
    const describe = operation => connection.withDeadline(Date.now() + 5000, operation);
    const service = connection.workflowService;
    const { namespaceInfo } = await describe(() => service.describeNamespace({ namespace }));
    if (namespaceInfo?.state !== 1 || namespaceInfo.name !== namespace) throw new Error();
    add('temporal-namespace', 'pass', 'The configured Temporal namespace is registered.');
    // Both workflow (1) and activity (2) polling are required to advance work.
    const queues = await Promise.allSettled([1, 2].map(taskQueueType => describe(() => service.describeTaskQueue({
      namespace, taskQueue: { name: 'home-lab-domain-workflows' }, taskQueueType,
    }))));
    const polling = queues.every(result => result.status === 'fulfilled' && result.value.pollers?.some(
      poller => Number(poller.lastAccessTime?.seconds) * 1000 >= Date.now() - 120_000));
    add('temporal-worker', polling ? 'pass' : 'fail', polling
      ? 'Workflow and activity pollers were observed within two minutes.'
      : 'Could not verify recent workflow and activity polling. Check the Home Lab worker and task queue permissions.');
  } catch { add('temporal-namespace', 'fail', 'Could not verify a registered namespace. Check the namespace setting and access.'); }
  finally { await connection.close().catch(() => {}); }
}
