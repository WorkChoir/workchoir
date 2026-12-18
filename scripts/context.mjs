import { createHash } from 'node:crypto';
import { mkdir, open, readFile, stat, writeFile } from 'node:fs/promises';
import { constants } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const MAX_SOURCE_BYTES = 20_000_000;
export const MAX_RESULT_CHARS = 8000;
const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');

function limitedResult(metadata, entries) {
  const result = { ...metadata, totalMatches: entries.length, shown: 0, truncated: false, entries: [] };
  for (const entry of entries.slice(0, 100)) {
    result.entries.push(entry);
    if (JSON.stringify(result).length > MAX_RESULT_CHARS - 200) { result.entries.pop(); break; }
  }
  result.shown = result.entries.length;
  result.truncated = result.shown < result.totalMatches;
  return result;
}

function lineEntry(line, index) {
  return { line: index + 1, text: line.slice(0, 600), ...(line.length > 600 ? { clipped: true, characters: line.length } : {}) };
}

// Parse without evaluating the module. Return names and ranges only, including
// class methods, so callers can follow up with a small read at the right line.
function symbols(text, match) {
  const { parse } = createRequire(import.meta.url)('espree');
  let program;
  try { program = parse(text, { ecmaVersion: 'latest', sourceType: 'module', loc: true }); }
  catch { throw new Error('Expected a valid JavaScript module.'); }
  const entries = [];
  function add(node, kind, name) {
    if (name?.includes(match)) entries.push({ line: node.loc.start.line, endLine: node.loc.end.line, kind, name: name.slice(0, 256) });
  }
  for (const statement of program.body) {
    const node = statement.declaration ?? statement;
    if (node.type === 'FunctionDeclaration') add(node, 'function', node.id?.name ?? 'default');
    if (node.type === 'VariableDeclaration') {
      for (const binding of node.declarations) add(binding, node.kind, binding.id.name);
    }
    if (node.type === 'ClassDeclaration') {
      const owner = node.id?.name ?? 'default';
      add(node, 'class', owner);
      for (const member of node.body.body) {
        if (member.type !== 'MethodDefinition' || member.computed || !member.key.name) continue;
        const prefix = member.key.type === 'PrivateIdentifier' ? '#' : '';
        add(member, 'method', owner + '.' + prefix + member.key.name);
      }
    }
  }
  return limitedResult({ command: 'symbols', totalLines: program.loc.end.line }, entries);
}

export function inspectText(command, text, { start = 1, lines = 40, match = '' } = {}) {
  if (command === 'symbols') return symbols(text, match);
  if (!['read', 'search', 'outline', 'tree'].includes(command)) throw new Error('Choose read, search, outline, symbols or tree.');
  if (command === 'tree') {
    let data = JSON.parse(text);
    for (let depth = 0; depth < 5 && !Array.isArray(data?.tree); depth++) {
      const nested = data?.structuredContent?.content ?? data?.content;
      if (typeof nested !== 'string') break;
      data = JSON.parse(nested);
    }
    if (!Array.isArray(data?.tree)) throw new Error('Expected a Git tree JSON response with a tree array.');
    const entries = data.tree.filter(entry => typeof entry.path === 'string' && entry.path.includes(match)).map(entry => ({ path: entry.path.slice(0, 600), type: entry.type, ...(entry.path.length > 600 ? { clipped: true } : {}) }));
    return limitedResult({ command, upstreamTruncated: data.truncated === true }, entries);
  }
  const sourceLines = text.split(/\r?\n/);
  if (command === 'read') {
    if (!Number.isInteger(start) || start < 1 || !Number.isInteger(lines) || lines < 1 || lines > 100) throw new Error('Use a positive start line and 1–100 lines.');
    const entries = sourceLines.slice(start - 1, start - 1 + lines).map((line, index) => lineEntry(line, start - 1 + index));
    const result = limitedResult({ command, totalLines: sourceLines.length, start }, entries);
    result.nextLine = start + result.shown <= sourceLines.length ? start + result.shown : null;
    return result;
  }
  if (command === 'search' && !match) throw new Error('Search requires a literal phrase.');
  const entries = sourceLines.flatMap((line, index) => {
    const matches = command === 'outline' ? /^#{1,6}\s/.test(line) : line.includes(match);
    if (!matches) return [];
    if (command === 'search' && line.length > 600) {
      const offset = Math.max(0, line.indexOf(match) - 120);
      return [{ line: index + 1, column: offset + 1, text: line.slice(offset, offset + 600), clipped: true, characters: line.length }];
    }
    return [lineEntry(line, index)];
  });
  return limitedResult({ command, totalLines: sourceLines.length }, entries);
}

async function verifyCachedSource(path, data) {
  let existing;
  try {
    existing = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
    const info = await existing.stat();
    if (!info.isFile() || info.size !== data.length || (process.platform !== 'win32' && (info.mode & 0o077))) throw new Error('Invalid cached file.');
    if (!(await existing.readFile()).equals(data)) throw new Error('Changed cached bytes.');
  } catch (cause) {
    throw new Error('Cached source is altered, linked or not private; remove that cache entry before recapturing.', { cause });
  } finally { await existing?.close(); }
}

export async function captureSource(name, source, cacheDir = join(appRoot, '.home-lab', 'context-cache')) {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(name)) throw new Error('Use a short lowercase cache label.');
  const chunks = []; let bytes = 0;
  for await (const chunk of source) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    bytes += buffer.length;
    if (bytes > MAX_SOURCE_BYTES) throw new Error('Source exceeds the 20 MB context limit.');
    chunks.push(buffer);
  }
  const data = Buffer.concat(chunks);
  const sha256 = createHash('sha256').update(data).digest('hex');
  await mkdir(cacheDir, { recursive: true, mode: 0o700 });
  const path = join(cacheDir, `${name}-${sha256}.txt`);
  try { await writeFile(path, data, { flag: 'wx', mode: 0o600 }); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    await verifyCachedSource(path, data);
  }
  return { path, bytes, sha256 };
}

async function main(args) {
  const [command, file, ...rest] = args;
  if (command === 'capture') {
    if (rest.length) throw new Error('Usage: context capture <label> < source-file');
    console.log(JSON.stringify(await captureSource(file, process.stdin)));
    return;
  }
  if (!file || !['read', 'search', 'outline', 'symbols', 'tree'].includes(command)) throw new Error('Usage: context read <file> [start] [lines] | search <file> <literal> | outline <file> | symbols <file> [name-fragment] | tree <file> [path-fragment] | capture <label>');
  if ((await stat(file)).size > MAX_SOURCE_BYTES) throw new Error('Source exceeds the 20 MB context limit.');
  const text = await readFile(file, 'utf8');
  if (text.includes('\0')) throw new Error('Use an extracted text file, not a binary source.');
  const options = command === 'read' ? { start: rest[0] === undefined ? 1 : Number(rest[0]), lines: rest[1] === undefined ? 40 : Number(rest[1]) } : { match: rest.join(' ') };
  console.log(JSON.stringify(inspectText(command, text, options)));
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch(error => {
    const message = error instanceof SyntaxError ? 'Source is not valid tree JSON.' : error.code ? `Context lookup failed (${error.code}).` : error.message;
    console.error(message); process.exitCode = 1;
  });
}
