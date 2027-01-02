import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AppError } from './store.mjs';
import { isGuideAgent } from './agent-policy.mjs';
import { readRegular } from './workflow-engine.mjs';

function unavailable() {
  return new AppError(409, 'guide_model_unavailable', 'Activate one isolated documentation Agent for this Domain and check the execution slot.');
}

// Ask currently has a small closed schema of objects, arrays, integers and
// strings. Refuse unknown shapes and unstructured provider prose.
function matchesSchema(value, schema) {
  switch (schema?.type) {
    case 'string': return typeof value === 'string';
    case 'integer': return Number.isSafeInteger(value);
    case 'array': return Array.isArray(value) && value.every(item => matchesSchema(item, schema.items));
    case 'object': return value && typeof value === 'object' && !Array.isArray(value) &&
      schema.additionalProperties === false && Array.isArray(schema.required) &&
      schema.required.every(key => Object.hasOwn(value, key)) &&
      Object.entries(value).every(([key, item]) => Object.hasOwn(schema.properties, key) && matchesSchema(item, schema.properties[key]));
    default: return false;
  }
}
function claudeResult(stdout, schema) {
  if (typeof stdout !== 'string' || Buffer.byteLength(stdout) > 128 * 1024) throw unavailable();
  const result = JSON.parse(stdout);
  if (result?.type !== 'result' || result.subtype !== 'success' || result.is_error !== false ||
    !matchesSchema(result.structured_output, schema)) throw unavailable();
  return result.structured_output;
}

// The Guide uses its dedicated Agent. Direct conversations send a role and
// the owner's messages to a specialist without mounting a repository.
export function documentationModel({ store, domains, runtime, capacity, dataDir }) {
  function authorized(domainId, specialist) {
    const domain = domains.get(domainId);
    if (specialist) {
      const current = store.get('agents', specialist);
      if (!domain.enabled || current.domainId !== domainId || current.guideOnly || current.state !== 'active' ||
        !['codex', 'claude'].includes(current.provider) || current.runtime !== 'docker-microvm') throw unavailable();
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
    let dir, worker;
    try {
      const agent = authorized(domainId, specialist);
      if ((specialist && kind !== 'ask') || !['ask', 'generate'].includes(kind) || typeof prompt !== 'string' || prompt.length > 100000 || !schema) throw unavailable();
      lease ??= capacity.reserveChat({ domainId, kind, specialist });
      if (!lease) throw unavailable();
      worker = capacity.track(lease, { kind: 'runtime', controller });
      const root = resolve(runtime.artifactRoot ?? join(dataDir, 'workflow-artifacts'));
      await mkdir(root, { mode: 0o700, recursive: true });
      dir = await mkdtemp(join(root, 'documentation-'));
      const contextPath = join(dir, 'context'), outputPath = join(dir, 'output');
      await mkdir(contextPath, { mode: 0o700 });
      await mkdir(outputPath, { mode: 0o700 });
      await writeFile(join(contextPath, 'schema.json'), JSON.stringify(schema), { mode: 0o600, flag: 'wx' });
      controller.signal.throwIfAborted();
      const request = {
        runId: lease.runId, attemptId: lease.attemptId, ...(specialist && { discussion: true, responseSchema: schema }), prompt, contextPath, outputPath,
        executionCapabilities: ['context.read', 'artifact.write'], signal: AbortSignal.any([controller.signal, AbortSignal.timeout(20 * 60 * 1000)])
      };
      // Adapters without a journal boundary can start work on entry.
      const result = await worker.launch(dispatch => runtime.executeChat
        ? runtime.executeChat(agent, request, dispatch) : runtime.execute(agent, request), { reportsDispatch: Boolean(runtime.executeChat) });
      if (result.code !== 0) throw unavailable();
      const current = authorized(domainId, specialist);
      if (current.id !== agent.id || current.revision !== agent.revision) throw unavailable();
      controller.signal.throwIfAborted();
      if (agent.provider === 'claude') return claudeResult(result.stdout, schema);
      const bytes = await readRegular(outputPath, 'response.json', 128 * 1024);
      controller.signal.throwIfAborted();
      return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
    } catch (error) {
      worker?.failed(error);
      throw unavailable();
    } finally {
      // An error before tracking means that no worker was launched.
      const slot = worker ? worker.settle() : lease && capacity.release(lease);
      if (worker?.running) {
        // Leave artifacts untouched for inspection after any uncertain exit.
        try { await capacity.checkGuide(runtime, slot.revision, slot.id); } catch { /* Another owner or an unavailable journal keeps the current state. */ }
      }
      // Keep uncertain attempts for inspection. Never read or remove files
      // still mounted into a worker whose shutdown has not been confirmed.
      if (dir && !worker.running) await rm(dir, { recursive: true, force: true });
    }
  }
  return Object.assign(request => execute(request), { withReservation: execute });
}
