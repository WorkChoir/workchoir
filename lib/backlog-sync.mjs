import { randomUUID } from 'node:crypto';
import { AppError, digest } from './store.mjs';
import { check, scoped, unchanged } from './planning-definition.mjs';
import { backlogCards, captureRevision } from './backlog-placement.mjs';
import { cadence, connections, githubKey, markdownKey, ready, sample, scan, scopeFor } from './backlog-providers.mjs';

const records = 'backlogSources';
const problem = 'Could not refresh this source. Check its permissions, configuration and availability.';
const conflict = (ok, message) => check(ok, message, 409, 'sync_changed');
const missing = ok => check(ok, 'Backlog source unavailable in this Domain.', 404, 'record_not_found');

function identity(ticket) {
  if (!ticket) return;
  if (ticket.source === 'backlog') return ticket.externalId;
  if (ticket.source === 'github') return digest(githubKey(ticket.repository || 'sample/' + ticket.repositoryBindingId, ticket.externalId));
  if (ticket.source === 'markdown' && ticket.repositoryBindingId) return digest(markdownKey(ticket.repositoryBindingId, ticket.externalId));
}

function ticketIndex(ideas, links) {
  const byKey = new Map(links.map(link => [link.key, link.ideaId]));
  // Keep the most recent association, including a dismissed or completed
  // Idea. Repeated reads must not reopen work.
  for (const idea of ideas) {
    for (const entry of idea.evidence) {
      const key = identity(entry.ticket);
      if (key) byKey.set(key, idea.id);
    }
  }
  return byKey;
}

const publicConnection = config => ({
  id: config.id, name: config.name, provider: config.provider, domains: config.domains,
  intervalMinutes: config.intervalMinutes, ready: ready(config),
});
const date = () => new Date().toISOString();
const due = minutes => minutes ? new Date(Date.now() + minutes * 60_000).toISOString() : null;

// External status is an observation. Neither a timer nor a source disappearing
// may mutate a local Idea, change an outcome or start a Workflow.
export class BacklogSync {
  constructor(planning, config, adapters) {
    this.planning = planning;
    this.store = planning.store;
    this.config = connections(config);
    this.adapters = adapters;
    this.previews = new Map();
    this.active = new Map();
  }
  summary(c) { return { ...publicConnection(c), intervalMinutes: this.defaultInterval?.(c.id) ?? c.intervalMinutes }; }
  catalog() { return this.config.map(c => this.summary(c)); }

  allowed(domain) {
    if (domain.enabled === false) return [];
    if (domain.mode === 'demo') return [sample];
    return this.config.filter(c => c.domains.includes('*') || c.domains.includes(domain.id));
  }
  resolve(domainId, spec) {
    const domain = this.planning.domains.get(domainId);
    const config = this.allowed(domain).find(c => c.id === spec.connectionId);
    missing(config);
    const scope = scopeFor(domain, config, spec);
    const { id, provider, site, projectKey, owner, ownerType, projectNumber, tokenEnv, emailEnv } = config;
    const sourceId = digest([domainId, id, provider, site, projectKey, owner, ownerType, projectNumber, tokenEnv, emailEnv, scope]);
    return { domain, config, scope, sourceId };
  }
  verify(source) {
    const current = this.resolve(source.domainId, source.scope);
    missing(current.sourceId === source.id);
    return current;
  }
  checkTicket(domainId, ticket) {
    if (ticket?.source === 'backlog') {
      const source = scoped(this.store, domainId, records, ticket.sourceId);
      try { this.verify(source); } catch { missing(false); }
    }
  }
  source(domainId, input) {
    const source = scoped(this.store, domainId, records, input.sourceId);
    unchanged(source, input.expectedRevision);
    this.verify(source);
    return source;
  }
  linkedIdea(domainId, ticket, ideas) {
    const key = identity(ticket);
    return key && ticketIndex(ideas, this.planning.records(domainId, 'backlogLinks')).get(key);
  }
  authorizedSources(domainId) {
    const sources = [];
    for (const source of this.planning.records(domainId, records)) {
      if (source.disconnected) continue;
      let config;
      try { ({ config } = this.verify(source)); } catch { continue; }
      const { id, revision, intervalMinutes, lastSync, error, nextSync, partial, scope, rows } = source;
      const { bindingDigest, ...settings } = scope;
      sources.push({ id, revision, intervalMinutes, lastSync, error, nextSync, partial, rows,
        name: config.name, provider: config.provider, settings });
    }
    return sources;
  }
  snapshot(domainId, { all, ideas, ids, outcomes }) {
    const domain = this.planning.domains.get(domainId);
    const available = this.allowed(domain).map(c => {
      const { domains, ...details } = this.summary(c);
      return { ...details, folder: c.folder, repository: c.repository,
        target: c.site ? c.site + ' · ' + c.projectKey : c.owner ? c.owner + ' · Project ' + c.projectNumber : undefined };
    });
    const links = ticketIndex(all, this.planning.records(domainId, 'backlogLinks'));
    const sources = this.authorizedSources(domainId);
    for (const source of sources) {
      const rows = [];
      for (const row of source.rows) {
        const ideaId = links.get(row.key);
        if (ideaId && !ids.has(ideaId)) continue;
        rows.push({ ...row, ideaId });
      }
      source.rows = rows;
    }
    return { available, sources, cards: backlogCards(ideas, outcomes, sources, links) };
  }
  async preview(domainId, input) {
    const { config, scope, domain, sourceId } = this.resolve(domainId, input);
    const intervalMinutes = cadence(input.intervalMinutes);
    check(ready(config), 'Ask the host to connect this source before previewing it.', 422);
    const existing = this.planning.records(domainId, records).find(s => s.id === sourceId);
    const result = await scan(domain, config, scope, this.adapters).catch(() => {
      throw new AppError(502, 'sync_unavailable', problem);
    });
    const previewId = randomUUID();
    if (this.previews.size >= 32) this.previews.delete(this.previews.keys().next().value);
    const data = { domainId, scope, intervalMinutes, ...result, lastSync: date(), disconnected: false, error: null };
    this.previews.set(previewId, { sourceId, data, revision: existing?.revision, expires: Date.now() + 300_000 });
    return { previewId, ...result, intervalMinutes };
  }

  confirm(domainId, input) {
    const item = this.previews.get(input.previewId);
    conflict(item?.data.domainId === domainId && item.expires > Date.now(), 'Preview this source again before connecting.');
    const { sourceId, data, revision } = item;
    const { config } = this.verify({ ...data, id: sourceId });
    conflict(ready(config), 'The connection changed. Preview it again.');
    const nextSync = due(data.intervalMinutes);
    if (revision) this.store.put(records, { ...data, id: sourceId, nextSync }, revision);
    else this.store.create(records, { ...data, nextSync }, sourceId);
    this.previews.delete(input.previewId);
    return { sourceId };
  }
  link(domainId, input) {
    const source = this.source(domainId, input);
    const row = source.rows.find(item => item.key === input.key);
    missing(row);
    const linkId = digest([domainId, row.key]);
    conflict(!ticketIndex(this.planning.records(domainId, 'ideas'),
      this.planning.records(domainId, 'backlogLinks')).has(row.key),
    'This ticket is already linked. Refresh the board.');
    let idea;
    if (input.ideaId) {
      idea = this.planning.idea(domainId, input.ideaId);
      unchanged(idea, input.ideaRevision);
      this.store.create('backlogLinks', { domainId, key: row.key, ideaId: idea.id }, linkId);
    } else {
      // A linked key (including one hidden by visibility rules) was rejected
      // above. Recheck all observations in the same transaction as the Add.
      const reports = this.authorizedSources(domainId).filter(s => s.rows.some(item => item.key === row.key));
      conflict((reports.length === 1 && input.captureRevision === undefined) ||
        input.captureRevision === captureRevision(row.key, reports),
      'The reports for this ticket changed. Reload the Backlog and choose again.');
      const ticket = { source: 'backlog', sourceId: source.id, externalId: row.key, revision: digest(row),
        title: row.title, reference: row.reference, status: row.status };
      idea = this.planning.add(domainId, { evidence: row.reference + ' · ' + row.status }, ticket).idea;
    }
    return { ideaId: idea.id };
  }

  async execute(domainId, action, input, key) {
    if (action === 'sync-preview') return this.preview(domainId, input);
    const command = 'sync:' + digest([domainId, key]);
    let update;
    if (action === 'sync-refresh' && !this.store.db.prepare('SELECT 1 FROM platform_commands WHERE key=?').get(command)) {
      update = await this.read(this.source(domainId, input));
    }
    const { result, duplicate } = this.store.command(command, { action, input }, () => {
      if (action === 'sync-confirm') return this.confirm(domainId, input);
      if (action === 'sync-link') return this.link(domainId, input);
      const source = this.source(domainId, input);
      conflict(!source.disconnected, 'Preview the connection again.');
      if (action === 'sync-refresh') this.save(source, update);
      else if (action === 'sync-pause' || action === 'sync-disconnect') {
        this.store.put(records, { id: source.id, intervalMinutes: 0, nextSync: null,
          ...(action === 'sync-disconnect' && { disconnected: true, rows: [] }) }, source.revision);
      } else throw new AppError(404, 'not_found', 'Unknown sync command.');
      return { sourceId: source.id, error: update?.error };
    });
    return { ...result, duplicate };
  }

  read(source) {
    const { config, scope, domain } = this.verify(source);
    const inFlight = this.active.get(source.id);
    if (inFlight) return inFlight;
    const result = (ready(config) ? scan(domain, config, scope, this.adapters) : Promise.reject())
      .catch(() => ({ error: problem })).finally(() => this.active.delete(source.id));
    this.active.set(source.id, result);
    return result;
  }
  save(source, update) {
    this.verify(source);
    // Keep the last good data for failed reads. A partial response is explicitly
    // incomplete and cannot be used to infer closure of local work.
    this.store.put(records, { id: source.id, nextSync: due(source.intervalMinutes),
      ...(update.error ? { error: update.error } : { ...update, lastSync: date(), error: null }) }, source.revision);
  }
  async tick() {
    if (this.closed || this.pending) return this.pending;
    this.pending = this.refreshDue().finally(() => { this.pending = null; });
    return this.pending;
  }
  async refreshDue() {
    for (const source of this.store.list(records)) {
      if (this.closed || !source.nextSync || Date.parse(source.nextSync) > Date.now()) continue;
      try {
        // A previous call may have yielded while the owner paused this source.
        unchanged(this.store.get(records, source.id), source.revision);
        const update = await this.read(source);
        this.save(source, update);
      } catch {
        // A disabled, revoked or concurrently edited source must not prevent
        // another Domain from refreshing its own board.
      }
    }
  }
  async close() {
    this.closed = true;
    await this.pending;
  }
}
