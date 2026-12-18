import { randomUUID } from 'node:crypto';
import { AppError, digest } from './store.mjs';
import { field } from './guide-sources.mjs';
import { localAnswer, localDocument, synthesize } from './documentation-content.mjs';

const table = 'livingDocumentation';
const at = () => new Date().toISOString();
const conflict = message => new AppError(409, 'documentation_changed', message);
const stale = () => conflict('The available evidence changed. Refresh the guide and try again.');

// A model-enabled Domain may also contain owner uploads, links and shared
// summaries. Those are available locally, never implicitly sent to a model.
function permitted(snapshot, managedOnly) {
  const sources = snapshot.sources.filter(source => !managedOnly || source.managed === true);
  const ready = new Set(sources.filter(source => ['ready', 'partial'].includes(source.status)).map(source => source.id));
  const claims = snapshot.claims.filter(c => !c.stale && ready.has(c.citation.sourceId));
  const ids = new Set(claims.map(c => c.id));
  const current = item => !item.stale && item.claimIds.every(id => ids.has(id));
  // Handbook text is owner-authored even when its citations are managed.
  const handbook = managedOnly ? [] : snapshot.handbook.filter(current);
  return { sources, claims, handbook, conflicts: snapshot.conflicts.filter(current) };
}

function fingerprint({ name, focus, provider }, view) {
  // Guide versions and their claims are immutable. Health checks, edits to the
  // generated document, chat messages and backlog links are not new evidence.
  return digest({
    name, focus, provider,
    sources: view.sources.filter(item => item.versionId && ['ready', 'partial'].includes(item.status))
      .map(item => [item.id, item.status, item.versionId, item.managed === true]),
    claims: view.claims.map(item => item.id),
    handbook: view.handbook.map(item => [item.id, item.revision, item.claimIds]),
    conflicts: view.conflicts.map(item => [item.id, item.claimIds]),
  });
}

function describe(context, document, busy) {
  if (!context.local.claims.length) return ['empty', 'No current evidence. Add a guide source or refresh unavailable sources.'];
  if (busy) return ['generating', 'Preparing the guide from the current evidence.'];
  if (!document) return ['stale', 'Generate a guide from the current source versions.'];
  if (document.engine === 'codex') return ['ready', context.hasLocalSources
    ? 'Codex used configured sources. Other guide sources are available in local search.'
    : 'Codex used the current configured sources. Check the citations before adopting instructions.'];
  if (context.provider) return ['fallback', 'Showing local excerpts. Codex was unavailable or returned unsupported citations. Check the runtime and retry.'];
  if (context.degraded) return ['fallback', 'Showing current local excerpts. Refresh unavailable managed sources before using Codex.'];
  if (context.configured) return ['fallback', 'Showing local excerpts. Configure managed sources and connect the Codex runtime to generate a guide.'];
  return ['fallback', 'Local excerpts only. Enable Codex for selected Domain sources to generate a guide.'];
}

export class Documentation {
  constructor({ store, domains, guide, planning, model }) {
    Object.assign(this, { store, domains, guide, planning, model });
    this.generations = new Map();
    this.requests = new Map();
  }
  context(domainId) {
    const domain = this.domains.get(domainId);
    const snapshot = this.guide.snapshot(domainId);
    const local = permitted(snapshot, false);
    const managed = permitted(snapshot, true);
    const configured = domain.documentation?.model === 'codex';
    const degraded = managed.sources.some(source => !['ready', 'partial'].includes(source.status));
    const provider = configured && managed.claims.length > 0 && typeof this.model === 'function';
    const view = provider ? managed : local;
    const context = {
      domainId, name: domain.name, focus: domain.documentation?.focus || '', configured, provider, degraded,
      hasLocalSources: local.sources.length > managed.sources.length, local, view,
      partial: view.sources.some(source => source.status !== 'ready'),
    };
    context.inputDigest = fingerprint(context, view);
    context.chatDigest = provider ? fingerprint(context, local) : context.inputDigest;
    return context;
  }
  record(domainId) {
    try { return this.store.get(table, domainId); }
    catch (error) {
      if (error.status !== 404) throw error;
      return { domainId, version: 0, messages: [], chatRevision: 0 };
    }
  }
  save(record, fields) {
    return record.revision
      ? this.store.put(table, { ...record, ...fields }, record.revision)
      : this.store.create(table, { ...record, ...fields }, record.domainId);
  }
  snapshot(domainId) {
    const context = this.context(domainId);
    const record = this.record(domainId);
    const document = record.inputDigest === context.inputDigest ? record.document ?? null : null;
    const messages = record.chatDigest === context.chatDigest ? record.messages : [];
    for (const gap of document?.gaps ?? []) {
      if (!gap.ideaId) continue;
      try { this.planning.idea(domainId, gap.ideaId); }
      catch (error) {
        if (![403, 404, 422].includes(error.status)) throw error;
        delete gap.ideaId;
      }
    }
    const [state, message] = describe(context, document, this.generations.has(domainId));
    return {
      domainId, state, message: message + (context.partial && document ? ' Coverage is partial. Check the source gaps.' : ''),
      configured: context.configured, localOnly: !context.provider, partial: context.partial,
      hasLocalSources: context.hasLocalSources, inputDigest: context.inputDigest,
      version: record.version, document, messages,
    };
  }
  async maintain(domainId) {
    await this.generate(domainId, false);
    return this.snapshot(domainId);
  }
  async generate(domainId, manual) {
    const context = this.context(domainId);
    if (!context.view.claims.length) return;
    const active = this.generations.get(domainId);
    if (active) return active;
    const before = this.record(domainId);
    if (before.inputDigest === context.inputDigest && before.document) {
      if (before.document.engine === 'codex' || !context.provider) return;
      if (!manual && before.retryAt > Date.now()) return;
    }
    const work = this.writeDocument(context, before);
    this.generations.set(domainId, work);
    try { await work; }
    finally { this.generations.delete(domainId); }
  }
  async writeDocument(context, before) {
    const { domainId, inputDigest, provider } = context;
    let content;
    if (provider) {
      try { content = await synthesize(this.model, context); }
      catch { /* Provider errors may contain source text or connection details. */ }
    }
    content ??= localDocument(context);
    const failed = provider && content.engine !== 'codex';
    const failures = failed ? 1 + (before.inputDigest === inputDigest ? before.failures ?? 0 : 0) : 0;
    const retryAt = failed ? Date.now() + 900000 * Math.min(16, 2 ** (failures - 1)) : 0;
    this.store.transaction(() => {
      if (this.context(domainId).inputDigest !== inputDigest) throw stale();
      const record = this.record(domainId);
      if (record.version !== before.version) throw stale();
      const contentDigest = digest(content);
      if (record.inputDigest === inputDigest && record.contentDigest === contentDigest) {
        this.save(record, { failures, retryAt });
        return;
      }
      const gaps = content.gaps.map(gap => ({ ...gap, id: randomUUID() }));
      const document = { ...content, id: randomUUID(), generatedAt: at(), gaps };
      this.save(record, { version: record.version + 1, inputDigest, contentDigest, document, failures, retryAt });
    });
  }
  async answer(domainId, input) {
    const question = field(input.question, 1000);
    if (input.local !== undefined && typeof input.local !== 'boolean') throw new AppError(400, 'invalid_input', 'Choose local search or Codex.');
    const context = this.context(domainId);
    const record = this.record(domainId);
    const history = record.chatDigest === context.chatDigest ? record.messages : [];
    let turn;
    if (context.provider && !input.local) {
      try { turn = await synthesize(this.model, context, question, history.filter(item => item.engine === 'codex')); }
      catch { /* Keep the answer tied to local evidence when model output is unusable. */ }
    }
    turn ??= localAnswer({ view: context.local }, question, history);
    return () => {
      const current = this.record(domainId);
      if (this.context(domainId).chatDigest !== context.chatDigest) throw stale();
      if (current.chatRevision !== record.chatRevision) throw conflict('The conversation changed. Reload before asking again.');
      const messages = [...history, { ...turn, id: randomUUID(), question, at: at() }].slice(-16);
      this.save(current, { messages, chatDigest: context.chatDigest, chatRevision: current.chatRevision + 1 });
      return {};
    };
  }
  async createIdea(domainId, input) {
    const { document } = this.snapshot(domainId);
    const gap = document?.gaps.find(item => item.id === input.gapId);
    if (!gap || document.id !== input.documentId) throw stale();
    if (gap.ideaId) return () => ({ ideaId: gap.ideaId });
    const occurrenceId = 'docs:' + digest([domainId, document.id, gap.id]);
    const { idea } = await this.planning.execute(domainId, 'idea', {
      title: gap.title, description: gap.detail, evidence: gap.detail, guideRefs: gap.claimIds,
      subject: gap.title.slice(0, 200), issue: 'Documentation gap', occurrenceId,
    }, occurrenceId);
    return () => {
      const record = this.record(domainId);
      if (record.document?.id !== document.id || this.context(domainId).inputDigest !== record.inputDigest) throw stale();
      const entry = record.document.gaps.find(item => item.id === gap.id);
      if (!entry.ideaId) {
        entry.ideaId = idea.id;
        this.save(record, { document: record.document });
      }
      return { ideaId: idea.id };
    };
  }
  async execute(domainId, action, input, key) {
    if (!['ask', 'clear', 'gap', 'generate'].includes(action)) throw new AppError(404, 'not_found', 'Unknown documentation command.');
    if (typeof key !== 'string' || !/^[\w.:-]{8,160}$/.test(key)) throw new AppError(400, 'invalid_idempotency_key', 'Provide a unique command key.');
    if (!input || typeof input !== 'object' || Array.isArray(input) || (input.domainId !== undefined && input.domainId !== domainId)) {
      throw new AppError(400, 'invalid_input', 'Choose one Domain for this action.');
    }
    const commandKey = 'documentation:' + digest([domainId, key]);
    const payload = { domainId, action, input };
    // A concurrent retry must wait for the first command, then resolve against
    // current access. No cached text goes into the idempotency journal.
    const pending = this.requests.get(commandKey);
    if (pending) {
      if (pending.hash !== digest(payload)) throw conflict('Use a fresh command key for a different request.');
      await pending.done;
    }
    const done = this.apply(commandKey, payload);
    this.requests.set(commandKey, { done, hash: digest(payload) });
    try { return await done; }
    finally { this.requests.delete(commandKey); }
  }
  async apply(commandKey, payload) {
    const { domainId, action, input } = payload;
    const exists = this.store.db.prepare('SELECT 1 FROM platform_commands WHERE key=?').get(commandKey);
    let operation = () => ({});
    if (!exists) {
      if (action === 'generate') await this.generate(domainId, true);
      if (action === 'ask') operation = await this.answer(domainId, input);
      if (action === 'gap') operation = await this.createIdea(domainId, input);
      if (action === 'clear') operation = () => {
        this.guide.snapshot(domainId);
        const current = this.record(domainId);
        this.save(current, { messages: [], chatRevision: current.chatRevision + 1 });
        return {};
      };
    }
    const { result, duplicate } = this.store.command(commandKey, payload, operation);
    const snapshot = this.snapshot(domainId);
    if (action === 'gap' && (snapshot.document?.id !== input.documentId ||
      !snapshot.document?.gaps.some(gap => gap.id === input.gapId && gap.ideaId === result.ideaId))) throw stale();
    return { ...snapshot, ...result, duplicate };
  }
}
