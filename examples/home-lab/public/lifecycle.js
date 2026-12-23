// The same graph renders editable drafts, activated revisions and live Cases.
// Keep node labels and prerequisites readable without the decorative SVG.
export function pathDiagram(c, definition, live, focus, onPick) {
  const { el, badge, button } = c;
  const stages = definition.stages;
  const depth = new Map(), levels = [];
  let unresolved = stages.slice();
  while (unresolved.length) {
    const ready = unresolved.filter(s => s.dependsOn.every(id => depth.has(id)));
    const group = ready.length ? ready : unresolved;
    for (const stage of group) depth.set(stage.id, levels.length);
    levels.push(group);
    unresolved = unresolved.filter(s => !group.includes(s));
  }
  const nodes = new Map();
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('aria-hidden', 'true');
  const graph = el('div', { class: 'path-graph' }, svg, levels.map((level, i) =>
    el('div', { class: 'path-level' }, level.map(stage => {
      const current = live?.stages.find(item => item.id === stage.id);
      const node = onPick ? button('', () => onPick(stage.id), 'path-node') : el('div', { class: 'path-node' });
      if (onPick) node.setAttribute('aria-pressed', String(stage.id === focus));
      node.dataset.status = current?.status ?? '';
      const number = stages.indexOf(stage) + 1;
      const previous = stage.dependsOn.map(id => stages.findIndex(item => item.id === id) + 1).join(', ');
      node.append(el('div', { class: 'path-number' }, String(number).padStart(2, '0'), current ? badge(current.status) :
        el('span', {}, stage.branch ? 'Choice · ' + stage.branch : stage.required ? 'Required' : 'Optional')),
      el('strong', {}, stage.name || 'Untitled stage'),
      el('small', {}, [stage.owner || 'Owner', stage.review && 'Review', previous && 'After ' + previous].filter(Boolean).join(' · ')));
      nodes.set(stage.id, node);
      return node;
    }))));
  function connect() {
    const bounds = graph.getBoundingClientRect();
    svg.replaceChildren();
    for (const stage of stages) {
      const end = nodes.get(stage.id).getBoundingClientRect();
      for (const before of stage.dependsOn) {
        if (!nodes.has(before) || depth.get(before) >= depth.get(stage.id)) continue;
        const start = nodes.get(before).getBoundingClientRect();
        const x = start.right - bounds.left, y = start.top + start.height / 2 - bounds.top;
        const a = end.left - bounds.left, b = end.top + end.height / 2 - bounds.top;
        const mid = (a + x) / 2;
        const path = document.createElementNS(svg.namespaceURI, 'path');
        path.setAttribute('d', 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + b + ' ' + a + ' ' + b + ' m-5 -4 l5 4 -5 4');
        svg.append(path);
      }
    }
  }
  const observer = new ResizeObserver(() => {
    if (!graph.isConnected) { observer.disconnect(); return; }
    connect();
  });
  observer.observe(graph);
  return el('div', { class: 'path-scroll', tabindex: '0', role: 'region', 'aria-label': 'Lifecycle diagram' }, graph);
}

function edit(c, draft, prior) {
  const { el, field, control, select, check, button, row, form, squads, text } = c;
  const { stages } = draft;
  const title = control('text', draft.name, { required: true, maxlength: 160 });
  const goal = control('textarea', draft.objective, { maxlength: 4000 });
  const graph = el('div'), editor = el('div', { class: 'stage-editor' });
  const workflows = c.state.domainWorkflows.filter(w => w.domainId === c.domain.id && w.activeRevisionId);
  let current = stages[0].id;
  function showGraph() {
    graph.replaceChildren(pathDiagram(c, draft, null, current, id => { current = id; draw(); }));
  }
  function bind(label, item, key, required = false, hint = '') {
    const input = control(key === 'evidence' ? 'textarea' : 'text', item[key], { required,
      maxlength: key === 'evidence' ? 1500 : key === 'owner' || key === 'branch' ? 100 : 160 });
    input.oninput = () => { item[key] = input.value; if (key !== 'evidence') showGraph(); };
    return field(label, input, hint);
  }
  function toggle(label, item, key) {
    const box = control('checkbox', item[key]);
    box.onchange = () => { item[key] = box.checked; showGraph(); };
    return check(label, box);
  }
  function membership(label, list, id) {
    const box = control('checkbox', list.includes(id));
    box.onchange = () => {
      if (box.checked) list.push(id); else list.splice(list.indexOf(id), 1);
      showGraph();
    };
    return check(label, box);
  }
  function remove(stage) {
    stages.splice(stages.indexOf(stage), 1);
    for (const s of stages) s.dependsOn = s.dependsOn.filter(id => id !== stage.id);
    current = stages[0].id; draw();
  }
  function draw() {
    showGraph();
    const stage = stages.find(s => s.id === current);
    const squad = select([['', 'No Squad'], ...squads], stage.squadId || '');
    squad.onchange = () => { stage.squadId = squad.value || null; };
    const dependencies = stages.filter(s => s !== stage);
    editor.replaceChildren(
      row(el('h3', {}, 'Stage ' + (stages.indexOf(stage) + 1)), stages.length > 1 && button('Remove stage', () => remove(stage), 'quiet compact')),
      el('div', { class: 'hub-grid' }, bind('Stage name', stage, 'name', true), bind('Accountable owner', stage, 'owner', true),
        field('Responsible Squad', squad), bind('Choice group', stage, 'branch', false, 'Give alternative stages the same short ID and prerequisites.')),
      row(toggle('Required stage', stage, 'required'), toggle('Owner review', stage, 'review')),
      bind('What evidence will prove this stage?', stage, 'evidence'),
      dependencies.length && stages.length > 1 ? el('fieldset', {}, el('legend', {}, 'Wait for these stages'), row(dependencies.map(s =>
        membership(s.name, stage.dependsOn, s.id)))) : null,
      workflows.length ? el('fieldset', {}, el('legend', {}, 'Workflows'), row(workflows.map(w =>
        membership(w.activeDefinition?.name || w.name, stage.workflowIds, w.id)))) : text('Manual stage. Activate a Domain workflow to attach it here.'),
      row(el('h3', {}, 'Deliverables'), button('Add deliverable', () => {
        stage.deliverables.push({ id: crypto.randomUUID(), name: '', required: true, evidence: '' }); draw();
      }, 'secondary compact', 'plus')),
      stage.deliverables.map((item, index) => el('div', { class: 'deliverable' },
        el('div', { class: 'hub-grid' }, bind('Deliverable ' + (index + 1), item, 'name', true), bind('Completion evidence', item, 'evidence')),
        row(toggle('Required for completion', item, 'required'), button('Remove', () => { stage.deliverables.splice(index, 1); draw(); }, 'quiet compact')))));
    requestAnimationFrame(() => graph.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' }));
  }
  function addStage() {
    const stage = { id: crypto.randomUUID(), name: 'New stage', owner: 'Owner', review: false, required: true,
      dependsOn: [current], workflowIds: [], deliverables: [], evidence: '' };
    stages.push(stage);
    current = stage.id; draw();
  }
  const auto = control('checkbox', Boolean(draft.autoSelect));
  const issue = control('text', draft.autoSelect?.issue, { maxlength: 200 });
  const limit = control('number', draft.autoSelect?.limit ?? 1, { min: 1, max: 1000 });
  const expiry = control('datetime-local');
  if (draft.autoSelect) {
    const d = new Date(draft.autoSelect.expiresAt);
    expiry.value = new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  }
  const rules = el('div', { class: 'hub-grid' }, field('Exact issue', issue), field('Maximum cases', limit), field('Expires at', expiry));
  auto.onchange = () => { rules.hidden = !auto.checked; for (const field of [issue, limit, expiry]) field.required = auto.checked; };
  auto.onchange();
  form('Edit lifecycle', 'Select a stage in the diagram to change its evidence, dependencies and work.', [
    el('div', { class: 'hub-grid' }, field('Lifecycle name', title), field('Objective', goal)), graph,
    row(button('Add stage', addStage, 'secondary compact', 'plus'), text('New stages follow the selected stage. Edit prerequisites for parallel paths.')),
    editor, check('Allow automatic selection for matching ideas', auto), rules
  ], 'Save draft', async send => {
    const autoSelect = auto.checked ? { issue: issue.value, limit: Number(limit.value), expiresAt: new Date(expiry.value).toISOString() } : null;
    await send('planning', 'draft', { definition: { name: title.value, objective: goal.value, stages, autoSelect },
      ...(prior && { lifecycleId: prior.id, expectedRevision: prior.revision }) });
    c.toast('Draft saved. Preview the paths before activation.');
  });
  draw();
}

function author(c) {
  const prompt = c.control('textarea', '', { rows: 4, maxlength: 4000, required: true, placeholder: 'Research → Write → Review → Verify publication' });
  c.form('New lifecycle', 'Describe how work moves through this Domain. I’ll turn each step into an editable stage.',
    [c.field('Describe the work', prompt, 'Use arrows, “then” or one stage per line. A local rule creates the first draft.')],
    'Build diagram', async send => {
      const { definition } = await send('planning', 'chat', { prompt: prompt.value });
      edit(c, definition);
      return true;
    });
}

async function preview(c, lifecycle) {
  const { el, text, form, row, date, badge, state } = c;
  const target = { lifecycleId: lifecycle.id, expectedRevision: lifecycle.revision };
  const result = await c.post('planning', 'preview', target);
  const { definition, digest } = result;
  const rule = definition.autoSelect;
  form('Preview lifecycle', 'New selections will use this version. Existing Cases keep their reviewed paths.', [
    pathDiagram(c, definition), el('h3', {}, definition.name), text(definition.objective),
    definition.stages.map(stage => el('div', { class: 'deliverable' },
      row(el('strong', {}, stage.name), badge(stage.required ? 'required' : 'optional'), stage.review && badge('owner review')),
      text([stage.owner, c.squads.find(s => s.id === stage.squadId)?.name, stage.evidence].filter(Boolean).join(' · ')),
      stage.deliverables.map(d => text(d.name + ' · ' + (d.required ? 'Required' : 'Optional') + ' · ' + d.evidence)),
      (result.pins || []).filter(p => p.stageId === stage.id).map(p => el('div', {},
        el('strong', {}, state.domainWorkflows.find(w => w.id === p.workflowId)?.activeDefinition?.name || p.workflowId),
        p.agents.map(a => text((state.agents.find(t => t.id === a.agentId)?.name || a.agentId) + ' · ' + a.capabilities.join(', '))))))),
    rule ? c.dataNotice('Automatic selection will start up to ' + rule.limit + ' cases matching “' + rule.issue + '” until ' + date(rule.expiresAt) + '.')
      : text('The owner chooses each idea. External effects require their own authorization.')
  ], 'Activate version', async send => {
    await send('planning', 'activate', { ...target, digest });
    c.toast('Lifecycle activated.');
  });
}

export function lifecycleView(c) {
  const { el, section, actions, card, badge, text, row, lifecycles } = c;
  const create = actions('New lifecycle', () => author(c), 'primary', 'plus');
  const starter = c.select(c.templates.map(t => [t.name, t.name]), null, { 'aria-label': 'Starting point' });
  const description = text(c.templates[0].objective);
  starter.onchange = () => { description.textContent = c.templates[starter.selectedIndex].objective; };
  return el('div', {}, section('Lifecycles', 'Define the milestones that prove an outcome, from first decision to delivery.', create),
    card(el('h3', {}, 'When do I need a Lifecycle?'),
      text('Use one when Cases follow the same milestones. For a website fix, a Workflow can investigate a stale deployment and prepare a patch. The Lifecycle keeps the Case open until someone verifies the public page.'),
      el('div', { class: 'talk-path' }, ['Issue confirmed', 'Fix reviewed', 'Live page verified'].map(title => el('span', {}, title))),
      text('A stage can require human review, a wait or several Workflows. For a single question or one-time plan, start with Ask.')),
    card(el('h3', {}, 'Start from a template'), description, row(starter, actions('Use template', () => edit(c, structuredClone(c.templates[starter.selectedIndex]))))),
    !lifecycles.length && card(c.empty('Design your first path', 'Start with a description, then edit the diagram and preview the decisions.')),
    lifecycles.map(l => card(
      row(el('h2', {}, l.name), badge(l.activeRevisionId ? 'active' : 'draft'), l.version > 0 && badge('v' + l.version)),
      text(l.definition.objective), pathDiagram(c, l.definition),
      row(actions('Edit draft', () => edit(c, structuredClone(l.definition), l)),
        actions('Preview', () => preview(c, l), 'primary compact'),
        l.activeDefinition?.autoSelect && !l.revoked && actions('Disable automatic selection', async () => {
          await c.post('planning', 'revoke', { lifecycleId: l.id, expectedRevision: l.revision });
          await c.load();
        })),
      l.activeDefinition && el('details', {}, el('summary', {}, 'Active version'), pathDiagram(c, l.activeDefinition)))));
}
