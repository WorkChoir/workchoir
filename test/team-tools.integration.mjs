import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';

test('owner grants a deployment read, inspects evidence in Ask and carries it into a Developer brief without starting work', { timeout: 35_000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wc-team-'));
  const config = { kind: 'vercel', id: 'public', domainId: 'fieldnotes', productionHost: 'blog.example.org', projectId: 'prj_example',
    teamId: 'team_example', name: 'Public blog', tokenEnv: 'TEST_WORKCHOIR_VERCEL' };
  const secret = 'fixture-token-not-for-workers';
  const old = process.env[config.tokenEnv];
  process.env[config.tokenEnv] = secret;
  let app, browser;
  t.after(async () => {
    await browser?.close();
    await app?.close();
    if (old === undefined) delete process.env[config.tokenEnv];
    else process.env[config.tokenEnv] = old;
    await rm(dataDir, { recursive: true, force: true });
  });
  const calls = [], prompts = [];
  app = await createHomeLab({ dataDir, port: 0, connections: { tools: [config] },
    toolFetch: async url => {
      calls.push(url);
      return Response.json(url.includes('/aliases/') ? { alias: config.productionHost, projectId: config.projectId, deploymentId: 'dpl_live' } :
        { id: 'dpl_live', projectId: config.projectId, gitSource: { sha: 'b'.repeat(40) }, readyState: 'READY' });
    },
    documentationModel: async ({ prompt }) => {
      prompts.push(prompt);
      return { reply: 'Compare the live commit with the repository.', question: '', recommendation: '', refs: [], goal: 'Confirm the live revision',
        terms: [], decisions: [], open: [], excluded: [], success: 'Readers see the new version',
        steps: [{ title: 'Compare commits', instructions: 'Verify against the deployment', specialist: 1, skill: 'investigate' }] };
    }
  });
  const squad = app.domains.addSquad(config.domainId, { name: 'Web' });
  app.domains.addSquad('hearth', { name: 'Product' });
  const agent = app.domainAPI.draft({ name: 'Jules', domainId: config.domainId, squadId: squad.id, roleTemplateId: 'developer',
    provider: 'codex', runtime: 'docker-microvm', purpose: 'Review releases' });
  app.platformStore.create('agents', { ...agent, state: 'active' }, 'jules');
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(5800);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const click = name => page.getByRole('button', { name, exact: true }).click();
  const details = page.locator('.team-member > summary').filter({ hasText: 'Jules' });
  await page.goto(app.url + '/#team/fieldnotes');
  await click('Tools & MCP');
  await page.getByText('No grants', { exact: true }).waitFor();
  await click('Roster');
  await details.click();
  await click('Grant read Public blog · Vercel production deployment for Jules');
  await page.getByText(/Granted for Ask/).waitFor();
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  assert.equal(calls.length, 0);
  assert.doesNotMatch(await page.locator('body').innerText(), new RegExp(secret));
  await page.goto(app.url + '/#ask/fieldnotes/new?agent=jules');
  await page.getByLabel('Read with this message').selectOption('public:production');
  await page.getByLabel('Your message').fill('What version is live?');
  await click('Start conversation');
  await page.getByText('Tool evidence · Vercel production deployment').click();
  await page.getByText(/deploymentId = dpl_live/).waitFor();
  assert.equal(calls.length, 2);
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /dpl_live/);
  assert.doesNotMatch(prompts[0], new RegExp(secret));
  await click('Review plan');
  await click('Review with Developer');
  const conversation = page.url();
  const objective = await page.locator('#new-objective').inputValue();
  assert.match(objective, /blog\.example\.org/);
  assert.match(objective, /b{40}/);
  assert.equal(app.store.list().length, 0);
  await page.keyboard.press('Escape');
  await page.goto(app.url + '/#team/fieldnotes');
  await details.click();
  await click('Revoke Public blog · Vercel production deployment for Jules');
  await page.getByText(/blog\.example\.org · No access/).waitFor();
  await click('Save as persona');
  await page.getByLabel('Persona name').fill('Release specialist');
  await click('Save persona');
  await page.getByText(/Company persona · Release specialist/).waitFor({ state: 'attached' });
  await click('Personas');
  await click('Assign to Domain');
  await page.getByLabel('Assignment Domain').selectOption('hearth');
  await click('Create assignment draft');
  await page.locator('.team-member > summary').filter({ hasText: 'Release specialist' }).waitFor();
  const draft = app.platformStore.list('agents').find(a => a.name === 'Release specialist');
  assert.equal(draft.state, 'draft');
  assert.equal(draft.domainId, 'hearth');
  await page.goto(conversation);
  await page.getByText('Tool access changed', { exact: true }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Review plan' }).count(), 0);
  await page.getByLabel('Your message').fill('Review the new rollout checklist.');
  await click('Send reply');
  await click('Review plan');
  assert.equal(await page.getByText(/Include the latest tool observation/).count(), 0);
  await click('Review with Developer');
  const fresh = await page.locator('#new-objective').inputValue();
  assert.match(fresh, /Review the new rollout checklist/);
  assert.doesNotMatch(fresh, /blog\.example\.org|What version is live|b{40}/);
  assert.equal(app.store.list().length, 0);
  assert.deepEqual(errors, []);
});
