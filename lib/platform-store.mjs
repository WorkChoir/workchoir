import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { AppError, digest } from './store.mjs';

// The local business journal is independent of Temporal's execution history.
// Existing case records and their v1 command hashes are deliberately untouched.
export class PlatformStore {
  constructor(filename) {
    if (filename !== ':memory:') mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(filename);
    this.depth = 0;
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS platform_records (type TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(type,id));
      CREATE TABLE IF NOT EXISTS platform_outbox (id TEXT PRIMARY KEY, type TEXT NOT NULL, payload TEXT NOT NULL, hash TEXT NOT NULL, acknowledged_at TEXT);
      CREATE TABLE IF NOT EXISTS platform_commands (key TEXT PRIMARY KEY, hash TEXT NOT NULL, result TEXT NOT NULL);`);
  }
  transaction(fn) {
    const level = this.depth++;
    let begun = false;
    try {
      this.db.exec(level ? `SAVEPOINT platform_${level}` : 'BEGIN IMMEDIATE'); begun = true;
      const value = fn();
      if (value?.then) throw new Error('Platform transactions must be synchronous.');
      this.db.exec(level ? `RELEASE platform_${level}` : 'COMMIT');
      return value;
    } catch (error) {
      if (begun) {
        this.db.exec(level ? `ROLLBACK TO platform_${level}` : 'ROLLBACK');
        if (level) this.db.exec(`RELEASE platform_${level}`);
      }
      throw error;
    } finally { this.depth--; }
  }
  get(type, id) {
    const row = this.db.prepare('SELECT payload FROM platform_records WHERE type=? AND id=?').get(type, id);
    if (!row) throw new AppError(404, 'record_not_found', 'The requested Domain record was not found.');
    return JSON.parse(row.payload);
  }
  list(type) { return this.db.prepare('SELECT payload FROM platform_records WHERE type=? ORDER BY rowid').all(type).map(row => JSON.parse(row.payload)); }
  recentResearchTopics(run, stepId) {
    // At most ten earlier review packages, with only the final attempt for
    // each matching step. Do not load unrelated Domains or full run bodies.
    const rows = this.db.prepare(`SELECT (
      SELECT json_extract(receipt.value, '$.output.topics')
      FROM json_each(payload, '$.results') AS receipt
      WHERE json_extract(receipt.value, '$.stepId') = ?
      ORDER BY receipt.key DESC LIMIT 1
    ) AS topics FROM platform_records
      WHERE type='workflowRuns'
        AND rowid < (SELECT rowid FROM platform_records WHERE type='workflowRuns' AND id=?)
        AND json_extract(payload,'$.domainId')=?
        AND json_extract(payload,'$.workflowId')=?
        AND json_extract(payload,'$.status') IN ('waiting_review','accepted')
      ORDER BY rowid DESC LIMIT 10`).all(stepId, run.id, run.domainId, run.workflowId);
    return rows.flatMap(row => row.topics ? JSON.parse(row.topics) : []);
  }
  pruneRecords(type, maximum) {
    if (!Number.isSafeInteger(maximum) || maximum < 1) throw new RangeError('A positive record limit is required.');
    this.db.prepare(`DELETE FROM platform_records WHERE rowid IN (
      SELECT rowid FROM platform_records WHERE type=? ORDER BY json_extract(payload,'$.updatedAt') DESC, rowid DESC LIMIT -1 OFFSET ?
    )`).run(type, maximum);
  }
  create(type, input, id = randomUUID()) {
    return this.transaction(() => {
      if (this.db.prepare('SELECT 1 FROM platform_records WHERE type=? AND id=?').get(type, id)) throw new AppError(409, 'record_exists', 'This record already exists.');
      const at = new Date().toISOString();
      const record = { ...input, id, revision: 1, createdAt: at, updatedAt: at };
      this.db.prepare('INSERT INTO platform_records VALUES (?,?,?)').run(type, id, JSON.stringify(record));
      return record;
    });
  }
  put(type, input, expectedRevision) {
    return this.transaction(() => {
      const before = this.get(type, input.id);
      if (!Number.isInteger(expectedRevision) || before.revision !== expectedRevision) throw new AppError(409, 'revision_conflict', 'This record changed. Reload it before deciding.');
      const record = { ...before, ...input, id: before.id, revision: before.revision + 1, createdAt: before.createdAt, updatedAt: new Date().toISOString() };
      this.db.prepare('UPDATE platform_records SET payload=? WHERE type=? AND id=?').run(JSON.stringify(record), type, record.id);
      return record;
    });
  }
  addOutbox(type, input, id = randomUUID()) {
    return this.transaction(() => {
      const hash = digest({ type, input });
      const before = this.db.prepare('SELECT hash FROM platform_outbox WHERE id=?').get(id);
      if (before && before.hash !== hash) throw new AppError(409, 'outbox_conflict', 'The dispatch identity already refers to another command.');
      if (!before) this.db.prepare('INSERT INTO platform_outbox(id,type,payload,hash) VALUES (?,?,?,?)').run(id, type, JSON.stringify(input), hash);
      return { id, type, input };
    });
  }
  listOutbox() { return this.db.prepare('SELECT id,type,payload FROM platform_outbox WHERE acknowledged_at IS NULL ORDER BY rowid').all().map(row => ({ id: row.id, type: row.type, input: JSON.parse(row.payload) })); }
  acknowledgeOutbox(id) { this.db.prepare('UPDATE platform_outbox SET acknowledged_at=? WHERE id=?').run(new Date().toISOString(), id); }
  command(key, input, operation) {
    if (typeof key !== 'string' || !/^[\w.:-]{8,200}$/.test(key)) throw new AppError(400, 'invalid_idempotency_key', 'Provide a unique command key.');
    return this.transaction(() => {
      const hash = digest(input);
      const before = this.db.prepare('SELECT hash,result FROM platform_commands WHERE key=?').get(key);
      if (before) {
        if (before.hash !== hash) throw new AppError(409, 'idempotency_conflict', 'This command key refers to different input.');
        return { result: JSON.parse(before.result), duplicate: true };
      }
      const result = operation();
      if (result?.then) throw new Error('Command admission must be synchronous.');
      this.db.prepare('INSERT INTO platform_commands VALUES (?,?,?)').run(key, hash, JSON.stringify(result));
      return { result, duplicate: false };
    });
  }
  close() { this.db.close(); }
}
