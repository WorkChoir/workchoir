import { backlogView } from './planning.js';
import { lifecycleView } from './lifecycle.js';
import { guideView } from './guide.js';

const views = { domain: 'Overview', ask: 'Ask', skills: 'Skills', backlog: 'Backlog', lifecycles: 'Lifecycles', guide: 'Guide', goals: 'Goals & lessons' };
export function domainTabs(el, domainId, current) {
  return el('nav', { class: 'domain-tabs', 'aria-label': 'Domain sections' },
    Object.entries(views).map(([view, title]) => el('a', { href: '#' + view + '/' + encodeURIComponent(domainId),
      'aria-current': current === view ? 'page' : undefined }, title)));
}

// All reads and commands go through the local session. Keep the command key
// stable for an ambiguous transport failure, but never replay another payload.
export function workspacePage(ui, domain, view) {
  const { el, api, button, state, setupShell, setupField, toast, errorPanel, heading, fileBase64 } = ui;
  const path = '/api/domains/' + encodeURIComponent(domain.id) + '/';
  const deepLink = location.hash.split('/')[2];
  const body = el('div', { class: 'domain-content' }, el('p', { role: 'status' }, 'Loading ' + views[view].toLowerCase() + '…'));
  const root = el('div', { class: 'page domain-page work-hub' },
    el('a', { class: 'back-link', href: '#domain/' + domain.id }, '← ' + domain.name),
    domainTabs(el, domain.id, view), body);
  const post = (area, action, input, key) => api(path + area + '/' + action, {
    method: 'POST', body: JSON.stringify(input), headers: { 'Idempotency-Key': key || crypto.randomUUID() }
  });
  const control = (type, value = '', attrs = {}) => {
    const field = el(type === 'textarea' ? 'textarea' : 'input', type === 'textarea' ? { rows: 3, ...attrs } : { type, ...attrs });
    if (type === 'checkbox') field.checked = Boolean(value);
    else if (type !== 'file') field.value = value ?? '';
    return field;
  };
  const select = (items, value, attrs = {}) => {
    const field = el('select', attrs, items.map(item => {
      const [id, label] = Array.isArray(item) ? item : [item.id, item.name ?? item.title];
      return el('option', { value: id }, label);
    }));
    if (value != null) field.value = value;
    return field;
  };
  const row = (...items) => el('div', { class: 'hub-row' }, ...items);
  const text = message => el('p', { class: 'hub-copy' }, message);
  const badge = value => el('span', { class: 'hub-badge', 'data-state': value }, ui.labelFor(value));
  const card = (...children) => el('section', { class: 'panel hub-card' }, children);
  const link = (to, label) => el('a', { class: 'text-link', href: to }, label);
  const check = (label, field) => el('label', { class: 'hub-check' }, field, label);
  const date = value => value ? new Date(value).toLocaleString() : 'Not yet checked';
  const actions = (label, action, style = 'secondary compact', symbol) => button(label, async event => {
    const target = event.currentTarget;
    if (target.disabled) return;
    target.disabled = true;
    try { await action(); } catch (error) { toast(error.message, true); } finally { target.disabled = false; }
  }, style, symbol);
  function form(title, description, fields, submitLabel, save) {
    const { dialog, content } = setupShell(title, description);
    const openingHash = location.hash;
    const errors = el('div', { role: 'alert' });
    const submit = el('button', { type: 'submit', class: 'button primary' }, submitLabel);
    let intent, key;
    content.append(el('form', { class: 'hub-form', onsubmit: async event => {
      event.preventDefault();
      if (submit.disabled) return;
      errors.replaceChildren();
      submit.disabled = true;
      dialog.setAttribute('aria-busy', 'true');
      try {
        const keepOpen = await save((area, action, input) => {
          const next = JSON.stringify([area, action, input]);
          if (next !== intent) { key = crypto.randomUUID(); intent = next; }
          return post(area, action, input, key);
        });
        if (keepOpen === true) return;
        // Keep the modal over the old snapshot until the saved sources are
        // visible. A late redraw can otherwise interrupt the next question.
        if (!root.isConnected || location.hash !== openingHash) {
          dialog.close();
          return;
        }
        try { await ui.reloadWorkspace(); }
        catch (error) { toast(error.message, true); }
        await load(true, true);
        dialog.close('workspace-ready');
      } catch (error) { errors.replaceChildren(errorPanel(error)); }
      finally { dialog.removeAttribute('aria-busy'); submit.disabled = false; }
    } }, fields, errors, el('div', { class: 'setup-actions' }, button('Cancel', () => {
      if (!submit.disabled) dialog.close();
    }), submit)));
    return content;
  }
  async function files(inputs) {
    const selected = inputs.flatMap(input => [...input.files]);
    const limits = state.contextLimits;
    if (!selected.length) throw new Error('Choose files or a folder to read.');
    if (selected.length > limits.maxFiles || selected.some(f => f.size > limits.maxFileBytes) ||
      selected.reduce((sum, f) => sum + f.size, 0) > limits.maxTotalBytes) throw new Error('Choose a smaller set of source files.');
    return Promise.all(selected.map(async file => ({ path: file.webkitRelativePath || file.name, contentBase64: await fileBase64(file) })));
  }
  const section = (title, description, ...buttons) => heading(domain.name.toUpperCase(), title, description, row(buttons));
  const ctx = { ...ui, domain, view, deepLink, body, root, post, form, files, section,
    select, control, link, row, text, badge, card, check, date, actions, field: setupField, load,
    squads: state.squads.filter(s => s.domainId === domain.id), apiGet: area => api(path + area),
    repositoryList: domain.resources.filter(r => r.kind === 'repository' && r.enabled !== false) };
  let sequence = 0, signature;
  async function load(quiet = false, force = false) {
    const request = ++sequence;
    if (force) {
      ctx.domain = state.domains.find(item => item.id === domain.id) ?? domain;
      ctx.squads = state.squads.filter(s => s.domainId === domain.id);
      ctx.repositoryList = ctx.domain.resources.filter(r => r.kind === 'repository' && r.enabled !== false);
    }
    const guide = view === 'guide';
    if (guide && ctx.domain.enabled === false && !ctx.domain.guideEnabled) {
      body.replaceChildren(card(el('h2', {}, 'Guide unavailable'), text(ctx.domain.disabledReason || 'This Domain is disabled.')));
      return;
    }
    try {
      const [plan, extra, documentation] = await Promise.all([api(path + (view === 'goals' ? 'persistent' : 'planning')), guide ? api(path + 'guide') : null,
        guide ? api(path + 'documentation') : null]);
      if (request !== sequence || !root.isConnected) return;
      const next = JSON.stringify([plan, extra, documentation]);
      if (quiet && !force && signature === next) return;
      signature = next;
      const goalsView = view === 'goals' ? (await import('./persistent.js')).goalsView : null;
      const draw = { backlog: backlogView, lifecycles: lifecycleView, guide: guideView, goals: goalsView }[view];
      // Re-render when sources change so withdrawn passages disappear. Restore
      // only the owner's inputs, never the previous answer or source content.
      const inputs = quiet ? [...body.querySelectorAll('input[type=search], .doc-chat input[type=checkbox], .plan-filters select, select[aria-label="Starting point"]')]
        .map(field => ({ label: field.getAttribute('aria-label'), value: field.value, checked: field.checked, focused: field === document.activeElement })) : [];
      body.replaceChildren(draw({ ...ctx, ...plan, guide: extra, documentation }));
      for (const { label, value, checked, focused } of inputs) {
        const field = [...body.querySelectorAll('[aria-label]')].find(item => item.getAttribute('aria-label') === label);
        if (!field || (field.options && ![...field.options].some(o => o.value === value))) continue;
        field.value = value;
        if (field.type === 'checkbox') field.checked = checked;
        field.dispatchEvent(new Event(field.options ? 'change' : 'input'));
        if (focused) field.focus({ preventScroll: true });
      }
    } catch (error) {
      if (request === sequence) { signature = null; body.replaceChildren(errorPanel(error, () => load())); }
    }
  }
  root.checkChanges = force => body.querySelector('.doc-chat[aria-busy=true]') ? undefined : load(true, force);
  load();
  return root;
}
