import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
