import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, readlink, realpath, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { AppError, digest } from './store.mjs';
import { processEnv, runProcess, snapshot } from './executor.mjs';

const options = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false', '-c', 'commit.gpgsign=false'];
const credentials = ['-c', 'credential.helper=', '-c', 'credential.https://github.com.helper=!gh auth git-credential', '-c', 'credential.useHttpPath=true'];
const conflict = (code, message) => new AppError(409, code, message);
const sha = value => typeof value === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(value);
const control = character => character.codePointAt(0) < 32 || character.codePointAt(0) === 127;
const githubEnv = () => processEnv({
  ...Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]])),
  GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1'
});

function repositoryUrl(repository) {
  if (typeof repository !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repository) || repository.endsWith('/.') || repository.endsWith('/..')) {
    throw conflict('github_binding_missing', 'Configure a GitHub owner/repository before publishing approved work.');
  }
  return `https://github.com/${repository}.git`;
}

function originRepository(origin) {
  const match = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(origin);
  return match?.[1].toLowerCase();
}

function branchRef(branch) {
  if (typeof branch !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_./-]*$/.test(branch) || branch.includes('..') || branch.includes('//') || branch.endsWith('/') || branch.endsWith('.') || branch.split('/').some(part => part.endsWith('.lock') || part.startsWith('.'))) {
    throw conflict('release_branch_invalid', 'The release branch is outside the supported Git reference profile.');
  }
  return `refs/heads/${branch}`;
}

function entries(output) {
  return output.split('\0').filter(Boolean).map(line => {
    const tab = line.indexOf('\t');
    const [mode, type, hash] = line.slice(0, tab).split(' ');
    return { path: line.slice(tab + 1), mode, type, hash };
  });
}

/** Host-only Git operations. This adapter never writes the user's source checkout. */
export class GitReleaseAdapter {
  constructor({ run = runProcess } = {}) { this.run = run; }

  async git(cwd, args, { allowFailure = false, ...configuration } = {}) {
    const result = await this.run('git', [...options, ...args], { cwd, env: processEnv(), timeout: 60_000, ...configuration });
    if (result.stdout.length >= 599_999) throw conflict('release_inspection_too_large', 'Git inspection exceeds the bounded release profile.');
    if (!allowFailure && result.code !== 0) throw conflict('release_git_failed', 'Git could not prepare or inspect the isolated release. Inspect its local state before retrying.');
    return result;
  }

  async binding(project, expectedSource) {
    repositoryUrl(project.githubRepository);
    if (!project.repositoryPath || project.enabled === false) throw conflict('project_disabled', 'Enable and configure this project before publishing approved work.');
    const source = await realpath(project.repositoryPath);
    if (expectedSource && source !== expectedSource) throw conflict('source_binding_changed', 'The configured repository differs from the accepted source. Prepare new work for this binding.');
    const root = (await this.git(source, ['rev-parse', '--show-toplevel'])).stdout.trim();
    if (await realpath(root) !== source) throw conflict('source_binding_changed', 'Configure the repository root, not a nested folder.');
    const origin = await this.git(source, ['config', '--local', '--no-includes', '--get', 'remote.origin.url'], { allowFailure: true });
    if (origin.code !== 0 || originRepository(origin.stdout.trim()) !== project.githubRepository.toLowerCase()) {
      throw conflict('github_binding_mismatch', 'The source origin does not match the configured GitHub repository. Reconcile this binding before publishing.');
    }
    return source;
  }

  async prepare({ record, project, directory, branch }) {
    const source = await this.binding(project, record.sourceRepository);
    branchRef(branch);
    const prefix = `codex/homelab-${record.id}-`;
    const suffix = branch.startsWith(prefix) ? branch.slice(prefix.length) : '';
    if (!/^[a-f0-9]{8,64}$/.test(suffix) || !record.evidence?.digest.startsWith(suffix)) throw conflict('release_branch_invalid', 'Release branches must identify the accepted case and evidence digest.');
    if (!sha(record.baseCommit) || !record.reviewGitPath || !record.evidence?.diff || record.evidence.baseCommit !== record.baseCommit) throw conflict('release_evidence_missing', 'A captured base revision and accepted patch are required.');
    const expectedManifest = await snapshot(record.checkoutPath);
    if (digest({ baseCommit: record.baseCommit, diff: record.evidence.diff, manifest: expectedManifest, ...(record.contextBundle ? { contextDigest: record.contextBundle.digest } : {}) }) !== record.evidence.digest) {
      throw conflict('evidence_changed', 'The prepared files no longer match their accepted evidence.');
    }
    const identity = {};
    for (const key of ['name', 'email']) {
      let result = await this.git(source, ['config', '--local', '--no-includes', '--get', `user.${key}`], { allowFailure: true });
      // Read only identity keys from explicit user files, never includes or
      // credential helpers. All other release commands keep globals disabled.
      for (const file of [join(homedir(), '.gitconfig'), join(homedir(), '.config', 'git', 'config')]) {
        if (result.code === 0 && result.stdout.trim()) break;
        result = await this.git(source, ['config', '--file', file, '--no-includes', '--get', `user.${key}`], { allowFailure: true });
      }
      const value = result.stdout.trim();
      if (result.code !== 0 || !value || value.length > 200 || [...value].some(control) || /[<>]/.test(value)) {
        throw conflict('git_identity_missing', 'Set Git user.name and user.email to your author identity in the repository or a direct global setting before creating a release commit. Included configuration is not loaded.');
      }
      identity[key] = value;
    }
    directory = resolve(directory);
    await mkdir(dirname(directory), { recursive: true, mode: 0o700 });
    try { await lstat(directory); throw conflict('release_directory_exists', 'The release directory already exists. Reconcile the previous attempt; it will not be overwritten.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    // Clone trusted host-owned metadata, never the worker's .git or source index.
    // The local upload-pack receives no source-repository configuration.
    await this.git(dirname(directory), ['-c', 'protocol.file.allow=always', 'clone', '--no-local', '--no-hardlinks', '--no-checkout', '--', record.reviewGitPath, directory]);
    const format = (await this.git(directory, ['rev-parse', '--show-object-format'])).stdout.trim();
    if (!['sha1', 'sha256'].includes(format)) throw conflict('release_object_format', 'This Git object format is unsupported.');
    await writeFile(join(directory, '.git', 'config'), `[core]\nrepositoryformatversion = ${format === 'sha256' ? 1 : 0}\nfilemode = true\nbare = false\nlogallrefupdates = false\n${format === 'sha256' ? '[extensions]\nobjectFormat = sha256\n' : ''}`);
    await mkdir(join(directory, '.git', 'info'), { recursive: true });
    await writeFile(join(directory, '.git', 'info', 'attributes'), '* -text -filter -ident -working-tree-encoding\n');
    await this.git(directory, ['checkout', '--detach', record.baseCommit]);
    await this.git(directory, ['apply', '--index', '--whitespace=error-all', '-'], { input: record.evidence.diff });
    if (JSON.stringify(await snapshot(directory)) !== JSON.stringify(expectedManifest)) throw conflict('release_manifest_mismatch', 'The isolated patch does not reproduce the accepted raw files and executable modes.');
    const staged = (await this.git(directory, ['diff', '--cached', '--no-ext-diff', '--no-textconv', '--binary', record.baseCommit, '--'])).stdout;
    if (staged !== record.evidence.diff) throw conflict('release_patch_mismatch', 'The staged change differs from the exact accepted patch.');
    const treeSha = (await this.git(directory, ['write-tree'])).stdout.trim();
    await this.verifyTree(directory, treeSha, record.baseCommit, expectedManifest);
    const title = [...String(record.title ?? 'Apply approved Home Lab work')].map(character => control(character) ? ' ' : character).join('').trim().slice(0, 180);
    const message = `${title || 'Apply approved Home Lab work'}\n\nHome Lab case: ${record.id}\nAccepted evidence: ${record.evidence.digest}\n`;
    const commitSha = (await this.git(directory, ['commit-tree', treeSha, '-p', record.baseCommit], { input: message, env: processEnv({ GIT_AUTHOR_NAME: identity.name, GIT_AUTHOR_EMAIL: identity.email, GIT_COMMITTER_NAME: identity.name, GIT_COMMITTER_EMAIL: identity.email }) })).stdout.trim();
    if (!sha(commitSha) || !sha(treeSha)) throw conflict('release_commit_invalid', 'Git returned an invalid release commit.');
    await this.git(directory, ['update-ref', branchRef(branch), commitSha, '']);
    await this.git(directory, ['symbolic-ref', 'HEAD', branchRef(branch)]);
    const committed = (await this.git(directory, ['diff', '--no-ext-diff', '--no-textconv', '--binary', record.baseCommit, commitSha, '--'])).stdout;
    if (committed !== record.evidence.diff) throw conflict('release_patch_mismatch', 'The committed change differs from the exact accepted patch.');
    return { directory, commitSha, treeSha, baseCommit: record.baseCommit, branch };
  }

  async verifyTree(directory, treeSha, baseCommit, manifest) {
    const tree = entries((await this.git(directory, ['ls-tree', '-r', '-z', treeSha])).stdout);
    const base = entries((await this.git(directory, ['ls-tree', '-r', '-z', baseCommit])).stdout);
    const gitlinks = base.filter(entry => entry.mode === '160000');
    if (JSON.stringify(tree.filter(entry => entry.mode === '160000')) !== JSON.stringify(gitlinks)) throw conflict('release_submodule_changed', 'Updating submodule references requires a separate release adapter.');
    const blobs = new Map(tree.filter(entry => entry.mode !== '160000').map(entry => [entry.path, entry]));
    if (blobs.size !== manifest.length) throw conflict('release_tree_mismatch', 'The commit tree contains missing or additional files.');
    const algorithm = (await this.git(directory, ['rev-parse', '--show-object-format'])).stdout.trim();
    if (!['sha1', 'sha256'].includes(algorithm)) throw conflict('release_object_format', 'This Git object format is unsupported.');
    for (const entry of manifest) {
      const blob = blobs.get(entry.path);
      const bytes = entry.type === 'symlink' ? Buffer.from(await readlink(join(directory, entry.path))) : await readFile(join(directory, entry.path));
      const hash = createHash(algorithm).update(`blob ${bytes.length}\0`).update(bytes).digest('hex');
      const mode = entry.type === 'symlink' ? '120000' : entry.executable ? '100755' : '100644';
      if (!blob || blob.type !== 'blob' || blob.mode !== mode || blob.hash !== hash) throw conflict('release_tree_mismatch', 'The committed blob bytes or modes differ from the accepted files.');
    }
  }

  async remoteHead({ repository, branch }) {
    const ref = branchRef(branch);
    const result = await this.git(undefined, ['--git-dir=/dev/null', ...credentials, 'ls-remote', '--refs', repositoryUrl(repository), ref], { env: githubEnv() });
    if (!result.stdout.trim()) return null;
    const lines = result.stdout.trim().split('\n');
    const [head, returnedRef] = lines[0].split('\t');
    if (lines.length !== 1 || !sha(head) || returnedRef !== ref) throw conflict('release_remote_invalid', 'Git returned an unexpected remote branch response.');
    return head;
  }

  async fetchBase(project, directory, head, signal) {
    if (!sha(head)) throw conflict('invalid_base', 'A pinned GitHub commit is required.');
    await this.git(directory, [...credentials, '-c', 'fetch.fsckObjects=true', 'fetch',
      '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
      '--', repositoryUrl(project.githubRepository), head], { env: githubEnv(), signal });
  }

  // Import objects only. Use the host-owned review metadata so source Git
  // aliases, URL rewrites, fetch refspecs and hooks cannot direct the fetch.
  async importMerge(record, head) {
    if (!sha(head) || !sha(record.baseCommit)) throw conflict('merge_commit_invalid', 'A confirmed merge commit is required.');
    await this.git(record.reviewGitPath, ['--git-dir', record.reviewGitPath, ...credentials, '-c', 'fetch.fsckObjects=true', 'fetch',
      '--no-tags', '--no-recurse-submodules', '--no-write-fetch-head', '--no-auto-maintenance',
      '--negotiation-tip=' + record.baseCommit, '--', repositoryUrl(record.release.repository), head],
    { env: { ...githubEnv(), GIT_OBJECT_DIRECTORY: join(record.sourceRepository, '.git', 'objects') } });
  }

  async verifyPrepared({ release, project, record }) {
    await this.binding(project, record?.sourceRepository);
    const ref = branchRef(release.branch);
    if (!release.branch.startsWith('codex/homelab-') || !sha(release.commitSha) || !sha(release.treeSha)) throw conflict('release_commit_invalid', 'Only a prepared Home Lab branch can be published.');
    const actual = (await this.git(release.directory, ['rev-parse', '--verify', `${release.commitSha}^{tree}`])).stdout.trim();
    const branch = (await this.git(release.directory, ['rev-parse', '--verify', ref])).stdout.trim();
    if (actual !== release.treeSha || branch !== release.commitSha) throw conflict('release_commit_changed', 'The isolated release commit changed before publication.');
    if (record) {
      const parents = (await this.git(release.directory, ['show', '-s', '--format=%P', release.commitSha])).stdout.trim();
      const committed = (await this.git(release.directory, ['diff', '--no-ext-diff', '--no-textconv', '--binary', record.baseCommit, release.commitSha, '--'])).stdout;
      if (parents !== record.baseCommit || committed !== record.evidence.diff) {
        throw conflict('release_patch_mismatch', 'The retained commit no longer matches the accepted patch and base. Publication stopped.');
      }
    }
    return ref;
  }

  async push({ release, project }) {
    const ref = await this.verifyPrepared({ release, project });
    const remote = () => this.remoteHead({ repository: project.githubRepository, branch: release.branch });
    const existing = await remote();
    if (existing === release.commitSha) return { headSha: existing };
    if (existing) throw conflict('release_branch_conflict', 'This remote release branch already contains different work. It will not be overwritten.');
    // An empty lease means the ref MUST still be absent at the server: a racing
    // writer cannot be overwritten, unlike a normal non-fast-forward safeguard.
    const result = await this.git(release.directory, [...credentials, 'push', '--porcelain', `--force-with-lease=${ref}:`, '--', repositoryUrl(project.githubRepository), `${release.commitSha}:${ref}`], { allowFailure: true, env: githubEnv() });
    const observed = await remote();
    if (observed === release.commitSha) return { headSha: observed };
    if (observed) throw conflict('release_branch_conflict', 'Another writer created or changed the remote release branch. It was not overwritten.');
    throw conflict(result.code === 0 ? 'release_push_unconfirmed' : 'release_push_failed', 'The remote branch could not be confirmed. Reconcile this publication attempt before retrying.');
  }
}
