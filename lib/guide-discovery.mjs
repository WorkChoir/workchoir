import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { normalizeAttachments } from './attachments.mjs';
import { digest } from './store.mjs';

const limit = 40;
const excluded = /(?:^|\/)(?:private(?:[._-][^/]*)?|personal|customers?|contacts?|patients?|students?|users?\.json|pii|credentials?|secrets?|tokens?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)|node_modules|__pycache__|vendor|coverage|\.next|build|target|dist|out|generated|assets|fixtures?|migrations|cache|logs?|backups?|dumps?)(?:\/|[._-]|$)|(?:\.min|\.generated|\.bundle|\.local)\.|(?:^|\/)(?:package-lock|pnpm-lock|composer\.lock|yarn\.lock|bun\.lock)/i;
const supported = /(?:^|\/)(?:readme|makefile|dockerfile|gemfile)$|\.(?:md|mdx|markdown|txt|rst|js|jsx|mjs|cjs|ts|tsx|py|rb|php|go|rs|java|kt|cs|swift|exs?|scala|sql|graphql|proto|svelte|vue|html|css|scss|sh|yaml|yml|json|toml|xml|tf|gradle|mod)$/i;
const unsafe = /[\p{Cc}\\:@]|\uFFFD/iu;

function usablePath(path) {
  if (typeof path !== 'string' || path.length > 500 || !supported.test(path) || excluded.test(path) || unsafe.test(path)) return false;
  return path.replace(/^\.github\/workflows\//, '').split('/').every(part =>
    part.length && !part.startsWith('.') && !/[. ]$/.test(part) && Buffer.byteLength(part) <= 240);
}

function paths(input, required) {
  if (!input && !required) return [];
  if (!Array.isArray(input) || (required && !input.length) || input.length > limit || input.some(path => !usablePath(path))) {
    throw new Error('Documentation needs up to 40 exact, permitted relative text or code paths.');
  }
  normalizeAttachments(input.map(path => ({ path, contentBase64: '' })));
  return input.map(path => path.normalize('NFC'));
}

export function documentationConfig(input, resources) {
  if (input === undefined) return undefined;
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (input.work !== undefined && typeof input.work !== 'boolean') ||
      (input.focus !== undefined && (typeof input.focus !== 'string' || input.focus.length > 4000)) ||
      (input.model !== undefined && input.model !== 'codex') ||
      (input.repositories !== undefined && !Array.isArray(input.repositories))) throw new Error('Check the Domain documentation configuration.');
  const seen = new Set();
  const repositories = (input.repositories ?? []).map(item => {
    const id = item?.repositoryBindingId;
    if (!id || seen.has(id) || !resources.some(r => r.kind === 'repository' && r.id === id)) {
      throw new Error('Documentation needs distinct repository bindings from this Domain.');
    }
    seen.add(id);
    const pinned = paths(item.paths, false);
    if (item.discover !== undefined && typeof item.discover !== 'boolean') throw new Error('Documentation discovery must be a boolean.');
    const discover = item.discover ?? !pinned.length;
    if (!discover && !pinned.length) throw new Error('Choose specific documentation paths or enable discovery.');
    return { repositoryBindingId: id, paths: pinned, discover };
  });
  const result = { repositories, work: input.work === true, model: input.model, focus: input.focus?.trim() };
  if (input.library !== undefined) {
    const root = input.library?.root;
    if (typeof root !== 'string' || !isAbsolute(root) || root.includes('\0')) throw new Error('The guide library needs an absolute host directory.');
    result.library = { root: resolve(root), paths: paths(input.library.paths, true) };
  }
  return result;
}

export function bindingIdentity({ id, repositoryPath, githubRepository, bindingDigest }) {
  return digest({ id, repositoryPath, githubRepository, bindingDigest });
}

// Scope hashes bind the live host configuration. The directory, model settings
// and private focus never enter a journal row, a prompt or a response here.
export function managedSources(domain) {
  const sources = [];
  const config = domain.documentation;
  if (!config) return sources;
  const add = (kind, name, scope, fields = {}) => sources.push({
    domainId: domain.id, kind, name, managed: true, scopeDigest: digest([kind, scope]), ...fields
  });
  if (domain.enabled !== false) {
    for (const repo of config.repositories ?? []) {
      const binding = domain.resources.find(r => r.kind === 'repository' && r.id === repo.repositoryBindingId);
      if (!binding?.enabled || !binding.repositoryPath) continue;
      const bindingDigest = bindingIdentity(binding);
      const discover = repo.discover ?? !repo.paths?.length;
      add('repository', binding.name || binding.id, [bindingDigest, repo.paths ?? [], discover],
        { repositoryBindingId: binding.id, bindingDigest, paths: repo.paths ?? [], discover });
    }
    if (config.work) add('work', 'Work and decisions', domain.id);
  }
  if (config.library) add('library', 'Document library', config.library, { paths: config.library.paths });
  return sources;
}

function category(path) {
  if (/(^|\/)readme(?:\..*)?$/i.test(path)) return 0;
  if (/^\.github\/workflows\//.test(path)) return 1;
  if (/(^|\/)(?:package\.json|pyproject\.toml|go\.mod|Cargo\.toml|dockerfile|compose\.ya?ml|pom\.xml|build\.gradle)$/i.test(path)) return 2;
  if (/(^|\/)(?:main|index|app|server|startup|bootstrap|entrypoint|router|urls|routes)\.[^.]+$/i.test(path)) return 3;
  if (/\.(?:md|mdx|markdown|rst|txt)$/i.test(path) && /architecture|overview|contribut|spec|design|workflow|runbook|^docs\/|deployment|getting.started|decision|glossary|guide/i.test(path)) return 4;
  if (/(?:^|\/)(?:src|lib|api|services?|modules?|handlers?|controllers?|backend|frontend|core|domain|packages?)\//i.test(path) &&
      !/\.(?:json|sql|css|scss|xml)$|(?:\.test|\.spec)\./i.test(path)) return 5;
  return -1;
}

export async function discoverPaths(git, root, version, pins, maxBytes) {
  const selected = new Set(pins);
  const groups = Array.from({ length: 6 }, () => []);
  const gaps = [];
  let tree;
  try {
    tree = await git(root, ['ls-tree', '-rzl', version], 4 * 1024 * 1024);
  } catch (error) {
    if (error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') throw error;
    gaps.push('The repository tree exceeded the discovery limit. Only selected paths were checked.');
    return { paths: [...selected], gaps };
  }
  for (const row of tree.toString().split('\0')) {
    const entry = row.match(/^100(?:644|755) blob [a-f0-9]{40,64}\s+(\d+)\t(.+)$/);
    if (!entry || Number(entry[1]) > maxBytes || !usablePath(entry[2])) continue;
    const bucket = category(entry[2]);
    if (bucket >= 0) groups[bucket].push(entry[2]);
  }
  // Favor the top-level overview and give each category a turn before
  // selecting a second file of the same kind in a large monorepo.
  for (const group of groups) group.sort((a, b) => a.length - b.length || a.localeCompare(b));
  const target = Math.min(limit, pins.length + 18);
  for (let i = 0; selected.size < target && groups.some(group => group[i]); i++) {
    for (const group of groups) if (group[i] && selected.size < target) selected.add(group[i]);
  }
  return { paths: [...selected], gaps };
}

async function libraryFile(root, path, budget) {
  if (!usablePath(path)) throw new Error('Unsupported path.');
  const full = join(root, path);
  // Reject symlinks in any path component, also if they lead back into the
  // library. The object opened must still match the approved regular file.
  if (await realpath(full) !== full) throw new Error('Indirect library path.');
  const before = await lstat(full);
  if (!before.isFile() || before.nlink !== 1 || before.size > budget) throw new Error('Unsupported library file.');
  const handle = await open(full, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.dev !== before.dev || info.ino !== before.ino || info.size !== before.size ||
        info.nlink !== 1 || await realpath(full) !== full) throw new Error('Library file changed.');
    const content = Buffer.alloc(info.size + 1);
    const { bytesRead } = await handle.read(content, 0, content.length, 0);
    const after = await handle.stat();
    if (bytesRead !== info.size || after.ctimeMs !== info.ctimeMs) throw new Error('Library version changed.');
    return content.subarray(0, bytesRead);
  } finally { await handle.close(); }
}

export async function libraryFiles(config, maxBytes) {
  if (!(await lstat(config.root)).isDirectory()) throw new Error('Library unavailable.');
  const root = await realpath(config.root);
  const files = [], gaps = [];
  let budget = 2 * maxBytes;
  for (const path of config.paths) {
    try {
      const content = await libraryFile(root, path, Math.min(budget, maxBytes));
      budget -= content.length;
      files.push({ path, content });
    } catch { gaps.push(path + ' is missing, indirect, too large or unreadable.'); }
  }
  return { files, gaps };
}
