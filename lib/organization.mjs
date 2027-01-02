import { readFile } from 'node:fs/promises';
import { AppError } from './store.mjs';
import { cadence } from './backlog-providers.mjs';

export async function readConnections(input, path = process.env.WORKCHOIR_CONNECTIONS) {
  if (input === undefined && !path) return {};
  if (input === undefined) {
    try {
      input = JSON.parse(await readFile(path, 'utf8'));
    } catch {
      throw new Error('Cannot read the WorkChoir connections file. Check WORKCHOIR_CONNECTIONS and its JSON syntax.');
    }
  }
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      Object.entries(input).some(([key, value]) => !['tools', 'backlog', 'boards', 'outcomeTargets'].includes(key) || !Array.isArray(value))) {
    throw new Error('WorkChoir connections must be a JSON object with backlog, tools, boards or outcomeTargets arrays.');
  }
  return input;
}

// The host defines the available connections. An owner may suggest a cadence
// for future opt-ins, but can never change a Domain's existing schedule here.
export class Organization {
  constructor(store, backlog) {
    this.store = store;
    this.backlog = backlog;
    this.defaults = new Map(store.list('backlogDefaults').map(item => [item.id, item]));
    backlog.defaultInterval = id => this.defaults.get(id)?.intervalMinutes;
  }

  view() {
    return { backlog: this.backlog.catalog().map(item => ({
      ...item, revision: this.defaults.get(item.id)?.revision ?? 0
    })) };
  }

  setDefault(input) {
    const id = input?.id;
    if (!this.backlog.catalog().some(item => item.id === id)) {
      throw new AppError(404, 'unknown_connection', 'Choose a configured backlog source.');
    }
    const before = this.defaults.get(id);
    if ((before?.revision ?? 0) !== input.expectedRevision) {
      throw new AppError(409, 'revision_conflict', 'This default changed. Refresh Organization settings before saving.');
    }
    if (!Number.isInteger(input.intervalMinutes)) throw new AppError(400, 'invalid_interval', 'Choose a sync interval.');
    const intervalMinutes = cadence(input.intervalMinutes);
    const saved = before
      ? this.store.put('backlogDefaults', { id, intervalMinutes }, before.revision)
      : this.store.create('backlogDefaults', { intervalMinutes }, id);
    this.defaults.set(id, saved);
    return this.view();
  }
}
