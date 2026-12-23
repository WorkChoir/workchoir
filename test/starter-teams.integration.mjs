import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { digest } from '../lib/store.mjs';
import { createHomeLab } from '../examples/home-lab/server.mjs';

test('Home Lab previews and installs a starter, then reviews activation separately and adds another team', { timeout: 36_000 }, async t => {
  const provisioned = [];
  const agentRuntime = {
    readiness: async () => ({ ready: true, status: 'ready', dimensions: {} }),
    preview: async agent => ({ digest: digest({ id: agent.id, configurationDigest: agent.configurationDigest }),
      readiness: { ready: true }, blockedReasons: [] }),
    async provision(agent, approvedDigest) {
      assert.equal(approvedDigest, (await this.preview(agent)).digest);
      provisioned.push(agent.roleTemplateId);
      return { id: 'test-' + agent.id, state: 'ready', ready: true };
    }
  };
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-starter-'));
  let browser, app;
  t.after(async () => { await browser?.close(); await app?.close(); await rm(dataDir, { recursive: true, force: true }); });
  app = await createHomeLab({ dataDir, port: 0, agentRuntime });
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5500);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const click = (name, parent = page) => parent.getByRole('button', { name, exact: true }).click();
  const list = kind => app.platformStore.list(kind);
  const dialog = page.locator('#setup-dialog');
  await page.goto(app.url);
  await page.getByRole('button', { name: 'Create Domain', exact: true }).first().click();
  await dialog.getByLabel('Name', { exact: true }).fill('Bookshop');
  await dialog.getByLabel('Objective', { exact: true }).fill('Help readers find a book');
  await dialog.getByRole('radio', { name: 'Software product' }).check();
  await click('Preview team', dialog);
  await dialog.getByText(/Integrations and MCP tools require separate grants/).waitFor();
  assert.equal(await dialog.evaluate(node => node.scrollWidth <= node.clientWidth), true);
  assert.equal(list('starterTeams').length, 0);
  await click('Back', dialog);
  await click('Preview team', dialog);
  await click('Install drafts', dialog);
  await page.getByRole('heading', { name: 'Bookshop', exact: true }).waitFor();
  const software = list('starterTeams')[0];
  assert.ok(software);
  assert.deepEqual(provisioned, []);
  await page.reload();
  await page.setViewportSize({ width: 1200, height: 930 });
  for (const role of ['Product Manager', 'Designer']) {
    await click('Inspect plan', page.locator('.agent-card').filter({ has: page.getByRole('heading', { name: role, exact: true }) }));
    await click('Activate reviewed plan', dialog);
    await dialog.waitFor({ state: 'hidden' });
  }
  assert.deepEqual(provisioned, ['product-manager', 'designer']);
  await click('Review draft', page.locator('.workflow-card').filter({ hasText: 'From product brief to design' }));
  await click('Activate reviewed workflow', dialog);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(app.platformStore.get('workflows', software.workflowIds[0]).status, 'active');
  assert.equal(app.platformStore.get('workflows', software.workflowIds[1]).status, 'draft');
  await page.goto(app.url + '/#domain/' + software.domainId);
  await click('Add starter team');
  await dialog.getByRole('radio', { name: 'Editorial', exact: true }).check();
  await click('Preview team', dialog);
  await click('Install drafts', dialog);
  await dialog.waitFor({ state: 'hidden' });
  assert.deepEqual(list('starterTeams').map(t => t.domainId), [software.domainId, software.domainId]);
  assert.deepEqual(provisioned, ['product-manager', 'designer']);
  assert.deepEqual(list('workflowRuns'), []);
  assert.deepEqual(list('schedules'), []);
  await page.goto(app.url + '/#portfolio');
  await page.getByRole('button', { name: 'Create Domain', exact: true }).first().click();
  await dialog.getByLabel('Name', { exact: true }).fill('Blank example');
  await dialog.getByLabel('Objective', { exact: true }).fill('Configure later');
  assert.equal(await dialog.getByRole('radio', { name: 'Blank', exact: true }).isChecked(), true);
  await click('Create Domain', dialog);
  await page.getByRole('heading', { name: 'Blank example', exact: true }).waitFor();
  assert.equal(list('starterTeams').length, 2);
  assert.deepEqual(errors, []);
});
