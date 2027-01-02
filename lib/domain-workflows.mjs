import { catalog, resolveSkill } from './skills.mjs';
import { createHash } from 'node:crypto';
import { isDesigner } from './design-output.mjs';
import { ExecutionCapacity } from './execution-capacity.mjs';
import { AppError } from './store.mjs';

export const WORKFLOW_LIMITS = Object.freeze({ stepSeconds: 1200, maxRework: 2, maxActiveAgents: 1 });
export const TERMINAL_RUN_STATES = new Set(['accepted', 'rejected', 'failed', 'canceled', 'expired', 'no_change']);
const FINAL_STATES = new Set([...TERMINAL_RUN_STATES, 'reconciliation_required', 'blocked']);
const idPattern = /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,159}$/;
const allowedMedia = ['text/markdown', 'text/plain', 'application/json', 'image/png', 'image/jpeg'];
const clone = value => structuredClone(value);
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => `${JSON.stringify(key)}:${canonical(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
export const workflowDigest = value => createHash('sha256').update(canonical(value)).digest('hex');
function error(code, message, status = 400) { throw new AppError(status, code, message); }
function text(value, label, maximum = 12000) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) error('invalid_workflow', `${label} must be nonempty text of at most ${maximum} characters.`);
  return value.trim();
}
function identifier(value, label) { if (typeof value !== 'string' || !idPattern.test(value)) error('invalid_workflow', `${label} is invalid.`); return value; }
function bounded(value, fallback, min, max, label) {
  const result = value ?? fallback;
  if (!Number.isInteger(result) || result < min || result > max) error('invalid_workflow', `${label} must be between ${min} and ${max}.`);
  return result;
}
function uniqueStrings(value, label, max = 30) {
  if (!Array.isArray(value) || value.length > max || value.some(item => typeof item !== 'string' || !item.trim() || item.length > 200)) error('invalid_workflow', `${label} must be a bounded text list.`);
  if (new Set(value).size !== value.length) error('invalid_workflow', `${label} contains duplicates.`);
  return [...value];
}
function maybe(store, type, id) { try { return store.get(type, id); } catch (e) { if (e.status === 404) return null; throw e; } }
function agentCapabilities(agent) {
  const values = agent.capabilities ?? agent.configuration?.capabilities ?? agent.config?.capabilities ?? agent.grants?.capabilities ?? [];
  return values.map(value => typeof value === 'string' ? value : value.id ?? value.capabilityId);
}
export function normalizeWorkflow(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) error('invalid_workflow', 'A workflow definition is required.');
  if (!Array.isArray(input.steps) || input.steps.length < 2 || input.steps.length > 12) error('invalid_workflow', 'Use between two and twelve sequential steps, ending in owner review.');
  const steps = input.steps.map((step, index) => {
    const kind = step.kind ?? (step.agentId ? 'agent' : 'owner-review');
    if (!['agent', 'owner-review'].includes(kind)) error('unsupported_workflow', 'Only sequential agent steps and final owner review are supported.');
    if (kind === 'owner-review' && index !== input.steps.length - 1) error('invalid_workflow', 'Owner review must be the final step.');
    const contract = step.outputContract ?? {};
    const mediaTypes = uniqueStrings(contract.mediaTypes ?? ['text/markdown', 'application/json'], 'Output media types');
    if (mediaTypes.some(type => !allowedMedia.includes(type))) error('unsafe_output_type', 'This workflow supports inert text, JSON and raster image outputs only.');
    const capabilities = uniqueStrings(step.capabilities ?? [], 'Step capabilities');
    if (kind === 'owner-review' && step.skillId) error('invalid_workflow', 'Only Agents use Skills.');
    if (capabilities.some(cap => /publish|send|deploy|merge|release|admin|provision/i.test(cap))) error('publication_out_of_scope', 'This preparation workflow cannot execute publication, release or administration capabilities.');
    if (kind === 'owner-review' && (capabilities.length || step.repositoryBindingId)) error('invalid_workflow', 'Owner review does not grant Agent or repository capabilities.');
    return { id: identifier(step.id, 'Step ID'), name: text(step.name, 'Step name', 160), kind,
      ...(kind === 'agent' ? { agentId: identifier(step.agentId, 'Agent ID') } : {}), capabilities,
      ...(step.repositoryBindingId ? { repositoryBindingId: identifier(step.repositoryBindingId, 'Repository binding ID') } : {}),
      ...(step.skillId ? { skillId: identifier(step.skillId, 'Skill ID') } : {}),
      instructions: typeof step.instructions === 'string' ? step.instructions.slice(0, 12000) : '',
      outputContract: { mediaTypes, requiredFields: uniqueStrings(contract.requiredFields ?? ['summary'], 'Required output fields'), maxTopics: bounded(contract.maxTopics, 3, 0, 3, 'Topic limit') } };
  });
  if (steps.at(-1).kind !== 'owner-review' || !steps.some(step => step.kind === 'agent')) error('invalid_workflow', 'The sequence must end with owner review after an agent step.');
  if (new Set(steps.map(step => step.id)).size !== steps.length) error('invalid_workflow', 'Step IDs must be unique.');
  const limits = { stepSeconds: bounded(input.limits?.stepSeconds, 1200, 1, 1200, 'Step duration'), maxRework: bounded(input.limits?.maxRework, 2, 0, 2, 'Rework limit'), maxActiveAgents: 1 };
  if (input.limits?.maxActiveAgents !== undefined && input.limits.maxActiveAgents !== 1) error('invalid_workflow', 'Each Domain can run one Agent at a time.');
  let schedule;
  if (input.schedule) {
    const cron = text(input.schedule.cron, 'Schedule recurrence', 100);
    // Restrict the first slice to explicit weekly calendars. The engine is the scheduler.
    if (!/^([0-5]?\d) ([01]?\d|2[0-3]) \* \* [0-6]$/.test(cron)) error('unsupported_schedule', 'Use one weekly recurrence: minute hour * * weekday (weekday 0–6).');
    const timezone = text(input.schedule.timezone, 'Schedule timezone', 100);
    try { new Intl.DateTimeFormat('en', { timeZone: timezone }).format(0); } catch { error('invalid_timezone', 'Use a valid IANA timezone.'); }
    if (input.schedule.overlap && input.schedule.overlap !== 'skip') error('unsupported_schedule', 'Only nonoverlapping scheduled runs are supported.');
    schedule = { cron, timezone, overlap: 'skip', catchupSeconds: bounded(input.schedule.catchupSeconds, 86400, 60, 604800, 'Catch-up window') };
  }
  let sourcePolicy;
  if (input.sourcePolicy) {
    const urls = uniqueStrings(input.sourcePolicy.urls ?? [], 'Research sources', 50).map(value => {
      let url; try { url = new URL(value); } catch { error('invalid_source', 'Research source URLs must be valid HTTPS URLs.'); }
      if (url.protocol !== 'https:' || url.username || url.password || url.hash) error('invalid_source', 'Research sources require HTTPS without credentials or fragments.');
      return url.href;
    });
    sourcePolicy = { urls };
  }
  return { schemaVersion: 1, domainId: identifier(input.domainId, 'Domain ID'), name: text(input.name, 'Workflow name', 160), objective: text(input.objective, 'Objective'), steps, limits, ...(schedule ? { schedule } : {}), ...(sourcePolicy ? { sourcePolicy } : {}) };
}

export function validateWorkflow(input, { agents = [], domain, skills = [] } = {}) {
  let definition;
  try { definition = normalizeWorkflow(input); } catch (e) { return { valid: false, errors: [{ code: e.code, message: e.message }], definition: null }; }
  const errors = [];
  if (!domain || domain.id !== definition.domainId || domain.enabled === false || ['suspended', 'retired'].includes(domain.status)) errors.push({ code: 'domain_unavailable', message: 'The Domain is not available.' });
  const pins = [];
  const resourcePins = [], methods = [];
  for (const step of definition.steps.filter(item => item.kind === 'agent')) {
    const agent = agents.find(item => item.id === step.agentId);
    if (!agent || agent.domainId !== definition.domainId) { errors.push({ code: 'cross_domain_agent', stepId: step.id, message: 'Every step must use an Agent in this Domain.' }); continue; }
    if (agent.provider === 'claude') errors.push({ code: 'specialist_ask_only', stepId: step.id, message: 'Claude is available for direct specialist questions only. Choose a Codex Agent for this workflow step.' });
    if (agent.guideOnly) errors.push({ code: 'guide_only', stepId: step.id, message: 'Documentation Agents can work only through the Domain guide.' });
    if ((agent.state ?? agent.status) !== 'active') errors.push({ code: 'agent_unavailable', stepId: step.id, message: 'The selected Agent must be active before activation.' });
    if (isDesigner(agent) && (!step.outputContract.mediaTypes.some(type => type === 'image/png' || type === 'image/jpeg') ||
        (agent.allowedOutputs && !agent.allowedOutputs.some(output => ['mockup', 'annotated-screenshot'].includes(output))))) {
      errors.push({ code: 'designer_images_required', stepId: step.id, message: 'Designer steps require mockup output permission and a PNG or JPEG format. Edit the workflow and review its permissions.' });
    }
    const granted = agentCapabilities(agent);
    if (step.capabilities.some(cap => !granted.includes(cap))) errors.push({ code: 'capability_denied', stepId: step.id, message: 'A step requests capabilities absent from the recipient Agent grant.' });
    if (!step.capabilities.includes('context.read') || !step.capabilities.includes('artifact.write')) errors.push({ code: 'unsupported_step_capabilities', stepId: step.id, message: 'This worker requires context.read and artifact.write on every Agent step.' });
    let skillDigest;
    if (step.skillId) {
      try {
        const method = resolveSkill(skills, agent.id, step.skillId);
        skillDigest = workflowDigest(method);
        methods.push({ stepId: step.id, ...method });
      } catch (e) { errors.push({ code: 'invalid_skill', stepId: step.id, message: e.message }); }
    }
    pins.push({ stepId: step.id, agentId: agent.id, revision: agent.revision, ...(skillDigest && { skillDigest }), configurationDigest: agent.configurationDigest ?? agent.policyDigest ?? workflowDigest({ capabilities: granted, roleTemplateId: agent.roleTemplateId ?? null, runtime: agent.runtime ?? agent.runtimeProfile ?? null }) });
    if (step.capabilities.includes('code.prepare')) {
      const binding = domain?.resources?.find(resource => resource.id === step.repositoryBindingId && resource.kind === 'repository');
      if (!binding?.enabled || !binding.repositoryPath || !binding.bindingDigest) errors.push({ code: 'repository_binding_required', stepId: step.id, message: 'Code preparation requires one explicit enabled repository binding in this Domain.' });
      else resourcePins.push({ stepId: step.id, bindingId: binding.id, bindingDigest: binding.bindingDigest });
    } else if (step.repositoryBindingId) errors.push({ code: 'capability_denied', stepId: step.id, message: 'Repository write binding requires code.prepare.' });
  }
  return { valid: !errors.length, errors, definition, agentPins: pins, resourcePins, methods };
}

export function editorialWorkflow({ domainId, researchAgentId, contentAgentId, sourceUrls = [], schedule } = {}) {
  return { domainId, name: 'Weekly editorial preparation', objective: 'Research up to three useful topics, prepare content proposals and stop for topic selection. Social drafts follow verified publication. Do not publish.',
    steps: [
      { id: 'research', name: 'Research topics', kind: 'agent', agentId: researchAgentId, capabilities: ['research.read', 'context.read', 'artifact.write'], instructions: 'Use only the approved source catalogue. Return zero to three evidence-backed topics; zero useful topics is a valid no_change result.', outputContract: { requiredFields: ['summary', 'topics', 'citations'], maxTopics: 3 } },
      { id: 'proposal', name: 'Content proposal', kind: 'agent', agentId: contentAgentId, capabilities: ['context.read', 'artifact.write'], instructions: 'Use the immutable research handoff to prepare content proposals with citations and explicit uncertainty.', outputContract: { requiredFields: ['summary', 'topics'], maxTopics: 3 } },
      { id: 'owner-review', name: 'Owner review', kind: 'owner-review', capabilities: [], instructions: 'Review the exact preparation result. Acceptance does not authorize publication.' }
    ], limits: { ...WORKFLOW_LIMITS }, sourcePolicy: { urls: sourceUrls }, ...(schedule ? { schedule } : {}) };
}

export class WorkflowService {
  constructor({ store, runtime, domainFor, now = () => new Date(), capacity }) { this.capacity = capacity ?? new ExecutionCapacity(store, { recover: false }); this.store = store; this.runtime = runtime; this.domainFor = domainFor ?? (id => store.get('domains', id)); this.now = now; }
  getRun(id) { return this.store.get('workflowRuns', id); }
  saveDraft(input, { id, expectedRevision } = {}) {
    const draft = normalizeWorkflow(input); this.domainFor(draft.domainId);
    if (!id) return this.store.create('workflows', { domainId: draft.domainId, name: draft.name, draft, status: 'draft' });
    const current = this.store.get('workflows', id);
    if (current.domainId !== draft.domainId) error('domain_immutable', 'A workflow cannot move between Domains.');
    return this.store.put('workflows', { ...current, draft, name: draft.name, status: current.activeRevisionId ? 'active_with_draft' : 'draft' }, expectedRevision);
  }
  preview(value) {
    const workflow = typeof value === 'string' ? this.store.get('workflows', value) : null;
    const input = workflow?.draft ?? value;
    let domain; try { if (input?.domainId) domain = this.domainFor(input.domainId); } catch (e) { if (e.status !== 404) throw e; }
    const result = validateWorkflow(input, { agents: this.store.list('agents'), domain, skills: catalog(this.store, input?.domainId) });
    if (!result.definition) return { ...result, digest: null, steps: [], permissions: [], diagram: '' };
    const body = { definition: result.definition, agentPins: result.agentPins, resourcePins: result.resourcePins };
    const diagram = ['flowchart LR', ...result.definition.steps.map((step, index) => `  n${index}[${JSON.stringify(step.name.replace(/[\r\n]/g, ' '))}]`), ...result.definition.steps.slice(1).map((_, index) => `  n${index} --> n${index + 1}`)].join('\n');
    return { ...result, digest: workflowDigest(body), steps: result.definition.steps, permissions: result.definition.steps.map(step => ({ stepId: step.id, agentId: step.agentId ?? null, capabilities: step.capabilities, publication: false })), diagram };
  }
  activate(id, { expectedRevision, previewDigest }) {
    return this.store.transaction(() => {
      const current = this.store.get('workflows', id);
      if (current.revision !== expectedRevision) error('revision_conflict', 'Workflow draft changed; preview it again.', 409);
      const preview = this.preview(id);
      if (!preview.valid) error('workflow_not_ready', preview.errors.map(item => item.message).join(' '), 409);
      if (preview.digest !== previewDigest) error('preview_changed', 'The workflow or Agent permissions changed; preview again.', 409);
      const revisionId = `${id}:${preview.digest}`;
      const revision = maybe(this.store, 'workflowRevisions', revisionId) ?? this.store.create('workflowRevisions', { workflowId: id, domainId: current.domainId, digest: preview.digest, definition: preview.definition, agentPins: preview.agentPins, resourcePins: preview.resourcePins }, revisionId);
      const updated = this.store.put('workflows', { ...current, status: 'active', activeRevisionId: revision.id, activeDigest: revision.digest }, current.revision);
      const scheduleId = `schedule:${id}`;
      const previous = maybe(this.store, 'schedules', scheduleId);
      if (preview.definition.schedule || previous) {
        const schedule = { ...(previous ?? {}), domainId: current.domainId, workflowId: id, workflowRevisionId: revision.id, workflowDigest: revision.digest, configuration: preview.definition.schedule ?? previous.configuration, status: preview.definition.schedule ? 'pending' : 'paused', dispatchStatus: 'pending', enabled: Boolean(preview.definition.schedule), activatedAt: this.now().toISOString() };
        const saved = previous ? this.store.put('schedules', schedule, previous.revision) : this.store.create('schedules', schedule, scheduleId);
        this.store.addOutbox('workflow.schedule', { scheduleId: saved.id, revision: saved.revision }, `schedule:${saved.id}:${saved.revision}`);
      }
      return updated;
    });
  }
  pauseSchedule(workflowId, { expectedRevision } = {}) {
    return this.store.transaction(() => {
      this.store.get('workflows', workflowId);
      const current = this.store.get('schedules', `schedule:${workflowId}`);
      const schedule = this.store.put('schedules', { ...current, enabled: false, status: 'paused', dispatchStatus: 'pending' }, expectedRevision);
      this.store.addOutbox('workflow.schedule', { scheduleId: schedule.id, revision: schedule.revision }, `schedule:${schedule.id}:${schedule.revision}`);
      return schedule;
    });
  }
  assertPins(revision) {
    const check = validateWorkflow(revision.definition, { skills: catalog(this.store, revision.domainId), domain: this.domainFor(revision.domainId), agents: this.store.list('agents') });
    if (!check.valid) error('workflow_authority_changed', check.errors.map(item => item.message).join(' '), 409);
    if (workflowDigest(check.agentPins) !== workflowDigest(revision.agentPins)) error('agent_revision_changed', 'An Agent configuration changed; activate a newly reviewed workflow revision.', 409);
    if (workflowDigest(check.resourcePins) !== workflowDigest(revision.resourcePins ?? [])) error('binding_revision_changed', 'A repository binding changed; preview and activate the intended binding again.', 409);
  }
  start(workflowId, options = {}) {
    const current = this.store.get('workflows', workflowId);
    if (!current.activeRevisionId) error('workflow_inactive', 'Activate this workflow first.', 409);
    return this.admit(this.store.get('workflowRevisions', current.activeRevisionId), options);
  }
  admit(revision, { idempotencyKey, input = {}, scheduledOccurrence, scheduleId, dispatch = true, engineWorkflowId } = {}) {
    identifier(idempotencyKey, 'Idempotency key');
    const inputBytes = canonical(input); if (inputBytes.length > 100000) error('input_too_large', 'Workflow input exceeds its size limit.');
    const request = { workflowRevisionId: revision.id, input, ...(scheduledOccurrence ? { scheduledOccurrence, scheduleId } : {}) };
    const key = `run:${workflowDigest({ workflowId: revision.workflowId, key: idempotencyKey })}`;
    return this.store.transaction(() => {
      const existing = maybe(this.store, 'workflowRuns', key);
      if (existing) { if (existing.requestDigest !== workflowDigest(request)) error('idempotency_conflict', 'This key already refers to different work.', 409); return existing; }
      this.assertPins(revision);
      const run = this.store.create('workflowRuns', { domainId: revision.domainId, workflowId: revision.workflowId, workflowRevisionId: revision.id, workflowDigest: revision.digest, definition: clone(revision.definition), agentPins: clone(revision.agentPins), resourcePins: clone(revision.resourcePins ?? []), requestDigest: workflowDigest(request), input: clone(input), status: 'queued', stepIndex: 0, reworkCount: 0, attempts: [], results: [], decisions: [], ...(scheduledOccurrence ? { scheduledOccurrence, scheduleId } : {}), engineWorkflowId: engineWorkflowId ?? `homelab-${key}` }, key);
      if (dispatch) this.store.addOutbox('workflow.start', { runId: run.id, engineWorkflowId: run.engineWorkflowId }, `workflow.start:${run.id}`);
      return run;
    });
  }
  admitScheduled({ scheduleId, workflowRevisionId, occurrenceId, scheduledAt, engineWorkflowId }) {
    const schedule = this.store.get('schedules', scheduleId);
    if (!schedule.enabled || schedule.workflowRevisionId !== workflowRevisionId) return { status: 'skipped', reason: 'schedule_superseded' };
    const date = new Date(scheduledAt);
    if (!Number.isFinite(date.valueOf()) || this.now().valueOf() - date.valueOf() > schedule.configuration.catchupSeconds * 1000) return { status: 'skipped', reason: 'stale_occurrence' };
    const revision = this.store.get('workflowRevisions', workflowRevisionId);
    return this.admit(revision, { idempotencyKey: workflowDigest(occurrenceId), scheduledOccurrence: date.toISOString(), scheduleId, dispatch: false, engineWorkflowId });
  }
  claim(runId) {
    return this.store.transaction(() => {
      let run = this.getRun(runId);
      if (FINAL_STATES.has(run.status) || ['waiting_review', 'waiting_answer'].includes(run.status)) return { status: run.status, run };
      this.persistent?.assertActive(run);
      this.assertPins(this.store.get('workflowRevisions', run.workflowRevisionId));
      if (run.scheduledOccurrence && this.now().valueOf() - new Date(run.scheduledOccurrence).valueOf() > run.definition.schedule.catchupSeconds * 1000 && run.attempts.length === 0) {
        run = this.store.put('workflowRuns', { ...run, status: 'expired', error: 'Scheduled research became stale while waiting for an eligible worker.' }, run.revision); return { status: 'expired', run };
      }
      const step = run.definition.steps[run.stepIndex];
      if (step.kind === 'owner-review') return { status: 'waiting_review', run: this.waitForReview(run) };
      const active = this.capacity.occupied().find(s => s.runId === runId);
      if (active?.attemptId) {
        const existing = run.attempts.find(item => item.id === active.attemptId);
        if (active.runId === runId && existing?.status === 'claimed' && existing.fence === active.generation) return { status: 'claimed', run, attempt: existing, step, agent: this.store.get('agents', step.agentId) };
        return { status: 'busy', ownerRunId: active.runId, ownerAttemptId: active.attemptId };
      }
      const attemptId = `${run.id}:${step.id}:${run.reworkCount}`;
      if (run.attempts.some(attempt => attempt.id === attemptId)) error('attempt_already_started', 'This attempt requires reconciliation before it can run again.', 409);
      const attempt = { id: attemptId, stepId: step.id, stepIndex: run.stepIndex, agentId: step.agentId, reworkOrdinal: run.reworkCount, status: 'claimed', startedAt: this.now().toISOString(), deadline: new Date(this.now().valueOf() + run.definition.limits.stepSeconds * 1000).toISOString() };
      const binding = step.repositoryBindingId && this.domainFor(run.domainId).resources.find(item => item.id === step.repositoryBindingId);
      const saved = this.capacity.claim({ attemptId, runId, domainId: run.domainId, kind: step.id, binding, startedAt: attempt.startedAt, deadline: attempt.deadline });
      if (!saved) {
        const owner = this.capacity.occupied()[0];
        return { status: 'busy', ownerRunId: owner?.runId, ownerAttemptId: owner?.attemptId };
      }
      attempt.fence = saved.generation;
      run = this.store.put('workflowRuns', { ...run, status: 'running', attempts: [...run.attempts, attempt] }, run.revision);
      return { status: 'claimed', run, attempt, step, agent: this.store.get('agents', step.agentId) };
    });
  }
  queueInfo(run) {
    const step = run.definition.steps[run.stepIndex];
    const binding = step?.repositoryBindingId && this.domainFor(run.domainId).resources.find(item => item.id === step.repositoryBindingId);
    return this.capacity.queueInfo(run, { domainId: run.domainId, binding });
  }
  markExecuting(runId, attemptId, lessons = []) {
    return this.store.transaction(() => {
      const run = this.getRun(runId), attempt = run.attempts.find(item => item.id === attemptId), slot = attempt && this.capacity.lease(attemptId, attempt.fence);
      if (slot?.stopRequestedAt) error('stop_requested', 'This worker was stopped by the owner.', 409);
      if (!attempt || attempt.status !== 'claimed' || slot.attemptId !== attemptId || slot.generation !== attempt.fence) error('stale_attempt', 'Attempt is already executing, superseded or requires reconciliation.', 409);
      this.persistent?.assertActive(run);
      this.assertPins(this.store.get('workflowRevisions', run.workflowRevisionId));
      if (this.now().valueOf() >= new Date(attempt.deadline).valueOf()) error('step_deadline', 'Step deadline elapsed before execution.', 409);
      return this.store.put('workflowRuns', { ...run, attempts: run.attempts.map(item => item.id === attemptId ? { ...item, status: 'executing', lessons: lessons.map(({ id, revision }) => ({ id, revision })) } : item) }, run.revision);
    });
  }
  releaseSlot(attemptId, fence) {
    this.capacity.release(this.capacity.lease(attemptId, fence));
  }
  handoff(runId, { expectedRevision, attemptId, result }) {
    return this.store.transaction(() => {
      const run = this.getRun(runId), attempt = run.attempts.find(item => item.id === attemptId);
      if (!attempt) error('stale_attempt', 'Unknown source attempt.', 409);
      const already = run.results.find(item => item.attemptId === attemptId);
      if (already) { if (already.outputDigest !== workflowDigest(result)) error('idempotency_conflict', 'This attempt already completed with different output.', 409); return run; }
      if (run.revision !== expectedRevision) error('revision_conflict', 'Run changed before handoff.', 409);
      if (this.capacity.lease(attemptId, attempt.fence).stopRequestedAt) error('stop_requested', 'This worker was stopped by the owner.', 409);
      if (!['claimed', 'executing'].includes(attempt.status) || run.status !== 'running') error('stale_attempt', 'The source attempt is no longer active.', 409);
      if (this.now().valueOf() > new Date(attempt.deadline).valueOf()) error('step_deadline', 'Late results cannot advance the workflow.', 409);
      this.persistent?.assertActive(run);
      this.assertPins(this.store.get('workflowRevisions', run.workflowRevisionId));
      const step = run.definition.steps[attempt.stepIndex];
      validateResult(result, step, run.domainId);
      const designer = isDesigner(this.store.get('agents', step.agentId));
      if (designer && result.status !== 'no_change' && !result.openQuestions?.some(q => q.blocking)) {
        const proof = maybe(this.store, 'designRenders', attempt.id);
        const images = result.artifacts?.filter(file => file.design) ?? [];
        if (!proof || proof.runId !== run.id || proof.domainId !== run.domainId || proof.stepId !== step.id ||
          !images.length || workflowDigest(images) !== workflowDigest(proof.designs))
          error('designer_images_required', 'The Designer must render desktop and mobile images for this attempt before handoff.', 422);
      }
      if (step.outputContract.requiredFields.includes('socialDrafts')) {
        const drafts = result.socialDrafts;
        const url = run.input?.article?.url;
        if (!step.capabilities.includes('social.draft') || !url || result.status !== 'completed' ||
            !Array.isArray(drafts) || drafts.length !== 2 || !['X', 'LinkedIn'].every(channel => {
              const post = drafts.find(item => item?.channel === channel);
              if (!post || typeof post.text !== 'string' || Object.keys(post).length !== 2) return false;
              const urls = post.text.match(/https?:\/\/\S+/gi) ?? [];
              return urls.length === 1 && urls[0] === url && post.text.replace(url, '').trim() &&
                Array.from(post.text).length <= (channel === 'X' ? 280 : 3000);
            })) error('invalid_result', 'Provide one X and one LinkedIn draft with the exact published article URL.');
      }
      for (const artifact of result.artifacts ?? []) {
        const stored = this.store.get('workflowArtifacts', artifact.id);
        if (stored.domainId !== run.domainId || stored.sha256 !== artifact.sha256 || stored.size !== artifact.size || stored.mediaType !== artifact.mediaType) error('artifact_changed', 'Handoff artifact does not match the collected bytes.', 409);
      }
      const next = run.definition.steps[attempt.stepIndex + 1];
      const blocked = result.openQuestions?.some(question => question.blocking);
      const noChange = result.status === 'no_change';
      const previousStepId = run.definition.steps[attempt.stepIndex - 1]?.id;
      const spec = { schemaVersion: 1, domainId: run.domainId, runId, workflowRevisionId: run.workflowRevisionId, workflowDigest: run.workflowDigest, sourceAttemptId: attemptId, sourceStepId: step.id, sourceAgentId: step.agentId, targetStepId: next.id, targetAgentId: next.agentId ?? null, reworkOrdinal: run.reworkCount, objective: run.definition.objective, output: clone(result), outputDigest: workflowDigest(result), previousHandoffId: run.results.filter(item => item.stepId === previousStepId).at(-1)?.handoffId ?? null };
      const handoffId = `handoff:${workflowDigest({ runId, attemptId })}`;
      const sealed = this.store.create('handoffs', { ...spec, digest: workflowDigest(spec), status: blocked ? 'blocked' : noChange ? 'no_change' : 'admitted' }, handoffId);
      const receipt = { stepId: step.id, attemptId, handoffId, outputDigest: spec.outputDigest, output: clone(result), reworkOrdinal: run.reworkCount, evaluation: { verdict: blocked ? 'inconclusive' : 'pass', kind: 'deterministic-contract', criteria: ['output_schema', 'artifact_metadata', 'role_output_types', 'blocking_questions', ...(designer && !blocked && !noChange ? ['rendered_mockups'] : [])], semanticClaims: 'unverified' } };
      this.releaseSlot(attemptId, attempt.fence);
      let updated = this.store.put('workflowRuns', { ...run, status: blocked ? 'waiting_answer' : noChange ? 'no_change' : 'queued',
        ...(blocked && { reviewDigest: sealed.digest }), stepIndex: noChange || blocked ? run.stepIndex : run.stepIndex + 1, results: [...run.results, receipt], attempts: run.attempts.map(item => item.id === attemptId ? { ...item, status: 'completed', completedAt: this.now().toISOString(), handoffId: sealed.id } : item) }, run.revision);
      if (!blocked && !noChange && next.kind === 'owner-review') updated = this.waitForReview(updated);
      return updated;
    });
  }
  waitForReview(run) {
    const reviewDigest = workflowDigest({ runId: run.id, workflowDigest: run.workflowDigest, reworkCount: run.reworkCount, results: run.results.map(item => ({ handoffId: item.handoffId, outputDigest: item.outputDigest })) });
    const reviewed = this.store.put('workflowRuns', { ...run, status: 'waiting_review', reviewDigest }, run.revision);
    if (reviewed.results.some(result => result.output?.topics?.length)) this.onReview?.(reviewed);
    return reviewed;
  }
  failAttempt(runId, attemptId, { message, executionStopped = false, reason } = {}) {
    return this.store.transaction(() => {
      const run = this.getRun(runId), attempt = run.attempts.find(item => item.id === attemptId);
      if (!attempt || ['completed', 'failed'].includes(attempt.status)) return run;
      if (executionStopped) this.releaseSlot(attemptId, attempt.fence);
      else this.capacity.release(this.capacity.lease(attemptId, attempt.fence), true, reason);
      return this.store.put('workflowRuns', { ...run, status: executionStopped ? 'failed' : 'reconciliation_required', error: String(message ?? 'Execution outcome is unknown.').slice(0, 2000), attempts: run.attempts.map(item => item.id === attemptId ? { ...item, status: executionStopped ? 'failed' : 'reconciliation_required' } : item) }, run.revision);
    });
  }
  block(runId, message) {
    return this.store.transaction(() => {
      const run = this.getRun(runId);
      if (FINAL_STATES.has(run.status)) return run;
      const pending = run.attempts.find(item => ['claimed', 'executing'].includes(item.status));
      if (pending?.status === 'executing') return this.failAttempt(runId, pending.id, { message, executionStopped: false });
      if (pending) this.releaseSlot(pending.id, pending.fence);
      return this.store.put('workflowRuns', { ...run, status: 'blocked', error: String(message).slice(0, 2000), attempts: run.attempts.map(item => item.id === pending?.id ? { ...item, status: 'failed' } : item) }, run.revision);
    });
  }
  review(runId, { expectedRevision, actionDigest, choice, note = '', targetStepId } = {}) {
    if (!['accept', 'rework', 'reject'].includes(choice)) error('invalid_decision', 'Choose accept, rework or reject.');
    return this.store.transaction(() => {
      const run = this.getRun(runId);
      if (run.revision !== expectedRevision) error('revision_conflict', 'Run changed; reload before reviewing.', 409);
      if (choice !== 'reject' && run.input?.correctionMerge && run.workflowId === 'published-' + run.input.developerCaseId) {
        if (!this.assertCorrectionReview) error('publication_changed', 'Reopen the original publication before reviewing drafts.', 409);
        this.assertCorrectionReview(run);
      }
      const answering = run.status === 'waiting_answer';
      if ((!answering && run.status !== 'waiting_review') || !actionDigest || run.reviewDigest !== actionDigest) error('stale_review', 'Review must bind to the exact waiting result.', 409);
      if (answering) {
        const current = run.definition.steps[run.stepIndex];
        if (choice === 'accept' || (targetStepId && targetStepId !== current.id)) {
          error('answer_required', 'Answer the requesting step or reject this run. A blocked result cannot advance.', 409);
        }
        if (choice === 'rework') {
          if (typeof note !== 'string' || !note.trim() || note.length > 4000) error('answer_required', 'Write an answer of up to 4000 characters.');
          this.persistent?.assertActive(run);
          this.assertPins(this.store.get('workflowRevisions', run.workflowRevisionId));
          targetStepId = current.id;
        }
      }
      let stepIndex = run.stepIndex;
      if (choice === 'rework') {
        if (run.reworkCount >= run.definition.limits.maxRework) error('rework_exhausted', 'This workflow has exhausted its rework allowance.', 409);
        stepIndex = targetStepId ? run.definition.steps.findIndex(step => step.id === targetStepId && step.kind === 'agent') : run.stepIndex - 1;
        if (stepIndex < 0) error('invalid_rework_target', 'Choose an existing agent step.');
      }
      const updated = this.store.put('workflowRuns', { ...run, status: choice === 'accept' ? 'accepted' : choice === 'reject' ? 'rejected' : 'queued', stepIndex, reworkCount: run.reworkCount + (choice === 'rework' ? 1 : 0), decisions: [...run.decisions, { choice, actionDigest, ...(answering && choice === 'rework' && { answersAttemptId: run.results.at(-1).attemptId }), note: String(note).slice(0, 4000), at: this.now().toISOString(), ...(choice === 'rework' ? { targetStepId: run.definition.steps[stepIndex].id } : {}) }], reviewDigest: null }, run.revision);
      this.store.addOutbox('workflow.signal', { runId, engineWorkflowId: run.engineWorkflowId, revision: updated.revision }, `workflow.signal:${runId}:${updated.revision}`);
      return updated;
    });
  }
}

export function validateResult(result, step, domainId) {
  if (!result || typeof result !== 'object' || Array.isArray(result) || canonical(result).length > 100000) error('invalid_result', 'Step result must be a bounded object.');
  if (!['completed', 'partial', 'no_change'].includes(result.status)) error('invalid_result', 'Step result status must be completed, partial or no_change.');
  text(result.summary, 'Result summary', 12000);
  for (const field of step.outputContract.requiredFields) if (!Object.hasOwn(result, field)) error('invalid_result', `Result is missing ${field}.`);
  if (result.topics !== undefined && (!Array.isArray(result.topics) || result.topics.length > step.outputContract.maxTopics)) error('invalid_result', 'Topic count exceeds the approved bound.');
  if (result.citations !== undefined && (!Array.isArray(result.citations) || result.citations.length > 100 || result.citations.some(item => typeof item.url !== 'string' || !/^https:\/\//.test(item.url)))) error('invalid_result', 'Citations must name HTTPS sources.');
  if (!Array.isArray(result.artifacts ?? []) || (result.artifacts ?? []).length > 30) error('invalid_result', 'Artifact list exceeds the approved bound.');
  for (const artifact of result.artifacts ?? []) {
    if (artifact.domainId !== domainId || !/^[a-f0-9]{64}$/.test(artifact.sha256 ?? '') || !Number.isInteger(artifact.size) || artifact.size < 0 || !step.outputContract.mediaTypes.includes(artifact.mediaType) || typeof artifact.id !== 'string') error('invalid_artifact', 'Artifacts must be collected, intact, in this Domain and match the output contract.');
  }
  if (!Array.isArray(result.openQuestions ?? []) || (result.openQuestions ?? []).some(item => typeof item?.question !== 'string' || !item.question.trim() || typeof item.blocking !== 'boolean')) error('invalid_result', 'Questions must explicitly identify whether they block work.');
  return result;
}
