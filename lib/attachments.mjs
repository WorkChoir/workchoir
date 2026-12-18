import { constants } from 'node:fs';
import { chmod, lstat, mkdir, open, readdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { AppError, digest } from './store.mjs';

export const contextLimits = Object.freeze({
  maxFiles: 100, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 25 * 1024 * 1024, maxPathLength: 500,
  excludedDirectories: ['.git', '.aws', '.ssh', '.codex', '.agents', 'node_modules'], excludedNames: ['.env']
});
export const intakeBodyLimit = Math.ceil(contextLimits.maxTotalBytes / 3) * 4 + 250_000;
const hashPattern = /^[a-f0-9]{64}$/;
const comparePaths = (a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
function invalid(message) { throw new AppError(400, 'invalid_attachment', message); }
function changed() { return new AppError(409, 'context_changed', 'Attached context is missing or changed. Start new work with the intended files.'); }

function normalizePath(value) {
  if (typeof value !== 'string' || !value || value.length > contextLimits.maxPathLength) invalid('Each context file needs a relative path of at most 500 characters.');
  const path = value.normalize('NFC');
  if (/[\\:]/.test(path) || [...path].some(character => { const code = character.codePointAt(0); return code < 32 || code === 127 || (code >= 0xd800 && code <= 0xdfff); })) invalid('Context paths cannot contain backslashes, drive names, control characters or invalid Unicode.');
  const segments = path.split('/');
  if (segments.length > 20 || segments.some(segment => !segment || segment === '.' || segment === '..' || /[. ]$/.test(segment) || Buffer.byteLength(segment) > 240)) invalid('Use relative folder paths without empty segments, traversal or trailing dots/spaces.');
  if (segments.some(segment => contextLimits.excludedDirectories.includes(segment.toLowerCase()) || /^\.env(?:\.|$)/i.test(segment))) invalid('Remove Git metadata, dependency folders and private credential configuration from the selected context.');
  return path;
}

function validatePaths(files) {
  const seen = new Set();
  const spelling = new Map();
  for (const file of files) {
    const key = file.path.toLowerCase();
    if (seen.has(key)) invalid('Context file paths must be unique, including letter case and Unicode normalization.');
    seen.add(key);
    const segments = file.path.split('/');
    for (let length = 1; length <= segments.length; length++) {
      const path = segments.slice(0, length).join('/'); const folded = path.toLowerCase();
      if (spelling.has(folded) && spelling.get(folded) !== path) invalid('Context folder and file names must use consistent letter case.');
      spelling.set(folded, path);
    }
  }
  for (const path of seen) {
    const segments = path.split('/'); segments.pop();
    while (segments.length) {
      if (seen.has(segments.join('/'))) invalid('A context path cannot be both a file and a folder.');
      segments.pop();
    }
  }
}

function bundleFor(files) {
  const manifest = files.map(({ path, size, sha256 }) => ({ path, size, sha256 }));
  const totalBytes = manifest.reduce((total, file) => total + file.size, 0);
  return { digest: digest({ files: manifest, totalBytes }), totalBytes, files: manifest };
}

export function normalizeAttachments(input) {
  if (input === undefined) return { bundle: null, files: [] };
  if (!Array.isArray(input)) invalid('Attachments must be a list of files.');
  if (input.length > contextLimits.maxFiles) throw new AppError(413, 'context_too_large', 'Attach at most 100 files per work item.');
  let total = 0;
  const files = input.map(file => {
    if (!file || typeof file !== 'object') invalid('Each attachment must contain a path and file bytes.');
    const path = normalizePath(file.path);
    const encoded = file.contentBase64;
    if (typeof encoded !== 'string') invalid('Each context file needs base64-encoded bytes.');
    if (encoded.length > Math.ceil(contextLimits.maxFileBytes / 3) * 4) throw new AppError(413, 'context_too_large', 'Each context file must be at most 10 MiB.');
    if (encoded.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded)) invalid('Context file bytes must use canonical base64 encoding.');
    const content = Buffer.from(encoded, 'base64');
    if (content.toString('base64') !== encoded) invalid('Context file bytes must use canonical base64 encoding.');
    total += content.length;
    if (content.length > contextLimits.maxFileBytes || total > contextLimits.maxTotalBytes) throw new AppError(413, 'context_too_large', 'Context is limited to 10 MiB per file and 25 MiB per work item.');
    return { path, size: content.length, sha256: digest(content), content };
  }).sort(comparePaths);
  validatePaths(files);
  return { bundle: files.length ? bundleFor(files) : null, files };
}

function verifyBundle(bundle) {
  try {
    if (!bundle || !Array.isArray(bundle.files) || !bundle.files.length || bundle.files.length > contextLimits.maxFiles) throw changed();
    for (const file of bundle.files) {
      if (!file || normalizePath(file.path) !== file.path || !Number.isInteger(file.size) || file.size < 0 || file.size > contextLimits.maxFileBytes || !hashPattern.test(file.sha256)) throw changed();
    }
    validatePaths(bundle.files);
    const expected = bundleFor([...bundle.files].sort(comparePaths));
    if (expected.totalBytes > contextLimits.maxTotalBytes || expected.totalBytes !== bundle.totalBytes || expected.digest !== bundle.digest || JSON.stringify(expected.files) !== JSON.stringify(bundle.files)) throw changed();
  } catch { throw changed(); }
}

export function readAttachment(store, bundle, index) {
  verifyBundle(bundle);
  const file = bundle.files[index];
  if (!file) throw new AppError(404, 'attachment_not_found', 'Context file not found.');
  const content = store.readContextFile(file.sha256);
  if (content.length !== file.size || digest(content) !== file.sha256) throw changed();
  return { file, content };
}

export async function verifyStoredContext(store, bundle) {
  verifyBundle(bundle);
  for (let index = 0; index < bundle.files.length; index++) readAttachment(store, bundle, index);
}

function expectedDirectories(bundle) {
  const directories = new Set(['']);
  for (const file of bundle.files) {
    const segments = file.path.split('/'); segments.pop();
    while (segments.length) { directories.add(segments.join('/')); segments.pop(); }
  }
  return directories;
}

export async function materializeContext(store, bundle, directory) {
  await verifyStoredContext(store, bundle);
  const directories = expectedDirectories(bundle);
  await mkdir(dirname(directory), { recursive: true, mode: 0o700 });
  if (!(await lstat(dirname(directory))).isDirectory()) throw changed();
  await mkdir(directory, { mode: 0o700 });
  try {
    for (const path of [...directories].filter(Boolean).sort()) await mkdir(join(directory, path), { recursive: true, mode: 0o700 });
    for (let index = 0; index < bundle.files.length; index++) {
      const { file, content } = readAttachment(store, bundle, index);
      await writeFile(join(directory, file.path), content, { flag: 'wx', mode: 0o400 });
    }
    for (const path of [...directories].sort((a, b) => b.length - a.length)) await chmod(join(directory, path), 0o500);
  } catch (error) {
    for (const path of directories) await chmod(join(directory, path), 0o700).catch(() => {});
    await rm(directory, { recursive: true, force: true });
    throw error;
  }
}

export async function verifyContext(bundle, directory) {
  verifyBundle(bundle);
  const expectedFiles = new Map(bundle.files.map(file => [file.path, file]));
  const directories = expectedDirectories(bundle);
  const found = new Set();
  async function visit(path = '') {
    const root = join(directory, path);
    const info = await lstat(root);
    if (!info.isDirectory() || !directories.has(path) || (info.mode & 0o222)) throw changed();
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const relative = path ? `${path}/${entry.name}` : entry.name;
      if (entry.isDirectory()) { await visit(relative); continue; }
      const expected = expectedFiles.get(relative);
      if (!entry.isFile() || !expected) throw changed();
      const handle = await open(join(directory, relative), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || (info.mode & 0o333) || info.size !== expected.size || digest(await handle.readFile()) !== expected.sha256) throw changed();
      } finally { await handle.close(); }
      found.add(relative);
    }
  }
  try { await visit(); if (found.size !== expectedFiles.size) throw changed(); }
  catch { throw changed(); }
}
