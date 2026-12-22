import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { chromium } from 'playwright';
import { AppError } from '../lib/store.mjs';
import { planDigest } from '../lib/delivery.mjs';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { createDemoRepository, runProcess } from '../lib/executor.mjs';
import { readPublicArticle } from '../lib/research-sources.mjs';

const title = 'Reviewing a handoff';
const articlePath = 'content/posts/reviewing-a-handoff.md';
const url = 'https://example.org/posts/reviewing-a-handoff/';
const first = 'An owner can review the latest proposal alongside its earlier versions before choosing the brief.';
const last = 'A manager can draft a short announcement after the published article has been independently verified.';
const markdown = `---\ntitle: "${title}"\n---\n\n${first}\n\n${last}\n`;

async function fixture(t) {
  // Close Chromium before the test server so a polling connection cannot stall teardown.
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const root = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-browser-')));
  const original = process.env.PATH;
  let app;
  t.after(async () => {
    try { await app?.close(); }
    finally {
      process.env.PATH = original;
      // The executor protects the captured brief and its parent with mode 0500.
      const context = join(root, 'data', 'context');
      for (const entry of await readdir(context, { recursive: true, withFileTypes: true }).catch(() => [])) {
        if (entry.isDirectory()) await chmod(join(entry.parentPath, entry.name), 0o700);
      }
      await rm(root, { recursive: true, force: true });
    }
  });
  const source = join(root, 'site');
  await createDemoRepository(source);
  // The actual executor prepares an isolated Git checkout. Only its coding CLI is a fixture.
  await writeFile(join(root, 'codex'), `#!/bin/sh
set -eu
if [ "$1" = "--version" ]; then exit 0; fi
request=$(cat)
case "$request" in
  'SCOPE CHECK.'*)
    echo "$@" | grep -q 'sandbox read-only'
    case "$request" in
      *'"direction":"Trim only whitespace"'*) decision='{"action":"retry","reason":"Fits the approved handler."}' ;;
      *) decision='{"action":"revise","reason":"Offline operation invalidates the server requirement."}' ;;
    esac
    node -e 'console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:process.argv[1]}}))' "$decision"
    exit 0 ;;
  'RESEARCH PHASE.'*)
    echo "$@" | grep -q 'sandbox read-only'
    case "$request" in
      *'"priorPlanDigest"'*) echo "$request" | grep -q '"direction":"Move to a typed site"' ;;
    esac
    while [ "$1" != "--output-schema" ]; do shift; done
    node -e '
      const schema = require(process.argv[1]);
      const allowed = schema.properties.sources.items.enum;
      if (!schema.properties.attachments.items.enum.includes("spec.md")) process.exit(1);
      const sources = ["greeting.mjs"];
      if (allowed.includes("themes/layout/README.md")) {
        sources.push(process.argv[2].includes("Use the pinned layout") ? "themes/layout/README.md" : "missing.html");
      }
      const result = {findings:"The greeting is not normalized. ".repeat(450) + "End of research ✓",sources,attachments:["spec.md"]};
      console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text: JSON.stringify(result)}}));
    ' "$2" "$request"
    exit 0 ;;
  'DESIGN PHASE.'*)
    echo "$@" | grep -q 'sandbox read-only'
    while [ "$1" != "--output-schema" ]; do shift; done
    node -e '
      const schema = require(process.argv[1]);
      const change = schema.properties.changes.items;
      if (!schema.required.includes("decisions") || !change.required.includes("files") ||
          !change.required.includes("validation") || !process.argv[2].includes("End of research ✓")) process.exit(1);
      const result = {decisions:"Keep normalization in the greeting function. ".repeat(320) + "End of design ✓", changes:[
        {title:"Normalize greeting",objective:"Trim whitespace.",files:["greeting.mjs"],validation:"Test spaces"},
        {title:"Handle absence",objective:"Cover empty strings.",files:["greeting.mjs"],validation:"Test missing value"}
      ]};
      if (process.argv[2].includes("Move to a typed site")) {
        result.decisions = "Replace the old generator with a statically checked site.";
        result.changes = [{title:"Build a typed page",objective:"Render the home page.",files:["site.ts"],validation:"Check types."}];
      }
      process.stdout.write(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:JSON.stringify(result)}}));
    ' "$2" "$request"
    exit 0 ;;
  *'IMPLEMENT PHASE.'*)
    echo "$@" | grep -q 'sandbox workspace-write'
    echo '// Reviewed behavior' >> greeting.mjs
    exit 0 ;;
esac
mkdir -p content/posts
cat >${articlePath} <<'POST'
${markdown}POST
`, { mode: 0o700 });
  await writeFile(join(root, 'gh'), '#!/bin/sh\n[ "$1" = "--version" ]\n', { mode: 0o700 });
  process.env.PATH = root + delimiter + original;
  const configPath = join(root, 'config.json');
  const domain = { id: 'editorial', name: 'Editorial', repositoryPath: source, githubRepository: 'example-owner/site',
    publishing: { repositoryBindingId: 'primary', directory: 'content/posts', baseUrl: 'https://example.org/posts/' },
    release: { enabled: true } };
  await writeFile(configPath, JSON.stringify({ domains: [domain] }));
  const remote = { pushes: 0, requests: [], merged: false, published: false };
  const releaseAdapters = {
    git: {
      prepare: async () => ({ commitSha: 'b'.repeat(40) }),
      push: async () => { remote.pushes++; },
    },
    github: {
      getBase: async () => ({ sha: (await readFile(join(source, '.git/refs/heads/main'), 'utf8')).trim() }),
      findPullRequest: async () => remote.pr,
      createPullRequest: async request => {
        remote.requests.push(request);
        remote.pr = { number: 7, url: 'https://github.com/example-owner/site/pull/7', headSha: request.expectedHead,
          headRepository: domain.githubRepository, headBranch: request.branch, baseBranch: request.baseBranch };
        return remote.pr;
      },
      observe: async () => ({ state: remote.merged ? 'merged' : 'waiting_review', pr: remote.pr, checks: [],
        reason: remote.merged ? 'Merged on GitHub.' : 'Draft waiting for review.' }),
    },
  };
  const readArticle = target => readPublicArticle(target, { request: async () => {
    if (!remote.published) throw Object.assign(new Error('Article still offline.'), { statusCode: 404 });
    return { contentType: 'text/html', content: `<article><h1>${title}</h1><p>${first}</p><p>${last}</p></article>` };
  } });
  app = await createHomeLab({ dataDir: join(root, 'data'), port: 0, configPath, releaseAdapters, readArticle });
  const { platformStore, domainAPI: { workflows } } = app;
  const capabilities = ['context.read', 'artifact.write'];
  const editor = { domainId: domain.id, state: 'active', name: 'Content manager', roleTemplateId: 'content-editor', capabilities };
  platformStore.create('agents', editor, 'editor');
  platformStore.create('agents', { ...editor, name: 'Social manager', roleTemplateId: 'social-manager',
    capabilities: [...capabilities, 'social.draft'] }, 'manager');
  const draft = workflows.saveDraft({ domainId: domain.id, name: 'Weekly topics', objective: 'Propose an article.',
    steps: [{ id: 'proposal', agentId: 'editor', name: 'Proposal', capabilities }, { id: 'review', name: 'Review', kind: 'owner-review' }] });
  workflows.activate(draft.id, { expectedRevision: draft.revision, previewDigest: workflows.preview(draft.id).digest });
  const run = workflows.start(draft.id, { idempotencyKey: 'browser-run', dispatch: false });
  // Drive the same server-side contracts without a Temporal worker or an agent subscription.
  function finish(id, output) {
    const claim = workflows.claim(id);
    assert.equal(claim.status, 'claimed');
    return workflows.handoff(id, { expectedRevision: claim.run.revision, attemptId: claim.attempt.id,
      result: { status: 'completed', artifacts: [], ...output } });
  }
  const proposal = summary => finish(run.id, { summary, topics: [{ title }] });
  return { app, browser, remote, source, run, finish, proposal };
}

test('editorial review through local application, draft PR, publication and social review in Chromium', { timeout: 90_000 }, async t => {
  const { app, browser, remote, source, run, finish, proposal } = await fixture(t);
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('**/*', route => {
    if (new URL(route.request().url()).origin === app.url) return route.continue();
    errors.push('Unexpected request outside the test server');
    return route.abort();
  });
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  const timeline = page.locator('.workflow-results');
  proposal('Outline one');
  await page.goto(app.url + '/#run/' + encodeURIComponent(run.id));
  for (const [note, revision] of [['Show a concrete example.', 'Outline two'], ['Explain review.', 'Outline three']]) {
    await page.getByLabel('Workflow review note').fill(note);
    await button('Request rework').click();
    await timeline.getByText(note, { exact: true }).waitFor();
    proposal(revision);
    await page.reload();
  }
  await timeline.getByText('Outline three', { exact: true }).waitFor();
  assert.match(await timeline.innerText(), /Proposal · V1.*Show a concrete example\..*Proposal · V2.*Explain review\..*Proposal · V3/s);
  await timeline.getByText(/Proposal · V1/).click();
  await timeline.getByText('Outline one', { exact: true }).waitFor();
  await button('Accept and assign Developer').click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Suggested angle').selectOption({ label: title });
  assert.equal(await dialog.getByLabel('Article slug').inputValue(), 'reviewing-a-handoff');
  assert.equal(await dialog.getByLabel(/After publication/).inputValue(), 'manager');
  await dialog.getByRole('button', { name: 'Accept and assign Developer' }).click();
  await page.waitForURL(/#case\//);
  await button('Accept prepared result').click();
  await button('Apply patch to repository').click();
  await page.getByRole('heading', { name: 'Patch applied to repository.' }).waitFor();
  await page.getByText('No PR requested', { exact: true }).waitFor();
  assert.equal(await readFile(join(source, articlePath), 'utf8'), markdown);
  assert.equal(remote.pushes, 0);
  assert.equal(remote.requests.length, 0);

  await page.reload();
  const mode = page.getByLabel('Pull request and merge policy');
  assert.equal(await mode.inputValue(), 'draft');
  await mode.selectOption('manual');
  await mode.selectOption('draft');
  await button('Commit and open PR').click();
  await link('Open pull request #7').waitFor();
  assert.equal(remote.pushes, 1);
  assert.deepEqual(remote.requests.map(req => req.draft), [true]);
  const [record] = app.store.list();
  assert.equal(record.release.autoMerge, false);
  assert.equal(record.article.runId, run.id);
  remote.merged = true;
  await button('Check PR now').click();
  await page.getByText('Merged on GitHub.', { exact: true }).waitFor();
  const check = () => Promise.all([
    page.waitForResponse(response => response.url().endsWith('/publication') && response.status() === 200),
    button('Check publication').click(),
  ]);
  const [unpublished] = await check();
  assert.equal((await unpublished.json()).publication.state, 'awaiting_publication');
  await page.getByText(/Next check/).first().waitFor();
  assert.equal(app.platformStore.list('workflowRuns').length, 1);
  assert.equal(await link('Open social drafts').count(), 0);
  remote.published = true;
  await check();
  await link('Open social drafts').waitFor();
  const receipt = app.platformStore.get('publications', record.id);
  assert.equal(receipt.url, url);
  finish(receipt.socialRunId, { summary: 'Both drafts ready', socialDrafts: [
    { channel: 'X', text: 'Read the new guide. ' + url }, { channel: 'LinkedIn', text: 'How our team reviews its work. ' + url },
  ] });
  await page.reload();
  await link('Open social drafts').click();
  await timeline.getByText('Both drafts ready', { exact: true }).waitFor();
  assert.match(await timeline.innerText(), /X.*Read the new guide.*LinkedIn.*How our team reviews its work/s);
  assert.equal(await link(title).getAttribute('href'), url);
  await button('Accept prepared result').click();
  await timeline.getByText('You accepted the preparation').waitFor();
  await link('Developer work').click();
  await link('Editorial history').click();
  await page.reload();
  await page.getByText('Full work history', { exact: true }).click();
  const history = page.locator('.work-history');
  await history.getByRole('link', { name: /PR #7/ }).waitFor();
  assert.match(await history.innerText(), /Developer work.*Pull request.*merged.*Public article.*published.*X draft.*LinkedIn draft.*Social review.*accepted/is);
  await link('Open Developer work').click();
  await link('Open pull request #7').waitFor();
  assert.equal(app.platformStore.list('workflowRuns').length, 2);
  assert.deepEqual(errors, []);
});

test('Developer work can move to a new base only as a separate review', { timeout: 60_000 }, async t => {
  const { app, browser, remote, source } = await fixture(t);
  const page = await browser.newPage({ serviceWorkers: 'block' });
  page.setDefaultTimeout(7500);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(app.url);
  await button('New work').first().click();
  await page.locator('.source-summary').getByText('GitHub main').waitFor();
  await page.getByLabel('Work title').fill('Write an example');
  await page.getByLabel('The objective').fill('Add an article.');
  await page.getByLabel('Expected result').selectOption('change');
  await page.getByLabel('Acceptance criteria').fill('Include a concrete example.');
  await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles({
    name: 'outline.md', mimeType: 'text/markdown', buffer: Buffer.from('Keep this outline.'),
  });
  await button('Prepare work').click();
  await button('Accept prepared result').click();
  const mode = page.getByLabel('Pull request and merge policy');
  assert.equal(await mode.inputValue(), 'draft');
  await page.locator('.attempt-panel .source-summary').waitFor();
  const moved = await runProcess('git', ['-c', 'user.name=Owner', '-c', 'user.email=test@example.org',
    'commit', '--allow-empty', '-m', 'Another update'], { cwd: source });
  assert.equal(moved.code, 0, moved.stderr);
  await button('Commit and open PR').click();
  await button('Refresh against main').waitFor();
  const [prior] = app.store.list();
  assert.equal(prior.release.beforePush, true);
  assert.equal(prior.release.failureCode, 'remote_base_changed');
  assert.ok(prior.release.observedBase);
  assert.equal(await page.getByText(/checks will appear/i).count(), 0);
  await button('Refresh against main').click();
  assert.equal(await page.getByLabel('Preparation method').inputValue(), 'reapply');
  await button('Create new attempt').click();
  await button('Accept prepared result').waitFor();
  const [next] = app.store.list();
  assert.equal(next.status, 'review_ready');
  assert.equal(next.recoveryOf, prior.id);
  assert.equal(next.objective, prior.objective);
  assert.equal(next.criteria, 'Include a concrete example.');
  assert.equal(next.contextBundle.digest, prior.contextBundle.digest);
  assert.equal(next.baseCommit, prior.release.observedBase);
  assert.equal(next.evidence.diff, prior.evidence.diff);
  assert.notEqual(next.evidence.digest, prior.evidence.digest);
  assert.equal(next.decision, null);
  assert.equal(next.release, undefined);
  assert.equal(remote.pushes, 0);
  assert.equal(remote.requests.length, 0);
  assert.deepEqual(app.store.get(prior.id), prior);
  await page.getByRole('link', { name: 'Previous attempt' }).click();
  await page.getByRole('link', { name: 'Open the next attempt' }).first().waitFor();
  assert.equal(await button('Refresh against main').count(), 0);
  assert.equal(await button('Commit and open PR').count(), 0);
  await page.setViewportSize({ width: 375, height: 812 });
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  assert.deepEqual(errors, []);
});

test('a blocking question waits for an answer and returns to its own step before review', async t => {
  const { app, browser, run, finish, proposal } = await fixture(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  finish(run.id, { summary: 'Waiting for an audience', topics: [{ title }],
    openQuestions: [{ question: 'Who is the audience?', blocking: true }] });
  await page.goto(app.url + '/#run/' + encodeURIComponent(run.id));
  const answer = page.getByLabel('Your answer', { exact: true });
  await answer.waitFor();
  assert.equal(await page.getByRole('button', { name: /Accept/ }).count(), 0);
  await answer.fill('Write for new maintainers.');
  await page.getByRole('button', { name: 'Answer and retry step' }).click();
  await page.getByText('Write for new maintainers.', { exact: true }).waitFor();
  const ready = proposal('Revised for maintainers');
  assert.equal(ready.reworkCount, 1);
  assert.equal(ready.status, 'waiting_review');
  await page.reload();
  await page.getByRole('button', { name: 'Accept and assign Developer' }).waitFor();
  assert.equal(await page.getByLabel('Workflow review note').inputValue(), '');
});

test('phased Developer design approval creates one change at a time against the previous merge', { timeout: 75_000 }, async t => {
  const { app, browser, remote, source } = await fixture(t);
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(13000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  await page.goto(app.url);
  await button('New work').first().click();
  await page.getByLabel('Work title').fill('Make greetings robust');
  await page.getByLabel('The objective').fill('Read the specification, document decisions and implement in small changes.');
  await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles({
    name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('Normalize whitespace and handle an empty value.'),
  });
  await button('Start research and design').click();
  await button('Approve plan and prepare first change').waitFor();
  const [plan] = app.store.list();
  assert.equal(plan.status, 'design_review');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#sidebar').evaluate(node => Promise.all(node.getAnimations().map(animation => animation.finished)));
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await page.setViewportSize({ width: 1200, height: 900 });
  assert.ok(plan.research.findings.length > 12000 && plan.research.findings.endsWith('End of research ✓'));
  assert.ok(plan.design.decisions.length > 12000 && plan.design.decisions.endsWith('End of design ✓'));
  assert.equal(plan.design.changes.length, 2);
  assert.equal(app.store.list().length, 1);
  assert.equal(remote.pushes, 0);
  assert.equal(await button('Accept prepared result').count(), 0);
  await button('Approve plan and prepare first change').click();
  await link('Open change 1').click();
  await button('Accept prepared result').click();
  await button('Commit and open PR').click();
  await link('Open pull request #7').waitFor();
  const [firstChange] = app.store.list();
  assert.equal(app.store.list().length, 2);
  assert.equal(firstChange.deliveryPart.index, 0);
  assert.equal(firstChange.contextBundle.digest, plan.contextBundle.digest);
  await link('Back to implementation plan').click();
  await button('Pause after current change').click();
  await button('Resume preparations').waitFor();
  await page.goto(app.url + '/#case/' + firstChange.id);
  const git = async args => {
    const result = await runProcess('git', args, { cwd: source });
    assert.equal(result.code, 0, result.stderr);
    return result.stdout.trim();
  };
  await writeFile(join(source, 'greeting.mjs'), await readFile(join(firstChange.checkoutPath, 'greeting.mjs')));
  await git(['-c', 'user.name=Owner', '-c', 'user.email=test@example.org', 'commit', '-am', 'First merge']);
  remote.pr.mergeSha = await git(['rev-parse', 'HEAD']);
  remote.merged = true;
  await button('Check PR now').click();
  await page.waitForFunction(() => !globalThis.document.body.innerText.includes('Check PR now'));
  await link('Back to implementation plan').click();
  await button('Resume preparations').waitFor();
  assert.equal(app.store.list().length, 2);
  await button('Resume preparations').click();
  await link('Open change 2').click();
  await button('Accept prepared result').waitFor();
  const [second] = app.store.list();
  assert.equal(second.baseCommit, remote.pr.mergeSha);
  assert.equal(second.deliveryPart.index, 1);
  assert.notEqual(second.checkoutPath, firstChange.checkoutPath);
  assert.equal(second.decision, null);
  assert.equal(second.release, undefined);
  assert.equal(remote.pushes, 1);
  assert.equal(remote.requests.length, 1);
  assert.deepEqual(errors, []);
});

test('workflow creation starts manually and previews user-defined execution limits', async t => {
  const { app, browser } = await fixture(t);
  const page = await browser.newPage();
  page.setDefaultTimeout(6000);
  await page.goto(app.url + '/#workflows');
  await page.getByRole('button', { name: 'Create workflow', exact: true }).first().click();
  const dialog = page.getByRole('dialog');
  const next = () => dialog.getByRole('button', { name: 'Continue', exact: true }).click();
  assert.equal(await dialog.getByLabel('Starting point').inputValue(), 'custom');
  await dialog.getByLabel('Workflow name').fill('Draft a guide');
  await dialog.getByLabel('Objective').fill('Write a draft.');
  await next();
  await dialog.locator('.editable-step select').first().selectOption('editor');
  await dialog.locator('.editable-step textarea').fill('Provide a practical example.');
  await next();
  assert.equal(await dialog.getByLabel('Run weekly').isChecked(), false);
  await dialog.getByLabel('Seconds per step').fill('300');
  await dialog.getByLabel('Rework cycles').fill('1');
  await next();
  await dialog.getByRole('button', { name: 'Preview permissions and plan' }).click();
  await dialog.getByText(/300 seconds per step/).waitFor();
  await dialog.getByText(/Manual start only/).waitFor();
});

test('research retry retains the brief and admits pinned files without starting implementation', { timeout: 45_000 }, async t => {
  const { app, browser, remote, source } = await fixture(t);
  await createDemoRepository(join(source, 'themes', 'layout'));
  for (const args of [['add', 'themes/layout'], ['-c', 'user.name=Owner', '-c', 'user.email=test@example.org', 'commit', '-m', 'Pin theme']]) {
    const git = await runProcess('git', args, { cwd: source });
    assert.equal(git.code, 0, git.stderr);
  }
  const page = await browser.newPage();
  page.setDefaultTimeout(13000);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(app.url);
  await button('New work').first().click();
  await page.getByLabel('Work title').fill('Review new layout');
  await page.getByLabel('The objective').fill('Read the brief and plan a small change.');
  await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles({
    name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('Keep the greeting readable.'),
  });
  await button('Start research and design').click();
  await button('Retry research').waitFor();
  const [failed] = app.store.list();
  assert.equal(failed.failureCode, 'invalid_research');
  assert.match(failed.error, /source 2/);
  await page.getByText('Research stopped before design.', { exact: false }).waitFor();
  await page.getByText(failed.error, { exact: true }).waitFor();
  assert.equal(failed.research, undefined);
  assert.equal(failed.design, undefined);
  assert.equal(await button('Approve plan and prepare first change').count(), 0);
  await button('Retry research').click();
  await page.getByLabel('Direction for the plan').fill('Use the pinned layout');
  assert.equal(app.store.list().length, 1);
  await button('Start research and design').click();
  await button('Approve plan and prepare first change').waitFor();
  const [plan] = app.store.list();
  assert.equal(plan.status, 'design_review');
  assert.equal(plan.recoveryOf, failed.id);
  assert.equal(plan.contextBundle.digest, failed.contextBundle.digest);
  assert.equal(plan.research.pins[0].path, 'themes/layout');
  assert.deepEqual(plan.research.attachments, ['spec.md']);
  // A bookmark for the failed attempt must lead to the plan, never another run.
  await page.goto(app.url + '/#case/' + failed.id);
  const current = page.getByRole('link', { name: 'Open current plan', exact: true });
  await current.waitFor();
  assert.equal(await current.getAttribute('href'), '#case/' + plan.id);
  await page.getByText('2 proposed changes are ready for your review.', { exact: false }).waitFor();
  assert.equal(await page.locator('.delivery-page [aria-current=step], .delivery-page .error-panel').count(), 0);
  assert.equal(await button('Retry research').count(), 0);
  assert.equal(await button('Approve plan and prepare first change').count(), 0);
  await page.getByText('Why this attempt stopped', { exact: true }).click();
  await page.getByText(failed.error, { exact: true }).first().waitFor();
  await current.click();
  await button('Approve plan and prepare first change').waitFor();
  assert.equal(await page.locator('.change-list > li').count(), 2);
  assert.deepEqual(app.store.get(failed.id), failed);
  assert.equal(app.store.list().length, 2);
  assert.equal(remote.pushes, 0);
  assert.equal(remote.requests.length, 0);
});

test('plan review blocks unavailable workers and reconnects without replaying approval', { timeout: 36_000 }, async t => {
  const { app, browser, remote } = await fixture(t);
  const root = app.store.create({ projectId: 'editorial', domainId: 'editorial', repositoryBindingId: 'primary',
    title: 'Review pending', objective: 'Implement a greeting', workflowId: 'development', context: 'project-work',
    executor: 'codex', deliveryMode: 'phased', expectedOutcome: 'implementation' }, 'offline-plan').record;
  const plan = app.store.update(root.id, { status: 'design_review', planDigest: 'test-review',
    design: { decisions: 'Keep the interface.', changes: [{ title: 'Normalize input', files: ['greeting.mjs'],
      objective: 'Trim the input.', validation: 'Test spaces.' }] } }, 'Ready for review');
  const page = await browser.newPage();
  page.setDefaultTimeout(7500);
  const approve = page.getByRole('button', { name: 'Approve plan and prepare first change' });
  const reload = page.getByRole('button', { name: 'Reload Home Lab' });
  let attempts = 0;
  await page.route('**/api/bootstrap', async route => {
    const response = await route.fetch();
    const data = await response.json();
    data.capabilities.codexAvailable = false;
    await route.fulfill({ response, json: data });
  });
  await page.route('**/api/cases/*/delivery', route => {
    attempts++;
    if (attempts === 1) return route.abort();
    return route.fulfill({ status: 401, json: { error: { code: 'unauthorized', message: 'Session expired.' } } });
  });
  await page.goto(app.url + '/#case/' + root.id);
  await page.getByText(/Home Lab could not run Codex/).waitFor();
  assert.ok(await approve.isDisabled());
  await page.unroute('**/api/bootstrap');
  await page.reload();
  await approve.click();
  await page.getByText(/Home Lab is offline/).waitFor();
  assert.ok(await approve.isDisabled());
  await reload.click();
  await approve.waitFor();
  assert.ok(await approve.isEnabled());
  assert.equal(attempts, 1);
  await approve.click();
  await page.getByText(/Home Lab session has ended/).waitFor();
  assert.ok(await approve.isDisabled());
  await reload.click();
  await approve.waitFor();
  assert.ok(await approve.isEnabled());
  assert.equal(attempts, 2);
  assert.deepEqual(app.store.get(root.id), plan);
  assert.equal(app.store.list().length, 1);
  assert.equal(remote.pushes, 0);
});

test('an old planning link follows multiple retries and shows the latest failure only on its own Case', async t => {
  const { app, browser } = await fixture(t);
  const old = { projectId: 'editorial', domainId: 'editorial', title: 'Review pending', workflowId: 'development',
    context: 'project-work', deliveryMode: 'phased', executor: 'codex', expectedOutcome: 'implementation' };
  const failed = (key, previous) => {
    const { record } = app.store.create({ ...old, recoveryOf: previous?.id, briefFrom: previous?.id }, key);
    return app.store.update(record.id, { status: 'failed', failureCode: 'invalid_research', error: key }, 'Research stopped');
  };
  const first = failed('first-try');
  const next = failed('second-try', first);
  const latest = failed('last-attempt', next);
  failed('unrelated');
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  page.setDefaultTimeout(7500);
  await page.goto(app.url + '/#case/' + first.id);
  const link = page.getByRole('link', { name: 'Open latest attempt', exact: true });
  assert.equal(await link.getAttribute('href'), '#case/' + latest.id);
  assert.equal(await page.locator('.delivery-page .error-panel').count(), 0);
  await link.click();
  await page.getByRole('button', { name: 'Retry research' }).waitFor();
  await page.locator('.delivery-page .error-panel').getByText('last-attempt').waitFor();
  assert.equal(app.store.list().length, 4);
});

test('work graph updates a plan from child output without a page reload or a decision', { timeout: 36_000 }, async t => {
  const { app, browser, remote } = await fixture(t);
  const base = { projectId: 'editorial', domainId: 'editorial', workflowId: 'development',
    context: 'project-work', expectedOutcome: 'implementation', executor: 'codex' };
  const root = app.store.create({ ...base, title: 'Update the site', objective: 'Build from source', deliveryMode: 'phased' }, 'graph-root').record;
  const changes = ['Pin versions', 'Refresh content'].map(title => ({ title, files: ['app.js'], objective: title, validation: 'Run tests' }));
  const research = { findings: 'Build tool required.', sources: ['app.js'] };
  const design = { decisions: 'Pin versions', changes };
  const digest = planDigest({ ...root, research, design });
  app.store.update(root.id, { status: 'implementing', planApproval: { actionDigest: digest }, planDigest: digest,
    research, design }, 'Test plan');
  const deliveryPart = { parentId: root.id, planDigest: digest, index: 0, decisions: design.decisions, change: changes[0], total: 2 };
  const item = { ...base, title: changes[0].title, deliveryPart };
  const first = app.store.create(item, 'graph-part').record;
  app.store.update(first.id, { status: 'running' }, 'Worker started');
  const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
  page.setDefaultTimeout(9500);
  const errors = [], writes = [];
  page.on('pageerror', err => errors.push(err.message));
  page.on('request', req => { if (req.method() !== 'GET') writes.push(req.method()); });
  await page.goto(app.url + '/#case/' + root.id);
  const graph = page.getByRole('region', { name: 'Work graph' });
  await graph.getByText('Running', { exact: true }).first().waitFor();
  await graph.getByRole('link', { name: 'Expand graph' }).click();
  await page.locator('.wg-full').waitFor();
  const nodes = graph.locator('.wg-node');
  assert.equal(await nodes.count(), 6);
  // ResizeObserver paints connectors after the expanded board has a layout.
  const connectors = graph.locator('.wg-board > svg path:not(.wg-arrow)');
  await connectors.first().waitFor({ state: 'attached' });
  assert.equal(await connectors.count(), 5);
  await nodes.last().click();
  await graph.getByText('Waiting for change 1 to merge into main.').waitFor();
  const summary = graph.locator('.wg-summary');
  app.store.update(first.id, { status: 'review_ready', summary: 'WORKCHOIR_BLOCKED — Build tool missing.',
    evidence: { files: ['app.js'], checks: [{ name: 'Reported blocker', status: 'fail', independent: true }] } }, 'Blocked');
  await summary.getByText('Build tool missing.').waitFor();
  assert.equal(await nodes.last().getAttribute('aria-pressed'), 'true');
  await graph.getByRole('button', { name: 'Focus current' }).click();
  assert.equal(await nodes.nth(4).getAttribute('aria-pressed'), 'true');
  const retry = app.store.create({ ...item, recoveryOf: first.id }, 'graph-retry').record;
  app.store.update(retry.id, { status: 'review_ready', evidence: { files: ['app.js'], checks: [] } }, 'Ready');
  await graph.getByText('2 attempts', { exact: true }).waitFor();
  assert.equal(await nodes.count(), 6);
  assert.equal(await summary.getByRole('link', { name: 'Open change' }).getAttribute('href'), '#case/' + retry.id);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('#sidebar').evaluate(node => Promise.all(node.getAnimations().map(anim => anim.finished)));
  assert.ok(await page.evaluate(() => globalThis.document.documentElement.scrollWidth <= globalThis.innerWidth));
  await summary.getByRole('link', { name: 'Open change' }).click();
  await page.getByRole('link', { name: 'View graph' }).click();
  await page.locator('.wg-full').waitFor();
  await page.getByRole('heading', { name: 'Update the site' }).waitFor();
  await page.goto(app.url + '/#work');
  await page.getByRole('link', { name: 'Work graphs', exact: true }).click();
  const grouped = page.locator('.wg-record').filter({ hasText: 'Update the site' });
  await grouped.waitFor();
  assert.equal(await grouped.getAttribute('href'), '#graph/case/' + root.id);
  assert.equal(await page.locator('.wg-record').filter({ hasText: 'Pin versions' }).count(), 0);
  await grouped.click();
  await page.locator('.wg-full').waitFor();
  assert.deepEqual(errors, []);
  assert.deepEqual(writes, []);
  assert.equal(remote.pushes, 0);
  assert.equal(app.store.get(retry.id).decision, null);
});

async function openPhasedChange(t, ignoreBuild = false) {
  const { app, browser, remote, source } = await fixture(t);
  if (ignoreBuild) {
    await writeFile(join(source, '.gitignore'), '/.build/\n');
    for (const args of [['add', '.gitignore'], ['-c', 'user.name=Owner', '-c', 'user.email=test@example.org', 'commit', '-m', 'Ignore builds']]) {
      assert.equal((await runProcess('git', args, { cwd: source })).code, 0);
    }
  }
  const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
  page.setDefaultTimeout(13000);
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const button = name => page.getByRole('button', { name, exact: true });
  const link = name => page.getByRole('link', { name, exact: true });
  await page.goto(app.url);
  await button('New work').first().click();
  await page.getByLabel('Work title').fill('Rebuild site');
  await page.getByLabel('The objective').fill('Read the specification and implement in small changes.');
  await page.locator('input[type=file]:not([webkitdirectory])').first().setInputFiles({
    name: 'spec.md', mimeType: 'text/markdown', buffer: Buffer.from('Keep the old generator.'),
  });
  const approve = button('Approve plan and prepare first change');
  const start = button('Start research and design');
  await start.click();
  await approve.click();
  await link('Open change 1').click();
  await button('Accept prepared result').waitFor();
  return { app, page, remote, errors, button, link, approve, start };
}

test('an earlier empty Developer patch with a question is answerable from the case, plan and inbox', { timeout: 55_000 }, async t => {
  const { app, page, remote, errors, button } = await openPhasedChange(t);
  const [original, parent] = app.store.list();
  const question = 'Which characters should I trim?\n\nPlease confirm the expected behavior.';
  const old = app.store.update(original.id, { status: 'failed', stage: 2, summary: 'WORKCHOIR_BLOCKED\n\n' + question,
    evidence: null, failureCode: 'no_change', error: 'No file change was produced.', feedback: 'Earlier direction' }, 'Previous worker stopped');
  await page.reload();
  const prompt = page.getByRole('region', { name: 'Developer question' });
  await prompt.waitFor();
  assert.ok((await prompt.textContent()).includes(question));
  assert.equal(await button('Accept prepared result').count(), 0);
  assert.equal(await page.getByText('No file change was produced.').count(), 0);
  await page.goto(app.url + '/#case/' + parent.id);
  await button('Answer Developer').click();
  assert.equal(await page.getByLabel('Your answer').inputValue(), '');
  await button('Close setup').click();
  assert.equal(app.store.list().length, 2);
  await page.goto(app.url + '/#reviews');
  await page.locator('.review-card').filter({ hasText: 'Which characters should I trim?' }).click();
  await button('Answer Developer').click();
  const answer = page.getByLabel('Your answer');
  const send = button('Answer and retry change');
  await send.waitFor();
  assert.equal(await send.isDisabled(), true);
  await answer.fill('   ');
  assert.equal(await send.isDisabled(), true);
  await answer.fill('Replace the framework.');
  await button('Start research and design').waitFor();
  await page.locator('#continue-note').fill('Trim only whitespace');
  await send.click();
  await button('Accept prepared result').waitFor();
  const [next] = app.store.list();
  assert.deepEqual(app.store.get(old.id), old);
  assert.equal(next.recoveryOf, old.id);
  assert.equal(next.priorSummary, old.summary);
  assert.equal(next.feedback, 'Trim only whitespace');
  assert.equal(next.scopeReview.action, 'retry');
  assert.deepEqual(next.deliveryPart, old.deliveryPart);
  assert.ok(!next.decision && !next.release);
  assert.equal(remote.pushes, 0);
  assert.deepEqual(errors, []);
});

test('recheck a retained oversized phased change in place without rerunning the worker or accepting it', { timeout: 60_000 }, async t => {
  const { app, page, remote, errors, button } = await openPhasedChange(t, true);
  const [first, parent] = app.store.list();
  const output = join(first.checkoutPath, '.build');
  await mkdir(output);
  await writeFile(join(output, 'generated.html'), 'x'.repeat(650_000));
  const failed = app.store.update(first.id, { status: 'failed', stage: 2, evidence: null, failureCode: 'diff_too_large',
    error: 'The change is too large for this review surface.' }, 'Review limit reached');
  await assert.rejects(app.executor.recheck(first.id, { expectedRevision: first.revision }), { code: 'recheck_unavailable' });
  await page.reload();
  await button('Recheck saved work').click();
  await button('Accept prepared result').waitFor();
  const current = app.store.get(first.id);
  assert.equal(current.status, 'review_ready');
  assert.equal(current.revision, failed.revision + 1);
  assert.equal(current.summary, first.summary);
  assert.equal(current.evidence.digest, first.evidence.digest);
  assert.equal(current.evidence.retainedOutput.path, output);
  assert.equal(current.evidence.checks.find(k => k.name === 'Agent validation').status, 'unverified');
  assert.equal(current.evidence.checks.find(k => k.name === 'Attached context integrity').status, 'pass');
  assert.equal(current.evidence.checks.some(k => k.status === 'fail'), false);
  assert.equal(current.error, null);
  assert.equal(current.decision, null);
  assert.ok(!current.release && !current.application && !current.failureCode);
  assert.equal(remote.pushes, 0);
  assert.equal(app.store.list().length, 2);
  assert.equal(app.store.get(parent.id).status, 'implementing');
  assert.equal(await button('Recheck saved work').count(), 0);
  await assert.rejects(app.executor.recheck(first.id, { expectedRevision: current.revision }), { code: 'recheck_unavailable' });
  await button('Accept prepared result').click();
  await button('Commit and open PR').waitFor();
  assert.equal(app.store.get(first.id).status, 'accepted');
  assert.equal(remote.pushes, 0);
  assert.deepEqual(errors, []);
});

test('revise a blocked change from the UI, preserve its direction and stop for fresh plan approval', { timeout: 60_000 }, async t => {
  const { app, page, remote, errors, button, link, approve, start } = await openPhasedChange(t);
  const [first, parent] = app.store.list();
  const direction = 'Move to a typed site';
  const blocked = app.store.update(first.id, { feedback: direction, summary: 'WORKCHOIR_BLOCKED — Build tool missing.',
    evidence: { ...first.evidence, checks: [{ name: 'Reported blocker', status: 'fail', independent: true, detail: 'Build tool missing.' }] } }, 'Stopped');
  await page.reload();
  await button('Continue work').click();
  const scope = page.getByLabel('Scope', { exact: true });
  assert.equal(await scope.inputValue(), 'revise');
  const dialog = page.getByRole('dialog');
  await dialog.getByText(/Rerun research and design/).waitFor();
  const field = page.locator('#continue-note');
  await field.fill('Fix the verification command.');
  assert.equal(await scope.inputValue(), 'prepare');
  await field.fill('Change the framework out of the old generator to something simpler.');
  assert.equal(await scope.inputValue(), 'revise');
  await scope.selectOption('prepare');
  await button('Check scope and retry').waitFor();
  await scope.selectOption('revise');
  const note = page.getByLabel('Direction for the plan');
  await note.fill(direction);
  assert.equal(await note.inputValue(), direction);
  await note.fill(' ');
  assert.equal(await start.isDisabled(), true);
  await button('Close setup').click();
  await link('Back to implementation plan').click();
  await button('Revise whole plan').click();
  assert.equal(await note.inputValue(), direction);
  await button('Close setup').click();
  await link('Open current change').click();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Revise whole plan').click();
  assert.equal(await note.inputValue(), direction);
  await note.fill('Edited direction');
  await button('Check again').click();
  assert.equal(await note.inputValue(), 'Edited direction');
  await note.fill(direction);
  assert.equal(app.store.list().length, 2);
  assert.ok(await page.locator('#setup-dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
  await start.click();
  await approve.waitFor();
  const [replacement] = app.store.list();
  assert.equal(replacement.status, 'design_review');
  assert.equal(replacement.recoveryOf, parent.id);
  assert.equal(replacement.revisesChange, blocked.id);
  assert.equal(replacement.design.changes[0].files[0], 'site.ts');
  assert.equal(replacement.contextBundle.digest, parent.contextBundle.digest);
  assert.equal(replacement.planApproval, undefined);
  assert.equal(app.store.list().length, 3);
  assert.equal(app.store.get(blocked.id).revision, blocked.revision);
  await page.goto(app.url + '/#case/' + blocked.id);
  await link('Open revised plan').waitFor();
  assert.equal(await button('Continue work').count(), 0);
  assert.equal(await button('Revise whole plan').count(), 0);
  await page.goto(app.url + '/#graph/case/' + blocked.id);
  await page.locator('.wg-node').filter({ hasText: 'Build a typed page' }).waitFor();
  assert.equal(remote.pushes, 0);
  assert.deepEqual(errors, []);
});

test('a read-only check catches implicit changes in direction before allowing a retry to edit files', { timeout: 60_000 }, async t => {
  const { app, page, remote, errors, button } = await openPhasedChange(t);
  const [original, parent] = app.store.list();
  // A child can reach review between the workspace poll and the detail request.
  // Hold the list at the earlier plan state while the Case itself is current.
  await page.route('**/api/bootstrap', async route => {
    const response = await route.fetch();
    const snapshot = await response.json();
    for (const item of snapshot.cases || snapshot.changes || []) {
      if (item.id === parent.id) delete item.revisionTarget;
    }
    await route.fulfill({ response, json: snapshot });
  });
  await page.reload();
  await page.getByLabel('Review note').fill('Replace the framework.');
  await button('Review new direction').click();
  assert.equal(await page.getByLabel('Direction for the plan').inputValue(), 'Replace the framework.');
  await button('Close setup').click();
  await button('Continue work').click();
  await page.locator('#continue-note').fill('The product needs to work entirely offline.');
  await button('Check scope and retry').click();
  await page.getByRole('heading', { name: 'Plan revision needed', exact: true }).waitFor();
  const [review] = app.store.list();
  assert.equal(review.status, 'rework');
  assert.equal(review.scopeReview.action, 'revise');
  assert.equal(review.evidence, null);
  assert.equal(app.store.successor(original.id).id, review.id);
  assert.equal(app.store.successor(parent.id), undefined);
  assert.equal((await runProcess('git', ['status', '--porcelain'], { cwd: review.checkoutPath })).stdout, '');
  await button('Continue work').click();
  assert.equal(await page.getByLabel('Direction for the plan').inputValue(), review.feedback);
  await page.locator('#continue-note').fill('Trim only whitespace');
  await button('Check scope and retry').click();
  await button('Accept prepared result').waitFor();
  const [prepared] = app.store.list();
  assert.equal(prepared.status, 'review_ready');
  assert.equal(prepared.scopeReview.action, 'retry');
  assert.deepEqual(prepared.deliveryPart, original.deliveryPart);
  assert.equal(remote.pushes, 0);
  assert.deepEqual(errors, []);
});

test('Retry publication checks GitHub first and confirms the same approved draft without preparing again', { timeout: 55_000 }, async t => {
  const { app, page, remote, errors, button } = await openPhasedChange(t);
  const [change] = app.store.list();
  let preparations = 0, checks = 0, allowed = false;
  const { git, github } = app.releases;
  git.prepare = async ({ directory }) => {
    preparations++;
    await mkdir(directory);
    return { directory, commitSha: 'b'.repeat(40), treeSha: 'c'.repeat(40) };
  };
  git.push = async ({ release }) => {
    remote.pushes++;
    assert.equal(release.commitSha, 'b'.repeat(40));
    if (!allowed) throw new AppError(409, 'release_push_failed', 'Push not confirmed.');
  };
  git.verifyPrepared = async () => {};
  git.remoteHead = async () => null;
  github.publicationAccess = async () => {
    checks++;
    if (!allowed) throw new AppError(409, 'release_workflow_permission', 'The workflow permission is missing.');
    return { workflowScope: true };
  };
  await button('Accept prepared result').click();
  await button('Commit and open PR').click();
  await button('Retry publication').waitFor();
  const stopped = app.store.get(change.id);
  assert.equal(stopped.release.state, 'reconciliation_required');
  await page.reload();
  await page.setViewportSize({ width: 390, height: 844 });
  await button('Retry publication').click();
  await page.getByText('The workflow permission is missing.').waitFor();
  assert.equal(await button('Push and open draft PR').count(), 0);
  allowed = true;
  await button('Check permissions again').click();
  await button('Push and open draft PR').waitFor();
  assert.ok(await page.locator('#setup-dialog').evaluate(d => d.scrollWidth <= d.clientWidth));
  await button('Cancel').click();
  assert.equal(remote.pushes, 1);
  assert.equal(remote.requests.length, 0);
  assert.deepEqual(app.store.get(change.id), stopped);
  await button('Check GitHub and retry').click();
  await button('Push and open draft PR').click();
  await page.getByRole('link', { name: 'Open pull request #7', exact: true }).waitFor();
  const updated = app.store.get(change.id);
  assert.equal(preparations, 1);
  assert.equal(checks, 4);
  assert.equal(remote.pushes, 2);
  assert.equal(remote.requests.length, 1);
  assert.equal(remote.requests[0].draft, true);
  assert.equal(updated.release.autoMerge, false);
  assert.equal(updated.release.retryCount, 1);
  assert.equal(updated.release.commitSha, stopped.release.commitSha);
  assert.equal(updated.release.branch, stopped.release.branch);
  assert.equal(updated.deliveryPart.parentId, change.deliveryPart.parentId);
  assert.equal(await button('Retry publication').count(), 0);
  assert.deepEqual(errors, []);
});

test('a blocked queue explains the Guide failure and recovers the original Case after Docker confirms absence', { timeout: 45_000 }, async t => {
  const { app, browser, remote } = await fixture(t);
  const { platformStore: store, executor: { capacity } } = app;
  const agent = store.create('agents', { domainId: 'editorial', guideOnly: true, name: 'Documentation', state: 'active' });
  const binding = { runtime: 'docker-microvm', domainId: 'editorial', agentId: agent.id };
  const parent = store.create('environments', { ...binding, kind: 'agent', name: 'guide-base', resourceObserved: true });
  const runId = 'guide-generate-interrupted';
  store.create('environments', { ...binding, kind: 'attempt', parentEnvironmentId: parent.id, runId,
    name: 'guide-failed-1234567890', createStarted: true, state: 'unknown', contextPath: '/context', outputPath: '/output' }, '1234567890');
  capacity.release(capacity.acquire({ id: runId }), true);
  let missing = false;
  app.domainAPI.runtime.guideSandboxAbsent = async () => missing;
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  page.setDefaultTimeout(9500);
  const button = name => page.getByRole('button', { name, exact: true });
  await page.goto(app.url);
  await button('New work').first().click();
  await page.getByLabel('Work title').fill('Test queue recovery');
  await page.getByLabel('The objective').fill('Prepare article');
  await page.getByLabel('Expected result').selectOption('change');
  await button('Prepare work').click();
  const panel = page.getByRole('region', { name: 'Worker queue' });
  await panel.getByText('Queue blocked', { exact: true }).waitFor();
  await page.locator('.wg-summary').getByText(/Guide sandbox failed/).waitFor();
  const [record] = app.store.list();
  assert.equal(record.status, 'queued');
  await button('Check worker').click();
  await panel.getByText(/queue is still paused/).waitFor();
  assert.equal(app.store.get(record.id).status, 'queued');
  missing = true;
  await button('Check worker').click();
  await button('Accept prepared result').waitFor();
  assert.equal(app.store.list().length, 1);
  assert.equal(app.store.get(record.id).status, 'review_ready');
  assert.equal(await panel.count(), 0);
  assert.equal(remote.pushes, 0);
});
