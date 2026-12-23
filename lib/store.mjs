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
  deliveryParts(id) {
    return this.db.prepare(`SELECT payload FROM cases AS part
      WHERE json_extract(payload,'$.deliveryPart.parentId')=? AND NOT EXISTS (
        SELECT 1 FROM cases AS next WHERE json_extract(next.payload,'$.recoveryOf')=part.id
      )`).all(id).map(row => JSON.parse(row.payload));
  }
  implementing() {
    return this.db.prepare(`SELECT id FROM cases AS plan WHERE json_extract(payload,'$.status')='implementing'
      AND NOT EXISTS (SELECT 1 FROM cases AS next WHERE json_extract(next.payload,'$.recoveryOf')=plan.id)`).all().map(row => row.id);
  }
  successor(id) {
    // A replacement design retires the approved plan and its open change together.
    const row = this.db.prepare(`SELECT payload FROM cases WHERE json_extract(payload,'$.recoveryOf')=?
      OR json_extract(payload,'$.revisesChange')=? LIMIT 1`).get(id, id);
    return row && JSON.parse(row.payload);
  }
  assertCurrent(id) {
    if (this.successor(id)) throw new AppError(409, 'already_continued', 'This attempt is historical. Open the linked Case to continue.');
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
      this.assertCurrent(id);
      const before = this.get(id);
      if (expectedRevision !== undefined && before.revision !== expectedRevision) throw new AppError(409, 'revision_conflict', 'This work has changed. Reload it before deciding.');
      const patch = typeof change === 'function' ? change(before) : change;
      const record = { ...before, ...patch, id: before.id, revision: before.revision + 1, updatedAt: new Date().toISOString() };
      this.db.prepare('UPDATE cases SET payload = ? WHERE id = ?').run(JSON.stringify(record), id);
      if (message) this.recordEvent(id, message);
      this.db.exec('COMMIT'); return record;
    } catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }
  recover(canResume = () => false) {
    for (const record of this.list()) {
      if (record.application?.state === 'applying') {
        this.update(record.id, { application: { ...record.application, state: 'reconciliation_required', error: 'The server restarted during patch application. Inspect the repository and retained apply lock.' } }, 'Patch application interrupted by restart. No automatic retry; manual reconciliation required.');
      }
      if (record.status === 'queued' && canResume(record)) continue;
      if (['queued', 'preparing', 'running', 'validating'].includes(record.status)) {
        this.update(record.id, { status: 'interrupted', error: 'The server restarted before execution was reconciled. Inspect the checkout before starting new work.' }, 'Execution interrupted by server restart. No automatic retry.');
      }
    }
  }
  close() { this.db.close(); }
}
