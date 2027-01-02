import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture, network, okay, provision } from './fixtures/sandbox-runtime.mjs';
import { validateWorkflow } from '../lib/domain-workflows.mjs';
import { validateAgentDraft } from '../lib/agent-policy.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { Conversations } from '../lib/conversations.mjs';
import { documentationModel } from '../lib/documentation-model.mjs';
import { ExecutionCapacity, isChatAttempt } from '../lib/execution-capacity.mjs';

const response = { reply: 'Check the deployment record.', question: '', recommendation: '', refs: [], goal: 'Identify the current deployment.',
  decisions: [], terms: [], open: [], excluded: [], success: '', steps: [] };
const envelope = { type: 'result', subtype: 'success', is_error: false, session_id: 'sample-1', structured_output: response };

async function setup(t, options = {}) {
  const policies = structuredClone(network);
  policies.rules[1].resources = ['api.anthropic.com:443'];
  const { runtime, store, dataDir, resources, calls } = await fixture(t, { network: policies });
  const domain = { id: 'public', enabled: true, name: 'Public library', resources: [] };
  const domains = new DomainDirectory({ store, configured: [domain] });
  const agent = store.create('agents', { ...validateAgentDraft({ domainId: domain.id, roleTemplateId: 'developer',
    provider: 'claude', runtime: 'docker-microvm', name: 'Release specialist', purpose: 'Review rollouts.',
    capabilities: ['context.read', 'artifact.write'] }, { domain }), state: 'active' });
  assert.equal((await runtime.preview(agent)).readiness.ready, false);
  runtime.config.templates.claude = 'runtime.example/agent@sha256:' + 'd'.repeat(64);
  runtime.config.kits.claude = 'runtime.example/kit@sha256:' + 'c'.repeat(64);
  runtime.config.claudeAskBudgetUsd = 0.4;
  const command = runtime.commandRun.bind(runtime);
  runtime.commandRun = async (args, settings) => {
    if (args[0] === 'secret') return okay(args.includes('--json')
      ? { secrets: [{ name: 'anthropic' }], custom_secrets: [], env_only_count: 0 } : 'present');
    if (args[0] === 'inspect' && resources.has(args[1])) return okay({ ...resources.get(args[1]),
      name: args[1], kits: [runtime.config.kits.claude], image_digest: runtime.config.templates.claude.split('@')[1], auth_mode: 'anthropic' });
    if (args[0] === 'rm') { resources.delete(args[2]); return okay(''); }
    if (args[0] === 'stop' && options.unknownStop) return { code: 1 };
    const result = await command(args, settings);
    return args[0] === 'exec' && args.includes('claude') ? okay(options.reply ?? envelope) : result;
  };
  const provisioned = await provision({ runtime, agent });
  assert.equal(provisioned.ready, true);
  calls.length = 0;
  const capacity = new ExecutionCapacity(store);
  const model = documentationModel({ store, domains, runtime, capacity, dataDir });
  const service = new Conversations({ store, domains, capacity, model });
  const ask = async () => {
    const thread = service.execute(domain.id, 'send', { agentId: agent.id, skillId: 'investigate', intent: 'answer',
      message: 'Why is production stale?' }, 'ask-specialist');
    await service.pending.get(thread.id);
    return service.view(domain.id, thread.id).turns[0];
  };
  return { runtime, store, agent, model, capacity, ask, resources, calls, provisioned };
}

test('direct Claude Ask uses a fresh bounded specialist session, denies tools, verifies structured output and releases capacity', async t => {
  const { ask, calls, resources, capacity, provisioned, store } = await setup(t);
  const turn = await ask();
  assert.equal(turn.answer?.reply, response.reply);
  const executions = calls.filter(c => c.args[0] === 'exec');
  assert.equal(executions.length, 1);
  const { args, settings } = executions[0];
  assert.ok(args.includes('claude') && !args.includes('codex'));
  for (const flag of ['--bare', '--strict-mcp-config', '--no-session-persistence', '--print']) assert.ok(args.includes(flag));
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  for (const [flag, expected] of [['--tools', ''], ['--disallowedTools', 'mcp__*'], ['--permission-mode', 'dontAsk'],
    ['--max-budget-usd', '0.4'], ['--mcp-config', '{"mcpServers":{}}']]) assert.equal(args[args.indexOf(flag) + 1], expected);
  assert.equal(JSON.parse(args[args.indexOf('--json-schema') + 1]).additionalProperties, false);
  assert.match(settings.input, /Why is production stale/);
  assert.ok(!args.join(' ').includes('Why is production stale'));
  const attempt = store.list('environments').find(row => row.kind === 'attempt');
  assert.equal(attempt.providerSessionId, 'sample-1');
  assert.equal(attempt.workspacePath, undefined);
  assert.deepEqual([...resources.keys()], [provisioned.name]);
  assert.deepEqual(capacity.occupied(), []);
});

test('a direct question budget cannot authorize a Claude workflow or arbitrary execution', async t => {
  const { agent, runtime, calls } = await setup(t);
  const review = validateWorkflow({ name:'Plan', objective:'Check a release', domainId:agent.domainId,
    steps:[{ id:'check', name:'Check', agentId:agent.id, capabilities:['context.read','artifact.write'] },
      { id:'review', name:'Review', kind:'owner-review' }] }, { domain:{id:agent.domainId}, agents:[agent] });
  assert.equal(review.valid,false);
  assert.ok(review.errors.some(e => e.code === 'specialist_ask_only'));
  await assert.rejects(runtime.execute(agent,{runId:'other',attemptId:'one',prompt:'Write a file'}),
    {code:'unsupported_provider',executionStopped:true});
  assert.equal(calls.length,0);
});

test('Claude Ask refuses malformed output, missing budget, Guide work and provider fallback', async t => {
  const { runtime, model, agent, calls, ask, capacity } = await setup(t, {
    reply: { ...envelope, result: JSON.stringify(response), structured_output: { ...response, tool: 'deploy' } }
  });
  assert.ok((await ask()).error);
  const request = { domainId: agent.domainId, prompt: 'A question', schema: { type: 'object' }, kind: 'ask' };
  const unavailable = { code: 'guide_model_unavailable' };
  await assert.rejects(model(request), unavailable);
  await assert.rejects(model({ ...request, kind: 'generate', specialist: agent.id }), unavailable);
  delete runtime.config.claudeAskBudgetUsd;
  await assert.rejects(model({ ...request, specialist: agent.id }), unavailable);
  assert.equal(calls.filter(c => c.args[0] === 'exec').length, 1);
  assert.deepEqual(capacity.occupied(), []);
});

test('uncertain Claude shutdown retains the exact lease after restart and requires proof of the same stopped VM', async t => {
  const options = {};
  const { ask, store, agent, resources, runtime } = await setup(t, options);
  options.unknownStop = true;
  assert.ok((await ask()).error);
  const attempt = store.list('environments').find(row => row.kind === 'attempt');
  assert.equal(isChatAttempt(agent, attempt), true);
  assert.equal(isChatAttempt({ ...agent, provider: 'codex' }, attempt), false);
  const recovered = new ExecutionCapacity(store);
  assert.equal(recovered.snapshot().reservations[0].canCheck, true);
  await recovered.checkWorkers(runtime);
  assert.equal(recovered.occupied().length, 1);
  resources.get(attempt.name).state = 'stopped';
  await recovered.checkWorkers(runtime);
  assert.deepEqual(recovered.occupied(), []);
  assert.equal(store.list('chatAttempts').length, 1);
});
