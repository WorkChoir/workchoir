// Settings for the board connection, and the owner's replies from it.
// Replies are notes. Using one fills in a field and never submits it.
export function repliesPanel(record, { el, button }, use) {
  if (!record.boardReplies?.length) return null;
  return el('section', { class: 'panel delivery-section board-replies', 'aria-label': 'Your replies on Cookout' },
    el('h2', {}, 'Your replies on Cookout'),
    el('p', { class: 'field-hint' }, 'Saved as notes. They have not approved, answered or started anything.'),
    record.boardReplies.map(reply => el('div', { class: 'board-reply' },
      el('blockquote', {}, reply.text),
      el('p', { class: 'field-hint' }, [
        reply.postedAt && 'Posted ' + new Date(reply.postedAt).toLocaleString(),
        reply.earlier && (record.needsOwner ? 'About an earlier version' : 'This item is no longer waiting on you'),
        reply.shortened && 'Shortened. The full reply is on Cookout'
      ].filter(Boolean).join(' · ')),
      use && button('Use this reply', () => use(reply.text), 'secondary compact'))));
}

export function boardSection(ui) {
  const { el, button, sectionTitle, api, errorPanel, tag, setupShell, toast } = ui;
  const body = el('div', { class: 'panel org-list' }, el('p', { role: 'status' }, 'Reading the board connection…'));
  const change = (domain, action) => api('/api/board', { method: 'POST', body: JSON.stringify({
    action, domainId: domain.id, expectedRevision: domain.revision, binding: domain.binding }) });

  function confirm(domain, board) {
    const { dialog, content } = setupShell('Post ' + domain.name + ' to Cookout', 'Check where these posts go and what they share.');
    const issue = el('div', { role: 'alert' });
    const start = button('Switch on posting', async () => {
      start.disabled = true;
      try { draw(await change(domain, 'enable')); dialog.close(); toast(domain.name + ' now posts to #' + domain.channel + '.'); }
      catch (error) { issue.replaceChildren(errorPanel(error)); start.disabled = false; }
    }, 'primary');
    content.append(el('div', { class: 'board-confirm' },
      el('p', {}, el('strong', {}, '#' + domain.channel), ' on ', el('strong', {}, board.host), ', mentioning ', el('strong', {}, '@' + board.owner)),
      el('p', {}, 'Everyone on the board can read these posts. Deleting a post later only hides it.'),
      el('ul', { class: 'board-shared' },
        el('li', {}, 'Shared: the kind of decision, the Domain and Agent names, the title and any question from a worker.'),
        el('li', {}, 'Not shared: summaries, code, evidence, files and conversations.'),
        el('li', {}, 'Titles and questions are free text. Check that this Domain keeps private details out of them.')),
      el('p', {}, domain.waiting ? domain.waiting + (domain.waiting === 1 ? ' item is' : ' items are') + ' waiting on you now and will be posted straight away.'
        : 'Nothing is waiting on you in this Domain now.'),
      issue, start));
  }

  function row(domain, board) {
    const act = (label, action) => {
      const control = button(label, async () => {
        control.disabled = true;
        try { draw(await change(domain, action)); } catch (error) { toast(error.message, true); load(); }
      }, 'secondary compact');
      control.setAttribute('aria-label', label + ' for ' + domain.name);
      return control;
    };
    const review = button(domain.state === 'changed' ? 'Review change' : 'Switch on', () => confirm(domain, board), 'secondary compact');
    review.setAttribute('aria-label', (domain.state === 'changed' ? 'Review board change' : 'Switch on posting') + ' for ' + domain.name);
    review.disabled = !board.ready;
    return el('div', { class: 'org-row board-row' },
      el('div', {}, el('h3', {}, domain.name), el('p', {}, '#' + domain.channel,
        domain.state === 'changed' && ' · The board, channel or owner changed. Posting stopped until you confirm.',
        domain.issue && ' · ' + domain.issue)),
      tag(domain.state === 'on' ? domain.issue ? 'Needs attention' : 'Posting' : domain.state === 'changed' ? 'Confirm again' : 'Off', domain.state === 'on' && !domain.issue ? 'green' : ''),
      domain.state === 'on' ? act('Pause', 'pause') : review);
  }

  function draw({ board, domains }) {
    if (!board) {
      body.replaceChildren(el('p', {}, 'No board connected. Choose Set up a connection, then Cookout board, for an example.'));
      return;
    }
    const posting = domains.some(d => d.state === 'on');
    const check = button('Check now', async () => {
      check.disabled = true;
      try { draw(await api('/api/board', { method: 'POST', body: JSON.stringify({ action: 'check' }) })); }
      catch (error) { toast(error.message, true); check.disabled = false; }
    }, 'secondary compact');
    const status = !board.ready ? 'The board key is not set on the host.'
      : !posting ? 'Posting is off for every Domain.'
      : board.problem ? board.problem + ' Next try ' + new Date(board.nextCheck).toLocaleTimeString() + '.'
      : board.lastCheck ? 'Last checked ' + new Date(board.lastCheck).toLocaleString() + '.' : 'Not checked yet.';
    body.replaceChildren(
      el('div', { class: 'org-row board-row' },
        el('div', {}, el('h3', {}, board.name), el('p', { role: 'status' }, board.host + ' · ' + status)),
        tag(!board.ready ? 'Missing key' : posting && board.problem ? 'Needs attention' : posting && board.lastCheck ? 'Connected' : 'Configured', board.ready && !(posting && board.problem) ? 'green' : ''),
        posting && check),
      ...(domains.length ? domains.map(d => row(d, board)) : [el('p', {}, 'None of the listed Domains can post. Check their IDs in the host file. Sample Domains never post.')]));
  }
  const load = () => api('/api/board').then(draw).catch(error => body.replaceChildren(errorPanel(error, load)));
  load();
  return [sectionTitle('Cookout board', 'Post what waits on you to a Cookout channel. Your replies come back as notes. Decisions stay in Home Lab.'), body];
}
