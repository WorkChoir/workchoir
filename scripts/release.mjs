import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, open, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

export const sourceRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const integrityName = '.release-integrity.json';
const manifestName = 'release-manifest.json';
const exclusionsName = 'release-exclusions.json';
const maxFileBytes = 2_000_000;
const hash = bytes => createHash('sha256').update(bytes).digest('hex');

export class ReleaseError extends Error {
  constructor(code) {
    // Never print file content, absolute paths or underlying filesystem errors.
    super(`Release validation failed: ${code}. No matched content is displayed.`);
    this.code = code;
  }
}

function requireCondition(condition, code) {
  if (!condition) throw new ReleaseError(code);
}

function validPath(path) {
  return typeof path === 'string' && path.length > 0 && !isAbsolute(path)
    && !path.includes('\\') && !path.includes('\0')
    && path.split('/').every(part => part && part !== '.' && part !== '..')
    && /^[A-Za-z0-9._/-]+$/.test(path);
}

async function regularFile(root, path) {
  requireCondition(validPath(path), 'invalid-allowlist-path');
  const parts = path.split('/');
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = join(current, part);
    const stat = await lstat(current);
    requireCondition(!stat.isSymbolicLink(), 'symlink-input');
    requireCondition(index === parts.length - 1 ? stat.isFile() : stat.isDirectory(), 'non-regular-input');
    if (stat.isFile()) requireCondition(stat.size <= maxFileBytes, 'oversized-input');
  }
  return current;
}

async function readControl(root, name, invalid) {
  const path = await regularFile(root, name);
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try { return JSON.parse(await handle.readFile('utf8')); }
  catch { throw new ReleaseError(invalid); }
  finally { await handle.close(); }
}

async function readManifest(root) {
  const value = await readControl(root, manifestName, 'invalid-manifest');
  requireCondition(value?.version === 1 && Array.isArray(value.files) && value.files.length > 0, 'invalid-manifest');
  requireCondition(value.files.every(validPath) && new Set(value.files).size === value.files.length, 'invalid-allowlist-path');
  requireCondition(value.files.includes(manifestName) && !value.files.includes(integrityName), 'invalid-manifest-inventory');
  return value.files.toSorted();
}

function excludedPathRule(path, file = true) {
  const parts = path.toLowerCase().split('/');
  if (parts.includes(exclusionsName)) return 'source-only-exclusions';
  if (parts.some(part => ['.git', '.home-lab', '.workchoir', 'private', 'node_modules', '.aws', '.codex', '.agents', '.ssh'].includes(part))) return 'private-or-runtime-path';
  if (['dist', 'coverage'].includes(parts[0]) || parts.includes('.ds_store')) return 'generated-path';
  if (file && /(?:\.local\.json|\.sqlite(?:-shm|-wal)?|\.db|\.log|\.pdf|\.docx|\.pptx|\.pem|\.key)$/i.test(path)) return 'private-or-runtime-file';
  if (parts.some(part => /^\.env(?:\.|$)/.test(part) || /^(?:credentials|auth\.json|id_rsa|id_ed25519)$/.test(part))) return 'credential-file';
}

function scanPath(path) {
  const rule = excludedPathRule(path);
  if (rule) throw new ReleaseError(rule);
}

// Keep exclusion reasons and paths outside the exported manifest. Every
// exception names one file, never a subtree or a pattern.
async function readExclusions(root, allowed) {
  const excluded = new Set();
  let entries;
  try { entries = await readControl(root, exclusionsName, 'invalid-source-exclusions'); }
  catch (error) {
    if (error.code === 'ENOENT') return excluded;
    throw error;
  }
  requireCondition(Array.isArray(entries), 'invalid-source-exclusions');
  for (const entry of entries) {
    const { path, reason } = entry ?? {};
    requireCondition(validPath(path) && path !== integrityName && !excludedPathRule(path)
      && typeof reason === 'string' && reason.trim().length > 0, 'invalid-source-exclusion');
    requireCondition(!allowed.has(path) && !excluded.has(path), 'conflicting-source-exclusion');
    excluded.add(path);
  }
  return excluded;
}

async function checkCoverage(root, allowed, excluded, parent = '') {
  const entries = await readdir(join(root, parent), { withFileTypes: true });
  for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
    const path = parent ? `${parent}/${entry.name}` : entry.name;
    if (excludedPathRule(path, !entry.isDirectory())) continue;
    requireCondition(!entry.isSymbolicLink(), 'symlink-input');
    if (entry.isDirectory()) {
      await checkCoverage(root, allowed, excluded, path);
    } else {
      requireCondition(entry.isFile(), 'non-regular-input');
      if (path === integrityName || allowed.has(path)) continue;
      requireCondition(excluded.delete(path), 'unclassified-source-file');
    }
  }
}

function scan(path, bytes) {
  scanPath(path);
  const text = bytes.toString('utf8');
  requireCondition(!bytes.includes(0) && Buffer.from(text).equals(bytes), 'non-text-artifact');
  const rules = [
    ['personal-absolute-path', /\/(?:Users|home)\/[A-Za-z0-9._-]+(?:\/|\b)|[A-Za-z]:\\(?:Users|Documents and Settings)\\/],
    ['private-key', /-----BEGIN (?:RSA |EC |OPENSSH |DSA |ENCRYPTED )?PRIVATE KEY-----/],
    ['github-token', /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,})\b/],
    ['aws-access-key', /\b(?:AKIA|ASIA)[A-Z0-9]{16}\b/],
    ['provider-token', /\b(?:sk-(?:proj-|ant-)?[A-Za-z0-9_-]{24,}|xox[baprs]-[A-Za-z0-9-]{20,})\b/],
    ['credential-assignment', /(?:["']?(?:api[_-]?key|client[_-]?secret|access[_-]?token|password|aws_secret_access_key)["']?)\s*[:=]\s*(?:["'][A-Za-z0-9+/_=-]{20,}["']|[A-Za-z0-9+/_=-]{20,}(?=\s|$|[,;]))/i],
    ['credential-url', /https?:\/\/[^\s/@:]+:[^\s/@]+@/i],
  ];
  for (const [code, expression] of rules) requireCondition(!expression.test(text), code);
  if (path.endsWith('.json')) {
    let config;
    try { config = JSON.parse(text); } catch { throw new ReleaseError('invalid-json-artifact'); }
    const visit = value => {
      if (!value || typeof value !== 'object') return;
      for (const [key, child] of Object.entries(value)) {
        if (key === 'repositoryPath') requireCondition(typeof child === 'string' && /^\/absolute\/path\/to\/[a-z0-9-]+$/.test(child), 'private-project-binding');
        if (key === 'githubRepository') requireCondition(typeof child === 'string' && /^example-owner\/[a-z0-9-]+$/.test(child), 'private-project-binding');
        visit(child);
      }
    };
    visit(config);
    if (path === 'projects.example.json' || Array.isArray(config?.projects)) {
      requireCondition(Array.isArray(config.projects) && config.projects.length > 0, 'invalid-example-bindings');
      for (const project of config.projects) {
        requireCondition(project && project.enabled === false && typeof project.repositoryPath === 'string', 'private-project-binding');
      }
    }
  }
}

async function fileRecord(root, path) {
  const fullPath = await regularFile(root, path);
  const handle = await open(fullPath, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat();
    requireCondition(stat.isFile() && stat.size <= maxFileBytes, 'non-regular-input');
    const bytes = await handle.readFile();
    scan(path, bytes);
    return { path, sha256: hash(bytes), bytes: bytes.length, executable: Boolean(stat.mode & 0o111) };
  } finally { await handle.close(); }
}

async function inventory(root, parent = '') {
  const files = [];
  for (const entry of (await readdir(join(root, parent), { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
    const path = parent ? `${parent}/${entry.name}` : entry.name;
    requireCondition(validPath(path), 'invalid-artifact-path');
    scanPath(path);
    requireCondition(!entry.isSymbolicLink(), 'symlink-artifact');
    if (entry.isDirectory()) files.push(...await inventory(root, path));
    else {
      requireCondition(entry.isFile(), 'non-regular-artifact');
      files.push(path);
    }
  }
  return files.toSorted();
}

export async function checkSource(root = sourceRoot) {
  const rootStat = await lstat(root);
  requireCondition(rootStat.isDirectory() && !rootStat.isSymbolicLink(), 'symlink-or-invalid-source');
  const files = await readManifest(root);
  for (const path of files) scanPath(path);
  const allowed = new Set(files);
  const excluded = await readExclusions(root, allowed);
  await checkCoverage(root, allowed, excluded);
  requireCondition(excluded.size === 0, 'unused-source-exclusion');
  const records = [];
  for (const path of files) records.push(await fileRecord(root, path));
  return records;
}

export async function checkArtifact(root) {
  requireCondition(!(await lstat(root)).isSymbolicLink(), 'symlink-artifact');
  const files = await inventory(root);
  // Inspect every discovered file before comparing inventory; extras are never silently skipped.
  const actual = [];
  for (const path of files) actual.push(await fileRecord(root, path));
  const expected = [...await readManifest(root), integrityName].toSorted();
  requireCondition(JSON.stringify(files) === JSON.stringify(expected), 'unexpected-or-missing-artifact-file');
  let integrity;
  try { integrity = JSON.parse(await readFile(join(root, integrityName), 'utf8')); } catch { throw new ReleaseError('invalid-integrity-record'); }
  requireCondition(integrity.version === 1 && Array.isArray(integrity.files), 'invalid-integrity-record');
  requireCondition(JSON.stringify(actual.filter(record => record.path !== integrityName)) === JSON.stringify(integrity.files), 'artifact-integrity-mismatch');
  return integrity.files;
}

async function freshDestination(destination, source) {
  const path = resolve(destination);
  // A direct parent must already exist. Canonicalizing it permits standard OS aliases
  // such as /tmp without following a symlink at the destination itself.
  const parent = await realpath(dirname(path));
  const canonical = join(parent, basename(path));
  const sourceCanonical = await realpath(source);
  const nested = relative(sourceCanonical, canonical);
  requireCondition(nested === '..' || nested.startsWith(`..${sep}`) || isAbsolute(nested), 'destination-inside-source');
  try { await lstat(canonical); throw new ReleaseError('destination-already-exists'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  await mkdir(canonical, { mode: 0o700 });
  return canonical;
}

export async function exportRelease(destination, root = sourceRoot) {
  requireCondition(typeof destination === 'string' && destination.length > 0, 'destination-required');
  const records = await checkSource(root);
  const output = await freshDestination(destination, root);
  try {
    for (const record of records) {
      const source = await regularFile(root, record.path);
      const target = join(output, record.path);
      await mkdir(dirname(target), { recursive: true });
      await copyFile(source, target, constants.COPYFILE_EXCL);
      await chmod(target, record.executable ? 0o755 : 0o644);
    }
    await writeFile(join(output, integrityName), `${JSON.stringify({ version: 1, files: records }, null, 2)}\n`, { flag: 'wx', mode: 0o644 });
    await checkArtifact(output);
    return { files: records.length, digest: hash(JSON.stringify(records)) };
  } catch (error) {
    await rm(output, { recursive: true, force: true });
    throw error;
  }
}

async function main(args) {
  const [command, destination, ...extra] = args;
  requireCondition(extra.length === 0, 'unexpected-arguments');
  if (command === 'check') {
    const records = destination ? await checkArtifact(resolve(destination)) : await checkSource();
    process.stdout.write(`Release ${destination ? 'artifact' : 'source'} verified: ${records.length} files.\n`);
  } else if (command === 'export') {
    const result = await exportRelease(destination);
    process.stdout.write(`Release exported and verified: ${result.files} files; inventory SHA-256 ${result.digest}.\n`);
  } else throw new ReleaseError('usage-check-or-export');
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    process.stderr.write(`${error instanceof ReleaseError ? error.message : 'Release operation failed. Check file permissions and required inputs; filesystem details are redacted.'}\n`);
    process.exitCode = 1;
  });
}
