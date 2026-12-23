import { AppError } from './store.mjs';
import { roleTemplates, validateAgentDraft, validateRoleTemplate } from './agent-policy.mjs';
import { RuntimeManager } from './agent-runtime.mjs';
import { WorkflowService } from './domain-workflows.mjs';
import { sourceCatalog } from './research-sources.mjs';

export class DomainAPI {
  constructor({ store, domains, dataDir, runtimeConfig = {}, runtime, workflows, capacity }) {
    this.store = store; this.domains = domains; this.activating = new Set();
    this.runtime = runtime ?? new RuntimeManager({ dataDir, store, config: runtimeConfig });
    this.workflows = workflows ?? new WorkflowService({ store, capacity, runtime: this.runtime, domainFor: id => domains.get(id) });
  }
  snapshot() {
    const domainWorkflows = this.store.list('workflows').map(workflow => ({ ...workflow, ...(workflow.activeRevisionId ? { activeDefinition: this.store.get('workflowRevisions', workflow.activeRevisionId).definition } : {}) }));
    const supplements = new Map(this.store.list('reviewImages').map(record => [record.handoffId, record]));
    const workflowRuns = this.store.list('workflowRuns').map(run => {
      const images = supplements.get(run.results?.at(-1)?.handoffId);
      const review = run.status === 'waiting_review' ? run.reviewDigest :
        ['accepted', 'rejected'].includes(run.status) ? run.decisions?.at(-1)?.actionDigest : null;
      return review && images && images.runId === run.id && images.domainId === run.domainId && images.reviewDigest === review
        ? { ...run, reviewImages: images.files } : run;
    });
    return { publications: this.store.list('publications'), agents: this.store.list('agents'), roleTemplates: this.templates(), domainWorkflows, workflowRuns, recommendations: this.store.list('recommendations'), schedules: this.store.list('schedules'), sourceCatalog, executionCapacity: this.store.list('workflowSlots').find(slot => slot.id === 'global') ?? null };
  }
  templates() { return [...roleTemplates, ...this.store.list('roleTemplates')]; }
  async profiles() {
    return Promise.all(['local', 'docker-microvm', 'docker-cloud'].map(async id => ({ id, name: { local: 'Local session', 'docker-microvm': 'Docker microVM', 'docker-cloud': 'Docker Cloud' }[id], providers: await Promise.all(['codex', 'claude'].map(async provider => ({ provider, ...await this.runtime.readiness(id, provider) }))) })));
  }
  draft(input) {
    const domain = this.domains.get(input.domainId);
    const normalized = validateAgentDraft(input, { domain, squads: this.store.list('squads'), templates: this.templates() });
    return { ...normalized, state: 'draft' };
  }
  async handle(request, pathname, { body, json, response }) {
    const send = (value, status = 200) => { json(response, status, value); return true; };
    const key = request.headers['idempotency-key'];
    const command = (scope, input, operation) => {
      if (typeof key !== 'string' || key.length < 8 || key.length > 160) throw new AppError(400, 'invalid_idempotency_key', 'Provide a unique command key.');
      return this.store.command(`${scope}:${key}`, input, operation);
    };
    if (request.method === 'GET' && pathname === '/api/runtimes') return send({ runtimeProfiles: await this.profiles() });
    if (request.method === 'GET' && pathname === '/api/agents') return send({ agents: this.store.list('agents'), roleTemplates: this.templates() });
    if (request.method === 'POST' && pathname === '/api/role-templates') {
      const input = await body(request);
      const receipt = command('role-template', input, () => this.store.create('roleTemplates', { ...validateRoleTemplate(input), companyId: 'personal' }));
      return send({ roleTemplate: receipt.result, duplicate: receipt.duplicate }, receipt.duplicate ? 200 : 201);
    }
    if (request.method === 'POST' && pathname === '/api/agents') {
      const input = await body(request);
      const receipt = command('agent', input, () => this.store.create('agents', this.draft(input)));
      return send({ agent: this.store.get('agents', receipt.result.id), duplicate: receipt.duplicate }, receipt.duplicate ? 200 : 201);
    }
    const agentMatch = pathname.match(/^\/api\/agents\/([^/]+)\/(draft|preview|activate|suspend)$/);
    if (request.method === 'POST' && agentMatch) {
      const [, id, action] = agentMatch; const agent = this.store.get('agents', decodeURIComponent(id)); const input = await body(request);
      if (action === 'preview') return send({ agent, preview: await this.runtime.preview(agent) });
      if (agent.revision !== input.expectedRevision) throw new AppError(409, 'revision_conflict', 'This Agent changed. Reload and preview it again.');
      if (action === 'draft') {
        if (Boolean(agent.guideOnly) !== Boolean(input.guideOnly)) throw new AppError(409, 'guide_agent_binding', 'Create a separate Agent to change the documentation boundary.');
        if (this.activating.has(agent.id) || !['draft', 'action_required'].includes(agent.state)) throw new AppError(409, 'agent_active', 'Only an unactivated draft can be edited. Suspend active authority before configuring a replacement.');
        if (input.domainId !== agent.domainId) throw new AppError(409, 'domain_immutable', 'An Agent cannot move between Domains.');
        const updated = this.store.put('agents', { ...agent, ...this.draft(input) }, input.expectedRevision);
        return send({ agent: updated });
      }
      if (action === 'suspend') {
        const updated = this.store.put('agents', { ...agent, state: 'suspended' }, input.expectedRevision);
        // Revocation applies to live attempts as well as the provisioning probe.
        const owned = this.store.list('environments').filter(item => item.agentId === agent.id && item.createStarted);
        const environments = await Promise.all(owned.map(item => this.runtime.stop(item.id)));
        return send({ agent: updated, environments, executionStopped: environments.every(item => item.executionStopped) });
      }
      if (this.activating.has(agent.id)) throw new AppError(409, 'provisioning_busy', 'This Agent is already being provisioned.');
      if (!['draft', 'action_required'].includes(agent.state)) throw new AppError(409, 'agent_active', 'This Agent is already activated or suspended.');
      this.activating.add(agent.id);
      try {
        const environment = await this.runtime.provision(agent, input.approvedDigest);
        if (this.store.get('agents', agent.id).revision !== agent.revision) { await this.runtime.stop(agent); throw new AppError(409, 'revision_conflict', 'Agent authority changed during provisioning. The environment was stopped.'); }
        const updated = this.store.put('agents', { ...agent, state: environment.ready ? 'active' : 'action_required', environmentId: environment.id, provisioning: { state: environment.state, blockedReasons: environment.blockedReasons ?? [] } }, agent.revision);
        return send({ agent: updated, environment });
      } finally { this.activating.delete(agent.id); }
    }
    if (request.method === 'POST' && pathname === '/api/domain-workflows/preview') {
      const input = await body(request); return send({ preview: this.workflows.preview(input.draft ?? input) });
    }
    if (request.method === 'POST' && pathname === '/api/domain-workflows') {
      const input = await body(request);
      const receipt = command('workflow', input, () => this.workflows.saveDraft(input.draft ?? input));
      return send({ workflow: this.store.get('workflows', receipt.result.id), duplicate: receipt.duplicate }, receipt.duplicate ? 200 : 201);
    }
    const workflowMatch = pathname.match(/^\/api\/domain-workflows\/([^/]+)\/(activate|run|draft|pause-schedule)$/);
    if (request.method === 'POST' && workflowMatch) {
      const [, rawId, action] = workflowMatch; const id = decodeURIComponent(rawId), input = await body(request);
      if (action === 'activate') return send({ workflow: this.workflows.activate(id, input) });
      if (action === 'draft') return send({ workflow: this.workflows.saveDraft(input.draft, { id, expectedRevision: input.expectedRevision }) });
      if (action === 'pause-schedule') return send({ schedule: this.workflows.pauseSchedule(id, input) });
      return send({ run: this.workflows.start(id, { idempotencyKey: key, input: input.input ?? {} }) }, 202);
    }
    const runMatch = pathname.match(/^\/api\/workflow-runs\/([^/]+)$/);
    if (request.method === 'GET' && runMatch) return send({ run: this.workflows.getRun(decodeURIComponent(runMatch[1])) });
    return false;
  }
}
