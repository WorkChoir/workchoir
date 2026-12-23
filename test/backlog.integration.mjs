import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';

test('preview a read-only source, opt in, see WIP, link local work and pause polling', { timeout: 45_000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-backlog-browser-'));
  const app = await createHomeLab({ dataDir, port: 0, connections: {},
    backlogAdapters: { fetch: () => assert.fail('A demo must never fetch remote tickets.') } });
  t.after(async () => {
    try { await app.close(); } finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  const errors = [];
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === app.url) return route.continue();
    errors.push('Unexpected request outside the synthetic installation');
    return route.abort();
  });
  const dialog = page.getByRole('dialog');
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click();
  const view = () => app.planning.snapshot('fieldnotes');
  await page.goto(app.url + '/#backlog/fieldnotes');
  await click('Sync sources');
  await dialog.getByLabel('Refresh', { exact: true }).selectOption('60');
  await click('Preview tickets', dialog);
  await dialog.getByText('Handle whitespace in greeting names').waitFor();
  assert.equal(view().backlog.sources.length, 0);
  await click('Confirm sync', dialog);
  await dialog.waitFor({ state: 'hidden' });
  const future = page.getByRole('region', { name: 'Future' });
  await future.getByText('Handle whitespace in greeting names').waitFor();
  assert.deepEqual(await page.locator('.backlog-lane h2 span').allTextContents(), ['2', '0', '0', '0']);
  assert.equal(await future.locator('article').count(), 2);
  assert.equal(view().ideas.length, 0);
  assert.equal(view().backlog.sources[0].intervalMinutes, 60);
  await click('Add as idea', future.locator('article').first());
  await future.getByRole('button', { name: 'Manage' }).waitFor();
  await click('Link to idea');
  await click('Link ticket', dialog);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(view().ideas.length, 1);
  assert.equal(view().outcomes.length, 0);
  assert.equal(await future.locator('article').count(), 1);
  await click('Pause sync');
  await page.getByText(/Manual only · Last synced/).waitFor();
  assert.equal(view().backlog.sources[0].nextSync, null);
  await page.reload();
  const before = await page.getByRole('button', { name: 'Sync now', exact: true }).elementHandle();
  await click('Sync now');
  await before.waitForElementState('hidden');
  await page.setViewportSize({ width: 390, height: 844 });
  await future.getByRole('button', { name: 'Manage' }).waitFor();
  assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth), true);
  const layout = page.getByLabel('Backlog view');
  await layout.focus();
  await layout.press('l');
  assert.equal(await layout.inputValue(), 'list');
  assert.equal(await future.count(), 0);
  await layout.selectOption('board');
  assert.equal(await future.count(), 1);
  await page.getByRole('button', { name: 'Disconnect', exact: true }).press('Enter');
  await click('Disconnect source', dialog);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(view().backlog.sources.length, 0);
  assert.equal(view().ideas.length, 1);
  assert.deepEqual(errors, []);
});

test('Board and List keep both reports visible and require a source only when capturing disputed evidence', { timeout: 45_000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-backlog-dispute-'));
  const configPath = join(dataDir, 'domains.json');
  await writeFile(configPath, JSON.stringify({ domains: [{ id: 'product', name: 'Product' }] }));
  process.env.BACKLOG_UI_FIXTURE = 'synthetic-only';
  const backlog = ['Design', 'Delivery'].map((name, i) => ({
    id: 'project-' + i, provider: 'github-projects', name, owner: 'sample', ownerType: 'organization',
    projectNumber: i + 1, tokenEnv: 'BACKLOG_UI_FIXTURE',
  }));
  const app = await createHomeLab({ dataDir, configPath, port: 0, connections: { backlog },
    backlogAdapters: { fetch: async (url, opts) => {
      assert.equal(url, 'https://api.github.com/graphql');
      const n = JSON.parse(opts.body).variables.number;
      const nodes = [7, 8].map(number => ({ id: 'row-' + number, fieldValueByName: { name: n === 1 ? 'In progress' : 'Blocked' },
        content: { title: backlog[n - 1].name + ' proposal ' + number, repository: { nameWithOwner: 'sample/blog' }, number } }));
      return Response.json({ data: { owner: { projectV2: { items: { pageInfo: { hasNextPage: false }, nodes } } } } });
    } } });
  t.after(async () => {
    delete process.env.BACKLOG_UI_FIXTURE;
    await app.close();
    await rm(dataDir, { recursive: true, force: true });
  });
  const view = () => app.planning.snapshot('product');
  const send = (action, input, key) => app.planning.execute('product', action, input, key);
  for (const { id } of [...backlog].reverse()) {
    const { previewId } = await send('sync-preview', { connectionId: id }, 'preview-' + id);
    await send('sync-confirm', { previewId }, 'confirm-' + id);
  }
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === app.url) return route.continue();
    errors.push('Unexpected request outside the synthetic installation');
    return route.abort();
  });
  const dialog = page.getByRole('dialog');
  const click = (name, root = page) => root.getByRole('button', { name, exact: true }).click();
  const waiting = page.getByRole('region', { name: 'Waiting or review' });
  const proposal = page.locator('article').filter({ hasText: 'Design proposal 7' });
  const layout = page.getByLabel('Backlog view');
  const search = page.getByLabel('Search backlog');
  await page.goto(app.url + '/#backlog/product');
  await waiting.getByRole('heading', { name: 'Design proposal 7' }).waitFor();
  assert.equal(await waiting.locator('article').count(), 2);
  await search.fill('Delivery proposal 7');
  assert.equal(await waiting.locator('article').count(), 1);
  await proposal.getByText('Sources disagree', { exact: true }).waitFor();
  await proposal.getByText('Design', { exact: true }).waitFor();
  await proposal.getByText('Delivery', { exact: true }).waitFor();
  await layout.selectOption('list');
  await proposal.getByText('Waiting or review', { exact: true }).waitFor();
  await click('Add as idea', proposal);
  assert.equal(await dialog.getByRole('radio').count(), 2);
  assert.equal(await dialog.locator('input:checked').count(), 0);
  await click('Save idea', dialog);
  assert.equal(view().ideas.length, 0);
  await dialog.getByRole('radio', { name: /Delivery proposal 7/ }).check();
  const chosen = view().backlog.sources.find(s => s.name === 'Delivery');
  const peer = view().backlog.sources.find(s => s.name === 'Design');
  await send('sync-refresh', { sourceId: peer.id, expectedRevision: peer.revision }, 'refresh-peer');
  await click('Save idea', dialog);
  await dialog.getByText(/reports for this ticket changed/).waitFor();
  assert.equal(view().ideas.length, 0);
  await click('Cancel', dialog);
  await page.reload();
  await click('Add as idea', proposal);
  await dialog.getByRole('radio', { name: /Delivery proposal 7/ }).check();
  await click('Save idea', dialog);
  await dialog.waitFor({ state: 'hidden' });
  const [idea] = view().ideas;
  assert.equal(idea.title, 'Delivery proposal 7');
  assert.equal(idea.ticket.sourceId, chosen.id);
  assert.equal(idea.ticket.status, 'Blocked');
  await waiting.getByRole('heading', { name: 'Delivery proposal 7' }).waitFor();
  await click('Link to idea');
  await click('Link ticket', dialog);
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await waiting.locator('article').count(), 1);
  assert.equal(await waiting.getByText('Sources disagree', { exact: true }).count(), 2);
  assert.deepEqual(view().ideas, [idea]);
  assert.deepEqual(view().outcomes, []);
  assert.deepEqual(errors, []);
});
