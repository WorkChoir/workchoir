import test from 'node:test';
import assert from 'node:assert/strict';
import { roleTemplates, validateAgentDraft, validateRoleTemplate, compileAgentPolicy, assertCapability } from '../lib/agent-policy.mjs';

const domain = { id: 'blog', enabled: true };
const input = { name: 'Research', domainId: 'blog', purpose: 'Prepare cited topic proposals', roleTemplateId: 'researcher', provider: 'codex', runtime: 'docker-microvm' };

test('draft normalizes template grants and fixed limits without preserving arbitrary input', () => {
  const draft = validateAgentDraft({ ...input, boundaries: ['No publishing'], secret: 'must-not-persist', state: 'active' }, { domain });
  assert.deepEqual(draft.capabilities, ['research.read', 'context.read', 'artifact.write']);
  assert.equal(draft.boundaries, 'No publishing');
  assert.deepEqual(draft.limits, { stepTimeoutMinutes: 20, reworkCycles: 2 });
  assert.equal(draft.secret, undefined);
  assert.equal(draft.state, undefined);
});

test('Domain and Squad authority cannot cross Domain boundaries', () => {
  assert.throws(() => validateAgentDraft({ ...input, domainId: 'other' }, { domain }), { code: 'invalid_domain' });
  assert.throws(() => validateAgentDraft({ ...input, squadId: 'squad' }, { domain, squads: [{ id: 'squad', domainId: 'other' }] }), { code: 'invalid_squad' });
  assert.throws(() => validateAgentDraft(input, { domain: { ...domain, enabled: false } }), { code: 'invalid_domain' });
});

test('developer publishing and designer source modification are denied even in persisted records', () => {
  for (const [roleTemplateId, capability] of [['developer', 'social.publish'], ['designer', 'code.prepare'], ['designer', 'git.release']]) {
    assert.throws(() => validateAgentDraft({ ...input, roleTemplateId, capabilities: [capability] }, { domain }), { code: 'capability_denied' });
    assert.throws(() => compileAgentPolicy({ ...input, roleTemplateId, capabilities: [capability], policy: { approved: true } }), { code: 'capability_denied' });
  }
});

test('narrowed capabilities stay narrowed and unknown grants never become authority', () => {
  const agent = validateAgentDraft({ ...input, capabilities: ['context.read'] }, { domain });
  assert.throws(() => assertCapability(agent, 'artifact.write'), { code: 'capability_denied' });
  assert.throws(() => validateAgentDraft({ ...input, capabilities: ['shell.root'] }, { domain }), { code: 'capability_denied' });
  assert.ok(roleTemplates.every(role => role.capabilities.every(capability => !role.deniedCapabilities.includes(capability))));
});

test('publishing requires a trusted exact owner approval, including bytes and destination', () => {
  const agent = { ...validateAgentDraft({ ...input, roleTemplateId: 'social-manager', capabilities: ['social.publish'] }, { domain }), id: 'agent' };
  const context = { trustedBroker: true, runId: 'run', stepId: 'step', artifactDigest: 'a'.repeat(64), resourceId: 'linkedin', operation: 'publish', now: 1000 };
  const approval = { ...context, state: 'approved', actorRole: 'owner', agentId: agent.id, domainId: agent.domainId, capability: 'social.publish', expiresAt: new Date(5000).toISOString() };
  assertCapability(agent, 'social.publish', { ...context, approval });
  for (const alteration of [{ trustedBroker: false }, { artifactDigest: 'changed' }, { resourceId: 'other' }, { now: 5001 }, { approval: { ...approval, actorRole: 'agent' } }, { approval: { ...approval, state: 'revoked' } }]) {
    assert.throws(() => assertCapability(agent, 'social.publish', { ...context, approval, ...alteration }), { code: 'exact_approval_required' });
  }
  assert.throws(() => assertCapability(agent, 'social.publish'), { code: 'exact_approval_required' });
});

test('company templates pin a narrowed base role and cannot broaden outputs or grants', () => {
  const template = { ...validateRoleTemplate({ name: 'Blog researcher', baseRoleTemplateId: 'researcher', capabilities: ['context.read', 'artifact.write'], allowedOutputs: ['research-note'] }), id: 'custom-role', revision: 1 };
  const agent = validateAgentDraft({ ...input, roleTemplateId: template.id }, { domain, templates: [...roleTemplates, template] });
  assert.deepEqual(compileAgentPolicy(agent).allowedOutputs, ['research-note']);
  assert.equal(compileAgentPolicy(agent).baseRoleTemplateId, 'researcher');
  assert.throws(() => validateRoleTemplate({ ...template, capabilities: ['code.prepare'] }), { code: 'capability_denied' });
  assert.throws(() => validateRoleTemplate({ ...template, allowedOutputs: ['patch'] }), { code: 'invalid_role_outputs' });
  assert.throws(() => compileAgentPolicy({ ...agent, roleTemplateRevision: 2 }), { code: 'role_pin_invalid' });
  assert.throws(() => compileAgentPolicy({ ...agent, roleTemplateSnapshot: { ...template, name: 'changed' } }), { code: 'role_pin_invalid' });
});

test('Agent output choices narrow the selected role and remain part of effective policy', () => {
  const agent = validateAgentDraft({ ...input, allowedOutputs: ['research-note'] }, { domain });
  assert.deepEqual(compileAgentPolicy(agent).allowedOutputs, ['research-note']);
  assert.throws(() => validateAgentDraft({ ...input, allowedOutputs: ['patch'] }, { domain }), { code: 'invalid_role_outputs' });
  assert.throws(() => compileAgentPolicy({ ...agent, allowedOutputs: ['patch'] }), { code: 'invalid_role_outputs' });
});
