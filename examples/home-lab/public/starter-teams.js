// Both onboarding and an existing Domain use the same server-owned catalogue.
export async function openStarterTeam(ui, domainId) {
  const { el, button, api, setupShell, setupField, setupError, reloadWorkspace, render, navigate, toast } = ui;
  const { dialog, content } = setupShell(domainId ? 'Add a starter team' : 'Create a Domain',
    'Choose a starting point. Review each Agent and workflow before activation. You can add another team later.');
  const errors = el('div', { role: 'alert' });
  content.append(el('p', { role: 'status' }, 'Getting starter teams…'), errors);
  let starters;
  try { ({ starters } = await api('/api/starter-teams')); }
  catch (error) { content.replaceChildren(errors); setupError(errors, error); return; }
  if (!dialog.open || !content.isConnected) return;

  const name = el('input', { required: true, maxlength: 100, placeholder: 'A product or body of work' });
  const objective = el('textarea', { required: true, rows: 3, maxlength: 4000, placeholder: 'What should this Domain achieve?' });
  const description = el('textarea', { rows: 2, maxlength: 4000, placeholder: 'Useful context for your team' });
  const provider = el('select', {}, el('option', { value: 'codex' }, 'Codex'), el('option', { value: 'claude' }, 'Claude Code (draft only)'));
  const sources = el('textarea', { rows: 2, placeholder: 'One public HTTPS URL per line' });
  const start = el('button', { type: 'submit', class: 'button primary' });
  const settings = el('div');
  const choices = domainId ? starters : [
    { id: 'blank', name: 'Blank', description: 'Create a Domain and choose the team yourself.' }, ...starters
  ];
  let starterId, busy = false;
  function select(id) {
    starterId = id;
    start.textContent = id === 'blank' ? 'Create Domain' : 'Preview team';
    settings.replaceChildren();
    if (id !== 'blank') settings.append(setupField('Provider for new Agents', provider, 'Docker microVM by default. You can edit each draft before activation.'));
    if (id === 'editorial') settings.append(setupField('Approved research sources (optional)', sources, 'Leave blank to work only from supplied material.'));
  }
  const starterList = el('fieldset', { class: 'starter-list' }, el('legend', {}, 'Starter team'),
    choices.map((item, index) => el('label', {}, el('input', { type: 'radio', name: 'starter', value: item.id,
      'aria-label': item.name, checked: !index, onchange: () => select(item.id) }),
    el('span', {}, el('strong', {}, item.name), item.description))));
  select(choices[0].id);
  const primary = el('form', { class: 'starter-form' },
    !domainId && [setupField('Name', name), setupField('Objective', objective), setupField('Description', description)],
    starterList, settings, errors,
    el('div', { class: 'setup-actions' }, button('Cancel', () => dialog.close()), start));
  content.replaceChildren(primary);
  if (!domainId) name.focus();
  async function submit(action) {
    if (busy) return;
    busy = true;
    errors.replaceChildren();
    dialog.setAttribute('aria-busy', 'true');
    const controls = [...content.querySelectorAll('input, textarea, select, button')].filter(c => !c.disabled);
    controls.forEach(c => { c.disabled = true; });
    try { await action(); }
    catch (error) { setupError(errors, error); }
    finally {
      controls.forEach(c => { c.disabled = false; });
      dialog.removeAttribute('aria-busy');
      busy = false;
    }
  }
  async function finish(id, message) {
    await reloadWorkspace();
    dialog.close();
    if (!domainId) navigate('domain', id);
    render();
    toast(message);
  }
  let blankKey;
  primary.addEventListener('input', () => { blankKey = null; });
  primary.onsubmit = event => {
    event.preventDefault();
    submit(async () => {
      const domain = { name: name.value.trim(), objective: objective.value.trim(), description: description.value.trim() };
      if (starterId === 'blank') {
        blankKey ??= crypto.randomUUID();
        const result = await api('/api/domains', { method: 'POST', headers: { 'Idempotency-Key': blankKey }, body: JSON.stringify(domain) });
        return finish(result.domain.id, 'Domain created.');
      }
      await preview({ starterId, provider: provider.value, ...(domainId ? { domainId } : { domain }),
        sourceUrls: starterId === 'editorial' ? sources.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean) : [] });
    });
  };

  async function preview(input) {
    const { preview: plan } = await api('/api/starter-teams/preview', { method: 'POST', body: JSON.stringify(input) });
    if (!content.isConnected) return;
    const back = button('Back', () => {
      errors.replaceChildren();
      primary.insertBefore(errors, primary.lastElementChild);
      content.replaceChildren(primary);
      start.focus();
    });
    const title = el('h3', { tabindex: '-1' }, plan.name + ' · ' + plan.domain.name);
    const agents = {};
    let changed = false;
    const key = crypto.randomUUID();
    const confirm = button('Install drafts', () => submit(async () => {
      if (changed) {
        const agentIds = Object.fromEntries(Object.entries(agents).filter(([, value]) => value.value).map(([role, select]) => [role, select.value]));
        if (repo.value !== (plan.repositoryBindingId || '')) delete agentIds.developer;
        return preview({ ...input, agentIds, repositoryBindingId: repo.value });
      }
      const result = await api('/api/starter-teams/install', { method: 'POST', headers: { 'Idempotency-Key': key },
        body: JSON.stringify({ ...input, previewDigest: plan.previewDigest }) });
      await finish(result.team.domainId, 'Drafts saved. Choose Inspect plan on each new Agent to review and activate it.');
    }), 'primary');
    confirm.disabled = plan.members.some(m => m.choose);
    const hint = el('p', { role: 'status' }, confirm.disabled ? 'Choose an Agent for each role, then update the preview.' : '');
    function update() {
      changed = true;
      hint.textContent = 'Update the preview to see the revised team and permissions.';
      confirm.disabled = false;
      confirm.textContent = 'Update preview';
    }
    const repo = el('select', { onchange: update },
      el('option', { value: '' }, 'Planning only'), plan.repositories.map(r =>
        el('option', { value: r.id, selected: r.id === plan.repositoryBindingId }, r.name)));
    const member = m => {
      agents[m.role] = el('select', { onchange: update },
        m.choose && el('option', { value: '' }, 'Choose an Agent'),
        m.candidates.map(c => el('option', { value: c.id, selected: c.id === m.agentId }, c.name + ' · ' + c.state)),
        el('option', { value: 'new', selected: !m.agentId && !m.choose }, 'Create a new draft'));
      return el('article', {}, el('h4', {}, m.roleName),
        m.candidates.length ? setupField(m.roleName + ' assignment', agents[m.role]) : el('p', {}, 'New draft · ' + m.name),
        el('p', {}, m.provider + ' · ' + m.runtime),
        el('p', {}, el('strong', {}, 'Skill '), m.skill.name),
        el('p', {}, el('strong', {}, 'Workflow permissions '), m.capabilities.join(', ')),
        m.agentId && el('p', {}, el('strong', {}, 'Existing grants '), m.granted.join(', ')),
        el('details', {}, el('summary', {}, 'Skill instructions'), el('p', {}, m.skill.instructions), el('p', {}, 'Includes ' + m.skill.parts.join(', '))));
    };
    const planBody = plan.installed ? el('p', {}, 'This team is already installed. Open the Domain to review its Agents, Skills and workflows.') : [
      el('p', {}, (plan.squad.id ? 'Reuse ' : 'Create ') + plan.squad.name + ' Squad. Existing Agents keep their assignments and permissions.'),
      starterId === 'software' && plan.repositories.length > 0 && setupField('Direct Developer workflow', repo, 'Choose a repository only to prepare a patch. Applying or releasing a change needs a separate decision.'),
      el('div', { class: 'starter-members' }, plan.members.map(member)),
      el('h4', {}, 'Manual workflows'),
      plan.workflows.map(workflow => el('p', {}, el('strong', {}, workflow.name),
        el('br'), [...workflow.roles.map(role => plan.members.find(m => m.role === role).roleName), 'Owner review'].join(' → '))),
      plan.domain.objective && el('p', {}, el('strong', {}, 'Included Domain objective '), plan.domain.objective),
      el('div', { class: 'starter-notes' },
        el('p', {}, 'New Agents need Docker Sandboxes, a connected model provider and activation. Running workflows requires the durable coordinator. Integrations and MCP tools require separate grants.'),
        starterId === 'software' ? el('p', {}, 'Accepting a design that needs code can start read-only Developer planning with a configured client repository. You can also choose design only. To use Vercel in Ask, enable research.read on the Developer draft before activation.')
          : el('p', {}, plan.sourceUrls.length ? 'Approved research sources · ' + plan.sourceUrls.join(', ') : 'Research uses supplied material only.'),
        el('p', {}, 'Installation saves editable drafts. It starts no jobs, schedules, releases or publications.')),
      hint
    ];
    content.replaceChildren(el('div', { class: 'starter-preview' }, title, planBody, errors,
      el('div', { class: 'setup-actions' }, back, !plan.installed && confirm)));
    title.focus();
  }
}
