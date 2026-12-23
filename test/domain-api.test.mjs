import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { digest } from '../lib/store.mjs';

test('Domain API creates repository-free work, narrowed roles and reviewed workflow definitions without exposing worker authority', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'homelab-domain-api-'));
  const agentRuntime = {
    readiness: async () => ({ ready: true, status: 'ready', dimensions: {} }),
    preview: async agent => ({ digest: digest({ id: agent.id, configurationDigest: agent.configurationDigest }), readiness: { ready: true }, blockedReasons: [] }),
    async provision(agent, approvedDigest) { assert.equal(approvedDigest, (await this.preview(agent)).digest); return { id: 'fixture-environment', state: 'ready', ready: true }; },
    stop: async () => ({ state: 'stopped', executionStopped: true })
  };
  const app = await createHomeLab({ dataDir, port: 0, agentRuntime });
  t.after(async () => { await app.close(); await rm(dataDir, { recursive: true, force: true }); });
  const { token } = await (await fetch(app.url + '/api/session')).json();
  let number = 0;
  const api = async (path, body, key = `domain-command-${++number}`) => {
    const response = await fetch(app.url + path, { method: body ? 'POST' : 'GET', headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json', 'Idempotency-Key': key } : {}) }, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, ...await response.json() };
  };
  const created = await api('/api/domains', { name: 'Editorial', objective: 'Prepare useful proposals.', resources: [{ id: 'forged', repositoryPath: '/private' }] }, 'create-domain-1');
  assert.equal(created.status, 201); assert.deepEqual(created.domain.resources, []);
  assert.equal((await api('/api/domains', { name: 'Editorial', objective: 'Prepare useful proposals.', resources: [{ id: 'forged', repositoryPath: '/private' }] }, 'create-domain-1')).domain.id, created.domain.id);
  const domainId = created.domain.id;
  const squad = (await api(`/api/domains/${domainId}/squads`, { name: 'Editorial squad' })).squad;
  const role = await api('/api/role-templates', { name: 'Content researcher', purpose: 'Prepare cited topics.', baseRoleTemplateId: 'researcher', capabilities: ['context.read', 'artifact.write'], boundaries: 'Do not publish.' });
  assert.equal(role.status, 201);
  const input = { domainId, squadId: squad.id, name: 'Research companion', roleTemplateId: role.roleTemplate.id, purpose: 'Prepare bounded content proposals.', provider: 'codex', runtime: 'docker-microvm', capabilities: ['context.read', 'artifact.write'], state: 'active' };
  let agent = (await api('/api/agents', input)).agent;
  assert.equal(agent.state, 'draft'); assert.equal(agent.roleTemplateRevision, 1);
  assert.equal((await api('/api/agents', { ...input, capabilities: ['social.publish'] })).status, 403);
  const preview = (await api(`/api/agents/${agent.id}/preview`, {})).preview;
  agent = (await api(`/api/agents/${agent.id}/activate`, { expectedRevision: agent.revision, approvedDigest: preview.digest })).agent;
  assert.equal(agent.state, 'active');
  assert.equal((await api(`/api/agents/${agent.id}/draft`, { ...input, expectedRevision: agent.revision })).status, 409);
  const draft = { domainId, name: 'Editorial preparation', objective: 'Prepare one reviewable proposal.', steps: [{ id: 'prepare', name: 'Prepare', agentId: agent.id, capabilities: ['context.read', 'artifact.write'], instructions: 'Prepare a proposal.' }, { id: 'review', name: 'Owner review', kind: 'owner-review' }] };
  const workflowPreview = (await api('/api/domain-workflows/preview', { draft })).preview;
  assert.equal(workflowPreview.valid, true);
  const saved = (await api('/api/domain-workflows', { draft })).workflow;
  const workflow = (await api(`/api/domain-workflows/${saved.id}/activate`, { expectedRevision: saved.revision, previewDigest: workflowPreview.digest })).workflow;
  assert.equal(workflow.status, 'active');
  const started = await api(`/api/domain-workflows/${workflow.id}/run`, {}, 'run-editorial-1');
  const replay = await api(`/api/domain-workflows/${workflow.id}/run`, {}, 'run-editorial-1');
  assert.equal(started.run.id, replay.run.id);
  assert.equal(started.run.status, 'queued');
  assert.equal(app.platformStore.listOutbox().filter(item => item.type === 'workflow.start').length, 1);
  assert.equal((await api(`/api/workflow-runs/${encodeURIComponent(started.run.id)}/handoff`, { result: { status: 'completed' } })).status, 404);
  assert.equal((await api('/api/cases', { domainId, workflowId: 'development', title: 'Unbound code', objective: 'Not allowed without a binding.' })).status, 422);
  const revised = await api(`/api/domain-workflows/${workflow.id}/draft`, { expectedRevision: workflow.revision, draft: { ...draft, objective: 'A new objective awaiting owner activation.' } });
  assert.equal(revised.workflow.status, 'active_with_draft');
  const snapshot = await api('/api/bootstrap');
  const shown = snapshot.domainWorkflows.find(item => item.id === workflow.id);
  assert.equal(shown.activeDefinition.objective, draft.objective);
  assert.equal(shown.draft.objective, 'A new objective awaiting owner activation.');
  assert.equal(snapshot.workflowRuns[0].definition.objective, draft.objective);
  assert.equal(snapshot.workflowEngine.state, 'unconfigured');
  assert.equal(snapshot.domains.length, 6); assert.equal(snapshot.roleTemplates.length, 7);
  assert.equal(snapshot.sourceCatalog.length, 7);
});
