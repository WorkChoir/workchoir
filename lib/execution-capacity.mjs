import { realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { digest, AppError } from './store.mjs';
import { describeProcess, processGone } from './worker-process.mjs';

// Only a Guide invocation or a marked, read-only specialist conversation
// may use the short-lived chat sandbox cleanup and recovery paths.
export function isChatAttempt(agent, record) {
  if (!agent || agent.domainId !== record.domainId || record.workspacePath) return false;
  if (agent.guideOnly) return (!record.provider || record.provider === 'codex') && /^guide-(ask|generate)-/.test(record.runId);
  return record.discussion === true && /^consult-[0-9a-f-]{36}$/.test(record.runId) &&
    ['codex', 'claude'].includes(record.provider) && record.provider === agent.provider && record.executionCapabilities?.length === 2 &&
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

const unconfirmed = 'The local worker termination needs inspection before another agent can start.';
const unreported = 'The runtime did not confirm that the worker stopped. Inspect the worker before reuse.';

// What counts as proof that a launched worker stopped.
// runtime: the adapter must report executionStopped: true.
// process: runProcess waits for exit and ends the process group. A process that
//   left the group can survive a cancel or timeout.
// function: a host-supplied model has no stop contract, so a reply is the end.
const exits = {
  runtime: { returned: result => result?.executionStopped === true },
  process: { returned: () => true, failed: error => !['canceled', 'execution_timeout'].includes(error?.code) },
  function: { returned: result => result?.executionStopped !== false,
    failed: error => error?.code === 'guide_model_unavailable' || undefined }
};

// One reserved worker, from launch to release. Callers supply the work and
// report errors. This decides whether the worker may still be running.
class Worker {
  constructor(capacity, lease, { kind, controller }) {
    Object.assign(this, { capacity, lease, exit: exits[kind], launched: false, running: false, reason: undefined });
    this.unwatch = controller && capacity.watch(lease.attemptId, controller);
    this.launch = this.launch.bind(this);
  }
  // Record the launch before the work starts. A runtime that reports its own
  // dispatch records it through the callback instead.
  async launch(start, { reportsDispatch = false } = {}) {
    const mark = (...details) => {
      this.capacity.recordLaunch(this.lease, ...details);
      this.launched = this.running = true;
    };
    if (!reportsDispatch) mark();
    const result = await start(reportsDispatch ? mark : pid => this.capacity.recordProcess(this.lease, pid));
    this.running = !this.exit.returned(result);
    if (this.running) {
      this.reason = unreported;
      throw Object.assign(new AppError(409, 'execution_unknown', 'Worker shutdown is unconfirmed.'), { executionStopped: false });
    }
    return result;
  }
  failed(error) {
    if (typeof error?.executionStopped === 'boolean') this.running = !error.executionStopped;
    else if (this.launched) {
      const stopped = this.exit.failed?.(error);
      if (stopped !== undefined) this.running = !stopped;
    }
  }
  // Another owner settles this reservation, or commits it with its own record.
  detach() { this.unwatch?.(); this.detached = true; }
  // Free the slot, or hold it while the worker may still be running.
  settle() {
    if (this.detached) return;
    this.detach();
    return this.capacity.release(this.lease, this.running, this.reason);
  }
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
        if (slot.attemptId.startsWith('chat:') && this.confirmedExit(slot)) this.release(slot);
        // An explicit null means this version reserved the slot and never
        // launched a worker. Older reservations have no launch record.
        else if (/^(legacy|chat):/.test(slot.attemptId) && slot.status === 'claimed') this.release(slot, !this.forCase(slot) || slot.launchedAt !== null);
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
  track(lease, options) { return new Worker(this, lease, options); }
  recordLaunch(lease, state = 'dispatched', environmentId) {
    return this.store.transaction(() => {
      const slot = this.lease(lease.attemptId, lease.generation);
      if (slot.attemptId.startsWith('chat:')) return this.dispatchChat(lease, state, environmentId);
      if (slot.status !== 'claimed' || slot.stopRequestedAt) throw new AppError(409, 'canceled', 'The worker was stopped before launch.');
      this.store.put('workflowSlots', { ...slot, launchedAt: slot.launchedAt ?? new Date().toISOString(), process: null }, slot.revision);
    });
  }
  recordProcess(lease, pid) {
    const worker = describeProcess(pid);
    this.store.transaction(() => {
      const slot = this.lease(lease.attemptId, lease.generation);
      this.store.put('workflowSlots', { ...slot, process: worker }, slot.revision);
    });
  }
  // A live Case runs on this computer without a sandbox that could be queried.
  forCase(slot) { return slot.attemptId === 'legacy:' + slot.runId && !/^(guide-(ask|generate)|consult)-/.test(slot.runId); }
  canRelease(slot) { return slot.status === 'reconciliation_required' && this.forCase(slot) && !this.isRunning(slot.attemptId); }
  // The owner confirms that nothing was left behind. A worker that is visibly
  // running cannot be released by confirmation.
  releaseWorker({ slotId, revision, confirmed }) {
    if (confirmed !== true) throw new AppError(400, 'confirmation_required', 'Check for leftover processes, then confirm the release.');
    return this.store.transaction(() => {
      const slot = this.occupied().find(s => s.id === slotId);
      if (!slot || slot.revision !== revision || !this.canRelease(slot)) throw new AppError(409, 'stale_worker', 'The worker changed. Refresh to see the current reservations.');
      if (slot.process && !processGone(slot.process)) {
        throw new AppError(409, 'worker_running', 'The worker is still running in process group ' + slot.process.group + '. Stop it, then try again.');
      }
      const { runId, domainId, generation, launchedAt = null } = slot;
      const release = this.store.create('workerReleases', { slotId, runId, domainId, generation, launchedAt,
        processCheck: slot.process ? 'gone' : 'unavailable', confirmedAt: new Date().toISOString() }, 'release:' + slotId + ':' + generation);
      this.release(slot);
      return release;
    });
  }
  isRunning(attemptId) { return this.controllers.has(attemptId); }
  watch(attemptId, controller) {
    this.controllers.set(attemptId, controller);
    this.signalStop();
    return () => { if (this.controllers.get(attemptId) === controller) this.controllers.delete(attemptId); };
  }
  snapshot() {
    const policy = this.policy();
    const reservations = this.occupied().map(({ keys, process: worker, ...slot }) => {
      if (slot.status !== 'reconciliation_required') return slot;
      if (this.canRelease(slot)) return { ...slot, canCheck: false, canRelease: true, reason: worker
        ? 'This Case stopped after its worker launched. Look for leftover processes, then release the worker.'
        : 'WorkChoir has no record of this worker’s process, so it cannot check it. Look for leftover processes before you release the worker.' };
      const check = this.guideAttempt(slot);
      const reason = check ? this.checkMessage(check) : this.chatAttempt(slot)?.state === 'creating'
        ? 'Docker may still be creating this sandbox. Inspect it before allowing another worker to start.'
        : slot.reason === unreported ? unreported
        : 'Shutdown is unconfirmed. There is too little evidence for an automatic check. Inspect the worker before reuse.';
      return { ...slot, canCheck: Boolean(check), reason };
    });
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
        launchedAt: null, process: null, status: 'claimed', stopRequestedAt: null, reason: null, generation: before.generation + 1, deadline }, before.revision);
    });
  }
  lease(attemptId, generation) {
    const slot = this.occupied().find(s => s.attemptId === attemptId && s.generation === generation);
    if (!slot) throw new AppError(409, 'stale_attempt', 'The worker no longer holds the execution slot.');
    return slot;
  }
  // The slot is reusable. Keep the dispatch evidence on the immutable Attempt
  // identity, committed with the claim and (for conversations) the saved turn.
  reserveChat({ domainId, kind = 'ask', specialist, threadId, threadRevision }) {
    return this.store.transaction(() => {
      const runId = (specialist ? 'consult-' : 'guide-' + kind + '-') + randomUUID();
      const attemptId = 'chat:' + randomUUID();
      const slot = this.claim({ domainId, runId, attemptId, kind: specialist ? 'conversation' : 'guide',
        startedAt: new Date().toISOString(), deadline: new Date(Date.now() + 20 * 60_000).toISOString() });
      if (slot) this.store.create('chatAttempts', { slotId: slot.id, generation: slot.generation, domainId, runId,
        specialist, threadId, threadRevision, state: 'reserved' }, attemptId);
      return slot;
    });
  }
  chatAttempt(slot) {
    if (!slot.attemptId?.startsWith('chat:')) return;
    let chat;
    try { chat = this.store.get('chatAttempts', slot.attemptId); }
    catch (error) { if (error.status === 404) return; throw error; }
    if (chat.slotId === slot.id && chat.generation === slot.generation && chat.domainId === slot.domainId &&
        chat.runId === slot.runId && chat.id === slot.attemptId) return chat;
  }
  // Called in the same journal transaction that authorizes Docker creation or
  // provider execution. An opaque adapter must commit before its first call.
  dispatchChat(lease, state, environmentId) {
    return this.store.transaction(() => {
      const slot = this.lease(lease.attemptId, lease.generation);
      const chat = this.chatAttempt(slot);
      const previous = environmentId && state === 'dispatched' ? 'creating' : 'reserved';
      if (!chat || slot.id !== lease.id || slot.runId !== lease.runId || slot.domainId !== lease.domainId ||
          slot.status !== 'claimed' || slot.stopRequestedAt || !['creating', 'dispatched'].includes(state) ||
          (state === 'creating' && !environmentId) ||
          chat.state !== previous || (chat.environmentId && chat.environmentId !== environmentId)) {
        throw new AppError(409, 'stale_worker', 'The worker changed or was stopped before dispatch.');
      }
      if (environmentId) {
        const env = this.store.get('environments', environmentId);
        if (env.kind !== 'attempt' || env.runId !== chat.runId || env.attemptId !== chat.id || env.domainId !== chat.domainId ||
            (chat.specialist && chat.specialist !== env.agentId) || (chat.agentId && chat.agentId !== env.agentId) ||
            (state === 'creating' ? env.createStarted !== false : !env.createStarted || !env.resourceObserved)) {
          throw new AppError(409, 'stale_worker', 'This sandbox does not belong to the reserved Attempt.');
        }
        chat.agentId = env.agentId;
      }
      this.store.put('chatAttempts', { ...chat, state, environmentId }, chat.revision);
    });
  }
  unusedTurn(thread) {
    const turn = thread.turns.at(-1);
    if (turn.tool || !turn.attemptId?.startsWith('chat:')) return false;
    try {
      const chat = this.store.get('chatAttempts', turn.attemptId);
      return chat.state === 'unused' && chat.threadId === thread.id && chat.threadRevision === thread.revision &&
        chat.domainId === thread.domainId && (chat.specialist || 'advisor') === thread.agentId;
    } catch (error) { if (error.status === 404) return false; throw error; }
  }
  confirmedExit(slot) {
    const chat = this.chatAttempt(slot);
    if (!chat) return false;
    const matches = this.store.list('environments').filter(env => env.runId === slot.runId || env.attemptId === slot.attemptId);
    const env = matches[0];
    const unused = slot.status === 'claimed' && chat.state === 'reserved' && !chat.environmentId;
    if (!matches.length) return unused;
    if (matches.length !== 1 || env.kind !== 'attempt' || env.runId !== slot.runId || env.attemptId !== slot.attemptId ||
        env.domainId !== slot.domainId || env.workspacePath) return false;
    if (unused) return env.state === 'planned' && env.createStarted === false &&
      !env.resourceObserved && !Object.hasOwn(env, 'providerSessionId');
    return ['creating', 'dispatched'].includes(chat.state) && env.id === chat.environmentId && env.agentId === chat.agentId &&
      env.createStarted === true && env.state === 'stopped' && ['stopped', 'exited', 'terminated'].includes(env.observedState);
  }
  guideAttempt(slot) {
    if (slot.status !== 'reconciliation_required' || !/^(guide-(ask|generate)|consult)-/.test(slot.runId)) return;
    const chat = this.chatAttempt(slot);
    if (!chat && slot.attemptId !== 'legacy:' + slot.runId) return;
    const matches = this.store.list('environments').filter(env => env.runId === slot.runId || (chat && env.attemptId === chat.id));
    const attempt = matches[0];
    if (matches.length !== 1 || attempt.kind !== 'attempt' || attempt.runtime !== 'docker-microvm' ||
        (slot.domainId && attempt.domainId !== slot.domainId) || !attempt.createStarted || attempt.workspacePath || !attempt.contextPath ||
        !attempt.outputPath || !/^[a-z0-9][a-z0-9_-]+$/.test(attempt.name) ||
        !attempt.name.endsWith('-' + attempt.id.slice(0, 10))) return;
    if (chat && (attempt.id !== chat.environmentId || attempt.attemptId !== chat.id || attempt.runId !== chat.runId ||
        attempt.agentId !== chat.agentId || (chat.specialist && attempt.agentId !== chat.specialist))) return;
    const parent = this.store.list('environments').find(env => env.id === attempt.parentEnvironmentId);
    const agent = this.store.list('agents').find(agent => agent.id === attempt.agentId);
    if (!isChatAttempt(agent, attempt) || parent?.kind !== 'agent' ||
        (attempt.provider === 'claude' && parent.provider !== 'claude') ||
        parent.runtime !== attempt.runtime || parent.agentId !== agent.id || parent.domainId !== attempt.domainId ||
        parent.name === attempt.name || !parent.resourceObserved) return;
    // Only an unobserved, failed create qualifies for an absence check.
    // A dispatched model requires evidence of the exact stopped VM.
    if (attempt.state === 'unknown' && !attempt.resourceObserved && !Object.hasOwn(attempt, 'providerSessionId') &&
        (!chat || chat.state === 'creating')) return { attempt, parent, chat, check: 'absent' };
    if (chat?.state === 'dispatched' && attempt.resourceObserved && attempt.dockerId &&
        ['running', 'unknown'].includes(attempt.state)) return { attempt, parent, chat, check: 'stopped' };
  }
  checkMessage({ attempt, check }) {
    if (check === 'stopped') return 'The model may have run. Docker must confirm that this exact sandbox stopped.';
    return (attempt.discussion ? 'A conversation sandbox' : 'A Guide sandbox') +
      ' failed to start. Work is paused until Docker confirms the sandbox is absent.';
  }
  queueInfo(record, request) {
    const conflict = record && this.conflict(request ?? this.request(record));
    const slot = record ? conflict?.slot : this.occupied().find(s => this.guideAttempt(s)) ?? this.occupied()[0];
    if (!slot) return { blocked: Boolean(conflict), canCheck: false, reason: conflict?.reason || 'ready',
      message: conflict ? 'New worker starts are paused. Resume admissions in Workers.' : 'Waiting for the local worker to pick up this Case.' };
    const blocked = slot.status === 'reconciliation_required';
    const guide = slot.kind === 'guide' && /^guide-(ask|generate)-/.test(slot.runId);
    const candidate = this.guideAttempt(slot);
    const canCheck = Boolean(candidate);
    const message = canCheck ? this.checkMessage(candidate)
      : blocked ? 'The previous worker may still be running. ' + (this.canRelease(slot) ? 'Open Workers to check and release it.' : 'Its shutdown must be verified before this Case can start.')
      : !slot.attemptId ? 'Waiting for the local worker to pick up this Case.'
      : guide ? 'The Guide is using the shared worker. Your Case will start when the worker is free.'
      : 'Another task is using the shared worker. Your Case will start when the worker is free.';
    const reason = conflict?.reason;
    const detail = { domain: 'Another worker is active in this Domain.', provider: 'The shared provider limit is in use.', repository: 'Another worker is preparing this repository.' };
    return { blocked, message: blocked || guide ? message : detail[reason] || message, reason, canCheck, slotId: slot.id, revision: slot.revision };
  }
  async checkWorkers(runtime) {
    // Check both slots independently. A failed or stale inspection in one
    // Domain must not prevent recovery in another.
    await Promise.all(this.occupied().map(async slot => {
      if (slot.status !== 'reconciliation_required') return;
      try { await this.checkGuide(runtime, slot.revision, slot.id); }
      catch (error) { if (error.code !== 'stale_worker') console.error('Worker check deferred. Inspect the local journal.'); }
    }));
  }
  async checkGuide(runtime, revision, slotId = 'global') {
    const stale = () => new AppError(409, 'stale_worker', 'The worker changed. Refresh to see the current reservations.');
    const slot = this.store.get('workflowSlots', slotId);
    if (slot.revision !== revision) throw stale();
    const candidate = this.guideAttempt(slot);
    if (!candidate) return false;
    const { attempt, parent, check, chat } = candidate;
    const confirmed = check === 'absent' ? await runtime.guideSandboxAbsent?.(attempt, parent) : await runtime.guideSandboxStopped?.(attempt);
    if (confirmed !== true) return false;
    return this.store.transaction(() => {
      const current = this.store.get('workflowSlots', slotId);
      const fresh = this.guideAttempt(current);
      if (current.revision !== revision || current.generation !== slot.generation ||
          current.attemptId !== slot.attemptId || fresh?.attempt.id !== attempt.id ||
          fresh.check !== check || fresh.chat?.revision !== chat?.revision ||
          fresh.attempt.revision !== attempt.revision || fresh.parent.id !== parent.id ||
          fresh.parent.revision !== parent.revision) throw stale();
      this.store.put('environments', { ...attempt, state: 'stopped', ready: false, observedState: check,
        ...(check === 'absent' ? { confirmedAbsentAt: new Date().toISOString(), reconciliationReason: 'Docker inspection and local inventory confirmed absence before provider dispatch.' }
          : { confirmedStoppedAt: new Date().toISOString(), reconciliationReason: 'Docker inspection confirmed the original sandbox stopped.' }) }, attempt.revision);
      this.release(slot);
      return true;
    });
  }
  acquire(record) {
    return this.claim({ ...this.request(record), attemptId: 'legacy:' + record.id, runId: record.id,
      startedAt: new Date().toISOString(), deadline: new Date(Date.now() + 20 * 60_000).toISOString() });
  }
  release(lease, uncertain = false, reason = unconfirmed) {
    return this.store.transaction(() => {
      const slot = this.store.get('workflowSlots', lease.id);
      if (slot.attemptId !== lease.attemptId || slot.generation !== lease.generation ||
          (slot.status === 'reconciliation_required' && lease.status !== slot.status)) throw new AppError(409, 'stale_worker', 'This worker no longer holds the execution slot.');
      const chat = this.chatAttempt(slot);
      if (!uncertain && chat) this.store.put('chatAttempts', { ...chat, state: chat.state === 'reserved' && !slot.stopRequestedAt ? 'unused' : 'stopped' }, chat.revision);
      return this.store.put('workflowSlots', uncertain ? { ...slot, status: 'reconciliation_required', reason } : { ...slot, keys: [], domainId: null, attemptId: null, runId: null, status: 'idle', deadline: null, reason: null, launchedAt: null, process: null }, slot.revision);
    });
  }
}
