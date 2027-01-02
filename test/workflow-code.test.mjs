import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, readdir, chmod, symlink, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Store } from '../lib/store.mjs';
import { createDemoRepository } from '../lib/executor.mjs';
import { createCodePreparer } from '../lib/workflow-code.mjs';

test('designer handoff produces a separately reviewable Developer patch without source writes or another execution slot', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-code-handoff-'));
  const store = new Store(join(dataDir, 'cases.sqlite'));
  t.after(async () => {
    store.close();
    for (const entry of await readdir(join(dataDir, 'context'), { withFileTypes: true }).catch(() => [])) if (entry.isDirectory()) await chmod(join(dataDir, 'context', entry.name), 0o700);
    await rm(dataDir, { recursive: true, force: true });
  });
  const source = join(dataDir, 'source'); await createDemoRepository(source);
  const original = await readFile(join(source, 'greeting.mjs'), 'utf8');
  const contextPath = join(dataDir, 'incoming'), outputPath = join(dataDir, 'output');
  await mkdir(contextPath); await mkdir(outputPath);
  await writeFile(join(contextPath, 'context.json'), JSON.stringify({ designSpec: 'Trim the input name.', acceptance: ['Whitespace-only names produce friend.'] }));
  const repository = { id: 'example', name: 'Example', repositoryPath: source, repositoryBindingId: 'primary', bindingDigest: 'a'.repeat(64), executor: 'codex' };
  let executions = 0, attack;
  const protectedFile = join(dataDir, 'host-only.json');
  const protectedContent = JSON.stringify({ status: 'completed', summary: 'Host bytes must remain unchanged.', artifacts: [] });
  await writeFile(protectedFile, protectedContent);
  const runtime = { async execute(agent, options) {
    executions++; assert.equal(agent.roleTemplateId, 'developer'); assert(options.capabilities.includes('code.prepare'));
    assert.notEqual(options.workspacePath, source); assert.notEqual(options.contextPath, contextPath);
    assert.match(await readFile(join(options.contextPath, 'context.json'), 'utf8'), /Trim the input/);
    await writeFile(join(options.workspacePath, 'greeting.mjs'), "export function greet(name) { return `Hello, ${name.trim() || 'friend'}!`; }\n");
    if (attack === 'result-symlink') await symlink(protectedFile, join(options.outputPath, 'result.json'));
    else if (attack === 'result-hardlink') await link(protectedFile, join(options.outputPath, 'result.json'));
    else await writeFile(join(options.outputPath, 'result.json'), JSON.stringify({ status: 'completed', summary: 'Trimmed the name. Application tests still need independent validation.', artifacts: [] }));
    if (attack === 'question') await writeFile(join(options.outputPath, 'result.json'), JSON.stringify({
      status: 'partial', summary: 'Waiting for a decision.', openQuestions: [{ question: 'Which audience?', blocking: true }], artifacts: [] }));
    if (attack === 'review-symlink') await symlink(protectedFile, join(options.outputPath, 'development-review.md'));
    return { code: 0, executionStopped: true };
  } };
  const prepare = createCodePreparer({ store, dataDir, domains: { repository: () => repository }, runtime });
  const launch = start => start();
  const args = { launch, agent: { id: 'developer', domainId: 'example', roleTemplateId: 'developer', provider: 'codex', runtime: 'docker-microvm', capabilities: ['code.prepare', 'context.read', 'artifact.write'] }, run: { id: 'run-example', domainId: 'example', definition: { name: 'Design implementation', objective: 'Implement the approved spec.' } }, attempt: { id: 'attempt-example' }, step: { name: 'Implement', capabilities: ['code.prepare', 'context.read', 'artifact.write'], repositoryBindingId: 'primary' }, contextPath, outputPath, prompt: 'Implement the handoff.' };
  const response = await prepare(args);
  const record = store.get(response.preparedCaseId);
  assert.equal(record.status, 'review_ready'); assert.equal(record.decision, null);
  assert.equal(record.workflowRunId, 'run-example'); assert.match(record.evidence.diff, /name\.trim/);
  assert(record.evidence.contextDigest); assert.equal(record.sourceAttemptId, 'attempt-example');
  assert.equal(await readFile(join(source, 'greeting.mjs'), 'utf8'), original);
  assert.equal(store.list().length, 1);
  await assert.rejects(prepare(args), { code: 'code_attempt_exists' }); assert.equal(executions, 1);
  await assert.rejects(prepare({ ...args, agent: { ...args.agent, roleTemplateId: 'designer', capabilities: ['context.read', 'artifact.write'] } }), { code: 'capability_denied' });
  await t.test('a changed GitHub base stops the handoff before the Developer can write', async () => {
    const live = { ...repository, release: { enabled: true, baseBranch: 'main' } };
    const prepareLive = createCodePreparer({ store, dataDir, domains: { repository: () => live }, runtime,
      sources: {
        prepare: async () => ({ base: record.baseCommit, origin: 'github', local: record.baseCommit }),
        verify: async (project, copy) => {
          assert.equal(project, live);
          assert.equal(copy.baseCommit, record.baseCommit);
          throw Object.assign(new Error('GitHub main advanced.'), { code: 'source_changed' });
        },
      },
    });
    await assert.rejects(prepareLive({ ...args, attempt: { id: 'moved-base' } }), { code: 'source_changed' });
    assert.equal(executions, 1);
  });
  attack = 'question';
  const incomplete = join(dataDir, 'incomplete');
  await mkdir(incomplete);
  const blocked = await prepare({ ...args, outputPath: incomplete, attempt: { id: 'question' } });
  assert.equal(store.get(blocked.preparedCaseId).status, 'failed');
  assert.ok(store.get(blocked.preparedCaseId).evidence.checks.some(c => c.independent && c.status === 'fail'));
  for (const kind of ['result-symlink', 'result-hardlink', 'review-symlink']) {
    await t.test(`rejects ${kind} without following or overwriting host files`, async () => {
      attack = kind;
      const attackOutput = join(dataDir, kind); await mkdir(attackOutput);
      await assert.rejects(prepare({ ...args, outputPath: attackOutput, attempt: { id: kind } }), { code: kind === 'review-symlink' ? 'EEXIST' : 'unsafe_artifact' });
      assert.equal(await readFile(protectedFile, 'utf8'), protectedContent);
      assert.equal(store.list().find(item => item.sourceAttemptId === kind).status, 'failed');
    });
  }
});
