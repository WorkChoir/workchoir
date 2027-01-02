import { basename, isAbsolute, join } from 'node:path';
import { lstatSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { AppError, digest } from './store.mjs';
import { shortText } from './domains.mjs';
import { roleTemplates, compileAgentPolicy } from './agent-policy.mjs';
import { canConverse } from './skills.mjs';
import { installJob, jobLibrary, reviewJob } from './setup-jobs.mjs';
import { workTypes } from './job-starters.mjs';
import { webVerdict } from './outcome-web.mjs';

function check(value, message, status = 400) {
  if (!value) throw new AppError(status, 'setup', message);
}
const optional = (value, limit = 100) => shortText(value, 'Setup entry', limit, true);
const sameName = (a, b) => a.normalize('NFKC').trim().toLowerCase() === b.normalize('NFKC').trim().toLowerCase();
const available = item => item.enabled !== false && !['suspended', 'retired'].includes(item.status);
const asRole = a => a.roleTemplateSnapshot?.baseRoleTemplateId ?? a.roleTemplateId;
const localCapabilities = ['context.read', 'artifact.write'];
const infer = text => [
  ['diagnose', /\b(stale|why|wrong|broken|production|preview|deploy\w*|vercel|error|failed)\b/i],
  ['design', /\b(design|prototype|mockup|wireframe|redesign)\b/i],
  ['refresh', /\b(sync|index|refresh|reconcile|listing)\b/i],
  ['publish', /\b(article|blog|post|publish|release notes)\b/i],
  ['research', /\b(research|sources|trends|topics|recommend)\b/i],
  ['experiment', /\b(experiment|measure|metric|baseline)\b/i],
  ['monitor', /\b(monitor|watch|threshold)\b/i],
  ['transfer', /\b(onboard|handoff|transfer)\b/i],
  ['triage', /\b(triage|reply|issue|ticket)\b/i],
  ['deliver', /\b(build|develop|implement|fix)\b/i]
].find(([, pattern]) => pattern.test(text))?.[0] ?? 'diagnose';

// Setup never accepts a path or a database file from a browser. Only the
// embedding application can name reconnect candidates. Inspect schema and
// counts in place. Switching processes is deliberately a separate decision.
function candidates(reconnect) {
  return Array.isArray(reconnect) ? reconnect.filter(c => typeof c?.id === 'string' &&
    /^[a-z0-9-]{1,60}$/.test(c.id) && typeof c.name === 'string' && typeof c.dataDir === 'string' &&
    isAbsolute(c.dataDir)).slice(0, 20) : [];
}
export function checkWorkspace(reconnect, id) {
  const match = candidates(reconnect).find(item => item.id === id);
  check(match, 'Choose a workspace registered by the host.');
  function count(file, query) {
    const path = join(match.dataDir, file);
    const stat = lstatSync(path);
    if (!stat.isFile() || !stat.size) throw new Error('Missing journal');
    const db = new DatabaseSync(path, { readOnly: true });
    try {
      db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF');
      return db.prepare(query).get().count;
    } finally { db.close(); }
  }
  try {
    return { compatible: true, domains: count('platform.sqlite', "SELECT count(id) AS count FROM platform_records WHERE type='domains' AND payload IS NOT NULL"),
      cases: count('homelab.sqlite', 'SELECT count(id) AS count FROM cases WHERE payload IS NOT NULL') };
  } catch { return { compatible: false }; }
}

export function setupPractice() {
  const cases = [
    ['Production differs', 'Archives', 'unknown'],
    ['Matching result', 'Field notes', 'match'],
    ['Missing evidence', 'Field notes', 'unknown']
  ].map(([label, heading, deployment]) => ({
    label, heading, deployment, ...webVerdict({ content: heading === 'Field notes' ? 'match' : 'mismatch', deployment, requireRevision: true })
  }));
  const policy = compileAgentPolicy({ roleTemplateId: 'developer', capabilities: localCapabilities });
  check(policy.deniedCapabilities.includes('git.release'), 'Unexpected rehearsal authority.');
  cases.push({ label: 'Denied action', status: 'denied', reason: 'Deployment denied. This assignment cannot release a change.',
    nextAction: 'Ask the release owner to inspect the production target. No action was sent.' });
  return cases;
}

function claudeBudget(domainAPI) {
  const value = domainAPI.runtime.config?.claudeAskBudgetUsd;
  return Number.isFinite(value) && value > 0 ? value : null;
}
function canUseSpecialist(domainAPI, agent) {
  return canConverse(agent) && agent.runtime === 'docker-microvm' &&
    (agent.provider === 'codex' || (agent.provider === 'claude' && Boolean(claudeBudget(domainAPI))));
}
function workspace({ domainAPI, dataDir, demo, cases, reconnect, teamTools }) {
  const { store, domains } = domainAPI;
  const list = domains.list();
  const total = list.length;
  const platformAt = store.db.prepare("SELECT max(payload ->> '$.updatedAt') AS at FROM platform_records WHERE type IN ('domains','agents','conversations','workflowRuns','ideas','setupDrafts')").get().at;
  const casesAt = cases?.db.prepare("SELECT max(payload ->> '$.updatedAt') AS at FROM cases").get().at;
  const records = store.list('setupDrafts').sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const drafts = records.filter(d => !d.result);
  const recent = records.filter(d => d.result && list.some(item => item.id === d.result.domainId && available(item))).slice(0, 5);
  const { personas, assignments } = teamTools.view();
  return { mode: demo ? 'Demo' : total || casesAt || drafts.length ? 'Existing private workspace' : 'New workspace',
    name: basename(dataDir), total, activity: [platformAt, casesAt].filter(Boolean).sort().at(-1) ?? null, drafts, recent, samples: setupPractice(), jobs: jobLibrary(store),
    askReady: store.list('agents').filter(a => canUseSpecialist(domainAPI, a)).map(a => a.id),
    reconnect: candidates(reconnect).map(({ id, name }) => ({ id, name })),
    personas: personas.map(p => ({ id: p.id, name: p.name, role: p.roleTemplateId,
      assigned: assignments.filter(a => a.personaId === p.id).map(a => store.get('agents', a.agentId)).filter(a => a.state !== 'suspended').map(a => a.domainId) })) };
}

function normalize(input) {
  check(input && typeof input === 'object', 'Provide your setup choices.');
  const question = optional(input.question, 4000), type = optional(input.type);
  if (type) check(workTypes.some(job => job.id === type), 'Choose a work type.');
  const role = optional(input.role);
  const provider = input.provider ?? 'codex';
  check(['codex', 'claude'].includes(provider), 'Choose a supported provider.');
  check(!role || roleTemplates.some(t => t.id === role), 'Choose an available role.');
  const resourceIds = input.resourceIds ?? [];
  check(Array.isArray(resourceIds) && resourceIds.length <= 20, 'Select up to 20 available resources.');
  return { domainId: optional(input.domainId), name: optional(input.name), objective: optional(input.objective, 4000),
    question, type, role, provider, assignment: optional(input.assignment, 160), squadId: optional(input.squadId),
    metadata: optional(input.metadata, 2000), specialistName: optional(input.specialistName),
    resourceIds: [...new Set(resourceIds.map(id => shortText(id, 'Resource')))], read: input.read === true };
}
function currentDraft(store, input, data) {
  if (input.draftId === undefined) return null;
  const draft = store.get('setupDrafts', shortText(input.draftId, 'Draft'));
  check(draft.data.domainId === data.domainId, 'Keep a saved question in its original Domain.', 409);
  check(!draft.result && draft.revision === input.expectedRevision, 'Setup changed. Reopen the current draft.', 409);
  return draft;
}
function target(api, data) {
  if (!data.domainId) {
    check(!data.resourceIds.length, 'Choose a Domain before selecting its resources.');
    return null;
  }
  const domain = api.domains.get(data.domainId);
  check(available(domain), 'This Domain is paused.', 409);
  check(data.resourceIds.every(id => domain.resources.some(r => r.id === id && r.enabled !== false)), 'A selected resource is unavailable. Revisit setup.', 409);
  return domain;
}

function accessSummary(teamTools, domainId, agent, template, capabilities) {
  if (!domainId) return [];
  const { tools, access } = teamTools.view();
  return tools.filter(tool => tool.domainId === domainId).map(tool => {
    const grant = access.find(row => row.agentId === agent?.id && row.id === tool.id);
    const reason = !tool.roles.includes(template.id) ? 'Outside this role'
      : !capabilities.includes('research.read') ? 'Enable research.read on an eligible draft first'
        : !tool.ready ? 'Host sign-in required' : !agent || !canConverse(agent) ? 'Needs activation and an individual grant'
          : grant?.reason || (grant?.stale ? 'Settings changed. Review access again' : grant?.granted ? 'Granted for a selected read' : 'Needs an individual grant');
    return { id: tool.id, target: tool.target, title: tool.title, reason, revision: grant?.revision ?? 0, binding: grant?.binding };
  });
}
export function previewSetup({ domainAPI, teamTools, capacity, workflowEngine }, input) {
  const { store, domains } = domainAPI;
  const data = normalize(input);
  const draft = currentDraft(store, input, data);
  const current = target(domainAPI, data);
  check(data.question, 'Describe your first question.');
  check(current || data.name, 'Name the new Domain.');
  check(current || !domains.list().some(item => sameName(item.name, data.name)), 'This name already belongs to a Domain. Resume it or choose a distinct name.', 409);
  const type = data.type || infer(data.question);
  const { role: suggested, objective: mission } = workTypes.find(job => job.id === type);
  const template = roleTemplates.find(t => t.id === (data.role || suggested));
  const matches = store.list('agents').filter(a => current && a.domainId === current.id && asRole(a) === template.id &&
    !a.guideOnly && ['draft', 'action_required', 'active'].includes(a.state) && localCapabilities.every(c => a.capabilities.includes(c)));
  const chooseAgent = !data.assignment && matches.length > 1;
  const assignment = data.assignment || (matches.length === 1 ? 'agent:' + matches[0].id : 'new');
  const agent = matches.find(a => assignment === 'agent:' + a.id);
  const persona = store.list('personas').find(p => assignment === 'persona:' + p.id && p.roleTemplateId === template.id);
  check(agent || persona || assignment === 'new', 'The assignment is unavailable for this Domain and role. Choose again.', 409);
  if (persona) {
    const existing = store.list('personaAssignments').filter(item => item.personaId === persona.id)
      .some(item => { const a = store.get('agents', item.agentId); return a.domainId === current?.id && a.state !== 'suspended'; });
    check(!existing, 'This persona is already assigned. Select that Agent instead.', 409);
  }
  const taken = store.list('agents').filter(a => a.domainId === current?.id && a.state !== 'suspended');
  let suggestion = template.name;
  for (let i = 2; taken.some(a => sameName(a.name, suggestion)); i++) suggestion = template.name + ' (' + i + ')';
  const name = agent?.name || persona?.name || data.specialistName || suggestion;
  check(agent || !taken.some(a => sameName(a.name, name)),
    'This specialist name is in use. Reuse the Agent or enter a distinct name.', 409);
  check(!data.read || (assignment === 'new' && template.capabilities.includes('research.read')), 'Choose an eligible new specialist to request research.read.');
  const capabilities = agent?.capabilities ?? [...localCapabilities, ...(data.read ? ['research.read'] : [])];
  const squads = current ? store.list('squads').filter(s => s.domainId === current.id && !s.kind) : [];
  const squad = squads.find(s => s.id === (agent ? agent.squadId : data.squadId)) ??
    (!agent && !data.squadId && squads.length === 1 ? squads[0] : null);
  check(agent || squad || !data.squadId, 'Choose a Squad for this assignment.');
  const chooseSquad = !agent && !squad && squads.length > 1;
  const selected = data.resourceIds.map(id => {
    const item = current.resources.find(r => r.id === id);
    return { id, kind: item.kind, name: item.name, clients: item.clients ?? [], checks: item.release?.requiredChecks ?? [], bindingDigest: item.bindingDigest };
  });
  const provider = agent?.provider ?? (persona ? 'codex' : data.provider);
  const budget = provider === 'claude' ? claudeBudget(domainAPI) : null;
  const plan = {
    data, type, chooseAgent, chooseSquad, candidates: matches.map(({ id, name, revision, state }) => ({ id, name, revision, state })),
    role: template.id, roleName: template.name,
    domain: { name: current?.name ?? data.name, id: current?.id, revision: current?.revision,
      objective: current ? current.objective : data.objective || mission },
    selected, draftId: draft?.id, expectedRevision: draft?.revision,
    squad: squad ? { id: squad.id, name: squad.name, revision: squad.revision } : { name: agent ? 'Existing assignment' : 'Project team' },
    specialist: { name, agentId: agent?.id, revision: agent?.revision, personaId: persona?.id, personaRevision: persona?.revision,
      mission: agent?.purpose || persona?.purpose || (template.id === suggested ? mission : template.description),
      state: agent?.state ?? 'draft', capabilities, provider, budget, runtime: agent?.runtime ?? 'docker-microvm',
      outputs: agent?.allowedOutputs ?? template.allowedOutputs, canAsk: canUseSpecialist(domainAPI, agent),
      blocked: agent?.provisioning?.blockedReasons ?? [] },
    tools: accessSummary(teamTools, current?.id, agent, template, capabilities)
  };
  // Capacity is volatile and advisory. The ordinary Ask/activation commands
  // recheck live capacity, authority and runtime readiness before any call.
  return { ...plan, previewDigest: digest(plan), capacity: capacity?.conflict({ domainId: current?.id })?.reason ?? null,
    coordinator: workflowEngine?.state ?? 'unconfigured' };
}

export function setupCommand(context, action, input, key) {
  const { domainAPI, teamTools } = context;
  const { store, domains } = domainAPI;
  check(typeof key === 'string' && key.length >= 8 && key.length <= 160, 'Provide a command key.');
  check(['save', 'install'].includes(action), 'Choose a supported setup action.');
  return store.command('setup:' + action + ':' + key, input, () => {
    const data = normalize(input);
    const draft = currentDraft(store, input, data);
    const write = fields => draft ? store.put('setupDrafts', { id: draft.id, ...fields }, draft.revision) : store.create('setupDrafts', fields);
    if (action === 'save') {
      target(domainAPI, data);
      const saved = write({ data });
      return { draftId: saved.id, revision: saved.revision };
    }
    const plan = previewSetup(context, input);
    check(input.previewDigest === plan.previewDigest, 'Setup changed. Preview the current assignment again.', 409);
    check(!plan.chooseAgent && !plan.chooseSquad, 'Resolve the assignment before creating a draft.');
    const domainId = plan.domain.id ?? domains.create({ name: plan.domain.name, objective: plan.domain.objective }).id;
    const { specialist: person } = plan;
    let agentId = person.agentId;
    if (!agentId) {
      const squadId = plan.squad.id ?? domains.addSquad(domainId, { name: plan.squad.name }).id;
      if (person.personaId) {
        agentId = teamTools.assign({ domainId, squadId, personaId: person.personaId, expectedRevision: person.personaRevision }).agentId;
      } else {
        const configuration = domainAPI.draft({ name: person.name, purpose: person.mission, roleTemplateId: plan.role,
          runtime: person.runtime, provider: person.provider, capabilities: person.capabilities, domainId, squadId,
          boundaries: 'Use only supplied evidence and individually authorized reads. Return results to the owner for review.' });
        agentId = store.create('agents', configuration).id;
      }
    }
    const result = { domainId, agentId, type: plan.type };
    const saved = write({ data, result });
    return { ...result, draftId: saved.id };
  });
}

export async function handleSetup(request, pathname, context) {
  const { json, response, body } = context;
  if (request.method === 'GET' && pathname === '/api/setup') {
    json(response, 200, workspace(context));
    return true;
  }
  const action = pathname.match(/^\/api\/setup\/(reconnect|save|preview|install|review-job|install-job)$/)?.[1];
  if (request.method !== 'POST' || !action) return false;
  const input = await body(request);
  if (action === 'review-job') json(response, 200, reviewJob(context.domainAPI.store, input));
  else if (action === 'install-job') json(response, 200, installJob(context.domainAPI.store, input, request.headers['idempotency-key']));
  else if (action === 'reconnect') json(response, 200, checkWorkspace(context.reconnect, input.id));
  else if (action === 'preview') json(response, 200, previewSetup(context, input));
  else {
    const { result, duplicate } = setupCommand(context, action, input, request.headers['idempotency-key']);
    json(response, 200, { ...result, duplicate });
  }
  return true;
}
