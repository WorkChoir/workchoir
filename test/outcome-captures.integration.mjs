import test from 'node:test';
import assert from 'node:assert/strict';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Store } from '../lib/store.mjs';
import { DomainDirectory } from '../lib/domains.mjs';
import { OutcomeChecks } from '../lib/outcome-checks.mjs';

test('static snapshots require an accessible heading at desktop and mobile widths and retain separately scoped images', { timeout: 60_000 }, async t => {
  const cases = new Store(':memory:'), store = new PlatformStore(':memory:');
  t.after(() => { cases.close(); store.close(); });
  const domainId = 'docs', target = { domainId, id: 'public', browser: true, url: 'https://docs.example.org/' };
  const domains = new DomainDirectory({ store, configured: [{ id: domainId, name: 'Docs', enabled: true }] });
  const record = cases.create({ projectId: domainId, workflowId: 'development' }, 'check-it').record;
  let html = '<h1>Welcome</h1><script>document.body.innerText="Changed"</script>';
  const checks = new OutcomeChecks({ store, cases, domains, options: { targets: [target], readPage: async () => ({ status: 200, html }) } });
  let { check } = await checks.command({ action: 'create', method: 'web', domainId, caseId: record.id, expectedRevision: record.revision,
    title: 'Visible on mobile too', expected: 'Welcome', targetId: target.id }, crypto.randomUUID());
  const read = async () => {
    ({ check } = await checks.command({ action: 'read', domainId, checkId: check.id, approved: true,
      expectedRevision: check.revision, expectedSubjectRevision: check.subjectRevision }, crypto.randomUUID()));
    return check.status;
  };
  assert.equal(await read(), 'match');
  const captures = check.observations[0].captures;
  assert.deepEqual(captures.map(image => image.width), [390, 1280]);
  assert.ok(captures.every(image => !image.content));
  const image = async () => {
    let result;
    await checks.handle({ method: 'GET' }, '/api/outcome-checks/' + check.id + '/' + captures[0].id,
      { json: (_, status, value) => { result = value.content; } });
    return result;
  };
  assert.ok((await image()).startsWith('/9j/'));
  html = '<style>@media (max-width:500px) {main {opacity:0}}</style><main><h1>Welcome</h1></main>';
  assert.equal(await read(), 'mismatch');
  html = '<h1 style="position:absolute; left:-6000px">Welcome</h1>';
  assert.equal(await read(), 'mismatch');
  html = '<h1 aria-label="Old heading">Welcome</h1>';
  assert.equal(await read(), 'mismatch');
  assert.equal(check.observations.length, 4);
  assert.throws(() => checks.assertReady({ caseId: record.id }));
  checks.targets = [];
  await assert.rejects(image(), { status: 404 });
});
