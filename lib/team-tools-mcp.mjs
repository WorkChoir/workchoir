// Outbound requests use a trusted installation file. No request parameter, Agent
// output or MCP response selects a destination, credential, tool or argument.
import { connector, providerEvidence } from './evidence-providers.mjs';
import { AppError } from './store.mjs';

const versions = ['2025-11-25', '2025-06-18', '2025-03-26'];
const fail = () => { throw new Error('Invalid tool response.'); };
const hostname = name => typeof name === 'string' && name.length < 254 &&
  /^(?:[a-z0-9][a-z0-9-]{0,62}\.)+[a-z]{2,63}$/.test(name) && !name.endsWith('.localhost');
const label = value => typeof value === 'string' && value.trim() && value.length <= 100 && !/\p{Cc}/u.test(value);
const identifier = value => typeof value === 'string' && /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,99}$/.test(value);
function validate(ok) {
  if (!ok) throw new AppError(400, 'invalid_connection', 'Check the host tool connections, scopes, read operations and token variable names.');
}
export function catalog(connections) {
  validate(Array.isArray(connections) && connections.length <= 100);
  const seen = new Set();
  return connections.flatMap(config => {
    validate(identifier(config?.id) && !seen.has(config.id) && label(config.name) && label(config.domainId) &&
      typeof config.tokenEnv === 'string' && /^[A-Z][A-Z0-9_]{0,99}$/.test(config.tokenEnv));
    seen.add(config.id);
    const { id, domainId, name, tokenEnv, kind } = config;
    const common = { kind, domainId, name, tokenEnv };
    const scoped = connector(config, common, validate);
    if (scoped) return [scoped];
    if (kind === 'vercel') {
      const { projectId, teamId, productionHost } = config;
      validate(identifier(projectId) && projectId.startsWith('prj_') && identifier(teamId) && teamId.startsWith('team_') && hostname(productionHost));
      return [{ ...common, id: id + ':production', projectId, teamId, target: productionHost, title: 'Vercel production deployment', roles: ['developer'] }];
    }
    const { endpoint, reads, roles = ['developer'] } = config;
    validate(kind === 'mcp' && typeof endpoint === 'string' && URL.canParse(endpoint) && endpoint.length < 512);
    const url = new URL(endpoint);
    validate(url.protocol === 'https:' && hostname(url.hostname) && !url.search && !url.hash && !url.username && !url.password &&
      Array.isArray(roles) && roles.length && roles.every(identifier) && Array.isArray(reads) && reads.length && reads.length <= 24);
    const methods = new Set();
    return reads.map(read => {
      validate(identifier(read?.name) && !methods.has(read.name) && label(read.title) &&
        Array.isArray(read.fields) && read.fields.length && read.fields.length <= 10 && read.fields.every(identifier) &&
        read.arguments && typeof read.arguments === 'object' && !Array.isArray(read.arguments) && JSON.stringify(read.arguments).length <= 4096);
      methods.add(read.name);
      return { ...common, id: id + ':' + read.name, endpoint: url.href, target: url.host, roles, title: read.title,
        method: read.name, args: read.arguments, fields: read.fields };
    });
  });
}

// Bound decoded bytes as well as time. End an event stream at the matching
// response, ignoring progress notifications and prompts from remote servers.
async function receive(response, id) {
  if (!response.ok || !response.body) fail();
  const stream = id && response.headers.get('content-type')?.startsWith('text/event-stream');
  let body = '', bytes = 0;
  const decoder = new TextDecoder();
  for await (const chunk of response.body) {
    if ((bytes += chunk.length) > 1024 * 1024) fail();
    body += decoder.decode(chunk, { stream: true });
    if (stream) {
      const events = body.split(/\r?\n\r?\n/);
      body = events.pop();
      for (const event of events) {
        const data = event.split(/\r?\n/).filter(s => s.startsWith('data:')).map(s => s.slice(5)).join('\n');
        if (data) {
          const message = JSON.parse(data);
          if (message.id === id) return message;
        }
      }
    }
  }
  if (stream) fail();
  return JSON.parse(body + decoder.decode());
}

async function vercel(tool, request) {
  const { target, teamId, projectId } = tool;
  const matchesTeam = item => [item.teamId, item.team?.id].every(id => id === undefined || id === teamId);
  const alias = await receive(await request('https://api.vercel.com/v4/aliases/' + target + '?' + new URLSearchParams({ teamId, projectId })));
  if (!matchesTeam(alias) || alias.alias !== target || alias.projectId !== projectId || !identifier(alias.deploymentId) || !alias.deploymentId.startsWith('dpl_')) fail();
  const deployment = await receive(await request('https://api.vercel.com/v13/deployments/' + alias.deploymentId +
    '?' + new URLSearchParams({ teamId, withGitRepoInfo: 'true' })));
  if (!matchesTeam(deployment) || deployment.id !== alias.deploymentId || (deployment.projectId !== undefined && deployment.projectId !== projectId) || !identifier(deployment.readyState)) fail();
  const sha = deployment.gitSource?.sha || deployment.meta?.githubCommitSha || deployment.meta?.gitlabCommitSha || deployment.meta?.bitbucketCommitSha;
  return { productionUrl: 'https://' + target, deploymentId: alias.deploymentId, status: deployment.readyState,
    revision: typeof sha === 'string' && /^[a-f0-9]{7,64}$/i.test(sha) ? sha : 'Unknown' };
}

async function remote(tool, request, token) {
  const headers = { Accept: 'application/json, text/event-stream', 'Content-Type': 'application/json' };
  let index = 0;
  async function rpc(method, params, notify = false) {
    const id = notify ? undefined : ++index;
    const response = await request(tool.endpoint, { method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }) });
    if (notify) {
      await response.body?.cancel();
      if (response.status !== 202) fail();
      return;
    }
    const message = await receive(response, id);
    if (message.jsonrpc !== '2.0' || message.id !== id || !message.result || message.error) fail();
    if (method === 'initialize') {
      const session = response.headers.get('mcp-session-id');
      if (session) {
        if (!/^[\x21-\x7e]{1,256}$/.test(session)) fail();
        headers['MCP-Session-Id'] = session;
      }
    }
    return message.result;
  }
  try {
    const init = await rpc('initialize', { protocolVersion: versions[0], capabilities: {}, clientInfo: { name: 'WorkChoir', version: '1' } });
    if (!versions.includes(init.protocolVersion) || !init.capabilities?.tools) fail();
    headers['MCP-Protocol-Version'] = init.protocolVersion;
    await rpc('notifications/initialized', {}, true);
    let cursor;
    for (let page = 0; page < 8; page++) {
      const result = await rpc('tools/list', { cursor });
      const descriptor = result.tools.find(item => item.name === tool.method);
      if (descriptor) {
        if (descriptor.annotations?.readOnlyHint !== true) fail();
        const result = await rpc('tools/call', { name: tool.method, arguments: tool.args });
        if (result.isError) fail();
        const content = result.structuredContent ?? JSON.parse(result.content.find(item => item.type === 'text').text);
        const fields = tool.fields.filter(key => Object.hasOwn(content, key) && ['string', 'number', 'boolean'].includes(typeof content[key]));
        if (!fields.length || fields.some(key => String(content[key]).includes(token))) fail();
        return Object.fromEntries(fields.map(key => [key, String(content[key]).replace(/\p{Cc}/gu, ' ').slice(0, 200)]));
      }
      cursor = result.nextCursor;
      if (!cursor) break;
    }
    fail();
  } finally {
    if (headers['MCP-Session-Id']) {
      // Only terminate the transport session. Never follow a server-supplied URL.
      try { await (await request(tool.endpoint, { method: 'DELETE', headers })).body?.cancel(); } catch { /* The session can expire remotely. */ }
    }
  }
}

export async function readTool(tool, fetch, check) {
  const token = process.env[tool.tokenEnv];
  const signal = AbortSignal.timeout(15_000);
  const request = (url, options) => {
    check();
    if (!token || process.env[tool.tokenEnv] !== token) fail();
    return fetch(url, { ...options, signal, redirect: 'error', headers: { ...options?.headers, Authorization: 'Bearer ' + token } });
  };
  try {
    const values = await (tool.kind === 'vercel' ? vercel(tool, request) :
      tool.kind === 'mcp' ? remote(tool, request, token) :
        providerEvidence(tool, async (url, options) => {
          const data = await receive(await request(url, options));
          if (JSON.stringify(data).includes(token)) fail();
          return data;
        }));
    if (JSON.stringify(values).includes(token)) fail();
    return values;
  } catch {
    // Network diagnostics and upstream errors can contain credentials.
    throw new AppError(502, 'tool_read', 'Could not verify this tool read. Check access, host credentials and the configured scope, then retry.');
  }
}
