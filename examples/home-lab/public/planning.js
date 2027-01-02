import { outcomePanel } from './outcome-checks.js';
import { syncSources, connections, backlogCards, externalBadges, externalCard, renderBoard } from './backlog.js';
import { pathDiagram } from './lifecycle.js';

const ideaTarget = idea => ({ ideaId: idea.id, expectedRevision: idea.revision });
const activeFlows = c => c.lifecycles.filter(l => l.activeRevisionId).map(l => ({ ...l, name: l.activeDefinition.name }));
const href = (c, id) => '#backlog/' + c.domain.id + (id ? '/' + encodeURIComponent(id) : '');
const thread = t => ({ source: 'github', repositoryBindingId: t.repositoryBindingId, externalId: String(t.externalId) });

function ideaEditor(c, idea) {
  const { field, control, select, form, squads, el } = c;
  const title = control('text', '', { maxlength: 240, required: true });
  const description = control('textarea', '', { maxlength: 4000 });
  const subject = control('text', '', { maxlength: 200, placeholder: 'Place, product or feature' });
  const issue = control('text', '', { maxlength: 200, placeholder: 'Opening hours' });
  const evidence = control('textarea', '', { maxlength: 8000, placeholder: 'What did you observe? Include a source if possible.' });
  const priority = control('number', idea?.priority, { min: 1, max: 9999, placeholder: 'Unranked' });
  const squad = select([['', 'Unassigned'], ...squads], idea?.squadId);
  const lifecycle = select([['', 'Decide later'], ...activeFlows(c)], '');
  const suggestion = control('text', idea?.suggestion, { maxlength: 2000, placeholder: 'Why now?' });
  const status = select([['open', 'Consider'], ['deferred', 'Defer'], ['dismissed', 'Dismiss']], idea?.status);
  const note = control('text', '', { maxlength: 1000 });
  const grid = (...children) => el('div', { class: 'hub-grid' }, children);
  const rule = el('div', {});
  lifecycle.onchange = () => {
    const l = c.lifecycles.find(item => item.id === lifecycle.value);
    const auto = !l?.revokedAt && l?.activeDefinition?.autoSelect;
    rule.replaceChildren();
    if (auto) rule.append(c.dataNotice('Evidence for “' + auto.issue + '” can start this lifecycle automatically until ' + c.date(auto.expiresAt) + '.'));
  };
  form(idea ? 'Manage idea' : 'Add idea', idea?.title || 'Save a possible outcome. You can decide when to start it later.', [
    !idea && [field('Title', title), field('Description', description),
      grid(field('Subject', subject), field('Issue', issue)), c.text('Use the same subject and issue to group repeat observations.')],
    grid(field('Priority', priority, '1 is highest.'), field('Squad', squad)),
    !idea && [field('Suggested lifecycle', lifecycle), rule],
    field(idea ? 'Additional evidence' : 'Evidence', evidence), field('Priority rationale', suggestion),
    idea && !idea.outcomeId && field('Disposition', status), idea && field('Decision note', note)
  ], idea ? 'Save changes' : 'Save idea', async send => {
    const patch = { priority: priority.value ? Number(priority.value) : null, squadId: squad.value || null, suggestion: suggestion.value,
      ...(evidence.value.trim() && { evidence: evidence.value }) };
    if (idea) await send('planning', 'update', { ...ideaTarget(idea), ...patch, note: note.value, ...(!idea.outcomeId && { status: status.value }) });
    else await send('planning', 'idea', { ...patch, title: title.value, description: description.value, subject: subject.value,
      issue: issue.value, ...(lifecycle.value && { lifecycleId: lifecycle.value }) });
  });
}

function start(c, idea) {
  const choices = activeFlows(c);
  const lifecycle = c.select(choices.map(l => [l.id, l.activeDefinition.name + ' · v' + l.version]));
  if (choices.some(l => l.id === idea.lifecycleId)) lifecycle.value = idea.lifecycleId;
  const owner = c.control('text', 'Owner', { maxlength: 100, required: true });
  const preview = c.el('div');
  lifecycle.onchange = () => {
    const { activeDefinition: def } = choices.find(l => l.id === lifecycle.value);
    preview.replaceChildren(c.text(def.objective), pathDiagram(c, def),
      ...def.stages.map(s => c.text(s.name + ' · ' + (s.evidence || 'Record evidence') + (s.review ? ' · Owner review' : ''))));
  };
  lifecycle.onchange();
  c.form('Select lifecycle', idea.title, [c.field('Lifecycle', lifecycle), c.field('Case owner', owner), preview],
    'Start case', async send => {
      const flow = choices.find(l => l.id === lifecycle.value);
      const { outcome } = await send('planning', 'select', { ...ideaTarget(idea), owner: owner.value,
        lifecycleId: flow.id, activeRevisionId: flow.activeRevisionId });
      location.hash = href(c, outcome.id);
    });
}

function attachTicket(c) {
  const repo = c.select(c.repositoryList.filter(r => c.domain.mode === 'demo' || r.githubRepository));
  const number = c.control('number', '', { min: 1, required: true });
  c.form('Link issue or PR', c.domain.mode === 'demo' ? 'Try example issue 1 or 2. No remote request will be sent.' :
    'Read the current title, body and discussion from the configured GitHub repository. Linking does not modify the ticket.',
  [c.field('Repository', repo), c.field('Issue or pull request number', number)], 'Add to backlog', async send => {
    await send('planning', 'idea', { ticket: thread({ repositoryBindingId: repo.value, externalId: number.value }) });
  });
}

function attachDocument(c) {
  const repo = c.select(c.repositoryList);
  const path = c.control('text', '', { maxlength: 200, required: true, placeholder: 'tickets/ABC-123.md' });
  c.form('Link Markdown ticket', 'Read a committed ticket from the selected repository. Later refreshes preserve your priority and previous evidence.',
    [c.field('Repository', repo), c.field('File path from repository root', path)], 'Add to backlog', async send => {
      await send('planning', 'idea', { ticket: { source: 'markdown', repositoryBindingId: repo.value, externalId: path.value.trim() } });
    });
}

function ticketActions(c, idea) {
  const { el, actions, text, row, field, control, form, post, load, date, badge, toast } = c;
  const ticket = idea.ticket;
  const target = thread(ticket);
  const repo = c.repositoryList.find(r => r.id === ticket.repositoryBindingId);
  const refresh = actions('Refresh ticket', async () => { await post('planning', 'refresh', ideaTarget(idea)); await load(); });
  if (ticket.source === 'markdown') return el('div', {},
    row(el('strong', {}, (repo?.name || 'Repository') + ' · ' + ticket.externalId), refresh),
    el('pre', { class: 'hub-source' }, ticket.body),
    text((ticket.truncated ? 'Showing the first part of this ticket. ' : '') + 'Edit this file through reviewed Developer work.'));
  const simulation = c.domain.mode === 'demo';
  function review(reply) {
    const canSend = simulation || repo?.allowTicketReplies;
    const message = reply.title + ' · ' + (reply.repository || 'Local example') + ' #' + reply.externalId;
    form('Review reply', message, [
      el('blockquote', { class: 'hub-quote' }, reply.text),
      c.dataNotice(simulation ? 'Demo only. No comment will leave this workspace.' : canSend ?
        'Approval sends this exact comment to GitHub. Everyone with ticket access can read it.' : 'The owner disabled posting on this binding. The draft stays local.')
    ], !canSend ? 'Close' : simulation ? 'Simulate approval' : 'Approve and post to GitHub', async send => {
      if (!canSend) return;
      const result = await send('tickets', 'approve', { replyId: reply.id, expectedRevision: reply.revision, digest: reply.digest });
      toast('Reply · ' + c.labelFor(result.reply.status));
    });
  }
  async function history() {
    const { replies } = await c.apiGet('tickets');
    const related = replies.filter(r => r.externalId === target.externalId && r.repositoryBindingId === target.repositoryBindingId);
    const { content } = c.setupShell('Replies', ticket.title);
    content.append(...related.map(r => c.card(row(badge(r.status), text(date(r.updatedAt))), text(r.text),
      r.status === 'pending' && actions('Review reply', () => review(r)),
      ['sending', 'reconciliation_required'].includes(r.status) && text('Confirm the result in GitHub before preparing another reply.'))));
    if (!related.length) content.append(text('No replies yet.'));
  }
  function draft() {
    const reply = control('textarea', '', { required: true, maxlength: 4000 });
    form('Draft reply', ticket.title, [field('Comment', reply)], 'Preview reply', async send => {
      const result = await send('tickets', 'preview', { ...target, text: reply.value });
      review(result.reply);
      return true;
    });
  }
  return el('div', {}, row(el('strong', {}, (repo?.name || 'Repository') + ' #' + ticket.externalId), badge(ticket.state || ticket.kind),
    refresh,
    actions('Draft reply', draft), actions('Replies', history)),
  text(ticket.body), (ticket.comments || []).map(comment => el('blockquote', { class: 'hub-quote' }, comment.body)),
  ticket.truncated && text('Only the first 50 comments are available here.'));
}

function history(c, entries, stages = []) {
  const { el, date, text } = c;
  return el('ol', { class: 'plan-history' }, entries.map(e => el('li', {},
    el('time', {}, date(e.at)), el('div', {}, el('strong', {}, [stages.find(s => s.id === e.stageId)?.name,
      c.labelFor(e.event), e.attempt && 'Attempt ' + e.attempt, e.status].filter(Boolean).join(' · ')),
    e.note && text(e.note), e.runId && c.link('#run/' + encodeURIComponent(e.runId), 'Open run'),
    e.caseId && c.link('#case/' + e.caseId, 'Developer work')))));
}
function relatedTargets(c, source) {
  return c.ideas.filter(item => item.id !== source.id && ['open', 'deferred', 'selected'].includes(item.status) &&
    !item.evidence.some(e => e.relatedIdeaId === source.id && e.relatedRevision === source.revision));
}

function relate(c, idea, choices) {
  const boxes = choices.map(target => ({ target, box: c.control('checkbox') }));
  c.form('Link evidence to other ideas', idea.title + ' · revision ' + idea.revision, [
    c.dataNotice('Select up to 40 ideas in this Domain. Active cases with reviewed or submitted work will need reassessment. Prior decisions stay in history.'),
    ...boxes.map(({ target, box }) => c.check([target.title, target.subject, c.labelFor(target.status)].filter(Boolean).join(' · '), box))
  ], 'Link evidence', async send => {
    const targets = boxes.filter(item => item.box.checked).map(item => ideaTarget(item.target));
    if (!targets.length || targets.length > 40) throw new Error('Choose between 1 and 40 ideas.');
    await send('planning', 'relate', { ...ideaTarget(idea), targets });
    c.toast('Linked evidence to ' + targets.length + (targets.length === 1 ? ' idea.' : ' ideas.'));
  });
}

function ideaSources(c, idea, nested = false) {
  const { el, date, link, text } = c;
  const prior = c.ideas.find(item => item.id === idea.predecessorId);
  const choices = nested ? [] : relatedTargets(c, idea);
  function related(e) {
    const source = c.ideas.find(item => item.id === e.relatedIdeaId);
    if (!source) return text('Linked evidence unavailable.');
    const label = source.title + ' · linked revision ' + e.relatedRevision +
      (source.revision !== e.relatedRevision ? ' · now revision ' + source.revision : '');
    if (nested) return text(label);
    return c.actions(label, () => {
      const { content } = c.setupShell('Linked idea', label);
      content.append(ideaSources(c, source, true));
    });
  }
  return el('div', { class: 'idea-sources' },
    choices.length > 0 && c.actions('Link evidence to other ideas', () => relate(c, idea, choices)),
    prior && (prior.outcomeId ? link(href(c, prior.outcomeId), 'Earlier case · ' + prior.title) : text('Earlier idea · ' + prior.title)),
    idea.runId && link('#run/' + encodeURIComponent(idea.runId), 'Research and original recommendations ↗'),
    idea.description && text(idea.description), idea.suggestion && text('Priority rationale · ' + idea.suggestion),
    idea.ticket?.repositoryBindingId && ticketActions(c, idea),
    (idea.guideSources || []).map(s => c.actions(s.label + ' · ' + s.location + (s.stale ? ' · Earlier version' : ''),
      async () => {
        const { version } = await c.post('guide', 'read', { versionId: s.versionId });
        const { content } = c.setupShell(s.label, s.location + ' · ' + s.revision);
        content.append(el('pre', { class: 'hub-source' }, version.claims.find(a => a.id === s.claimId)?.text || 'Passage unavailable'));
      })),
    idea.evidence.map(e => el('div', { class: 'deliverable' }, el('small', {}, date(e.at)),
      e.relatedIdeaId ? related(e) : text(e.note), e.ticket && text(e.ticket.title + ' · ' + e.ticket.revision))),
    history(c, idea.history));
}

function progressForm(c, outcome, spec, stage, action, label, deliverable) {
  const { state, form, field, control, select, domain } = c;
  const note = control('textarea', '', { required: ['wait', 'rework', 'skip'].includes(action), maxlength: 4000 });
  const cases = state.cases.filter(a => (a.domainId || a.projectId) === domain.id && a.workflowId === 'development' && !a.deliveryMode && !a.continuedBy && !a.historyConflict);
  const records = [...cases.filter(a => action === 'link' || a.status === 'accepted').map(a => ['case:' + a.id, 'Developer · ' + a.title]),
    ...state.workflowRuns.filter(r => r.domainId === domain.id && r.status === 'accepted').map(r => ['run:' + r.id, 'Run · ' + (r.name || r.id)])];
  const refs = select(action === 'link' ? records.filter(([id]) => id.startsWith('case:')) : [['', 'Owner observation'], ...records], '', { required: action === 'link' });
  if (action === 'link' && !refs.options.length) return c.toast('Create Developer work in this Domain first, then link it here.');
  if (action === 'link') refs.selectedIndex = 0;
  form(label, [spec?.name || outcome.title, deliverable?.name, deliverable?.evidence || spec?.evidence].filter(Boolean).join(' · '),
    [['evidence', 'link'].includes(action) && field('Supporting record', refs),
      field(action === 'evidence' ? 'Observation and source' : 'Decision note', note),
      action === 'rework' && c.dataNotice('Dependent stages will need new evidence. Earlier attempts stay in the history.'),
      action === 'complete' && c.dataNotice('Confirm that the required results are current and all external effects are resolved.')],
    label, async send => {
      const ref = ['evidence','link'].includes(action) && refs.value;
      await send('planning', 'progress', { outcomeId: outcome.id, expectedRevision: outcome.revision, action, note: note.value,
        stageId: stage?.id, deliverableId: deliverable?.id, ...(ref && { [ref.startsWith('run:') ? 'runId' : 'caseId']: ref.slice(ref.indexOf(':') + 1) }) });
    });
}

function stagePanel(c, outcome, idea, stage) {
  const { el, row, text, actions, state, link, badge, domain } = c;
  const spec = outcome.definition.stages.find(s => s.id === stage.id);
  const change = (action, label, d) => actions(label, () => progressForm(c, outcome, spec, stage, action, label, d), 'secondary compact');
  const active = stage.status === 'active' && outcome.status === 'active';
  const inspect = e => el('div', { class: 'hub-copy' }, e.note, e.caseId && link('#case/' + e.caseId, ' Developer evidence'),
    e.runId && link('#run/' + encodeURIComponent(e.runId), ' Run evidence'));
  const proposal = state.workflowRuns.find(r => r.id === idea.runId);
  const showAssignment = active && domain.publishing && proposal && !stage.caseIds.length;
  return c.card(row(badge(stage.status), el('h2', {}, spec.name), text('Attempt ' + stage.attempt)),
    text([spec.owner, c.squads.find(s => s.id === spec.squadId)?.name, spec.review && 'Owner review'].filter(Boolean).join(' · ')),
    text(spec.evidence),
    !['waiting','choice','skipped'].includes(stage.status) && outcomePanel(c, { domainId: outcome.domainId, outcomeId: outcome.id, stageId: stage.id, expectedRevision: outcome.revision, deliverables: stage.deliverables }),
    stage.reason && c.dataNotice(stage.reason),
    stage.status === 'waiting' && text('Waiting for ' + spec.dependsOn.map(id => outcome.definition.stages.find(s => s.id === id)?.name).join(', ')),
    stage.deliverables.map(d => el('div', { class: 'deliverable' },
      row(el('strong', {}, d.name), badge(d.status), text(d.required ? 'Required' : 'Optional'), active && change('evidence', 'Record result', d)),
      text(d.evidence && spec.deliverables.find(x => x.id === d.id)?.evidence), d.evidence.map(inspect))),
    stage.evidence.map(inspect), row(stage.caseIds.map(id => {
      let item = state.cases.find(a => a.id === id);
      const seen = new Set();
      while (item?.continuedBy && !seen.has(item.id)) {
        seen.add(item.id);
        item = state.cases.find(a => a.id === item.continuedBy);
      }
      return link('#case/' + (item?.id || id), (item?.title || 'Developer work') + ' · ' + c.labelFor(item?.release?.state || item?.status));
    }), stage.runs.map(r => link('#run/' + encodeURIComponent(r.runId), 'Open workflow run'))),
    active && row(spec.workflowIds.filter(id => !stage.runs.some(run => run.workflowId === id)).map(id => {
      const flow = state.domainWorkflows.find(w => w.id === id);
      return actions('Start ' + (flow?.activeDefinition?.name || 'workflow'), async () => {
        const result = await c.post('planning', 'progress', { outcomeId: outcome.id, expectedRevision: outcome.revision, action: 'launch', stageId: stage.id, workflowId: id });
        await c.reloadWorkspace(); c.navigate('run', result.runId);
      });
    }), showAssignment && actions('Assign article', () => c.openWritingBrief(proposal, { value: idea.title },
      { outcomeId: outcome.id, stageId: stage.id, expectedRevision: outcome.revision }))),
    outcome.status === 'active' && row(
      stage.status === 'choice' && change('choose', 'Choose this path'),
      active && change('evidence', 'Add evidence'), active && change('link', 'Link Developer work'),
      active && change('submit', spec.review ? 'Submit for review' : 'Finish stage'),
      active && change('wait', 'Wait'), active && !spec.required && change('skip', 'Skip stage'),
      stage.status === 'blocked' && change('resume', 'Resume'), stage.status === 'review' && change('approve', 'Approve stage'),
      ['active','blocked','review','satisfied'].includes(stage.status) && change('rework', 'Request rework')));
}

function caseView(c, outcome, idea) {
  const { section, row, el, link, badge, text, card } = c;
  const box = el('div');
  let focus = outcome.stages.find(s => ['active','review','blocked','choice'].includes(s.status))?.id ?? outcome.stages.at(-1)?.id;
  function show(id) {
    focus = id;
    box.replaceChildren(pathDiagram(c, outcome.definition, outcome, focus, show), stagePanel(c, outcome, idea, outcome.stages.find(s => s.id === id)));
  }
  show(focus);
  return el('div', {}, link(href(c), '← All ideas'),
    section(outcome.title, [outcome.definition.name, 'v' + outcome.version, outcome.owner].join(' · '),
      outcome.status === 'active' ? c.actions('Verify outcome', () => progressForm(c, outcome, null, null, 'complete', 'Complete case'), 'primary') : badge('completed')),
    row(badge(outcome.status), text('Selected by ' + (outcome.selection.automatic ? 'rule' : 'owner') + ' · ' + c.date(outcome.createdAt))),
    box, card(el('details', {}, el('summary', {}, 'Original idea and evidence'), ideaSources(c, idea))),
    card(el('h2', {}, 'Case history'), history(c, outcome.history, outcome.definition.stages)));
}

export function backlogView(c) {
  const { el, section, card, text, link, badge, actions, select, ideas, outcomes, squads, domain } = c;
  if (c.deepLink) {
    const outcome = outcomes.find(item => item.id === c.deepLink);
    return outcome ? caseView(c, outcome, ideas.find(i => i.id === outcome.ideaId)) :
      card(text('This Case is unavailable.'), link(href(c), 'Back to backlog'));
  }
  const squad = select([['', 'All Squads'], ...squads], '', { 'aria-label': 'Filter by Squad' });
  const filter = select([['', 'All work'], ['external','External only'], ['open','Open ideas'], ['selected','Active cases'], ['deferred','Deferred'], ['completed','Completed'], ['dismissed','Dismissed']], '', { 'aria-label': 'Filter by disposition' });
  const query = c.control('search', '', { placeholder: 'Find an idea or subject', 'aria-label': 'Search backlog' });
  const list = el('div', { class: 'hub-stack' });
  const cards = backlogCards(c.backlog);
  const local = new Map(ideas.map(idea => [idea.id, idea]));
  const externalCount = cards.filter(entry => !entry.ideaId).length;
  const layout = select([['board', 'Board'], ['list', 'List']], 'board', { 'aria-label': 'Backlog view' });
  const runs = c.state.workflowRuns.filter(run => run.domainId === domain.id && ['accepted','waiting_review'].includes(run.status)
    && run.results.some(r => r.output?.topics?.length));
  const open = ideas.filter(i => i.status === 'open').length;
  function render() {
    const rows = [];
    const matches = values => values.join(' ').toLowerCase().includes(query.value.toLowerCase());
    const details = items => items.flatMap(item => [item.title, item.reference, item.source.name, item.status]);
    const asList = layout.value === 'list';
    for (const entry of cards) {
      const linked = entry.tickets.flatMap(ticket => ticket.items);
      const { lane } = entry;
      if (!entry.ideaId) {
        if (!squad.value && (!filter.value || filter.value === 'external') && matches(details(linked))) {
          rows.push({ lane, node: externalCard(c, entry, asList) });
        }
        continue;
      }
      const idea = local.get(entry.ideaId);
      const outcome = outcomes.find(o => o.id === idea.outcomeId && o.ideaId === idea.id);
      const spec = outcome?.definition ?? c.lifecycles.find(l => l.id === idea.lifecycleId)?.activeDefinition;
      if ((squad.value && idea.squadId !== squad.value && !spec?.stages.some(s => s.squadId === squad.value)) ||
        (filter.value && filter.value !== idea.status) || !matches([idea.title, idea.description, idea.subject, idea.issue, ...details(linked)]) ||
        (!filter.value && layout.value === 'board' && idea.status === 'dismissed')) continue;
      const next = outcome?.stages.filter(s => ['active','blocked','choice','review'].includes(s.status))
        .map(s => spec.stages.find(d => d.id === s.id)?.name + ' · ' + c.labelFor(s.status)).join(' / ');
      const group = squads.find(s => s.id === idea.squadId)?.name;
      rows.push({ lane, node: el('article', { class: 'panel idea-row' },
        el('div', { class: 'idea-rank', title: 'Priority' }, idea.priority ? '#' + idea.priority : '—'),
        el('div', { class: 'idea-copy' }, c.row(badge(idea.status), text([group, spec?.name, idea.subject, idea.issue].filter(Boolean).join(' · '))),
          el('h3', {}, outcome ? link(href(c, outcome.id), idea.title) : idea.title),
          externalBadges(c, entry, asList),
          (next || idea.suggestion) && text(next || idea.suggestion),
          el('details', {}, el('summary', {}, 'Evidence and history'), ideaSources(c, idea))),
        c.row(!['completed','dismissed'].includes(idea.status) && actions('Manage', () => ideaEditor(c, idea)),
          idea.status === 'dismissed' && actions('Reopen', async () => { await c.post('planning','update',{ ...ideaTarget(idea), status:'open' }); await c.load(); }),
          outcome ? link(href(c, outcome.id), 'Open case →') : idea.status === 'open' && (activeFlows(c).length ?
            actions('Select lifecycle', () => start(c, idea), 'primary compact') : link('#lifecycles/' + domain.id, 'Create a lifecycle →')))) });
    }
    if (rows.length && layout.value === 'board') return list.replaceChildren(renderBoard(c, rows));
    list.replaceChildren(...(rows.length ? rows.map(item => item.node) : [card(c.empty(cards.length ? 'No matching work' : 'What could improve this Domain?',
      cards.length ? 'Try another Squad, status or search term.' : 'Capture an idea now, then decide when to start it. You can also save a finding from the Domain guide.'))]));
  }
  render();
  layout.onchange = squad.onchange = filter.onchange = query.oninput = render;
  return el('div', {}, section('Backlog', open + ' open ideas · ' + outcomes.filter(o => o.status === 'active').length + ' active cases · ' + externalCount + ' external only',
    domain.enabled && actions('Sync sources', () => syncSources(c)),
    domain.enabled && domain.mode !== 'demo' && c.repositoryList.length > 0 && actions('Link Markdown ticket', () => attachDocument(c)),
    domain.enabled && c.repositoryList.some(r => domain.mode === 'demo' || r.githubRepository) && actions('Link issue or PR', () => attachTicket(c)),
    actions('Add idea', () => ideaEditor(c), 'primary', 'plus')),
  connections(c),
  runs.length > 0 && el('details', { class: 'panel hub-card' }, el('summary', {}, 'Research proposals'),
    runs.map(r => c.row(link('#run/' + encodeURIComponent(r.id), 'Research · ' + c.date(r.createdAt)), actions('Import ideas', async () => {
      const result = await c.post('planning', 'import', { runId: r.id }); c.toast(result.ideas.length + ' recommendations checked.'); await c.load();
    })))),
  el('div', { class: 'plan-filters backlog-filters' }, query, squad, filter, layout), list);
}
