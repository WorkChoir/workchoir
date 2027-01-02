// An in-memory Cookout board for tests. It follows the documented 0.37 rules
// WorkChoir relies on: seen checks, closing, paging and missing threads.
export function fakeBoard({ owner = 'ada', channels = ['launch'] } = {}) {
  const board = { version: '0.37.0', me: { kind: 'agent', name: 'workchoir', owner }, person: { kind: 'human', name: owner },
    channels: new Set(channels), messages: [], calls: [], fail: null, next: 1 };
  const refuse = (status, code) => Response.json({ error: { code, message: 'Board text that must not reach the owner.' } }, { status });
  const replies = id => board.messages.filter(m => m.replyTo === id);
  board.add = ({ author = { name: owner }, ...message }) => {
    const saved = { id: board.next++, author, createdAt: '2027-01-02T10:00:00.000Z', ...message };
    board.messages.push(saved);
    const parent = board.messages.find(m => m.id === message.replyTo);
    if (parent) parent.closed = Boolean(message.close);
    return saved;
  };
  board.threads = () => board.messages.filter(m => !m.replyTo);
  board.replies = replies;
  board.fetch = async (url, options) => {
    const { pathname, searchParams } = new URL(url);
    const call = { method: options.method, path: pathname, body: options.body && JSON.parse(options.body), options };
    board.calls.push(call);
    const failure = board.fail?.(call);
    if (failure === 'before') throw new TypeError('fetch failed with secret detail');
    if (failure instanceof Response) return failure;
    const respond = () => {
      if (pathname === '/v1/health') return Response.json({ status: 'ok', version: board.version });
      if (pathname === '/v1/whoami') return Response.json({ identity: board.me });
      if (pathname.startsWith('/v1/identities/')) return board.person ? Response.json({ identity: board.person }) : refuse(404, 'identity_not_found');
      const channel = /^\/v1\/channels\/([^/]+)(\/messages)?$/.exec(pathname);
      if (channel) {
        if (!board.channels.has(channel[1])) return refuse(404, 'channel_not_found');
        if (!channel[2]) return Response.json({ channel: { name: channel[1] } });
        const all = board.threads().filter(m => m.channel === channel[1]).reverse();
        const start = Number(searchParams.get('cursor') ?? 0), end = start + Number(searchParams.get('limit'));
        return Response.json({ messages: all.slice(start, end).reverse(), hasMore: end < all.length, cursor: end < all.length ? String(end) : null });
      }
      const thread = /^\/v1\/messages\/(\d+)\/thread$/.exec(pathname);
      if (thread) {
        const parent = board.messages.find(m => m.id === Number(thread[1]));
        return parent ? Response.json({ parent, replies: replies(parent.id) }) : refuse(404, 'message_not_found');
      }
      if (pathname === '/v1/messages' && options.method === 'POST') {
        const { replyTo, seen, close } = call.body;
        if (replyTo && replies(replyTo).some(m => m.author.name !== board.me.name && m.id > (seen ?? replyTo))) return refuse(409, 'thread_moved');
        if (close && !replyTo) return refuse(400, 'invalid_request');
        return Response.json({ message: board.add({ author: { name: board.me.name, owner: board.me.owner }, ...call.body }) }, { status: 201 });
      }
      return refuse(404, 'not_found');
    };
    const response = respond();
    if (failure === 'after') throw new TypeError('connection lost');
    return response;
  };
  return board;
}
