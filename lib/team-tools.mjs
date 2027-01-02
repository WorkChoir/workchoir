import { AppError, digest } from './store.mjs';
import { compileAgentPolicy } from './agent-policy.mjs';
import { canConverse } from './skills.mjs';
import { catalog, readTool } from './team-tools-mcp.mjs';

const requireValue = (ok, message, status = 400) => {
  if (!ok) throw new AppError(status, 'team_access', message);
};
const grantKey = (agentId, id) => digest([agentId, id]);
const available = tool => Boolean(process.env[tool.tokenEnv]?.trim());

export class TeamTools {
  constructor({ store, domains, domainAPI, tools = [], fetch = globalThis.fetch }) {
    Object.assign(this, { store, domains, domainAPI, fetch });
    this.tools = catalog(structuredClone(tools));
  }

  reason(agent, tool) {
    if (!tool || agent.domainId !== tool.domainId || !this.domains.get(agent.domainId).enabled) return 'Unavailable in this Domain';
    if (!canConverse(agent)) return 'Requires an active specialist with conversation access';
    const policy = compileAgentPolicy(agent);
    if (!tool.roles.includes(policy.baseRoleTemplateId)) return 'This role is outside the configured tool scope';
    if (!policy.capabilities.includes('research.read')) return 'Requires research.read on the Agent assignment';
    if (!available(tool)) return 'Host sign-in required';
    return '';
  }

  // Bind the owner decision to the exact connector settings and Agent revision.
  // Refreshes, reconfiguration, suspension and re-granting cannot revive old pins.
  access(agent, tool, grant) {
    const reason = this.reason(agent, tool);
    const binding = digest(tool);
    const current = grant?.agentRevision === agent.revision && grant.binding === binding;
    return { id: tool.id, agentId: agent.id, revision: grant?.revision || 0, binding, reason,
      granted: !reason && current && grant.allowed, authorized: Boolean(grant?.allowed), stale: Boolean(grant?.allowed && !current) };
  }

  view() {
    const intake = new Map(this.store.db.prepare("SELECT id, payload ->> '$.domainId' domainId, payload ->> '$.intake.subject' subject FROM platform_records WHERE type='conversations' AND payload ->> '$.intake.subject' IS NOT NULL").all().map(row => [row.subject, row]));
    const grants = new Map(this.store.list('toolGrants').map(g => [g.id, g]));
    const tools = this.tools.map(tool => ({
      id: tool.id, domainId: tool.domainId, kind: tool.kind, name: tool.name, title: tool.title,
      target: tool.target, roles: tool.roles, ready: available(tool),
      ...(['linear','slack'].includes(tool.kind) && { conversationId:intake.get(digest([tool.domainId,tool.kind,tool.scope]))?.id })
    }));
    const access = this.store.list('agents').flatMap(agent => this.tools.filter(t => t.domainId === agent.domainId)
      .map(t => this.access(agent, t, grants.get(grantKey(agent.id, t.id)))));
    return { tools, access, personas: this.store.list('personas'), assignments: this.store.list('personaAssignments') };
  }

  choices(domainId) {
    const tools = new Map(this.tools.filter(t => t.domainId === domainId).map(t => [t.id, t]));
    if (!tools.size) return [];
    const agents = new Map(this.store.list('agents').filter(a => a.domainId === domainId).map(a => [a.id, a]));
    const choices = [];
    for (const grant of this.store.list('toolGrants')) {
      const t = tools.get(grant.toolId), a = agents.get(grant.agentId);
      if (a && t && grant.id === grantKey(a.id, t.id) && this.access(a, t, grant).granted) {
        choices.push({ id: t.id, agentId: a.id, title: t.name + ' · ' + t.title, target: t.target, revision: grant.revision });
      }
    }
    return choices;
  }

  command(input, key) {
    requireValue(typeof key === 'string' && key.length >= 8 && key.length <= 160 && input && typeof input === 'object', 'Provide a team command and unique key.');
    const { result, duplicate } = this.store.command('team:' + key, input, () => {
      if (input.action === 'assign') return this.assign(input);
      requireValue(typeof input.agentId === 'string', 'Choose an Agent.');
      const agent = this.store.get('agents', input.agentId);
      requireValue(agent.revision === input.expectedRevision, 'This Agent changed. Reload the roster.', 409);
      if (input.action === 'persona') {
        requireValue(!agent.guideOnly, 'The documentation Agent stays in its own Domain.', 403);
        requireValue(typeof input.name === 'string' && input.name.trim() && input.name.length <= 100 &&
          typeof input.purpose === 'string' && input.purpose.trim() && input.purpose.length <= 8000, 'Enter a persona name and mission.');
        requireValue(!this.store.list('personas').some(p => p.name.toLowerCase() === input.name.trim().toLowerCase()), 'Choose a unique persona name.', 409);
        const persona = this.store.create('personas', { name: input.name.trim(), purpose: input.purpose.trim(),
          roleTemplateId: agent.roleTemplateId, roleTemplateRevision: agent.roleTemplateRevision });
        this.store.create('personaAssignments', { agentId: agent.id, personaId: persona.id }, agent.id);
        return { personaId: persona.id };
      }
      requireValue(['grant', 'revoke'].includes(input.action), 'Choose a supported team action.');
      const tool = this.tools.find(t => t.id === input.toolId && t.domainId === agent.domainId);
      requireValue(tool, 'Choose a configured tool in this Domain.', 403);
      const id = grantKey(agent.id, tool.id);
      const before = this.store.list('toolGrants').find(g => g.id === id);
      const state = this.access(agent, tool, before);
      requireValue(state.revision === input.grantRevision && state.binding === input.binding, 'The connection or access changed. Review it again.', 409);
      const allowed = input.action === 'grant';
      if (allowed) requireValue(!state.reason, state.reason, 403);
      const data = { agentId: agent.id, domainId: agent.domainId, agentRevision: agent.revision, toolId: tool.id, binding: state.binding, allowed };
      const saved = before ? this.store.put('toolGrants', { ...data, id }, before.revision) : this.store.create('toolGrants', data, id);
      return { revision: saved.revision, allowed };
    });
    return { ...result, duplicate };
  }

  assign(input) {
    requireValue(typeof input.personaId === 'string' && typeof input.domainId === 'string' && typeof input.squadId === 'string' && input.squadId, 'Choose the persona, Domain and Squad.');
    const persona = this.store.get('personas', input.personaId);
    requireValue(persona.revision === input.expectedRevision, 'This persona changed. Review it again.', 409);
    const role = this.domainAPI.templates().find(t => t.id === persona.roleTemplateId);
    requireValue(role && role.revision === persona.roleTemplateRevision, 'The persona role changed. Review the company role.', 409);
    const existing = this.store.list('personaAssignments').filter(a => a.personaId === persona.id)
      .map(a => this.store.get('agents', a.agentId));
    requireValue(!existing.some(a => a.domainId === input.domainId && a.state !== 'suspended'), 'This persona already has an assignment in the Domain.', 409);
    // No original Agent context, tools, grants, skills or runtime settings travel.
    const draft = this.domainAPI.draft({ name: persona.name, purpose: persona.purpose, roleTemplateId: role.id,
      domainId: input.domainId, squadId: input.squadId, runtime: 'docker-microvm', provider: 'codex',
      capabilities: role.capabilities.filter(c => ['context.read', 'artifact.write'].includes(c)) });
    const agent = this.store.create('agents', draft);
    this.store.create('personaAssignments', { agentId: agent.id, personaId: persona.id }, agent.id);
    return { agentId: agent.id };
  }

  authorize(domainId, agentId, toolId, revision) {
    const tool = this.tools.find(t => t.id === toolId && t.domainId === domainId);
    requireValue(tool && typeof agentId === 'string', 'Choose a tool assigned in this Domain.', 403);
    const agent = this.store.get('agents', agentId);
    const grant = this.store.list('toolGrants').find(g => g.id === grantKey(agent.id, toolId));
    const state = this.access(agent, tool, grant);
    requireValue(state.granted && state.revision === revision, 'Tool access changed. Review permissions and send a new question.', 403);
    return tool;
  }

  async read(domainId, agentId, { id, revision }) {
    const check = () => this.authorize(domainId, agentId, id, revision);
    const tool = check();
    const values = await readTool(tool, this.fetch, check);
    check();
    return { name: tool.name, title: tool.title, target: tool.target, observedAt: new Date().toISOString(), values };
  }
}
