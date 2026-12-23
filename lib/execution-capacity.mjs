import { realpathSync } from 'node:fs';
import { digest, AppError } from './store.mjs';

// Only a Guide invocation or a marked, read-only specialist conversation
// may use the short-lived chat sandbox cleanup and recovery paths.
export function isChatAttempt(agent, record) {
  if (!agent || agent.domainId !== record.domainId || record.workspacePath) return false;
  if (agent.guideOnly) return /^guide-(ask|generate)-/.test(record.runId);
  return record.discussion === true && /^consult-[0-9a-f-]{36}$/.test(record.runId) &&
    record.provider === 'codex' && record.executionCapabilities?.length === 2 &&
    ['context.read', 'artifact.write'].every(cap => record.executionCapabilities.includes(cap));
}

function resources(binding) {
  if (!binding) return [];
  let path = binding.repositoryPath;
  if (path) {
    try { path = realpathSync(path); } catch { /* Missing sources fail during checkout. */ }
  }
  return [path && 'local:' + path, binding.githubRepository && 'remote:' + binding.githubRepository.toLowerCase()]
    .filter(Boolean).map(key => digest(key));
}

export class ExecutionCapacity {
  constructor(store, { recover = true, bindingFor } = {}) {
    this.store = store;
    this.bindingFor = bindingFor;
    this.controllers = new Map();
    store.transaction(() => {
      if (!store.list('capacityPolicy').length) store.create('capacityPolicy', { limit: 1, providerLimit: 1, paused: false }, 'local');
      if (!store.list('workflowSlots').length) store.create('workflowSlots', { generation: 0, attemptId: null, status: 'idle' }, 'global');
      if (recover) for (const slot of this.occupied()) {
        if (slot.attemptId.startsWith('legacy:')) store.put('workflowSlots', { ...slot, status: 'reconciliation_required', reason: 'Confirm termination of the previous worker.' }, slot.revision);
      }
    });
  }
  policy() { return this.store.get('capacityPolicy', 'local'); }
  occupied() { return this.store.list('workflowSlots').filter(slot => slot.attemptId); }
  configure({ limit, providerLimit, paused, expectedRevision }) {
    if (![1, 2].includes(limit) || ![1, 2].includes(providerLimit) || typeof paused !== 'boolean') throw new AppError(400, 'invalid_capacity', 'Choose one or two workers and a shared provider limit.');
    return this.store.put('capacityPolicy', { id: 'local', limit, providerLimit, paused }, expectedRevision);
  }
  // Persist the stop request in the same transaction as the pause. Signal only
  // after commit, and only the attempts whose generations the owner saw.
  stop({ expectedRevision, reservations }) {
    const current = this.occupied();
    if (!Array.isArray(reservations) || reservations.length !== current.length ||
      current.some(slot => !reservations.some(r => r?.id === slot.id && r.revision === slot.revision))) {
      throw new AppError(409, 'changed_workers', 'The workers changed. Review the current reservations before stopping them.');
    }
    const policy = this.configure({ ...this.policy(), paused: true, expectedRevision });
    const requested = current.filter(s => s.status === 'claimed').map(slot =>
      this.store.put('workflowSlots', { ...slot, stopRequestedAt: new Date().toISOString() }, slot.revision).attemptId);
    return { policy, requested };
  }
  signalStop() {
    for (const slot of this.occupied()) {
      if (slot.stopRequestedAt) this.controllers.get(slot.attemptId)?.abort();
    }
  }
  isRunning(attemptId) { return this.controllers.has(attemptId); }
  watch(attemptId, controller) {
    this.controllers.set(attemptId, controller);
    this.signalStop();
    return () => { if (this.controllers.get(attemptId) === controller) this.controllers.delete(attemptId); };
  }
  snapshot() {
    const policy = this.policy();
    const reservations = this.occupied().map(({ keys, ...slot }) => slot);
    return { policy, reservations, effectiveLimit: Math.min(policy.limit, policy.providerLimit) };
  }
  request(record) {
    const domainId = record.domainId || record.projectId;
    let binding;
    try { binding = record.projectId && this.bindingFor?.(record.projectId, record); }
    catch { return { domainId: null, kind: 'preparation' }; }
    return { domainId: domainId || null, kind: record.workflowId || 'guide', binding };
  }
  conflict({ domainId, binding }) {
    const policy = this.policy();
    const slots = this.occupied();
    if (policy.paused) return { reason: 'paused' };
    const clash = slots.find(s => !s.domainId || !domainId || s.domainId === domainId || resources(binding).some(k => s.keys?.includes(k)));
    if (clash) return { slot: clash, reason: !clash.domainId || !domainId ? 'shared' : clash.domainId === domainId ? 'domain' : 'repository' };
    if (slots.length >= Math.min(policy.limit, policy.providerLimit)) {
      return { slot: slots.find(s => s.status === 'reconciliation_required') ?? slots[0], reason: policy.providerLimit < policy.limit ? 'provider' : 'shared' };
    }
  }
  claim({ attemptId, runId, domainId, kind, binding, startedAt, deadline }) {
    return this.store.transaction(() => {
      if (this.conflict({ domainId, binding })) return null;
      const slots = this.store.list('workflowSlots');
      if (slots.some(s => s.attemptId === attemptId)) return null;
      const before = slots.find(s => !s.attemptId) ?? this.store.create('workflowSlots', { generation: 0 }, 'parallel');
      return this.store.put('workflowSlots', { id: before.id, attemptId, runId, domainId, kind, keys: resources(binding), startedAt,
        status: 'claimed', stopRequestedAt: null, reason: null, generation: before.generation + 1, deadline }, before.revision);
    });
  }
  lease(attemptId, generation) {
    const slot = this.occupied().find(s => s.attemptId === attemptId && s.generation === generation);
    if (!slot) throw new AppError(409, 'stale_attempt', 'The worker no longer holds the execution slot.');
    return slot;
  }
  guideAttempt(slot) {
    if (slot.status !== 'reconciliation_required' || slot.attemptId !== 'legacy:' + slot.runId ||
        !/^(guide-(ask|generate)|consult)-/.test(slot.runId)) return;
    const matches = this.store.list('environments').filter(env => env.runId === slot.runId);
    const attempt = matches[0];
    // Once Docker confirmed creation or a provider could have run, normal
    // shutdown reconciliation is required. Elapsed time is never proof.
    if (matches.length !== 1 || attempt.kind !== 'attempt' || attempt.runtime !== 'docker-microvm' ||
        attempt.state !== 'unknown' || attempt.resourceObserved || !attempt.createStarted ||
        Object.hasOwn(attempt, 'providerSessionId') || attempt.workspacePath || !attempt.contextPath ||
        !attempt.outputPath || !/^[a-z0-9][a-z0-9_-]+$/.test(attempt.name) ||
        !attempt.name.endsWith('-' + attempt.id.slice(0, 10))) return;
    const parent = this.store.list('environments').find(env => env.id === attempt.parentEnvironmentId);
    const agent = this.store.list('agents').find(agent => agent.id === attempt.agentId);
    if (!isChatAttempt(agent, attempt) || parent?.kind !== 'agent' ||
        parent.runtime !== attempt.runtime || parent.agentId !== agent.id || parent.domainId !== attempt.domainId ||
        parent.name === attempt.name || !parent.resourceObserved) return;
    return { attempt, parent };
  }
  queueInfo(record, request) {
    const conflict = record && this.conflict(request ?? this.request(record));
    const slot = record ? conflict?.slot : this.occupied().find(s => this.guideAttempt(s)) ?? this.occupied()[0];
    if (!slot) return { blocked: Boolean(conflict), canCheck: false, reason: conflict?.reason || 'ready',
      message: conflict ? 'New worker starts are paused. Resume admissions in Workers.' : 'Waiting for the local worker to pick up this Case.' };
    const blocked = slot.status === 'reconciliation_required';
    const guide = slot.attemptId === 'legacy:' + slot.runId && /^guide-(ask|generate)-/.test(slot.runId);
    const canCheck = Boolean(this.guideAttempt(slot));
    const message = canCheck ? (guide ? 'A Guide sandbox' : 'A conversation sandbox') + ' failed to start. Work is paused until Docker confirms the sandbox is absent.'
      : blocked ? 'The previous worker may still be running. Its shutdown must be verified before this Case can start.'
      : !slot.attemptId ? 'Waiting for the local worker to pick up this Case.'
      : guide ? 'The Guide is using the shared worker. Your Case will start when the worker is free.'
      : 'Another task is using the shared worker. Your Case will start when the worker is free.';
    const reason = conflict?.reason;
    const detail = { domain: 'Another worker is active in this Domain.', provider: 'The shared provider limit is in use.', repository: 'Another worker is preparing this repository.' };
    return { blocked, message: blocked || guide ? message : detail[reason] || message, reason, canCheck, slotId: slot.id, revision: slot.revision };
  }
  async checkGuide(runtime, revision, slotId = 'global') {
    const stale = () => new AppError(409, 'stale_worker', 'The worker changed. Refresh the Case to see the current queue.');
    const slot = this.store.get('workflowSlots', slotId);
    if (slot.revision !== revision) throw stale();
    const candidate = this.guideAttempt(slot);
    if (!candidate || !runtime.guideSandboxAbsent) return false;
    const { attempt, parent } = candidate;
    if (!await runtime.guideSandboxAbsent(attempt, parent)) return false;
    return this.store.transaction(() => {
      const current = this.store.get('workflowSlots', slotId);
      const fresh = this.guideAttempt(current);
      if (current.revision !== revision || current.generation !== slot.generation ||
          current.attemptId !== slot.attemptId || fresh?.attempt.id !== attempt.id ||
          fresh.attempt.revision !== attempt.revision || fresh.parent.id !== parent.id ||
          fresh.parent.revision !== parent.revision) throw stale();
      this.store.put('environments', { ...attempt, state: 'stopped', ready: false, observedState: 'absent',
        confirmedAbsentAt: new Date().toISOString(), reconciliationReason: 'Docker inspection and local inventory confirmed absence before provider dispatch.' }, attempt.revision);
      this.release(slot);
      return true;
    });
  }
  acquire(record) {
    return this.claim({ ...this.request(record), attemptId: 'legacy:' + record.id, runId: record.id,
      startedAt: new Date().toISOString(), deadline: new Date(Date.now() + 20 * 60_000).toISOString() });
  }
  release(lease, uncertain = false) {
    return this.store.transaction(() => {
      const slot = this.store.get('workflowSlots', lease.id);
      if (slot.attemptId !== lease.attemptId || slot.generation !== lease.generation ||
          (slot.status === 'reconciliation_required' && lease.status !== slot.status)) throw new AppError(409, 'stale_worker', 'This worker no longer holds the execution slot.');
      return this.store.put('workflowSlots', uncertain ? { ...slot, status: 'reconciliation_required', reason: 'The local worker termination needs inspection before another agent can start.' } : { ...slot, keys: [], domainId: null, attemptId: null, runId: null, status: 'idle', deadline: null, reason: null }, slot.revision);
    });
  }
}
