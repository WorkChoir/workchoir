import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';

async function fixture(t) {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-planning-browser-'));
  const app = await createHomeLab({ dataDir, port: 0 });
  t.after(async () => {
    try { await app.close(); } finally { await rm(dataDir, { recursive: true, force: true }); }
  });
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(10_000);
  const errors = [];
  t.after(() => assert.deepEqual(errors, []));
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === app.url) return route.continue();
    errors.push('Unexpected request outside the synthetic installation');
    return route.abort();
  });
  const dialog = page.getByRole('dialog');
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const section = name => page.getByRole('navigation', { name: 'Domain sections' }).getByRole('link', { name, exact: true }).click();
  const field = (name, root = dialog) => root.getByLabel(name, { exact: true });
  const input = (name, value) => field(name).fill(value);
  const confirm = async name => {
    await button(name, dialog).click();
    await dialog.waitFor({ state: 'hidden' });
  };
  const progress = async (label, observation) => {
    await button(label).click();
    if (observation) await input('Observation and source', observation);
    await confirm(label);
  };
  const plan = () => app.planning.snapshot('fieldnotes');
  await page.goto(app.url + '/#domain/fieldnotes');
  return { app, page, dialog, button, field, input, section, confirm, progress, plan };
}

test('a Domain owner designs a lifecycle, verifies an outcome and follows a cited guide answer into the backlog', { timeout: 90_000 }, async t => {
  const { app, page, dialog, button, field, input, section, confirm, progress, plan } = await fixture(t);
  await section('Lifecycles');
  await button('New lifecycle').click();
  await input('Describe the work', 'Inspect the page then Review evidence');
  await button('Build diagram', dialog).click();
  await input('Lifecycle name', 'Publishing check');
  await confirm('Save draft');
  await button('Preview').click();
  await confirm('Activate version');
  assert.equal(plan().lifecycles[0].version, 1);

  await section('Backlog');
  await button('Add idea').click();
  await input('Title', 'Verify the public digest');
  await input('Priority', '2');
  await confirm('Save idea');
  assert.equal(plan().ideas.length, 1);
  assert.equal(plan().outcomes.length, 0);
  await button('Select lifecycle').click();
  await field('Lifecycle').selectOption({ label: 'Publishing check · v1' });
  await confirm('Start case');
  await page.getByRole('heading', { name: 'Case history' }).waitFor();
  assert.equal(plan().outcomes.length, 1);
  await progress('Add evidence', 'Observed the expected page heading and first paragraph.');
  await progress('Finish stage');
  await page.reload();
  await page.getByRole('heading', { name: 'Case history' }).waitFor();
  assert.deepEqual(plan().outcomes[0].stages.map(stage => stage.status), ['satisfied', 'active']);
  await progress('Add evidence', 'Verified the publication receipt in the release log.');
  await progress('Submit for review');
  await progress('Approve stage');
  await button('Verify outcome').click();
  await confirm('Complete case');
  assert.equal(plan().outcomes[0].status, 'completed');

  await section('Guide');
  await button('Add source').click();
  await input('Source name', 'Editorial guidelines');
  const source = 'The weekly digest publishes on Wednesday at noon.';
  await dialog.locator('input[type=file]:not([webkitdirectory])').setInputFiles({
    name: 'schedule.md', mimeType: 'text/markdown', buffer: Buffer.from(source),
  });
  await confirm('Add to guide');
  await field('Ask the guide', page).fill('When does the weekly digest publish?');
  await button('Ask').click();
  await page.getByText(/Wednesday at noon/).first().waitFor();
  const citation = page.getByRole('button', { name: /\[1\].*schedule\.md/ });
  await citation.click();
  await dialog.locator('blockquote').filter({ hasText: source }).waitFor();
  await confirm('Close setup');
  await citation.waitFor();
  assert.equal(await field('Ask the guide', page).inputValue(), 'When does the weekly digest publish?');
  await button('Create idea').click();
  await input('Title', 'Confirm next publication date');
  await confirm('Save idea');
  await section('Backlog');
  await page.reload();
  await page.getByRole('heading', { name: 'Confirm next publication date' }).waitFor();
  const saved = plan();
  const cited = saved.ideas.find(item => item.title === 'Confirm next publication date');
  assert.equal(cited.status, 'open');
  assert.ok(cited.guideRefs.length > 0);
  assert.equal(saved.outcomes.length, 1);
  await section('Guide');
  await page.getByRole('link', { name: 'Sources · 1' }).click();
  await button('Remove').click();
  await confirm('Remove source');
  await page.getByRole('link', { name: 'Sources · 0' }).waitFor();
  await section('Backlog');
  await button('Add idea').waitFor();
  assert.equal(await page.getByText('Confirm next publication date').count(), 0);
  assert.equal(plan().ideas.length, 1);
  assert.equal(plan().outcomes[0].status, 'completed');
  assert.equal(app.platformStore.listOutbox().length, 0);
});

test('a starter lifecycle becomes an editable draft with required and optional release targets', { timeout: 60_000 }, async t => {
  const { page, dialog, field, section, input, button, plan, confirm } = await fixture(t);
  await section('Lifecycles');
  const picker = field('Starting point', page);
  await picker.waitFor();
  const options = await picker.getByRole('option').allTextContents();
  for (const label of ['Editorial publishing', 'Place coverage', 'Multi-platform release', 'Learning content',
    'Product feedback', 'Community triage', 'Household automation']) assert.ok(options.includes(label), label);
  await picker.selectOption({ label: 'Multi-platform release' });
  await button('Use template').click();
  await input('Lifecycle name', 'Client rollout');
  assert.deepEqual(plan().lifecycles, []);
  await confirm('Save draft');
  const [draft] = plan().lifecycles;
  assert.equal(draft.name, 'Client rollout');
  assert.ok(!draft.activeRevisionId);
  const targets = draft.definition.stages.find(stage => stage.deliverables.length === 4)?.deliverables;
  assert.ok(targets, 'One stage must group the four release targets');
  for (const name of ['API', 'Android', 'iOS', 'Web']) {
    const target = targets.find(item => item.name.includes(name));
    assert.ok(target?.evidence, name + ' needs completion evidence');
    assert.equal(target.required, name !== 'Web');
  }
  await button('Preview').click();
  await dialog.getByText(/Web.*Optional/).waitFor();
  await confirm('Activate version');
  await page.reload();
  await page.getByRole('heading', { name: 'Client rollout' }).waitFor();
  const [active] = plan().lifecycles;
  assert.equal(active.version, 1);
  assert.deepEqual(active.activeDefinition, draft.definition);
  assert.deepEqual(plan().outcomes, []);
});

test('a city keeps the linked country evidence revision after newer reports and closing the read-only view', { timeout: 60_000 }, async t => {
  const { page, dialog, input, button, section, plan, confirm } = await fixture(t);
  const country = 'National holiday timetable', city = 'Review the city schedule';
  const row = name => page.getByRole('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  const evidence = name => row(name).getByText('Evidence and history', { exact: true }).click();
  await section('Backlog');
  for (const [title, note] of [[country, 'The public notice confirms weekday opening hours.'], [city, 'Review local variations.']]) {
    await button('Add idea').click();
    await input('Title', title);
    await input('Evidence', note);
    await confirm('Save idea');
    await row(title).waitFor();
  }
  const origin = () => plan().ideas.find(idea => idea.title === country);
  const revision = origin().revision;
  await evidence(country);
  await button('Link evidence to other ideas', row(country)).click();
  await dialog.getByRole('checkbox', { name: /Review the city schedule/ }).check();
  await confirm('Link evidence');
  const linked = plan().ideas.find(idea => idea.title === city).evidence.at(-1);
  assert.equal(linked.relatedIdeaId, origin().id);
  assert.equal(linked.relatedRevision, revision);
  await button('Manage', row(country)).click();
  await input('Additional evidence', 'Weekend hours were revised.');
  await confirm('Save changes');
  assert.notEqual(origin().revision, revision);
  await page.reload();
  await evidence(city);
  const label = country + ' · linked revision ' + revision + ' · now revision ' + origin().revision;
  const reference = button(label, row(city));
  await reference.click();
  await dialog.getByText(label, { exact: true }).waitFor();
  await dialog.getByText('The public notice confirms weekday opening hours.', { exact: true }).waitFor();
  await confirm('Close setup');
  await reference.waitFor();
  assert.deepEqual(plan().outcomes, []);
});

test('a linked demo ticket reads the current issue and only simulates the reviewed reply', { timeout: 60_000 }, async t => {
  const { app, page, dialog, section, input, button, plan, confirm } = await fixture(t);
  await page.setViewportSize({ width: 390, height: 844 });
  await section('Backlog');
  await button('Link issue or PR').click();
  await input('Issue or pull request number', '1');
  await confirm('Add to backlog');
  const [idea] = plan().ideas;
  assert.equal(idea.ticket.externalId, '1');
  assert.equal(idea.ticket.source, 'github');
  assert.equal(idea.title, idea.ticket.title);
  await page.getByRole('heading', { name: idea.title }).waitFor();
  await page.getByText('Evidence and history', { exact: true }).click();
  assert.ok(await page.locator('html').evaluate(root => root.scrollWidth <= root.clientWidth),
    'A linked ticket must fit the viewport at phone width');
  await button('Draft reply').click();
  const comment = 'I will verify this behavior against the test suite.';
  await input('Comment', comment);
  await button('Preview reply', dialog).click();
  await dialog.getByText(comment, { exact: true }).waitFor();
  await dialog.getByText(/No comment will leave/).waitFor();
  const replies = () => app.platformStore.list('ticketReplies');
  assert.deepEqual(replies().map(item => item.status), ['pending']);
  await confirm('Simulate approval');
  assert.deepEqual(replies().map(item => item.status), ['simulated']);
  assert.equal(replies()[0].text, comment);
  assert.equal(replies()[0].commentId, null);
  assert.deepEqual(plan().outcomes, []);
  assert.deepEqual(app.platformStore.listOutbox(), []);
});

test('persistent work connects Goal, Idea, worker limits and a reviewed Lesson through Home Lab', async t => {
  const { app, page, button, field, dialog, input, section, confirm, plan } = await fixture(t);
  await section('Goals & lessons');
  await button('Create Goal').click();
  await input('Desired outcome', 'Grow repeat readership');
  await input('Measure and approved source', 'Approved aggregate');
  await input('Target', '150');
  await input('Review by', new Date(Date.now()+15*86400000).toISOString().slice(0,16));
  await confirm('Activate Goal');
  await page.getByText('unmeasured',{exact:true}).waitFor();
  await button('Record observation').click();
  await input('Observed value','120');
  await input('Evidence and time window','Last 28 days');
  await confirm('Record observation');
  await button('Check now').click();
  await confirm('Check now');
  assert.equal(plan().ideas.length,1);
  assert.equal(plan().outcomes.length,0);
  await page.getByRole('link',{name:'Workers',exact:true}).click();
  await button('Edit limits').click();
  await field('Concurrent Domains').selectOption('2');
  await field('Shared provider limit').selectOption('2');
  await confirm('Save worker limits');
  await page.getByText('0 of 2 reserved').waitFor();
  const c=app.store.create({projectId:'fieldnotes', domainId:'fieldnotes', workflowId:'development', executor:'demo',
    title:'Try a new site', objective:'Preserve existing links.'}, 'example-work-01').record;
  app.store.update(c.id,{status:'failed',error:'Unknown build tool version.'},'Tool missing');
  await page.goto(app.url + '/#case/'+c.id);
  await page.reload();
  await page.getByRole('link',{name:'Work thread · history & lessons'}).click();
  await page.getByText('Current path',{exact:true}).waitFor();
  assert.doesNotMatch(await page.locator('#main').innerText(), /\bfalse\b/);
  await button('Propose a lesson').click();
  assert.match(await field('Reusable guidance').inputValue(),/pinned tool/);
  await confirm('Save for review');
  await button('Approve lesson').click();
  await confirm('Approve lesson');
  await button('Withdraw lesson').click();
  await confirm('Withdraw lesson');
  await page.getByText('withdrawn',{exact:true}).waitFor();
  await page.setViewportSize({width:390,height:844});
  await dialog.waitFor({state:'hidden'});
  assert.equal(await page.evaluate(() => globalThis.document.documentElement.scrollWidth > globalThis.innerWidth),false);
});
