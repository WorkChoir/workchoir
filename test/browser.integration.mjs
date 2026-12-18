import './fixtures/isolate.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdtemp, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { chromium } from 'playwright';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { createDemoRepository } from '../lib/executor.mjs';
import { readPublicArticle } from '../lib/research-sources.mjs';

const title = 'Reviewing a handoff';
const articlePath = 'content/posts/reviewing-a-handoff.md';
const url = 'https://example.org/posts/reviewing-a-handoff/';
const first = 'An owner can review the latest proposal alongside its earlier versions before choosing the brief.';
const last = 'A manager can draft a short announcement after the published article has been independently verified.';
const markdown = `---\ntitle: "${title}"\n---\n\n${first}\n\n${last}\n`;

async function fixture(t) {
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
cat >/dev/null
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
  return { app, remote, source, run, finish, proposal };
}

test('editorial review through local application, draft PR, publication and social review in Chromium', { timeout: 90_000 }, async t => {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const { app, remote, source, run, finish, proposal } = await fixture(t);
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
