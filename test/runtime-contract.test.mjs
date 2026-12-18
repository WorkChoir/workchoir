import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile } from 'node:fs/promises';
import { join } from 'node:path';
import { checkRuntimeContract } from './fixtures/runtime-contract.mjs';
import { fixture, network, provision } from './fixtures/sandbox-runtime.mjs';

test('runtime contract on the isolated sandbox transport', async t => {
  const f = await fixture(t, {
    async onDispatch(resource, args, settings) {
      assert.deepEqual(resource.host_mounts, [
        { host_path: f.outputPath, container_target: f.outputPath, read_only: false },
        { host_path: f.contextPath, container_target: '/workspace/context', read_only: true },
      ]);
      assert.equal(args[3], f.outputPath);
      for (const key of ['SSH_AUTH_SOCK', 'OPENAI_API_KEY', 'GITHUB_TOKEN', 'ANTHROPIC_API_KEY']) assert.ok(!(key in settings.env));
      await copyFile(join(f.contextPath, 'context.json'), join(f.outputPath, 'echo.json'));
    },
  });
  await checkRuntimeContract(f);
  assert.equal(f.resources.size, 2);
  assert.equal(f.calls.filter(call => call.args[0] === 'exec').length, 1);
  const requests = f.calls.map(call => call.args.join(' '));
  assert.ok(requests.includes('secret ls --global --json'));
  for (const [name, resource] of f.resources) {
    assert.equal(resource.state, 'stopped');
    assert.ok(requests.includes(`secret ls --sandbox ${name} --json`));
    assert.ok(requests.includes(`policy ls ${name} --type network --json`));
    assert.ok(requests.some(args => args.startsWith('create ') && args.includes('--name ' + name) && args.includes('--deny-network github.com:443')));
  }
});

for (const [code, changed] of [
  ['runtime_extra_credentials', { extraCredential: true }],
  ['runtime_extra_mount', { inspectOverride: { host_mounts: [{ host_path: '/unapproved' }] } }],
  ['runtime_schema_unknown', { inspectOverride: { mcp_servers: null } }],
  ['runtime_policy_broad', { sandboxNetwork: { rules: [...network.rules,
    { resource_type: 'network', decision: 'allow', resources: ['github.com:443'], actions: ['net:connect:tcp'] },
  ] } }],
]) {
  test('drift after provisioning stops the worker before dispatch: ' + code, async t => {
    const options = {};
    const f = await fixture(t, options);
    assert.ok((await provision(f)).ready);
    Object.assign(options, changed);
    const request = { runId: 'run', attemptId: 'attempt', prompt: 'Echo', contextPath: f.contextPath, outputPath: f.outputPath };
    await assert.rejects(f.runtime.execute(f.agent, request), { code, executionStopped: true });
    assert.ok(!f.calls.some(call => call.args[0] === 'exec'));
    assert.equal(f.resources.size, 2);
    for (const resource of f.resources.values()) assert.equal(resource.state, 'stopped');
  });
}
