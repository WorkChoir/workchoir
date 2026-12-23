import { DatabaseSync } from 'node:sqlite';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDiagnosticIdentifier, safeDiagnostic } from './diagnostics.mjs';
import { caseHistory } from './store.mjs';

export function defaultDataDir() {
  return resolve(process.env.HOMELAB_DATA_DIR ?? fileURLToPath(new URL('../.home-lab', import.meta.url)));
}

// Restrict both terminal renderers to the same identifier and state shapes,
// including when an older journal contains malformed records.
export const identifier = value => isDiagnosticIdentifier(value) ? value : 'redacted';
export const known = (value, allowed) => allowed.includes(value) ? value : 'unknown';
export const states = {
  capacity: ['idle', 'claimed', 'reconciliation_required'],
  agent: ['active', 'draft', 'action_required', 'suspended'],
  environment: ['planned', 'provisioning', 'action_required', 'ready', 'running', 'stopped', 'reconciliation_required'],
  workflow: ['draft', 'active', 'active_with_draft'],
  schedule: ['active', 'pending', 'paused'],
  delivery: ['pending', 'confirmed'],
  release: ['preparing', 'publishing', 'waiting_ci', 'waiting_review', 'ready', 'blocked', 'merging', 'merged', 'closed', 'paused', 'reconciliation_required'],
  publication: ['awaiting_publication', 'configuration_changed', 'article_mismatch', 'published', 'check_failed', 'handoff_failed', 'retry_scheduled', 'publisher_unavailable'],
  run: ['queued', 'running', 'waiting_review', 'waiting_answer', 'blocked', 'reconciliation_required', 'accepted', 'rejected', 'failed', 'canceled', 'expired', 'no_change'],
};

export const releaseNext = {
  not_requested: 'Review the accepted patch in Home Lab to authorize a pull request.',
  waiting_review: 'Check the required reviews on the pull request.',
  blocked: 'Inspect the release receipt and repository checks before retrying.',
  paused: 'Resume observation in Home Lab when ready.',
  reconciliation_required: 'Verify the branch and pull request on GitHub before retrying.',
};

// Each list needs only one journal. Limit rows in SQLite and never pull case
// evidence, release reasons, URLs, or stored recovery text into the renderer.
const receipts = {
  releases: {
    file: 'homelab.sqlite',
    sql: `SELECT id, count(*) OVER() AS total, payload ->> '$.updatedAt' AS updatedAt,
      coalesce(payload ->> '$.domainId', payload ->> '$.projectId') AS domainId,
      coalesce(payload ->> '$.article.runId', payload ->> '$.designSource.runId', payload ->> '$.workflowRunId') AS runId,
      payload ->> '$.release.state' AS state, payload ->> '$.release.pr.number' AS prNumber,
      payload ->> '$.release.nextPollAt' AS nextPollAt,
      json_type(payload, '$.release.draft') AS draft, json_type(payload, '$.release.autoMerge') AS autoMerge,
      payload ->> '$.release' IS NULL AS notRequested
      FROM cases WHERE id NOT IN (SELECT value FROM json_each(?))
      AND (json_type(payload, '$.release')='object' OR
        (payload ->> '$.workflowId'='development' AND payload ->> '$.status'='accepted' AND payload ->> '$.release' IS NULL))`,
  },
  publications: {
    file: 'platform.sqlite',
    sql: `SELECT id, count(*) OVER() AS total, payload ->> '$.updatedAt' AS updatedAt,
      payload ->> '$.domainId' AS domainId, payload ->> '$.state' AS state,
      payload ->> '$.attempts' AS attempts, payload ->> '$.socialRunId' AS socialRunId,
      payload ->> '$.code' AS code, payload ->> '$.nextCheckAt' AS nextCheckAt
      FROM platform_records WHERE type='publications'`,
  },
};

export function readReceipts(view, limit, dataDir = defaultDataDir()) {
  const { file, sql } = receipts[view];
  const db = new DatabaseSync(join(dataDir, file), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN');
    const history = view === 'releases' && caseHistory(db);
    const args = history ? [JSON.stringify([...history.continued.keys()]), limit] : [limit];
    const rows = db.prepare(`${sql} ORDER BY updatedAt DESC, rowid DESC LIMIT ?`).all(...args);
    const items = rows.map(row => {
      const kind = view === 'releases' ? 'release' : 'publication';
      const state = row.notRequested ? 'not_requested' : known(row.state, states[kind]);
      const item = { kind, id: identifier(row.id), state, domainId: identifier(row.domainId) };
      const age = Date.now() - Date.parse(row.updatedAt);
      item.ageSeconds = Number.isFinite(age) ? Math.max(0, Math.floor(age / 1000)) : null;
      for (const key of ['runId', 'socialRunId']) if (row[key]) item[key] = identifier(row[key]);
      for (const key of ['attempts', 'prNumber']) if (Number.isSafeInteger(row[key]) && row[key] > 0) item[key] = row[key];
      for (const key of ['nextPollAt', 'nextCheckAt']) {
        if (typeof row[key] === 'string' && Number.isFinite(Date.parse(row[key]))) item[key] = new Date(row[key]).toISOString();
      }
      if (kind === 'release') {
        if (!row.notRequested) Object.assign(item, { openedAsDraft: row.draft === 'true', autoMerge: row.autoMerge === 'true' });
        if (history.families.get(row.id).historyConflict) item.next = 'Inspect the conflicting work history in Home Lab before continuing.';
        else if (releaseNext[state]) item.next = releaseNext[state];
      } else {
        const event = safeDiagnostic({ operation: 'publication.check', code: row.code });
        if (event) Object.assign(item, { code: event.code, next: event.recovery });
      }
      return item;
    });
    return { items, omitted: (rows[0]?.total ?? 0) - items.length };
  } finally { db.close(); }
}

// Keep raw step output, source snapshots, private paths and provider sessions
// out of operational reports. Only constant field names are used to build SQL.
const fields = {
  agents: ['name', 'domainId', 'squadId', 'state', 'provider', 'runtime', 'roleTemplateId'],
  environments: ['name', 'domainId', 'agentId', 'provider', 'runtime', 'kind', 'runId', 'attemptId', 'state', 'observedState', 'createStarted', 'ready'],
  workflows: ['name', 'domainId', 'activeRevisionId', 'status'],
  schedules: ['domainId', 'workflowId', 'status', 'dispatchStatus', 'enabled', 'configuration.cron', 'configuration.timezone'],
  workflowRuns: ['workflowId', 'domainId', 'scheduleId', 'stepIndex', 'status', 'reworkCount'],
  workflowSlots: ['runId', 'attemptId', 'status', 'generation', 'deadline'],
  diagnostics: ['operation', 'code', 'occurrences', 'domainId', 'workflowId', 'scheduleId', 'runId', 'attemptId', 'agentId', 'stepId'],
};

function records(db, type) {
  const projection = ['revision', 'createdAt', 'updatedAt', ...fields[type]]
    .map(field => `payload -> '$.${field}' AS "${field.split('.').at(-1)}"`).join(', ');
  const attempts = type === 'workflowRuns' ? `, (
    SELECT json_group_array(json_object('id', value ->> '$.id', 'status', value ->> '$.status',
      'deadline', value ->> '$.deadline', 'agentId', value ->> '$.agentId', 'stepId', value ->> '$.stepId'))
    FROM json_each(payload, '$.attempts')
  ) AS attempts` : '';
  const rows = db.prepare(`SELECT id, ${projection}${attempts} FROM platform_records
    WHERE type=? ORDER BY updatedAt DESC, rowid DESC`).all(type);
  return rows.map(({ id, ...row }) => {
    const record = { id };
    for (const [field, value] of Object.entries(row)) if (value !== null) record[field] = JSON.parse(value);
    return record;
  });
}

// Open an existing journal without running schema migrations, recovery, or
// startup lock handling. A single transaction keeps the slot and attempts aligned.
export function readOperations(dataDir = defaultDataDir()) {
  const db = new DatabaseSync(join(dataDir, 'platform.sqlite'), { readOnly: true });
  try {
    db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN');
    const executionSlots = records(db, 'workflowSlots');
    const snapshot = {
      agents: records(db, 'agents'), environments: records(db, 'environments'),
      domainWorkflows: records(db, 'workflows'), schedules: records(db, 'schedules'),
      workflowRuns: records(db, 'workflowRuns'), diagnostics: records(db, 'diagnostics').map(safeDiagnostic).filter(Boolean),
      executionSlots,
      executionCapacity: executionSlots.find(slot => slot.status === 'reconciliation_required') ??
        executionSlots.find(slot => slot.attemptId) ?? executionSlots.find(slot => slot.id === 'global') ?? null,
      outbox: db.prepare(`SELECT id, type, payload ->> '$.runId' AS runId,
        payload ->> '$.scheduleId' AS scheduleId FROM platform_outbox
        WHERE acknowledged_at IS NULL ORDER BY rowid`).all().map(row => ({ ...row })),
    };
    db.exec('COMMIT');
    return snapshot;
  } finally { db.close(); }
}
