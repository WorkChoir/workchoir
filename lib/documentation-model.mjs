import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AppError } from './store.mjs';
import { isGuideAgent } from './agent-policy.mjs';
import { readRegular } from './workflow-engine.mjs';

function unavailable() {
  return new AppError(409, 'guide_model_unavailable', 'Activate one isolated documentation Agent for this Domain and check the execution slot.');
}

// Only an explicitly configured, active documentation Agent can see the
// bounded prompt. The source checkout and host credentials never enter the VM.
export function documentationModel({ store, domains, runtime, capacity, dataDir }) {
  function authorized(domainId) {
    const domain = domains.get(domainId);
    if (domain.documentation?.model !== 'codex' || (domain.enabled === false && !domain.guideEnabled)) throw unavailable();
    const matching = store.list('agents').filter(a => a.domainId === domainId && a.state === 'active' && isGuideAgent(a));
    if (matching.length !== 1) throw unavailable();
    return matching[0];
  }
  return async ({ domainId, kind, prompt, schema }) => {
    const agent = authorized(domainId);
    if (!['ask', 'generate'].includes(kind) || typeof prompt !== 'string' || prompt.length > 100000 || !schema) throw unavailable();
    const runId = 'guide-' + kind + '-' + randomUUID();
    const lease = capacity.acquire({ id: runId, domainId });
    if (!lease) throw unavailable();
    const controller = new AbortController();
    const unwatch = capacity.watch?.(lease.attemptId, controller);
    let dir, uncertain = false;
    try {
      const root = resolve(runtime.artifactRoot ?? join(dataDir, 'workflow-artifacts'));
      await mkdir(root, { mode: 0o700, recursive: true });
      dir = await mkdtemp(join(root, 'documentation-'));
      const contextPath = join(dir, 'context'), outputPath = join(dir, 'output');
      await mkdir(contextPath, { mode: 0o700 });
      await mkdir(outputPath, { mode: 0o700 });
      await writeFile(join(contextPath, 'schema.json'), JSON.stringify(schema), { mode: 0o600, flag: 'wx' });
      controller.signal.throwIfAborted();
      uncertain = true;
      const result = await runtime.execute(agent, {
        runId, attemptId: randomUUID(), prompt, contextPath, outputPath,
        executionCapabilities: ['context.read', 'artifact.write'], signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)])
      });
      uncertain = result.executionStopped !== true;
      if (uncertain || result.code !== 0) throw unavailable();
      const current = authorized(domainId);
      if (current.id !== agent.id || current.revision !== agent.revision) throw unavailable();
      const bytes = await readRegular(outputPath, 'response.json', 128 * 1024);
      controller.signal.throwIfAborted();
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      if (typeof error.executionStopped === 'boolean') uncertain = !error.executionStopped;
      throw unavailable();
    } finally {
      unwatch?.();
      const slot = capacity.release(lease, uncertain);
      if (uncertain) {
        // Only a verified missing sandbox can free a failed Guide create.
        // Leave artifacts untouched for inspection after any uncertain exit.
        try { await capacity.checkGuide(runtime, slot.revision, slot.id); } catch { /* Another owner or an unavailable journal keeps the current state. */ }
      }
      // Keep uncertain attempts for inspection. Never read or remove files
      // still mounted into a worker whose shutdown has not been confirmed.
      if (dir && !uncertain) await rm(dir, { recursive: true, force: true });
    }
  };
}
