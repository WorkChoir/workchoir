const lanes = { future: 'Future', progress: 'In progress', waiting: 'Waiting or review', done: 'Done' };
const providers = { markdown: 'Markdown', 'github-issues': 'GitHub Issues', 'github-projects': 'GitHub Projects', jira: 'Jira Cloud' };
const cadence = minutes => minutes ? 'Every ' + minutes + ' minutes' : 'Manual only';
const target = source => ({ sourceId: source.id, expectedRevision: source.revision });
const partial = 'Partial results. The list is limited to 40 Markdown files or four pages of 25 remote items. Some records may be unreadable.';

export function syncSources(c, previous) {
  const { el, text, field, select, control, backlog, domain } = c;
  const choices = backlog.available.filter(item => !previous || previous.settings.connectionId === item.id);
  if (!choices.length) {
    c.setupShell('Sync sources', 'Add a connection in Organization and allow this Domain.').content
      .append(text('You can also configure a Git repository to sync its committed Markdown tickets.'));
    return;
  }
  const source = select(choices.map(item => [item.id, providers[item.provider] + ' · ' + item.name]), previous?.settings.connectionId);
  const fields = el('div', { class: 'hub-form' });
  const settings = el('div', { class: 'hub-form' }, field('Connection', source), fields);
  const result = el('div', { 'aria-live': 'polite', tabindex: '-1' });
  let read, preview;
  function draw() {
    const item = choices.find(entry => entry.id === source.value);
    const repos = c.repositoryList.filter(repo => item.provider === 'markdown' || domain.mode === 'demo' ||
      (repo.githubRepository && (!item.repository || item.repository.toLowerCase() === repo.githubRepository.toLowerCase())));
    const withRepo = ['markdown', 'github-issues'].includes(item.provider);
    const repository = select(repos, previous?.settings.repositoryBindingId, { required: true });
    const markdown = item.provider === 'markdown';
    const path = control('text', previous?.settings.folder || item.folder || 'tickets', { required: true, maxlength: 160 });
    const label = control('text', previous?.settings.label || '', { maxlength: 80 });
    const initial = previous?.intervalMinutes ?? item.intervalMinutes;
    const schedule = select([['0', 'Manual only'], ...[...new Set([15, 60, 360, 1440, 10080, initial])].filter(Boolean)
      .sort((a, b) => a - b).map(minutes => [String(minutes), cadence(minutes)])], String(initial));
    if (previous) for (const input of [source, repository, path, label]) input.disabled = true;
    const available = item.ready && (!withRepo || repos.length);
    fields.replaceChildren(...[
      domain.mode === 'demo' && text('This example uses sample issues. No external service will be contacted.'),
      item.target && text(item.target),
      !item.ready && text('The host must connect the account before this source can be read.'),
      withRepo && (repos.length ? field('Repository', repository) : text('No enabled repository matches this connection.')),
      markdown && field('Ticket folder', path, 'Read committed Markdown files from Git HEAD. One file per ticket.'),
      item.provider === 'github-issues' && domain.mode !== 'demo' && field('Label filter (optional)', label),
      field('Refresh', schedule, 'Scheduled checks only run while the WorkChoir server is online.')
    ].filter(Boolean));
    read = () => {
      if (!available) throw new Error('Choose a connected source and an enabled repository when required.');
      return { connectionId: source.value, intervalMinutes: Number(schedule.value),
        ...(withRepo && { repositoryBindingId: repository.value }), ...(markdown && { folder: path.value.trim() }),
        ...(item.provider === 'github-issues' && { label: label.value.trim() }) };
    };
  }
  draw();
  source.onchange = draw;
  const content = c.form('Sync sources', 'Preview read-only data for ' + domain.name + '. You choose which tickets become local ideas. No tickets will be updated.',
    [settings, result], 'Preview tickets', async send => {
      if (preview) {
        await send('planning', 'sync-confirm', { previewId: preview.previewId });
        c.toast('Source connected. Your ideas and Cases are unchanged.');
        return;
      }
      preview = await send('planning', 'sync-preview', read());
      settings.hidden = true;
      const submit = content.querySelector('[type=submit]');
      submit.textContent = 'Confirm sync';
      result.replaceChildren(el('div', { class: 'sync-preview' },
        el('strong', {}, source.selectedOptions[0].textContent + ' · ' + cadence(preview.intervalMinutes)),
        text(preview.rows.length + ' matching tickets. These columns reflect this source alone.'),
        preview.partial && text(partial), el('ol', {}, preview.rows.map(item => el('li', {}, item.title,
          text(item.reference + ' · ' + item.status + ' → ' + lanes[item.lane])))),
        c.actions('Edit source', () => {
          preview = null;
          settings.hidden = false;
          result.replaceChildren();
          submit.textContent = 'Preview tickets';
          fields.querySelector(':enabled')?.focus();
        })));
      result.focus();
      return true;
    });
}

export function connections(c) {
  const { el, row, text, actions, backlog } = c;
  if (!backlog.sources.length) return null;
  return el('div', { class: 'source-strip' }, backlog.sources.map(source => {
    const { settings } = source;
    const repo = c.repositoryList.find(r => r.id === settings.repositoryBindingId);
    const name = [source.name, repo?.name, settings.folder, settings.label].filter(Boolean).join(' · ');
    const refresh = async action => {
      const result = await c.post('planning', action, target(source));
      await c.load();
      if (result.error) c.toast(result.error, true);
    };
    return el('section', { class: 'panel sync-source', 'aria-label': name },
      el('div', {}, el('strong', {}, name), text(cadence(source.intervalMinutes) + ' · Last synced ' + c.date(source.lastSync)),
        source.nextSync && text('Next check ' + c.date(source.nextSync)),
        source.partial && text(partial), source.error && el('p', { class: 'sync-warning' }, 'Showing earlier data. ' + source.error)),
      row(actions('Sync now', () => refresh('sync-refresh')),
        actions('Change schedule', () => syncSources(c, source)),
        source.intervalMinutes > 0 && actions('Pause sync', () => refresh('sync-pause')),
        actions('Disconnect', () => c.form('Disconnect ' + name + '?',
          'Remove the mirrored tickets and stop refreshes. Your local ideas, Cases and their evidence will remain.', [],
          'Disconnect source', send => send('planning', 'sync-disconnect', target(source))))));
  }));
}

// Join authorized observations to the server's placement without repeating
// status, source precedence or Case decisions in the browser.
export function backlogCards({ cards, sources }) {
  const rows = new Map(sources.map(source => [source.id,
    new Map(source.rows.map(item => [item.key, { ...item, source }]))]));
  return cards.map(card => ({
    ...card, tickets: card.tickets.map(ticket => ({
      ...ticket, display: rows.get(ticket.displaySourceId).get(ticket.key),
      items: ticket.sourceIds.map(id => rows.get(id).get(ticket.key)),
    })),
  }));
}

export function externalBadges(c, card, list) {
  return [
    list && c.badge(lanes[card.lane]),
    card.incomplete && c.text('A linked ticket has no synced status.'),
    card.tickets.map(ticket => [
      ticket.disputed && c.el('strong', { class: 'sync-warning' }, 'Sources disagree'),
      ticket.items.map(item => c.row(c.badge(item.source.name), item.url ? c.link(item.url, item.reference) : c.text(item.reference),
        c.text(item.status), item.source.error && c.badge('stale'),
        item.lane !== card.lane && c.el('strong', { class: 'sync-warning' }, 'Source differs · ' + lanes[item.lane]))),
    ]),
  ];
}

function chooseEvidence(c, ticket, captureRevision) {
  const options = ticket.items.map(({ source, title, status }) => {
    const radio = c.control('radio', source.id, { name: 'source', required: true });
    const label = [source.name, source.settings.connectionId !== source.name && source.settings.connectionId,
      source.settings.label, status, source.error && 'stale', title].filter(Boolean).join(' · ');
    return { source, radio, label };
  });
  const choices = c.el('fieldset', {}, c.el('legend', {}, 'Source to capture'),
    options.map(option => c.check(option.label, option.radio)));
  c.form('Add as idea', 'Sources disagree about ' + ticket.reference +
    '. Choose which title and status to save as evidence. All sources will stay visible.', [choices], 'Save idea', send => {
    const choice = options.find(option => option.radio.checked);
    return send('planning', 'sync-link', { ...target(choice.source), key: ticket.key, captureRevision });
  });
}

export function externalCard(c, card, list) {
  const [ticket] = card.tickets;
  const input = { ...target(ticket.display.source), key: ticket.key };
  const existing = c.ideas.filter(idea => !['completed', 'dismissed'].includes(idea.status));
  function linkExisting() {
    const pick = c.select(existing);
    c.form('Link to idea', 'Show ' + ticket.reference + ' alongside a local idea without changing its priority or Case.',
      [c.field('Local idea', pick)], 'Link ticket', send => send('planning', 'sync-link', {
        ...input, ideaId: pick.value, ideaRevision: existing.find(i => i.id === pick.value).revision,
      }));
  }
  return c.el('article', { class: 'panel idea-row external-work' },
    c.el('div', { class: 'idea-copy' }, c.row(c.badge('External only')),
      c.el('h3', {}, ticket.display.title), externalBadges(c, card, list)),
    c.row(c.actions('Add as idea', async () => {
      if (ticket.disputed) return chooseEvidence(c, ticket, card.captureRevision);
      await c.post('planning', 'sync-link', { ...input, captureRevision: card.captureRevision });
      await c.load();
      c.toast('Added to the backlog. Select a lifecycle when ready.');
    }), existing.length > 0 && c.actions('Link to idea', linkExisting)));
}

export function renderBoard(c, items) {
  return c.el('div', { class: 'backlog-board' }, Object.entries(lanes).map(([id, name]) => {
    const cards = items.filter(item => item.lane === id);
    return c.el('section', { class: 'backlog-lane', 'data-column': id, 'aria-label': name },
      c.el('h2', {}, name, c.el('span', {}, String(cards.length))), cards.map(item => item.node));
  }));
}
