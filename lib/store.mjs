import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function digest(value) {
  return createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
}

export class AppError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}

// Read just the relationships, never patches or attachments. Use the same
// decisions for interactive work, background processing and offline receipts.
export function caseHistory(db) {
  const rows = db.prepare(`SELECT rowid AS position, id,
    coalesce(payload ->> '$.domainId', payload ->> '$.projectId') AS domain,
    coalesce(payload ->> '$.projectId', payload ->> '$.domainId') AS project,
    payload ->> '$.repositoryBindingId' AS binding, payload ->> '$.bindingDigest' AS bindingDigest,
    payload ->> '$.workflowId' AS workflow, payload ->> '$.deliveryMode' AS mode,
    payload ->> '$.deliveryPart.parentId' AS parent, payload ->> '$.deliveryPart.index' AS slot,
    payload ->> '$.deliveryPart.planDigest' AS partDigest, payload ->> '$.planDigest' AS planDigest,
    payload ->> '$.recoveryOf' AS previous, payload ->> '$.revisesChange' AS revised,
    payload ->> '$.briefFrom' AS brief FROM cases ORDER BY rowid`).all();
  const nodes = new Map(rows.map(row => [row.id, { ...row, peers: [] }]));
  for (const row of nodes.values()) {
    const references = [row.parent, row.previous, row.revised, row.brief].filter(id => id != null);
    // An invalid claimant must not affect any other Domain, even if a
    // second edge would otherwise retire a valid local plan or change.
    if (references.some(id => !row.domain || nodes.get(id)?.domain !== row.domain)) {
      row.conflict = true;
      continue;
    }
    // A copy by itself is provenance, never a continuation.
    const parent = nodes.get(row.parent), previous = nodes.get(row.previous), revised = nodes.get(row.revised);
    for (const peer of [parent, previous, revised]) {
      if (!peer) continue;
      row.peers.push(peer);
      peer.peers.push(row);
      // Delivery checks the child against the approved snapshot. A changed
      // receipt must remain visible there, including its original parent.
      if (row.project !== peer.project || row.workflow !== peer.workflow ||
          row.binding !== peer.binding || (peer !== parent && row.bindingDigest !== peer.bindingDigest)) row.conflict = true;
    }
    if (parent) {
      if (parent.parent || parent.mode !== 'phased' || !Number.isSafeInteger(row.slot) || row.slot < 0) row.conflict = true;
      // Only a retry can occupy the same change slot as an existing attempt.
      if (!previous) {
        parent.slots ??= new Set();
        if (parent.slots.has(row.slot)) row.conflict = true;
        parent.slots.add(row.slot);
      }
    }
    if (previous && (row.parent !== previous.parent || row.slot !== previous.slot ||
        row.partDigest !== previous.partDigest || (parent && row.partDigest !== parent.planDigest) ||
        (row.brief && row.brief !== previous.id))) row.conflict = true;
    // A new design retires the plan AND the change that prompted it.
    if (revised && (!previous || parent || row.mode !== 'phased' || previous.mode !== 'phased' ||
        revised.parent !== previous.id || revised.partDigest !== previous.planDigest)) row.conflict = true;
    for (const peer of [previous, revised]) {
      if (!peer) continue;
      if (peer.next) row.conflict = true;
      peer.next = row.id;
    }
  }
  const families = new Map(), continued = new Map(), parts = new Map();
  for (const start of nodes.values()) {
    if (families.has(start.id)) continue;
    const members = new Set([start]);
    for (const node of members) for (const peer of node.peers) members.add(peer);
    const ordered = [...members].sort((a, b) => a.position - b.position);
    const roots = ordered.filter(row => !row.parent && !row.previous);
    const current = ordered.filter(row => !row.parent && !row.next);
    // A cycle between children may still have exactly one top-level plan.
    const visited = new Set();
    for (const row of ordered) {
      if (row.previous) continue;
      for (let item = row; item && !visited.has(item); item = nodes.get(item.next)) visited.add(item);
    }
    const historyConflict = roots.length !== 1 || current.length !== 1 || visited.size !== members.size ||
      ordered.some(row => row.conflict);
    const family = { ids: ordered.map(row => row.id), root: roots.length === 1 ? roots[0].id : undefined,
      current: historyConflict ? undefined : current[0].id, historyConflict };
    for (const row of ordered) {
      families.set(row.id, family);
      if (historyConflict) continue;
      if (row.next) continued.set(row.id, row.next);
      // Replaced plans retain their last attempted changes for inspection.
      // A retry of a change replaces only the earlier attempt in its slot.
      if (row.parent && (!row.next || nodes.get(row.next).revised === row.id)) {
        if (!parts.has(row.parent)) parts.set(row.parent, []);
        parts.get(row.parent).push(row.id);
      }
    }
  }
  return { families, continued, parts };
}

function assertEditable({ historyConflict, continuedBy }) {
  if (historyConflict) throw new AppError(409, 'ambiguous_thread', 'Inspect the conflicting work history before continuing.');
  if (continuedBy) throw new AppError(409, 'already_continued', 'This attempt is historical. Open the linked Case to continue.');
}

// Keep cancellation and restart safety available without permitting a new
// decision, release or continuation against an unresolved history.
function stopping(patch) {
  const keys = Object.keys(patch);
  if (['canceled', 'interrupted', 'failed'].includes(patch.status)) {
    return keys.every(key => ['status', 'failureCode', 'error', 'stage', 'summary'].includes(key));
  }
  if (keys.length !== 1) return false;
  return ['application', 'reconciliation', 'release'].includes(keys[0]) &&
    (patch[keys[0]]?.state === 'reconciliation_required' || patch.release?.state === 'paused');
}

export class Store {
  constructor(filename) {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS cases (id TEXT PRIMARY KEY, payload TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS cases_delivery_parent ON cases(json_extract(payload,'$.deliveryPart.parentId'));
      CREATE INDEX IF NOT EXISTS cases_status ON cases(json_extract(payload,'$.status'));
      CREATE INDEX IF NOT EXISTS cases_recovery_parent ON cases(json_extract(payload,'$.recoveryOf'));
      CREATE INDEX IF NOT EXISTS cases_revised_change ON cases(json_extract(payload,'$.revisesChange'));
      CREATE TABLE IF NOT EXISTS commands (key TEXT PRIMARY KEY, hash TEXT NOT NULL, case_id TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS context_blobs (sha256 TEXT PRIMARY KEY, content BLOB NOT NULL);
      CREATE TABLE IF NOT EXISTS events (sequence INTEGER PRIMARY KEY AUTOINCREMENT, case_id TEXT NOT NULL, at TEXT NOT NULL, message TEXT NOT NULL);`);
    this.version = this.db.prepare('SELECT total_changes() AS writes, data_version AS external FROM pragma_data_version');
  }
  get(id) {
    const row = this.db.prepare('SELECT payload FROM cases WHERE id = ?').get(id);
    if (!row) throw new AppError(404, 'not_found', 'Work was not found.');
    return JSON.parse(row.payload);
  }
  list() { return this.db.prepare('SELECT payload FROM cases ORDER BY rowid DESC').all().map(row => JSON.parse(row.payload)); }
  designQuestions() {
    return this.db.prepare(`SELECT payload FROM cases WHERE json_extract(payload,'$.status')='waiting_answer'
      AND json_extract(payload,'$.designQuestion') IS NOT NULL`).all().map(row => JSON.parse(row.payload));
  }
  history() {
    const { writes, external } = this.version.get();
    if (this.index?.writes !== writes || this.index.external !== external) {
      this.index = { ...caseHistory(this.db), writes, external };
    }
    return this.index;
  }
  links(id) {
    const { families, continued } = this.history();
    if (families.get(id)?.historyConflict) return { historyConflict: true };
    return continued.has(id) ? { continuedBy: continued.get(id) } : {};
  }
  deliveryParts(id) {
    const ids = this.history().parts.get(id);
    return ids ? ids.map(key => this.get(key)) : [];
  }
  implementing() {
    const rows = this.db.prepare(`SELECT id FROM cases WHERE json_extract(payload,'$.status')='implementing'`).all();
    if (!rows.length) return [];
    const { families } = this.history();
    return rows.map(row => row.id).filter(id => families.get(id)?.current === id);
  }
  successor(id) {
    const next = this.links(id).continuedBy;
    return next && this.get(next);
  }
  assertCurrent(id) {
    assertEditable(this.links(id));
  }
  events(id) { return this.db.prepare('SELECT sequence, at, message FROM events WHERE case_id = ? ORDER BY sequence').all(id); }
  saveContextFiles(files) {
    const insert = this.db.prepare('INSERT OR IGNORE INTO context_blobs(sha256, content) VALUES (?, ?)');
    for (const file of files) insert.run(file.sha256, file.content);
  }
  readContextFile(sha256) {
    const row = this.db.prepare('SELECT content FROM context_blobs WHERE sha256 = ?').get(sha256);
    if (!row) throw new AppError(409, 'context_changed', 'Attached context is missing. Start new work with the intended files.');
    return Buffer.from(row.content);
  }
  recordEvent(id, message) { this.db.prepare('INSERT INTO events(case_id, at, message) VALUES (?, ?, ?)').run(id, new Date().toISOString(), message); }
  create(input, key, admit = () => {}) {
    if (typeof key !== 'string' || !/^[\w.-]{8,160}$/.test(key)) throw new AppError(400, 'invalid_idempotency_key', 'Provide a unique idempotency key (8–160 characters).');
    const hash = digest(input);
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const previous = this.db.prepare('SELECT hash, case_id FROM commands WHERE key = ?').get(key);
      if (previous) {
        if (previous.hash !== hash) throw new AppError(409, 'idempotency_conflict', 'This command key already refers to different work.');
        const existing = this.get(previous.case_id); this.db.exec('COMMIT'); return { record: existing, duplicate: true };
      }
      admit();
      const at = new Date().toISOString();
      const record = { id: randomUUID(), ...input, status: 'queued', revision: 1, createdAt: at, updatedAt: at, stage: 0, summary: '', evidence: null, decision: null, error: null };
      this.db.prepare('INSERT INTO cases VALUES (?, ?)').run(record.id, JSON.stringify(record));
      this.db.prepare('INSERT INTO commands VALUES (?, ?, ?)').run(key, hash, record.id);
      this.recordEvent(record.id, 'Work admitted. Scope and source snapshot recorded.');
      this.db.exec('COMMIT'); return { record, duplicate: false };
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  update(id, change, message, expectedRevision) {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const links = this.links(id);
      if (links.continuedBy) assertEditable(links);
      const before = this.get(id);
      if (expectedRevision !== undefined && before.revision !== expectedRevision) throw new AppError(409, 'revision_conflict', 'This work has changed. Reload it before deciding.');
      const patch = typeof change === 'function' ? change(before) : change;
      if (links.historyConflict && !stopping(patch)) assertEditable(links);
      const record = { ...before, ...patch, id: before.id, revision: before.revision + 1, updatedAt: new Date().toISOString() };
      this.db.prepare('UPDATE cases SET payload = ? WHERE id = ?').run(JSON.stringify(record), id);
      if (message) this.recordEvent(id, message);
      // A restart may stop many records at once. These status-only writes
      // cannot change the links we just checked inside BEGIN IMMEDIATE.
      if (typeof change !== 'function' && Object.keys(change).every(key => ['status', 'error', 'failureCode'].includes(key))) {
        this.index.writes = this.version.get().writes;
      }
      this.db.exec('COMMIT'); return record;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  recover(canResume = () => false) {
    for (const record of this.list()) {
      const links = this.links(record.id);
      if (links.continuedBy) continue;
      if (record.application?.state === 'applying') {
        this.update(record.id, { application: { ...record.application, state: 'reconciliation_required', error: 'The server restarted during patch application. Inspect the repository and retained apply lock.' } }, 'Patch application interrupted by restart. No automatic retry; manual reconciliation required.');
      }
      if (!links.historyConflict && record.status === 'queued' && canResume(record)) continue;
      if (['queued', 'preparing', 'running', 'validating'].includes(record.status)) {
        this.update(record.id, { status: 'interrupted', error: 'The server restarted before execution was reconciled. Inspect the checkout before starting new work.' }, 'Execution interrupted by server restart. No automatic retry.');
      }
    }
  }
  close() { this.db.close(); }
}
