import { correctionMarkers } from './editorial.mjs';
import { developerSelection } from './developer-models.mjs';
import { isNote, pendingQuestion, requireCurrentChange, revisionTarget } from './delivery.mjs';
import { verifyStoredContext } from './attachments.mjs';
import { lstat, mkdir, realpath, rename } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { AppError, digest } from './store.mjs';
import { runProcess, snapshot, inspectEvidence } from './executor.mjs';

const conflict = (code, message) => new AppError(409, code, message);
const isSha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const short = value => value.slice(0, 8);
const git = async (cwd, args, options = {}) => {
  const result = await runProcess('git', ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args], { cwd, timeout: 60000, ...options });
  if (result.code !== 0 || result.stdout.length >= 599999) throw conflict('source_unavailable', 'Check the configured Git checkout, local access and repository size. No source files were changed.');
  return result.stdout;
};
const remote = project => project.mode !== 'demo' && project.release?.enabled;

export function outcome(input) {
  const expected = input.expectedOutcome ?? 'change';
  if (!['change', 'implementation', 'documentation'].includes(expected)) throw new AppError(400, 'invalid_outcome', 'Choose implementation, documentation or a general change.');
  if (input.criteria !== undefined && (typeof input.criteria !== 'string' || input.criteria.length > 2000)) throw new AppError(400, 'invalid_criteria', 'Keep acceptance criteria within 2000 characters.');
  if (input.expectedBase !== undefined && !isSha(input.expectedBase)) throw new AppError(400, 'invalid_base', 'Check the source again before starting work.');
  const goal = input.implementationGoal;
  if (goal !== undefined && (expected !== 'implementation' || typeof goal !== 'string' || !goal.trim() || goal.length > 2000)) {
    throw new AppError(400, 'invalid_goal', 'Describe the implementation goal in 1 to 2000 characters.');
  }
  return { ...(goal && { implementationGoal: goal.trim() }), expectedOutcome: expected, criteria: input.criteria?.trim() || '', ...(input.expectedBase && { expectedBase: input.expectedBase }) };
}

export function outcomeChecks(record, evidence) {
  const checks = [];
  const check = (name, pass, detail) => checks.push({ name, independent: true, status: pass ? 'pass' : 'fail', detail });
  const onlyNotes = evidence.files.every(isNote);
  if (record.expectedOutcome === 'implementation') check('Implementation scope', !onlyNotes, onlyNotes
    ? 'Only documentation changed. Request the implementation or start a separate documentation task.'
    : 'The patch includes files outside documentation. Review behavior against the acceptance criteria.');
  if (record.expectedOutcome === 'documentation') check('Documentation scope', onlyNotes, onlyNotes
    ? 'All changed paths are documentation paths. Review any generated or published content.'
    : 'This task allows only documentation changes. Review the unexpected paths and request rework.');
  if (record.deliveryPart) {
    const allowed = new Set(record.deliveryPart.change.files);
    const outside = evidence.files.filter(path => !allowed.has(path));
    check('Approved change scope', !outside.length, outside.length
      ? 'Outside the approved change list: ' + outside.join(', ') + '. Request a narrower implementation.'
      : 'All paths are within this change’s approved file list. Check the behavior and test evidence.');
  }
  if (record.article?.mode === 'correct') {
    const changed = Boolean(correctionMarkers(record.article, evidence));
    check('Assigned correction', changed, changed ? 'The assigned Markdown file contains a distinct prose replacement.'
      : 'Replace a substantial prose paragraph in the assigned article only. Keep the existing route and metadata.');
  } else if (record.article) {
    const file = record.article.path;
    const created = evidence.files.includes(file) && evidence.diff.includes('\n--- /dev/null\n+++ b/' + file + '\n');
    check('Assigned article', created, created ? 'The assigned article was added. Verify the prose, visuals and public URL separately.' : 'The assigned article is missing. Request rework before publication.');
  }
  if (/^\s*WORKCHOIR_BLOCKED\b/im.test(evidence.summary)) checks.push({ name: 'Reported blocker', status: 'fail', independent: true, detail: 'The worker explicitly reported an unmet prerequisite. Resolve it and prepare another attempt.' });
  return checks;
}

// Only the configured host reads GitHub. Worker checkouts and source repositories
// never receive GitHub credentials or a writable link to one another.
export class DevelopmentSources {
  constructor({ github, git: adapter }) { this.github = github; this.adapter = adapter; }
  async inspect(project) {
    if (!project?.repositoryPath || project.enabled === false) throw conflict('repository_missing', 'Choose an enabled local repository.');
    const source = await realpath(project.repositoryPath).catch(() => { throw conflict('source_unavailable', 'Check that the configured repository is available.'); });
    const local = (await git(source, ['rev-parse', '--verify', 'HEAD'])).trim();
    if (!isSha(local)) throw conflict('source_unavailable', 'The repository needs a committed revision.');
    const github = remote(project);
    if (github) await this.adapter.binding?.(project, source);
    const base = github ? (await this.github.getBase({ repository: project.githubRepository, baseBranch: project.release.baseBranch })).sha : local;
    if (!isSha(base)) throw conflict('source_unavailable', 'The configured branch returned no valid revision.');
    const dirty = Boolean(await git(source, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all']));
    const accessible = local === base || (await runProcess('git', ['cat-file', '-e', base + '^{commit}'], { cwd: source })).code === 0;
    const dependencies = accessible ? await modules(source, source, base) : null;
    return { base, local, dirty, origin: github ? 'github' : 'local', dependencies: dependencies?.map(({ path, pin, available }) => ({ path, pin, available })) ?? null };
  }
  async verify(project, record) {
    const current = await this.inspect(project);
    const expected = record.baseCommit || record.expectedBase;
    if (expected && current.base !== expected) throw conflict('source_changed',
      'The source moved from ' + short(expected) + ' to ' + short(current.base) + '. Refresh against the current revision for a new review.');
    return current;
  }
  async prepare(project, record) {
    const status = await this.verify(project, record);
    return { ...status, fetch: (directory, signal) => this.adapter.fetchBase(project, directory, status.base, signal) };
  }
}

// The isolated checkout may have spent minutes in scope review or dependency
// staging. Check its actual commit again before handing a writer the workspace.
export async function verifyWriteBase(sources, project, preparation) {
  if (!remote(project) && preparation.sourceSnapshot?.origin !== 'github') return;
  if (!remote(project) || !sources || !isSha(preparation.baseCommit)) {
    throw conflict('source_unavailable', 'Cannot verify the GitHub base. Check the repository binding before continuing.');
  }
  await sources.verify(project, preparation);
}

async function modules(source, checkout, base) {
  const tree = await git(checkout, ['ls-tree', '-rz', base]);
  const links = tree.split('\0').filter(line => line.startsWith('160000 '));
  if (links.length > 20) throw conflict('dependency_limit', 'This checkout exceeds the local limit of 20 top-level submodules.');
  return Promise.all(links.map(async line => {
    const [, pin, path] = /^160000 commit ([a-f0-9]+)\t(.+)$/u.exec(line) || [];
    if (!isSha(pin) || !path || path.split('/').some(s => !s || s === '.' || s === '..' || s.toLowerCase() === '.git' || /[\\:\p{Cc}]/u.test(s))) throw conflict('dependency_path', 'This submodule path needs manual inspection.');
    const root = join(source, path);
    let available = false;
    try {
      if (await realpath(root) === root && !(await lstat(join(root, '.git'))).isSymbolicLink()) {
        const gitDir = (await git(root, ['rev-parse', '--absolute-git-dir'])).trim();
        if ([join(root, '.git'), join(source, '.git', 'modules', path)].includes(gitDir) && await realpath(gitDir) === gitDir) {
          available = (await git(root, ['rev-parse', '--verify', 'HEAD'])).trim() === pin;
        }
      }
    } catch { /* Missing or untrusted local dependency. Never follow its remote URL. */ }
    return { root, pin, path, available };
  }));
}

// Stage independently cloned pins only during execution. After execution the
// host moves each intact checkout out of the evidence tree and checks its bytes.
export async function withDependencies(preparation, signal, run, { stripMetadata = false } = {}) {
  const { sourceRepository, checkoutPath, baseCommit } = preparation;
  const links = await modules(sourceRepository, checkoutPath, baseCommit);
  const missing = links.filter(link => !link.available);
  if (missing.length) throw conflict('dependency_missing', 'Before starting the Agent, initialize the trusted pinned submodules locally: ' + missing.map(item => item.path + ' @ ' + short(item.pin)).join(', ') + '. Then prepare again.');
  const staged = [];
  const dependencies = [];
  for (const link of links) {
    const dest = resolve(checkoutPath, link.path);
    if (await realpath(dest) !== dest) throw conflict('dependency_path', 'The dependency destination is outside the isolated checkout.');
    await git(checkoutPath, ['-c', 'protocol.file.allow=always', 'clone', '--no-checkout', '--no-hardlinks', '--no-local', '--', link.root, dest], { signal });
    await git(dest, ['checkout', '--detach', link.pin], { signal });
    await git(dest, ['remote', 'remove', 'origin'], { signal });
    if ((await git(dest, ['ls-tree', '-rz', 'HEAD'])).split('\0').some(row => row.startsWith('160000 '))) throw conflict('dependency_nested', 'Nested submodules need a separate reviewed provisioning process.');
    const captured = await snapshot(dest, signal);
    staged.push({ dest, hash: digest(captured) });
    dependencies.push({ path: link.path, pin: link.pin, files: captured.filter(item => item.type === 'file').map(item => item.path) });
  }
  if (stripMetadata) {
    // Domain workers receive no repository metadata, including inside dependencies.
    const host = checkoutPath + '-metadata';
    await mkdir(host, { mode: 0o700 });
    await rename(join(checkoutPath, '.git'), join(host, 'source'));
    for (const [i, { dest }] of staged.entries()) await rename(join(dest, '.git'), join(host, 'dependency-' + i));
  }
  const verify = async () => {
    for (const { dest, hash } of staged) {
      if (await realpath(dest) !== dest || digest(await snapshot(dest, signal)) !== hash) throw conflict('dependency_changed', 'The Agent modified a pinned dependency. Inspect the work and retry without editing dependencies.');
    }
  };
  const result = await run(links.map(link => link.path), dependencies, verify);
  await verify();
  if (staged.length) {
    const out = checkoutPath + '-dependencies';
    await mkdir(out, { mode: 0o700 });
    for (const [i, { dest }] of staged.entries()) {
      await rename(dest, join(out, String(i)));
      await mkdir(dest);
    }
  }
  return result;
}

export async function verifyPrior(executor, prior) {
  await executor.verifyAttachments(prior);
  if (!prior.evidence) throw conflict('no_patch', 'No prior patch is available. Prepare again with the original brief.');
  const observed = await inspectEvidence(prior.checkoutPath, prior.baseCommit, [], '', prior.reviewGitPath, undefined, prior.contextBundle?.digest);
  if (observed.digest !== prior.evidence.digest || observed.diff !== prior.evidence.diff || observed.checks.some(c => c.status === 'fail')) throw conflict('evidence_changed', 'The earlier patch changed. Inspect the original work before continuing.');
  return observed;
}

export async function reapply(executor, record, directory, signal) {
  executor.store.assertCurrent(record.id);
  const prior = executor.store.get(record.recoveryOf);
  if (executor.store.links(prior.id).continuedBy !== record.id) throw conflict('recovery_scope', 'Check the linked attempts before reapplying.');
  const evidence = await verifyPrior(executor, prior);
  executor.store.assertCurrent(record.id);
  if (record.priorDigest !== evidence.digest || evidence.contextDigest !== record.contextBundle?.digest) throw conflict('evidence_changed', 'The patch or context no longer matches the original attempt.');
  const result = await runProcess('git', ['-c', 'core.hooksPath=/dev/null', 'apply', '--index', '--whitespace=error-all', '-'], { cwd: directory, input: evidence.diff, signal });
  if (result.code !== 0) throw conflict('refresh_conflict', 'The patch overlaps changes on the new base. No files were published. Use Prepare again to resolve the conflict from the brief.');
  return { summary: 'Reapplied the earlier patch on a new base. Behavior and assumptions may have changed. Review the full diff and repeat application checks.', checks: [{ name: 'Application validation', independent: false, status: 'unverified', detail: 'No model or project tests ran during patch refresh. Verify the result before acceptance.' }] };
}

// A receipt with a possible external effect always requires reconciliation.
// Old versions had no failure code. Recognize only their two pre-push guards.
function beforePush(release) {
  return release.state === 'blocked' && !release.pr && !release.pushedAt && !release.mergeRequestId &&
    (release.beforePush === true || (release.beforePush === undefined && [
      'GitHub main differs from the reviewed base. Prepare and approve a change against its current revision.',
      'GitHub main advanced before publication. Prepare and approve a refreshed change.'
    ].includes(release.reason)));
}

export function recoveryOptions(record) {
  if (record.deliveryMode === 'phased' || record.workflowId !== 'development' || record.context !== 'project-work' || record.workflowRunId ||
      (!['failed', 'canceled', 'interrupted', 'rework', 'review_ready', 'accepted'].includes(record.status) && !pendingQuestion(record)) ||
      (record.application && record.application.state !== 'applied') || record.reconciliation ||
      (record.release && !beforePush(record.release))) return [];
  const clean = record.evidence?.diff && !record.evidence.checks.some(c => c.independent && c.status === 'fail');
  return clean && ['review_ready', 'accepted'].includes(record.status) ? ['reapply', 'prepare'] : ['prepare'];
}

export async function recoverCase({ executor, releases, editorial, id, input, codexAvailable }) {
  const { store } = executor;
  const prior = store.get(id);
  const { mode, expectedRevision, actionDigest, expectedBase } = input;
  const note = input.note ?? '';
  if (typeof note !== 'string' || note.length > 2000 || !isSha(expectedBase) ||
      expectedRevision !== prior.revision || (actionDigest ?? null) !== (prior.evidence?.digest ?? null) ||
      !recoveryOptions(prior).includes(mode) || (mode === 'reapply' && (note.trim() || expectedBase === prior.baseCommit))) {
    throw conflict('recovery_scope', 'Check the latest revision and select an available recovery action. Never replay a publication.');
  }
  const question = pendingQuestion(prior);
  if (question && !note.trim()) throw conflict('answer_required', 'Answer the Developer’s question before retrying this change.');
  if (mode === 'reapply' && input.developerModel !== undefined) throw conflict('recovery_scope', 'Patch reapplication does not use a model.');
  const selection = mode === 'reapply' ? {} : developerSelection(input, prior.executor === 'codex' ? executor.developerModels : [], prior.developerModel);
  const key = 'continue-' + digest([id, expectedRevision, actionDigest ?? null, expectedBase, mode, note, ...(selection.developerModel ? [selection.developerModel] : [])]);
  const duplicate = store.successor(id);
  if (duplicate) {
    if (duplicate.recoveryKey === key) return { record: duplicate, duplicate: true };
    throw conflict('already_continued', 'A later attempt exists. Open that Case to continue.');
  }
  const checkPlan = () => {
    store.assertCurrent(id);
    requireCurrentChange(prior, store);
    if (question && revisionTarget(store.get(prior.deliveryPart.parentId), store)?.changeId !== prior.id) {
      throw conflict('stale_change', 'This question is no longer on the current change. Refresh the plan.');
    }
  };
  checkPlan();
  const project = executor.projectFor(prior.projectId, prior);
  if (!project.enabled || (prior.sourceRepository && await realpath(project.repositoryPath) !== prior.sourceRepository) ||
      (prior.release && (!project.release.enabled || prior.release.repository !== project.githubRepository))) {
    throw conflict('binding_changed', 'The source binding changed. Confirm the repository and create new work.');
  }
  if (mode === 'prepare' && project.executor === 'codex' && !codexAvailable) throw conflict('executor_unavailable', 'Configure the coding CLI before preparing again.');
  if (mode === 'reapply') await verifyPrior(executor, prior);
  if (prior.contextBundle) {
    // A failure before materialization can still be retried from verified stored bytes.
    await verifyStoredContext(store, prior.contextBundle);
    if (prior.contextPath) await executor.verifyAttachments(prior);
  }
  await executor.sources.verify(project, { expectedBase });
  const { projectId, domainId, repositoryBindingId, bindingDigest, issue, title, objective, context, contextBundle, article } = prior;
  const next = {
    projectId, domainId, repositoryBindingId, bindingDigest, title, objective, context, contextBundle, article, issue,
    workflowId: 'development', executor: project.executor, policy: 'prepare-only-v1',
    ...selection,
    ...outcome({ expectedBase, expectedOutcome: prior.expectedOutcome, implementationGoal: prior.implementationGoal, criteria: prior.criteria }),
    ...(prior.deliveryPart && { deliveryPart: prior.deliveryPart }),
    ...(prior.designSource && { designSource: prior.designSource }),
    recoveryOf: id, recoveryKey: key, preparationMode: mode, priorDigest: prior.evidence?.digest,
    feedback: prior.deliveryPart && input.note !== undefined ? note.trim() : note.trim() || prior.decision?.note || prior.feedback || '',
    priorSummary: question ? prior.summary : String(prior.summary || prior.priorSummary || '').slice(0, 4000)
  };
  const receipt = store.create(next, key, () => {
    checkPlan();
    if (store.get(id).revision !== expectedRevision || executor.applications.has(id) ||
        releases.running.has(id) || executor.reviews.has(id) || editorial.pending.has(id)) throw conflict('recovery_busy', 'The original Case changed or an action is in progress. Refresh the Case.');
    if (article && editorial.journal.list('publications').some(p => p.id === id && (p.socialRunId || p.state === 'published'))) throw conflict('already_published', 'This article already has a publication receipt.');
    if (store.list().filter(c => ['queued', 'preparing', 'running', 'validating'].includes(c.status)).length >= 10) throw conflict('queue_full', 'The Developer queue is full.');
  });
  if (!receipt.duplicate) {
    store.recordEvent(receipt.record.id, (question ? 'Owner answered the Developer. Continued from ' : 'Continued from ') + id + ' on ' + short(expectedBase) + '. A new review and separate release decision are required.');
    executor.enqueue(receipt.record.id);
  }
  return receipt;
}
