import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';

// Each exercise gets a real Home Lab, its own SQLite journals and an empty
// browser profile. Block any unexpected navigation before it leaves the page.
async function exercise(t, options = {}) {
  const dataDir = await mkdtemp(join(tmpdir(), 'wc-exercise-'));
  const errors = [], effects = [];
  let app, browser, page, token;
  const unexpected = name => async () => { effects.push(name); throw new Error('Unexpected ' + name); };
  async function restart() {
    await page?.close();
    await app?.close();
    app = await createHomeLab({
      port: 0, dataDir,
      toolFetch: unexpected('tool read'),
      documentationModel: unexpected('model'),
      agentRuntime: {
        readiness: async () => ({ ready: false, status: 'unavailable', dimensions: {} }),
        provision: unexpected('provisioning')
      },
      ...options
    });
    token = (await (await fetch(app.url + '/api/session')).json()).token;
    page = await browser.newPage({ viewport: { width: 390, height: 844 }, serviceWorkers: 'block' });
    page.setDefaultTimeout(7500);
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin === app.url) return route.continue();
      errors.push('Unexpected request to ' + url.origin);
      return route.abort();
    });
    return page;
  }
  async function api(path, input, key = crypto.randomUUID(), expectedStatus) {
    const response = await fetch(app.url + path, {
      method: input ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + token, 'Idempotency-Key': key, 'Content-Type': 'application/json' },
      body: input ? JSON.stringify(input) : undefined
    });
    const data = await response.json();
    if (expectedStatus) assert.equal(response.status, expectedStatus, path + ' ' + JSON.stringify(data.error));
    else assert.ok(response.ok, path + ' returned ' + response.status + ' ' + JSON.stringify(data.error));
    return data;
  }
  function noActions() {
    for (const kind of ['toolGrants', 'schedules', 'workflowRuns', 'environments']) {
      assert.deepEqual(app.platformStore.list(kind), [], kind);
    }
    assert.deepEqual(app.store.list(), []);
  }
  t.after(async () => {
    await browser?.close();
    await app?.close();
    await rm(dataDir, { recursive: true, force: true });
    assert.deepEqual(effects, []);
    assert.deepEqual(errors, []);
  });
  browser = await chromium.launch();
  await restart();
  return { get app() { return app; }, get page() { return page; }, api, noActions, restart };
}

const click = (node, name) => node.getByRole('button', { name, exact: true }).click();
const fits = async page => {
  const extra = await page.evaluate(() => globalThis.document.documentElement.scrollWidth - globalThis.innerWidth);
  assert.ok(extra <= 0, page.url() + ' overflowed by ' + extra + ' pixels');
};

test('a sample and a resumed setup produce one offline assignment and no implicit authority', { timeout: 45_000 }, async t => {
  const f = await exercise(t);
  let page = f.page;
  await page.goto(f.app.url + '/#setup');
  await click(page, 'Try a sample');
  await page.getByText(/The production heading still differs/).first().waitFor();
  await fits(page);
  await click(page, 'Matching result');
  await click(page, 'Missing evidence');
  await click(page, 'Denied action');
  await page.getByText(/Deployment denied/).first().waitFor();
  await click(page, 'Back to setup');
  f.noActions();
  assert.deepEqual(f.app.platformStore.list('agents'), []);
  await click(page, 'Use my project');
  const job = 'Why is my production site stale?';
  const name = 'Example Gardening Journal';
  await page.getByLabel('What do you need help with?').fill(job);
  await page.getByLabel('Domain name').fill(name);
  await click(page, 'Save for later');
  await page.getByText(/Draft saved/).first().waitFor();
  assert.equal(f.app.domains.list().some(d => d.name === name), false);
  page = await f.restart();
  await page.goto(f.app.url + '/#setup');
  await click(page, 'Resume setup');
  assert.equal(await page.getByLabel('What do you need help with?').inputValue(), job);
  assert.equal(await page.getByLabel('Domain name').inputValue(), name);
  await click(page, 'Preview setup');
  const install = page.getByRole('button', { name: 'Create Domain and draft', exact: true });
  await install.waitFor();
  await fits(page);
  f.noActions();
  assert.deepEqual(f.app.platformStore.list('agents'), []);
  await install.click();
  await page.getByText(/Setup saved/).first().waitFor();
  await click(page, 'Open Ask');
  await page.getByLabel('Your message').waitFor();
  await page.reload();
  await page.getByLabel('Your message').waitFor();
  const matches = f.app.domains.list().filter(d => d.name === name);
  assert.equal(matches.length, 1);
  assert.deepEqual(f.app.platformStore.list('agents').map(a => [a.domainId, a.roleTemplateId, a.state]),
    [[matches[0].id, 'developer', 'draft']]);
  assert.deepEqual(f.app.platformStore.list('conversations'), []);
  f.noActions();
});

test('Answer intent survives a specialist handoff and a restart without dispatching a plan', { timeout: 45_000 }, async t => {
  const calls = [];
  const f = await exercise(t, {
    documentationModel: async ({ prompt, specialist }) => {
      calls.push({ specialist, prompt });
      return {
        reply: specialist === 'writer' ? 'The heading is still missing.' : 'The production alias needs to be checked.',
        question: '', recommendation: '', refs: [], goal: 'Confirm the published heading',
        terms: [], decisions: ['Keep the reading order.'], open: [], excluded: [], success: 'Readers see the new heading',
        steps: [{ title: 'Compare builds', instructions: 'Verify the deployment', specialist: 1, skill: 'investigate' }]
      };
    }
  });
  const squad = f.app.domains.addSquad('fieldnotes', { name: 'Web' });
  for (const name of ['writer', 'reader']) {
    const agent = f.app.domainAPI.draft({ name, domainId: 'fieldnotes', squadId: squad.id, roleTemplateId: 'developer',
      provider: 'codex', runtime: 'docker-microvm', purpose: 'Review releases' });
    f.app.platformStore.create('agents', { ...agent, state: 'active' }, name);
  }
  let page = f.page;
  const message = 'Why is our new homepage missing?';
  await page.goto(f.app.url + '/#ask/fieldnotes/new?agent=writer&type=diagnose&intent=answer');
  assert.equal(await page.getByLabel('Intent', { exact: true }).inputValue(), 'answer');
  assert.equal(await page.getByLabel('Work type', { exact: true }).inputValue(), 'diagnose');
  await page.getByLabel('Your message').fill(message);
  await click(page, 'Start conversation');
  await page.getByText('The heading is still missing.', { exact: true }).first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Review plan', exact: true }).count(), 0);
  await fits(page);
  const [first] = f.app.platformStore.list('conversations');
  assert.equal(first.turns[0].intent, 'answer');
  assert.equal(first.turns[0].workType, 'diagnose');
  const send = '/api/domains/fieldnotes/conversations/send';
  const followup = { from: first.id, fromRevision: first.revision, intent: 'plan', workType: 'diagnose',
    agentId: 'reader', skillId: 'investigate', message: 'Which deployment should I compare?' };
  await f.api(send, { ...followup, fromRevision: first.revision - 1 }, undefined, 409);
  await page.getByText('Ask another specialist', { exact: true }).click();
  await click(page, 'Prepare question');
  await page.getByLabel('Talk to', { exact: true }).waitFor();
  assert.equal(await page.getByLabel('Talk to', { exact: true }).inputValue(), 'reader');
  await page.getByLabel('Your message').fill(followup.message);
  await page.getByLabel('Intent', { exact: true }).selectOption('plan');
  await click(page, 'Start conversation');
  await page.getByText('The production alias needs to be checked.', { exact: true }).first().waitFor();
  const next = f.app.platformStore.list('conversations').find(c => c.id !== first.id);
  assert.deepEqual(next.from, { id: first.id, revision: first.revision });
  const route = '/#ask/fieldnotes/' + encodeURIComponent(next.id);
  assert.deepEqual(calls.map(c => c.specialist), ['writer', 'reader']);
  assert.ok(!calls[1].prompt.includes(message), 'Opening a linked question must not share the previous transcript');
  page = await f.restart();
  await page.goto(f.app.url + route);
  await page.getByRole('button', { name: 'Review plan', exact: true }).waitFor();
  const summary = page.getByRole('region', { name: 'Request history' });
  await summary.getByText(/Related work/).click();
  await summary.locator('a[href="#ask/fieldnotes/' + encodeURIComponent(first.id) + '"]').click();
  await page.getByText(message, { exact: true }).first().waitFor();
  const { requests, workTypes } = await f.api('/api/bootstrap');
  assert.equal(workTypes.length, 10);
  const request = requests.find(r => r.domainId === 'fieldnotes' && [r.id, ...r.links.map(link => link.href)].some(id => id.includes(next.id)));
  assert.ok(request?.owner && request.reason && request.nextAction && request.group);
  await page.goto(f.app.url + '/#inbox');
  await page.getByText(/Recently verified/).first().waitFor();
  await fits(page);
  assert.equal(f.app.platformStore.list('conversations').length, 2);
  assert.equal(calls.length, 2);
  f.noActions();
});

test('a reviewed fixture with green tests keeps a failed public observation visible after restart', { timeout: 50_000 }, async t => {
  const f = await exercise(t);
  const { api } = f;
  let page = f.page;
  let { case: record } = await api('/api/cases', {
    projectId: 'fieldnotes', workflowId: 'development', title: 'Revise the publication heading',
    objective: 'Update the reader greeting and verify what is visible on the public homepage.'
  });
  const deadline = Date.now() + 16_000;
  while (!['review_ready', 'failed'].includes(record.status) && Date.now() < deadline) {
    await delay(50);
    record = await api('/api/cases/' + record.id);
  }
  assert.equal(record.status, 'review_ready', record.error);
  assert.ok(record.evidence.checks.some(c => c.independent && c.status === 'pass'));
  await api('/api/cases/' + record.id + '/review', { choice: 'accept', expectedRevision: record.revision, actionDigest: record.evidence.digest });
  const route = '/#case/' + record.id;
  await page.goto(f.app.url + route);
  const panel = page.locator('[data-outcomes]');
  await click(panel, 'Add check');
  await page.getByLabel('Check name').fill('Visible heading');
  await page.getByLabel('Expected result').fill('Read the new guide');
  await click(page, 'Save check');
  await click(panel, 'Record observation');
  await page.getByRole('combobox', { name: 'Result', exact: true }).selectOption('mismatch');
  await page.getByLabel('Evidence', { exact: true }).fill('Visitors still see the previous heading.');
  await click(page, 'Save observation');
  await panel.getByText(/mismatch/i).first().waitFor();
  await fits(page);
  page = await f.restart();
  await page.goto(f.app.url + route);
  await page.locator('[data-outcomes]').getByText(/mismatch/i).first().waitFor();
  const { outcomeChecks, cases } = await api('/api/bootstrap');
  assert.equal(outcomeChecks.length, 1);
  assert.equal(outcomeChecks[0].status, 'mismatch');
  assert.equal(cases.length, 1);
  assert.equal(cases[0].status, 'accepted', 'A release observation cannot rewrite patch acceptance');
  assert.equal(cases[0].release, undefined);
  assert.deepEqual(f.app.platformStore.list('workflowRuns'), []);
});

test('a scoped static render catches a mobile-only regression and exposes its evidence only in the authenticated history', { timeout: 45_000 }, async t => {
  const calls = [];
  const target = { id: 'public-home', domainId: 'fieldnotes', url: 'https://reader.example.org/', browser: true };
  const f = await exercise(t, { outcomeChecks: {
    targets: [target],
    readPage: async url => {
      calls.push(String(url));
      return {
        status: 200,
        html: '<style>@media(max-width: 500px){h1{opacity:0}}</style><main><h1>Read the guide</h1></main>'
      };
    }
  } });
  const { page, api } = f;
  const post = (action, input) => api('/api/domains/fieldnotes/planning/' + action, input);
  const { idea } = await post('idea', { title: 'Verify the reader journey' });
  const { lifecycle } = await post('draft', {
    definition: {
      name: 'Check the live article', objective: 'Readable paragraph on both screens',
      stages: [{ id: 'live', name: 'Reader acceptance', review: true, evidence: 'Public page on mobile and desktop' }]
    }
  });
  const version = { lifecycleId: lifecycle.id, expectedRevision: lifecycle.revision };
  const { digest } = await post('preview', version);
  const { lifecycle: active } = await post('activate', { ...version, digest });
  const { outcome } = await post('select', {
    lifecycleId: active.id, activeRevisionId: active.activeRevisionId, ideaId: idea.id, expectedRevision: idea.revision
  });
  await page.goto(f.app.url + '/#backlog/fieldnotes/' + outcome.id);
  const panel = page.locator('[data-outcomes]');
  await click(panel, 'Add check');
  await page.getByLabel('Check name').fill('Visible at both sizes');
  await page.getByLabel('Expected result').fill('Read the guide');
  await page.getByRole('combobox', { name: 'Method', exact: true }).selectOption('web');
  await click(page, 'Save check');
  await click(panel, 'Check now');
  const dialog = page.locator('#setup-dialog');
  await dialog.getByText(target.url, { exact: true }).waitFor();
  assert.deepEqual(calls, [], 'Saving and inspecting do not read the page');
  await click(dialog, 'Run check');
  await panel.locator('[data-result=mismatch]').waitFor({ timeout: 16_000 });
  await click(panel, 'History (1)');
  const exported = page.waitForEvent('download');
  await click(dialog, 'Export test example');
  const example = await exported;
  assert.deepEqual(JSON.parse(await readFile(await example.path(), 'utf8')), {
    format: 'workchoir.eval/v1', input: { content: 'mismatch', deployment: 'unknown', requireRevision: false }, expected: 'mismatch'
  });
  await click(dialog, 'View 390px preview');
  const preview = dialog.locator('img[alt^="390px"]');
  await preview.waitFor();
  assert.equal(await preview.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 390);
  await click(dialog, 'View 1280px preview');
  const desktop = dialog.locator('img[alt^="1280px"]');
  await desktop.waitFor();
  assert.equal(await desktop.evaluate(async img => { await img.decode(); return img.naturalWidth; }), 1280);
  assert.deepEqual(calls, [target.url]);
  const { outcomeChecks, requests } = await api('/api/bootstrap');
  const [check] = outcomeChecks;
  assert.equal(check.status, 'mismatch');
  assert.equal(requests.find(row => row.id === outcome.id)?.group, 'needs-me');
  assert.equal(check.observations, undefined);
  const path = '/api/outcome-checks/' + check.id;
  const history = (await api(path)).check.observations;
  assert.deepEqual(history[0].captures.map(image => image.width), [390, 1280]);
  assert.equal((await fetch(f.app.url + path + '/' + history[0].captures[0].id)).status, 401);
  f.noActions();
});

test('a job starter can be inspected, installed, reused and rolled back without creating work', { timeout: 45_000 }, async t => {
  const f = await exercise(t);
  let page = f.page;
  async function library() {
    await page.goto(f.app.url + '/#setup');
    await page.getByText('Job starters · practice, import and share', { exact: true }).click();
    return page.getByLabel('Template JSON');
  }
  const input = await library();
  const original = JSON.parse(await input.inputValue());
  const custom = { ...original, name: 'Site observations', id: 'site-observations', example: 'Why is the new heading still missing?' };
  await input.fill(JSON.stringify(custom));
  await click(page, 'Preview import');
  const install = page.getByRole('button', { name: 'Install template' });
  await install.waitFor();
  await fits(page);
  assert.equal((await f.api('/api/setup')).jobs.local.length, 0);
  await input.fill(JSON.stringify({ ...custom, name: 'Another name' }));
  assert.equal(await install.count(), 0, 'pending approval must clear after an edit');
  await input.fill(JSON.stringify(custom));
  await click(page, 'Preview import');
  await click(page, 'Install template');
  await page.getByRole('button', { name: 'Preview rollback' }).waitFor();
  assert.equal((await f.api('/api/setup')).jobs.local.length, 1);
  await click(page, 'Use starter');
  assert.equal(await page.getByLabel('What do you need help with?').inputValue(), custom.example);
  page = await f.restart();
  assert.deepEqual(JSON.parse(await (await library()).inputValue()), custom);
  await click(page, 'Preview rollback');
  await click(page, 'Confirm rollback');
  await page.getByRole('button', { name: 'Preview rollback' }).waitFor({ state: 'detached' });
  assert.equal((await f.api('/api/setup')).jobs.local.length, 0);
  assert.deepEqual(JSON.parse(await page.getByLabel('Template JSON').inputValue()), original);
  assert.deepEqual(f.app.platformStore.list('agents'), []);
  f.noActions();
});

test('redacted history transfers linked revisions across installations and remains inert on replay and restart', { timeout: 45_000 }, async t => {
  const source = await exercise(t);
  const thread = '/api/domains/fieldnotes/conversations/';
  const start = { agentId: 'local', skillId: 'investigate', message: 'Where did the private notebook go?', intent: 'answer', workType: 'diagnose' };
  const answered = await source.api(thread + 'send', start);
  const accepted = await source.api(thread + 'resolve', { id: answered.id, expectedRevision: answered.revision });
  const followup = { ...start, message: 'Is this the private copy?', from: accepted.id, fromRevision: accepted.revision };
  const linked = await source.api(thread + 'send', followup);
  const transfer = async workspace => {
    const { page } = workspace;
    await page.goto(workspace.app.url + '/#inbox');
    await page.getByText('Transfer redacted history', { exact: true }).click();
    const domain = page.getByLabel('History Domain');
    if (await domain.inputValue() !== 'fieldnotes') await domain.selectOption('fieldnotes');
    await fits(page);
    return page;
  };
  const origin = await transfer(source);
  const record = origin.getByLabel('History record');
  const root = '#ask/fieldnotes/' + encodeURIComponent(accepted.id);
  await record.selectOption(root);
  // A later toggle refreshes imported histories. It must keep the owner's chosen root.
  const panel = origin.getByText('Transfer redacted history', { exact: true });
  await panel.click();
  await record.waitFor({ state: 'hidden' });
  const refreshed = origin.waitForRequest(r => r.url().endsWith('/api/review-history') && r.postDataJSON().action === 'list');
  await panel.click();
  await refreshed;
  assert.equal(await record.inputValue(), root);
  const pending = origin.waitForEvent('download');
  await click(origin, 'Export history');
  const download = await pending;
  const serialized = await readFile(await download.path(), 'utf8');
  for (const privateValue of ['fieldnotes', 'private', accepted.id, linked.id, 'Local planning sheet']) {
    assert.ok(!serialized.includes(privateValue));
  }
  const bundle = JSON.parse(serialized);
  assert.equal(bundle.format, 'workchoir.history/v1');
  assert.deepEqual(bundle.records.map(r => [r.kind, r.group, r.links]),
    [['conversation', 'verified', [1]], ['conversation', 'needs-me', [0]]]);
  source.noActions();

  const target = await exercise(t);
  let page = await transfer(target);
  const restore = async (data, expected) => {
    await page.getByLabel('Redacted history JSON').setInputFiles({
      name: download.suggestedFilename(), mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(data))
    });
    const result = page.waitForResponse(r => r.url().endsWith('/api/review-history') && r.request().postDataJSON().action === 'restore');
    await click(page, 'Import as read-only');
    assert.equal((await result).status(), expected);
  };
  await restore({ ...bundle, records: [{ ...bundle.records[0], decision: !bundle.records[0].decision }, bundle.records[1]] }, 400);
  assert.equal(target.app.platformStore.list('reviewHistory').length, 0);
  await restore(bundle, 200);
  const link = page.getByRole('button', { name: /Open history.*2 records/ });
  await link.waitFor();
  await restore(bundle, 200);
  assert.equal(target.app.platformStore.list('reviewHistory').length, 1);
  await target.restart();
  page = await transfer(target);
  await page.getByRole('button', { name: /Open history.*2 records/ }).click();
  await page.getByText('Historical review', { exact: true }).first().waitFor();
  await click(page, 'View conversation 2');
  await page.getByText('2 · conversation · Revision ' + linked.revision, { exact: true }).waitFor();
  assert.equal(target.app.platformStore.list('conversations').length, 0);
  assert.equal((await target.api('/api/bootstrap')).requests.length, 0);
  target.noActions();
});
