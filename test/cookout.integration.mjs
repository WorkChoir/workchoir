import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { fakeBoard } from './fixtures/board.mjs';
import { weakText } from './fixtures/contrast.mjs';

test('the owner switches on a Cookout channel, then uses a reply without submitting a decision', { timeout: 60_000 }, async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'wc-board-ui-'));
  const key = 'TEST_WORKCHOIR_BOARD', old = process.env[key];
  process.env[key] = 'fixture-board-key';
  let app, browser;
  t.after(async () => {
    await browser?.close();
    await app?.close();
    if (old === undefined) delete process.env[key]; else process.env[key] = old;
    await rm(dataDir, { recursive: true, force: true });
  });
  const configPath = join(dataDir, 'domains.json');
  await writeFile(configPath, JSON.stringify({ domains: [{ id: 'site', name: 'Library site' }, { id: 'ops', name: 'Operations' }] }));
  const board = fakeBoard({ channels: ['launch'] });
  app = await createHomeLab({ dataDir, configPath, port: 0, boardFetch: board.fetch, connections: { boards: [
    { id: 'team', kind: 'cookout', name: 'Team board', url: 'https://board.example.org', tokenEnv: key, owner: 'ada', domains: { site: 'launch', ops: 'missing' } }] } });
  const { record } = app.store.create({ projectId: 'site', domainId: 'site', workflowId: 'development', executor: 'codex', title: 'Trim names', objective: 'Trim whitespace.' }, 'board-ui-case-1');
  app.store.update(record.id, { status: 'review_ready', stage: 3, summary: 'Prepared.', evidence: { digest: 'a'.repeat(64), diff: '', checks: [], files: [] } });
  const run = app.platformStore.create('workflowRuns', { domainId: 'site', workflowId: 'notes', status: 'waiting_answer', stepIndex: 0, reworkCount: 0, reviewDigest: 'b'.repeat(64),
    decisions: [], attempts: [], definition: { name: 'Weekly notes', objective: 'Prepare notes.', limits: { maxRework: 2 }, steps: [{ id: 'write', name: 'Write', kind: 'agent', agentId: 'writer' }, { id: 'review', name: 'Review', kind: 'owner-review' }] },
    results: [{ stepId: 'write', attemptId: 'one', output: { summary: 'Blocked.', openQuestions: [{ question: 'Which branch?', blocking: true }] } }] }, 'run-one');

  browser = await chromium.launch();
  const page = await browser.newPage({ reducedMotion: 'reduce' });
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const wide = () => {
    const { document, innerWidth } = globalThis;
    return document.documentElement.scrollWidth <= innerWidth ? [] : [...document.querySelectorAll('body *')]
      .filter(e => e.getBoundingClientRect().right > innerWidth).map(e => e.tagName);
  };
  const readable = async () => {
    for (const width of [1280, 390]) {
      await page.setViewportSize({ width, height: 900 });
      // A resize can be measured before the new layout applies. Wait for it to
      // settle; a real overflow never does and is reported below.
      await page.waitForFunction(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth, null, { timeout: 3000 }).catch(() => {});
      assert.deepEqual(await page.evaluate(wide), [], 'fits ' + width);
      assert.deepEqual(await page.evaluate(weakText), []);
    }
    await page.setViewportSize({ width: 1280, height: 900 });
  };

  await page.goto(app.url + '/#organization');
  await page.getByText(/Posting is off for every Domain/).waitFor();
  await readable();
  await button('Switch on posting for Operations').click();
  await button('Switch on posting').click();
  await page.getByText(/no channel named missing/).waitFor();
  await button('Close setup').click();
  await button('Switch on posting for Library site').click();
  await page.getByText('2 items are waiting on you now and will be posted straight away.').waitFor();
  await page.getByText(/Everyone on the board can read these posts/).waitFor();
  assert.equal(board.messages.length, 0);
  await readable();
  await button('Switch on posting').click();
  await button('Pause for Library site').waitFor();
  assert.deepEqual(board.threads().map(m => m.title).sort(), ['Question: Weekly notes', 'Review ready: Trim names']);

  const thread = title => board.threads().find(m => m.title.endsWith(title)).id;
  board.add({ channel: 'launch', replyTo: thread('Trim names'), text: 'Approved, ship it' });
  board.add({ channel: 'launch', replyTo: thread('Weekly notes'), text: '<b>The north branch</b>' });
  await button('Check now').click();
  await page.getByText(/Last checked/).waitFor();
  await page.goto(app.url + '/#case/' + record.id);
  await page.getByText('Approved, ship it', { exact: true }).waitFor();
  await readable();
  await page.locator('#review-note').fill('Checked the patch.');
  await button('Use this reply').click();
  assert.equal(await page.locator('#review-note').inputValue(), 'Checked the patch.\n\nApproved, ship it');
  assert.equal(app.store.get(record.id).status, 'review_ready');
  await page.goto(app.url + '/#run/' + run.id);
  await page.reload();
  await page.getByText('<b>The north branch</b>', { exact: true }).waitFor();
  await button('Use this reply').click();
  assert.equal(await page.getByLabel('Your answer').inputValue(), '<b>The north branch</b>');
  await readable();
  assert.deepEqual(app.platformStore.get('workflowRuns', run.id), run);

  await page.goto(app.url + '/#organization');
  await button('Pause for Library site').click();
  await button('Switch on posting for Library site').waitFor();
  assert.deepEqual(errors, []);
});
