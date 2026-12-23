import { DatabaseSync } from 'node:sqlite';
import { join } from 'node:path';
import { AppError, caseHistory } from './store.mjs';
import { pendingQuestion, needsOutcomeReview } from './delivery.mjs';
import { isDiagnosticIdentifier, safeDiagnostic } from './diagnostics.mjs';
import { defaultDataDir, identifier, known, states } from './operations.mjs';

const caseStates = ['outcome_review', 'design_review', 'implementing', 'delivery_paused', 'delivered', 'queued', 'preparing', 'running', 'validating', 'waiting_answer', 'review_ready', 'accepted', 'rework', 'failed', 'canceled', 'interrupted'];
const date = value => typeof value === 'string' && Number.isFinite(Date.parse(value)) ? new Date(value).toISOString() : null;
const missing = () => new AppError(404, 'trace_not_found', 'No recorded work matches this identifier.');
const inconsistent = () => new AppError(409, 'trace_inconsistent', 'Linked receipts are incomplete or ambiguous. Inspect the work record.');

function pullRequest(repository, number) {
  if (!Number.isSafeInteger(number) || number < 1 || typeof repository !== 'string' ||
      !/^[a-zA-Z0-9-]+\/[a-zA-Z0-9._-]+$/.test(repository) || !repository.split('/').every(isDiagnosticIdentifier)) return null;
  return { repository, number, url: `https://github.com/${repository}/pull/${number}` };
}

function selector(query) {
  if (query && Object.keys(query).length === 1) {
    for (const key of ['case', 'run']) {
      if (Object.hasOwn(query, key) && isDiagnosticIdentifier(query[key])) return { [key]: query[key] };
    }
    const match = typeof query.pr === 'string' && query.pr.match(/^([^#]+)#([1-9]\d*)$/);
    if (match && pullRequest(match[1], Number(match[2]))) return { repository: match[1], number: Number(match[2]) };
  }
  throw new AppError(400, 'trace_selector', 'Choose one run ID, case ID or pull request in owner/repository#number format.');
}

function stepLabel(id, index, step) {
  if (id === 'social' || id === 'social-drafts' || step?.capabilities?.includes('social.draft')) return 'Social preparation';
  if (id === 'research' || step?.capabilities?.includes('research.read')) return 'Research';
  if (id === 'proposal' || step?.outputContract?.requiredFields?.includes('topics')) return 'Content proposal';
  if (step?.capabilities?.includes('code.prepare')) return 'Developer preparation';
  return 'Step ' + (index + 1);
}

// Review round, not the current definition, determines where a decision belongs.
// Only known labels and identifiers leave the trace. Notes and content stay private.
function workflowStages(run, kind) {
  const runId = identifier(run.id);
  const social = kind === 'social';
  const stages = [{ kind: social ? 'social' : 'workflow', runId, label: social ? 'Social drafts' : kind === 'editorial' ? 'Editorial workflow' : 'Workflow',
    status: known(run.status, states.run), at: null, startedAt: date(run.createdAt) }];
  const decisions = run.decisions ?? [];
  const results = run.results ?? [];
  const steps = run.definition?.steps ?? [];
  const versions = new Map();
  for (let round = 0; round <= decisions.length; round++) {
    for (const result of results) {
      if ((result.reworkOrdinal ?? 0) !== round) continue;
      const stepId = identifier(result.stepId);
      const index = steps.findIndex(step => step.id === result.stepId);
      const version = (versions.get(stepId) ?? 0) + 1;
      versions.set(stepId, version);
      const attempt = run.attempts?.find(item => item.id === result.attemptId);
      const at = date(attempt?.completedAt);
      const label = stepLabel(stepId, index < 0 ? versions.size - 1 : index, steps[index]);
      const versioned = results.some(item => item !== result && item.stepId === result.stepId);
      stages.push({ kind: 'step', runId, stepId, round: round + 1, version,
        label: versioned ? label + ' V' + version : label,
        status: known(result.output?.status, ['completed', 'partial', 'no_change']), at });
      if (social) {
        for (const channel of ['X', 'LinkedIn']) {
          if (result.output?.socialDrafts?.some(item => item?.channel === channel)) {
            stages.push({ kind: 'draft', runId, label: channel + ' draft', status: 'prepared', channel, at, version });
          }
        }
      }
    }
    const decision = decisions[round];
    if (decision) {
      const choice = known(decision.choice, ['accept', 'reject', 'rework']);
      const status = choice === 'accept' ? 'accepted' : choice === 'reject' ? 'rejected' : choice;
      stages.push({ kind: 'decision', runId, label: decision.answersAttemptId ? 'Owner answer' : social ? 'Social review' : 'Owner review',
        choice, status, at: date(decision.at), ...(choice === 'rework' ? { targetStepId: identifier(decision.targetStepId) } : {}) });
    }
  }
  const active = run.attempts?.at(-1);
  if (active && active.status !== 'completed') {
    const stepId = identifier(active.stepId);
    const index = steps.findIndex(step => step.id === active.stepId);
    stages.push({ kind: 'step', runId, stepId, label: stepLabel(stepId, Math.max(0, index), steps[index]),
      status: known(active.status, ['claimed', 'executing', 'failed', 'reconciliation_required']), at: date(active.startedAt) });
  }
  return stages;
}

function appendCase(trace, record, platform) {
  const { application, release, reconciliation } = record;
  const caseId = identifier(record.id);
  const developer = record.workflowId === 'development';
  const stage = (kind, label, status, at, extra) => trace.stages.push({ kind, label, caseId, status, at: date(at), ...extra });
  stage(developer ? 'developer' : 'case', developer ? 'Developer work' : 'Case', pendingQuestion(record) ? 'waiting_answer' : needsOutcomeReview(record) ? 'outcome_review' : known(record.status, caseStates),
    record.decision?.at ?? record.updatedAt);
  if (application) stage('application', 'Local application',
    known(application.state, ['applying', 'applied', 'reconciliation_required']), application.appliedAt ?? application.startedAt);
  if (release) {
    const pr = pullRequest(release.repository, release.pr?.number);
    if (pr && trace.caseId === caseId) trace.pr = pr;
    stage('release', pr ? 'Pull request' : 'GitHub release', known(release.state, states.release), release.mergedAt ?? release.updatedAt,
      { pr, autoMerge: release.autoMerge === true, openedAsDraft: release.draft === true });
  } else if (developer && record.status === 'accepted') {
    stage('release', 'Pull request', 'not_requested', null);
  }
  if (reconciliation) stage('reconciliation', 'Repository synchronization',
    known(reconciliation.state, ['synchronized', 'synchronizing', 'reconciliation_required']), reconciliation.completedAt ?? reconciliation.startedAt);
  if (!record.article) return;
  const receipt = platformRecord(platform, 'publications', record.id);
  if (receipt && receipt.domainId !== record.domainId) throw inconsistent();
  const diagnostic = safeDiagnostic({ operation: 'publication.check', code: receipt?.code, domainId: trace.domainId, runId: trace.runId });
  stage('publication', 'Public article', receipt ? known(receipt.state, states.publication) : 'not_checked',
    receipt?.verifiedAt ?? receipt?.checkedAt ?? receipt?.updatedAt, {
      nextCheckAt: date(receipt?.nextCheckAt),
      ...(Number.isSafeInteger(receipt?.attempts) && receipt.attempts > 0 && { attempts: receipt.attempts }),
      ...(diagnostic && { code: diagnostic.code, cause: diagnostic.cause, recovery: diagnostic.recovery, correlationId: diagnostic.correlationId }),
    });
  if (!receipt?.socialRunId) {
    stage('social', 'Social drafts', 'waiting_for_publication', null);
    return;
  }
  const social = platformRecord(platform, 'workflowRuns', receipt.socialRunId);
  if (receipt.state !== 'published' || !social || social.domainId !== record.domainId ||
      social.input?.developerCaseId !== record.id) throw inconsistent();
  trace.socialRunId = identifier(social.id);
  trace.stages.push(...workflowStages(social, 'social'));
}

function platformRecord(db, type, id) {
  const row = db.prepare('SELECT payload FROM platform_records WHERE type=? AND id=?').get(type, id);
  return row ? JSON.parse(row.payload) : null;
}

// A caller can supply arbitrary workflow input, so a reverse link to a Developer
// case must come from the publication receipt written by the host.
function resolveTrace(source, cases, platform) {
  let caseId = source.case, runId = source.run;
  if (source.repository) {
    const rows = cases.prepare(`SELECT id FROM cases WHERE payload ->> '$.release.repository' = ? COLLATE NOCASE
      AND payload ->> '$.release.pr.number' = ? LIMIT 2`).all(source.repository, source.number);
    if (!rows.length) throw missing();
    if (rows.length > 1) throw inconsistent();
    caseId = rows[0].id;
  } else if (runId) {
    const rows = platform.prepare(`SELECT id FROM platform_records WHERE type='publications'
      AND payload ->> '$.socialRunId' = ? LIMIT 2`).all(runId);
    if (rows.length > 1) throw inconsistent();
    caseId = rows[0]?.id;
  }
  const selected = caseId && cases.prepare('SELECT payload FROM cases WHERE id=?').get(caseId);
  if (caseId && !selected) throw missing();
  const primary = selected && JSON.parse(selected.payload);
  if (primary) runId = primary.article?.runId ?? primary.designSource?.runId ?? primary.workflowRunId;
  const run = runId && platformRecord(platform, 'workflowRuns', runId);
  if (runId && !run) throw missing();
  let linked = run ? cases.prepare(`SELECT payload FROM cases
    WHERE payload ->> '$.article.runId' = ? OR payload ->> '$.workflowRunId' = ? OR payload ->> '$.designSource.runId' = ? ORDER BY rowid`).all(runId, runId, runId)
    .map(row => JSON.parse(row.payload)) : [primary];
  const domainId = run?.domainId ?? primary.domainId ?? primary.projectId;
  if (linked.some(item => (item.domainId ?? item.projectId) !== domainId)) throw inconsistent();
  // Each selected article has independent publication and review receipts.
  // Only the original research Run is a view across its sibling assignments.
  if (primary?.article) linked = [primary];
  const article = linked.find(item => item.article);
  const focus = primary ?? article ?? linked.at(-1);
  const trace = { domainId: identifier(domainId), runId: run ? identifier(run.id) : null,
    caseId: focus ? identifier(focus.id) : null, socialRunId: null, pr: null,
    stages: run ? workflowStages(run, article ? 'editorial' : 'workflow') : [] };
  if (primary) {
    // Trace also diagnoses a foreign incoming claim that interactive work
    // deliberately ignores. Never print an unverified predecessor or winner.
    const next = cases.prepare(`SELECT id FROM cases WHERE json_extract(payload,'$.recoveryOf')=?
      OR json_extract(payload,'$.revisesChange')=? LIMIT 2`).all(primary.id, primary.id);
    if (next.length > 1) throw inconsistent();
    if (next.length || primary.recoveryOf || primary.revisesChange) {
      const { families, continued } = caseHistory(cases);
      if (families.get(primary.id).historyConflict || continued.get(primary.id) !== next[0]?.id) throw inconsistent();
      if (next.length) trace.continuedBy = identifier(next[0].id);
      if (primary.recoveryOf) trace.recoveryOf = identifier(primary.recoveryOf);
    }
  }
  for (const record of linked) appendCase(trace, record, platform);
  if (source.run && source.run !== trace.runId && source.run !== trace.socialRunId) throw inconsistent();
  return trace;
}

export function readTrace(query, dataDir = defaultDataDir()) {
  const source = selector(query);
  let cases, platform;
  try {
    // Neither journal runs startup migrations, recovery, or the execution loop.
    cases = new DatabaseSync(join(dataDir, 'homelab.sqlite'), { readOnly: true });
    platform = new DatabaseSync(join(dataDir, 'platform.sqlite'), { readOnly: true });
    for (const db of [cases, platform]) db.exec('PRAGMA query_only=ON; PRAGMA busy_timeout=1000; BEGIN');
    return resolveTrace(source, cases, platform);
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(503, 'trace_unavailable', 'Could not read the Home Lab journals. Check the data directory.');
  } finally {
    platform?.close();
    cases?.close();
  }
}
