import { shortText } from './domains.mjs';
import { TERMINAL_RUN_STATES, WORKFLOW_LIMITS, workflowDigest } from './domain-workflows.mjs';
import { check, scoped, unchanged } from './planning-definition.mjs';

const conflict = (condition, message) => check(condition, message, 409, 'planning_blocked');
const finished = stage => stage.status === 'satisfied' || stage.status === 'skipped';
const stageById = (outcome, id) => outcome.stages.find(stage => stage.id === id);
const definitionOf = (outcome, stage) => outcome.definition.stages.find(item => item.id === stage.id);

export function record(item, event, note, extra = {}) {
  item.history.push({ at: new Date().toISOString(), actor: 'local-owner', event, note, ...extra });
}

function freshStage(definition, attempt = 1) {
  return {
    id: definition.id, attempt, status: 'waiting', evidence: [], runs: [], caseIds: [],
    deliverables: definition.deliverables.map(item => ({ ...item, status: 'pending', evidence: [] })),
  };
}

function advance(outcome) {
  for (const stage of outcome.stages.filter(item => item.status === 'waiting')) {
    const spec = definitionOf(outcome, stage);
    if (spec.dependsOn.every(id => finished(stageById(outcome, id)))) stage.status = spec.branch ? 'choice' : 'active';
  }
}

export function startOutcome(idea, lifecycle, owner, automatic) {
  const definition = lifecycle.activeDefinition;
  const outcome = {
    domainId: idea.domainId, ideaId: idea.id, title: idea.title,
    owner: shortText(owner ?? 'Owner', 'Case owner'), lifecycleId: lifecycle.id,
    activeRevisionId: lifecycle.activeRevisionId, version: lifecycle.version, definition,
    selection: { automatic, ideaRevision: idea.revision, evidence: idea.evidence, rule: automatic ? definition.autoSelect : null },
    status: 'active', stages: definition.stages.map(spec => freshStage(spec)), history: [],
  };
  record(outcome, 'selected', automatic ? 'Selected by the approved Lifecycle rule.' : 'Selected by the owner.',
    { actor: automatic ? 'selection-rule' : 'local-owner' });
  advance(outcome);
  return outcome;
}

// Never rewrite a former decision. Its receipt remains in history, but a new
// attempt starts empty and every dependent Stage must be checked again.
export function resetStages(outcome, note, stageId) {
  const changed = new Set(stageId ? [stageId] : outcome.stages.map(stage => stage.id));
  for (let count = 0; count !== changed.size;) {
    count = changed.size;
    for (const spec of outcome.definition.stages) {
      if (spec.dependsOn.some(id => changed.has(id))) changed.add(spec.id);
    }
  }
  outcome.stages = outcome.stages.map(stage => {
    if (!changed.has(stage.id)) return stage;
    const spec = definitionOf(outcome, stage);
    const fresh = freshStage(spec, stage.attempt + 1);
    // Rework of the chosen alternative retains the decision. Rework of
    // its prerequisites invalidates all alternatives and reopens the choice.
    if (spec.branch && stage.id === stageId) fresh.status = 'active';
    return fresh;
  });
  record(outcome, stageId ? 'rework' : 'reassess', note, { stageId, invalidated: [...changed] });
  advance(outcome);
}

export function caseFor(service, domainId, id) {
  let item = service.cases?.get(shortText(id, 'Case ID', 200));
  check(item && item.workflowId === 'development' && (item.domainId ?? item.projectId) === domainId,
    'Developer Case not found.', 404, 'record_not_found');
  const seen = new Set([item.id]);
  for (;;) {
    conflict(!service.cases.links?.(item.id).historyConflict, 'Inspect conflicting Developer attempts before proceeding.');
    const next = service.cases.successor?.(item.id);
    if (!next) return item;
    conflict(!seen.has(next.id) && seen.size < 100 && next.workflowId === 'development' &&
      (next.domainId ?? next.projectId) === domainId && next.projectId === item.projectId &&
      next.repositoryBindingId === item.repositoryBindingId, 'Check the linked attempts before proceeding.');
    seen.add(next.id);
    item = next;
  }
}

function accepted(item) {
  conflict(item.status === 'accepted' && item.decision?.choice === 'accept' && item.evidence?.digest &&
    item.decision.actionDigest === item.evidence.digest,
  'Review the exact linked Developer change before proceeding.');
  return item.evidence.digest;
}

function verifyLinks(service, outcome, stage) {
  const proofs = stage.caseIds.map(id => {
    const item = caseFor(service, outcome.domainId, id);
    return { id, digest: accepted(item), ...(item.id !== id && { attemptId: item.id }) };
  });
  const evidence = [...stage.evidence, ...stage.deliverables.flatMap(item => item.evidence)];
  for (const receipt of evidence.filter(entry => entry.caseId)) {
    conflict(proofs.some(proof => !proof.attemptId && proof.id === receipt.caseId && proof.digest === receipt.digest),
      'The attached result changed. Rework this Stage with the revised evidence.');
  }
  conflict(!stage.proofs || workflowDigest(stage.proofs) === workflowDigest(proofs),
    'The Developer change reviewed for this Stage has changed. Request rework.');
  return proofs;
}

function released(item) {
  return !['applying', 'reconciliation_required'].includes(item.application?.state) &&
    !['synchronizing', 'reconciliation_required'].includes(item.reconciliation?.state) &&
    (!item.release || ['merged', 'closed'].includes(item.release.state));
}

function verifiedSources(service, outcome) {
  const { domainId } = outcome;
  for (const stage of outcome.stages.filter(item => item.status === 'satisfied')) verifyLinks(service, outcome, stage);
  const linked = new Set(outcome.stages.flatMap(stage => stage.caseIds));
  // An older attempt can still have outstanding effects, even when rework
  // has invalidated its use as evidence.
  for (const entry of outcome.history) {
    if (entry.runId) {
      const run = scoped(service.store, domainId, 'workflowRuns', entry.runId);
      const stopped = run.status === 'blocked' && !run.attempts?.some(item => ['claimed', 'executing'].includes(item.status));
      conflict(TERMINAL_RUN_STATES.has(run.status) || stopped, 'Resolve the linked Run before completion.');
    }
    if (!entry.caseId) continue;
    const item = caseFor(service, domainId, entry.caseId);
    conflict(released(item), 'Check the unresolved repository operation before completion.');
    if (!linked.has(entry.caseId) && !(item.article && item.release?.state === 'merged')) continue;
    const change = accepted(item);
    if (item.article) {
      const receipt = service.store.list('publications').find(p => p.id === item.id && p.domainId === domainId);
      conflict(receipt?.state === 'published' && receipt.socialRunId, 'Verify the public article before completion.');
      conflict(!receipt.patchDigest || receipt.patchDigest === change, 'The public article check refers to another patch.');
      const social = scoped(service.store, domainId, 'workflowRuns', receipt.socialRunId);
      conflict(social.input?.developerCaseId === item.id && ['accepted', 'rejected'].includes(social.status),
        'Review both social drafts before completion.');
    }
    linked.delete(item.id);
  }
  conflict(!linked.size, 'The linked evidence is incomplete.');
}

function capture(service, outcome, stage, input, note) {
  const { domainId } = outcome;
  const evidence = { note, at: new Date().toISOString(), kind: 'owner statement' };
  const target = input.deliverableId ? stage.deliverables.find(item => item.id === input.deliverableId) : stage;
  check(target, 'Select an existing Deliverable.');
  check(!(input.runId && input.caseId), 'Attach one source at a time.');
  if (input.runId) {
    const run = scoped(service.store, domainId, 'workflowRuns', input.runId);
    conflict(run.status === 'accepted', 'Review this Run before using it as evidence.');
    const pin = service.store.get('lifecycleRevisions', outcome.activeRevisionId).pins.find(item =>
      item.stageId === stage.id && item.workflowId === run.workflowId);
    if (pin) conflict(pin.revisionId === run.workflowRevisionId, 'The Run belongs to a different Workflow revision.');
    Object.assign(evidence, { runId: run.id, revision: run.revision, kind: 'accepted run' });
  } else if (input.caseId) {
    const item = caseFor(service, domainId, input.caseId);
    const digest = accepted(item);
    if (!stage.caseIds.includes(item.id)) stage.caseIds.push(item.id);
    Object.assign(evidence, { caseId: item.id, revision: item.revision, digest, kind: 'accepted patch' });
  } else check(note, 'Describe the evidence or attach a reviewed result.');
  target.evidence.push(evidence);
  if (target !== stage) target.status = 'satisfied';
  return evidence;
}

function launch(service, outcome, stage, workflowId) {
  const { store, workflows } = service;
  const pin = scoped(store, outcome.domainId, 'lifecycleRevisions', outcome.activeRevisionId).pins
    .find(item => item.stageId === stage.id && item.workflowId === workflowId);
  conflict(pin && workflows, 'Select a Workflow authorized for this Stage.');
  const revision = scoped(store, outcome.domainId, 'workflowRevisions', pin.revisionId);
  const workflow = scoped(store, outcome.domainId, 'workflows', workflowId);
  conflict(workflow.activeRevisionId === pin.revisionId && revision.digest === pin.digest,
    'The Workflow changed. Review the current binding before dispatch.');
  conflict(!stage.runs.some(run => run.workflowId === workflowId), 'This Workflow was already launched for this attempt.');
  const launches = outcome.history.filter(entry => entry.event === 'launch' &&
    entry.stageId === stage.id && entry.workflowId === workflowId);
  conflict(launches.length <= WORKFLOW_LIMITS.maxRework, 'This Stage exhausted its Workflow retries. Inspect the results and continue manually.');
  const ref = { outcomeId: outcome.id, stageId: stage.id, attempt: stage.attempt };
  // Only a reference goes to the Agent. A human's access to tickets, guide
  // passages and sources is not a grant to pass them to a Workflow.
  const run = workflows.admit(revision, { idempotencyKey: 'stage:' + workflowDigest(ref), input: { planning: ref } });
  stage.runs.push({ workflowId, runId: run.id });
  return run.id;
}

function canSubmit(service, outcome, stage) {
  service.checks?.assertReady({ outcomeId: outcome.id, stageId: stage.id });
  conflict(stage.deliverables.every(item => !item.required || item.status === 'satisfied'),
    'Record evidence for each required Deliverable.');
  conflict(stage.evidence.length || stage.deliverables.some(item => item.evidence.length),
    'Record evidence before submitting this Stage.');
  for (const { runId } of stage.runs) {
    const run = scoped(service.store, outcome.domainId, 'workflowRuns', runId);
    conflict(run.status === 'accepted', 'Review the launched Workflow before submitting this Stage.');
  }
  stage.proofs = verifyLinks(service, outcome, stage);
}

export function progress(service, idea, outcome, input) {
  unchanged(outcome, input.expectedRevision);
  conflict(outcome.status === 'active', 'Completed Cases cannot be changed.');
  const { action, stageId, deliverableId } = input;
  const note = shortText(input.note, 'Note', 4000, true);
  let runId;
  if (action === 'complete') {
    service.checks?.assertReady({ outcomeId: outcome.id });
    conflict(outcome.stages.every(stage => !definitionOf(outcome, stage).required || finished(stage)),
      'Satisfy all required Stages before verifying the outcome.');
    verifiedSources(service, outcome);
    record(outcome, 'complete', note || 'Owner verified the outcome.', { digest: workflowDigest(outcome.stages) });
    outcome.status = 'completed';
    record(idea, 'completed', 'The owner verified this Case.');
    service.store.put('ideas', { ...idea, status: 'completed' }, idea.revision);
  } else {
    const stage = stageById(outcome, stageId);
    check(stage, 'Select a Stage in this Case.');
    const spec = definitionOf(outcome, stage);
    const detail = { stageId, attempt: stage.attempt };
    if (action === 'choose') {
      conflict(stage.status === 'choice', 'This branch is not waiting for a choice.');
      for (const item of outcome.stages) {
        if (definitionOf(outcome, item).branch === spec.branch) item.status = item.id === stageId ? 'active' : 'skipped';
      }
    } else if (action === 'rework') {
      conflict(['active', 'blocked', 'review', 'satisfied'].includes(stage.status), 'Select a current or previously satisfied Stage.');
      check(note, 'Describe the change required.');
      resetStages(outcome, note, stageId);
    } else if (action === 'approve') {
      conflict(stage.status === 'review', 'Submit this Stage to the owner first.');
      canSubmit(service, outcome, stage);
      detail.digest = workflowDigest(stage);
      stage.status = 'satisfied';
    } else if (action === 'resume') {
      conflict(stage.status === 'blocked', 'This Stage is not paused.');
      stage.status = 'active';
      delete stage.reason;
    } else {
      conflict(stage.status === 'active', 'Check this Stage’s dependencies and review status.');
      if (action === 'evidence') {
        Object.assign(detail, capture(service, outcome, stage, input, note), { deliverableId });
      } else if (action === 'submit') {
        canSubmit(service, outcome, stage);
        detail.digest = workflowDigest(stage);
        stage.status = spec.review ? 'review' : 'satisfied';
      } else if (action === 'skip') {
        conflict(!spec.required, 'Required Stages cannot be skipped.');
        check(note, 'Explain why this optional Stage should be skipped.');
        stage.status = 'skipped';
      } else if (action === 'wait') {
        check(note, 'Record the blocker or expected event.');
        stage.status = 'blocked';
        stage.reason = note;
      } else if (action === 'launch') {
        runId = launch(service, outcome, stage, input.workflowId);
        detail.runId = runId;
        detail.workflowId = input.workflowId;
      } else if (action === 'link') {
        const item = caseFor(service, outcome.domainId, input.caseId);
        conflict(!stage.caseIds.includes(item.id), 'This Developer Case is already linked.');
        stage.caseIds.push(item.id);
        detail.caseId = item.id;
      } else check(false, 'Unknown Stage action.');
    }
    if (action !== 'rework') record(outcome, action, note, detail);
    advance(outcome);
  }
  return { outcome: service.store.put('outcomes', outcome, outcome.revision), ...(runId && { runId }) };
}
