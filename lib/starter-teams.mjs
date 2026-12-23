import { AppError, digest } from './store.mjs';
import { roleTemplates } from './agent-policy.mjs';
import { shortText } from './domains.mjs';
import { createSkill } from './skills.mjs';
import { publicSourceUrl } from './research-sources.mjs';

// The catalogue contains instructions and role references only. The installer
// resolves them against this Domain and uses the ordinary Agent and Workflow APIs.
const starters = [
  { id: 'software', name: 'Software product', squad: 'Product',
    description: 'Scope a feature, review a visual design or take a technical issue directly to a Developer.',
    members: [
      { role: 'product-manager', skill: 'Scope a product change', parts: ['clarify', 'plan'],
        instructions: 'Describe the user, their problem, a measurable outcome, non-goals and testable acceptance criteria. Separate facts from open decisions in a product brief.' },
      { role: 'designer', skill: 'Design a user journey', parts: ['document'],
        instructions: 'Use the product brief. Supply PNG or JPEG mockups, accessibility and responsive states, component specifications, design tokens and acceptance checks. Identify changes that require code.' },
      { role: 'developer', skill: 'Plan a technical change', parts: ['investigate', 'plan'],
        instructions: 'Identify the smallest change that addresses the reported problem. Explain dependencies, file boundaries, tests and rollback. Flag missing evidence before preparing edits.' }
    ],
    workflows: [
      { name: 'From product brief to design', roles: ['product-manager', 'designer'],
        objective: 'Define a useful change and review the proposed experience before Developer planning.' },
      { name: 'Developer assessment', roles: ['developer'],
        objective: 'Investigate a technical request directly and propose a testable implementation plan for owner review.' }
    ] },
  { id: 'editorial', name: 'Editorial', squad: 'Editorial',
    description: 'Research topics, prepare an editorial proposal and draft social copy for a published article.',
    members: [
      { role: 'researcher', skill: 'Find evidence for topics', parts: ['investigate'],
        instructions: 'Use only supplied evidence and approved sources. Identify up to three relevant topics with citations, dates and uncertainty. Report gaps when evidence is missing.' },
      { role: 'content-editor', skill: 'Shape an editorial proposal', parts: ['document'],
        instructions: 'Turn the research handoff into up to three distinct proposals. Include a reader, angle, outline and supporting sources for each. Leave selection to the owner.' },
      { role: 'social-manager', skill: 'Draft channel copy', parts: ['clarify'],
        instructions: 'Use the verified article and URL supplied by the owner. If missing, ask for them. Prepare separate X and LinkedIn drafts with a clear takeaway and link. Never post.' }
    ],
    workflows: [
      { name: 'Prepare editorial proposals', roles: ['researcher', 'content-editor'],
        objective: 'Compare evidence-backed article ideas and let the owner choose one.' },
      { name: 'Social drafts for a published article', roles: ['social-manager'],
        objective: 'Prepare X and LinkedIn copy for owner review after verifying the published article.' }
    ] }
];

function check(condition, message) {
  if (!condition) throw new AppError(400, 'invalid_starter', message);
}
function availableName(name, existing) {
  const taken = new Set(existing.map(item => item.name.toLowerCase()));
  let candidate = name;
  for (let n = 2; taken.has(candidate.toLowerCase()); n++) candidate = name + ' (' + n + ')';
  return candidate;
}
function memberPlan(member, agents, skills, provider, selected, options) {
  const template = roleTemplates.find(t => t.id === member.role);
  const capabilities = ['context.read', 'artifact.write'];
  if (member.role === 'researcher' && options.sourceUrls.length) capabilities.push('research.read');
  if (member.role === 'developer' && options.repositoryBindingId) capabilities.push('code.prepare');
  if (member.role === 'social-manager') capabilities.push('social.draft');
  const candidates = agents.filter(a => !a.guideOnly && ['draft', 'active'].includes(a.state) &&
    (a.roleTemplateSnapshot?.baseRoleTemplateId ?? a.roleTemplateId) === member.role &&
    capabilities.every(c => a.capabilities.includes(c)) && (member.role !== 'designer' ||
      a.allowedOutputs.some(output => ['mockup', 'annotated-screenshot'].includes(output))));
  const existing = selected ? candidates.find(a => a.id === selected) : candidates.length === 1 ? candidates[0] : null;
  check(!selected || selected === 'new' || existing, 'Select an eligible Agent in this Domain.');
  const skillName = availableName(member.skill, skills.filter(skill => skill.agentId === existing?.id));
  return {
    role: member.role, roleName: template.name, name: existing?.name ?? availableName(template.name, agents),
    provider: existing?.provider ?? provider, runtime: existing?.runtime ?? 'docker-microvm',
    capabilities, granted: existing?.capabilities ?? capabilities, state: existing?.state ?? 'draft',
    agentId: existing?.id, revision: existing?.revision, choose: !selected && candidates.length > 1,
    candidates: candidates.map(a => ({ id: a.id, name: a.name, state: a.state })),
    skill: { name: skillName, instructions: member.instructions, parts: member.parts }
  };
}

export function previewStarter({ domains, store }, input) {
  const starter = starters.find(s => s.id === input?.starterId);
  check(starter, 'Choose a starter team.');
  const provider = input.provider ?? 'codex';
  check(['codex', 'claude'].includes(provider), 'Choose a supported provider.');
  check(Boolean(input.domain) !== Boolean(input.domainId), 'Choose one new or existing Domain.');
  const current = input.domainId ? domains.get(shortText(input.domainId, 'Domain ID')) : null;
  check(current?.enabled !== false && !['suspended', 'retired'].includes(current?.status), 'Select an available Domain.');
  const domain = current ? { id: current.id, revision: current.revision, name: current.name, objective: current.objective } : {
    name: shortText(input.domain.name, 'Domain name'), objective: shortText(input.domain.objective, 'Objective', 4000),
    description: shortText(input.domain.description, 'Description', 4000, true)
  };
  const inDomain = kind => current ? store.list(kind).filter(record => record.domainId === domain.id) : [];
  const installed = inDomain('starterTeams').some(record => record.starterId === starter.id);
  const repositories = (current?.resources ?? []).filter(r => r.kind === 'repository' && r.enabled && r.repositoryPath && r.bindingDigest)
    .map(r => ({ id: r.id, name: r.name || r.id, bindingDigest: r.bindingDigest }));
  const repositoryBindingId = input.repositoryBindingId || undefined;
  check(!repositoryBindingId || (starter.id === 'software' && repositories.some(r => r.id === repositoryBindingId)),
    'Select an enabled repository in this Domain.');
  const sources = input.sourceUrls ?? [];
  check(Array.isArray(sources) && sources.length <= 50 && (!sources.length || starter.id === 'editorial'), 'Choose up to 50 editorial sources.');
  const sourceUrls = [...new Set(sources.map(url => publicSourceUrl(shortText(url, 'Public source URL', 2048)).href))];
  const agents = inDomain('agents'), skills = inDomain('skills'), workflows = inDomain('workflows');
  const squad = inDomain('squads').find(s => s.name.toLowerCase() === starter.squad.toLowerCase() && !s.kind);
  const members = starter.members.map(member => memberPlan(member, agents, skills, provider, input.agentIds?.[member.role], { repositoryBindingId, sourceUrls }));
  const plan = {
    starterId: starter.id, name: starter.name, installed, domain, members, repositories, repositoryBindingId, sourceUrls,
    squad: { id: squad?.id, name: squad?.name ?? starter.squad, objective: starter.description },
    workflows: starter.workflows.map(workflow => {
      const prepare = repositoryBindingId && workflow.roles.includes('developer');
      const goal = prepare ? 'Prepare the smallest testable patch in the selected repository for owner review.' : workflow.objective;
      return { ...workflow, name: availableName(prepare ? 'Prepare a technical change' : workflow.name, workflows),
        objective: domain.objective ? goal + '\nDomain objective: ' + domain.objective : goal };
    })
  };
  return { ...plan, previewDigest: digest(plan) };
}

function saveWorkflow(api, plan, domainId, workflow, members) {
  const steps = workflow.roles.map(role => {
    const member = members.find(m => m.role === role);
    const step = { id: role, name: member.skill.name, kind: 'agent', agentId: member.agentId, skillId: member.skill.id,
      capabilities: member.capabilities, instructions: 'Apply the selected Skill to the approved objective. Make missing inputs explicit.' };
    if (role === 'designer') step.outputContract = { mediaTypes: ['text/markdown', 'application/json', 'image/png', 'image/jpeg'] };
    if (role === 'developer' && plan.repositoryBindingId) {
      step.name = 'Prepare a technical change';
      step.repositoryBindingId = plan.repositoryBindingId;
      step.instructions += ' Prepare a minimal patch and verification evidence. Leave application and release to the owner.';
    }
    if (role === 'researcher' || role === 'content-editor') step.outputContract = {
      requiredFields: role === 'researcher' && plan.sourceUrls.length ? ['summary', 'topics', 'citations'] : ['summary', 'topics']
    };
    return step;
  });
  steps.push({ id: 'owner-review', name: 'Owner review', kind: 'owner-review', instructions: 'Review the evidence and decide what happens next.' });
  return api.workflows.saveDraft({ domainId, name: workflow.name, objective: workflow.objective, steps,
    ...(plan.sourceUrls.length && workflow.roles.includes('researcher') ? { sourcePolicy: { urls: plan.sourceUrls } } : {}) });
}

export function installStarter(api, input, key) {
  check(typeof key === 'string' && key.length >= 8 && key.length <= 160, 'Provide a unique command key.');
  const { store, domains } = api;
  return store.command('starter:' + key, input, () => {
    const plan = previewStarter(api, input);
    if (input.previewDigest !== plan.previewDigest) throw new AppError(409, 'starter_changed', 'The team changed. Preview the current setup again.');
    check(!plan.installed, 'This starter team is already installed in this Domain.');
    check(!plan.members.some(m => m.choose), 'Choose an Agent for each step or create a new draft.');
    const domainId = plan.domain.id ?? domains.create(plan.domain).id;
    const squadId = plan.squad.id ?? domains.addSquad(domainId, plan.squad).id;
    const members = plan.members.map(member => {
      const agentId = member.agentId ?? store.create('agents', api.draft({
        domainId, squadId, roleTemplateId: member.role, name: member.name, provider: member.provider,
        runtime: member.runtime, capabilities: member.capabilities, purpose: member.skill.instructions,
        boundaries: 'Work within the supplied Domain context. Stop for owner review before any release or external action.'
      })).id;
      const skill = createSkill(store, domainId, { ...member.skill, agentId }, { allowDraft: true });
      return { ...member, agentId, skill };
    });
    const workflowIds = plan.workflows.map(workflow => saveWorkflow(api, plan, domainId, workflow, members).id);
    return store.create('starterTeams', { starterId: plan.starterId, domainId, squadId, workflowIds,
      members: members.map(m => ({ role: m.role, agentId: m.agentId, skillId: m.skill.id })) }, domainId + ':' + plan.starterId);
  });
}

export async function handleStarterTeams(request, pathname, { body, json, response, domainAPI }) {
  if (request.method === 'GET' && pathname === '/api/starter-teams') {
    json(response, 200, { starters: starters.map(({ id, name, description }) => ({ id, name, description })) });
    return true;
  }
  if (request.method !== 'POST' || !['/api/starter-teams/preview', '/api/starter-teams/install'].includes(pathname)) return false;
  const input = await body(request);
  if (pathname.endsWith('/preview')) json(response, 200, { preview: previewStarter(domainAPI, input) });
  else {
    const { result, duplicate } = installStarter(domainAPI, input, request.headers['idempotency-key']);
    json(response, duplicate ? 200 : 201, { team: result, duplicate });
  }
  return true;
}
