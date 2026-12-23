import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DevelopmentSquads } from '../lib/development-squads.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { DomainDirectory, loadDomainConfiguration, safeDomain } from '../lib/domains.mjs';

test('Domains need no repository and multiple repositories require an explicit selection', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'homelab-domain-'));
  const store = new PlatformStore(':memory:');
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const configPath = join(dir, 'domains.json');
  await writeFile(configPath, JSON.stringify({ domains: [
    { id: 'editorial', name: 'Editorial' },
    { id: 'app', name: 'Application', resources: [
      { id: 'api', kind: 'repository', name: 'API', repositoryPath: join(dir, 'api') },
      { id: 'ui', kind: 'repository', name: 'UI', repositoryPath: join(dir, 'ui') }
    ] }
  ] }));
  const domains = new DomainDirectory({ store, configured: await loadDomainConfiguration(configPath) });
  assert.deepEqual(domains.get('editorial').resources, []);
  assert.throws(() => domains.repository('editorial'), { code: 'repository_required' });
  assert.throws(() => domains.repository('app'), { code: 'repository_required' });
  assert.equal(domains.repository('app', 'api').repositoryPath, join(dir, 'api'));
  assert.equal(domains.repository('app', 'ui').repositoryPath, join(dir, 'ui'));
  assert(!JSON.stringify(safeDomain(domains.get('app'))).includes(dir));
  const created = domains.create({ name: 'New work', repositoryPath: '/forged', resources: [{ id: 'forged' }] });
  assert.deepEqual(domains.get(created.id).resources, []);
  assert.equal(domains.addSquad(created.id, { name: 'Editorial squad', domainId: 'app' }).domainId, created.id);
});

test('Development Squads detect client targets, honor saved routing and keep Designer authority within the Domain', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'homelab-client-'));
  const platform = new PlatformStore(':memory:');
  t.after(async () => { platform.close(); await rm(dir, { recursive: true, force: true }); });
  const path = join(dir, 'domains.json');
  for (const app of ['editor-web', 'reader-android', 'reader-ios', 'desktop']) {
    await mkdir(join(dir, 'apps', app), { recursive: true });
  }
  await writeFile(path, JSON.stringify({ domains: [
    { id: 'api', name: 'API', repositoryPath: join(dir, 'backend') },
    { id: 'reader', name: 'Reader', resources: [
      { id: 'clients', kind: 'repository', repositoryPath: dir },
      { id: 'custom', kind: 'repository', clients: ['Other'] }
    ] }
  ] }));
  const domains = new DomainDirectory({ store: platform, configured: await loadDomainConfiguration(path) });
  const squads = new DevelopmentSquads({ platform, domains });
  assert.deepEqual(squads.teams().map(s => s.clients), [['Web', 'Android', 'iOS', 'Desktop'], ['Other']]);
  assert.throws(() => squads.team('reader'), /Choose a client repository/);
  const local = { domainId: 'reader', roleTemplateId: 'designer', state: 'active' };
  platform.create('agents', { ...local, domainId: 'api' }, 'outside');
  platform.create('agents', local, 'primary');
  const get = () => squads.team('reader', 'clients');
  assert.equal(get().designerId, 'primary');
  platform.create('agents', local, 'second');
  assert.equal(get().designerId, null);
  const edit = { expectedRevision: 0, repositoryBindingId: 'clients', clients: ['Web'], designerId: 'second' };
  assert.throws(() => squads.configure('reader', { ...edit, designerId: 'outside' }), /active Designer/);
  const saved = squads.configure('reader', edit);
  assert.throws(() => squads.configure('reader', edit), /Squad changed/);
  assert.equal(get().designerId, 'second');
  assert.equal(get().revision, saved.revision);
  assert.deepEqual(get().clients, ['Web']);
  assert.equal(squads.team('reader', 'custom').designerId, null);
});

test('named checks belong to each repository binding and invalid lists fail closed', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'homelab-domain-ci-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const config = join(dir, 'config.json');
  const read = async requiredChecks => {
    const resources = [{ id: 'site', kind: 'repository', githubRepository: 'example/site', release: { enabled: true, requiredChecks } }];
    await writeFile(config, JSON.stringify({ domains: [{ id: 'editorial', name: 'Editorial', resources }] }));
    return (await loadDomainConfiguration(config))[0].resources[0];
  };
  const single = await read(['validate-site']);
  assert.deepEqual(single.release.requiredChecks, ['validate-site']);
  assert.notEqual(single.bindingDigest, (await read([])).bindingDigest);
  assert.equal((await read(undefined)).bindingDigest, (await read([])).bindingDigest);
  for (const invalid of ['test', null, [''], [' build'], ['a\nb'], ['test', 'test'], [{}]]) {
    await assert.rejects(read(invalid), /requiredChecks/);
  }
});

test('legacy bindings preserve stable identity and default repository without changing case records', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'homelab-domain-legacy-'));
  const store = new PlatformStore(':memory:');
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const configPath = join(dir, 'projects.json');
  await writeFile(configPath, JSON.stringify({ projects: [{ id: 'existing', name: 'Existing', repositoryPath: join(dir, 'source'), githubRepository: 'example-owner/example-project' }] }));
  const domains = new DomainDirectory({ store, configured: await loadDomainConfiguration(configPath) });
  assert.equal(domains.repository('existing', undefined, { legacy: true }).repositoryPath, join(dir, 'source'));
  assert.equal(domains.get('existing').id, 'existing');
  assert.equal(safeDomain(domains.get('existing')).githubRepository, 'example-owner/example-project');
});
