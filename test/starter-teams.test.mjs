import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformStore } from '../lib/platform-store.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { DomainAPI } from '../lib/domain-api.mjs';
import { compileAgentPolicy } from '../lib/agent-policy.mjs';
import { catalog, createSkill, resolveSkill } from '../lib/skills.mjs';
import { installStarter, previewStarter } from '../lib/starter-teams.mjs';

const software = { starterId: 'software', domain: { name: 'Example', objective: 'Make exploration easier.' } };
function setup(t, configured = []) {
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  const api = new DomainAPI({ store, domains: new DomainDirectory({ store, configured }), runtime: {} });
  const preview = input => previewStarter(api, input);
  const review = input => ({ ...input, previewDigest: preview(input).previewDigest });
  const install = (input, key = 'create-test') => installStarter(api, input, key);
  return { api, store, preview, review, install };
}

test('software preview installs editable drafts with PM, visual design and a separate Developer path, with no side effects', t => {
  const { api, store, review, install } = setup(t);
  const input = review(software);
  assert.deepEqual(store.list('domains'), []);
  assert.throws(() => install(software), { code: 'starter_changed' });
  assert.throws(() => install({ ...input, provider: 'claude' }), { code: 'starter_changed' });
  const { result } = install(input);
  assert.deepEqual(install(input), { result, duplicate: true });
  assert.equal(store.list('domains').length, 1);
  assert.equal(store.list('squads').length, 1);
  assert.deepEqual(store.list('agents').map(agent => agent.roleTemplateId), ['product-manager', 'designer', 'developer']);
  for (const agent of store.list('agents')) {
    assert.equal(agent.state, 'draft');
    assert.equal(agent.squadId, result.squadId);
    assert.deepEqual(compileAgentPolicy(agent).capabilities, ['context.read', 'artifact.write']);
    assert.throws(() => createSkill(store, result.domainId, { agentId: agent.id, name: 'Bypass', instructions: 'x', allowDraft: true }), { code: 'invalid_skill' });
  }
  const pm = store.list('agents')[0];
  assert.throws(() => compileAgentPolicy({ ...pm, capabilities: ['code.prepare'] }), { code: 'capability_denied' });
  const [design, direct] = store.list('workflows');
  assert.equal(design.status, 'draft');
  assert.deepEqual(design.draft.steps.map(step => step.id), ['product-manager', 'designer', 'owner-review']);
  assert.ok(design.draft.steps[1].outputContract.mediaTypes.includes('image/png'));
  assert.deepEqual(direct.draft.steps.map(step => step.id), ['developer', 'owner-review']);
  const skills = catalog(store, result.domainId);
  for (const member of result.members) {
    assert.ok(resolveSkill(skills, member.agentId, member.skillId).instructions.length > 50);
    assert.throws(() => resolveSkill(skills, 'another', member.skillId), { code: 'invalid_skill' });
  }
  assert.equal(api.workflows.preview(design.id).valid, false);
  assert.equal(api.workflows.preview(design.id).errors.every(e => e.code === 'agent_unavailable'), true);
  assert.deepEqual(store.listOutbox(), []);
  for (const kind of ['workflowRuns', 'workflowRevisions', 'environments', 'schedules']) assert.deepEqual(store.list(kind), []);
});

test('add missing roles on explicit preview, pin existing assignments, resolve ambiguity and preserve custom work', t => {
  const { api, store, preview, review, install } = setup(t);
  const domainId = api.domains.create(software.domain).id;
  const squad = api.domains.addSquad(domainId, { name: 'Product' });
  const add = name => store.create('agents', api.draft({ name, domainId, squadId: squad.id, roleTemplateId: 'designer',
    provider: 'claude', runtime: 'docker-microvm', purpose: 'A custom design practice.' }));
  const first = add('Designer');
  const input = { starterId: 'software', domainId };
  const old = review(input);
  const chosen = add('Senior Designer');
  assert.throws(() => install(old), { code: 'starter_changed' });
  assert.throws(() => install(review(input)), { code: 'invalid_starter' });
  assert.throws(() => preview({ ...input, agentIds: { designer: 'unrelated' } }), { code: 'invalid_starter' });
  const before = store.create('workflows', { domainId, name: 'Developer assessment', status: 'draft' });
  const { result } = install(review({ ...input, agentIds: { designer: chosen.id } }));
  assert.equal(result.squadId, squad.id);
  assert.equal(result.members.find(m => m.role === 'designer').agentId, chosen.id);
  assert.equal(store.list('agents').length, 4);
  assert.deepEqual(store.get('agents', chosen.id), chosen);
  assert.deepEqual(store.get('agents', first.id), first);
  assert.deepEqual(store.get('workflows', before.id), before);
  assert.equal(store.get('workflows', result.workflowIds[1]).name, 'Developer assessment (2)');
  assert.equal(preview(input).installed, true);
  assert.throws(() => install(review(input), 'another-key'), { code: 'invalid_starter' });
  const editorial = { starterId: 'editorial', domainId, sourceUrls: ['https://example.org/news'] };
  const second = install(review(editorial), 'add-editorial').result;
  const [research, social] = second.workflowIds.map(id => store.get('workflows', id).draft);
  assert.deepEqual(research.sourcePolicy.urls, editorial.sourceUrls);
  assert.ok(research.steps[0].capabilities.includes('research.read'));
  assert.ok(!social.sourcePolicy && !social.schedule);
  assert.ok(social.steps[0].capabilities.includes('social.draft'));
  assert.ok(!store.get('agents', social.steps[0].agentId).capabilities.includes('social.publish'));
  assert.throws(() => preview({ ...editorial, sourceUrls: ['https://localhost/'] }), { code: 'source_url' });
});

test('direct code preparation requires an explicit enabled binding and a matching preview', t => {
  const configured = [{ id: 'books', name: 'Bookshop', enabled: true, resources: [
    { id: 'storefront', kind: 'repository', enabled: true, repositoryPath: '/private/example', bindingDigest: 'a' }
  ] }];
  const { store, preview, review, install } = setup(t, configured);
  const input = { starterId: 'software', domainId: 'books', repositoryBindingId: 'storefront' };
  assert.throws(() => preview({ ...input, repositoryBindingId: 'unknown' }), { code: 'invalid_starter' });
  assert.ok(!JSON.stringify(preview(input)).includes('/private/example'));
  const old = review(input);
  configured[0].resources[0].bindingDigest = 'b';
  assert.throws(() => install(old), { code: 'starter_changed' });
  const receipt = install(review(input)).result;
  const step = store.get('workflows', receipt.workflowIds[1]).draft.steps[0];
  assert.equal(step.repositoryBindingId, 'storefront');
  assert.ok(step.capabilities.includes('code.prepare'));
  assert.ok(!store.get('agents', step.agentId).capabilities.includes('git.release'));
});

test('a failed starter transaction creates no partial Domain or team', t => {
  const { api, store, review, install } = setup(t);
  api.workflows.saveDraft = () => { throw new Error('test failure'); };
  assert.throws(() => install(review(software)), /test failure/);
  for (const kind of ['domains', 'squads', 'agents', 'skills', 'workflows', 'starterTeams']) assert.deepEqual(store.list(kind), []);
});
