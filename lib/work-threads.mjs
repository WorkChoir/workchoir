import { randomUUID } from 'node:crypto';
import { AppError, digest } from './store.mjs';
import { TERMINAL_RUN_STATES } from './domain-workflows.mjs';
import { needsOwner } from './owner-queue.mjs';
import { pendingQuestion, needsOutcomeReview, deliveryProgress } from './delivery.mjs';

const domain = row => row.domainId || row.projectId;
const pick = (row, fields) => row && Object.fromEntries(fields.split(' ').map(key => [key, row[key]]));
const columns = 'id conversation needsOwner archive archiveHold historyConflict delivery mergeEvidence domainId projectId workflowId workflowRunId designSource designQuestion repositoryBindingId title executor revision status stage createdAt updatedAt continuedBy recoveryOf revisesChange briefFrom deliveryMode planDigest revisionTarget baseCommit recoveryOptions canRecheck canRetryPublication queue question failureCode';
export function summary(c) {
  return { ...pick(c, columns), ...(needsOutcomeReview(c) && { status: 'outcome_review' }),
    implementationGoal: c.deliveryPart ? undefined : c.implementationGoal?.slice(0, 360),
    developerModel: c.developerModel, outcomeReview: pick(c.outcomeReview, 'at merge'),
    objective: c.deliveryPart ? undefined : c.objective?.slice(0, 360), summary: c.summary?.includes('WORKCHOIR_BLOCKED') ? c.summary.slice(0, 400) : undefined, error: c.error?.slice?.(0, 500),
    scopeReview: c.scopeReview, feedback: c.feedback, decision: pick(c.decision, 'note choice'), application: pick(c.application, 'state'), reconciliation: pick(c.reconciliation, 'state'),
    issue: pick(c.issue, 'number title'), article: pick(c.article, 'runId slug url mode'), planApproval: pick(c.planApproval, 'at'),
    planContext: c.planContext && { direction: c.planContext.direction?.slice(0, 360) },
    design: !c.continuedBy && c.design && { changes: c.design.changes.map(change => pick(change, 'title objective files validation')) },
    research: !c.continuedBy && c.research && { sourceCount: c.research.sources?.length ?? 0 },
    contextBundle: c.contextBundle && { files: c.contextBundle.files.map(f => pick(f, 'path')) },
    deliveryPart: c.deliveryPart && { ...pick(c.deliveryPart, 'parentId index total planDigest'), change: pick(c.deliveryPart.change, 'title') },
    release: c.release && { ...pick(c.release, 'state reason baseBranch nextPollAt autoMerge commitSha mergeSha mergedAt'), pr: pick(c.release.pr, 'number headSha mergeSha'),
      observation: pick(c.release.observation, 'checks missingChecks') },
    evidence: c.evidence && { digest: c.evidence.digest, fileCount: c.evidence.files?.length, checks: c.evidence.checks?.map(check => ({ ...pick(check, 'name independent status'), detail: check.status === 'fail' ? check.detail?.slice(0, 360) : undefined })) }
  };
}

// Filing a record must never advance a workflow revision or invalidate an approval.
// A changed revision resurfaces automatically, even if another tab filed the old one.
function heldWork(platform) {
  return new Set(platform.list('workflowSlots').filter(slot => slot.attemptId).map(slot => slot.runId));
}

function archiveHold(kind, record, held) {
  if (record.historyConflict) return 'Resolve the conflicting work history before archiving.';
  if (held.has(record.id) || record.attempts?.some(attempt => ['claimed', 'executing'].includes(attempt.status))) {
    return 'Check Workers for this activity. Archive is available after its Worker has stopped.';
  }
  if (kind === 'run') {
    if (!TERMINAL_RUN_STATES.has(record.status) && !['blocked', 'waiting_review', 'waiting_answer'].includes(record.status)) {
      return 'Wait for this Run to stop before archiving.';
    }
    return;
  }
  if (record.application && record.application.state !== 'applied') return 'Check the local patch application before archiving.';
  if (record.reconciliation && record.reconciliation.state !== 'synchronized') return 'Check local repository synchronization before archiving.';
  const release = record.release;
  if (release && !['merged', 'closed'].includes(release.state)) {
    const stopped = release.state === 'blocked' && release.beforePush === true && !release.pr &&
      !release.pushedAt && !release.mergeRequestId && !release.mergeRequestedAt && !release.mergeSha && !release.mergedAt;
    if (!stopped) return 'Check the GitHub release before archiving. A push or PR may still be in progress.';
  }
  // An old plan superseded by a valid revision no longer prepares changes.
  if (record.continuedBy && ['implementing', 'delivery_paused'].includes(record.status)) return;
  if (!['design_review', 'review_ready', 'waiting_answer', 'outcome_review',
    'accepted', 'delivered', 'rework', 'failed', 'interrupted', 'canceled'].includes(record.status)) {
    return 'Archive is available after this work stops.';
  }
}

function filing(record, marker) {
  return { revision: marker?.revision ?? 0,
    archived: marker?.archived === true && marker.subjectRevision === record.revision };
}

export function activityIndex(snapshot, platform, compact = false) {
  const held = heldWork(platform);
  const markers = new Map(platform.list('activityArchive').map(item => [item.id, item]));
  for (const [kind, records] of [['run', snapshot.workflowRuns], ['case', snapshot.cases]]) {
    for (const record of records) {
      record.needsOwner = needsOwner(kind, record);
      const reason = archiveHold(kind, record, held);
      if (reason) record.archiveHold = reason;
      else record.archive = filing(record, markers.get(kind + ':' + record.id));
    }
  }
  if (compact) snapshot.cases = snapshot.cases.map(summary);
  return snapshot;
}

export function fileActivity(cases, platform, kind, id, action, input) {
  return platform.transaction(() => {
    const key = kind + ':' + id;
    const record = kind === 'run' ? platform.get('workflowRuns', id)
      : { ...cases.get(id), ...cases.links(id) };
    if (record.revision !== input?.expectedRevision || archiveHold(kind, record, heldWork(platform))) {
      throw new AppError(409, 'activity_changed', 'This activity changed or is still in progress. Refresh before archiving.');
    }
    const marker = platform.list('activityArchive').find(item => item.id === key);
    const previous = filing(record, marker);
    const archived = action === 'archive';
    if (previous.revision !== input.archiveRevision || previous.archived === archived) {
      throw new AppError(409, 'archive_changed', 'The archive changed. Refresh and check this activity again.');
    }
    const data = { subjectRevision: record.revision, archived };
    const saved = marker ? platform.put('activityArchive', { id: key, ...data }, marker.revision)
      : platform.create('activityArchive', data, key);
    return filing(record, saved);
  });
}

// A cursor is a reference to a small in-memory index, never an authorization.
// After restart or eviction the caller gets an entire fresh index.
export function workspaceIndex(cases, platform, engine, read) {
  const versions = new Map();
  let stamp, latest;
  const version = db => db.prepare('SELECT total_changes() AS n').get().n + '/' + db.prepare('PRAGMA data_version').get().data_version;
  return cursor => {
    const revision = version(cases.db) + '-' + version(platform.db) + JSON.stringify(engine);
    if (revision !== stamp) {
      const data = read();
      const hashes = new Map(data.cases.map(row => [row.id, digest(row)]));
      const sections = new Map(Object.keys(data).filter(k => k !== 'cases').map(key => [key, digest(data[key])]));
      latest = { data, cursor: randomUUID(), hashes, sections };
      versions.set(latest.cursor, { hashes, sections });
      if (versions.size > 6) versions.delete(versions.keys().next().value);
      stamp = revision;
    }
    const before = versions.get(cursor);
    if (!before) return { ...latest.data, cursor: latest.cursor };
    if (cursor === latest.cursor) return { cursor, unchanged: true };
    const changes = latest.data.cases.filter(c => before.hashes.get(c.id) !== latest.hashes.get(c.id));
    const removed = [...before.hashes.keys()].filter(id => !latest.hashes.has(id));
    const sections = Object.fromEntries([...latest.sections].filter(([key, hash]) => before.sections.get(key) !== hash).map(([key]) => [key, latest.data[key]]));
    return { cursor: latest.cursor, changes, removed, ...sections };
  };
}

// Follow only explicit delivery and replacement links. A copied brief alone
// never combines two outcomes. Preserve the historical IDs as read links.
export function workThread(store, platform, id, before) {
  const focus = store.get(id);
  const domainId = domain(focus);
  const { families, continued } = store.history();
  const history = families.get(id);
  const family = new Set(history.ids);
  const rows = history.ids.map(key => store.get(key));
  const root = rows.find(row => row.id === history.root) ?? focus;
  const current = rows.find(row => row.id === history.current);
  const verified = new Set();
  let progress;
  for (const plan of rows.filter(row => row.deliveryMode === 'phased' && (row === current || row.planApproval))) {
    const result = deliveryProgress(plan, store);
    for (const change of result.changes) if (change.verified) verified.add(change.id);
    if (plan === current) progress = result;
  }
  const timeline = store.db.prepare(`SELECT case_id AS caseId, sequence, at, message FROM events
    WHERE case_id IN (SELECT value FROM json_each(?)) AND sequence < ? ORDER BY sequence DESC LIMIT 51`)
    .all(JSON.stringify([...family]), Number(before) || Number.MAX_SAFE_INTEGER);
  const publications = platform.list('publications').filter(p => p.domainId === domainId && family.has(p.id));
  const runIds = new Set([...rows.flatMap(row => [row.workflowRunId, row.article?.runId, row.designSource?.runId]), ...publications.map(p => p.socialRunId)].filter(Boolean));
  const runs = platform.list('workflowRuns').filter(run => run.domainId === domainId && runIds.has(run.id))
    .map(run => ({ id: run.id, name: run.definition.name, status: run.status, decisions: run.decisions.map(d => pick(d, 'at choice targetStepId')) }));
  return { id: root.id, currentId: current?.id ?? null, domainId, objective: root.objective,
    historyConflict: history.historyConflict, runs,
    direction: current && (current.planContext?.direction || current.implementationGoal || current.feedback || current.objective),
    changeCount: current?.planApproval ? progress?.total : undefined, verifiedCount: progress?.verifiedCount, deliveryReason: progress?.reason,
    publications: publications.map(p => pick(p, 'id state verifiedAt url')),
    records: rows.map(c => ({ ...pick(c, 'id title createdAt updatedAt revision feedback workflowId'),
      recoveryOf: family.has(c.recoveryOf) ? c.recoveryOf : undefined,
      parentId: family.has(c.deliveryPart?.parentId) ? c.deliveryPart.parentId : undefined,
      question: pendingQuestion(c), status: pendingQuestion(c) ? 'waiting_answer' : needsOutcomeReview(c) ? 'outcome_review' : c.status, decision: c.decision?.choice,
      change: c.deliveryPart?.index, release: c.release?.state, pr: c.release?.pr?.number,
      verified: c.deliveryPart ? verified.has(c.id) : undefined,
      superseded: current && (continued.has(c.id) || Boolean(c.deliveryPart && c.deliveryPart.parentId !== current.id)) })),
    events: timeline.slice(0, 50), next: timeline.length > 50 ? timeline[49].sequence : null };
}
