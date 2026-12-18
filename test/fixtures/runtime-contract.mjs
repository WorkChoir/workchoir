import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// A harness supplies an isolated, unprivileged research Agent and substitutes a
// deterministic context echo for inference. No provider CLI details belong here.
export async function checkRuntimeContract({ runtime, agent, dataDir, contextPath, outputPath }) {
  await writeFile(join(dataDir, 'host-only.txt'), 'outside the grant');
  const snapshot = '{"topic":"runtime contract"}';
  await writeFile(join(contextPath, 'context.json'), snapshot);
  const preview = await runtime.preview(agent);
  assert.ok(preview.readiness.ready, preview.blockedReasons.join(' '));
  assert.equal(preview.effectivePolicy.credentials, 'model-only');
  assert.deepEqual(preview.effectivePolicy.filesystem, {
    context: 'read-only-snapshot', output: 'isolated-attempt-directory', hostRepository: 'not-mounted',
  });
  const provisioned = await runtime.provision(agent, preview.digest);
  assert.ok(provisioned.ready, provisioned.blockedReasons.join(' '));
  assert.equal((await runtime.inspect(provisioned.id)).executionStopped, true);

  const request = {
    runId: 'probe-run', attemptId: 'probe-attempt', prompt: 'Echo the synthetic context.',
    executionCapabilities: ['context.read', 'artifact.write'], contextPath, outputPath,
  };
  await assert.rejects(runtime.execute(agent, { ...request, workspacePath: dataDir }), { code: 'workspace_capability_denied' });
  await assert.rejects(runtime.execute(agent, { ...request, executionCapabilities: [...request.executionCapabilities, 'code.prepare'] }), { code: 'step_capability_denied' });

  const result = await runtime.execute(agent, request);
  assert.equal(result.code, 0, 'Runtime boundary probe failed with exit code ' + result.code);
  assert.notEqual(result.environmentId, provisioned.id);
  assert.equal(result.executionStopped, true);
  assert.equal((await runtime.inspect(result.environmentId)).executionStopped, true);
  assert.deepEqual(await readdir(contextPath), ['context.json']);
  assert.equal(await readFile(join(contextPath, 'context.json'), 'utf8'), snapshot);
  assert.deepEqual(await readdir(outputPath), ['echo.json']);
  assert.equal(await readFile(join(outputPath, 'echo.json'), 'utf8'), snapshot);

  // Ensure replay is refused by identity even with a clean output directory.
  const retryPath = outputPath + '-replay';
  await mkdir(retryPath);
  await assert.rejects(runtime.execute(agent, { ...request, outputPath: retryPath }), { code: 'attempt_already_started' });
  assert.deepEqual(await readdir(retryPath), []);
}
