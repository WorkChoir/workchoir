import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { tutorial } from '../examples/first-platform/start.mjs';

test('landing page offers two distinct plans and a working local tutorial on desktop and phone', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  for (const width of [1280, 390, 320]) {
    const page = await browser.newPage({ viewport: { width, height: 800 } });
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(5000);
    await page.goto(new URL('../docs/index.html', import.meta.url).href);
    assert.deepEqual(await page.locator('a[href^="#"]').evaluateAll(links =>
      links.filter(link => !link.ownerDocument.getElementById(link.hash.slice(1))).map(link => link.hash)), []);
    for (const [label, expected] of [['2 pm and 4 pm', 'Compare the notices'], ['Both say 2 pm', 'Trace the visitor’s journey']]) {
      await page.getByRole('button', { name: label }).click();
      assert.equal(await page.locator('[data-reply][aria-pressed=true]').count(), 1);
      assert.equal(await page.locator('#sample-plan strong:visible').innerText(), expected);
      assert.ok(await page.locator('html').evaluate(node => node.scrollWidth <= node.clientWidth));
    }
    await page.getByRole('link', { name: 'Try the examples' }).click();
    assert.ok(page.url().endsWith('#conversation'));
    assert.match(await page.locator('#conversation').innerText(), /npm run example:conversation -- --save/);
    await page.getByRole('button', { name: 'Ask the owner' }).click();
    assert.match(await page.locator('#answer').innerText(), /resolve the conflict/);
    await page.close();
  }
  assert.deepEqual(errors, []);
});

test('the starter conversation can be continued and downloaded before activating an Agent', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-outline-'));
  const { app, records } = await tutorial({ dataDir, port: 0 });
  t.after(async () => {
    try { await app.close(); } finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(app.url + '/#ask/' + records.domain.id + '/' + records.conversation.id);
  await page.getByText(/Local planning sheet/).first().waitFor();
  await page.getByLabel('Your message').fill('Both notices should match the confirmed hours.');
  await page.getByRole('button', { name: 'Send reply' }).click();
  await page.getByText('What evidence could you check first?').waitFor();
  await page.getByRole('button', { name: 'Review plan' }).click();
  assert.ok(await page.getByRole('button', { name: 'Preview one-time workflow' }).isDisabled());
  const file = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Download brief' }).click();
  const brief = await readFile(await (await file).path(), 'utf8');
  assert.match(brief, /arriving after we close/);
  assert.match(brief, /match the confirmed hours/);
  assert.equal(app.platformStore.list('workflowRuns').length, 0);
  assert.equal(app.platformStore.list('schedules').length, 0);
});
