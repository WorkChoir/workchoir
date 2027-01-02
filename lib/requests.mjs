import { AppError } from './store.mjs';

export function conversationLink(service, domainId, ref) {
  if (ref === undefined) return {};
  const thread = service.view(domainId, ref?.id);
  const last = thread.turns.at(-1);
  if (!last?.answer || last.intent === 'answer' || thread.changed || thread.revision !== ref.revision || thread.runId) {
    throw new AppError(409, 'changed_brief', 'Review the current plan in Ask before opening Developer work.');
  }
  return { conversation: { id: thread.id, revision: thread.revision } };
}

const needs = (reason, nextAction, owner = 'Owner') => ({ group: 'needs-me', owner, reason, nextAction });
const waiting = (reason, nextAction, owner) => ({ group: 'waiting', owner, reason, nextAction });
const working = (reason, owner) => ({ group: 'working', owner, reason, nextAction: 'Follow progress' });
const verified = reason => ({ group: 'verified', owner: 'Owner', reason, nextAction: 'Inspect evidence' });
function caseState(c) {
  if (c.historyConflict) return needs('Competing continuations', 'Inspect history before choosing a repair');
  if (c.continuedBy) return null;
  if (c.release && ['blocked','reconciliation_required','paused'].includes(c.release.state))
    return needs(c.release.reason || 'A push or release needs inspection', 'Check the existing release before retrying');
  if (c.release && ['waiting_ci','waiting_review','merging','ready','publishing','preparing'].includes(c.release.state))
    return waiting('Release in progress · ' + c.release.state.replaceAll('_',' '), 'Inspect existing PR', 'GitHub');
  if (c.delivery?.reason) return needs(c.delivery.reason, 'Inspect merge evidence');
  if (c.status === 'delivered') {
    if (c.delivery?.finalMerge && c.delivery.finalMerge === c.outcomeReview?.merge) return verified('Final merge and result reviewed');
    return needs('The reviewed merge could not be verified.', 'Inspect merge evidence and review the result');
  }
  if (c.status === 'queued') return waiting(c.queue?.message || 'Preparation is queued', 'Check worker capacity', 'Coordinator');
  if (['implementing','preparing','running','validating'].includes(c.status)) return working('Preparing the next result', 'Developer');
  if (c.status === 'outcome_review') return needs('Merged changes await a behavior check', 'Verify the outcome');
  if (c.status === 'accepted' && c.release?.state === 'merged') return c.deliveryPart ? null : needs('Merge recorded. Verify the actual result.', 'Check the release');
  if (['failed','interrupted','delivery_paused','rework'].includes(c.status)) return needs(c.error || 'Preparation needs attention', 'Inspect recovery options');
  if (['review_ready','design_review','waiting_answer','accepted'].includes(c.status))
    return needs(c.question?.message || (c.status === 'accepted' ? 'Preparation accepted. Delivery is separate.' : 'A decision is ready'), c.status === 'accepted' ? 'Inspect delivery' : 'Review the work');
  return null;
}

function chatState(t, pending, agent) {
  const turn = t.turns.at(-1);
  if (!turn || t.runId) return null;
  if (t.resolvedAt) return verified('Owner accepted the answer');
  if (turn.state === 'queued') return waiting('Question saved. It has not been sent yet.', 'Check capacity or cancel', 'Coordinator');
  if (turn.error || !turn.answer && !pending) return turn.state === 'cancelled' ? null :
    needs(turn.error || 'No reply was recorded. The call may have started.', 'Inspect the message before retrying');
  if (!turn.answer) return working('Waiting for a reply', agent);
  if (turn.direction) return needs(turn.direction.reason, 'Review the revised agreement');
  if (t.workflowId) return needs('Draft saved. No run started.', 'Review or reuse draft');
  return needs(turn.intent === 'answer' ? 'Answer ready' : 'Review the proposed next step', 'Open conversation');
}

function runState(run) {
  if (run.status === 'reconciliation_required') return needs('Worker shutdown is unconfirmed', 'Inspect the existing attempt before retrying');
  if (run.status === 'queued') return waiting('Workflow queued', 'Check the coordinator', 'Coordinator');
  if (['running','executing'].includes(run.status)) return working('Workflow running', 'Assigned Agent');
  if (['waiting_review','waiting_answer','blocked','failed','interrupted'].includes(run.status))
    return needs('Workflow · ' + run.status.replaceAll('_',' '), run.status === 'waiting_review' ? 'Review output' : 'Inspect the blocker');
  return null;
}

// Links carry identity and labels only. The destination reloads the record
// under its own access rules. Relations never merge approvals or prompts.
export function requestIndex(snapshot, { store, planning, conversations }) {
  const rows = new Map(), neighbors = new Map(), edges = [];
  const key = (kind,id) => kind + ':' + id;
  const handoffs = new Set();
  const ids = new Set(snapshot.domains.map(d => d.id));
  const names = new Map(snapshot.agents.map(agent => [agent.domainId + ':' + agent.id, agent.name]));
  const checks = new Map();
  for (const check of snapshot.outcomeChecks || []) {
    const k = key(check.caseId ? 'case' : 'outcome', check.caseId || check.outcomeId);
    if (!checks.has(k)) checks.set(k, []);
    checks.get(k).push(check);
  }
  // Use only current child attempts. A later rollback must reopen the parent
  // review even if the historical decision remains on the original record.
  const cases = new Map(snapshot.cases.map(c => [c.id,c]));
  const children = new Map();
  for (const c of snapshot.cases) {
    if (!c.deliveryPart || c.continuedBy || c.historyConflict) continue;
    const parent = cases.get(c.deliveryPart.parentId);
    if (!parent || parent.projectId !== c.projectId || !parent.planDigest || parent.planDigest !== c.deliveryPart.planDigest) continue;
    if (!children.has(parent.id)) children.set(parent.id,[]);
    children.get(parent.id).push(c.id);
  }
  function evidenceFor(id, domainId) {
    let c = cases.get(id);
    const visited = new Set();
    while (c?.continuedBy && c.projectId === domainId && !visited.has(c.id)) {
      visited.add(c.id);
      c = cases.get(c.continuedBy);
    }
    if (!c || c.projectId !== domainId || c.continuedBy || c.historyConflict) return [];
    return [c.id, ...children.get(c.id) || []].flatMap(ref => checks.get(key('case',ref)) || []);
  }
  function add(kind, item, domainId, title, href, state, links = []) {
    if (!ids.has(domainId)) return;
    const k = key(kind, item.id);
    const observations = kind === 'case' ? evidenceFor(item.id,domainId) : checks.get(k) || [];
    const linked = kind === 'outcome' ? item.stages.filter(s => s.status !== 'skipped')
      .flatMap(s => s.caseIds.flatMap(id => evidenceFor(id,domainId))) : [];
    const relevant = [...observations,...linked].filter(t => t.domainId === domainId && t.required);
    const open = relevant.find(t => t.status !== 'match' && !item.stages?.some(s => s.id === t.stageId && s.status === 'skipped'));
    if (open && !item.historyConflict && !item.continuedBy && (!state || state.group === 'verified' || item.status === 'accepted' || kind === 'outcome' || item.status === 'outcome_review')) {
      state = needs(open.title + ' · ' + open.status, open.nextAction || 'Check evidence');
    } else if (relevant.length && kind === 'case' && item.status === 'accepted' && !item.deliveryPart && !item.continuedBy &&
        !item.historyConflict && !item.delivery?.reason && (!item.release || item.release.state === 'merged')) {
      state = verified('Required observations match. Patch approval is separate.');
    }
    const updatedAt = relevant.map(c => c.updatedAt).concat(item.updatedAt).filter(Boolean).sort().at(-1);
    const decision = item.decisions?.at(-1)?.choice ?? (item.outcomeReview ? 'Outcome reviewed' :
      item.decision?.choice ?? (item.planApproval ? 'Plan approved' : item.resolvedAt ? 'Answer accepted' : undefined));
    rows.set(k, { id: item.id, kind, domainId, title, href, revision: item.revision, updatedAt, decision,
      nextCheckAt: item.nextCheckAt || item.release?.nextPollAt || null,
      visible: Boolean(state && (!item.archive?.archived || open)),
      ...state, links: [{ label: title, href }, ...links] });
    neighbors.set(k, new Set());
    return (kind, id) => { if (id) edges.push([k,key(kind,id)]); };
  }
  // Project only the last turn. Raw answers, observations and Guide excerpts
  // must never become part of the workspace index.
  const chats = store.db.prepare(`SELECT id, payload ->> '$.domainId' domainId, payload ->> '$.title' title,
    payload ->> '$.from.id' source, payload ->> '$.caseId' caseId, payload ->> '$.agentId' agentId,
    payload ->> '$.runId' runId, payload ->> '$.workflowId' workflowId, payload ->> '$.resolvedAt' resolvedAt,
    payload ->> '$.revision' revision, payload ->> '$.updatedAt' updatedAt, payload ->> '$.turns[#-1].intent' intent,
    payload ->> '$.turns[#-1].state' state, payload ->> '$.turns[#-1].error' error,
    json_type(payload,'$.turns[#-1].answer') = 'object' answer,
    payload ->> '$.turns[#-1].direction.reason' direction FROM platform_records WHERE type='conversations'`).all();
  for (const t of chats) {
    const agent = names.get(t.domainId + ':' + t.agentId) || (t.agentId === 'local' ? 'Local outline' : 'Domain advisor');
    const state = chatState({ ...t, turns: [{ ...t, direction: t.direction && {reason:t.direction} }] }, conversations.pending.has(t.id), agent);
    const link = add('conversation', t, t.domainId, t.title, '#ask/' + t.domainId + '/' + encodeURIComponent(t.id), state);
    if (!link) continue;
    if (t.source) handoffs.add(t.id);
    Object.assign(rows.get(key('conversation', t.id)), { intent:t.intent || 'plan', agent });
    link('conversation', t.source);
    link('run', t.runId);
    link('case', t.caseId);
  }
  for (const c of snapshot.cases) {
    const link = add('case', c, c.projectId, c.title, '#case/' + encodeURIComponent(c.id), caseState(c),
      [{ label:'Graph', href:'#graph/case/' + encodeURIComponent(c.id) }]);
    if (!link || c.historyConflict) continue;
    link('conversation', c.conversation?.id);
    link('case', c.deliveryPart?.parentId);
    link('case', c.continuedBy);
    link('case', c.recoveryOf);
    link('case', c.briefFrom);
    for (const id of [c.workflowRunId, c.article?.runId, c.designSource?.runId]) link('run', id);
  }
  for (const run of snapshot.workflowRuns) {
    const link = add('run', run, run.domainId, run.definition?.name || 'Workflow', '#run/' + encodeURIComponent(run.id), runState(run));
    link?.('case', run.input?.developerCaseId);
  }
  for (const o of store.list('outcomes')) {
    if (!ids.has(o.domainId)) continue;
    try { planning.idea(o.domainId, o.ideaId); } catch { continue; }
    const stage = o.stages.find(s => ['review','choice','blocked'].includes(s.status)) || o.stages.find(s => s.status === 'active');
    const spec = o.definition.stages.find(s => s.id === stage?.id);
    const decision = o.status === 'completed' ? verified('Owner confirmed the outcome') :
      needs(stage?.reason || spec?.name || 'All milestones are ready for review', stage ? 'Review milestone' : 'Verify the outcome', o.owner);
    const link = add('outcome', o, o.domainId, o.title, '#backlog/' + o.domainId + '/' + encodeURIComponent(o.id), decision);
    for (const s of o.stages) {
      for (const id of s.caseIds) link?.('case', id);
      for (const r of s.runs) link?.('run', r.runId);
    }
  }
  for (const [a,b] of edges) {
    if (!rows.has(a) || rows.get(a).domainId !== rows.get(b)?.domainId || a === b) continue;
    neighbors.get(a).add(b);
    neighbors.get(b).add(a);
  }
  const seen = new Set();
  for (const id of rows.keys()) {
    if (seen.has(id)) continue;
    const family = new Set([id]);
    for (const k of family) {
      seen.add(k);
      for (const n of neighbors.get(k)) family.add(n);
    }
    const records = [...family].map(k => rows.get(k)).sort((a,b) => String(a.updatedAt).localeCompare(String(b.updatedAt)));
    const origin = records.find(r => r.kind === 'conversation' && !handoffs.has(r.id)) || records[0];
    const decided = records.findLast(r => r.decision);
    // Keep direct links even in very large histories, plus origin and latest.
    for (const k of family) {
      const row = rows.get(k);
      row.origin = { href:origin.href, title:origin.title };
      if (decided) row.recentDecision = { href:decided.href, choice:decided.decision };
      const links = new Set([origin, records[0], ...[...neighbors.get(k)].map(n => rows.get(n)), ...records.slice(-10)]);
      for (const r of links) if (r !== row) row.links.push({ label:r.title, href:r.href });
      row.latest = records.at(-1).title;
    }
  }
  return [...rows.values()].sort((a,b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}
