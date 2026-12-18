import { AppError } from './store.mjs';
import { shortText } from './domains.mjs';
import { workflowDigest } from './domain-workflows.mjs';

export function check(condition, message, status = 400, code = 'invalid_input') {
  if (!condition) throw new AppError(status, code, message);
}

export function unchanged(record, revision) {
  check(record.revision === revision, 'This record changed. Reload it before deciding.', 409, 'revision_conflict');
}

export function scoped(store, domainId, type, id) {
  const resource = store.get(type, shortText(id, 'Record identifier', 300));
  check(resource.domainId === domainId, 'The requested Domain record was not found.', 404, 'record_not_found');
  return resource;
}

function identifier(input) {
  check(typeof input === 'string' && /^[a-zA-Z0-9][\w.:-]{0,99}$/.test(input), 'Choose a short identifier without spaces.');
  return input;
}

function flag(value, fallback) {
  check(value === undefined || typeof value === 'boolean', 'Choose either yes or no.');
  return value ?? fallback;
}

function list(input, max = 24) {
  check(Array.isArray(input) && input.length <= max, 'Provide a list of at most ' + max + ' entries.');
  return input;
}

function unique(values) {
  check(new Set(values).size === values.length, 'Identifiers must be distinct.');
  return values;
}

function target(input) {
  check(input && typeof input === 'object', 'Provide a named target.');
  return {
    id: identifier(input.id), name: shortText(input.name, 'Name', 160),
    required: flag(input.required, true), evidence: shortText(input.evidence, 'Evidence criteria', 1500, true),
  };
}

// A conversation proposes editable stages. It cannot confer permissions, select
// agents or activate automated work.
export function suggest(prompt) {
  const text = shortText(prompt, 'Lifecycle description', 4000);
  const phrases = text.split(/\s*(?:→|->|\n|;|\bthen\b|,\s*(?:and\s+)?(?=\w+))\s*/i)
    .map(part => part.trim()).filter(Boolean).slice(0, 24);
  if (phrases.length < 2) phrases.push('Verify the outcome');
  return {
    name: (phrases[0] || text).slice(0, 100), objective: text,
    stages: phrases.map((phrase, i) => ({
      id: 'step-' + (i + 1), name: phrase.slice(0, 160), owner: 'Owner',
      dependsOn: i ? ['step-' + i] : [], required: true,
      review: /review|approve|release|publish|send|verify/i.test(phrase) || i === phrases.length - 1,
      evidence: 'Record the result of “' + phrase.slice(0, 160) + '” and cite its source.',
      deliverables: [], workflowIds: [],
    })),
  };
}

export function normalizeDefinition(input) {
  check(input && typeof input === 'object', 'Provide a Lifecycle definition.');
  check(input.stages?.length, 'Provide at least one Stage.');
  const stages = list(input.stages).map((stage, index) => {
    const details = target(stage);
    const deliverables = list(stage.deliverables ?? []).map(target);
    unique(deliverables.map(item => item.id));
    const previous = input.stages.slice(0, index).findLast(item => item.required !== false);
    return {
      ...details, owner: shortText(stage.owner ?? 'Owner', 'Stage owner'),
      squadId: stage.squadId ? identifier(stage.squadId) : null,
      review: flag(stage.review, false), branch: stage.branch ? identifier(stage.branch) : '',
      workflowIds: unique(list(stage.workflowIds ?? [], 12).map(identifier)),
      dependsOn: unique(list(stage.dependsOn ?? (previous ? [previous.id] : [])).map(identifier)), deliverables,
    };
  });
  unique(stages.map(stage => stage.id));
  const rule = input.autoSelect;
  let autoSelect = null;
  if (rule != null) {
    check(Number.isSafeInteger(rule.limit) && rule.limit > 0 && rule.limit <= 1000, 'Choose an automatic selection limit between 1 and 1000.');
    const expiry = Date.parse(shortText(rule.expiresAt, 'Selection expiration', 80));
    check(Number.isFinite(expiry), 'Choose a valid automatic selection expiry.');
    autoSelect = { issue: shortText(rule.issue, 'Eligible issue', 200), expiresAt: new Date(expiry).toISOString(), limit: rule.limit };
  }
  return { name: shortText(input.name, 'Lifecycle name', 160), objective: shortText(input.objective, 'Objective', 4000, true), autoSelect, stages };
}

function valid(condition, message) { check(condition, message, 422, 'invalid_lifecycle'); }

function validateGraph(stages) {
  valid(stages.some(stage => stage.required), 'Include at least one required Stage.');
  const byId = new Map(stages.map(stage => [stage.id, stage]));
  const resolved = new Set();
  function visit(stage, path) {
    if (resolved.has(stage.id)) return;
    valid(!path.has(stage.id), 'Replace the circular dependency with a rework decision.');
    path.add(stage.id);
    for (const id of stage.dependsOn) {
      const parent = byId.get(id);
      valid(parent, 'Select an existing dependency for ' + stage.name + '.');
      valid(!stage.required || parent.required, 'A required path cannot wait on an optional Stage.');
      visit(parent, path);
    }
    path.delete(stage.id);
    resolved.add(stage.id);
  }
  for (const stage of stages) {
    visit(stage, new Set());
    if (!stage.branch) continue;
    const peers = stages.filter(other => other.branch === stage.branch);
    valid(peers.length > 1 && peers.every(other => other.required && other.dependsOn.length === stage.dependsOn.length &&
      stage.dependsOn.every(id => other.dependsOn.includes(id))), 'An exclusive choice needs two or more required alternatives with identical prerequisites.');
    valid(stages.every(next => !next.dependsOn.includes(stage.id) || peers.every(peer => next.dependsOn.includes(peer.id))),
      'A join must name every alternative of the branch.');
  }
}

// Recompute at activation so a changed Workflow, Agent or repository cannot
// silently receive the authority reviewed on the preview screen.
export function preview(store, workflows, lifecycle, now) {
  const { domainId, definition } = lifecycle;
  validateGraph(definition.stages);
  if (definition.autoSelect) valid(Date.parse(definition.autoSelect.expiresAt) > now, 'Automatic selection has expired.');
  const pins = [];
  const squads = [];
  for (const stage of definition.stages) {
    if (stage.squadId) {
      const squad = scoped(store, domainId, 'squads', stage.squadId);
      squads.push({ id: squad.id, revision: squad.revision });
    }
    for (const workflowId of stage.workflowIds) {
      const workflow = scoped(store, domainId, 'workflows', workflowId);
      valid(workflow.activeRevisionId, 'Activate every selected Workflow first.');
      const pin = scoped(store, domainId, 'workflowRevisions', workflow.activeRevisionId);
      valid(pin.workflowId === workflowId && workflows, 'Choose an available Workflow for this Stage.');
      workflows.assertPins(pin);
      pins.push({ stageId: stage.id, workflowId, revisionId: pin.id, digest: pin.digest, limits: pin.definition.limits,
        agents: pin.definition.steps.filter(step => step.agentId).map(({ agentId, capabilities }) => ({ agentId, capabilities })) });
    }
  }
  const digest = workflowDigest({ domainId, lifecycleId: lifecycle.id, revision: lifecycle.revision, definition, pins, squads });
  return { definition, pins, digest };
}
