import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { tutorial } from '../examples/first-platform/start.mjs';
import { weakText } from './fixtures/contrast.mjs';

test('the first platform tutorial reopens the same Idea on restart', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-library-'));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  async function visit() {
    const { app, records } = await tutorial({ port: 0, dataDir });
    try {
      const { ideas } = app.planning.snapshot(records.domain.id);
      assert.equal(ideas.length, 1);
      assert.equal(ideas[0].id, records.idea.id);
      return records.idea.id;
    } finally {
      await app.close();
    }
  }
  assert.equal(await visit(), await visit());
});

test('public walkthroughs work from a Pages subdirectory on desktop and phone', async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const base = 'https://example.test/workchoir/';
  const assets = new Map(['index.html', 'workflows.html', 'site.css', 'site.js', 'workchoir.svg']
    .map(name => [base + name, fileURLToPath(new URL('../docs/' + name, import.meta.url))]));
  assets.set(base, assets.get(base + 'index.html'));
  const errors = [];
  for (const width of [1280, 360]) {
    const page = await browser.newPage({ viewport: { width, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] });
    page.setDefaultTimeout(5000);
    page.on('pageerror', error => errors.push(error.message));
    await page.route('**/*', route => {
      const path = assets.get(route.request().url().split('?')[0]);
      if (path) return route.fulfill({ path });
      errors.push(route.request().url());
      return route.abort();
    });
    async function checkPage() {
      const issues = await page.evaluate(() => {
        const doc = globalThis.document;
        const missing = [...doc.querySelectorAll('a[href^="#"]')].filter(a => !doc.getElementById(a.hash.slice(1)));
        return { missing: missing.map(a => a.hash), overflow: doc.documentElement.scrollWidth > globalThis.innerWidth };
      });
      assert.deepEqual(issues, { missing: [], overflow: false });
      assert.deepEqual(await page.evaluate(weakText), []);
      const names = await page.locator('.copy').evaluateAll(buttons => buttons.map(b => b.getAttribute('aria-label')));
      assert.equal(new Set(names).size, names.length);
      assert.ok(await page.locator('#privacy').getByRole('link', { name: 'me@dolfo.codes' }).isVisible());
      const block = page.locator('.code').first();
      await block.getByRole('button', { name: 'Copy' }).click();
      await block.getByText('Copied', { exact: true }).waitFor();
      assert.match(await page.locator('.visually-hidden[role=status]').textContent(), /^Copied /);
      assert.equal(await page.evaluate(() => globalThis.navigator.clipboard.readText()), await block.locator('code').textContent());
    }
    await page.goto(base);
    await checkPage();
    await page.getByText('Ask the owner', { exact: true }).click();
    assert.match(await page.locator('#answer').textContent(), /Both times/);
    await page.locator('.actions a[href="workflows.html"]').click();
    await page.waitForURL(base + 'workflows.html');
    await checkPage();
    await page.locator('[data-path="revise"]').click();
    assert.match(await page.locator('#status').textContent(), /Design review/);
    await page.locator('[data-path="answer"]').click();
    assert.match(await page.locator('#status').textContent(), /Checking scope/);
    await page.locator('[data-path="reset"]').click();
    assert.match(await page.locator('#status').textContent(), /Blocked/);
    await page.locator('[data-limit="2"]').click();
    assert.equal(await page.locator('#archive').textContent(), 'Running');
    await page.locator('[data-limit="1"]').click();
    assert.match(await page.locator('#archive').textContent(), /Waiting/);
    await page.close();
  }
  assert.deepEqual(errors, []);
});
