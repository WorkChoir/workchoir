import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, rm, symlink, link } from 'node:fs/promises';
import { join } from 'node:path';
import { auditNetworkPolicy } from '../lib/agent-runtime.mjs';
import { validateAgentDraft } from '../lib/agent-policy.mjs';
import { fixture, network, okay, provision } from './fixtures/sandbox-runtime.mjs';

test('network parser rejects broader destinations, UDP and unknown schemas', () => {
  assert.equal(auditNetworkPolicy(network, 'codex').rules.length, 2);
  for (const policy of [{ unexpected: [] }, { rules: [{ decision: 'allow', resources: ['**'], resource_type: 'network' }] }, { rules: [{ decision: 'allow', resources: ['chatgpt.com'], resource_type: 'network', actions: ['net:connect:udp'] }] }]) assert.throws(() => auditNetworkPolicy(policy, 'codex'));
});

test('readiness never falls back from unavailable Local or Cloud and never calls a model', async t => {
  const f = await fixture(t);
  assert.equal((await f.runtime.readiness('local')).ready, false);
  assert.equal((await f.runtime.readiness('docker-cloud')).ready, false);
  assert.equal(f.calls.length, 0);
  assert.equal((await f.runtime.readiness('docker-microvm')).ready, true);
  assert.ok(!f.calls.some(call => ['create', 'exec'].includes(call.args[0])));
});

test('missing enrollment and broad network remain actionable, without creating an environment', async t => {
  const f = await fixture(t, { noAuth: true });
  const result = await provision(f);
  assert.equal(result.ready, false);
  assert.equal(result.state, 'action_required');
  assert.ok(result.blockedReasons.some(reason => reason.includes('--oauth')));
  assert.ok(!f.calls.some(call => call.args[0] === 'create'));
});

test('approved digest pins policy and provisioning is idempotent', async t => {
  const f = await fixture(t);
  await assert.rejects(f.runtime.provision(f.agent, 'stale'), { code: 'runtime_preview_changed' });
  const first = await provision(f), second = await provision(f);
  assert.equal(first.ready, true); assert.equal(first.id, second.id);
  assert.equal(f.calls.filter(call => call.args[0] === 'create').length, 1);
  const create = f.calls.find(call => call.args[0] === 'create');
  assert.equal(create.args[2], '--name'); // mountless provisioning
  assert.match(first.name, /^blog-solo-agent-researcher-/);
  assert.ok(create.args.includes('off') && create.args.includes('none'));
  assert.equal(create.settings.env.SSH_AUTH_SOCK, undefined);
  assert.equal(create.settings.env.OPENAI_API_KEY, undefined);
});

test('lost creation response reconciles the recorded identity instead of creating twice', async t => {
  const f = await fixture(t, { lostCreate: true });
  const first = await provision(f);
  assert.equal(first.state, 'unknown');
  const second = await provision(f);
  assert.equal(second.ready, true);
  assert.equal(f.calls.filter(call => call.args[0] === 'create').length, 1);
});

test('unknown outcome with absent inventory cannot blindly repeat creation', async t => {
  const f = await fixture(t, { lostCreate: true });
  await provision(f); f.resources.clear();
  const result = await provision(f);
  assert.equal(result.ready, false);
  assert.equal(f.calls.filter(call => call.args[0] === 'create').length, 1);
});

test('credentials for an additional service prevent ready status', async t => {
  const f = await fixture(t, { extraCredential: true });
  assert.equal((await provision(f)).ready, false);
});

test('fresh attempt gets read-only context, private output, a bounded provider session, and confirmed shutdown', async t => {
  const f = await fixture(t); await provision(f);
  const result = await f.runtime.execute(f.agent, { runId: 'run', attemptId: 'attempt', prompt: 'Prepare a proposal', contextPath: f.contextPath, outputPath: f.outputPath, executionCapabilities: ['context.read', 'artifact.write'] });
  assert.equal(result.executionStopped, true);
  const create = f.calls.filter(call => call.args[0] === 'create')[1];
  assert.ok(create.args.includes(`${f.contextPath}:/workspace/context:ro`));
  const execution = f.calls.find(call => call.args.includes('codex') && call.args[0] === 'exec');
  assert.ok(execution.args.includes('--ephemeral'));
  assert.equal(execution.settings.timeout, 20 * 60 * 1000);
  await assert.rejects(f.runtime.execute(f.agent, { runId: 'run', attemptId: 'attempt', prompt: 'repeat', contextPath: f.contextPath, outputPath: f.outputPath }), { code: 'attempt_already_started' });
});

test('step widening and non-developer source mounts fail before execution', async t => {
  const f = await fixture(t); await provision(f);
  const request = { runId: 'run', attemptId: 'attempt', prompt: 'x', contextPath: f.contextPath, outputPath: f.outputPath };
  await assert.rejects(f.runtime.execute(f.agent, { ...request, capabilities: ['code.prepare'] }), { code: 'step_capability_denied' });
  await assert.rejects(f.runtime.execute(f.agent, { ...request, workspacePath: '/private/source' }), { code: 'workspace_capability_denied' });
});

test('symlink context and output escape are rejected before creating an attempt', async t => {
  const f = await fixture(t); await provision(f);
  await symlink('/etc/passwd', join(f.contextPath, 'secret'));
  await assert.rejects(f.runtime.execute(f.agent, { runId: 'run', attemptId: 'attempt', prompt: 'x', contextPath: f.contextPath, outputPath: f.outputPath }), { code: 'runtime_unsafe_mount' });
  assert.equal(f.calls.filter(call => call.args[0] === 'create').length, 1);
});

test('uncertain stop retains uncertainty instead of claiming the provider was terminated', async t => {
  const f = await fixture(t); await provision(f);
  const resource = [...f.resources.values()][0]; resource.state = 'running';
  const before = f.runtime.commandRun.bind(f.runtime);
  f.runtime.commandRun = (args, settings) => args[0] === 'stop' ? Promise.resolve(okay('accepted')) : before(args, settings);
  const result = await f.runtime.stop(f.store.list('environments')[0].id);
  assert.equal(result.executionStopped, false);
  assert.equal(result.state, 'unknown');
});

test('revoked Agent authority is rechecked after provisioning and before model dispatch', async t => {
  const f = await fixture(t); await provision(f);
  f.store.put('agents', { ...f.agent, state: 'suspended' }, f.agent.revision);
  await assert.rejects(f.runtime.execute(f.agent, { runId: 'run', attemptId: 'attempt', prompt: 'x', contextPath: f.contextPath, outputPath: f.outputPath }), error => error.code === 'agent_authority_changed' && error.executionStopped === true);
  assert.ok(!f.calls.some(call => call.args[0] === 'exec' && call.args.includes('codex')));
});

test('hard-linked snapshots cannot expose host files through a permitted mount', async t => {
  const f = await fixture(t); await provision(f);
  const outside = join(f.dataDir, 'private.txt'); await writeFile(outside, 'private'); await link(outside, join(f.contextPath, 'linked.txt'));
  await assert.rejects(f.runtime.execute(f.agent, { runId: 'run', attemptId: 'attempt', prompt: 'x', contextPath: f.contextPath, outputPath: f.outputPath }), { code: 'runtime_unsafe_mount' });
});

test('Developer code.prepare uses a separate approved workspace and excludes host Git metadata', async t => {
  const f = await fixture(t);
  const draft = validateAgentDraft({ ...f.agent, roleTemplateId: 'developer', allowedOutputs: ['patch'], capabilities: ['context.read', 'artifact.write', 'code.prepare'] }, { domain: { id: 'blog' } });
  f.agent = f.store.put('agents', { ...f.agent, ...draft }, f.agent.revision);
  await provision(f);
  const workspacePath = join(f.dataDir, 'checkouts', 'prepared'); await mkdir(join(workspacePath, '.git'), { recursive: true });
  const request = { runId: 'run', attemptId: 'attempt', prompt: 'x', contextPath: f.contextPath, outputPath: f.outputPath, workspacePath, capabilities: ['context.read', 'artifact.write', 'code.prepare'] };
  await assert.rejects(f.runtime.execute(f.agent, request), { code: 'runtime_git_metadata' });
  await rm(join(workspacePath, '.git'), { recursive: true });
  assert.equal((await f.runtime.execute(f.agent, request)).executionStopped, true);
  const create = f.calls.filter(call => call.args[0] === 'create')[1];
  assert.equal(create.args[2], workspacePath);
  assert.ok(create.args.includes(`${f.outputPath}:${f.outputPath}`));
  assert.ok(f.calls.some(call => call.args.includes('--add-dir') && call.args.includes(f.outputPath)));
});

test('provider transport failure cannot release the slot when VM shutdown is unconfirmed', async t => {
  const f = await fixture(t, { executeError: true }); await provision(f);
  const before = f.runtime.commandRun.bind(f.runtime);
  f.runtime.commandRun = (args, settings) => args[0] === 'stop' ? Promise.resolve(okay('accepted')) : before(args, settings);
  await assert.rejects(f.runtime.execute(f.agent, { runId: 'run', attemptId: 'attempt', prompt: 'x', contextPath: f.contextPath, outputPath: f.outputPath }), error => error.executionStopped === false && typeof error.environmentId === 'string');
  assert.equal(f.store.list('environments').find(record => record.kind === 'attempt').state, 'unknown');
});
