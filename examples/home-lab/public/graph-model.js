// A read-only projection of the same workspace snapshot used for review.
// Only host-recorded links connect records. Titles, prompts and model output never do.
const domain = item => item.domainId ?? item.projectId;
const index = rows => new Map(rows.map(row => [row.id, row]));
const ref = (kind, id) => '#' + kind + '/' + encodeURIComponent(id);
const nice = value => String(value || 'unknown').replaceAll('_', ' ').replace(/^./, c => c.toUpperCase());
const status = (tone, label, detail) => ({ tone, label, detail });
const done = (label, detail) => status('done', label, detail);
const wait = detail => status('waiting', 'Waiting', detail);
const block = detail => status('blocked', 'Blocked', detail);
const review = detail => status('review', 'Needs review', detail);
const active = ['queued', 'preparing', 'running', 'validating'];
const attention = ['failed', 'blocked', 'rework', 'canceled', 'interrupted', 'rejected', 'expired', 'reconciliation_required'];

function queueState(c) {
  return c.queue?.blocked ? status('blocked', 'Queue blocked', c.queue.message)
    : status('active', 'Queued', c.queue?.message || 'Waiting for an available worker.');
}

function caseState(c, needsMerge, proof) {
  if (needsMerge && c.release?.state === 'merged') {
    if (!proof?.verified || proof.id !== c.id) return status('blocked', 'Merge reported · needs verification',
      proof?.reason || 'Inspect the merge receipt before counting this change.');
    return done('Merged', proof.syncPending ? 'Verified on main. Check local repository synchronization separately.' : 'Verified on main.');
  }
  if (c.status === 'queued') return queueState(c);
  const failed = c.evidence?.checks?.find(check => check.independent && check.status === 'fail');
  const release = c.release;
  if (c.reconciliation?.state === 'reconciliation_required') return block('Inspect repository synchronization after the merge.');
  if (release) {
    const { state, reason, pr } = release;
    if (state === 'merged') {
      return done('Merged', 'GitHub confirmed the merge into ' + (release.baseBranch || 'main') + '.');
    }
    if (['closed', 'paused', 'blocked', 'reconciliation_required'].includes(state)) {
      return status('blocked', nice(state), reason || 'Inspect the release before continuing.');
    }
    const label = { waiting_ci: 'Waiting for CI', waiting_review: 'PR review', ready: 'Ready to merge',
      merging: 'Merging', preparing: 'Preparing PR', publishing: 'Opening PR' }[state] || nice(state);
    return status(state === 'waiting_review' || (state === 'ready' && !release.autoMerge) ? 'review' : 'active',
      label, reason || (pr ? 'Waiting for GitHub to confirm the merge.' : 'Waiting for a confirmed pull request.'));
  }
  if (c.application?.state === 'reconciliation_required') return block('Inspect the local application before proceeding.');
  if (failed) {
    const report = (c.summary || '').match(/^\s*WORKCHOIR_BLOCKED\b[\s:—-]*([^\n]+)/im);
    return block(report?.[1]?.trim().slice(0, 360) || failed.detail || failed.name);
  }
  if (c.scopeReview?.action === 'revise') return status('blocked', 'Plan revision needed',
    c.scopeReview.reason + ' Rerun research and design before implementing.');
  if (c.status === 'waiting_answer') return status('review', 'Needs your answer', c.question?.slice(0, 360) || 'Open the change to answer the Developer.');
  if (c.canRecheck) return status('blocked', 'Patch too large', 'Open the change and choose Recheck saved work to inspect the patch without rerunning the worker.');
  if (attention.includes(c.status)) return status('blocked', nice(c.status), c.error || 'Inspect the Case before continuing.');
  if (c.status === 'review_ready') return review('Inspect the prepared change and its checks before accepting it.');
  if (c.status === 'accepted') {
    if (needsMerge) return status('review', 'PR required', 'The patch was accepted. Authorize a pull request and wait for its merge.');
    return done(c.application?.state === 'applied' ? 'Applied' : 'Accepted', 'The prepared work was accepted.');
  }
  if (active.includes(c.status)) return status('active', nice(c.status), 'The worker is ' + c.status + '.');
  return block('The worker status could not be verified.');
}

function changeGates(c, state, merged) {
  const accepted = c?.status === 'accepted';
  const opened = Boolean(c?.release?.pr?.number);
  const prepared = accepted || (c?.status === 'review_ready' && state.tone !== 'blocked');
  const current = !prepared ? 0 : !accepted ? 1 : !opened ? 2 : 3;
  return ['Prepare patch', 'Review patch', 'Open PR', 'CI and merge'].map((title, i) => ({
    title, tone: merged || i < current ? 'done' : i === current ? state.tone : 'waiting'
  }));
}

function caseNode(c, history, needsMerge, proof) {
  const release = c.release;
  const checks = c.evidence?.checks || [];
  const facts = [];
  const fileCount = c.evidence?.fileCount ?? c.evidence?.files?.length;
  if (fileCount != null) facts.push(fileCount + ' files');
  for (const [result, label] of [['pass', 'passed'], ['fail', 'failed'], ['unverified', 'unverified']]) {
    const total = checks.filter(check => check.status === result).length;
    if (total) facts.push(total + ' ' + label);
  }
  if (release?.pr?.number) facts.push('PR #' + release.pr.number);
  for (const check of release?.observation?.checks || []) facts.push(check.name + ' · ' + nice(check.conclusion || check.status || check.state));
  for (const missing of release?.observation?.missingChecks || []) facts.push(missing + ' · Not reported');
  return { ...caseState(c, needsMerge, proof), pr: release?.pr?.number, href: ref('case', c.id), at: c.updatedAt, facts, worker: c.executor,
    attempts: history.map(item => ({ href: ref('case', item.id), at: item.updatedAt, label: caseState(item, needsMerge, proof).label })) };
}

function summarize(graph, fallback) {
  const { nodes } = graph;
  const current = ['blocked', 'review', 'active', 'waiting'].map(t => nodes.find(n => n.tone === t)).find(Boolean);
  graph.focus = current || nodes.at(-1);
  graph.overall = current ? status(current.tone, current.label === 'Needs your answer' ? current.label : {
    blocked: 'Blocked', review: 'Needs review', active: 'In progress', waiting: 'Waiting'
  }[current.tone], current.detail) : fallback;
  if (!graph.progress) graph.progress = nodes.filter(n => n.tone === 'done').length + ' of ' + nodes.length + ' steps complete';
  return graph;
}

function appendQuestion(graph, question, key, links) {
  const request = links.requests.get(question.id);
  const run = links.runs.get(request?.runId);
  const route = links.routes.get(run?.id);
  const ready = run?.status === 'accepted' && route?.caseId;
  const state = request?.status === 'blocked' || route?.status === 'blocked' ? block(request.message || route.message)
    : !run ? status('active', 'Routing to Designer', question.designQuestion)
    : run.status === 'accepted' && !ready && !route ? review('Design accepted separately. Open the response to start Developer planning.')
    : done('Requested', question.designQuestion);
  graph.nodes.push({ key: 'question/' + question.id, after: [key], role: 'Developer', title: 'Design question',
    href: ref('case', question.id), ...state });
  if (run) appendRun(graph, run, graph.nodes.at(-1).key, links.agents);
}

function phasedGraph(graph, plan, cases, history, links) {
  const { nodes } = graph;
  const changes = plan.design?.changes || [];
  const push = (key, role, title, state, extra = {}) => nodes.push({
    key, role, title, after: nodes.length ? [nodes.at(-1).key] : [], href: ref('case', plan.id), ...state, ...extra
  });
  const first = history[0];
  const brief = cases.get(first.briefFrom);
  const original = brief && !brief.deliveryMode ? brief : first;
  const files = plan.contextBundle?.files || [];
  const prior = history.map(c => ({ href: ref('case', c.id), at: c.createdAt,
    label: c === plan ? 'Current' : nice(c.status) }));
  push('brief', plan.designSource ? 'Developer' : 'Start', plan.designSource?.direction || (original.issue?.number ? 'Issue #' + original.issue.number : 'Work brief'),
    done('Received', plan.planContext?.direction || plan.implementationGoal || plan.objective), { href: ref('case', original.id), at: original.createdAt,
      facts: files.map(f => f.path), attempts: prior });
  if (plan.designQuestion && plan.status === 'waiting_answer') {
    appendQuestion(graph, plan, 'brief', links);
    return summarize(graph, status('active', 'Resuming', 'Waiting for the revised plan.'));
  }
  const planning = plan.status === 'queued' ? queueState(plan) : attention.includes(plan.status) ? status('blocked', nice(plan.status), plan.error || 'Inspect the plan.')
    : status('active', nice(plan.status), 'Read-only planning is in progress.');
  push('research', 'Research', 'Source review', plan.research
    ? done('Completed', (plan.research.sourceCount ?? plan.research.sources.length) + ' repository files cited. See the research findings for the evidence.')
    : planning, { worker: plan.executor });
  push('design', 'Design', 'Change plan', plan.design
    ? done('Completed', changes.length + ' proposed changes with file boundaries and validation criteria.')
    : plan.research ? planning : wait('Research must finish first.'), { worker: plan.executor });
  push('approval', 'Owner', 'Plan approval', plan.planApproval
    ? done('Approved', 'The owner authorized sequential preparation. Each patch and PR still needs its own review.')
    : plan.status === 'design_review' ? review('Review the design and approve the sequence before implementation begins.')
      : wait('A validated design is required.'), { at: plan.planApproval?.at });
  const parts = [...cases.values()].filter(item => item.deliveryPart?.parentId === plan.id);
  const merged = plan.delivery?.verifiedCount ?? 0;
  for (const [i, change] of changes.entries()) {
    const candidates = parts.filter(item => item.deliveryPart.index === i && !item.continuedBy);
    const proof = plan.delivery?.changes[i];
    const child = candidates[0];
    const gate = !plan.planApproval ? 'Waiting for plan approval.' : i > merged
      ? 'Waiting for change ' + i + ' to merge into main.' : 'Waiting for the next worker session.';
    let state = wait(gate);
    if (child) {
      const versions = predecessors(child, cases);
      state = candidates.length === 1 && child.deliveryPart.planDigest === plan.planDigest
        ? caseNode(child, versions, true, proof) : block('The child records do not match one approved change. Inspect the plan.');
      if (proof?.reason && !proof.reported) state = { ...state, ...block(proof.reason) };
      if (proof?.syncPending && state.facts) state.facts.push('Local sync needs attention');
    }
    if (!child && i === merged && plan.delivery?.reason) state = block(plan.delivery.reason);
    else if (!child && i === merged && plan.status === 'implementing') state = status('active', 'Starting', gate);
    const question = child?.designQuestion && child.status === 'waiting_answer' && state.tone === 'review';
    if (question) state = { ...state, ...wait('The Designer needs to clarify this change.') };
    push('change-' + i, 'Change ' + (i + 1), change.title, state, {
      change, number: i + 1, planned: !child, gates: changeGates(child, state, proof?.verified && proof.id === child?.id)
    });
    if (question) appendQuestion(graph, child, 'change-' + i, links);
  }
  if (plan.delivery?.finalMerge && (plan.status === 'outcome_review' || plan.outcomeReview)) {
    push('outcome', 'Owner', 'Verify the requested outcome', plan.outcomeReview
      ? done('Verified', 'The owner recorded the observed result and evidence.')
      : review('Check the working result against the goal. Record evidence or describe the missing behavior.'));
  }
  if (changes.length) graph.progress = merged + ' of ' + changes.length + ' merged';
  summarize(graph, plan.status === 'delivered'
    ? done(plan.outcomeReview ? 'Verified' : 'Merged', plan.outcomeReview ? 'The owner verified the outcome.' : 'All PRs merged. Check the requested outcome.')
    : status('active', 'Confirming', 'Waiting for the parent plan to confirm delivery.'));
  if (['delivered', 'outcome_review'].includes(plan.status) && merged !== changes.length) graph.overall = block('The recorded merges do not account for all planned changes.');
  if (plan.status === 'delivery_paused') graph.overall = status('blocked', 'Paused', plan.error || 'Future changes are paused. Check the current change before resuming.');
  return graph;
}

function predecessors(record, cases) {
  const result = [], seen = new Set();
  while (record && !record.historyConflict && !seen.has(record.id)) {
    seen.add(record.id);
    result.unshift(record);
    const previous = cases.get(record.recoveryOf);
    record = previous?.continuedBy === record.id ? previous : null;
  }
  return result;
}

function latest(record, cases) {
  const seen = new Set();
  while (record?.continuedBy) {
    if (record.historyConflict || seen.has(record.id)) return null;
    seen.add(record.id);
    const next = cases.get(record.continuedBy);
    if (next?.recoveryOf !== record.id) {
      const parent = cases.get(record.deliveryPart?.parentId);
      if (!next || next.deliveryMode !== 'phased' || next.revisesChange !== record.id ||
          !parent || next.recoveryOf !== parent.id || parent.continuedBy !== next.id ||
          record.deliveryPart.planDigest !== parent.planDigest) return null;
    }
    record = next;
  }
  return record?.historyConflict ? null : record;
}

function stepState(run, i, result) {
  if (i < run.stepIndex) return result ? done(nice(result.output.status), result.output.summary || 'Output recorded.') : block('The handoff is missing.');
  if (i > run.stepIndex) return wait('The previous handoff must finish first.');
  if (run.status === 'waiting_answer') return status('review', 'Needs answer',
    result?.output?.openQuestions?.find(q => q.blocking)?.question || 'Answer the worker’s question to continue.');
  if (run.status === 'waiting_review') {
    const final = run.results?.at(-1)?.output;
    return review(final?.openQuestions?.[0]?.question || (final?.artifacts?.length
      ? 'Open the files in the final handoff and record your decision.'
      : 'Review the written result and record your decision.'));
  }
  if (run.status === 'accepted') return done('Accepted', 'The owner accepted this workflow output.');
  if (run.status === 'no_change') return done('No change', 'This worker reported no change. Remaining steps were skipped.');
  if (attention.includes(run.status)) return status('blocked', nice(run.status), run.error?.message || run.error || run.blockedReason || 'Inspect the workflow run.');
  return status('active', nice(run.status), 'Waiting for the worker’s next handoff.');
}

function appendRun(graph, run, start, agents) {
  let parent = start;
  const href = ref('run', run.id);
  for (const [i, step] of (run.definition?.steps || []).entries()) {
    if (i > run.stepIndex && ['no_change', 'rejected'].includes(run.status)) break;
    const attempts = (run.attempts || []).filter(a => a.stepId === step.id);
    const results = (run.results || []).filter(r => r.stepId === step.id);
    const result = results.at(-1);
    const owner = step.kind === 'owner-review';
    const worker = owner ? 'Owner' : agents.get(attempts.at(-1)?.agentId || step.agentId)?.name || 'Agent';
    const node = { key: run.id + '/' + step.id, after: [parent], role: worker, title: step.name, href, worker,
      ...stepState(run, i, result), at: owner ? run.decisions?.at(-1)?.at : attempts.at(-1)?.completedAt || attempts.at(-1)?.startedAt,
      planned: i > run.stepIndex,
      attempts: owner ? run.decisions?.map(d => ({ label: nice(d.choice), at: d.at, href }))
        : attempts.map(a => ({ label: nice(a.status), at: a.startedAt, href, id: a.id })),
      facts: i <= run.stepIndex && result?.output?.artifacts?.length ? [result.output.artifacts.length + ' artifacts'] : [] };
    graph.nodes.push(node);
    parent = node.key;
  }
  return parent;
}

function appendCase(graph, c, cases, parent, publication, runs, agents) {
  const versions = predecessors(c, cases);
  const title = c.title || 'Developer work';
  const step = { key: c.id, role: c.workflowId === 'development' ? 'Developer' : nice(c.workflowId), title,
    after: [parent], ...caseNode(c, versions, false) };
  graph.nodes.push(step);
  if (!c.article) return;
  const receipt = publication.get(c.id);
  const published = receipt?.state === 'published';
  const page = { key: 'page/' + c.id, after: [step.key], role: 'Publication', title: 'Verify article', href: step.href,
    at: receipt?.verifiedAt || receipt?.checkedAt, ...(published ? done('Verified', 'The reviewed article was verified live.')
      : receipt?.code && receipt.code !== 'awaiting_publication' ? block(receipt.cause || nice(receipt.state))
        : wait(c.status === 'accepted' ? 'Waiting for the reviewed page to go live and match the accepted article.' : 'The patch needs owner review first.')) };
  graph.nodes.push(page);
  const follow = published && runs.get(receipt.socialRunId);
  if (follow && follow.input?.developerCaseId === c.id && !graph.nodes.some(n => n.href === ref('run', follow.id))) {
    appendRun(graph, follow, page.key, agents);
  } else {
    graph.nodes.push({ key: 'social/' + c.id, role: 'Distribution', title: 'Social drafts', after: [page.key], planned: true,
      ...(published ? block('No matching social workflow was found.') : wait('Drafting starts after publication is verified.')) });
  }
}

export function workGraph(state, kind, id) {
  const graph = buildGraph(state,kind,id);
  if (!graph || !state.outcomeChecks?.length) return graph;
  const checks = state.outcomeChecks.filter(c => c.caseId && c.domainId === graph.domainId && c.required &&
    (graph.href === ref('case',c.caseId) || graph.nodes.some(n => n.href === ref('case',c.caseId))));
  if (checks.length) {
    for (const c of checks) {
      const href = ref('case', c.caseId);
      const parent = graph.nodes.findLast(n => n.href === href && n.role !== 'Verification');
      const verdict = c.status === 'match' ? done('Match', c.reason) : c.status === 'mismatch' ? block(c.reason) : review(c.reason);
      graph.nodes.push({ key:'check/' + c.id, role:'Verification', title:c.title, href, at:c.observedAt, after:parent ? [parent.key] : [], ...verdict });
    }
    const passed = checks.filter(c => c.status === 'match').length;
    graph.progress += ' · ' + passed + ' of ' + checks.length + ' checks match';
    const gap = graph.nodes.find(n => n.role === 'Verification' && n.tone !== 'done');
    if (gap && graph.overall.tone === 'done') {
      graph.focus = gap;
      graph.overall = status(gap.tone, 'Verification required', gap.detail);
    }
  }
  return graph;
}

function buildGraph(state, kind, id) {
  const rows = kind === 'run' ? state.workflowRuns : state.cases;
  const selected = rows?.find(item => item.id === id);
  if (!selected || !domain(selected)) return null;
  const scope = list => (list || []).filter(item => domain(item) === domain(selected));
  const cases = index(scope(state.cases));
  const runs = index(scope(state.workflowRuns));
  const agents = index(scope(state.agents));
  const publications = index(scope(state.publications));
  const links = { agents, runs, routes: index(scope(state.designRoutes)),
    requests: new Map(scope(state.designRequests).map(item => [item.caseId, item])) };
  const origin = kind === 'run' && ([...cases.values()].find(item => !item.deliveryPart && item.designSource?.runId === id)
    || cases.get([...links.requests.values()].find(item => item.runId === id)?.caseId));
  let c = latest(kind === 'case' ? selected : origin, cases);
  if (kind === 'case' && !c) return null;
  if (c?.deliveryPart) {
    const parent = cases.get(c.deliveryPart.parentId);
    if (!parent || parent.planDigest !== c.deliveryPart.planDigest) return null;
    c = latest(parent, cases);
    if (!c) return null;
  }
  if (c && !c.deliveryMode && !c.article && !c.workflowRunId) {
    const derived = [...cases.values()].filter(item => item.briefFrom === c.id && item.deliveryMode === 'phased' && !item.historyConflict);
    if (derived.length === 1) c = latest(derived[0], cases) || c;
  }
  const history = c?.deliveryMode === 'phased' ? predecessors(c, cases) : [];
  const firstDesign = history.find(item => item.designSource)?.designSource;
  let run = runs.get(firstDesign?.runId || (kind === 'run' && !c ? id : c?.article?.runId || c?.workflowRunId));
  // A social workflow's input alone is never evidence of a parent.
  if (run) {
    const source = [...publications.values()].filter(receipt => receipt.state === 'published' &&
      receipt.socialRunId === run.id && run.input?.developerCaseId === receipt.id);
    if (source.length === 1) run = runs.get(cases.get(source[0].id)?.article?.runId) || run;
  }
  const root = run || c;
  const graph = { title: root.title || root.definition?.name || 'Work graph', domainId: domain(root), nodes: [],
    href: ref(run ? 'run' : 'case', root.id), source: ref(kind, id), view: '#graph/' + kind + '/' + encodeURIComponent(id) };
  if (!run && c?.deliveryMode === 'phased') return phasedGraph(graph, c, cases, history, links);
  const start = { key: 'start', role: 'Start', href: graph.href, after: [], at: root.createdAt,
    title: run?.scheduledOccurrence ? 'Scheduled run' : run ? 'Workflow request' : c.issue?.number ? 'Issue #' + c.issue.number : 'Work brief',
    ...done('Received', run?.definition?.objective || c?.implementationGoal || c?.objective || graph.title) };
  graph.nodes.push(start);
  if (run) {
    const tail = appendRun(graph, run, start.key, agents);
    if (history.length) {
      const shown = new Set([run.id]);
      for (const { designSource } of history) {
        if (!designSource || shown.has(designSource.runId)) continue;
        const prior = cases.get(designSource.requestCaseId);
        if (prior?.designQuestion && links.requests.get(prior.id)?.runId === designSource.runId) {
          appendQuestion(graph, prior, graph.nodes.at(-1).key, links);
          shown.add(designSource.runId);
        }
      }
      return phasedGraph(graph, c, cases, history, links);
    }
    for (const item of cases.values()) {
      if (item.historyConflict || item.continuedBy || (item.article?.runId !== run.id && item.workflowRunId !== run.id)) continue;
      const source = item.sourceAttemptId && run.attempts?.find(attempt => attempt.id === item.sourceAttemptId);
      const parent = source && graph.nodes.find(n => n.key === run.id + '/' + source.stepId);
      if (parent && parent.attempts.at(-1)?.id !== source.id) {
        const previous = parent.attempts.find(a => a.id === source.id);
        if (previous) previous.href = ref('case', item.id);
        continue;
      }
      appendCase(graph, item, cases, parent?.key || tail, publications, runs, agents);
    }
  } else if (c.designQuestion && c.status === 'waiting_answer') {
    appendQuestion(graph, c, start.key, links);
    return summarize(graph, status('active', 'Resuming', 'Waiting for the revised plan.'));
  } else appendCase(graph, c, cases, start.key, publications, runs, agents);
  return summarize(graph, done(run?.status === 'no_change' ? 'No change' : 'Complete', 'All recorded steps have finished.'));
}

// A graph has one canonical root, even when the most recent event is on a child.
export function graphIndex(state, project = '') {
  const groups = new Map();
  for (const [kind, rows] of [['run', state.workflowRuns], ['case', state.cases]]) {
    for (const item of rows || []) {
      if (item.archive?.archived || item.continuedBy || (project && domain(item) !== project)) continue;
      const graph = workGraph(state, kind, item.id);
      if (!graph) continue;
      const previous = groups.get(graph.href);
      const updated = Math.max(previous?.updated || 0, Date.parse(item.updatedAt || item.createdAt) || 0);
      if (!previous || graph.href === graph.source) groups.set(graph.href, { ...graph, updated });
      else previous.updated = updated;
    }
  }
  return [...groups.values()].sort((a, b) => b.updated - a.updated);
}
