import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, readFile, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { validateAgentDraft } from '../lib/agent-policy.mjs';
import { DomainDirectory, loadDomainConfiguration } from '../lib/domains.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';
import { EditorialService } from '../lib/editorial.mjs';
import { DevelopmentSources } from '../lib/development.mjs';
import { createDemoRepository, Executor, inspectEvidence } from '../lib/executor.mjs';
import { GitReleaseAdapter } from '../lib/git-release.mjs';
import { ReleaseManager } from '../lib/release.mjs';
import { readPublicArticle } from '../lib/research-sources.mjs';
import { readTrace } from '../lib/trace.mjs';
import { createWorkflowActivities, TemporalWorkflowEngine } from '../lib/workflow-engine.mjs';

const repository = 'example-owner/example-site';
const publishing = { repositoryBindingId: 'primary', directory: 'content/posts', baseUrl: 'https://example.org/posts/' };
const slug = 'testing-handoffs', path = publishing.directory + '/' + slug + '.md', url = publishing.baseUrl + slug + '/';
const title = 'Synthetic experiments';
const first = 'A workflow can appear finished when the next person still needs a writing brief and the evidence behind it.';
const last = 'In our experiment the social editor received the verified article link only after the public page matched the approved draft.';
const markdown = `---\ntitle: "${title}"\n---\n\n${first}\n\n${last}\n`;
const git = new GitReleaseAdapter();

export async function editorialSite(repositoryPath) {
  await createDemoRepository(repositoryPath);
  await git.git(repositoryPath, ['remote', 'add', 'origin', 'https://github.com/' + repository + '.git']);
  await git.git(repositoryPath, ['config', 'user.name', 'Synthetic author']);
  await git.git(repositoryPath, ['config', 'user.email', 'author@example.invalid']);
  return { repositoryPath, publishing, githubRepository: repository, release: { enabled: true } };
}

// A closed PATH prevents fallback to any installed coding agent. Only the model
// response is scripted. Checkout, attachment verification and review are real.
async function installWriter(dataDir) {
  const bin = join(dataDir, 'bin');
  await mkdir(bin);
  await symlink(execFileSync('/bin/sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim(), join(bin, 'git'));
  // Inside a macOS Git hook the git launcher can resolve its helpers
  // relative to this synthetic bin directory. Allow the local clone helper
  // explicitly while keeping installed coding agents off the fixture PATH.
  const helpers = execFileSync('git', ['--exec-path'], { encoding: 'utf8' }).trim();
  await symlink(join(helpers, 'git-upload-pack'), join(bin, 'git-upload-pack'));
  await symlink(process.execPath, join(bin, 'node'));
  await writeFile(join(bin, 'codex'), `#!/usr/bin/env node
const fs = require('node:fs');
const prompt = fs.readFileSync(0, 'utf8');
if (!prompt.includes(${JSON.stringify(path)}) || !prompt.includes('editorial/brief.json')) process.exit(1);
fs.mkdirSync(${JSON.stringify(publishing.directory)}, {recursive: true});
fs.writeFileSync(${JSON.stringify(path)}, ${JSON.stringify(markdown)});
console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:'Prepared the article.'}}));
`, { mode: 0o700 });
  return bin;
}

function simulatedRelease({ dataDir, cases, projectFor, executor }) {
  const events = [];
  let pushed, pr, merged = false;
  const releases = new ReleaseManager({ dataDir, store: cases, projectFor,
    verifyEvidence: async record => {
      await executor.verifyAttachments(record);
      const review = await inspectEvidence(record.checkoutPath, record.baseCommit, [], '', record.reviewGitPath, undefined, record.contextBundle.digest);
      assert.equal(review.digest, record.decision.actionDigest);
    },
    git: {
      prepare: args => git.prepare(args),
      push: async ({ release }) => {
        events.push('push');
        const result = await git.git(release.directory, ['show', release.commitSha + ':' + path]);
        assert.equal(result.stdout, markdown);
        pushed = release.commitSha;
      },
    },
    github: {
      getBase: async () => ({ sha: (await git.git(join(dataDir, 'fixture'), ['rev-parse', 'HEAD'])).stdout.trim() }),
      findPullRequest: async () => pr,
      createPullRequest: async input => {
        events.push('draft');
        assert.equal(input.draft, true);
        assert.equal(input.expectedHead, pushed);
        assert.equal(input.repository, repository);
        pr = { number: 7, headSha: pushed, headRepository: repository, headBranch: input.branch, baseBranch: 'main' };
        return pr;
      },
      observe: async input => {
        assert.equal(input.expectedHead, pushed);
        events.push(merged ? 'merge observed' : 'review pending');
        return { pr, state: merged ? 'merged' : 'waiting_review', reason: 'Synthetic GitHub status.' };
      },
    },
  });
  return { releases, events, markMerged: () => { merged = true; } };
}

export async function releaseArticle({ dataDir, domains, journal, cases, workflows, run }) {
  const projectFor = (id, record) => domains.repository(id, record.repositoryBindingId);
  const manager = validateAgentDraft({ domainId: run.domainId, name: 'Social editor', purpose: 'Prepare two drafts.',
    roleTemplateId: 'social-manager', provider: 'codex', runtime: 'docker-microvm' }, { domain: domains.get(run.domainId) });
  const agent = journal.create('agents', { ...manager, state: 'active' }, 'social-manager');
  const prepared = Promise.withResolvers();
  const executor = new Executor({ dataDir, store: cases, projectFor, onChange() {
    const record = cases.list()[0];
    if (['review_ready', 'failed', 'interrupted'].includes(record.status)) prepared.resolve(record);
  } });
  const editorial = new EditorialService({ journal, cases, domains, workflows, executor,
    readArticle: async () => { throw Object.assign(new Error('Article still unavailable'), { statusCode: 404 }); } });
  const { releases, events, markMerged } = simulatedRelease({ dataDir, cases, executor, projectFor });
  executor.sources = new DevelopmentSources({ github: releases.github, git: releases.git });
  const originalPath = process.env.PATH;
  try {
    process.env.PATH = await installWriter(dataDir);
    const command = { agentId: agent.id, agentRevision: agent.revision, slug, brief: title, note: 'Focus on handoffs.',
      expectedRevision: run.revision, actionDigest: run.reviewDigest };
    assert.equal(run.results.at(-1).output.topics[0].title, command.brief);
    const { record: { id } } = await editorial.assign(run.id, command);
    assert.equal((await editorial.assign(run.id, command)).duplicate, true);
    assert.equal(workflows.getRun(run.id).status, 'accepted');
    assert.equal(cases.list().length, 1);
    const record = await prepared.promise;
    assert.equal(record.status, 'review_ready', record.error);
    assert.equal(record.id, id);
    assert.deepEqual(record.evidence.files, [path]);
    const brief = JSON.parse(await readFile(join(record.contextPath, 'editorial/brief.json'), 'utf8'));
    assert.equal(brief.reviewDigest, run.reviewDigest);
    assert.deepEqual(brief.ownerFeedback, [command.note]);
    const review = { expectedRevision: record.revision, actionDigest: record.evidence.digest };
    await assert.rejects(releases.start(id, { ...review, autoMerge: false }), { code: 'release_not_approved' });
    await assert.rejects(editorial.check(id), { code: 'article_unapproved' });
    const approved = await executor.review(id, { ...review, choice: 'accept' });
    const applied = await executor.apply(id, { ...review, expectedRevision: approved.revision });
    assert.equal(applied.application.state, 'applied');
    assert.ok(!applied.release);
    assert.deepEqual(events, []);
    const request = { ...review, expectedRevision: applied.revision, autoMerge: false, draft: true };
    await releases.start(id, request);
    await releases.wait();
    const waiting = cases.get(id);
    assert.equal(waiting.release.state, 'waiting_review', waiting.release.reason);
    assert.equal((await releases.start(id, request)).release.pr.number, 7);
    markMerged();
    const merged = await releases.observe(id, waiting.revision);
    assert.equal(merged.release.state, 'merged');
    assert.deepEqual(events, ['push', 'draft', 'review pending', 'merge observed']);
    await editorial.tick();
    assert.equal(journal.get('publications', id).state, 'awaiting_publication');
    assert.ok(!journal.get('publications', id).socialRunId);
    assert.equal(journal.list('workflowRuns').length, 1);
    assert.ok(!journal.listOutbox().some(entry => entry.type === 'workflow.start'));
    return id;
  } finally {
    await Promise.all([executor.stop(), editorial.close(), releases.stop()]);
    process.env.PATH = originalPath;
  }
}

export async function reviewSocialDrafts({ dataDir, journal, cases, caseId }) {
  const domains = new DomainDirectory({ store: journal, configured: await loadDomainConfiguration(join(dataDir, 'domains.json')) });
  const workflows = new WorkflowService({ store: journal, domainFor: id => domains.get(id) });
  let content = '<article><h1>Another article</h1></article>';
  const editorial = new EditorialService({ journal, cases, domains, workflows,
    readArticle: target => readPublicArticle(target, { request: async () => ({ contentType: 'text/html', content }) }) });
  assert.equal((await editorial.check(caseId)).state, 'article_mismatch');
  assert.equal(journal.list('workflowRuns').length, 1);
  content = `<link rel="canonical" href="${url}"><article><h1>${title}</h1><p>${first}</p><p>${last}</p></article>`;
  const publication = await editorial.check(caseId);
  assert.equal(publication.state, 'published');
  assert.equal(publication.url, url);
  assert.equal(publication.patchDigest, cases.get(caseId).decision.actionDigest);
  assert.deepEqual(await editorial.check(caseId), publication);
  await editorial.close();

  const starts = [];
  const engine = new TemporalWorkflowEngine({ service: workflows, client: { workflow: {
    start: async (name, { args }) => starts.push(args[0].runId),
    getHandle: () => ({ signal: async () => {} }),
  } } });
  await engine.flush();
  await engine.flush();
  const runId = publication.socialRunId;
  assert.deepEqual(starts, [runId]);
  const socialDrafts = [{ channel: 'X', text: 'Which handoff changed the result? ' + url },
    { channel: 'LinkedIn', text: 'What we learned from testing an editorial handoff across two teams. ' + url }];
  const activities = createWorkflowActivities({ service: workflows, dataDir, runtime: {
    async execute(agent, input) {
      assert.equal(agent.id, 'social-manager');
      assert.deepEqual([...input.executionCapabilities].sort(), ['artifact.write', 'context.read', 'social.draft']);
      const context = JSON.parse(await readFile(join(input.contextPath, 'context.json'), 'utf8'));
      assert.equal(context.input.article.url, url);
      assert.ok(context.input.article.text.includes(last));
      await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ status: 'completed', summary: 'Drafts ready', socialDrafts }));
      return { code: 0, executionStopped: true };
    },
  } });
  const claim = activities.claimWorkflowStep(runId);
  assert.equal(claim.status, 'claimed');
  const wrongLink = [{ channel: 'X', text: 'Wrong link https://example.org/other/' }, socialDrafts[1]];
  assert.throws(() => workflows.handoff(runId, { expectedRevision: claim.run.revision, attemptId: claim.attempt.id,
    result: { status: 'completed', summary: 'Invalid drafts', artifacts: [], socialDrafts: wrongLink } }), { code: 'invalid_result' });
  const run = await activities.executeWorkflowStep({ runId, attemptId: claim.attempt.id });
  assert.equal(run.status, 'waiting_review');
  assert.deepEqual(run.results[0].output.socialDrafts, socialDrafts);
  assert.equal(run.decisions.length, 0);
  const accepted = workflows.review(runId, { choice: 'accept', expectedRevision: run.revision, actionDigest: run.reviewDigest });
  assert.equal(accepted.status, 'accepted');
  await engine.flush();
  assert.equal(journal.listOutbox().length, 0);
  const trace = readTrace({ pr: repository + '#7' }, dataDir);
  assert.equal(trace.socialRunId, runId);
  assert.equal(trace.runId, cases.get(caseId).article.runId);
  assert.deepEqual(trace.stages.filter(stage => stage.kind === 'draft').map(stage => stage.channel).sort(), ['LinkedIn', 'X']);
  assert.equal(trace.stages.at(-1).status, 'accepted');
  return 'research → proposal → reviewed Developer patch → simulated draft PR and merge → restart → verified fixture article → accepted X and LinkedIn drafts, no live publication';
}
