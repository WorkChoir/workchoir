// The generated content is data. Labels and evidence use text nodes only.
// No executable diagram syntax, external renderer or model-supplied markup.
function connections(grid) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  grid.append(svg);
  const observer = new ResizeObserver(() => {
    if (!grid.isConnected) { observer.disconnect(); return; }
    const root = grid.getBoundingClientRect();
    const center = grid.querySelector('.doc-center').getBoundingClientRect();
    svg.replaceChildren();
    for (const [incoming, side] of [[true, '.in'], [false, '.out']]) {
      const items = grid.querySelectorAll('.doc-neighbor' + side);
      items.forEach((neighbor, i) => {
        const bounds = neighbor.getBoundingClientRect();
        const port = center.top + center.height * (i + 1) / (items.length + 1);
        const outer = bounds.top + bounds.height / 2;
        const x = (incoming ? bounds.right : center.right) - root.left;
        const y = (incoming ? outer : port) - root.top;
        const a = (incoming ? center.left : bounds.left) - root.left - 2;
        const b = (incoming ? port : outer) - root.top;
        const mid = (x + a) / 2;
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + b + ' ' + a + ' ' + b + ' m-5 -4 l5 4 -5 4');
        svg.append(path);
      });
    }
  });
  observer.observe(grid);
  grid.querySelectorAll('.doc-neighbor,.doc-center').forEach(item => observer.observe(item));
}

function architecture(c, graph, refs) {
  const { el, text, actions } = c;
  const { nodes, edges } = graph;
  const label = id => nodes.find(item => item.id === id)?.label;
  const box = el('div', { class: 'doc-network', role: 'group', 'aria-label': 'Architecture diagram' });
  if (!nodes.length) return el('p', { class: 'hub-copy' }, 'The current sources do not establish any system components.');
  const buttons = nodes.map(node => actions(node.label, () => focus(node), 'quiet compact'));
  const detail = el('div', { 'aria-live': 'polite' });
  const neighbor = (edge, incoming) => {
    const id = incoming ? edge.from : edge.to;
    return el('div', { class: 'doc-neighbor' + (incoming ? ' in' : ' out') },
      actions(label(id), () => focus(nodes.find(n => n.id === id)), 'secondary compact'),
      text(edge.label), refs(edge.claimIds));
  };
  function focus(node) {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(nodes[i] === node)));
    const from = edges.filter(e => e.to === node.id);
    const to = edges.filter(e => e.from === node.id);
    const lane = (list, incoming) => el('div', { class: 'doc-neighbors' },
      list.length > 0 && el('small', {}, incoming ? 'INPUTS' : 'OUTPUTS'), list.map(edge => neighbor(edge, incoming)));
    detail.replaceChildren(el('div', { class: 'doc-network-grid' }, lane(from, true),
      el('div', { class: 'doc-center' }, el('strong', {}, node.label), text(node.description), refs(node.claimIds)),
      lane(to, false)));
    connections(detail.firstChild);
  }
  const count = node => edges.filter(edge => [edge.from, edge.to].includes(node.id)).length;
  focus([...nodes].sort((a, b) => count(b) - count(a))[0]);
  box.append(el('div', { class: 'doc-nodes' }, buttons), detail);
  return [box, edges.length > 0 && el('details', { class: 'doc-transcript' },
    el('summary', {}, 'All connections · ' + edges.length),
    edges.map(edge => el('div', {}, el('strong', {}, label(edge.from) + ' → ' + label(edge.to)),
      text(edge.label), refs(edge.claimIds))))];
}

function sequence(c, data, refs) {
  const { actors, messages } = data;
  const { el, text } = c;
  if (!messages.length) return text('There is no documented sequence yet. Add evidence of who takes each step.');
  const actor = id => actors.findIndex(a => a.id === id);
  const columns = actors.length;
  const table = el('div', { class: 'doc-lanes' });
  table.style.setProperty('--actors', String(columns));
  const names = actors.map(a => el('div', { class: 'doc-actor' }, a.label));
  table.append(el('div', { class: 'doc-actors' }, names));
  const list = el('ol', {});
  messages.forEach((edge, index) => {
    const start = actor(edge.from), end = actor(edge.to);
    const direction = start < end ? 'right' : start === end ? 'self' : 'left';
    const number = String(index + 1).padStart(2, '0');
    const caption = el('div', { class: 'doc-step ' + direction },
      el('span', { class: 'doc-step-label' }, el('b', {}, number), edge.label),
      el('span', { class: 'doc-arrow', 'aria-hidden': 'true' }, start === end && '↻'));
    caption.style.gridColumn = (Math.min(start, end) + 1) + ' / ' + (Math.max(start, end) + 2);
    caption.style.setProperty('--span', String(Math.abs(end - start) + 1));
    table.append(el('div', { class: 'doc-message' },
      actors.map((_, i) => el('i', { style: 'grid-column:' + (i + 1), 'aria-hidden': 'true' })), caption));
    list.append(el('li', {}, el('strong', {}, actors[start].label + ' → ' + actors[end].label), text(edge.label), refs(edge.claimIds)));
  });
  return [el('div', { class: 'doc-sequence', role: 'group', 'aria-label': 'Sequence diagram', tabindex: 0 }, table),
    el('details', { class: 'doc-transcript' }, el('summary', {}, 'Steps and citations · ' + messages.length), list)];
}

export function generatedGuide(c, openVersion) {
  const { el, card, text, badge, row, actions, documentation, domain, link, date } = c;
  const doc = documentation.document;
  const status = el('div', { class: 'doc-note' }, documentation.message);
  if (!doc) return [status, documentation.state === 'generating' && el('progress', { 'aria-label': 'Preparing documentation' })];
  const byId = new Map(c.guide.claims.map(item => [item.id, item]));
  const refs = ids => {
    const sources = ids.map(id => byId.get(id)).filter(Boolean);
    return el('details', { class: 'doc-refs' },
      el('summary', {}, sources.length + (sources.length === 1 ? ' citation' : ' citations')),
      sources.map(s => actions(s.citation.location + ' · ' + s.citation.version.slice(0, 10),
        () => openVersion(c, s.citation.versionId, s), 'quiet compact citation-button')));
  };
  const title = value => el('h2', {}, value);
  const sections = doc.sections.map(item => el('article', { class: 'doc-section' }, el('h3', {}, item.title), text(item.body),
    item.steps.length > 0 && el('ol', {}, item.steps.map(step => el('li', {}, step))), refs(item.claimIds)));
  const gap = item => el('article', { class: 'doc-section' }, el('h3', {}, item.title), text(item.detail),
    row(refs(item.claimIds), item.ideaId ? link('#backlog/' + domain.id, 'Open backlog') :
      actions('Create idea', async () => {
        await c.post('documentation', 'gap', { documentId: doc.id, gapId: item.id });
        c.toast('Idea added to the Domain backlog.');
        await c.load(true);
      }, 'secondary compact', 'plus')));
  const blocks = [
    card(title('Architecture'), text('Select a component to follow its connections.'), architecture(c, doc.architecture, refs)),
    card(title('Sequence'), sequence(c, doc.sequence, refs)),
    card(title('How it works'), sections),
    card(title('Knowledge gaps'), doc.gaps.length ? doc.gaps.map(gap) : text('No gaps were proposed in this version.'))
  ];
  const jumps = ['Architecture', 'Sequence', 'How it works', 'Knowledge gaps'].map((name, i) =>
    actions(name + ' ↓', () => blocks[i].scrollIntoView({ block: 'start' }), 'quiet compact'));
  return el('div', { class: 'doc-reader' }, el('section', { class: 'doc-intro' },
    row(badge(doc.engine === 'codex' ? 'Codex' : 'Local excerpts'), text('Version ' + documentation.version + ' · ' + date(doc.generatedAt))),
    title(doc.title), text(doc.overview), refs(doc.overviewClaimIds), row(jumps), status), blocks);
}
