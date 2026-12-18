import { AppError } from './store.mjs';

export class ExecutionCapacity {
  constructor(store) {
    this.store = store;
    store.transaction(() => {
      if (!store.list('workflowSlots').some(slot => slot.id === 'global')) store.create('workflowSlots', { attemptId: null, runId: null, status: 'idle', generation: 0, deadline: null }, 'global');
      const slot = store.get('workflowSlots', 'global');
      if (slot.attemptId?.startsWith('legacy:')) store.put('workflowSlots', { ...slot, status: 'reconciliation_required', reason: 'A prior local worker may still be running. Reconcile its termination before admitting another agent.' }, slot.revision);
    });
  }
  acquire(record) {
    return this.store.transaction(() => {
      const slot = this.store.get('workflowSlots', 'global');
      if (slot.attemptId) return null;
      return this.store.put('workflowSlots', { ...slot, attemptId: `legacy:${record.id}`, runId: record.id, status: 'claimed', generation: slot.generation + 1, deadline: new Date(Date.now() + 20 * 60_000).toISOString() }, slot.revision);
    });
  }
  release(lease, uncertain = false) {
    return this.store.transaction(() => {
      const slot = this.store.get('workflowSlots', 'global');
      if (slot.attemptId !== lease.attemptId || slot.generation !== lease.generation) throw new AppError(409, 'stale_worker', 'This worker no longer holds the execution slot.');
      return this.store.put('workflowSlots', uncertain ? { ...slot, status: 'reconciliation_required', reason: 'The local worker termination needs inspection before another agent can start.' } : { ...slot, attemptId: null, runId: null, status: 'idle', deadline: null, reason: null }, slot.revision);
    });
  }
}
