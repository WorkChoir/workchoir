import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AppError } from './store.mjs';
import { isGuideAgent } from './agent-policy.mjs';
import { readRegular } from './workflow-engine.mjs';

function unavailable() {
  return new AppError(409, 'guide_model_unavailable', 'Activate one isolated documentation Agent for this Domain and check the execution slot.');
}

// The Guide uses its dedicated Agent. Direct conversations send a role and
// the owner's messages to a specialist without mounting a repository.
export function documentationModel({ store, domains, runtime, capacity, dataDir }) {
  function authorized(domainId, specialist) {
    const domain = domains.get(domainId);
    if (specialist) {
      const current = store.get('agents', specialist);
      if (!domain.enabled || current.domainId !== domainId || current.guideOnly || current.state !== 'active' ||
        current.provider !== 'codex' || current.runtime !== 'docker-microvm') throw unavailable();
      return current;
    }
    if (domain.documentation?.model !== 'codex' || (domain.enabled === false && !domain.guideEnabled)) throw unavailable();
    const matching = store.list('agents').filter(a => a.domainId === domainId && a.state === 'active' && isGuideAgent(a));
    if (matching.length !== 1) throw unavailable();
    return matching[0];
  }
  async function execute({ domainId, kind, prompt, schema, specialist }, lease) {
    if (lease) {
      const chat = capacity.chatAttempt(lease);
      if (chat?.state !== 'reserved' || chat.domainId !== domainId || chat.specialist !== specialist ||
          capacity.isRunning(lease.attemptId)) throw unavailable();
    }
    const controller = new AbortController();
    let dir, unwatch, uncertain = false;
    try {
      const agent = authorized(domainId, specialist);
      if (!['ask', 'generate'].includes(kind) || typeof prompt !== 'string' || prompt.length > 100000 || !schema) throw unavailable();
      lease ??= capacity.reserveChat({ domainId, kind, specialist });
      if (!lease) throw unavailable();
      unwatch = capacity.watch(lease.attemptId, controller);
      const root = resolve(runtime.artifactRoot ?? join(dataDir, 'workflow-artifacts'));
      await mkdir(root, { mode: 0o700, recursive: true });
      dir = await mkdtemp(join(root, 'documentation-'));
      const contextPath = join(dir, 'context'), outputPath = join(dir, 'output');
      await mkdir(contextPath, { mode: 0o700 });
      await mkdir(outputPath, { mode: 0o700 });
      await writeFile(join(contextPath, 'schema.json'), JSON.stringify(schema), { mode: 0o600, flag: 'wx' });
      controller.signal.throwIfAborted();
      const request = {
        runId: lease.runId, attemptId: lease.attemptId, ...(specialist && { discussion: true }), prompt, contextPath, outputPath,
        executionCapabilities: ['context.read', 'artifact.write'], signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)])
      };
      const dispatch = (state, id) => {
        capacity.dispatchChat(lease, state, id);
        uncertain = true;
      };
      // Adapters without a journal boundary can start work on entry.
      if (!runtime.executeChat) dispatch('dispatched');
      const result = await (runtime.executeChat ? runtime.executeChat(agent, request, dispatch) : runtime.execute(agent, request));
      uncertain = result.executionStopped !== true;
      if (uncertain || result.code !== 0) throw unavailable();
      const current = authorized(domainId, specialist);
      if (current.id !== agent.id || current.revision !== agent.revision) throw unavailable();
      const bytes = await readRegular(outputPath, 'response.json', 128 * 1024);
      controller.signal.throwIfAborted();
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      if (typeof error.executionStopped === 'boolean') uncertain = !error.executionStopped;
      throw unavailable();
    } finally {
      unwatch?.();
      const slot = lease && capacity.release(lease, uncertain);
      if (uncertain && slot) {
        // Leave artifacts untouched for inspection after any uncertain exit.
        try { await capacity.checkGuide(runtime, slot.revision, slot.id); } catch { /* Another owner or an unavailable journal keeps the current state. */ }
      }
      // Keep uncertain attempts for inspection. Never read or remove files
      // still mounted into a worker whose shutdown has not been confirmed.
      if (dir && !uncertain) await rm(dir, { recursive: true, force: true });
    }
  }
  return Object.assign(request => execute(request), { withReservation: execute });
}
