import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { tutorial } from '../examples/first-platform/start.mjs';
import { weakText } from './fixtures/contrast.mjs';

async function open(t, start) {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-accessibility-'));
  let browser, result;
  t.after(async () => {
    await browser?.close();
    await (result?.app ?? result)?.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  result = await start({ dataDir, port: 0 });
  browser = await chromium.launch();
  const page = await browser.newPage({ reducedMotion: 'reduce' }); // Measure settled colours, not transitions.
  page.setDefaultTimeout(6000);
  return { result, page };
}

async function check(page, url, hash, title) {
  for (const width of [1280, 1000, 390]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(url + '/#' + hash);
    // A previous heading may still be visible while the next hash route loads.
    await page.waitForFunction(expected => globalThis.document.title === expected, title + ' · Home Lab');
    await page.locator('#main h1').first().waitFor();
    if (hash === 'setup') await page.getByRole('button', { name: 'Try a sample', exact: true }).waitFor();
    await page.evaluate(() => new Promise(done => globalThis.requestAnimationFrame(() => globalThis.requestAnimationFrame(done))));
    assert.deepEqual(await page.evaluate(weakText), [], hash + ' at ' + width);
    assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), hash + ' fits ' + width);
  }
  assert.equal(await page.title(), title + ' · Home Lab');
}

test('Home Lab text has AA contrast, a readable size and a title for each view', { timeout: 120_000 }, async t => {
  const { result: app, page } = await open(t, createHomeLab);
  const { token } = await (await fetch(app.url + '/api/session')).json();
  const response = await fetch(app.url + '/api/cases', { method: 'POST',
    headers: { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json', 'Idempotency-Key': 'contrast-case-001' },
    body: JSON.stringify({ projectId: 'platform-kit', workflowId: 'development', title: 'Greet a visitor',
      objective: 'Return a greeting.', acceptanceCriteria: 'A visitor sees their name.' }) });
  const created = await response.json();
  assert.ok(response.ok, JSON.stringify(created));
  const id = (created.case ?? created).id;
  await page.goto(app.url + '/#case/' + id);
  await page.locator('.diff').waitFor({ timeout: 30_000 });
  // A nonzero global duration animates even the workspace width when the sidebar collapses.
  assert.equal(await page.locator('.workspace').evaluate(el => globalThis.getComputedStyle(el).transitionDuration), '0s');
  for (const [hash, title] of [['portfolio', 'Portfolio'], ['work', 'All work'], ['case/' + id, 'Work detail'], ['reviews', 'Review inbox'],
    ['inbox', 'Needs me'], ['setup', 'Guided setup'], ['team', 'Team & tools'], ['skills', 'Skills'], ['workflows', 'Workflows'], ['automations', 'Automations'], ['workers', 'Workers'],
    ['runtimes', 'Runtimes'], ['capabilities', 'Capabilities'], ['agents', 'Agents'], ['organization', 'Organization settings'],
    ['graphs', 'Work graphs'], ['domain/platform-kit', 'Platform Kit'], ['backlog/platform-kit', 'Backlog'],
    ['guide/platform-kit', 'Domain guide'], ['goals/platform-kit', 'Goals & lessons'], ['lifecycles/platform-kit', 'Lifecycles']]) {
    await check(page, app.url, hash, title);
  }
  await page.setViewportSize({ width: 1280, height: 900 });
  for (const name of ['New work', 'Create Domain']) {
    await page.goto(app.url + '/#portfolio');
    await page.getByRole('button', { name, exact: true }).first().click();
    await page.locator('dialog[open]').waitFor();
    assert.deepEqual(await page.evaluate(weakText), [], name);
    await page.reload();
  }
});

test('the conversation composer says whether a message leaves this computer', async t => {
  const { result: { app, records }, page } = await open(t, tutorial);
  await check(page, app.url, 'domain/' + records.domain.id, records.domain.name);
  await check(page, app.url, 'ask/' + records.domain.id + '/' + records.conversation.id, 'Ask an Agent');
  await page.getByText('Your message stays on this computer.', { exact: true }).waitFor();
});
