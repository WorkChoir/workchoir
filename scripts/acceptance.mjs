import '../test/fixtures/isolate.mjs';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { assertCapability, validateAgentDraft } from '../lib/agent-policy.mjs';
import { DomainDirectory, loadDomainConfiguration } from '../lib/domains.mjs';
import { editorialWorkflow, workflowDigest, WorkflowService } from '../lib/domain-workflows.mjs';
import { createDemoRepository, inspectEvidence } from '../lib/executor.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { captureSources } from '../lib/research-sources.mjs';
import { Store } from '../lib/store.mjs';
import { createCodePreparer } from '../lib/workflow-code.mjs';
import { createWorkflowActivities } from '../lib/workflow-engine.mjs';
import { editorialSite, releaseArticle, reviewSocialDrafts } from './editorial-acceptance.mjs';

const sourceUrl = 'https://example.org/blog/experiments';
const evidence = 'The synthetic experiment compared two approaches to testing workflows.';
const article = `<title>Synthetic experiments</title><meta property="article:published_time" content="2026-12-01T10:00:00Z"><article>${evidence}</article>`;
const domainId = 'studio';
const definitions = {
  editorial: editorialWorkflow({ domainId, researchAgentId: 'researcher', contentAgentId: 'content-editor', sourceUrls: [sourceUrl] }),
  'design-to-development': {
    domainId, name: 'Design handoff', objective: 'Implement a greeting that handles blank names.',
    steps: [
      { id: 'spec', name: 'Design', agentId: 'designer', capabilities: ['context.read', 'artifact.write'], outputContract: { mediaTypes: ['text/markdown', 'image/png'] } },
      { id: 'implementation', name: 'Implement', agentId: 'developer', capabilities: ['context.read', 'artifact.write', 'code.prepare'], repositoryBindingId: 'application' },
      { id: 'review', name: 'Review', kind: 'owner-review' }
    ]
  }
};
const drafts = {
  research: `# Research\n${evidence}\n${sourceUrl}`,
  proposal: `# Proposal\nExplain the two testing approaches in ${sourceUrl}.`,
  spec: '# Greeting design\nInput [   ] → Hello, friend!\nAcceptance criteria: trim names before applying the fallback.'
};

// Only source transport and the model are synthetic. The host still collects,
// seals and rematerializes each artifact and independently prepares the patch.
function syntheticRuntime(steps, calls) {
  async function prepare(agent, input) {
    const expected = steps[calls.length], previous = steps[calls.length - 1];
    calls.push(agent.id);
    const { incoming, step, capturedSources } = JSON.parse(await readFile(join(input.contextPath, 'context.json'), 'utf8'));
    assert.equal(step.id, expected.id);
    assert.equal(agent.id, expected.agentId);
    assert.deepEqual([...(input.executionCapabilities ?? input.capabilities)].sort(), [...expected.capabilities].sort());
    for (const effect of ['social.publish', 'git.release']) assert.throws(() => assertCapability(agent, effect), { code: 'capability_denied' });
    if (!previous) assert.equal(incoming, null);
    else {
      assert.equal(incoming.domainId, domainId);
      assert.equal(incoming.sourceAgentId, previous.agentId);
      assert.equal(incoming.targetAgentId, agent.id);
      const [artifact] = incoming.output.artifacts;
      assert.equal(await readFile(join(input.contextPath, artifact.sha256), 'utf8'), drafts[previous.id]);
      if (previous.agentId === 'designer') for (const file of incoming.output.artifacts.slice(1)) {
        assert.equal(createHash('sha256').update(await readFile(join(input.contextPath, file.sha256))).digest('hex'), file.sha256);
      }
    }
    const result = { status: 'completed', summary: step.name, artifacts: [] };
    if (agent.id === 'developer') {
      assert.ok(input.workspacePath);
      await writeFile(join(input.workspacePath, 'greeting.mjs'), "export function greet(name) { return `Hello, ${name.trim() || 'friend'}!`; }\n");
    } else {
      assert.equal(input.workspacePath, undefined);
      assert.throws(() => assertCapability(agent, 'code.prepare'), { code: 'capability_denied' });
      if (agent.id === 'designer') {
        const layout = width => ({ height: 640, background: '#ffffff', layers: [
          { x: 24, y: 30, text: 'Name', size: 20, color: '#202830' },
          { x: 24, y: 68, width, height: 42, radius: 5, color: '#e8eaf0' },
          { x: 24, y: 144, text: 'Hello, friend!', size: 26, weight: 600, color: '#173569' },
        ] });
        result.designs = [{ title: 'Blank name fallback', desktop: layout(580), mobile: layout(330) }];
      } else {
        assert.equal(capturedSources.sources[0].url, sourceUrl);
        assert.ok(capturedSources.sources[0].text.includes(evidence));
        result.topics = [{ title: 'Synthetic experiments', sourceUrls: [sourceUrl], evidence }];
        result.citations = [{ url: sourceUrl }];
      }
      const path = `${step.id}.md`;
      await writeFile(join(input.outputPath, path), drafts[step.id]);
      result.artifacts.push({ path, mediaType: 'text/markdown' });
    }
    await writeFile(join(input.outputPath, 'result.json'), JSON.stringify(result));
    return { code: 0, executionStopped: true };
  }
  // Production activities sanitize runtime errors. Retain the local assertion
  // for this CLI so a contract mismatch points to the specific check.
  return { async execute(agent, input) {
    try { return await prepare(agent, input); }
    catch (error) { this.failure = error; throw error; }
  } };
}

async function exercise(definition, dataDir, store, cases) {
  const steps = definition.steps.slice(0, -1), calls = [];
  const repositoryPath = join(dataDir, 'fixture'), file = join(repositoryPath, 'greeting.mjs');
  const resources = [];
  let original;
  if (steps.some(step => step.repositoryBindingId)) {
    await createDemoRepository(repositoryPath);
    original = await readFile(file, 'utf8');
    resources.push({ id: 'application', kind: 'repository', name: 'Greeting', repositoryPath });
  }
  const config = join(dataDir, 'domains.json');
  const site = definition.sourcePolicy ? await editorialSite(repositoryPath) : {};
  await writeFile(config, JSON.stringify({ domains: [{ id: domainId, name: 'Studio', resources, ...site }] }));
  const domains = new DomainDirectory({ store, configured: await loadDomainConfiguration(config) });
  for (const { agentId, name } of steps) {
    const agent = validateAgentDraft({ domainId, name, roleTemplateId: agentId, purpose: name, provider: 'codex', runtime: 'docker-microvm' }, { domain: domains.get(domainId) });
    store.create('agents', { ...agent, state: 'active' }, agentId);
  }
  const service = new WorkflowService({ store, domainFor: id => domains.get(id) });
  const runtime = syntheticRuntime(steps, calls);
  const activities = createWorkflowActivities({ service, dataDir, runtime,
    sourceCapture: (policy, options) => captureSources(policy, { ...options, request: async () => ({ content: article }) }),
    codePrepare: createCodePreparer({ store: cases, domains, dataDir, runtime })
  });
  const draft = service.saveDraft(definition), preview = service.preview(draft.id);
  assert.equal(preview.valid, true);
  const unsafe = structuredClone(definition);
  unsafe.steps.at(-2).capabilities.push(original ? 'git.release' : 'social.publish');
  assert.equal(service.preview(unsafe).errors[0].code, 'publication_out_of_scope');
  const workflow = service.activate(draft.id, { expectedRevision: draft.revision, previewDigest: preview.digest });
  const request = { idempotencyKey: 'acceptance', dispatch: false };
  let run = service.start(workflow.id, request);
  assert.equal(service.start(workflow.id, request).id, run.id);
  for (const [index, step] of steps.entries()) {
    const claim = activities.claimWorkflowStep(run.id);
    assert.equal(claim.status, 'claimed');
    const input = { runId: run.id, attemptId: claim.attempt.id };
    run = await activities.executeWorkflowStep(input);
    if (runtime.failure) throw runtime.failure;
    assert.equal(run.status, index === steps.length - 1 ? 'waiting_review' : 'queued', `${step.id} reached ${run.status}`);
    assert.deepEqual(await activities.executeWorkflowStep(input), run);
    const { output, handoffId, outputDigest } = run.results.at(-1);
    const handoff = store.get('handoffs', handoffId);
    assert.equal(handoff.sourceAttemptId, input.attemptId);
    assert.equal(handoff.targetStepId, definition.steps[index + 1].id);
    assert.deepEqual(handoff.output, output);
    assert.equal(outputDigest, workflowDigest(output));
    if (definition.sourcePolicy) {
      assert.equal(output.sourceSnapshotId, run.results[0].output.sourceSnapshotId);
      assert.deepEqual(output.citations.map(citation => citation.url), [sourceUrl]);
      const snapshot = store.get('workflowSourceSnapshots', output.sourceSnapshotId);
      assert.equal(snapshot.sources[0].sha256, createHash('sha256').update(article).digest('hex'));
    }
    assert.equal(output.artifacts.length, step.agentId === 'designer' ? 3 : 1);
    if (step.agentId === 'designer') {
      assert.deepEqual(output.artifacts.slice(1).map(f => f.design.viewport), ['desktop', 'mobile']);
      for (const image of output.artifacts.slice(1)) {
        const png = await readFile(store.get('workflowArtifacts', image.id).path);
        assert.equal(png.readUInt32BE(16), image.design.viewport === 'desktop' ? 1280 : 390);
      }
    }
    const [artifact] = output.artifacts;
    const bytes = await readFile(store.get('workflowArtifacts', artifact.id).path);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), artifact.sha256);
    if (step.repositoryBindingId) {
      const prepared = cases.get(output.preparedCaseId);
      assert.equal(prepared.status, 'review_ready');
      assert.equal(prepared.decision, null);
      assert.equal(prepared.sourceAttemptId, input.attemptId);
      assert.equal(prepared.evidence.contextDigest, prepared.contextBundle.digest);
      assert.match(prepared.evidence.diff, /name\.trim\(\)/);
      const observed = await inspectEvidence(prepared.checkoutPath, prepared.baseCommit, [], '', prepared.reviewGitPath, undefined, prepared.contextBundle.digest);
      assert.equal(observed.digest, prepared.evidence.digest);
      assert.ok(bytes.toString().includes(prepared.evidence.digest));
      assert.equal(await readFile(file, 'utf8'), original);
    } else assert.equal(bytes.toString(), drafts[step.id]);
  }
  assert.deepEqual(calls, steps.map(step => step.agentId));
  assert.equal(store.get('workflowSlots', 'global').attemptId, null);
  assert.match(run.reviewDigest, /^[a-f0-9]{64}$/);
  assert.throws(() => service.review(run.id, { expectedRevision: run.revision, actionDigest: 'wrong', choice: 'accept' }), { code: 'stale_review' });
  assert.equal(service.getRun(run.id).status, 'waiting_review');
  if (definition.sourcePolicy) return releaseArticle({ dataDir, domains, journal: store, cases, workflows: service, run });
  return `${calls.length} steps, ${run.results.length} verified handoffs, waiting for owner review, separate patch review`;
}

async function offline(definition) {
  const dataDir = await mkdtemp(join(tmpdir(), 'home-lab-acceptance-'));
  async function session(callback) {
    const store = new PlatformStore(join(dataDir, 'platform.sqlite'));
    let cases;
    try {
      cases = new Store(join(dataDir, 'homelab.sqlite'));
      return await callback(store, cases);
    } finally { cases?.close(); store.close(); }
  }
  try {
    const result = await session((store, cases) => exercise(definition, dataDir, store, cases));
    if (!definition.sourcePolicy) return result;
    // Drop all live services and reopen both journals before publication.
    return await session((journal, cases) => reviewSocialDrafts({ dataDir, journal, cases, caseId: result }));
  } finally {
    // The development adapter deliberately makes its context read-only.
    const context = join(dataDir, 'context');
    for (const entry of await readdir(context, { withFileTypes: true, recursive: true }).catch(() => [])) {
      if (entry.isDirectory()) await chmod(join(entry.parentPath, entry.name), 0o700);
    }
    await rm(dataDir, { recursive: true, force: true });
  }
}

function workerRecovery() {
  const test = fileURLToPath(new URL('../test/workflow-engine.test.mjs', import.meta.url));
  const tap = execFileSync(process.execPath, ['--test', '--test-reporter=tap', '--test-name-pattern=^Temporal resumes', test], {
    env: { ...process.env, HOMELAB_TEST_TEMPORAL: '1' }, encoding: 'utf8', stdio: 'pipe', timeout: 145000, maxBuffer: 2_000_000
  });
  assert.match(tap, /^ok \d+ - Temporal resumes/m);
  assert.match(tap, /^# pass 1$/m);
  return 'owner review resumed on a second Temporal worker, agent invoked once';
}

const usage = 'npm run acceptance -- [--scenario editorial|design-to-development|worker-recovery | --all]';
const prerequisites = 'Worker recovery needs dev dependencies, loopback and the Temporal SDK test server binary (downloaded on first use).';
const scenarios = [...Object.keys(definitions), 'worker-recovery'];
const args = process.argv.slice(2);
if (args.length === 1 && args[0] === '--help') {
  console.log(usage, '\nDefault: both offline workflows with synthetic agents. --all adds worker recovery.\n' + prerequisites);
} else if (args.length && !(args.length === 1 && args[0] === '--all') && !(args.length === 2 && args[0] === '--scenario' && scenarios.includes(args[1]))) {
  console.error(usage);
  process.exitCode = 2;
} else {
  const selected = !args.length ? Object.keys(definitions) : args[0] === '--all' ? scenarios : [args[1]];
  for (const name of selected) {
    try {
      const summary = name === 'worker-recovery' ? workerRecovery() : await offline(definitions[name]);
      console.log(`PASS ${name} — ${summary}`);
    } catch (error) {
      const detail = name === 'worker-recovery' ? prerequisites + ' Run npm run test:durability for details.' : error.message.split('\n')[0].slice(0, 160);
      const location = error.stack?.match(/(?:editorial-)?acceptance\.mjs:\d+:\d+/)?.[0];
      console.error(`FAIL ${name} — ${detail}${location ? ' (' + location + ')' : ''}`);
      process.exitCode = 1;
    }
  }
}
