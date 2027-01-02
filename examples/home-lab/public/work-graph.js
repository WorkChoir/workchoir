import { graphIndex, workGraph } from './graph-model.js';

const symbols = { done: 'check', active: 'pulse', waiting: 'clock', blocked: 'alert', review: 'people' };
const displayTime = time => time && new Date(time).toLocaleString(undefined, {
  month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit'
});

// A chain folds at the edge of the viewport. A fork gets one row per
// dependency level so siblings never look as though they depend on each other.
function ranks(nodes) {
  const levels = new Map(), rows = [];
  for (const n of nodes) {
    const level = Math.max(0, ...n.after.map(key => (levels.get(key) ?? -1) + 1));
    levels.set(n.key, level);
    (rows[level] ||= []).push(n);
  }
  return rows.some(row => row.length > 1) ? rows : null;
}

function connectors(board, nodes, buttons) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('aria-hidden', 'true');
  board.prepend(svg);
  function paint() {
    const bounds = board.getBoundingClientRect();
    const positions = new Map([...buttons].map(([key, button]) => {
      const r = button.getBoundingClientRect();
      return [key, { x: r.x + r.width / 2 - bounds.x, y: r.y + r.height / 2 - bounds.y,
        left: r.left - bounds.left, top: r.top - bounds.top, bottom: r.bottom - bounds.top, right: r.right - bounds.left }];
    }));
    svg.replaceChildren();
    for (const n of nodes) for (const key of n.after) {
      const a = positions.get(key), b = positions.get(n.key);
      if (!a || !b) continue;
      const across = Math.abs(b.y - a.y) < 1;
      const mid = (a.bottom + b.top) / 2;
      const r = Math.min(7, Math.abs(b.x - a.x) / 2, (b.top - a.bottom) / 3);
      const turn = Math.sign(b.x - a.x) * r;
      const path = across ? 'M' + a.right + ' ' + a.y + ' H' + (b.left - 4)
        : 'M' + a.x + ' ' + a.bottom + ' V' + (mid - r) +
          ' Q' + a.x + ' ' + mid + ' ' + (a.x + turn) + ' ' + mid +
          ' H' + (b.x - turn) + ' Q' + b.x + ' ' + mid + ' ' + b.x + ' ' + (mid + r) + ' V' + (b.top - 4);
      const tip = across ? 'M' + (b.left - 8) + ' ' + (b.y - 4) + ' l4 4 -4 4'
        : 'M' + (b.x - 4) + ' ' + (b.top - 8) + ' l4 4 4 -4';
      for (const d of [path, tip]) {
        const line = document.createElementNS(ns, 'path');
        line.setAttribute('d', d);
        line.setAttribute('class', 'wg-' + n.tone + (d === tip ? ' wg-arrow' : ''));
        svg.append(line);
      }
    }
  }
  const observer = new ResizeObserver(() => {
    if (!board.isConnected) { observer.disconnect(); return; }
    if (board.clientWidth) paint();
  });
  observer.observe(board);
}

// Preserve an explicit selection across workspace refreshes. With no selection,
// the inspector follows the next outstanding gate as fresh receipts arrive.
let selection = {};
function renderPanel(graph, ui, mode) {
  const { el, icon, button } = ui;
  const { nodes, overall, focus } = graph;
  const full = mode === 'page';
  const compact = mode === 'compact';
  if (selection.source !== graph.source) selection = { source: graph.source };
  const buttons = new Map();
  const badge = node => el('span', { class: 'wg-label wg-' + node.tone }, icon(symbols[node.tone], 14), node.label);
  const target = (href, text, style = 'wg-link') => el('a', { href, class: style }, text, icon('arrow', 15));
  const pending = nodes.filter(n => n.tone === 'waiting').length;
  const linkName = focus.number ? 'Open change' : focus.href?.startsWith('#run/') ? 'Open run' : 'Open case';
  const summary = el('div', { class: 'wg-summary wg-' + overall.tone },
    icon(symbols[overall.tone], 18),
    el('div', {}, el('strong', {}, focus.number && focus.tone === overall.tone ? 'Change ' + focus.number + ' · ' + focus.label : overall.label),
      el('span', {}, overall.detail)),
    focus.href && focus.href !== location.hash && target(focus.href, linkName));
  const board = el('div', { class: 'wg-board', role: 'group', 'aria-label': 'Work dependencies' });
  const inspector = el('div', { class: 'wg-inspector', 'aria-live': 'polite' });
  const layout = el('div', { class: 'wg-layout' });
  const view = el('section', { class: 'panel wg' + (full ? ' wg-full' : ''), 'aria-label': 'Work graph' });
  const stats = el('span', { class: 'wg-progress' }, graph.progress, pending ? ' · ' + pending + ' waiting' : '');
  const header = el('div', { class: 'wg-head' },
    el('h2', {}, icon('graph', 19), 'Work graph'), badge(overall), stats);
  const toolbar = el('div', { class: 'wg-tools' });
  if (!full) toolbar.append(target(graph.view, compact || mode === 'failed' ? 'View graph' : 'Expand graph', 'wg-expand'));
  header.append(toolbar);
  view.append(header);
  if (mode === 'failed') return view;
  view.append(summary);
  if (compact) {
    if (graph.source !== graph.href) stats.prepend(el('a', { class: 'wg-parent', href: graph.href }, graph.title), ' · ');
    return view;
  }

  function inspect(node, interacted = false) {
    if (interacted) {
      selection.key = node === focus ? undefined : node.key;
      selection.open = false;
    }
    for (const [key, control] of buttons) control.setAttribute('aria-pressed', String(node.key === key));
    const history = node.attempts?.length > 1 && el('div', { class: 'wg-attempts' },
      el('strong', {}, node.attempts.length + (node.key === 'brief' ? ' planning attempts' : ' attempts')),
      node.attempts.map((a, i) => el('a', { href: a.href, title: displayTime(a.at) },
        (i + 1) + ' · ' + a.label, icon('arrow', 12))));
    const prerequisite = nodes.filter(n => node.after.includes(n.key)).map(n =>
      el('button', { type: 'button', class: 'wg-dep', onclick: () => buttons.get(n.key).click() }, n.number ? n.role : n.title));
    const meta = [node.worker, displayTime(node.at), ...(node.facts || [])].filter(Boolean);
    inspector.replaceChildren(el('div', { class: 'wg-info' },
      el('div', { class: 'wg-detail-title' }, el('strong', {}, node.title), badge(node)),
      meta.length > 0 && el('p', { class: 'wg-meta' }, meta.join(' · ')),
      node.detail !== overall.detail && el('p', {}, node.detail),
      node.gates && el('ol', { class: 'wg-gates', 'aria-label': 'Change requirements' }, node.gates.map(g =>
        el('li', { class: 'wg-label wg-' + g.tone }, icon(symbols[g.tone], 14), g.title,
          el('span', { class: 'wg-sr' }, ' · ' + g.tone)))),
      prerequisite.length > 0 && el('div', { class: 'wg-deps' }, 'Depends on ', prerequisite),
      node.change && el('details', { open: selection.open === node.key, ontoggle: event => { if (view.isConnected) selection.open = event.target.open ? node.key : false; } }, el('summary', {}, 'Scope and verification'),
        el('p', {}, node.change.objective), el('p', {}, node.change.validation),
        el('div', { class: 'scope-paths' }, node.change.files.map(path => el('code', {}, path)))),
      history,
      node.href && node.href !== location.hash && target(node.href, node.href === graph.href ? 'View parent record' : 'View work record')));
    if (interacted && inspector.getBoundingClientRect().top > window.innerHeight - 80) {
      inspector.scrollIntoView({ block: 'nearest', behavior: 'instant' });
    }
  }

  for (const node of nodes) {
    const count = node.attempts?.length || 0;
    const control = el('button', { type: 'button', title: node.title,
      class: 'wg-node wg-' + node.tone + (node.planned ? ' wg-planned' : ''),
      onclick: () => inspect(node, true) },
    el('span', { class: 'wg-node-head' }, el('span', {}, node.role),
      count > 1 && el('span', { class: 'wg-count', title: count + ' attempts' }, icon('refresh', 11), count)),
    el('strong', {}, node.title), el('span', { class: 'wg-node-state' }, badge(node),
      node.pr && el('span', {}, '#' + node.pr)));
    buttons.set(node.key, control);
  }
  const rows = ranks(nodes);
  if (rows) {
    board.classList.add('wg-forks');
    for (const row of rows) board.append(el('div', { class: 'wg-level' }, row.map(n => buttons.get(n.key))));
  } else board.append(...buttons.values());
  const scroll = el('div', { class: 'wg-canvas' }, board);
  layout.append(scroll, inspector);
  view.append(layout);
  connectors(board, nodes, buttons);
  const follow = button('Focus current', () => {
    const control = buttons.get(focus.key);
    inspect(focus, true);
    control.focus({ preventScroll: true });
    control.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, 'quiet compact', 'target');
  follow.title = 'Focus the current step';
  toolbar.prepend(follow);
  inspect(nodes.find(n => n.key === selection.key) || focus);
  return view;
}

export function workPanel(ui, kind, id, mode = 'embedded') {
  const graph = workGraph(ui.state, kind, id);
  return graph && renderPanel(graph, ui, mode);
}

import { requestPanel } from './inbox.js';
export function graphPage(ui, kind, id) {
  const { el, state } = ui;
  const graph = workGraph(state, kind, id);
  if (!graph) return el('div', { class: 'page' }, el('a', { href: '#work' }, '← All work'), el('h1', {}, 'Work graph unavailable'));
  return el('div', { class: 'page wg-page' },
    el('nav', { class: 'wg-nav' }, el('a', { class: 'back-link', href: '#graphs' }, '← Work graphs'),
      el('a', { class: 'back-link', href: graph.source }, kind === 'run' ? 'Open run details' : 'Open case details')),
    el('div', { class: 'eyebrow' }, state.domains.find(d => d.id === graph.domainId)?.name, ' · ORCHESTRATION'),
    el('div', { class: 'wg-heading' }, el('h1', {}, graph.title),
      graph.source !== graph.href && el('a', { class: 'button secondary compact', href: graph.href }, 'Open parent')),
    requestPanel(ui, kind, id), renderPanel(graph, ui, 'page'));
}

export function graphRows({ state, el, icon }, project, filter) {
  const tones = { active: ['active', 'waiting'], review: ['review'], attention: ['blocked'], finished: ['done'] };
  return graphIndex(state, project).filter(g => filter === 'all' || tones[filter]?.includes(g.overall.tone)).map(g => {
    const domain = state.domains.find(d => d.id === g.domainId);
    return el('a', { class: 'work-row wg-record', href: g.view },
      el('span', { class: 'work-row-icon' }, icon('graph', 19)),
      el('div', { class: 'work-row-info' }, el('strong', {}, g.title),
        el('span', {}, [domain?.name, g.progress, g.focus.number && g.focus.role].filter(Boolean).join(' · '))),
      el('span', { class: 'wg-track', 'aria-hidden': 'true' },
        g.nodes.map(n => el('span', { class: 'wg-' + n.tone, title: n.title + ' · ' + n.label }))),
      el('span', { class: 'wg-label wg-' + g.overall.tone }, icon(symbols[g.overall.tone], 14), g.overall.label),
      icon('chevron', 17));
  });
}
