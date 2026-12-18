import { AppError, digest } from './store.mjs';
import { demoIssues } from './catalog.mjs';
import { runProcess, processEnv } from './executor.mjs';

// Paths and repository identities are resolved only from the host configuration.
async function github(project, number, suffix, body) {
  const argv = ['api', '--hostname', 'github.com', '--method', body ? 'POST' : 'GET',
    'repos/' + project.githubRepository + '/issues/' + number + suffix];
  if (body) argv.push('--input', '-');
  const env = processEnv(Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR']
    .filter(key => process.env[key]).map(key => [key, process.env[key]])));
  try {
    const response = await runProcess('gh', argv, { timeout: 20_000, env, input: body && JSON.stringify({ body }) });
    if (response.code === 0) return JSON.parse(response.stdout);
  } catch { /* Do not expose GitHub errors or credential metadata. */ }
  throw new AppError(502, 'ticket_unavailable', 'Check the GitHub binding, ticket number and gh access.');
}
const adapter = {
  async read(project, number) {
    if (project.mode === 'demo') {
      const fixture = demoIssues(project).find(issue => issue.number === number);
      if (!fixture) throw new AppError(404, 'ticket_missing', 'Choose sample issue 1 or 2.');
      return { ...fixture, state: 'open', updated_at: fixture.updatedAt, comments: [] };
    }
    const ticket = await github(project, number, '');
    const comments = ticket.comments ? await github(project, number, '/comments?per_page=50') : [];
    return { ...ticket, comments, truncated: ticket.comments > comments.length };
  },
  send: (project, number, text) => github(project, number, '/comments', text)
};
const fail = (status, message) => { throw new AppError(status, 'ticket_command', message); };
export class TicketService {
  constructor({ store, domains, adapter: transport = adapter }) { Object.assign(this, { store, domains, transport }); }
  project(domainId, ticket) {
    if (this.domains.get(domainId).enabled === false) fail(403, 'Ticket access is disabled for this Domain.');
    if (typeof ticket.repositoryBindingId !== 'string' || !ticket.repositoryBindingId ||
      !/^[1-9]\d{0,9}$/.test(String(ticket.externalId))) fail(400, 'Select a repository and a positive issue or PR number.');
    const project = this.domains.repository(domainId, ticket.repositoryBindingId);
    if (!project.enabled || (project.mode !== 'demo' && !project.githubRepository)) fail(422, 'GitHub is unavailable for this repository.');
    return project;
  }
  async read(domainId, ticket) {
    const project = this.project(domainId, ticket);
    const number = Number(ticket.externalId);
    const item = await this.transport.read(project, number);
    if (item?.number !== number || !item.updated_at || !item.title || !Array.isArray(item.comments)) fail(502, 'The ticket response is incomplete.');
    const comments = item.comments.slice(0, 50).map(c => ({ id: c.id, body: String(c.body ?? '').slice(0, 6000), updatedAt: c.updated_at }));
    const repo = project.githubRepository;
    return { source: 'github', repositoryBindingId: project.repositoryBindingId, externalId: String(number),
      title: String(item.title).slice(0, 240), body: String(item.body ?? '').slice(0, 20000), state: item.state,
      kind: item.pull_request ? 'pr' : 'issue', revision: digest([repo, item.id, item.updated_at, item.state, item.title, item.body, comments]),
      url: repo ? 'https://github.com/' + repo + '/issues/' + number : null,
      comments, updatedAt: item.updated_at, truncated: Boolean(item.truncated || item.comments.length > 50) };
  }
  snapshot(domainId) {
    return { replies: this.store.list('ticketReplies').filter(r => r.domainId === domainId).filter(r => {
      try { return this.project(domainId, r).githubRepository === r.repository; } catch { return false; }
    }) };
  }
  async execute(domainId, action, input, key) {
    if (action === 'preview') {
      const { repositoryBindingId, externalId } = input;
      const text = typeof input.text === 'string' && input.text.trim();
      if (!text || text.length > 4000) fail(400, 'Write a reply of 1–4000 characters.');
      const project = this.project(domainId, input);
      const ticket = await this.read(domainId, input);
      if (ticket.truncated) fail(409, 'Review the complete thread in GitHub before replying.');
      const intent = { domainId, repositoryBindingId, repository: project.githubRepository, externalId: String(externalId),
        text, title: ticket.title, targetRevision: ticket.revision };
      const { result } = this.store.command('reply:' + key, { domainId, input }, () => {
        const hash = digest(intent);
        const existing = this.store.list('ticketReplies').find(r => r.digest === hash);
        return (existing ?? this.store.create('ticketReplies', { ...intent, digest: hash, status: 'pending' })).id;
      });
      const reply = this.snapshot(domainId).replies.find(r => r.id === result);
      if (!reply) fail(409, 'The destination changed. Review the current ticket.');
      return { reply };
    }
    if (action !== 'approve') fail(404, 'Unknown ticket action.');
    const reply = this.store.get('ticketReplies', input.replyId);
    if (reply.domainId !== domainId || reply.digest !== input.digest) fail(409, 'Review this reply and destination first.');
    const project = this.project(domainId, reply);
    if (reply.repository !== project.githubRepository) fail(409, 'The repository changed. Create a new draft.');
    if (reply.status !== 'pending') return { reply, duplicate: true };
    const demo = project.mode === 'demo';
    if (!demo && !project.allowTicketReplies) fail(403, 'Reply posting is disabled for this repository.');
    const ticket = await this.read(domainId, reply);
    if (ticket.revision !== reply.targetRevision || ticket.truncated) fail(409, 'The conversation changed. Refresh and prepare a new reply.');
    const intent = this.store.put('ticketReplies', { ...reply, status: 'sending', authorizedAt: new Date().toISOString() }, input.expectedRevision);
    let status = 'simulated', commentId = null;
    if (!demo) {
      // A lost response cannot be retried safely. A crash leaves a sending receipt.
      try {
        const response = await this.transport.send(project, Number(reply.externalId), reply.text);
        if (!Number.isSafeInteger(response?.id)) throw new Error();
        commentId = response.id;
        status = 'sent';
      } catch { status = 'reconciliation_required'; }
    }
    return { reply: this.store.put('ticketReplies', { ...intent, status, commentId }, intent.revision) };
  }
}
