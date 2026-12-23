import { execFile } from 'node:child_process';
import { dirname } from 'node:path';
import { promisify } from 'node:util';
import { demoIssues } from './catalog.mjs';
import { collect, field, sourceSpec } from './guide-sources.mjs';
import { check } from './planning-definition.mjs';
import { digest } from './store.mjs';

const run = promisify(execFile);
const providers = ['markdown', 'github-issues', 'github-projects', 'jira'];
const laneNames = ['future', 'progress', 'waiting', 'done'];
const slug = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/;
const repository = /^[\w-]+\/[\w.-]+$/;
const folders = /^[\p{L}\d_-][\p{L}\d_ .-]*(?:\/[\p{L}\d_-][\p{L}\d_ .-]*)*$/u;

export function cadence(value = 0) {
  check(Number.isInteger(value) && (value === 0 || (value >= 15 && value <= 10080)),
    'Choose manual sync or an interval from 15 minutes to one week.');
  return value;
}

function folder(value) {
  const name = field(value, 160);
  check(folders.test(name) && !/(^|\/)(private|secrets?|credentials)(\/|$)/i.test(name),
    'Choose a permitted repository folder, such as tickets.');
  return name;
}

// Only the host can choose a service, identity or credential reference.
export function connections(input = []) {
  check(Array.isArray(input), 'Provide a list of backlog connections.');
  const ids = new Set(['demo-issues', 'repository-markdown']);
  const list = input.map(item => {
    check(item && typeof item.id === 'string' && slug.test(item.id) && !ids.has(item.id)
      && providers.includes(item.provider), 'Check backlog connection names, identifiers and providers.');
    ids.add(item.id);
    const domains = item.domains ?? ['*'];
    check(Array.isArray(domains) && domains.every(id => typeof id === 'string' && (id === '*' || slug.test(id))),
      'List the allowed Domains for each backlog connection.');
    for (const key of ['tokenEnv', 'emailEnv']) {
      if (item[key] !== undefined) check(typeof item[key] === 'string' && /^[A-Z_][A-Z_0-9]*$/i.test(item[key]),
        'Use environment variable names for backlog credentials.');
    }
    const statuses = item.statuses ?? {};
    check(typeof statuses === 'object' && !Array.isArray(statuses) &&
      Object.values(statuses).every(lane => laneNames.includes(lane)), 'Map each source status to a board column.');
    const config = { id: item.id, name: field(item.name || item.id), provider: item.provider,
      domains, intervalMinutes: cadence(item.intervalMinutes), statuses, tokenEnv: item.tokenEnv };
    if (item.provider === 'markdown') config.folder = folder(item.folder ?? 'tickets');
    if (item.provider === 'github-issues' && item.repository) {
      check(repository.test(item.repository), 'Select an owner/repository for GitHub Issues.');
      config.repository = item.repository;
    }
    if (item.provider === 'github-projects') {
      check(item.tokenEnv && ['organization', 'user'].includes(item.ownerType) && typeof item.owner === 'string'
        && slug.test(item.owner) && Number.isSafeInteger(item.projectNumber) && item.projectNumber > 0,
      'Configure a GitHub Projects owner, owner type, number and token environment variable.');
      Object.assign(config, { owner: item.owner, ownerType: item.ownerType, projectNumber: item.projectNumber });
    }
    if (item.provider === 'jira') {
      check(item.tokenEnv && item.emailEnv && typeof item.site === 'string' && /^[a-z0-9-]+\.atlassian\.net$/.test(item.site)
        && typeof item.projectKey === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(item.projectKey),
      'Configure a Jira Cloud site, project key and credential environment variables.');
      Object.assign(config, { site: item.site, projectKey: item.projectKey, emailEnv: item.emailEnv });
    }
    return config;
  });
  if (!list.some(item => item.provider === 'markdown')) list.push({ id: 'repository-markdown', name: 'Repository Markdown',
    provider: 'markdown', domains: ['*'], intervalMinutes: 0 });
  return list;
}

export const sample = { id: 'demo-issues', name: 'Sample GitHub issues', provider: 'github-issues', domains: ['*'], intervalMinutes: 0 };
export const ready = config => [config.emailEnv, config.tokenEnv].every(key => !key || Boolean(process.env[key]));

export function scopeFor(domain, config, input) {
  const scope = { connectionId: config.id };
  if (['markdown', 'github-issues'].includes(config.provider)) {
    const binding = domain.resources.find(r => r.kind === 'repository' && r.enabled && r.id === input.repositoryBindingId);
    check(binding, 'Select an enabled repository in this Domain.');
    scope.repositoryBindingId = binding.id;
    scope.bindingDigest = binding.bindingDigest;
    if (config.provider === 'markdown') {
      check(binding.repositoryPath, 'Choose a local Git repository.');
      scope.folder = folder(input.folder || config.folder || 'tickets');
      check(!config.folder || scope.folder === config.folder || scope.folder.startsWith(config.folder + '/'),
        'Select the configured folder or one of its subfolders.');
    } else {
      const repo = domain.mode === 'demo' ? 'sample/' + binding.id : binding.githubRepository;
      check(repo && repository.test(repo) && (!config.repository || repo.toLowerCase() === config.repository.toLowerCase()),
        'Choose an enabled repository allowed by this connection.');
      scope.repository = repo;
      if (input.label) scope.label = field(input.label, 80);
    }
  }
  return scope;
}

function column(status) {
  if (/^(done|closed|complete[d]?|released|resolved|merged|published|shipped)$/i.test(status)) return 'done';
  if (/blocked|waiting|review|pending|paused|hold|approval/i.test(status)) return 'waiting';
  if (/progress|working|active|doing|started|implementing|development/i.test(status)) return 'progress';
  return 'future';
}

function card(config, identity, reference, title, rawStatus, url, fallback) {
  const status = field(rawStatus || 'Unspecified', 120);
  const lane = Object.hasOwn(config.statuses ?? {}, status) ? config.statuses[status] : column(status) === 'future' && fallback ? column(fallback) : column(status);
  return { key: digest(identity), reference: field(reference, 240), title: field(title, 4000).slice(0, 240), status, lane, url };
}

export const githubKey = (repo, number) => ['github', repo.toLowerCase(), String(number)];
export const markdownKey = (binding, path) => ['markdown', binding, path];

async function markdown(domain, scope) {
  const root = domain.resources.find(r => r.id === scope.repositoryBindingId).repositoryPath;
  const { stdout } = await run('git', ['--no-replace-objects', '--literal-pathspecs', '-C', root,
    'ls-tree', '-rz', 'HEAD', '--', scope.folder + '/'], {
    timeout: 8000, maxBuffer: 512 * 1024, env: { PATH: process.env.PATH, GIT_CEILING_DIRECTORIES: dirname(root),
      GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0',
      GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_OPTIONAL_LOCKS: '0' }
  });
  const paths = stdout.split('\0').filter(line => /^100(?:644|755) blob .*\t.*\.(md|markdown)$/i.test(line))
    .map(line => line.split('\t')[1]);
  if (!paths.length) return { rows: [], partial: false };
  const spec = sourceSpec(domain, { kind: 'repository', repositoryBindingId: scope.repositoryBindingId, paths: paths.slice(0, 40) });
  const { files, gaps } = await collect(null, domain, spec);
  return { rows: files.map(file => {
    const title = file.text.match(/^#\s+(.+)$/m)?.[1] || file.path.split('/').at(-1);
    const status = file.text.match(/^status:\s*([^\r\n]+)/im)?.[1] || 'Open';
    return { identity: markdownKey(scope.repositoryBindingId, file.path), reference: file.path, title, status };
  }), partial: paths.length > files.length || Boolean(gaps?.length) };
}

async function request(fetcher, url, authorization, body) {
  const response = await fetcher(url, { method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10_000),
    headers: { Accept: 'application/json', ...(authorization && { Authorization: authorization }),
      ...(body && { 'Content-Type': 'application/json' }) }, ...(body && { body: JSON.stringify(body) }) });
  if (!response.ok) throw new Error('Backlog source unavailable');
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > 2 * 1024 * 1024) throw new Error('Backlog response too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

const pageSize = 25;
async function issues(fetcher, auth, scope, page) {
  const base = 'https://api.github.com/repos/' + scope.repository + '/issues';
  const params = new URLSearchParams({ state: 'all', sort: 'updated', per_page: String(pageSize), page: String(page) });
  if (scope.label) params.set('labels', scope.label);
  const data = await request(fetcher, base + '?' + params, auth);
  if (!Array.isArray(data)) throw new Error('Missing issue list');
  return { rows: data.filter(item => !item.pull_request).map(item => githubItem(scope.repository, item)),
    next: data.length === pageSize ? page + 1 : null };
}

function githubItem(repo, item, status) {
  if (!repository.test(repo) || !Number.isSafeInteger(item.number) || item.number < 1) throw new Error('Invalid issue');
  return { identity: githubKey(repo, item.number), reference: repo + '#' + item.number,
    title: item.title, status: status || item.state, url: 'https://github.com/' + repo + '/issues/' + item.number };
}

async function project(fetcher, auth, config, cursor) {
  const query = `query Board($owner: String!, $number: Int!, $after: String) {
    owner: ${config.ownerType}(login: $owner) { projectV2(number: $number) {
      items(first: ${pageSize}, after: $after) { pageInfo { hasNextPage endCursor }
        nodes { id fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
          content {
            ... on Issue { title number state repository { nameWithOwner } }
            ... on DraftIssue { title }
            ... on PullRequest { title number state repository { nameWithOwner } }
          }
        }
      }
    } }
  }`;
  const result = await request(fetcher, 'https://api.github.com/graphql', auth, { query,
    variables: { owner: config.owner, number: config.projectNumber, after: cursor || null } });
  const items = result.data?.owner?.projectV2?.items;
  if (result.errors?.length || !items?.pageInfo || (items.pageInfo.hasNextPage && !items.pageInfo.endCursor))
    throw new Error('Incomplete GitHub project');
  const base = 'https://github.com/' + (config.ownerType === 'user' ? 'users' : 'orgs') + '/' + config.owner + '/projects/' + config.projectNumber;
  const rows = items.nodes.filter(node => node.content).map(node => {
    const status = node.fieldValueByName?.name;
    return node.content.repository ? githubItem(node.content.repository.nameWithOwner, node.content, status)
      : { identity: ['project', node.id], reference: config.owner + ' · Project ' + config.projectNumber,
        title: node.content.title, status, url: base };
  });
  return { rows, next: items.pageInfo.hasNextPage ? items.pageInfo.endCursor : null, partial: rows.length < items.nodes.length };
}

async function jira(fetcher, auth, config, cursor) {
  const base = 'https://' + config.site;
  const result = await request(fetcher, base + '/rest/api/3/search/jql', auth,
    { jql: 'project = "' + config.projectKey + '" ORDER BY updated DESC', fields: ['summary', 'status'],
      maxResults: pageSize, ...(cursor && { nextPageToken: cursor }) });
  if (result.isLast === false && !result.nextPageToken) throw new Error('Missing Jira cursor');
  return { rows: result.issues.map(issue => {
    if (!/^\d+$/.test(issue.id) || !/^[A-Z0-9_]+-\d+$/.test(issue.key)) throw new Error('Invalid Jira issue');
    return { identity: ['jira', config.site, issue.id], title: issue.fields.summary, reference: issue.key,
      status: issue.fields.status.name, fallback: issue.fields.status.statusCategory?.name, url: base + '/browse/' + issue.key };
  }), next: result.nextPageToken };
}

export async function scan(domain, config, scope, { fetch: fetcher = globalThis.fetch } = {}) {
  const token = config.tokenEnv && process.env[config.tokenEnv];
  const auth = config.provider === 'jira'
    ? 'Basic ' + Buffer.from(process.env[config.emailEnv] + ':' + token).toString('base64')
    : token && 'Bearer ' + token;
  const rows = new Map();
  let next, partial = false;
  for (let page = 1; page <= 4; page++) {
    const result = domain.mode === 'demo' ? { rows: demoIssues(domain).map(item => ({ ...githubItem(scope.repository, item), status: 'Open', url: null })) }
      : config.provider === 'markdown' ? await markdown(domain, scope)
        : config.provider === 'github-issues' ? await issues(fetcher, auth, scope, page)
          : config.provider === 'github-projects' ? await project(fetcher, auth, config, next)
            : await jira(fetcher, auth, config, next);
    for (const item of result.rows) {
      const row = card(config, item.identity, item.reference, item.title, item.status, item.url, item.fallback);
      rows.set(row.key, row);
    }
    partial ||= Boolean(result.partial);
    next = result.next;
    if (!next) break;
  }
  return { rows: [...rows.values()], partial: partial || Boolean(next) };
}
