import { mkdir, readFile, readdir, writeFile, rm, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError } from './store.mjs';
import { assertCapability } from './agent-policy.mjs';
import { withDependencies, outcomeChecks, verifyWriteBase } from './development.mjs';
import { prepareCheckout, inspectEvidence } from './executor.mjs';
import { normalizeAttachments, materializeContext, verifyContext } from './attachments.mjs';
import { readRegular } from './workflow-engine.mjs';

// Reuses the existing exact-patch review/application/release boundary. This
// function runs under the workflow's fenced slot; it never enqueues another worker.
export function createCodePreparer({ store, domains, dataDir, runtime, sources }) {
  const prepare = async ({ agent, run, attempt, step, contextPath, outputPath, signal, prompt }) => {
    assertCapability(agent, 'code.prepare');
    if (!step.capabilities.includes('code.prepare') || !step.repositoryBindingId) throw new AppError(403, 'code_binding_required', 'Code preparation requires the exact step grant and repository binding.');
    const repository = domains.repository(run.domainId, step.repositoryBindingId);
    const files = [];
    for (const entry of await readdir(contextPath, { withFileTypes: true })) {
      if (!entry.isFile() || entry.isSymbolicLink()) throw new AppError(422, 'invalid_context', 'Code preparation accepts only collected context files.');
      files.push({ path: entry.name, contentBase64: (await readFile(join(contextPath, entry.name))).toString('base64') });
    }
    const context = normalizeAttachments(files);
    const admitted = { projectId: run.domainId, domainId: run.domainId, repositoryBindingId: repository.repositoryBindingId, bindingDigest: repository.bindingDigest, workflowId: 'development', title: `${step.name}: ${run.definition.name}`.slice(0, 250), objective: run.definition.objective, issue: null, executor: agent.provider, context: 'domain-work', policy: 'prepare-only-v1', contextBundle: context.bundle, workflowRunId: run.id, sourceAttemptId: attempt.id, agentId: agent.id, runtime: agent.runtime };
    const { record, duplicate } = store.create(admitted, `workflow-code-${attempt.id.replace(/[^\w.-]/g, '-').slice(-130)}`, () => store.saveContextFiles(context.files));
    if (duplicate) throw Object.assign(new AppError(409, 'code_attempt_exists', 'This code attempt already has a record and cannot be executed twice.'), { executionStopped: false });
    const checkoutPath = join(dataDir, 'checkouts', record.id), caseContext = join(dataDir, 'context', record.id);
    let launched = false, finished = false;
    try {
      store.update(record.id, { status: 'preparing', stage: 1 }, 'Preparing the explicit Domain repository for the approved workflow handoff.');
      const selected = await sources?.prepare(repository, record);
      const preparation = await prepareCheckout(repository, checkoutPath, signal, selected);
      if (selected) preparation.sourceSnapshot = { base: selected.base, local: selected.local, origin: selected.origin, dirty: selected.dirty };
      await materializeContext(store, context.bundle, caseContext);
      store.update(record.id, { status: 'running', ...preparation, contextPath: caseContext }, 'Developer Agent receives its own isolated checkout and immutable handoff context.');
      const response = await withDependencies(preparation, signal, async () => {
        await verifyWriteBase(sources, repository, preparation);
        signal?.throwIfAborted();
        launched = true;
        const result = await runtime.execute(agent, { runId: run.id, attemptId: attempt.id, prompt: `${prompt}\n\nImplement the approved handoff in the separately mounted workspace. Do not write application code in the artifact output directory. Keep result.json and declared review artifacts in output. The host will collect the exact patch for a separate owner decision. Do not commit, push or release.`, contextPath: caseContext, outputPath, workspacePath: checkoutPath, capabilities: step.capabilities, signal });
        finished = true;
        return result;
      }, { stripMetadata: true });
      if (response.code !== 0) throw new AppError(422, 'agent_failed', 'The Developer Agent did not complete successfully.');
      await verifyContext(context.bundle, caseContext);
      const raw = await readRegular(outputPath, 'result.json', 100_000);
      const result = JSON.parse(raw.toString('utf8'));
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new AppError(422, 'invalid_result', 'Developer result must be an object.');
      const summary = typeof result.summary === 'string' ? result.summary.slice(0, 12000) : 'Prepared development work requires owner review.';
      store.update(record.id, { status: 'validating', stage: 2, summary }, 'Collecting independent patch evidence.');
      const evidence = await inspectEvidence(checkoutPath, preparation.baseCommit, [{ name: 'Application validation', status: 'unverified', independent: false, detail: 'Agent claims are unverified. Inspect the prepared patch and run suitable application checks.' }], summary, preparation.reviewGitPath, signal, context.bundle.digest);
      evidence.checks.push(...outcomeChecks(record, evidence));
      const unresolved = result.status !== 'completed' || !evidence.diff.trim() || result.openQuestions?.some(item => item.blocking);
      if (unresolved) evidence.checks.push({ name: 'Workflow handoff', independent: true, status: 'fail',
        detail: 'The worker has no completed, unblocked patch. Inspect the linked workflow before proceeding.' });
      await mkdir(outputPath, { recursive: true, mode: 0o700 });
      await writeFile(join(outputPath, 'development-review.md'), `# Development review\n\nPrepared case: ${record.id}\n\nBase revision: ${preparation.baseCommit}\n\nPatch digest: ${evidence.digest}\n\n${summary}\n\nOpen this case in Home Lab for exact patch review, application and separately approved release.\n`, { flag: 'wx', mode: 0o600 });
      result.artifacts = [...(Array.isArray(result.artifacts) ? result.artifacts : []).filter(item => item.path !== 'development-review.md'), { path: 'development-review.md', mediaType: 'text/markdown' }];
      const replacement = join(outputPath, `.result-${randomUUID()}.tmp`);
      try {
        await writeFile(replacement, JSON.stringify(result), { flag: 'wx', mode: 0o600 });
        await rename(replacement, join(outputPath, 'result.json'));
      } finally { await rm(replacement, { force: true }); }
      store.update(record.id, { status: unresolved ? 'failed' : 'review_ready', stage: 3, summary, evidence },
        unresolved ? 'Inspect the originating workflow for a question or incomplete change.' : 'The patch requires its own review. No application or release was authorized.');
      return { ...response, preparedCaseId: record.id };
    } catch (error) {
      store.update(record.id, { status: launched && !finished ? 'interrupted' : 'failed', error: error.message }, 'Code preparation stopped. No automatic replay or external effect.');
      error.executionStopped = !launched || finished || error.executionStopped === true;
      throw error;
    }
  };
  return async input => {
    try { return await prepare(input); }
    catch (error) {
      // Deterministic failures before dispatch cannot leave a worker running.
      // Execution and duplicate-attempt paths above set uncertainty explicitly.
      error.executionStopped ??= true;
      throw error;
    }
  };
}
