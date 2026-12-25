import { pathDiagram } from './lifecycle.js';
import { generatedGuide } from './documentation.js';

const labels = { design: 'Intended design', implementation: 'Implementation', observation: 'Observed behavior' };
const target = source => ({ sourceId: source.id, expectedRevision: source.revision });
const versionLabel = value => String(value || '').slice(0, 12);
const cite = claim => claim.citation.name + ' · ' + claim.citation.location;
const references = (c, record) => record.supportingClaims ?? record.claimIds.map(id => c.guide.claims.find(a => a.id === id)).filter(Boolean);

function sourceForm(c, previous) {
  const { field, form, select, control, domain, repositoryList, el } = c;
  const types = [['upload', 'Upload files'], ['work', 'Work and decisions']];
  if (repositoryList.length) types.push(['repository', 'Repository files'], ['ticket', 'GitHub issue or PR']);
  if (domain.researchSources?.length) types.push(['url', 'Approved URL']);
  const kind = select(types), name = control('text', '', { maxlength: 120, placeholder: 'For example, Release handbook' });
  const topic = control('text', '', { maxlength: 120, placeholder: 'Use a common topic to compare sources' });
  const claimKind = select([['', 'Infer from the source'], ...Object.entries(labels)]);
  const repo = select(repositoryList), url = select((domain.researchSources || []).map(s => [s.url, s.name]));
  const paths = control('textarea', 'README.md', { required: true });
  const number = control('number', '', { min: 1, required: true });
  const upload = control('file', '', { multiple: true }), directory = control('file', '', { multiple: true, webkitdirectory: true });
  const fields = el('div', {});
  kind.onchange = () => {
    fields.replaceChildren();
    if (kind.value === 'upload') fields.append(field('Files', upload), field('Folder', directory, 'Choose text documents. Up to 512 KiB per readable file and 1 MiB of readable text per source.'));
    if (['ticket', 'repository'].includes(kind.value)) fields.append(field('Repository', repo));
    if (kind.value === 'repository') fields.append(field('Tracked paths', paths, 'One exact path per line at the current Git commit. Up to 40 files.'));
    if (kind.value === 'ticket') fields.append(field('Issue or PR number', number));
    if (kind.value === 'url') fields.append(field('Approved location', url));
    if (kind.value === 'work') fields.append(c.dataNotice('Include recorded work, decisions and release observations for this Domain. Private Case attachments stay separate.'));
  };
  kind.onchange();
  form(previous ? 'Replace upload' : 'Add source', previous ? 'Earlier citations keep their original versions.' :
    'Select what this Domain may read. Only add material suitable for the local owner.', [
    !previous && [field('Source type', kind), field('Source name', name)], fields,
    !previous && [field('Topic', topic), field('What does this source describe?', claimKind)]],
  previous ? 'Save replacement' : 'Add to guide', async send => {
    const data = previous ? target(previous) : { name: name.value, kind: kind.value, topic: topic.value, claimKind: claimKind.value || undefined };
    if (kind.value === 'upload') data.files = await c.files([upload, directory]);
    if (kind.value === 'repository') Object.assign(data, { repositoryBindingId: repo.value, paths: paths.value.split('\n').map(s => s.trim()).filter(Boolean) });
    if (kind.value === 'ticket') Object.assign(data, { repositoryBindingId: repo.value, externalId: number.value });
    if (kind.value === 'url') data.url = url.value;
    const { source } = await send('guide', previous ? 'replace' : 'add', data);
    c.toast(source.status === 'ready' ? 'Source added to the guide.' : 'Check coverage for ' + source.name + '.');
  });
}

async function openVersion(c, id, claim, domainId = c.domain.id) {
  const { el, text, date } = c;
  const { version } = await c.api('/api/domains/' + encodeURIComponent(domainId) + '/guide/read',
    { method: 'POST', body: JSON.stringify({ versionId: id }) });
  const { content } = c.setupShell(claim ? cite(claim) : 'Source version', 'Retrieved ' + date(version.retrievedAt));
  content.append(el('code', { class: 'hub-copy' }, version.version));
  if (claim) content.append(el('blockquote', { class: 'hub-quote' }, claim.text),
    text(claim.citation.observedAt ? 'Observed ' + date(claim.citation.observedAt) : 'No observation time recorded.'));
  for (const file of version.files) {
    content.append(el('details', { open: claim ? claim.citation.path === file.path : version.files.length === 1 },
      el('summary', {}, file.path), el('pre', { class: 'hub-source' }, file.text)));
  }
}

function cited(c, claims, domainId) {
  return claims.map((claim, i) => c.el('div', { class: 'passage' },
    c.row(c.badge(labels[claim.kind] || claim.kind), claim.stale && c.badge('stale')),
    c.text(claim.text), c.actions('[' + (i + 1) + '] ' + cite(claim) + ' · ' + versionLabel(claim.citation.version),
      () => openVersion(c, claim.citation.versionId, claim, domainId), 'quiet compact citation-button')));
}

function propose(c, claims, action, topic, conflict) {
  const { el, field, check, control, select, form, domain } = c;
  const isIdea = action === 'idea', isShare = action === 'share';
  const name = isIdea ? 'Create idea' : isShare ? 'Propose summary' : 'Propose correction';
  const draft = control(isIdea ? 'text' : 'textarea', isIdea ? String(topic || '').slice(0, 180) : '', { required: true, maxlength: isIdea ? 180 : 3000 });
  const destination = select(c.state.domains.filter(d => d.id !== domain.id && d.enabled !== false), null, { required: true });
  const flows = c.lifecycles.filter(l => l.activeRevisionId);
  const lifecycle = select([['', 'Decide later'], ...flows.map(l => [l.id, l.activeDefinition.name])]);
  const terms = new Set(String(topic || '').toLowerCase().split(/\W+/).filter(w => w.length > 3));
  const suggested = flows.find(l => l.activeDefinition.name.toLowerCase().split(/\W+/).some(w => terms.has(w))) ?? (flows.length === 1 ? flows[0] : null);
  if (suggested) lifecycle.value = suggested.id;
  const selections = claims.slice(0, 50).map(claim => ({ claim, box: control('checkbox', true, { disabled: Boolean(conflict) }) }));
  form(name, isShare ? 'Only this exact summary can be approved for private writing by the destination owner. Public use requires separate approval.' :
    isIdea ? 'Keep the cited evidence with this idea. You can decide when to start it later.' : 'A handbook edit needs a separate review before it becomes guidance.',
  [field(isIdea ? 'Title' : isShare ? 'Summary' : 'Proposed guidance', draft),
    isIdea && field('Suggested lifecycle', lifecycle), isShare && field('Destination Domain', destination),
    el('fieldset', {}, el('legend', {}, 'Supporting passages'), selections.map(({ claim, box }) =>
      check(cite(claim) + ' · ' + claim.text, box)))],
  isIdea ? 'Save idea' : 'Send to review', async send => {
    const claimIds = selections.filter(item => item.box.checked).map(item => item.claim.id);
    if (!claimIds.length) throw new Error('Keep at least one source for this decision.');
    await send('guide', action, { claimIds, ...(isIdea ? { title: draft.value, suggestedLifecycleId: lifecycle.value || undefined } :
      { text: draft.value, ...(isShare ? { targetDomainId: destination.value } : { conflictId: conflict?.id }) }) });
    if (isIdea) c.navigate('backlog', domain.id);
    else c.toast('Saved for owner review.');
  });
}

function choices(c, claims, title, conflict) {
  if (!claims.length) return null;
  return c.row(c.actions('Create idea', () => propose(c, claims, 'idea', title, conflict), 'primary compact', 'plus'),
    c.domain.enabled !== false && c.actions('Propose correction', () => propose(c, claims, 'propose', title, conflict)),
    c.domain.enabled !== false && c.state.domains.length > 1 && c.actions('Share summary', () => propose(c, claims, 'share', title)));
}

function sourceCard(c, source) {
  const { el, row, badge, date, actions, text, guide } = c;
  const claims = guide.claims.filter(a => a.citation.sourceId === source.id);
  return c.card(row(el('h3', {}, source.name), badge(source.kind), badge(source.status), source.managed && badge('managed')),
    source.managed && text('Configured on this host. Eligible excerpts can be used by the documentation Agent.'),
    text([source.topic, 'Last successful check · ' + date(source.lastSuccessAt), claims.length + ' passages'].filter(Boolean).join(' · ')),
    source.error && c.dataNotice(source.error), source.gaps.map(gap => text(String(gap))),
    row(source.versionId && actions('Open source', () => openVersion(c, source.versionId)),
      source.kind === 'upload' && actions('Replace files', () => sourceForm(c, source)),
      !['upload', 'summary'].includes(source.kind) && actions('Refresh', async () => { await c.post('guide', 'refresh', { sourceId: source.id }); await c.load(); }),
      source.kind === 'summary' && actions('Open supporting work', async () => {
        const { claims: originals, domainId } = await c.post('guide', 'origins', { sourceId: source.id });
        const { content } = c.setupShell('Supporting work', 'Source versions you can read in the originating Domain.');
        content.append(...cited(c, originals, domainId));
      }),
      !source.managed && source.kind !== 'summary' && actions('Remove', () => c.form('Remove source', source.name,
        [c.dataNotice('Hide this source, its dependent answers and affected backlog entries. Saved records stay in this workspace’s history. WorkChoir cannot erase a single source yet.')],
        'Remove source', async send => { await send('guide', 'remove', target(source)); }), 'quiet compact')),
    source.versions.length > 1 && el('details', {}, el('summary', {}, 'Version history'),
      [...source.versions].reverse().map(v => actions(date(v.createdAt) + ' · ' + versionLabel(v.version), () => openVersion(c, v.id)))),
    claims.length > 0 && el('details', {}, el('summary', {}, 'Browse passages'), passageList(c, claims)));
}

function passageList(c, claims) {
  const { el, actions } = c;
  const list = el('div');
  let offset = 0;
  function more() {
    const page = claims.slice(offset, offset + 8);
    offset += page.length;
    list.append(...page.map(claim => el('div', {}, cited(c, [claim]), choices(c, [claim], claim.topic || claim.text))));
    if (offset >= claims.length) next.remove();
  }
  const next = actions('Show more', more);
  const section = el('div', {}, list, next);
  more();
  return section;
}

function reviews(c) {
  const { guide, el, card, badge, text, row, actions, form } = c;
  const panels = [];
  for (const conflict of guide.conflicts.filter(item => item.status === 'open')) {
    const claims = references(c, conflict);
    panels.push(card(row(el('h3', {}, conflict.topic), badge('conflict')), text(conflict.proposal),
      text(conflict.occurrences + ' recorded comparisons · ' + c.date(conflict.lastSeenAt)), cited(c, claims),
      choices(c, claims, 'Resolve ' + conflict.topic, conflict)));
  }
  for (const item of [...guide.corrections, ...guide.shares]) {
    const share = Boolean(item.targetDomainId);
    if (item.status !== 'pending' && !(share && item.status === 'approved')) continue;
    const approve = async decision => {
      const action = share ? decision === 'approve' ? 'approve-share' : 'withdraw' : 'review';
      const input = { expectedRevision: item.revision, ...(share ? { shareId: item.id } : { correctionId: item.id, decision }) };
      await c.post('guide', action, input);
      await c.load();
    };
    panels.push(card(row(el('h3', {}, share ? 'Private summary · ' + c.state.domains.find(d => d.id === item.targetDomainId)?.name : 'Handbook change'),
      badge(item.status)), text(item.text), item.stale && c.dataNotice('Source has changed. Check the current version before approving.'),
    cited(c, references(c, item)), row(!item.stale && item.status === 'pending' && actions(share ? 'Approve sharing' : 'Approve correction',
      () => approve('approve'), 'primary compact'), actions(share ? 'Withdraw' : 'Reject', () => {
      form(share ? 'Withdraw summary' : 'Reject correction', item.text,
        [text(share ? 'This stops future access through the Shared summary.' : 'The approved guide remains unchanged.')],
        'Confirm', async () => { await approve('reject'); });
    }))));
  }
  return panels;
}

function handbook(c) {
  const { card, guide, el, text, row, link, domain } = c;
  const diagrams = c.lifecycles.filter(l => l.activeRevisionId).map(l => {
    const def = l.activeDefinition;
    return card(el('h3', {}, def.name), text(def.objective), pathDiagram(c, def),
      text('From the activated lifecycle · version ' + l.version + ' · ' + l.activeRevisionId),
      link('#lifecycles/' + domain.id, 'View lifecycle and evidence requirements →'));
  });
  const groups = Object.entries(labels).map(([kind, label]) => {
    const selected = guide.claims.filter(a => a.kind === kind);
    return el('div', { class: 'guide-lens' }, el('small', {}, label), el('strong', {}, selected.length),
      selected.length ? c.actions('Inspect passages', () => {
        const { content } = c.setupShell(label, 'Passages from the current visible source versions.');
        content.append(passageList(c, selected));
      }, 'quiet compact') : text('No evidence yet'));
  });
  return el('div', {}, el('div', { class: 'guide-map' }, groups),
    guide.handbook.map(item => card(row(el('h3', {}, 'Reviewed guidance'), c.badge(item.stale ? 'stale' : 'approved')), text(item.text),
      el('details', {}, el('summary', {}, 'Supporting evidence'), cited(c, references(c, item))))),
    diagrams,
    !guide.sources.length && card(c.empty('Where does this Domain start?', 'Add a handbook, repository files or a folder of notes to build an inspectable guide.')),
    guide.sources.length > 0 && card(el('h2', {}, 'Source library'), guide.sources.map(s => row(el('strong', {}, s.name), c.badge(s.status),
      s.versionId && c.actions('Read', () => openVersion(c, s.versionId))))));
}

function modelSetup(c) {
  if (!c.documentation.configured) return null;
  const agents = c.state.agents.filter(a => a.domainId === c.domain.id && a.guideOnly && a.state !== 'suspended');
  const draft = async () => {
    const result = await c.api('/api/agents', { method: 'POST', body: JSON.stringify({
      name: 'Documentation', guideOnly: true, domainId: c.domain.id, roleTemplateId: 'researcher',
      runtime: 'docker-microvm', provider: 'codex', capabilities: ['context.read', 'artifact.write'],
      allowedOutputs: ['research-note'], purpose: 'Prepare a cited Domain guide and answer questions.',
      boundaries: 'Use only configured passages. No source changes, publishing or other workflows.'
    }) });
    await c.reloadWorkspace();
    await c.inspectAgent(result.agent);
  };
  return c.card(c.el('h2', {}, 'Documentation Agent'),
    c.text('Codex runs in a fresh Docker microVM. It receives selected passages and questions. It cannot change a repository or publish anything.'),
    agents.length ? agents.map(a => c.row(c.badge(a.state), c.text(a.name), c.actions('Inspect plan', () => c.inspectAgent(a)))) :
      c.actions('Set up documentation Agent', draft),
    agents.filter(a => a.state === 'active').length > 1 && c.dataNotice('Keep one active documentation Agent. Suspend extras under Agents.'));
}

function conversation(c, full) {
  const { documentation: docs, el, text, control, actions, row, badge, date } = c;
  const index = new Map(c.guide.claims.map(item => [item.id, item]));
  const question = control('search', '', { required: true, maxlength: 1000, 'aria-label': 'Ask the guide',
    placeholder: docs.messages.length ? 'Ask a follow-up question…' : 'How does a change get released?' });
  const local = control('checkbox', false, { 'aria-label': 'Search locally only' });
  const submit = el('button', { type: 'submit', class: 'button primary' }, 'Ask');
  const status = el('div', { role: 'status' });
  const chat = el('div', { class: 'doc-chat' });
  function exchange(turn) {
    const claims = turn.claimIds.map(id => index.get(id)).filter(Boolean);
    if (claims.length !== turn.claimIds.length) return text('The sources changed. Ask again for current evidence.');
    return el('article', { class: 'panel hub-card doc-turn' },
      row(badge(turn.engine === 'codex' ? 'Codex' : 'Local search'), turn.uncertain && badge('incomplete'), text(date(turn.at))),
      el('h3', { class: 'doc-question' }, turn.question), text(turn.answer),
      cited(c, claims), choices(c, claims, turn.question));
  }
  const ask = el('form', { class: 'hub-row guide-ask', onsubmit: async event => {
    event.preventDefault();
    if (submit.disabled || !question.value.trim()) return;
    submit.disabled = local.disabled = question.readOnly = true;
    chat.setAttribute('aria-busy', 'true');
    status.replaceChildren(text(docs.localOnly || local.checked ? 'Searching authorized passages…' : 'Checking citations with Codex in a fresh microVM…'));
    try {
      await c.post('documentation', 'ask', { question: question.value.trim(), local: local.checked });
      await c.load(true);
    } catch (error) { status.replaceChildren(c.errorPanel(error)); }
    finally { chat.removeAttribute('aria-busy'); submit.disabled = local.disabled = question.readOnly = false; }
  } }, question, submit);
  const clear = actions('Clear conversation', () => c.form('Clear conversation', 'Remove the current questions and answers for this Domain. Sources and saved Ideas are preserved.',
    [], 'Clear conversation', async send => { await send('documentation', 'clear', {}); }));
  const turns = full ? [...docs.messages].reverse() : docs.messages.slice(-1);
  chat.append(ask, row(!docs.localOnly && c.check('Search locally only', local),
    text(docs.localOnly ? 'Local search uses your authorized sources.' :
      'Codex uses configured sources and recent Codex answers. Local search also includes manual sources.')), status);
  return [chat, full && row(text('The latest 16 exchanges are available while their sources remain current.'), docs.messages.length > 0 && clear),
    full && !turns.length && text('Ask a question to start a conversation.'), turns.map(exchange)];
}

export function guideView(c) {
  const { el, section, actions, card, guide, text, documentation: docs } = c;
  const panels = reviews(c);
  const tabs = [['overview', 'Overview'], ['conversation', 'Conversation · ' + docs.messages.length],
    ['sources', 'Sources · ' + guide.sources.length], ['review', 'Review · ' + panels.length]];
  const page = tabs.some(([id]) => id === c.deepLink) ? c.deepLink : 'overview';
  const nav = el('nav', { class: 'guide-nav', 'aria-label': 'Guide sections' }, tabs.map(([id, label]) => el('a', {
    href: '#guide/' + c.domain.id + '/' + id, 'aria-current': page === id ? 'page' : undefined }, label)));
  const update = actions('Update guide', async () => {
    update.textContent = 'Updating…';
    try {
      const result = await c.post('documentation', 'generate', {});
      c.toast(result.version > docs.version ? 'Guide updated.' : result.message);
      await c.load();
    } finally { update.textContent = 'Update guide'; }
  }, 'primary compact', 'refresh');
  update.disabled = docs.state === 'generating';
  return el('div', {}, section('Domain guide', c.domain.objective || 'Inspect the sources behind a decision.',
    c.domain.enabled !== false && actions('Add source', () => sourceForm(c), 'secondary compact', 'plus'), update),
  nav, conversation(c, page === 'conversation'),
  page === 'conversation' ? null : page === 'sources' ? [
    modelSetup(c), actions('Refresh sources', async () => { await c.post('guide', 'refresh', {}); await c.load(); }, 'secondary compact', 'refresh'),
    guide.sources.length ? guide.sources.map(source => sourceCard(c, source)) : card(text('No sources added yet.'))] :
    page === 'review' ? panels.length ? panels : card(text('No conflicts, handbook edits or sharing decisions to review.')) :
      [generatedGuide(c, openVersion), handbook(c)]);
}
