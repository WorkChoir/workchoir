import { lstat, open, readFile, readlink, realpath, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError, digest } from './store.mjs';

const conflict = (code, message) => new AppError(409, code, message);
const gitOptions = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];

function safePath(path) {
  if (typeof path !== 'string' || !path || path.includes('\\') || [...path].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127) || path.split('/').some(part => !part || ['.', '..', '.git'].includes(part.toLowerCase()))) {
    throw conflict('unsupported_patch_path', 'This patch contains a path outside the local apply profile. Inspect it manually.');
  }
  return path;
}

// Inspect raw bytes without trusting index flags, clean filters or symlinked parents.
export async function entryAt(root, path) {
  const parts = safePath(path).split('/');
  for (let index = 0; index < parts.length; index++) {
    const absolute = join(root, ...parts.slice(0, index + 1));
    let stat;
    try { stat = await lstat(absolute); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (index < parts.length - 1) {
      if (!stat.isDirectory()) throw conflict('unsafe_target_path', 'A target path has a symlink or non-directory parent. Preserve local files and reconcile it manually.');
      continue;
    }
    if (stat.isSymbolicLink()) return { path, type: 'symlink', value: await readlink(absolute) };
    if (stat.isFile()) {
      if (stat.size > 200_000_000) throw conflict('target_too_large', 'A target file exceeds the local inspection limit.');
      return { path, type: 'file', executable: Boolean(stat.mode & 0o111), hash: digest(await readFile(absolute)) };
    }
    throw conflict('unsupported_target_path', 'A patch path resolves to a directory or special file. Inspect it manually.');
  }
}

async function verifyFiles(root, expected, paths, code) {
  for (const path of paths) {
    if (JSON.stringify(await entryAt(root, path)) !== JSON.stringify(expected.get(path) ?? null)) {
      throw conflict(code, code === 'source_dirty'
        ? 'The repository has local file changes or an existing file at a patch destination. Preserve that work before applying this patch.'
        : 'The written files do not match the reviewed result. Inspect the repository; this application will not be retried automatically.');
    }
  }
}

/** Host-only local effect. The worker never receives this capability or target path. */
export async function applyPreparedPatch({ record, project, store, runProcess, verifyEvidence, verifyBase, onChange = () => {} }) {
  const runGit = async (cwd, args, allowFailure = false) => {
    const result = await runProcess('git', [...gitOptions, ...args], { cwd, timeout: 60_000 });
    if (!allowFailure && result.code !== 0) throw conflict('apply_git_failed', 'Git could not inspect the apply target. Check its local repository state.');
    if (result.stdout.length >= 599_999) throw conflict('apply_inspection_too_large', 'Repository inspection exceeds the local apply limit.');
    return result;
  };
  if (!project.enabled && project.enabled !== undefined) throw conflict('project_disabled', 'Enable this project before applying a prepared change.');
  if (!project.repositoryPath || await realpath(project.repositoryPath) !== record.sourceRepository) throw conflict('source_binding_changed', 'The project repository binding changed. Prepare new work for the current target.');
  const target = record.sourceRepository;
  const root = (await runGit(target, ['rev-parse', '--show-toplevel'])).stdout.trim();
  if (await realpath(root) !== target) throw conflict('source_binding_changed', 'The configured target is no longer the prepared repository root.');
  const gitDirectory = await realpath((await runGit(target, ['rev-parse', '--absolute-git-dir'])).stdout.trim());
  const lockPath = join(gitDirectory, 'homelab-apply.lock');
  let lock;
  try { lock = await open(lockPath, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw conflict('apply_locked', 'Another application owns this repository, or an earlier application was interrupted. Inspect its Home Lab receipt and repository lock before continuing.'); throw error; }
  let intent;
  try {
    await lock.writeFile(JSON.stringify({ caseId: record.id, actionDigest: record.evidence.digest, pid: process.pid, at: new Date().toISOString() }));
    if (store.list().some(item => item.sourceRepository === target &&
      (['applying', 'reconciliation_required'].includes(item.application?.state) ||
       ['synchronizing', 'reconciliation_required'].includes(item.reconciliation?.state)))) {
      throw conflict('apply_unreconciled', 'An earlier application to this repository needs manual reconciliation. It will not be retried automatically.');
    }
    await verifyEvidence(record);
    const inspect = args => runGit(record.checkoutPath, ['--git-dir', record.reviewGitPath, '--work-tree', record.checkoutPath, ...args]);
    const baseline = JSON.parse(await readFile(`${record.reviewGitPath}.baseline.json`, 'utf8'));
    const before = new Map(baseline.map(entry => [safePath(entry.path), entry]));
    const changes = record.evidence.files.map(safePath);
    if (!changes.length || !record.evidence.diff.trim()) throw conflict('no_change', 'This result has no patch to apply.');
    // Submodule contents are separate repositories. Their unchanged presence is
    // allowed, but this bounded operation cannot update gitlinks or their files.
    const tree = (await inspect(['ls-tree', '-r', '-z', record.baseCommit])).stdout.split('\0').filter(Boolean);
    const submodules = tree.filter(line => line.startsWith('160000 ')).map(line => line.slice(line.indexOf('\t') + 1));
    if (changes.some(path => submodules.some(module => path === module || path.startsWith(`${module}/`)))) throw conflict('submodule_patch', 'Submodule changes require a separate reviewed application.');
    const paths = [...new Set([...before.keys(), ...changes])];
    const checkSource = async () => {
      const head = (await runGit(target, ['rev-parse', '--verify', 'HEAD'])).stdout.trim();
      if (head !== record.baseCommit) throw conflict('source_changed', 'The source repository advanced. Prepare against its current revision before applying.');
      const staged = await runGit(target, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--quiet', record.baseCommit, '--'], true);
      if (staged.code !== 0) throw conflict('source_dirty', 'The repository index has staged changes or cannot be inspected. Preserve that work before applying.');
      const untracked = await runGit(target, ['ls-files', '--others', '--exclude-standard', '-z']);
      if (untracked.stdout) throw conflict('source_dirty', 'The repository has untracked files. Preserve that work before applying this patch.');
      await verifyFiles(target, before, paths, 'source_dirty');
    };
    await checkSource();
    // Work-tree-only apply uses host-owned metadata, with filters and external
    // diff drivers disabled by the review profile. The source index is untouched.
    const apply = async check => runProcess('git', [...gitOptions, '--git-dir', record.reviewGitPath, '--work-tree', target,
      'apply', '--whitespace=error-all', ...(check ? ['--check'] : []), '-'], { cwd: target, input: record.evidence.diff, timeout: 60_000 });
    const preflight = await apply(true);
    if (preflight.code !== 0) throw conflict('patch_conflict', 'Git cannot apply the accepted patch cleanly. Nothing was applied; prepare a new change or reconcile it manually.');
    // Recheck immediately before the durable intent. Cooperating Home Lab
    // instances share the lock; editors and other Git tools must remain idle.
    await verifyBase?.();
    await checkSource();
    const expected = new Map(before);
    for (const path of changes) {
      const entry = await entryAt(record.checkoutPath, path);
      if (entry) expected.set(path, entry); else expected.delete(path);
    }
    const application = { state: 'applying', actionDigest: record.evidence.digest, patchDigest: digest(record.evidence.diff), baseCommit: record.baseCommit,
      files: changes, startedAt: new Date().toISOString(), actor: 'local-owner', scope: 'local-working-tree' };
    intent = store.update(record.id, { application }, 'Local patch application authorized. Intent recorded before writing to the configured repository.', record.revision);
    onChange();
    const result = await apply(false);
    if (result.code !== 0) throw conflict('patch_apply_failed', 'Git did not complete the patch application.');
    await verifyFiles(target, expected, paths, 'application_mismatch');
    if ((await runGit(target, ['rev-parse', '--verify', 'HEAD'])).stdout.trim() !== record.baseCommit) throw conflict('source_changed', 'The source revision changed during application.');
    if ((await runGit(target, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--quiet', record.baseCommit, '--'], true)).code !== 0) throw conflict('source_dirty', 'The source index changed during application.');
    const applied = store.update(record.id, { application: { ...application, state: 'applied', appliedAt: new Date().toISOString() } }, 'Accepted patch applied to the local working tree. Changes remain uncommitted; no push, merge, deployment or publication.', intent.revision);
    intent = null;
    onChange();
    return applied;
  } catch (error) {
    if (intent) {
      store.update(record.id, { application: { ...intent.application, state: 'reconciliation_required', error: error.message } }, 'Patch application could not be reconciled. Inspect the repository and retained apply lock; no automatic retry.');
      onChange();
      throw conflict('apply_reconciliation_required', 'Application stopped after its intent was recorded. Inspect the repository and receipt before further work; no automatic retry.');
    }
    throw error;
  } finally {
    await lock.close();
    if (!intent) await unlink(lockPath);
  }
}
