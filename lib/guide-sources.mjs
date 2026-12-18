import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { normalizeAttachments } from './attachments.mjs';
import { publicSourceUrl } from './research-sources.mjs';
import { AppError, digest } from './store.mjs';
import { bindingIdentity, discoverPaths, libraryFiles, managedSources } from './guide-discovery.mjs';

const run = promisify(execFile);
const maxBytes = 512 * 1024;
const privatePath = /(?:^|\/)(?:\.[^/]+|private|credentials(?:\..*)?|secrets?(?:\..*)?|auth\.json|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]*\.(?:pem|p12|pfx|key|sqlite|db|local\.json))(?:\/|$)/i;
const credential = /-----BEGIN [\w ]*PRIVATE KEY-----|(?:gh[pousr]_|github_pat_|sk-(?:proj-)?)[\w-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}|(?:api[_-]?key|password|access[_-]?token|client[_-]?secret|secret[_-]?access[_-]?key|private[_-]?key)["']?\s*[:=]\s*["']?[\w+/.=-]{6,}|Bearer [\w+/.=-]{12,}|https?:\/\/[^\s/:]+:[^\s/@]+@/i;
const unavailable = () => new AppError(422, 'guide_unavailable', 'Select a permitted source in this Domain.');
export function invalid(message) { throw new AppError(422, 'invalid_guide_input', message); }
export function field(value, max = 120) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || credential.test(value) || value.includes('\0')) invalid('Check the guide text, length and permitted fields.');
  return value.trim();
}

function selectedFiles(files) {
  const validated = normalizeAttachments(files).files;
  if (!validated.length || validated.some(file =>
    privatePath.test(file.path.replace(/^\.github\/workflows\//, '')) || credential.test(file.path))) invalid('Select permitted, non-sensitive files.');
  return validated;
}

function publicLocation(value) {
  const url = publicSourceUrl(value);
  if (url.href.length > 2000 || /%(?:2f|5c|25)/i.test(url.pathname) || credential.test(url.href) ||
      [...url.searchParams.keys()].some(param => /token|secret|signature|api.?key|password|credential/i.test(param))) throw unavailable();
  return url;
}

export function sourceSpec(domain, input) {
  const { kind, claimKind, topic } = input;
  if (input.repositoryPath != null || input.path != null || (input.domainId != null && input.domainId !== domain.id)) invalid('Select resources by their binding in this Domain.');
  const spec = { domainId: domain.id, kind, topic: topic ? field(topic) : '', claimKind: claimKind || null };
  if (spec.claimKind && !['design', 'implementation', 'observation'].includes(spec.claimKind)) invalid('Choose a supported claim kind.');
  let name;
  if (kind === 'repository' || kind === 'ticket') {
    const binding = domain.resources.find(r => r.kind === 'repository' && r.id === input.repositoryBindingId);
    if (!binding?.enabled || !binding.bindingDigest) throw unavailable();
    spec.repositoryBindingId = binding.id;
    spec.bindingDigest = bindingIdentity(binding);
    name = binding.name || binding.id;
    if (kind === 'repository') {
      if (!binding.repositoryPath || !Array.isArray(input.paths) || input.paths.length > 40) invalid('Select up to 40 tracked files.');
      spec.paths = selectedFiles(input.paths.map(path => ({ path, contentBase64: '' }))).map(file => file.path);
    } else {
      if ((!binding.githubRepository && domain.mode !== 'demo') || !/^[1-9]\d{0,9}$/.test(String(input.externalId))) throw unavailable();
      spec.externalId = String(input.externalId);
      name += ' #' + spec.externalId;
    }
  } else if (kind === 'url') {
    spec.url = publicLocation(input.url).href;
    const match = domain.researchSources?.find(item => item.url === spec.url);
    if (!match) throw unavailable();
    name = match.name;
  } else if (kind === 'work') name = 'Work history';
  else if (kind === 'upload') name = 'Uploaded documents';
  else invalid('Choose a supported guide source.');
  spec.name = field(input.name || name);
  return spec;
}

// A changed or removed host binding invalidates cached versions as well as future refreshes.
export function bound(domain, source) {
  if (source.domainId !== domain.id || source.removed) return false;
  if (source.managed) return managedSources(domain).some(item => item.kind === source.kind && item.scopeDigest === source.scopeDigest);
  if (domain.enabled === false || source.kind === 'library') return false;
  if (source.kind === 'url') return domain.researchSources?.some(item => item.url === source.url);
  if (source.repositoryBindingId) return domain.resources.some(r => r.enabled && r.kind === 'repository' &&
    r.id === source.repositoryBindingId && bindingIdentity(r) === source.bindingDigest);
  return true;
}

async function git(root, args, maxBuffer = maxBytes) {
  const { stdout } = await run('git', ['--no-replace-objects', '--literal-pathspecs', '-C', root, ...args], {
    encoding: 'buffer', timeout: 8000, maxBuffer,
    env: { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: dirname(root),
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' }
  });
  return stdout;
}

async function repository(binding, spec, previous) {
  const root = binding.repositoryPath;
  const version = (await git(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim();
  if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(version)) throw unavailable();
  if (version === previous) return null;
  const { paths, gaps } = spec.managed && spec.discover ?
    await discoverPaths(git, root, version, spec.paths, maxBytes) : { paths: spec.paths, gaps: [] };
  const files = [];
  if (!paths.length) return { files, gaps: [...gaps, 'No supported tracked files were found.'], version };
  let total = 0;
  // Read only ordinary Git blobs, without the work tree, filters, submodules or symlink traversal.
  const entries = (await git(root, ['ls-tree', '-zl', version, '--', ...paths])).toString().split('\0');
  for (const path of paths) {
    const row = entries.find(entry => entry.slice(entry.indexOf('\t') + 1) === path);
    const match = row?.match(/^100(?:644|755) blob ([a-f0-9]{40,64})\s+(\d+)\t/);
    if (!match || Number(match[2]) > maxBytes || total + Number(match[2]) > 2 * maxBytes) {
      gaps.push(path + ' is missing, too large or not an ordinary tracked file.');
      continue;
    }
    const content = await git(root, ['cat-file', 'blob', match[1]]);
    total += content.length;
    files.push({ path, content });
  }
  if (!files.length && !spec.managed) throw unavailable();
  return { files, gaps, version };
}

function workHistory(guide, domainId) {
  const files = [];
  const inDomain = item => (item.domainId ?? item.projectId) === domainId;
  function record(type, row, lines, time) {
    files.push({ path: type + '/' + row.id + '@' + row.revision, text: lines.filter(Boolean).join('\n'), observedAt: time || row.updatedAt });
  }
  // Publish only the active plan's structural fields. No instructions, draft
  // revisions, source policies, decision notes or agent payloads are copied.
  const revisions = new Map(guide.store.list('workflowRevisions').filter(inDomain).map(row => [row.id, row]));
  for (const workflow of guide.store.list('workflows').filter(inDomain)) {
    const revision = revisions.get(workflow.activeRevisionId);
    if (!revision || revision.workflowId !== workflow.id) continue;
    const definition = revision.definition;
    record('Workflow', { id: workflow.id, revision: revision.id }, [
      'Workflow ' + definition.name,
      ...definition.steps.map((step, index) => 'Step ' + (index + 1) + ' · ' + (step.name || step.id) + ' (' + step.kind + ')')
    ], revision.createdAt);
  }
  for (const lifecycle of guide.store.list('lifecycles').filter(inDomain)) {
    const definition = lifecycle.activeDefinition;
    if (!definition || !lifecycle.activeRevisionId) continue;
    record('Lifecycle', { id: lifecycle.id, revision: lifecycle.activeRevisionId }, [
      'Lifecycle ' + definition.name,
      ...definition.stages.map(stage => 'Stage ' + stage.id + ' · ' + stage.name +
        (stage.dependsOn?.length ? ' after ' + stage.dependsOn.join(', ') : ''))
    ]);
  }
  for (const item of (guide.cases?.list() ?? []).filter(inDomain)) {
    const release = item.release;
    record('Case', item, [
      'Case ' + item.title + ' — ' + item.status,
      item.issue && 'Issue #' + item.issue.number + ' ' + (item.issue.title || ''),
      item.decision && 'Decision ' + item.decision.choice + ' ' + (item.decision.at || ''),
      item.application && 'Local application ' + item.application.state,
      release && 'Pull request ' + (release.pr ? '#' + release.pr.number : '') + ' ' + release.state + ' ' + (release.headCommit || '')
    ]);
  }
  // Never copy guide-backed titles or private ticket details into a second,
  // independently retained source where withdrawal could no longer reach them.
  const independent = new Set(guide.store.list('ideas').filter(row =>
    inDomain(row) && !row.guideRefs?.length && !row.ticket).map(row => row.id));
  for (const item of guide.store.list('outcomes').filter(row => inDomain(row) && independent.has(row.ideaId))) {
    record('Outcome', item, ['Case ' + item.title + ' — ' + item.status,
      ...item.stages.map(stage => 'Stage ' + stage.id + ' ' + stage.status),
      ...item.history.filter(event => ['approve', 'rework', 'skip', 'select', 'selected'].includes(event.event))
        .map(event => 'Decision ' + event.event + ' ' + (event.stageId || '') + ' ' + event.at)]);
  }
  for (const run of guide.store.list('workflowRuns').filter(inDomain)) {
    record('Run', run, ['Workflow ' + run.workflowId + ' — ' + run.status,
      ...(run.decisions ?? []).map(item => 'Decision ' + item.choice + ' ' + (item.at || ''))]);
  }
  for (const receipt of guide.store.list('publications').filter(inDomain)) {
    record('Publication', receipt, ['Publication check ' + receipt.state + ' ' + (receipt.code || '')], receipt.verifiedAt || receipt.checkedAt);
  }
  return { files, gaps: files.length ? [] : ['No work recorded yet.'] };
}

async function external(guide, source) {
  if (source.kind === 'ticket') {
    const { domainId, repositoryBindingId, externalId } = source;
    const item = await guide.fetchTicket(domainId, { source: 'github', repositoryBindingId, externalId });
    if (item.repositoryBindingId !== repositoryBindingId || String(item.externalId) !== externalId || !item.revision) throw unavailable();
    const prefix = (item.kind === 'pr' ? 'Pull request' : 'Issue') + ' #' + externalId;
    return { version: String(item.revision), gaps: item.truncated ? ['Only the first 50 comments were available.'] : [], files: [
      { path: prefix, text: [item.title, item.state, item.body].filter(Boolean).join('\n'), observedAt: item.updatedAt },
      ...(item.comments ?? []).map(c => ({ path: prefix + '/comment/' + c.id, text: c.body, observedAt: c.updatedAt }))
    ] };
  }
  const capture = await guide.capture({ urls: [source.url] }, { signal: AbortSignal.timeout(30000) });
  const page = capture.sources[0];
  const final = publicLocation(page.url), root = publicLocation(source.url);
  const stem = root.pathname.replace(/\/$/, '');
  if (final.origin !== root.origin || (final.pathname !== stem && !final.pathname.startsWith(stem + '/')) ||
      (root.search && final.search !== root.search) || !page.text?.trim()) throw unavailable();
  return { version: page.sha256 || digest(page.text), files: [{ path: final.href, text: page.text, observedAt: page.publishedAt }],
    gaps: page.text.length >= 40000 ? ['The page capture reached its text limit.'] : [] };
}

// Automatic discovery has a smaller disclosure scope than a manual upload.
// Suppress generated files and common identifiers, and remove local links
// from otherwise useful documentation before the journal receives the text.
const identifying = /[\w.+-]{1,64}@[\w.-]{1,253}\.[a-z]{2,}|\b\d{3}-\d{2}-\d{4}\b|(?:\+\d{1,3}[- .]?)?\(?\d{3}\)?[- .]\d{3}[- .]\d{4}\b|\+\d{10,15}\b|(?:full_?name|date_?of_?birth|phone|street_?address)["']?\s*:\s*["'][^"']{3,}/i;
const secretLine = /(?:password|passwd|secret|access[_-]?token|api[_-]?key)["']?\s*[:=]\s*["']?[\w+/.=-]{3,}|eyJ[\w-]{10,}\.[\w-]{8,}\.[\w-]{8,}|(?:^|\s)Authorization:\s+\S+/i;
function managedText(domain, text, path, gaps) {
  if (/-----BEGIN [\w ]*PRIVATE KEY-----/.test(text) ||
      /^\s*(?:\/\/|#|\/\*|<!--)?\s*(?:@generated|(?:this file (?:is|was) )?auto[- ]?generated|generated by |code generated .*do not edit)/im.test(text.slice(0, 1000))) throw unavailable();
  let omitted = false;
  const lines = text.split('\n').map(line => {
    if (!credential.test(line) && !secretLine.test(line) && !identifying.test(line)) return line;
    omitted = true;
    return ''; // Preserve line references in the redacted snapshot.
  });
  text = lines.join('\n');
  if (!text.trim()) throw unavailable();
  if (omitted) gaps.push(path + ' contains omitted sensitive lines.');
  for (const path of [domain.documentation?.library?.root, ...domain.resources.map(item => item.repositoryPath)]) {
    if (path && path !== '/') text = text.replaceAll(path, '[workspace]');
  }
  return text.replace(/(?:file:\/\/)?\/(?:Users|home|private|var\/folders|tmp)\/[^\s)>\]]+/g, '[local reference]');
}

function prepare({ files, gaps = [], version }, domain) {
  const readable = [];
  let total = 0;
  for (const file of files.slice(0, 100)) {
    const bytes = file.content ?? Buffer.from(file.text || '');
    try {
      if (bytes.length > maxBytes || total + bytes.length > 2 * maxBytes) throw unavailable();
      let text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!text.trim() || text.includes('\0') || (!domain && credential.test(text))) throw unavailable();
      if (domain) text = managedText(domain, text, file.path, gaps);
      total += bytes.length;
      readable.push({ path: file.path, text, sha256: digest(domain ? text : bytes), observedAt: file.observedAt || null });
    } catch {
      gaps.push(file.path + ' was skipped. Use non-sensitive UTF-8 text within the size limit.');
    }
  }
  if (files.length > 100) gaps.push('Only the first 100 records are included.');
  if (files.length && !readable.length && !domain) throw unavailable();
  return { files: readable, gaps, version: version || digest(readable), hash: digest({ version, files: readable, gaps }) };
}

export async function collect(guide, domain, source, input = {}, previous) {
  if (!bound(domain, source)) throw unavailable();
  const managed = source.managed ? domain : undefined;
  if (source.kind === 'library') return prepare(await libraryFiles(domain.documentation.library, maxBytes), domain);
  if (source.kind === 'upload') return prepare({ files: selectedFiles(input.files) });
  if (source.kind === 'work') return prepare(workHistory(guide, domain.id), managed);
  if (source.kind === 'repository') {
    const binding = domain.resources.find(item => item.id === source.repositoryBindingId);
    const data = await repository(binding, source, previous);
    return data && prepare(data, managed);
  }
  return prepare(await external(guide, source));
}
