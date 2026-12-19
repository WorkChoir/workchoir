import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { domainId, gapTitle, localModel, publicText, question, response, workspace } from './fixtures/documentation.mjs';

async function openGuide(t, server) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === server.url) return route.continue();
    errors.push('Unexpected request outside the synthetic installation');
    return route.abort();
  });
  t.after(() => assert.deepEqual(errors, []));
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const title = name => page.getByRole('heading', { name, exact: true });
  const dialog = page.getByRole('dialog');
  const ask = async value => {
    await page.getByLabel('Ask the guide', { exact: true }).fill(value);
    await button('Ask').click();
    await page.getByText(value, { exact: true }).waitFor();
  };
  await page.goto(server.url + '/#guide/' + domainId);
  return { page, button, title, dialog, ask };
}

test('the living guide renders diagrams, opens citations, preserves follow-ups and creates only a reviewed gap', { timeout: 60_000 }, async t => {
  const host = await workspace(t);
  const followup = 'What does the desk send?';
  const reply = 'The editorial desk sends approved notices.';
  const requests = [];
  const server = await host.start(createHomeLab, async request => {
    requests.push(request);
    const output = localModel(request);
    if (request.kind === 'ask' && request.prompt.includes(followup)) output.answer = reply;
    return output;
  });
  const { page, button, title, dialog, ask } = await openGuide(t, server);
  await title('Architecture').waitFor();
  await title('Sequence').waitFor();
  await title('Knowledge gaps').waitFor();
  await page.getByText(gapTitle, { exact: true }).waitFor();
  for (const name of ['Architecture diagram', 'Sequence diagram']) {
    const diagram = page.getByRole('group', { name });
    await diagram.waitFor();
    assert.match(await diagram.textContent(), /Editorial desk/);
    assert.match(await diagram.textContent(), /Public bulletin/);
    assert.match(await diagram.textContent(), /Send approved notice/);
  }
  assert.deepEqual(server.planning.snapshot(domainId).ideas, []);
  await ask(question);
  await page.getByText(response, { exact: true }).waitFor();
  const citation = page.getByRole('button', { name: /\[1\].*README\.md/ }).first();
  await citation.click();
  await dialog.locator('blockquote').filter({ hasText: publicText }).waitFor();
  await button('Close setup', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText(response, { exact: true }).waitFor();
  await ask(followup);
  await page.getByText(reply, { exact: true }).waitFor();
  assert.ok(requests.at(-1).prompt.includes(question));
  assert.ok(requests.at(-1).prompt.includes(response));
  await page.getByRole('link', { name: /Conversation/ }).click();
  await page.reload();
  await page.getByText(response, { exact: true }).waitFor();
  await page.getByText(reply, { exact: true }).waitFor();
  await button('Clear conversation').click();
  await button('Clear conversation', dialog).click();
  await dialog.waitFor({ state: 'hidden' });
  await page.getByText(response, { exact: true }).waitFor({ state: 'hidden' });
  assert.deepEqual(server.documentation.snapshot(domainId).messages, []);
  await page.getByRole('link', { name: 'Overview', exact: true }).last().click();
  await button('Create idea').click();
  await page.getByRole('link', { name: 'Open backlog', exact: true }).click();
  await title(gapTitle).waitFor();
  const { ideas, outcomes } = server.planning.snapshot(domainId);
  assert.equal(ideas.length, 1);
  assert.ok(ideas[0].guideRefs.length);
  assert.deepEqual(outcomes, []);
  assert.deepEqual(server.platformStore.listOutbox(), []);
});

test('Update guide follows a committed source change at phone width without exposing the checkout', { timeout: 45_000 }, async t => {
  const host = await workspace(t);
  const updatedTitle = 'How the new review process works';
  const newRule = 'Every notice now carries an approval receipt.';
  const updatedAnswer = 'A notice must carry an approval receipt.';
  const newGap = 'Clarify the approval receipt format';
  const server = await host.start(createHomeLab, async request => {
    const output = localModel(request);
    if (request.prompt.includes(newRule)) {
      if (request.kind === 'ask') output.answer = updatedAnswer;
      else {
        Object.assign(output, { title: updatedTitle, overview: newRule });
        output.gaps[0].title = newGap;
      }
    }
    return output;
  });
  const { page, title, button, ask } = await openGuide(t, server);
  await page.setViewportSize({ width: 390, height: 844 });
  await title('Architecture').waitFor();
  await ask(question);
  const initial = server.documentation.snapshot(domainId);
  assert.equal(initial.messages.length, 1);
  await host.put('README.md', newRule);
  const sha = host.commit();
  await button('Update guide').click();
  await page.getByText(updatedTitle, { exact: true }).waitFor();
  const latest = server.documentation.snapshot(domainId);
  assert.notEqual(latest.document.id, initial.document.id);
  assert.equal(latest.version, initial.version + 1);
  const [claim] = server.guide.snapshot(domainId).claims;
  assert.equal(claim.citation.version, sha);
  assert.notEqual(claim.id, initial.messages[0].claimIds[0]);
  assert.deepEqual(latest.messages, []);
  assert.deepEqual(latest.document.gaps[0].claimIds, [claim.id]);
  assert.equal(await page.getByText(response, { exact: true }).count(), 0);
  await ask('What does a notice have to carry?');
  await page.getByText(updatedAnswer, { exact: true }).waitFor();
  assert.deepEqual(server.documentation.snapshot(domainId).messages[0].claimIds, [claim.id]);
  const gap = page.getByRole('article').filter({ has: title(newGap) });
  await button('Create idea', gap).click();
  await gap.getByRole('link', { name: 'Open backlog' }).waitFor();
  assert.deepEqual(server.planning.snapshot(domainId).ideas[0].guideRefs, [claim.id]);
  assert.ok(!(await page.locator('body').innerText()).includes(host.root));
  assert.ok(await page.locator('html').evaluate(root => root.scrollWidth <= root.clientWidth), 'Guide should fit a phone screen.');
});

test('a disabled Domain exposes its approved library and keeps source management unavailable', { timeout: 45_000 }, async t => {
  const host = await workspace(t);
  const documentation = { library: { root: host.library, paths: ['overview.md'] } };
  await host.configure([{ ...host.domain, enabled: false, documentation }]);
  const requests = [];
  const server = await host.start(createHomeLab, async request => { requests.push(request); return localModel(request); });
  const { page, button, ask } = await openGuide(t, server);
  await page.getByRole('link', { name: 'Sources · 1' }).waitFor();
  assert.equal(await button('Add source').count(), 0);
  await ask('What do archived handbooks record?');
  await page.getByRole('button', { name: /\[1\].*overview\.md/ }).waitFor();
  await page.getByRole('link', { name: 'Sources · 1' }).click();
  await button('Open source').waitFor();
  assert.equal(await button('Remove').count(), 0);
  assert.equal(await button('Replace files').count(), 0);
  assert.ok(!(await page.locator('body').innerText()).includes(host.root));
  assert.deepEqual(requests, []);
});

test('upload keeps the editor open through a slow guide refresh so an immediate question goes to the current source', { timeout: 30_000 }, async t => {
  const host = await workspace(t);
  await host.configure([{ ...host.domain, documentation: undefined }]);
  const server = await host.start(createHomeLab);
  const { page, button, dialog, ask } = await openGuide(t, server);
  await button('Add source').click();
  await dialog.getByLabel('Source name', { exact: true }).fill('Bulletin schedule');
  const bulletin = 'The weekly bulletin publishes on Wednesday at noon.';
  await dialog.locator('input[type=file]:not([webkitdirectory])').setInputFiles({
    name: 'schedule.md', mimeType: 'text/markdown', buffer: Buffer.from(bulletin),
  });
  const guideUrl = server.url + '/api/domains/' + domainId + '/guide';
  const release = Promise.withResolvers();
  await page.route(guideUrl, async route => {
    await release.promise;
    await route.continue();
  });
  try {
    const saved = page.waitForResponse(response => response.url() === guideUrl + '/add' && response.ok());
    const refresh = page.waitForRequest(request => request.url() === guideUrl && request.method() === 'GET');
    await button('Add to guide', dialog).click();
    await Promise.all([saved, refresh]);
    assert.ok(await dialog.isVisible(), 'The previous guide must not accept input before the new source is loaded.');
  } finally { release.resolve(); }
  await dialog.waitFor({ state: 'hidden' });
  assert.equal(await page.getByRole('link', { name: 'Sources · 1' }).count(), 1);
  const immediate = 'When does the weekly bulletin publish?';
  await ask(immediate);
  await page.getByRole('button', { name: /\[1\].*schedule\.md/ }).waitFor();
  assert.equal(await page.getByLabel('Ask the guide', { exact: true }).inputValue(), immediate);
  const [message] = server.documentation.snapshot(domainId).messages;
  assert.equal(message.question, immediate);
  assert.match(message.answer, /Wednesday at noon/);
  assert.deepEqual(message.claimIds, server.guide.snapshot(domainId).claims.map(claim => claim.id));
});

test('active guide cards follow the current Domain name and keep the original purpose in the plan', async t => {
  const host = await workspace(t);
  const server = await host.start(createHomeLab);
  const purpose = 'Explain the old noticeboard.';
  const guide = server.platformStore.create('agents', {
    name: 'Documentation', domainId, guideOnly: true, state: 'active', purpose,
    roleTemplateId: 'researcher', provider: 'codex', runtime: 'docker-microvm',
    capabilities: ['context.read', 'artifact.write'], allowedOutputs: ['research-note']
  });
  const { page, button, title, dialog } = await openGuide(t, server);
  await page.route('**/api/agents/' + guide.id + '/preview', route =>
    route.fulfill({ json: { agent: guide, preview: { digest: 'example' } } }));
  await page.goto(server.url + '/#domain/' + domainId);
  const card = page.locator('.agent-card').filter({ has: title('Documentation') });
  await card.waitFor();
  assert.match(await card.innerText(), /Public bulletin/);
  assert.doesNotMatch(await card.innerText(), /old noticeboard/);
  await button('Inspect plan', card).click();
  await dialog.getByText(purpose, { exact: true }).waitFor();
  assert.deepEqual(server.platformStore.get('agents', guide.id), guide);
});
