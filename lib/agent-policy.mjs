import { AppError, digest } from './store.mjs';

export const capabilityIds = Object.freeze(['research.read', 'context.read', 'artifact.write', 'code.prepare', 'git.release', 'social.draft', 'social.publish']);
const definitions = [
  ['researcher', 'Researcher', 'Read approved sources and prepare cited research.', ['research.read', 'context.read', 'artifact.write'], ['research-note', 'topic-proposal']],
  ['product-manager', 'Product Manager', 'Define the customer problem, scope and measurable acceptance criteria.', ['context.read', 'artifact.write'], ['product-brief', 'acceptance-criteria']],
  ['designer', 'Designer', 'Prepare visual proposals and acceptance criteria from read-only context.', ['research.read', 'context.read', 'artifact.write'], ['design-spec', 'mockup', 'annotated-screenshot', 'acceptance-criteria']],
  ['developer', 'Developer', 'Prepare code changes for a separately approved release.', ['research.read', 'context.read', 'artifact.write', 'code.prepare', 'git.release'], ['code-proposal', 'patch', 'test-report']],
  ['content-editor', 'Content editor', 'Turn approved research into content proposals.', ['research.read', 'context.read', 'artifact.write', 'social.draft'], ['content-proposal', 'social-draft']],
  ['social-manager', 'Social manager', 'Prepare social drafts; publishing requires an exact owner approval and a bound broker.', ['research.read', 'context.read', 'artifact.write', 'social.draft', 'social.publish'], ['social-draft', 'publication-receipt']],
];
export const roleTemplates = Object.freeze(definitions.map(([id, name, description, capabilities, allowedOutputs]) => Object.freeze({
  id, name, description, capabilities: Object.freeze(capabilities),
  deniedCapabilities: Object.freeze(capabilityIds.filter(capability => !capabilities.includes(capability))),
  allowedOutputs: Object.freeze(allowedOutputs),
})));

function text(value, label, maximum, optional = false) {
  if (optional && (value === undefined || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > maximum || value.includes('\0')) throw new AppError(400, 'invalid_agent', `${label} must contain 1–${maximum} characters.`);
  return value.trim();
}
function templateFor(id, templates = roleTemplates) {
  const template = templates.find(item => item.id === id);
  if (!template) throw new AppError(400, 'invalid_role', 'Choose a known company role template.');
  return template;
}
function grantsFor(input, template) {
  const grants = input ?? template.capabilities.filter(capability => !['social.publish', 'git.release'].includes(capability));
  if (!Array.isArray(grants) || grants.length > capabilityIds.length || grants.some(item => typeof item !== 'string')) throw new AppError(400, 'invalid_capabilities', 'Capabilities must be a list of known capability IDs.');
  for (const grant of grants) {
    if (!template.capabilities.includes(grant)) throw new AppError(403, 'capability_denied', `The ${template.name} role cannot grant ${grant}.`);
  }
  return capabilityIds.filter(capability => grants.includes(capability));
}
function outputsFor(input, template) {
  const outputs = input ?? template.allowedOutputs;
  if (!Array.isArray(outputs) || !outputs.length || outputs.some(output => !template.allowedOutputs.includes(output))) throw new AppError(400, 'invalid_role_outputs', 'Outputs must be a nonempty subset of the role outputs.');
  return [...new Set(outputs)];
}

export function validateRoleTemplate(input) {
  const base = templateFor(input?.baseRoleTemplateId);
  const capabilities = grantsFor(input.capabilities, base);
  const allowedOutputs = outputsFor(input.allowedOutputs, base);
  const template = { name: text(input.name, 'Role template name', 100), baseRoleTemplateId: base.id,
    purpose: text(input.purpose, 'Role purpose', 8000, true), boundaries: text(input.boundaries, 'Role boundaries', 8000, true),
    capabilities, deniedCapabilities: capabilityIds.filter(capability => !capabilities.includes(capability)), allowedOutputs: [...new Set(allowedOutputs)] };
  return { ...template, configurationDigest: digest(template) };
}

export function isGuideAgent(agent) {
  return agent.guideOnly === true && agent.roleTemplateId === 'researcher' &&
    agent.runtime === 'docker-microvm' && agent.provider === 'codex' &&
    Array.isArray(agent.capabilities) && agent.capabilities.length === 2 &&
    agent.capabilities.includes('context.read') && agent.capabilities.includes('artifact.write') &&
    agent.allowedOutputs?.length === 1 && agent.allowedOutputs[0] === 'research-note';
}

export function validateAgentDraft(input, { domain, squads = [], templates = roleTemplates } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new AppError(400, 'invalid_agent', 'Provide an Agent configuration.');
  if (input.guideOnly && !isGuideAgent(input)) throw new AppError(403, 'guide_permissions', 'A documentation Agent can only read context and prepare research notes using isolated Codex.');
  if (!domain || domain.id !== input.domainId || (domain.enabled === false && !(domain.guideEnabled === true && isGuideAgent(input)))) throw new AppError(400, 'invalid_domain', 'Select an enabled Domain for the Agent.');
  if (input.squadId && !squads.some(squad => squad.id === input.squadId && squad.domainId === domain.id)) throw new AppError(400, 'invalid_squad', 'The Squad must belong to this Domain.');
  let template = templateFor(input.roleTemplateId, templates);
  const custom = !roleTemplates.some(item => item.id === template.id);
  if (custom) template = { ...validateRoleTemplate(template), id: template.id, revision: template.revision };
  if (!['codex', 'claude'].includes(input.provider)) throw new AppError(400, 'invalid_provider', 'Select Codex or Claude Code.');
  if (!['local', 'docker-microvm', 'docker-cloud'].includes(input.runtime)) throw new AppError(400, 'invalid_runtime', 'Select a supported runtime profile.');
  const boundaries = Array.isArray(input.boundaries) ? input.boundaries.map(item => text(item, 'Boundary', 1000)).join('\n') : text(input.boundaries, 'Boundaries', 8000, true);
  if (boundaries.length > 8000) throw new AppError(400, 'invalid_agent', 'Boundaries exceed 8,000 characters.');
  if (input.limits && (input.limits.stepTimeoutMinutes !== 20 || input.limits.reworkCycles !== 2)) throw new AppError(400, 'invalid_limits', 'This pilot uses a 20-minute step timeout and at most two rework cycles.');
  const agent = {
    ...(input.guideOnly === true && { guideOnly: true }),
    name: text(input.name, 'Agent name', 100), domainId: domain.id,
    ...(input.squadId ? { squadId: input.squadId } : {}), roleTemplateId: template.id,
    ...(custom ? { roleTemplateRevision: template.revision, roleTemplateSnapshot: template } : {}),
    provider: input.provider, runtime: input.runtime, capabilities: grantsFor(input.capabilities, template),
    purpose: text(input.purpose, 'Purpose', 8000), boundaries,
    allowedOutputs: outputsFor(input.allowedOutputs, template), limits: { stepTimeoutMinutes: 20, reworkCycles: 2 },
  };
  return { ...agent, configurationDigest: digest(agent) };
}

// Recompute on every admission. Persisted/UI-supplied policy digests never grant authority.
export function compileAgentPolicy(agent) {
  if (agent.guideOnly && !isGuideAgent(agent)) throw new AppError(403, 'guide_permissions', 'Review the documentation Agent permissions.');
  let template = roleTemplates.find(item => item.id === agent.roleTemplateId);
  if (!template) {
    const snapshot = agent.roleTemplateSnapshot;
    if (!snapshot || snapshot.id !== agent.roleTemplateId || !Number.isInteger(snapshot.revision) || snapshot.revision !== agent.roleTemplateRevision) throw new AppError(403, 'role_pin_invalid', 'The company role template revision is not pinned.');
    const validated = validateRoleTemplate(snapshot);
    if (validated.configurationDigest !== snapshot.configurationDigest) throw new AppError(403, 'role_pin_invalid', 'The pinned role template changed.');
    template = { ...validated, id: snapshot.id };
  }
  const capabilities = grantsFor(agent.capabilities, template);
  const policy = {
    ...(agent.guideOnly && { guideOnly: true }),
    roleTemplateId: template.id, baseRoleTemplateId: template.baseRoleTemplateId ?? template.id, capabilities,
    deniedCapabilities: capabilityIds.filter(capability => !capabilities.includes(capability)),
    allowedOutputs: outputsFor(agent.allowedOutputs, template),
    requiresOwnerApproval: capabilities.filter(capability => ['social.publish', 'git.release'].includes(capability)),
    filesystem: { context: 'read-only-snapshot', output: 'isolated-attempt-directory', hostRepository: 'not-mounted' },
    credentials: 'model-only', network: 'model-only; research uses approved host snapshots',
    externalActions: 'trusted-broker-only',
  };
  return { ...policy, digest: digest(policy) };
}

// `context` is supplied by the trusted broker after loading an approval record,
// never by the model or directly from an incoming HTTP request.
export function assertCapability(agent, capability, context = {}) {
  const policy = compileAgentPolicy(agent);
  if (!policy.capabilities.includes(capability)) throw new AppError(403, 'capability_denied', `This Agent cannot perform ${capability}.`);
  if (['social.publish', 'git.release'].includes(capability)) {
    const approval = context.approval;
    const fields = ['runId', 'stepId', 'artifactDigest', 'resourceId', 'operation'];
    if (context.trustedBroker !== true || !approval || approval.state !== 'approved' || approval.actorRole !== 'owner'
      || approval.agentId !== agent.id || approval.domainId !== agent.domainId || approval.capability !== capability
      || fields.some(field => typeof context[field] !== 'string' || !context[field] || approval[field] !== context[field])
      || !Number.isFinite(Date.parse(approval.expiresAt)) || Date.parse(approval.expiresAt) <= (context.now ?? Date.now())) {
      throw new AppError(403, 'exact_approval_required', 'This action requires an unexpired owner approval for these exact bytes, destination, operation, and step.');
    }
  }
  return policy;
}
