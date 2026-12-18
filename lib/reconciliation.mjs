import { lstat, open, readFile, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { processEnv, snapshot } from './executor.mjs';
import { GitReleaseAdapter } from './git-release.mjs';
import { entryAt } from './patch.mjs';
import { AppError, digest } from './store.mjs';

const conflict = (code, message) => new AppError(409, code, message);
const sha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const requireSafe = (ok, message) => { if (!ok) throw conflict('sync_manual', message); };
const branch = 'refs/heads/main';
const tracking = 'refs/remotes/origin/main';
const interrupted = c => ['applying', 'reconciliation_required'].includes(c.application?.state) ||
  ['synchronizing', 'reconciliation_required'].includes(c.reconciliation?.state);
const exists = async path => {
  try { await lstat(path); return true; } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
};

function authority({ record, project }) {
  const { release, evidence, decision } = record;
  const merge = release?.mergeSha ?? release?.pr?.mergeSha;
  if (record.workflowId !== 'development' || record.status !== 'accepted' || decision?.choice !== 'accept' ||
    release?.state !== 'merged' || !project.enabled || !project.release?.enabled || project.release.baseBranch !== 'main' ||
    !project.githubRepository || project.githubRepository !== release.repository || release.baseBranch !== 'main' || !record.sourceRepository ||
    !evidence?.digest || evidence.digest !== decision.actionDigest || evidence.digest !== release.actionDigest ||
    !sha(record.baseCommit) || record.baseCommit !== release.baseCommit || !sha(merge) || !sha(release.treeSha) ||
    !sha(release.commitSha) || release.pr?.headSha !== release.commitSha ||
    release.pr.headRepository?.toLowerCase() !== release.repository.toLowerCase() || release.pr.baseBranch !== 'main' ||
    !release.branch || release.pr.headBranch !== release.branch) {
    throw conflict('sync_unavailable', 'Confirm the accepted change and its matching merged GitHub pull request first.');
  }
  return merge;
}

// Inspect raw files regardless of Git's stat cache, user-defined filters or
// ignored destinations. A matching untracked file needs an application receipt.
async function verifyFiles(record, git, adopted) {
  const target = record.sourceRepository;
  const baseline = JSON.parse(await readFile(record.reviewGitPath + '.baseline.json', 'utf8'));
  const manifest = await snapshot(record.release.directory);
  const { diff, digest: accepted } = record.evidence;
  requireSafe(digest({ baseCommit: record.baseCommit, diff, manifest,
    ...(record.contextBundle ? { contextDigest: record.contextBundle.digest } : {}) }) === accepted,
  'The retained release files no longer match the reviewed patch.');
  const before = new Map(baseline.map(item => [item.path, item]));
  const after = new Map(manifest.map(item => [item.path, item]));
  const expected = adopted ? after : before;
  const others = (await git.git(target, ['ls-files', '--others', '--exclude-standard', '-z'])).stdout.split('\0').filter(Boolean);
  requireSafe(others.every(path => adopted && after.has(path) && !before.has(path)),
    'Untracked files require inspection. Preserve any local work before synchronization.');
  for (const path of new Set([...before.keys(), ...after.keys()])) {
    const actual = await entryAt(target, path);
    if (!adopted && actual && !before.has(path)) throw conflict('sync_manual', 'A file already exists at a new patch destination.');
    requireSafe(JSON.stringify(actual) === JSON.stringify(expected.get(path) ?? null),
      adopted ? 'Local files differ from the accepted result. Preserve subsequent edits and reconcile manually.'
        : 'Local edits differ from the captured base. Preserve your work and reconcile manually.');
  }
  if (!adopted) await git.verifyTree(target, record.baseCommit, record.baseCommit, baseline);
}

async function inspect({ record, project, git }, locked = false) {
  const merge = authority({ record, project });
  const result = { localHead: null, remoteHead: null };
  try {
    const target = await git.binding(project, record.sourceRepository);
    const command = async (args, options) => git.git(target, ['--no-optional-locks', '--no-replace-objects', ...args], options);
    const dir = join(target, '.git');
    requireSafe(await realpath((await command(['rev-parse', '--absolute-git-dir'])).stdout.trim()) === dir &&
      await realpath(join(dir, 'objects')) === join(dir, 'objects'), 'Use a standard repository checkout without linked worktrees.');
    requireSafe(!interrupted(record) && (locked || !await exists(join(dir, 'homelab-apply.lock'))),
      'A local operation is pending or interrupted. Inspect its receipt and lock first.');
    const ref = await command(['symbolic-ref', '--quiet', 'HEAD'], { allowFailure: true });
    result.localHead = (await command(['rev-parse', '--verify', 'HEAD'])).stdout.trim();
    requireSafe(ref.stdout.trim() === branch, 'Switch to the configured main branch after preserving your work.');
    requireSafe((await lstat(join(dir, 'index'))).isFile() && !await exists(join(dir, 'info', 'grafts')),
      'An unsupported Git index or graft requires manual inspection.');
    for (const name of ['index.lock', 'MERGE_HEAD', 'BISECT_LOG', 'rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'REVERT_HEAD', 'sequencer']) {
      requireSafe(!await exists(join(dir, name)), 'Finish the existing Git operation before synchronization.');
    }
    result.remoteHead = await git.remoteHead({ repository: record.release.repository, branch: 'main' });
    requireSafe(result.remoteHead === merge, 'Remote main differs from this merge. Review subsequent changes before updating locally.');
    const current = result.localHead === merge;
    requireSafe(current || result.localHead === record.baseCommit, 'Local main differs from the accepted base. Preserve local commits and reconcile manually.');
    const index = await command(['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv', '--ita-visible-in-index', '--ignore-submodules=none', result.localHead, '--'], { allowFailure: true });
    requireSafe(index.code === 0, 'The index has staged changes or cannot be verified. Preserve your work before synchronization.');
    const flags = (await command(['ls-files', '-v', '-z'])).stdout.split('\0').filter(Boolean);
    requireSafe(flags.every(line => line.startsWith('H ')), 'Resolve hidden, sparse or conflicted index entries before synchronization.');
    const applied = record.application?.state === 'applied';
    requireSafe(!record.application || (applied && record.application.actionDigest === record.evidence.digest &&
      record.application.patchDigest === digest(record.evidence.diff) && record.application.baseCommit === record.baseCommit),
    'The local application receipt does not match this release.');
    await verifyFiles(record, git, applied || current);
    if (current) {
      requireSafe((await command(['rev-parse', 'HEAD^{tree}'])).stdout.trim() === record.release.treeSha, 'The merged tree differs from the approved change.');
      return { ...result, state: 'synchronized', reason: 'Local main and its files match the verified merge on GitHub.' };
    }
    requireSafe(!record.reconciliation, 'A prior synchronization receipt exists. Inspect the repository manually.');
    const prior = await command(['rev-parse', '--verify', '--quiet', tracking], { allowFailure: true });
    requireSafe(prior.code === 1 || [merge, result.localHead].includes(prior.stdout.trim()), 'The origin/main tracking reference needs inspection.');
    return { ...result, state: 'ready', mode: applied ? 'adopt_applied' : 'fast_forward',
      reason: applied ? 'The locally applied files match the accepted patch. Advance main and the index without rewriting files.'
        : 'Local main is clean at the reviewed base. Apply the accepted files and fast-forward to the verified merge.' };
  } catch (error) {
    return { ...result, state: 'manual', reason: error.code === 'sync_manual' ? error.message :
      'Could not verify the local repository, release evidence or remote main. Inspect them before continuing.' };
  }
}

export function inspectReconciliation({ record, project, git = new GitReleaseAdapter() }) {
  return inspect({ record, project, git });
}

// A separate owner command. Use the same repository lock as patch application.
// A lost result leaves an intent and lock for inspection, never an automatic retry.
export async function synchronizeRepository({ record, project, store, input, git = new GitReleaseAdapter() }) {
  const merge = authority({ record, project });
  const { id, sourceRepository: target, baseCommit } = record;
  const request = { actionDigest: input.actionDigest, localHead: input.localHead, remoteHead: input.remoteHead };
  if (request.actionDigest !== record.evidence.digest || request.remoteHead !== merge || request.localHead !== baseCommit) {
    throw conflict('sync_stale', 'Inspect the current repository and confirm the exact local and remote commits.');
  }
  if (record.reconciliation?.state === 'synchronized') return record;
  if (record.revision !== input.expectedRevision) throw conflict('sync_stale', 'Reload the case and inspect the repository again.');
  const scope = { record, project, git };
  const initial = await inspect(scope);
  if (initial.state !== 'ready') throw conflict('sync_unavailable', initial.reason);
  const lockPath = join(target, '.git', 'homelab-apply.lock');
  let lock, intent;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch { throw conflict('sync_locked', 'A local repository operation is in progress or requires inspection.'); }
  try {
    const receipt = { ...request, mode: initial.mode, actor: 'local-owner', startedAt: new Date().toISOString() };
    await lock.writeFile(JSON.stringify({ caseId: id, operation: 'synchronize', ...receipt }));
    requireSafe(!store.list().some(item => item.sourceRepository === target && interrupted(item)), 'Inspect the earlier interrupted local operation first.');
    // Fetch only the pinned objects, with no tracking, index or working tree change.
    await git.importMerge(record, merge);
    const command = (args, options) => git.git(target, ['--no-replace-objects', ...args], options);
    requireSafe((await command(['rev-parse', '--verify', merge + '^{tree}'])).stdout.trim() === record.release.treeSha,
      'The merged tree differs from the approved files. Review the remote changes manually.');
    await command(['merge-base', '--is-ancestor', baseCommit, merge]);
    const apply = check => git.git(target, ['--git-dir', record.reviewGitPath, '--work-tree', target, 'apply',
      ...(check ? ['--check'] : []), '--whitespace=error-all', '-'], { input: record.evidence.diff });
    if (initial.mode === 'fast_forward') await apply(true);
    const check = await inspect(scope, true);
    requireSafe(check.state === 'ready' && check.mode === initial.mode, 'The repository changed during synchronization. Inspect it again.');
    intent = store.update(id, { reconciliation: { ...receipt, state: 'synchronizing' } }, 'Owner authorized local synchronization to the verified merge.', input.expectedRevision);
    if (initial.mode === 'fast_forward') await apply(false);
    await verifyFiles(record, git, true);
    // Use trusted metadata even for an index-only merge. Git may consult
    // filters while comparing entries. Never check out or reset the source.
    await command(['--git-dir', record.reviewGitPath, '--work-tree', target, 'read-tree', '-i', '-m', baseCommit, merge],
      { env: processEnv({ GIT_INDEX_FILE: join(target, '.git', 'index'), GIT_OBJECT_DIRECTORY: join(target, '.git', 'objects') }) });
    await command(['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', merge, '--']);
    requireSafe((await command(['symbolic-ref', 'HEAD'])).stdout.trim() === branch, 'The current branch changed during synchronization.');
    const prior = await command(['rev-parse', '--verify', '--quiet', tracking], { allowFailure: true });
    const updates = ['update ' + branch + ' ' + merge + ' ' + baseCommit];
    requireSafe(prior.code === 1 || [baseCommit, merge].includes(prior.stdout.trim()), 'The origin/main tracking reference changed.');
    if (prior.stdout.trim() === baseCommit) updates.push('update ' + tracking + ' ' + merge + ' ' + baseCommit);
    await command(['update-ref', '--no-deref', '--stdin'], { input: updates.join('\n') + '\n' });
    await verifyFiles(record, git, true);
    requireSafe((await command(['rev-parse', '--verify', 'HEAD'])).stdout.trim() === merge, 'The local branch changed during synchronization.');
    await command(['diff', '--cached', '--quiet', '--no-ext-diff', '--no-textconv', '--ignore-submodules=none', merge, '--']);
    const final = store.update(id, { reconciliation: { ...receipt, state: 'synchronized', completedAt: new Date().toISOString() } },
      'Local main and index synchronized to the verified merge. No push or external publication.', intent.revision);
    intent = null;
    return final;
  } catch (error) {
    if (!intent) throw error instanceof AppError ? error : conflict('sync_manual', 'Synchronization could not be verified. Inspect the repository manually.');
    store.update(id, { reconciliation: { ...intent.reconciliation, state: 'reconciliation_required' } },
      'Local synchronization was interrupted. Inspect the repository, index and retained lock before continuing.');
    throw conflict('sync_reconciliation_required', 'Synchronization is uncertain. Inspect the repository, index and retained lock before any further changes.');
  } finally {
    await lock.close();
    if (!intent) await unlink(lockPath);
  }
}
