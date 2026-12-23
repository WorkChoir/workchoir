import { randomUUID } from 'node:crypto';
import { AppError, digest } from './store.mjs';
import { pendingQuestion } from './delivery.mjs';

const domain = row => row.domainId || row.projectId;
const pick = (row, fields) => row && Object.fromEntries(fields.split(' ').map(key => [key, row[key]]));
const columns = 'id domainId projectId workflowId workflowRunId designSource designQuestion repositoryBindingId title executor revision status stage createdAt updatedAt continuedBy recoveryOf revisesChange briefFrom deliveryMode planDigest revisionTarget baseCommit recoveryOptions canRecheck canRetryPublication queue question failureCode';
export function summary(c) {
  return { ...pick(c, columns),
    implementationGoal: c.deliveryPart ? undefined : c.implementationGoal?.slice(0, 360),
    developerModel: c.developerModel,
    objective: c.deliveryPart ? undefined : c.objective?.slice(0, 360), summary: c.summary?.includes('WORKCHOIR_BLOCKED') ? c.summary.slice(0, 400) : undefined, error: c.error?.slice?.(0, 500),
    scopeReview: c.scopeReview, feedback: c.feedback, decision: pick(c.decision, 'note choice'), application: pick(c.application, 'state'), reconciliation: pick(c.reconciliation, 'state'),
    issue: pick(c.issue, 'number title'), article: pick(c.article, 'runId slug url'), planApproval: pick(c.planApproval, 'at'),
    planContext: c.planContext && { direction: c.planContext.direction?.slice(0, 360) },
    design: !c.continuedBy && c.design && { changes: c.design.changes.map(change => pick(change, 'title objective files validation')) },
    research: !c.continuedBy && c.research && { sourceCount: c.research.sources?.length ?? 0 },
    contextBundle: c.contextBundle && { files: c.contextBundle.files.map(f => pick(f, 'path')) },
    deliveryPart: c.deliveryPart && { ...pick(c.deliveryPart, 'parentId index total planDigest'), change: pick(c.deliveryPart.change, 'title') },
    release: c.release && { ...pick(c.release, 'state reason baseBranch autoMerge commitSha mergeSha mergedAt'), pr: pick(c.release.pr, 'number headSha mergeSha'),
      observation: pick(c.release.observation, 'checks missingChecks') },
    evidence: c.evidence && { digest: c.evidence.digest, fileCount: c.evidence.files?.length, checks: c.evidence.checks?.map(check => ({ ...pick(check, 'name independent status'), detail: check.status === 'fail' ? check.detail?.slice(0, 360) : undefined })) }
  };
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
  const links = store.db.prepare(`SELECT id, json_extract(payload,'$.deliveryPart.parentId') AS parent,
    json_extract(payload,'$.recoveryOf') AS previous, json_extract(payload,'$.revisesChange') AS revised
    FROM cases WHERE coalesce(json_extract(payload,'$.domainId'),json_extract(payload,'$.projectId'))=? ORDER BY rowid`).all(domainId);
  const nodes = new Map(links.map(link => [link.id, new Set()]));
  for (const link of links) for (const peer of [link.parent, link.previous, link.revised]) {
    if (nodes.has(peer)) { nodes.get(link.id).add(peer); nodes.get(peer).add(link.id); }
  }
  const family = new Set([id]);
  for (const key of family) for (const peer of nodes.get(key) ?? []) family.add(peer);
  const rows = links.filter(link => family.has(link.id)).map(link => store.get(link.id));
  const roots = rows.filter(c => !c.deliveryPart && !c.recoveryOf);
  const active = rows.filter(c => !c.deliveryPart && !store.successor(c.id));
  if (roots.length !== 1 || active.length !== 1) throw new AppError(409, 'ambiguous_thread', 'The current plan cannot be identified. Inspect the linked work.');
  const current = active[0];
  const timeline = store.db.prepare(`SELECT case_id AS caseId, sequence, at, message FROM events
    WHERE case_id IN (SELECT value FROM json_each(?)) AND sequence < ? ORDER BY sequence DESC LIMIT 51`)
    .all(JSON.stringify([...family]), Number(before) || Number.MAX_SAFE_INTEGER);
  const publications = platform.list('publications').filter(p => p.domainId === domainId && family.has(p.id));
  const runIds = new Set([...rows.flatMap(row => [row.workflowRunId, row.article?.runId, row.designSource?.runId]), ...publications.map(p => p.socialRunId)].filter(Boolean));
  const runs = platform.list('workflowRuns').filter(run => run.domainId === domainId && runIds.has(run.id))
    .map(run => ({ id: run.id, name: run.definition.name, status: run.status, decisions: run.decisions.map(d => pick(d, 'at choice targetStepId')) }));
  return { id: roots[0].id, currentId: current.id, domainId, objective: roots[0].objective,
    direction: current.planContext?.direction || current.implementationGoal || current.feedback || current.objective, runs,
    changeCount: current.planApproval ? current.design?.changes?.length : undefined,
    publications: publications.map(p => pick(p, 'id state verifiedAt url')),
    records: rows.map(c => ({ ...pick(c, 'id title createdAt updatedAt revision feedback recoveryOf workflowId'), parentId: c.deliveryPart?.parentId,
      question: pendingQuestion(c), status: pendingQuestion(c) ? 'waiting_answer' : c.status, decision: c.decision?.choice,
      change: c.deliveryPart?.index, release: c.release?.state, pr: c.release?.pr?.number,
      superseded: Boolean(store.successor(c.id)) || Boolean(c.deliveryPart && c.deliveryPart.parentId !== current.id) })),
    events: timeline.slice(0, 50), next: timeline.length > 50 ? timeline[49].sequence : null };
}
