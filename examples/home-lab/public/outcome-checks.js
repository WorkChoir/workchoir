const path = '/api/outcome-checks';
const when = at => new Date(at).toLocaleString();

// Only enumerated decision inputs may leave the workspace. Older receipts
// without the original revision requirement cannot be reproduced safely.
export function outcomeTestExample(receipt) {
  if (receipt?.method !== 'web' || !receipt.facts || typeof receipt.requireRevision !== 'boolean') return;
  const { content, deployment = 'unknown' } = receipt.facts;
  if (![content, deployment, receipt.status].every(value => ['match', 'mismatch', 'unknown'].includes(value))) return;
  return { format: 'workchoir.eval/v1', input: { content, deployment, requireRevision: receipt.requireRevision }, expected: receipt.status };
}

export function outcomePanel(ui, subject) {
  const { state, el, button, api, workspaceAction, setupShell } = ui;
  const { domainId, caseId, outcomeId, stageId, deliverables = [] } = subject;
  const checks = (state.outcomeChecks || []).filter(c => c.domainId === domainId &&
    (caseId ? c.caseId === caseId : c.outcomeId === outcomeId && c.stageId === stageId));
  const item = caseId && state.cases?.find(record => record.id === caseId && record.projectId === domainId);
  const readOnly = item?.historyConflict || item?.continuedBy || checks.some(c => c.readOnly);
  if (readOnly && !checks.length) return null;
  const targets = (state.outcomeTargets || []).filter(t => t.domainId === domainId);
  const option = (value, label, selected) => el('option', { value, selected: value === selected }, label);
  const field = (label, node) => el('label', { class: 'outcome-field' }, label, node);
  const tick = (label, node) => el('label', { class: 'outcome-tick' }, node, label);

  function saveDialog(title, description, fields, label, payload) {
    const { dialog, content } = setupShell(title, description);
    const errors = el('p', { role: 'alert' });
    const save = el('button', { type: 'submit', class: 'button primary' }, label);
    const form = el('form', { class: 'outcome-form' }, fields, errors, save);
    content.append(form);
    let command, key;
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      errors.textContent = '';
      dialog.setAttribute('aria-busy', 'true');
      save.disabled = true;
      try {
        const input = payload();
        const body = JSON.stringify(input);
        if (body !== command) { command = body; key = crypto.randomUUID(); }
        await workspaceAction(path, input, 'Check updated.', key);
        if (content.isConnected) dialog.close();
      } catch (error) { errors.textContent = error.message; }
      finally { save.disabled = false; if (content.isConnected) dialog.removeAttribute('aria-busy'); }
    };
    form.querySelector('input,select,textarea,button')?.focus();
  }

  const identify = c => ({ domainId, checkId: c.id, expectedRevision: c.revision, expectedSubjectRevision: c.subjectRevision });
  function define(c) {
    const title = el('input', { required: true, maxlength: 150, value: c?.title, placeholder: 'Reader sees the new heading' });
    const expected = el('textarea', { required: true, rows: 2, maxlength: 500 }, c?.expected);
    const required = el('input', { type: 'checkbox', checked: c?.required ?? true });
    const method = el('select', {}, option('manual', 'Manual', c?.method), option('web', 'Public page', c?.method));
    const note = el('textarea', { rows: 2, required: true, maxlength: 1000 });
    const deliverable = el('select', {}, option('', 'Whole stage'), deliverables.map(d => option(d.id, d.name)));
    const target = el('select', { required: true }, targets.map(t => option(t.id, t.url, c?.targetId)));
    const revision = el('input', { type: 'checkbox', checked: c?.requireRevision });
    const pull = el('input', { type: 'number', min: 1, step: 1, required: Boolean(outcomeId), value: c?.pullNumber });
    const grant = el('select', { required: true });
    const detail = el('div', { class: 'outcome-form' });
    const selected = () => targets.find(t => t.id === target.value);
    const name = id => state.agents?.find(a => a.id === id)?.name || 'Unknown Agent';
    function configure() {
      detail.replaceChildren();
      if (method.value !== 'web') {
        detail.append('Describe the evidence you expect. Record your observation separately.');
        return;
      }
      const t = selected();
      detail.append(field('Approved URL', target));
      if (!t) {
        detail.append('No public target is configured. Add a scoped outcome target on the host or record a manual check.');
        return;
      }
      detail.append(t.browser ? 'Enter the exact H1. Check static snapshots at 390 and 1280 pixels without scripts or external styles.'
        : 'Enter the exact H1 in the public HTML. This tests static source text only.');
      if (!t.repositoryBindingId) return;
      detail.append(tick('Also require the deployed Git revision', revision));
      if (!revision.checked) return;
      detail.append(field(caseId ? 'External PR number (leave empty for a WorkChoir merge)' : 'External PR number', pull));
      if (t.toolId) {
        grant.replaceChildren(...t.grants.map(g => option(g.agentId, name(g.agentId) + ' · ' + g.title, c?.agentId)));
        detail.append(field('Production read grant', grant));
        if (!t.grants.length) detail.append('Grant a Developer access to this Vercel host in Team & tools first.');
      }
    }
    method.onchange = target.onchange = revision.onchange = configure;
    configure();
    saveDialog(c ? 'Revise check' : 'Add check', c ? 'A revision keeps prior observations in history and requires a fresh check.'
      : 'Choose the evidence that will demonstrate the result. Saving this requirement makes no external request.',
    [field('Check name', title), field('Expected result', expected), !c && deliverables.length > 0 && field('Applies to', deliverable),
      tick('Required for verification', required), field('Method', method), detail, c && field('Reason for revision', note)], 'Save check', () => {
      const t = selected();
      const access = t?.grants.find(g => g.agentId === grant.value);
      const verify = Boolean(revision.checked && t?.repositoryBindingId);
      return {
        ...(c ? { ...identify(c), action: 'revise', note: note.value }
          : { action: 'create', domainId, caseId, outcomeId, stageId, expectedRevision: subject.expectedRevision, deliverableId: deliverable.value || undefined }),
        title: title.value, expected: expected.value, required: required.checked, method: method.value,
        ...(method.value === 'web' && { targetId: target.value, requireRevision: verify,
          ...(verify && pull.value && { pullNumber: Number(pull.value) }),
          ...(verify && access && { agentId: access.agentId, grantRevision: access.revision }) })
      };
    });
  }

  function record(c) {
    const status = el('select', { required: true }, option('unknown', 'Unknown'), option('match', 'Match'), option('mismatch', 'Mismatch'));
    const note = el('textarea', { required: true, rows: 3, maxlength: 2000, placeholder: 'What did you observe and where? Exclude private information.' });
    const date = el('input', { type: 'datetime-local', max: new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 16) });
    saveDialog('Record observation', c.expected, [field('Result', status), field('Evidence', note), field('Observed at (local time, defaults to now)', date)],
      'Save observation', () => ({ ...identify(c), action: 'record', status: status.value, note: note.value,
        observedAt: date.value ? new Date(date.value).toISOString() : undefined }));
  }

  function read(c) {
    const t = targets.find(t => t.id === c.targetId);
    saveDialog('Confirm one read', 'Only this request is authorized. It cannot change a deployment or approve work.',
      [el('strong', {}, c.url), 'Expected H1 · ' + c.expected,
        t?.browser ? 'Store two offline static previews. Scripts and external styles are excluded.' : 'Check static HTML only.',
        c.requireRevision && ('Read GitHub Actions and deployments for ' + t.repositoryBindingId + ' · ' + t.environment +
          (c.pullNumber ? ' · PR #' + c.pullNumber : ' · approved merge') + (t.pages ? ' · GitHub Pages' : '') + (t.toolId ? ' · Vercel production alias' : ''))],
      'Run check', () => ({ ...identify(c), action: 'read', approved: true }));
  }

  const facts = data => data && el('dl', { class: 'outcome-facts' },
    [['Heading', data.content], ['Provenance', data.deployment], ['Expected SHA', data.expectedSha], ['Served SHA', data.servedSha],
      ['Actions run', data.runId && '#' + data.runId + ' · ' + data.build], ['Rollout', data.rollout], ['Environment SHA', data.deploymentSha],
      ['GitHub Pages', data.pages], ['Pages SHA', data.pagesSha], ['Vercel', data.alias && data.alias + ' · ' + data.aliasState]]
      .filter(([, value]) => value).map(([label, value]) => [el('dt', {}, label), el('dd', {}, value)]));
  async function history(c) {
    const { content } = setupShell('Check history', c.title);
    const url = path + '/' + encodeURIComponent(c.id);
    try {
      const { check } = await api(url);
      for (const receipt of check.observations.reverse()) {
        const row = el('article', { class: 'outcome-item' }, el('strong', {}, when(receipt.observedAt) + ' · ' + receipt.status),
          el('p', {}, receipt.expected), el('p', {}, receipt.reason), facts(receipt.facts));
        for (const image of receipt.captures || []) {
          const label = image.width + 'px preview';
          const show = button('View ' + label, async () => {
            try {
              const { content: bytes } = await api(url + '/' + image.id);
              show.replaceWith(el('img', { src: 'data:image/jpeg;base64,' + bytes, alt: label + ' at ' + when(receipt.observedAt) }));
            } catch { show.textContent = 'Preview unavailable'; show.disabled = true; }
          });
          row.append(show);
        }
        const example = outcomeTestExample(receipt);
        if (example) row.append(button('Export test example', () => {
          const objectUrl = URL.createObjectURL(new Blob([JSON.stringify(example, null, 2)], { type: 'application/json' }));
          el('a', { href: objectUrl, download: 'workchoir-eval.json' }).click();
          setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
        }, 'secondary compact', 'download'));
        content.append(row);
      }
    } catch (error) { content.textContent = error.message; }
  }

  return el('section', { class: 'panel outcome-panel', 'data-outcomes': true, 'aria-label': 'Outcome checks' },
    el('div', { class: 'outcome-row' }, el('h3', {}, 'Outcome checks'), !readOnly && button('Add check', () => define(), 'secondary compact', 'plus')),
    !checks.length && el('p', {}, 'Verify what reached users. Add a manual receipt or check a configured public page.'),
    checks.map(c => el('article', { class: 'outcome-item' },
      el('div', { class: 'outcome-row' }, el('strong', {}, c.title),
        el('span', { class: 'outcome-verdict', 'data-result': c.status }, c.status + ' · ' + (c.required ? 'Required' : 'Optional'))),
      el('p', {}, c.method === 'manual' ? 'Owner observation' : c.url, c.observedAt && ' · ' + when(c.observedAt),
        c.deliverableId && ' · ' + (deliverables.find(d => d.id === c.deliverableId)?.name || c.deliverableId)),
      el('p', {}, 'Expected · ', c.expected), el('p', {}, c.reason), facts(c.facts), el('p', {}, c.nextAction),
      el('div', { class: 'outcome-actions' },
        !readOnly && !c.accessChanged && (c.method === 'web' ? button('Check now', () => read(c), 'primary compact')
          : button('Record observation', () => record(c), 'primary compact')),
        c.observationCount > 0 && button('History (' + c.observationCount + ')', () => history(c), 'secondary compact'),
        !readOnly && button('Revise check', () => define(c), 'secondary compact')))));
}
