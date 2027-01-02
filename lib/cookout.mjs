import { randomUUID } from 'node:crypto';
import { homedir } from 'node:os';
import { AppError, digest } from './store.mjs';
import { BoardError, CookoutClient, boardConnection } from './cookout-client.mjs';

const settings = 'boardDomains', threads = 'boardThreads', replies = 'boardReplies';
const minute = 60_000, followClosed = 7 * 24 * 60 * minute;
const longestTitle = 100, longestQuestion = 2000, longestReply = 4000;

const kinds = {
  design_review: ['Design ready', () => 'A design is ready for your review.'],
  review_ready: ['Review ready', () => 'A prepared change is ready for your review.'],
  outcome_review: ['Outcome check', () => 'The planned changes are merged. Check whether the result works.'],
  waiting_review: ['Review ready', () => 'A workflow result is ready for your review.'],
  waiting_answer: ['Question', agent => agent + ' has a question before it can continue.']
};
const closing = 'No longer waiting on you. This was handled in Home Lab.';

const cut = (value, limit) => {
  if (value.length <= limit) return value;
  let short = '';
  for (const character of value) {
    if (short.length + character.length >= limit) break;
    short += character;
  }
  return short + '…';
};

// Titles and questions come from people and models. Keep them from notifying
// anyone on the board, and drop paths that describe this computer.
function plain(value, localPaths) {
  let result = String(value);
  for (const path of localPaths) {
    const pattern = path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '(?![\\w.-])[^\\s"\'`<>),;]*';
    result = result.replace(new RegExp(pattern, 'g'), '[local path]');
  }
  return result.replace(/[^\P{Cc}\n]/gu, ' ').replaceAll('@', '@\u200b');
}

export function notice(item, { owner, domain, localPaths = [] }) {
  const line = value => plain(value, localPaths).replace(/\s+/g, ' ').trim();
  const [label, lead] = kinds[item.status];
  const agent = line(item.agent), asking = item.status === 'waiting_answer';
  const question = cut(plain(item.question, localPaths).trim(), longestQuestion);
  return {
    title: cut(label + ': ' + line(item.title), longestTitle),
    text: ['@' + owner + ' ' + lead(agent), 'Domain: ' + line(domain) + ' · Agent: ' + agent, question && '“' + question + '”',
      (asking ? 'Answer' : 'Decide') + ' in Home Lab on your computer. Replies here are saved as notes and ' +
        (asking ? 'don’t resume the work.' : 'don’t approve anything.')].filter(Boolean).join('\n')
  };
}

// Keeps one board thread for each item that waits on the owner. The board is a
// copy: nothing here can change, answer or approve work.
export class CookoutBoard {
  constructor({ store, domains, waiting, config, dataDir, fetch, now = Date.now }) {
    Object.assign(this, { store, domains, waiting, now });
    this.config = boardConnection(config);
    this.localPaths = [dataDir, homedir()].filter(path => path && path.length > 1);
    this.stop = new AbortController();
    this.client = this.config && new CookoutClient(this.config, { fetch, signal: this.stop.signal });
    this.issues = new Map();
    Object.assign(this, { failures: 0, nextCheck: 0, lastCheck: null, problem: null });
  }

  // The switch covers one destination. A different board, channel or owner
  // account in the host file needs a new confirmation.
  binding(channel) { return digest([this.config.origin, channel, this.config.owner]); }
  eligible() {
    return this.config ? this.domains.list().filter(d => d.enabled !== false && d.mode !== 'demo' && Object.hasOwn(this.config.domains, d.id)) : [];
  }
  state(domainId, saved = this.store.list(settings).find(s => s.id === domainId)) {
    if (!saved?.enabled) return 'off';
    return saved.binding === this.binding(this.config.domains[domainId]) ? 'on' : 'changed';
  }
  isOn(domainId) { return !this.closed && this.eligible().some(d => d.id === domainId) && this.state(domainId) === 'on'; }

  view() {
    if (!this.config) return { board: null, domains: [] };
    const saved = new Map(this.store.list(settings).map(s => [s.id, s]));
    const items = this.waiting();
    const { name, host, owner, tokenEnv } = this.config;
    return {
      board: { name, host, owner, ready: Boolean(process.env[tokenEnv]?.trim()), problem: this.problem,
        lastCheck: this.lastCheck, nextCheck: this.problem ? new Date(this.nextCheck).toISOString() : null },
      domains: this.eligible().map(d => {
        const channel = this.config.domains[d.id];
        return { id: d.id, name: d.name, channel, state: this.state(d.id, saved.get(d.id)), revision: saved.get(d.id)?.revision ?? 0,
          binding: this.binding(channel), waiting: items.filter(i => i.domainId === d.id).length, issue: this.issues.get(d.id) ?? null };
      })
    };
  }

  async command(input) {
    if (!this.config) throw new AppError(422, 'board_unconfigured', 'Add a board to the host connections file first.');
    if (input?.action === 'check') { await this.check(true); return this.view(); }
    const domain = this.eligible().find(d => d.id === input?.domainId);
    if (!domain || !['enable', 'pause'].includes(input.action)) throw new AppError(404, 'board_domain', 'This Domain is not listed for the board.');
    const channel = this.config.domains[domain.id];
    const unchanged = () => {
      const saved = this.store.list(settings).find(s => s.id === domain.id);
      if ((saved?.revision ?? 0) !== input.expectedRevision || input.binding !== this.binding(channel)) {
        throw new AppError(409, 'board_changed', 'This setting changed. Review the board and channel again.');
      }
      return saved;
    };
    unchanged();
    const enabled = input.action === 'enable';
    if (enabled) {
      // Show a wrong key, account or channel now, before anything is posted.
      try { await this.client.verify(); await this.client.channel(channel); }
      catch (error) { throw new AppError(502, 'board_unavailable', error instanceof BoardError ? error.message : 'The board could not be checked.'); }
    }
    const saved = unchanged();
    const data = { enabled, binding: input.binding };
    if (saved) this.store.put(settings, { ...data, id: domain.id }, saved.revision);
    else this.store.create(settings, data, domain.id);
    this.issues.delete(domain.id);
    if (enabled) await this.check(true);
    return this.view();
  }

  async check(force = false) {
    if (this.pending) {
      await this.pending;
      if (!force) return;
    }
    if (this.closed || !this.config || (!force && this.now() < this.nextCheck)) return;
    const active = this.eligible().filter(d => this.isOn(d.id));
    if (!active.length) { Object.assign(this, { failures: 0, problem: null }); return; }
    this.pending ??= this.run(active).finally(() => { this.pending = null; });
    await this.pending;
  }

  async run(active) {
    try {
      const me = await this.client.verify();
      const items = new Map(this.waiting().map(item => [item.key, item]));
      for (const domain of active) {
        const channel = this.config.domains[domain.id];
        try {
          await this.client.channel(channel);
          await this.sync(domain, channel, me, items);
          this.issues.delete(domain.id);
        } catch (error) {
          // A refusal affects this Domain. An outage affects all of them.
          if (!error.refused || [401, 429].includes(error.status)) throw error;
          this.issues.set(domain.id, error.message);
        }
      }
      Object.assign(this, { failures: 0, problem: null, lastCheck: new Date(this.now()).toISOString(), nextCheck: 0 });
    } catch (error) {
      if (this.closed) return;
      this.failures++;
      this.problem = error instanceof BoardError ? error.message : 'The board check failed. Inspect the local journal.';
      this.nextCheck = this.now() + Math.min(15, 2 ** (this.failures - 1)) * minute;
    }
  }

  async sync(domain, channel, me, items) {
    const destination = this.binding(channel);
    const saved = new Map(this.store.list(threads).filter(t => t.destination === destination && t.domainId === domain.id).map(t => [t.key, t]));
    const waiting = [...items.values()].filter(item => item.domainId === domain.id);
    const keys = new Set([...saved.keys(), ...waiting.map(item => item.key)]);
    let refusal;
    for (const key of keys) {
      if (!this.isOn(domain.id)) return;
      try { await this.follow({ domain, channel, destination, me, key, item: items.get(key), thread: saved.get(key) }); }
      catch (error) {
        // One refused thread must not hold back the others.
        if (!error.refused || [401, 429].includes(error.status)) throw error;
        refusal ??= error;
      }
    }
    if (refusal) throw refusal;
  }

  async follow({ domain, channel, destination, me, key, item, thread }) {
    if (thread?.gone || (!thread && !item)) return;
    const save = patch => { thread = this.store.put(threads, { ...patch, id: thread.id }, thread.revision); };
    const posted = (id, sent) => ({ lastMessage: id, signature: sent.signature, open: !sent.close, pending: null,
      closedAt: sent.close ? new Date(this.now()).toISOString() : null });
    thread ??= this.store.create(threads, { destination, domainId: domain.id, channel, key, kind: item.kind, subjectId: item.id,
      messageId: null, lastMessage: 0, signature: null, open: false, closedAt: null, pending: null }, digest([destination, key]));

    if (!thread.messageId && thread.pending) {
      const found = await this.client.find(channel, me.name, thread.pending.delivery);
      save(found ? { messageId: found, ...posted(found, thread.pending) } : { pending: null });
    }
    const behind = () => item ? !thread.open || thread.signature !== item.signature : thread.open;
    if (thread.messageId) {
      const followed = thread.open || thread.pending || this.now() - Date.parse(thread.closedAt) < followClosed;
      if (!followed && !behind()) return;
      let messages;
      try { messages = await this.client.replies(thread.messageId); }
      catch (error) {
        // Someone removed the thread. Posting it again would overrule them.
        if (error.status === 404) { save({ gone: true, open: false, pending: null }); return; }
        throw error;
      }
      if (!this.isOn(domain.id)) return;
      this.store.transaction(() => {
        for (const m of messages) {
          if (m.author === me.name && thread.pending && m.delivery === thread.pending.delivery) save(posted(m.id, thread.pending));
          else if (m.id > thread.lastMessage) {
            if (m.author === this.config.owner && m.human && m.text.trim()) this.keep(thread, m);
            save({ lastMessage: m.id });
          }
        }
        if (thread.pending) save({ pending: null });
      });
    }
    if (!behind() || !this.isOn(domain.id)) return;

    // Record the attempt first. If the answer is lost, the next check looks
    // for this delivery ID before posting again.
    const sent = { delivery: randomUUID(), signature: item?.signature ?? thread.signature, close: !item };
    save({ pending: sent });
    const { title, text } = item ? notice(item, { owner: this.config.owner, domain: domain.name, localPaths: this.localPaths }) : { text: closing };
    try {
      const id = await this.client.post({ channel, text, delivery: sent.delivery,
        ...(thread.messageId ? { replyTo: thread.messageId, seen: Math.max(thread.lastMessage, thread.messageId), close: sent.close } : { title }) });
      save({ ...(!thread.messageId && { messageId: id }), ...posted(id, sent) });
    } catch (error) {
      if (!error.refused) throw error;
      // Someone replied first. The next check reads that reply, then posts.
      save({ pending: null, ...(error.code === 'thread_deleted' && { gone: true, open: false }) });
      if (!['thread_moved', 'thread_deleted'].includes(error.code)) throw error;
    }
  }

  keep(thread, m) {
    const id = digest([thread.id, m.id]);
    if (this.store.list(replies).some(r => r.id === id)) return;
    const text = m.text.trim();
    this.store.create(replies, { domainId: thread.domainId, key: thread.key, signature: thread.signature, messageId: m.id,
      text: text.slice(0, longestReply), shortened: text.length > longestReply, postedAt: m.createdAt }, id);
  }

  // Owner view only. Never pass these notes into an Agent prompt.
  notes() {
    const byKey = new Map();
    for (const { id, key, signature, text, shortened, postedAt } of this.store.list(replies)) {
      if (!byKey.has(key)) byKey.set(key, []);
      byKey.get(key).push({ id, signature, text, shortened, postedAt });
    }
    return (key, currentItem) => {
      const saved = byKey.get(key);
      if (!saved) return;
      const current = currentItem()?.signature;
      return saved.map(({ signature, ...note }) => ({ ...note, earlier: signature !== current }));
    };
  }

  async close() {
    this.closed = true;
    this.stop.abort();
    await this.pending;
  }
}
