// Outbound requests to one Cookout board chosen by the host. WorkChoir never
// listens for the board, follows its redirects or repeats its error text.
import { AppError } from './store.mjs';

// Cookout ships breaking changes in minor versions. Add a version here only
// after running the checks in docs/cookout.md against a real board.
const supported = /^0\.37\.\d+$/;
export const supportedVersions = '0.37';
const names = { account: /^[a-z0-9-]{1,64}$/, channel: /^[a-z0-9-]{1,80}$/, domain: /^[a-z0-9-]{1,100}$/,
  id: /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,80}$/, env: /^[A-Z_][A-Z0-9_]{0,99}$/ };
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);
const maximumBytes = 4 * 1024 * 1024;
const pageSize = 50, searchPages = 8;

function valid(ok, message) { if (!ok) throw new AppError(400, 'invalid_connection', message); }

export function boardConnection(input = []) {
  valid(Array.isArray(input) && input.length <= 1, 'Configure at most one board connection.');
  const [config] = input;
  if (!config) return null;
  valid(config.kind === 'cookout' && names.id.test(config.id) && typeof config.name === 'string' && config.name.trim() && config.name.length <= 100,
    'Check the board connection kind, identifier and name.');
  valid(typeof config.url === 'string' && URL.canParse(config.url), 'Provide the address of the Cookout board.');
  const url = new URL(config.url);
  valid((url.protocol === 'https:' || (url.protocol === 'http:' && loopback.has(url.hostname))) &&
    url.pathname === '/' && !url.search && !url.hash && !url.username && !url.password,
  'Use an https board address without a path or credentials. Plain http works only for a board on this computer.');
  valid(names.env.test(config.tokenEnv), 'Use an environment variable name for the board key.');
  valid(names.account.test(config.owner), 'Name the Cookout account of the WorkChoir owner.');
  const { domains } = config;
  valid(domains && typeof domains === 'object' && !Array.isArray(domains) && Object.keys(domains).length &&
    Object.entries(domains).every(([id, channel]) => names.domain.test(id) && names.channel.test(channel)),
  'List a Cookout channel name for each Domain.');
  return { id: config.id, name: config.name.trim(), origin: url.origin, host: url.host, tokenEnv: config.tokenEnv,
    owner: config.owner, domains: { ...domains } };
}

// refused: the board answered and did nothing. Otherwise the outcome of a post
// is unknown, and the caller must look for it before trying again.
export class BoardError extends Error {
  constructor(message, { refused = false, code = '', status = 0 } = {}) {
    super(message);
    Object.assign(this, { refused, code, status });
  }
}

const unreachable = 'The board did not answer. WorkChoir will try again.';
const unreadable = 'The board sent an answer WorkChoir could not read.';
const refusals = {
  token_missing: 'The board did not accept the key. Check the key on the host.',
  token_unknown: 'The board did not accept the key. Check the key on the host.',
  token_revoked: 'The board key was revoked. Create a new key and update the host.',
  agent_key_expired: 'The board key expired. Create a new key and update the host.',
  rate_limited: 'The board asked WorkChoir to slow down.'
};

async function read(response) {
  if (!response.body) throw new BoardError(unreadable);
  const decoder = new TextDecoder();
  let bytes = 0, body = '';
  for await (const chunk of response.body) {
    if ((bytes += chunk.length) > maximumBytes) throw new BoardError(unreadable);
    body += decoder.decode(chunk, { stream: true });
  }
  return JSON.parse(body + decoder.decode());
}

const messageId = value => Number.isSafeInteger(value) && value > 0;
function message(value) {
  if (!messageId(value?.id) || typeof value.author?.name !== 'string' || typeof value.text !== 'string') throw new BoardError(unreadable);
  return { id: value.id, author: value.author.name, human: value.author.owner === undefined, text: value.text,
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : null, delivery: value.data?.workchoir?.delivery };
}

export class CookoutClient {
  constructor(config, { fetch = globalThis.fetch, signal, timeout = 15_000 } = {}) {
    Object.assign(this, { config, fetch, signal, timeout });
  }

  async request(path, { body, open = false } = {}) {
    const token = process.env[this.config.tokenEnv]?.trim();
    if (!open && !token) throw new BoardError('The board key is not set on the host.', { refused: true, code: 'no_key' });
    const limit = AbortSignal.timeout(this.timeout);
    let response, data;
    try {
      response = await this.fetch(this.config.origin + path, {
        method: body ? 'POST' : 'GET', redirect: 'error', signal: this.signal ? AbortSignal.any([this.signal, limit]) : limit,
        headers: { Accept: 'application/json', ...(!open && { Authorization: 'Bearer ' + token }), ...(body && { 'Content-Type': 'application/json' }) },
        body: body && JSON.stringify(body)
      });
      data = await read(response);
    } catch (error) {
      if (!response) throw new BoardError(unreachable);
      if (response.ok) throw error instanceof BoardError ? error : new BoardError(unreadable);
    }
    if (response.ok) return data;
    const code = typeof data?.error?.code === 'string' ? data.error.code : '';
    const { status } = response;
    if (status >= 400 && status < 500) {
      throw new BoardError(refusals[code] ?? (status === 401 ? refusals.token_unknown : 'The board refused the request.'), { refused: true, code, status });
    }
    throw new BoardError(unreachable, { code, status });
  }

  // Confirm the version, WorkChoir's own account and the owner's account
  // before reading or posting anything.
  async verify() {
    const { version } = await this.request('/v1/health', { open: true });
    if (typeof version !== 'string' || !supported.test(version)) {
      throw new BoardError('This WorkChoir supports Cookout ' + supportedVersions + '. The board runs ' +
        (typeof version === 'string' && /^[\w.+-]{1,40}$/.test(version) ? version : 'an unknown version') + '.', { refused: true, code: 'version' });
    }
    const { identity: me } = await this.request('/v1/whoami');
    const { owner } = this.config;
    if (me?.kind !== 'agent' || typeof me.name !== 'string') {
      throw new BoardError('The key belongs to a person. Create an agent for WorkChoir and use its key.', { refused: true, code: 'not_agent' });
    }
    if (me.owner !== owner) {
      throw new BoardError('The WorkChoir agent on the board does not belong to ' + owner + '.', { refused: true, code: 'owner_mismatch' });
    }
    const { identity: person } = await this.request('/v1/identities/' + owner);
    if (person?.name !== owner || person.kind !== 'human' || person.deactivated) {
      throw new BoardError('The board account ' + owner + ' is not an active person.', { refused: true, code: 'owner_mismatch' });
    }
    return { name: me.name, version };
  }

  async channel(name) {
    try {
      const { channel } = await this.request('/v1/channels/' + name);
      if (channel?.name !== name) throw new BoardError(unreadable);
    } catch (error) {
      if (error.status === 404) throw new BoardError('The board has no channel named ' + name + '. Create it there first.', { refused: true, code: 'no_channel' });
      throw error;
    }
  }

  async post({ channel, text, title, delivery, replyTo, seen, close }) {
    const data = await this.request('/v1/messages', { body: { channel, text, data: { workchoir: { delivery } },
      ...(title && { title }), ...(replyTo && { replyTo, seen }), ...(close && { close: true }) } });
    return message(data?.message).id;
  }

  async replies(id) {
    const data = await this.request('/v1/messages/' + id + '/thread');
    if (message(data?.parent).id !== id || !Array.isArray(data.replies)) throw new BoardError(unreadable);
    return data.replies.map(message).sort((a, b) => a.id - b.id);
  }

  // Look for a thread whose confirmation was lost. Pages run from the most
  // recent activity backwards, so a new thread is normally on the first one.
  async find(channel, author, delivery) {
    let cursor;
    for (let page = 0; page < searchPages; page++) {
      const query = new URLSearchParams({ limit: String(pageSize), ...(cursor && { cursor }) });
      const data = await this.request('/v1/channels/' + channel + '/messages?' + query);
      if (!Array.isArray(data?.messages)) throw new BoardError(unreadable);
      const found = data.messages.map(message).find(m => m.author === author && m.delivery === delivery);
      if (found) return found.id;
      if (!data.hasMore || typeof data.cursor !== 'string') return null;
      cursor = data.cursor;
    }
    return null;
  }
}
