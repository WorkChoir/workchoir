import { randomUUID } from 'node:crypto';
import { AppError, digest } from './store.mjs';
import { captureSources } from './research-sources.mjs';
import { bound, collect, field, invalid, sourceSpec } from './guide-sources.mjs';
import { answerGuide, discrepancies, passages } from './guide-evidence.mjs';
import { managedSources } from './guide-discovery.mjs';

const missing = () => new AppError(404, 'guide_not_found', 'The requested guide material is not available.');
const conflict = () => new AppError(409, 'revision_conflict', 'This guide changed. Reload the evidence before deciding.');
const forbidden = () => new AppError(403, 'guide_forbidden', 'This action is outside the permitted guide scope.');
const refreshable = source => ['work', 'url', 'repository', 'ticket', 'library'].includes(source.kind);
const owner = Object.freeze({ owner: true });
function scoped(scope, sourceId) {
  return scope === owner || (Array.isArray(scope?.sourceIds) && scope.sourceIds.includes(sourceId));
}
function checkRevision(record, input) {
  if (record.revision !== input.expectedRevision) throw conflict();
}
function refs(input) {
  if (!Array.isArray(input) || !input.length || input.length > 100 || input.some(id => typeof id !== 'string')) invalid('Select one to 100 cited passages.');
  return [...new Set(input)];
}
function record(store, type, id, domainId) {
  if (typeof id !== 'string') throw missing();
  const result = store.get(type, id);
  if (result.domainId !== domainId) throw missing();
  return result;
}

// The authenticated single-owner app supplies no scope argument. Other callers must
// supply a server-resolved list of source IDs. The request body cannot set it.
export class Guide {
  constructor({ store, domains, cases, planning, fetchTicket, capture = captureSources, now = () => new Date() }) {
    Object.assign(this, { store, domains, cases, planning, fetchTicket, capture, now });
  }
  domain(domainId) {
    const domain = this.domains.get(domainId);
    if (domain.enabled === false && !domain.documentation?.library) throw missing();
    return domain;
  }
  allowed(domain, source, scope) {
    if (!scoped(scope, source.id) || !bound(domain, source)) return false;
    if (source.kind === 'library') return scope === owner;
    if (source.kind !== 'summary') return true;
    if (scope !== owner) return false;
    try {
      const share = this.store.get('guideShares', source.shareId);
      if (share.status !== 'approved' || share.targetDomainId !== domain.id || share.sourceId !== source.id) return false;
      this.resolve(share.domainId, share.claimIds, owner, false);
      return true;
    } catch { return false; }
  }
  source(domainId, id, scope = owner) {
    const source = record(this.store, 'guideSources', id, domainId);
    if (!this.allowed(this.domain(domainId), source, scope)) throw missing();
    return source;
  }
  resolve(domainId, claimIds, scope, allowSummary = true) {
    const domain = this.domain(domainId);
    const versions = new Map();
    return refs(claimIds).map(id => {
      const [versionId, index] = id.split('.');
      if (!versions.has(versionId)) {
        const version = record(this.store, 'guideVersions', versionId, domainId);
        const source = record(this.store, 'guideSources', version.sourceId, domainId);
        if ((!allowSummary && source.kind === 'summary') || !this.allowed(domain, source, scope)) throw missing();
        versions.set(versionId, { source, version });
      }
      const { source, version } = versions.get(versionId);
      const claim = version.claims[Number(index)];
      if (claim?.id !== id) throw missing();
      return { ...claim, stale: source.status === 'stale' || source.versionId !== version.id };
    });
  }
  resolveReferences(domainId, guideRefs, scope = owner) {
    return this.resolve(domainId, guideRefs, scope).map(({ id, citation, stale }) => ({
      label: citation.name, sourceId: citation.sourceId, versionId: citation.versionId,
      revision: citation.version, location: citation.location, claimId: id, stale
    }));
  }
  active(domain, scope) {
    const sources = this.store.list('guideSources').filter(item => this.allowed(domain, item, scope));
    const claims = sources.flatMap(source => {
      if (!source.versionId) return [];
      const version = record(this.store, 'guideVersions', source.versionId, domain.id);
      if (version.sourceId !== source.id) throw missing();
      return version.claims.map(item => ({ ...item, stale: source.status === 'stale' }));
    });
    return { sources, claims };
  }
  snapshot(domainId, scope = owner) {
    const { sources, claims } = this.active(this.domain(domainId), scope);
    const ids = new Set(claims.map(claim => claim.id));
    const visible = type => this.store.list(type).filter(item => item.domainId === domainId).flatMap(item => {
      try {
        const linked = this.resolve(domainId, item.claimIds, scope);
        const stale = linked.some(claim => claim.stale);
        return [{ ...item, stale, ...(stale ? { supportingClaims: linked } : {}) }];
      } catch { return []; }
    });
    // A restricted reader may still see a genuine discrepancy between two
    // permitted sources. Never reuse the owner's group, counts or history.
    const conflicts = scope !== owner ? discrepancies(claims).map(group => ({
      ...group, id: digest(group.claimIds), status: 'open', occurrences: 1
    })) : this.store.list('guideConflicts').filter(row => row.domainId === domainId && row.claimIds.every(id => ids.has(id)))
      .map(({ history, ...row }) => {
        const permitted = history.filter(event => {
          try { this.resolve(domainId, event.claimIds, scope); return true; } catch { return false; }
        });
        return { ...row, occurrences: permitted.length, firstSeenAt: permitted[0]?.at, lastSeenAt: permitted.at(-1)?.at, history: permitted };
      });
    const corrections = visible('guideCorrections');
    return { domainId, sources: sources.map(source => this.present(source)), claims, conflicts, corrections,
      handbook: corrections.filter(item => item.status === 'approved'),
      shares: scope === owner ? visible('guideShares') : [] };
  }
  present(source) {
    const { bindingDigest, hash, shareId, scopeDigest, ...safe } = source;
    return safe;
  }
  group(domainId) {
    const { claims } = this.active(this.domain(domainId), owner);
    const existing = this.store.list('guideConflicts').filter(item => item.domainId === domainId);
    for (const candidate of discrepancies(claims)) {
      const previous = existing.find(item => item.key === candidate.key);
      if (previous && digest(previous.claimIds) === digest(candidate.claimIds)) continue;
      const event = { at: this.now().toISOString(), claimIds: candidate.claimIds };
      const next = { ...candidate, domainId, status: 'open', history: [...(previous?.history ?? []), event] };
      if (previous) this.store.put('guideConflicts', { ...next, id: previous.id }, previous.revision);
      else this.store.create('guideConflicts', next);
    }
  }
  // The host collects bytes before the transaction. Recheck both the binding and
  // revision before publishing to prevent an older response winning a race.
  publish(spec, data, at, regroup = true) {
    if (!bound(this.domain(spec.domainId), spec)) throw missing();
    const before = spec.id ? this.source(spec.domainId, spec.id) : null;
    if (before && before.revision !== spec.revision) throw conflict();
    const source = before ?? { ...spec, id: randomUUID(), versions: [] };
    const next = { ...source, lastCheckedAt: at };
    if (data?.failure) {
      next.error = 'Could not refresh this source. Check the binding and retry.';
      next.status = source.versionId ? 'stale' : 'error';
      next.gaps = source.gaps ?? [];
    } else {
      if (data && data.hash !== source.hash) {
        const id = randomUUID();
        const claims = passages(source, data, id, at);
        this.store.create('guideVersions', { domainId: source.domainId, sourceId: source.id,
          version: data.version, files: data.files, claims, retrievedAt: at }, id);
        next.versions = [...source.versions, { id, version: data.version, createdAt: at }];
        next.versionId = id;
        next.gaps = data.gaps;
        next.hash = data.hash;
      }
      next.status = next.gaps.length ? 'partial' : 'ready';
      next.error = null;
      next.lastSuccessAt = at;
    }
    const saved = before ? this.store.put('guideSources', next, before.revision) : this.store.create('guideSources', next, next.id);
    if (regroup) this.group(source.domainId);
    return saved;
  }
  async prepare(domainId, action, input) {
    const domain = this.domain(domainId);
    if (action === 'add' || action === 'replace') {
      const spec = action === 'add' ? sourceSpec(domain, input) : this.source(domainId, input.sourceId);
      if (action === 'replace') {
        checkRevision(spec, input);
        if (spec.kind !== 'upload') invalid('Only uploaded files can be replaced.');
      }
      let data;
      try { data = await collect(this, domain, spec, input); }
      catch (error) {
        if (spec.kind === 'upload' || spec.kind === 'repository') {
          if (error instanceof AppError) throw error;
          invalid('Check the repository binding and selected tracked files.');
        }
        data = { failure: true };
      }
      return () => ({ sourceId: this.publish(spec, data, this.now().toISOString()).id });
    }
    const sources = input.sourceId ? [this.source(domainId, input.sourceId)] : this.active(domain, owner).sources;
    const changes = [];
    for (const source of sources.filter(refreshable)) {
      let data;
      try {
        data = await collect(this, domain, source, {}, source.status === 'ready' ? source.versions.at(-1)?.version : undefined);
      } catch { data = { failure: true }; }
      changes.push({ source, data });
    }
    return () => {
      for (const { source, data } of changes) this.publish(source, data, this.now().toISOString(), false);
      this.group(domainId);
      return input.sourceId ? { sourceId: input.sourceId } : { refreshed: changes.length };
    };
  }
  async discover(domainId) {
    const domain = this.domains.get(domainId);
    const desired = managedSources(domain);
    const current = () => this.store.list('guideSources').filter(row => row.domainId === domainId && row.managed && !row.removed);
    const previous = current();
    const changes = [];
    for (const spec of desired) {
      const source = previous.find(row => row.scopeDigest === spec.scopeDigest) ?? spec;
      let data;
      try { data = await collect(this, domain, source, {}, source.versions?.at(-1)?.version); }
      catch { data = { failure: true }; }
      const changed = data?.failure ? !source.error : Boolean(source.error || (data && data.hash !== source.hash));
      if (changed || this.now().getTime() - Date.parse(source.lastCheckedAt) >= 3600000) changes.push({ source, data, changed });
    }
    return this.store.transaction(() => {
      const live = this.domains.get(domainId);
      const active = current();
      let changed = false;
      for (const source of active.filter(row => !bound(live, row))) {
        this.store.put('guideSources', { id: source.id, removed: true }, source.revision);
        changed = true;
      }
      for (const update of changes) {
        const { source, data } = update;
        const latest = active.find(row => row.scopeDigest === source.scopeDigest);
        if (!bound(live, source) || latest?.id !== source.id || latest?.revision !== source.revision) continue;
        this.publish(source, data, this.now().toISOString(), false);
        changed ||= update.changed;
      }
      if (changed && live.guideEnabled) this.group(domainId);
      return { domainId, changed, sourceIds: current().filter(row => bound(live, row)).map(row => row.id) };
    });
  }
  async tick() {
    if (this.busy) return;
    this.busy = true;
    try {
      for (const source of this.store.list('guideSources').filter(refreshable)) {
        if (source.removed || source.managed) continue;
        const remote = ['url', 'ticket'].includes(source.kind);
        const scheduled = this.now().getTime() - Date.parse(source.lastCheckedAt) >= 3600000;
        if (remote && !scheduled) continue;
        try {
          const domain = this.domain(source.domainId);
          if (!this.allowed(domain, source, owner)) continue;
          let data;
          try { data = await collect(this, domain, source, {}, source.versions.at(-1)?.version); }
          catch { data = { failure: true }; }
          if (!scheduled && (data?.failure ? source.error : !source.error && (!data || data.hash === source.hash))) continue;
          this.store.transaction(() => this.publish(source, data, this.now().toISOString()));
        } catch (error) {
          if (!(error instanceof AppError && [404, 409].includes(error.status))) throw error;
        }
      }
    } finally { this.busy = false; }
  }

  decide(domainId, action, input) {
    if (action === 'remove') {
      const source = this.source(domainId, input.sourceId);
      if (source.managed) throw forbidden();
      checkRevision(source, input);
      this.store.put('guideSources', { id: source.id, removed: true }, source.revision);
      this.group(domainId);
      return { removed: true };
    }
    if (action === 'propose' || action === 'share') {
      const claimIds = refs(input.claimIds);
      const text = field(input.text, 5000);
      this.resolve(domainId, claimIds, owner, action !== 'share');
      const draft = { domainId, text, claimIds, status: 'pending' };
      if (action === 'share') {
        if (input.targetDomainId === domainId || typeof input.targetDomainId !== 'string') invalid('Choose another Domain.');
        if ((input.audience && input.audience !== 'owner') || (input.purpose && input.purpose !== 'private-writing') ||
          (input.allowedUse && input.allowedUse !== 'private-writing') || input.public || input.publicCitation) throw forbidden();
        const target = this.domain(input.targetDomainId);
        if (target.enabled === false) throw forbidden();
        const share = this.store.create('guideShares', { ...draft, targetDomainId: target.id,
          audience: 'owner', purpose: 'private-writing', publicCitation: false });
        return { shareId: share.id };
      }
      if (input.conflictId) {
        const disagreement = record(this.store, 'guideConflicts', input.conflictId, domainId);
        if (!disagreement.claimIds.every(id => claimIds.includes(id)) || disagreement.status !== 'open') throw conflict();
        draft.conflictId = disagreement.id;
        draft.conflictRevision = disagreement.revision;
      }
      return { correctionId: this.store.create('guideCorrections', draft).id };
    }
    if (action === 'review') {
      const item = record(this.store, 'guideCorrections', input.correctionId, domainId);
      checkRevision(item, input);
      if (item.status !== 'pending') throw conflict();
      const linked = this.resolve(domainId, item.claimIds, owner);
      if (!['approve', 'reject'].includes(input.decision)) invalid('Approve or reject this correction.');
      const approve = input.decision === 'approve';
      if (approve && linked.some(claim => claim.stale)) throw conflict();
      if (item.conflictId && approve) {
        const row = record(this.store, 'guideConflicts', item.conflictId, domainId);
        this.store.put('guideConflicts', { id: row.id, status: 'resolved' }, item.conflictRevision);
      }
      this.store.put('guideCorrections', { id: item.id, status: approve ? 'approved' : 'rejected', reviewer: 'owner',
        reason: input.reason ? field(input.reason, 1000) : '', decidedAt: this.now().toISOString() }, item.revision);
      return { correctionId: item.id };
    }
    if (action === 'approve-share' || action === 'withdraw') {
      const share = record(this.store, 'guideShares', input.shareId, domainId);
      checkRevision(share, input);
      const at = this.now().toISOString();
      if (action === 'withdraw') {
        if (share.status === 'withdrawn') throw conflict();
        this.store.put('guideShares', { id: share.id, status: 'withdrawn', withdrawnAt: at }, share.revision);
        return { withdrawn: true };
      }
      if (share.status !== 'pending' || this.resolve(domainId, share.claimIds, owner, false).some(claim => claim.stale)) throw conflict();
      const target = this.domain(share.targetDomainId);
      const content = digest(share.text);
      const source = this.publish({ kind: 'summary', domainId: target.id, name: 'Shared summary', topic: '',
        shareId: share.id, audience: share.audience, purpose: share.purpose, publicCitation: false },
      { hash: content, version: content, files: [{ path: 'Shared summary', text: share.text, sha256: content, observedAt: at }], gaps: [] }, at, false);
      this.store.put('guideShares', { id: share.id, status: 'approved', approvedAt: at, reviewer: 'owner', sourceId: source.id }, share.revision);
      this.group(target.id);
      return { shareId: share.id };
    }
    throw new AppError(404, 'not_found', 'Unknown guide action.');
  }
  response(domainId, receipt, duplicate) {
    // A replay contains IDs only. Resolve the current view before disclosing anything.
    const result = { duplicate };
    if (receipt.sourceId) result.source = this.present(this.source(domainId, receipt.sourceId));
    else if (receipt.shareId || receipt.correctionId) {
      const { shares, corrections } = this.snapshot(domainId);
      const item = receipt.shareId ? shares.find(row => row.id === receipt.shareId) : corrections.find(row => row.id === receipt.correctionId);
      if (!item) throw missing();
      result[receipt.shareId ? 'share' : 'correction'] = item;
    } else Object.assign(result, receipt);
    return result;
  }
  async execute(domainId, action, input, key, scope = owner) {
    const domain = this.domain(domainId);
    if (domain.enabled === false && (scope !== owner || !['read', 'ask', 'refresh', 'idea'].includes(action))) throw forbidden();
    if (!input || typeof input !== 'object' || Array.isArray(input)) invalid('Provide a guide action.');
    if (typeof key !== 'string' || !/^[\w.:-]{8,160}$/.test(key)) throw new AppError(400, 'invalid_idempotency_key', 'Provide a unique command key.');
    const commandKey = 'guide:' + digest([domainId, action, key]);
    if (action === 'ask' || action === 'read' || action === 'origins') {
      const { duplicate } = this.store.command(commandKey, input, () => ({}));
      if (action === 'ask') return { ...answerGuide(this.snapshot(domainId, scope), field(input.question, 1000)), duplicate };
      if (action === 'origins') {
        const source = this.source(domainId, input.sourceId, scope);
        if (scope !== owner || source.kind !== 'summary') throw missing();
        const share = this.store.get('guideShares', source.shareId);
        return { domainId: share.domainId, claims: this.resolve(share.domainId, share.claimIds, owner, false), duplicate };
      }
      const version = record(this.store, 'guideVersions', input.versionId, domainId);
      this.source(domainId, version.sourceId, scope);
      return { version, duplicate };
    }
    if (scope !== owner) throw forbidden();
    if (action === 'idea') {
      const guideRefs = refs(input.claimIds);
      this.resolveReferences(domainId, guideRefs);
      const selected = this.store.list('guideConflicts').find(row => row.domainId === domainId &&
        row.history.some(event => event.claimIds.every(id => guideRefs.includes(id))));
      const idea = { title: field(input.title, 240), guideRefs, suggestedLifecycleId: input.suggestedLifecycleId };
      if (selected) {
        idea.subject = selected.topic;
        idea.issue = 'Guide conflict ' + selected.id;
        idea.occurrenceId = 'guide:' + digest(idea);
      }
      return this.planning.execute(domainId, 'idea', idea, digest(commandKey));
    }
    // Stage external reads outside the journal. Lookup by command ID avoids doing
    // them on a retry. The atomic command below still guards racing submissions.
    let ready;
    if (['add', 'replace', 'refresh'].includes(action)) {
      const delivered = this.store.db.prepare('SELECT 1 FROM platform_commands WHERE key=?').get(commandKey);
      if (!delivered) ready = await this.prepare(domainId, action, input);
    }
    const { result, duplicate } = this.store.command(commandKey, input, ready ?? (() => this.decide(domainId, action, input)));
    return this.response(domainId, result, duplicate);
  }
}
