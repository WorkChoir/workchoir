import { prefillAsk } from './conversations.js';

// Files are read in this tab only. Return bounded labels rather than commands,
// raw manifests, arbitrary YAML fields or file contents.
export function inferLabels(name, text) {
  const valid = value => typeof value === 'string' && /^[a-z0-9@][a-z0-9@._/ -]{0,80}$/i.test(value);
  let title, hints = [];
  if (name === 'package.json') {
    const pkg = JSON.parse(text);
    if (valid(pkg?.name)) title = pkg.name;
    const checks = ['check', 'verify', 'lint', 'test', 'build', 'typecheck'].filter(k => typeof pkg?.scripts?.[k] === 'string');
    if (checks.length) hints.push('Checks · ' + checks.join(', '));
    if (['react', 'next', 'astro', 'vite', 'vue', 'svelte'].some(k => pkg?.dependencies?.[k] || pkg?.devDependencies?.[k])) hints.push('Target · Web');
  } else if (/\.ya?ml$/i.test(name)) {
    const field = key => text.match(new RegExp('^ *' + key + ': *([^\\r\\n]+)', 'm'))?.[1]?.trim();
    if (/^catalog-info\.ya?ml$/i.test(name)) {
      if (valid(field('name'))) title = field('name');
      if (valid(field('owner'))) hints.push('Owner · ' + field('owner'));
      if (valid(field('type'))) hints.push('Component · ' + field('type'));
    } else if (/^jobs:/m.test(text)) {
      if (valid(field('name'))) hints.push('Workflow · ' + field('name'));
      const checks = new Set([...text.matchAll(/\b(?:npm|pnpm|yarn) (?:run )?(check|verify|lint|test|build|typecheck)\b/g)].map(m => m[1]));
      if (checks.size) hints.push('Checks · ' + [...checks].join(', '));
    }
  } else if (/\.(?:md|txt)$/i.test(name)) {
    const heading = text.match(/^# ([^\r\n]{1,80})$/m)?.[1]?.trim();
    if (valid(heading)) title = heading;
    hints.push('Source · Document');
  }
  if (title) hints.unshift('Name · ' + title);
  return { title, hints };
}

export function setupPage(ui, domainId) {
  const { state, el, button, heading, api, navigate, setupField, reloadWorkspace, errorPanel, renderAgentCard, openStarters } = ui;
  const panel = (...content) => el('section', { class: 'panel setup-sheet' }, ...content);
  const stack = (...items) => el('div', { class: 'setup-stack' }, ...items);
  const row = (...items) => el('div', { class: 'setup-row' }, ...items);
  const note = text => el('p', { class: 'setup-caption' }, text);
  const label = text => el('div', { class: 'eyebrow' }, text);
  const link = (text, href) => el('a', { class: 'text-link', href }, text);
  const col = (...items) => el('div', { class: 'setup-columns' }, ...items);
  const title = text => el('h2', { tabindex: '-1' }, text);
  const pick = (options, selected) => el('select', {}, options.map(([value, name]) =>
    el('option', { value, selected: value === selected }, name)));
  const workType = id => state.workTypes?.find(t => t.id === id);
  const post = (action, data, key = crypto.randomUUID()) => api('/api/setup/' + action, {
    method: 'POST', headers: { 'Idempotency-Key': key }, body: JSON.stringify(data)
  });
  const errors = el('div', { role: 'alert' });
  const workspace = el('div', { class: 'setup-identity' }, 'Opening local workspace…');
  const body = stack();
  const root = el('div', { class: 'page guided-setup' },
    heading('GET STARTED', 'Guided setup', 'Start with one question. See what the team can do before giving it access.'),
    workspace, body, errors);
  let info;
  function show(...items) {
    errors.replaceChildren();
    body.replaceChildren(...items);
    body.querySelector('h2')?.focus({ preventScroll: true });
    if (root.isConnected) root.scrollIntoView({ block: 'start' });
  }
  async function run(action) {
    if (body.inert) return;
    errors.replaceChildren();
    body.inert = true;
    body.setAttribute('aria-busy', 'true');
    try { await action(); }
    catch (error) {
      errors.replaceChildren(errorPanel(error));
      errors.scrollIntoView({ block: 'nearest' });
    } finally { body.inert = false; body.removeAttribute('aria-busy'); }
  }
  const enabled = state.projects.filter(p => p.enabled !== false && !['suspended', 'retired'].includes(p.status));
  const project = id => enabled.find(d => d.id === id);
  async function load(first) {
    info = await api('/api/setup');
    workspace.replaceChildren(el('strong', {}, info.mode + ' · ' + info.name),
      el('span', {}, info.total + (info.total === 1 ? ' Domain' : ' Domains')),
      el('span', {}, info.activity ? 'Last activity ' + new Date(info.activity).toLocaleString() : 'No activity yet'));
    if (first && domainId) {
      if (!project(domainId)) return show(panel(title('Domain unavailable'), button('Back to setup', home)));
      const saved = info.drafts.filter(d => d.data.domainId === domainId);
      if (saved.length) return show(panel(title('Continue in ' + project(domainId).name),
        saved.map(draftRow), button('Start another setup', () => edit({ domainId })), button('Back to setup', home)));
      return edit({ domainId });
    }
    home();
  }
  const back = () => button('Back to setup', () => run(() => load(false)), 'secondary compact');
  function reconnect() {
    const check = el('div', { role: 'status' });
    return el('details', { class: 'setup-help' }, el('summary', {}, 'Reconnect existing workspace'),
      stack(note('If your Domains are missing, pause here. Check the original launcher’s HOMELAB_DATA_DIR and HOMELAB_CONFIG, then run npm run status -- --json with those settings.'),
        info.reconnect.length ? info.reconnect.map(item => row(button('Check ' + item.name, () => run(async () => {
          const result = await post('reconnect', { id: item.id });
          check.textContent = item.name + ' · ' + (result.compatible
            ? 'Readable journals · ' + result.domains + ' Domains · ' + result.cases + ' Cases.'
            : 'Could not confirm both journals. Check the original paths and permissions.');
        })))) : note('Your host has no registered alternatives. The browser cannot open an arbitrary folder.'),
        check, note('This check is read-only. Confirm the counts, then reopen the original launcher when no work is active. The current server stays in place.')));
  }
  function jobLibrary() {
    const { builtIn, local } = info.jobs;
    const library = [...local, ...builtIn.map(job => ({ job }))];
    const choose = pick(library.map(({ job, revision }, index) => [String(index),
      (revision ? 'Local' : 'Built-in') + ' · ' + job.name + ' · v' + job.version]), '0');
    const card = stack();
    const file = el('input', { type: 'file', accept: '.json,application/json' });
    const text = el('textarea', { maxlength: 12000, rows: 8, spellcheck: 'false' });
    const review = stack();
    const importButton = button('Preview import', () => run(async () => {
      let template;
      try { template = JSON.parse(text.value); }
      catch { throw Error('Use a valid JSON template. Export a built-in example to see the format.'); }
      await previewJob({ action: 'import', template });
    }));
    async function previewJob(input) {
      review.replaceChildren();
      const plan = await post('review-job', input);
      const key = crypto.randomUUID();
      const install = button(input.action === 'rollback' ? 'Confirm rollback' : 'Install template', () => run(async () => {
        await post('install-job', { ...input, previewDigest: plan.previewDigest }, key);
        await refreshLibrary();
        ui.toast(input.action === 'rollback' ? 'Rolled back the template.' : 'Template saved. No assignments changed.');
      }), 'primary');
      review.replaceChildren(label(plan.id + ' · ' + (plan.before ? 'v' + plan.before.version : 'New') + ' → ' + (plan.next ? 'v' + plan.next.version : 'Inactive')),
        note('Changes · ' + plan.changed.join(', ')),
        plan.next ? el('p', {}, plan.next.migration) : note('Remove the current local option. Existing work keeps its original settings.'),
        plan.next ? note('Three local fixture checks passed. Only plain text will fill the setup form.') : null,
        el('details', {}, el('summary', {}, 'Compare complete versions'),
          el('pre', { class: 'setup-lines' }, JSON.stringify({ before: plan.before, after: plan.next }, null, 2))),
        note('No Agent, access, work history or schedule changes. The host stores previous versions locally.'),
        row(button('Cancel', () => review.replaceChildren()), install));
      review.scrollIntoView({ block: 'nearest' });
    }
    const refreshLibrary = async () => {
      info = await api('/api/setup');
      const updated = jobLibrary();
      updated.open = true;
      area.replaceWith(updated);
    };
    text.oninput = () => review.replaceChildren();
    file.onchange = () => run(async () => {
      review.replaceChildren();
      const selected = file.files[0];
      if (!selected) return;
      if (selected.size > 12000) throw Error('Choose a template under 12 KB.');
      text.value = await selected.text();
    });
    function update() {
      const { job, revision } = library[Number(choose.value)];
      text.value = JSON.stringify(job, null, 2);
      file.value = '';
      review.replaceChildren();
      const use = button('Use starter', () => edit({
        type: job.workType, role: job.role, question: job.example, objective: job.objective,
        metadata: ['Template · ' + job.id + ' v' + job.version, ...job.stages, 'Expected · ' + job.expected].join('\n')
      }), 'primary');
      const download = button('Export JSON', () => {
        const url = URL.createObjectURL(new Blob([JSON.stringify(job, null, 2)], { type: 'application/json' }));
        el('a', { href: url, download: job.id + '-v' + job.version + '.json' }).click();
        setTimeout(() => URL.revokeObjectURL(url), 1000);
      }, 'secondary', 'download');
      const rollback = revision && button('Preview rollback', () => run(() => previewJob({ action: 'rollback', id: job.id, revision })));
      card.replaceChildren(label('workchoir.job/v1 · ' + job.role), el('p', {}, job.example), note(job.objective),
        el('ol', {}, job.stages.map(stage => el('li', {}, stage))),
        note('Finish · ' + job.expected), row(use, download, rollback));
    }
    choose.onchange = update;
    update();
    const area = el('details', { class: 'setup-help' }, el('summary', {}, 'Job starters · practice, import and share'),
      stack(note('Use a starter to prefill a new setup. Review all imported text before using it.'),
        col(panel(setupField('Job starter', choose), card),
          panel(label('Import a local copy'), setupField('Load a JSON file', file),
            setupField('Template JSON', text, 'Choose a unique ID or increase the local version. Use synthetic data only.'),
            importButton, review))));
    return area;
  }
  function draftRow(draft) {
    return row(el('strong', {}, draft.data.name || project(draft.data.domainId)?.name || 'Untitled setup'),
      note(new Date(draft.updatedAt).toLocaleString()),
      button('Resume setup', () => edit(draft.data, draft), 'secondary compact'));
  }
  function home() {
    const existing = pick(enabled.map(d => [d.id, d.name]), domainId);
    show(col(
      panel(label('01   /   PRACTICE'), title('See a result'), note('A preview changed, but the live homepage still looks old. Diagnose it without a model or connection.'),
        button('Try a sample', sample, 'secondary', 'arrow')),
      panel(label('02   /   YOUR QUESTION'), title('Set up a project'), note('Describe the problem and review one specialist. Start from documents, a service or a repository.'),
        button('Use my project', () => edit({}), 'primary', 'plus')),
      enabled.length ? panel(label('03   /   EXISTING DOMAIN'), title('Resume work'),
        setupField('Choose a Domain', existing),
        row(button('Open Ask', () => navigate('ask', existing.value)), button('Add a specialist', () => navigate('setup', existing.value)))) : null),
    ...(info.drafts.length ? [panel(title('Saved drafts'), info.drafts.map(draftRow))] : []),
    ...(info.recent.length ? [panel(title('Recently set up'), info.recent.map(item => row(
      el('strong', {}, project(item.result.domainId)?.name || 'Domain'), note(item.data.question.slice(0, 100)),
      button('Review setup', () => done(item.result, item.data), 'secondary compact'))))] : []),
    jobLibrary(), reconnect());
  }
  function sample() {
    const result = el('div', { class: 'setup-example', 'aria-live': 'polite' });
    const buttons = info.samples.map((item, index) => button(item.label, () => draw(index), 'secondary compact'));
    function draw(index) {
      const current = info.samples[index];
      buttons.forEach((b, i) => b.setAttribute('aria-pressed', String(i === index)));
      result.replaceChildren(label('Sample · ' + current.status),
        el('h3', {}, index === 0 ? 'The production heading still differs' : current.reason),
        current.heading && col(stack(label('Approved preview'), el('strong', {}, 'Field notes')),
          stack(label('Public heading'), el('strong', {}, current.heading)),
          stack(label('Revision'), el('strong', {}, current.deployment === 'match' ? 'Match' : 'Unknown'))),
        note('Next · ' + current.nextAction),
        note(current.status === 'match' ? 'Owner reviews the result.' : 'Release owner checks the evidence. No deployment, patch or post was authorized.'));
    }
    draw(0);
    show(panel(label('Sample · no provider required'), title('Why is my production site stale?'),
      note('The approved change reached main. Try the same question with different evidence. These are synthetic inputs.'),
      row(buttons), result, row(back(), button('Use my project', () => edit({}), 'primary'))));
  }
  function edit(data, draft) {
    const current = project(data.domainId);
    if (data.domainId && !current) return show(panel(title('Domain unavailable'), back()));
    const question = el('textarea', { rows: 4, maxlength: 4000, required: true,
      placeholder: 'For example, the new homepage is in preview. Why do readers still see the old one?' });
    question.value = data.question || '';
    const name = el('input', { value: data.name || '', maxlength: 100, required: true, placeholder: 'A project or body of work' });
    const objective = el('input', { value: data.objective || '', maxlength: 4000, placeholder: 'Suggest an objective from my question' });
    const sourceFile = el('input', { type: 'file', multiple: true, accept: '.json,.yaml,.yml,.md,.txt' });
    const metadata = el('textarea', { rows: 3, maxlength: 2000, placeholder: 'Reference a service, documents or repositories. Omit credentials.' });
    metadata.value = data.metadata || '';
    const fieldStatus = el('p', { role: 'status' });
    sourceFile.onchange = () => run(async () => {
      const files = [...sourceFile.files];
      if (!files.length) return;
      if (files.length > 10 || files.some(f => f.size > 64_000)) throw Error('Select up to ten text files of 64 KB each.');
      const labels = [];
      let suggested;
      for (const file of files) {
        let value;
        try { value = inferLabels(file.name, await file.text()); }
        catch { throw Error('Check the selected manifest. Use valid package.json, YAML or plain text.'); }
        labels.push(...value.hints);
        suggested ||= value.title;
      }
      const updated = [metadata.value.trim(), ...new Set(labels)].filter(Boolean).join('\n');
      if (updated.length > 2000) throw Error('Select fewer files or shorten your notes.');
      metadata.value = updated;
      if (!name.value && suggested) name.value = suggested;
      fieldStatus.textContent = labels.length ? 'Suggested labels added. Review and edit before saving.' : 'No recognized labels. Add your own notes.';
    });
    const resources = (current?.resources || []).filter(r => r.enabled !== false).map(r =>
      el('label', {}, el('input', { type: 'checkbox', value: r.id, checked: data.resourceIds?.includes(r.id) }),
        r.name + ' · ' + r.kind));
    const sources = el('details', { class: 'setup-help', open: Boolean(data.metadata || data.resourceIds?.length) },
      el('summary', {}, 'Sources and project details'), stack(
        resources.length ? el('fieldset', {}, el('legend', {}, 'Select existing resource labels'), resources) : null,
        setupField('Suggest labels from files', sourceFile, 'Choose package.json, CI or catalog YAML, Markdown or text. Only this tab reads each file.'),
        setupField('Source notes and inferred labels', metadata,
          'Edit or remove suggestions. These labels help plan setup. Connecting a repository, hosting account or Guide source requires a separate decision.'), fieldStatus));
    const status = el('p', { role: 'status' });
    const input = () => ({ domainId: current?.id ?? '', question: question.value.trim(), type: data.type, role: data.role,
      name: current ? '' : name.value.trim(), objective: current ? '' : objective.value.trim(), metadata: metadata.value.trim(),
      resourceIds: [...sources.querySelectorAll('input:checked')].map(control => control.value),
      ...(draft && { draftId: draft.id, expectedRevision: draft.revision }) });
    let changes, key;
    const save = button('Save for later', () => run(async () => {
      const values = input();
      if (changes !== JSON.stringify(values)) { changes = JSON.stringify(values); key = crypto.randomUUID(); }
      const saved = await post('save', values, key);
      draft = { id: saved.draftId, revision: saved.revision };
      status.textContent = 'Draft saved · resume from Guided setup.';
    }));
    const form = el('form', { class: 'panel setup-sheet', onsubmit: event => {
      event.preventDefault();
      run(() => preview(input()));
    } }, label('1 of 2 · Problem'), title(current ? 'Add help in ' + current.name : 'Start a Domain'),
    data.type && note('Suggested from a starter · ' + workType(data.type).name + '. Adjust after preview.'),
    setupField('What do you need help with?', question),
    !current && col(setupField('Domain name', name), setupField('Objective (optional)', objective)),
    sources, note('Preview stays on this host. Saving keeps your question and reviewed notes in its local journal. Avoid secrets.'),
    status, row(back(), save, el('button', { type: 'submit', class: 'button primary' }, 'Preview setup')));
    form.addEventListener('input', () => { status.textContent = ''; });
    const sidebar = current
      ? panel(label('Current team'), title(current.name), note(current.objective || 'No objective recorded.'),
        note(state.agents.filter(a => a.domainId === current.id).length + ' assignments'),
        link('Team & tools', '#team/' + current.id))
      : panel(label('Existing projects'), title('Already have a Domain?'),
        note('Use its assignments and configured connections. Questions stay in their original Domain.'),
        enabled.length ? enabled.map(p => link(p.name, '#setup/' + p.id)) : note('No existing Domains.'), reconnect());
    show(el('div', { class: 'setup-split' }, form, sidebar));
  }
  async function preview(data) {
    const plan = await post('preview', data);
    const person = plan.specialist;
    const job = workType(plan.type);
    const change = pick(state.workTypes.map(item => [item.id, item.name]), plan.type);
    const roles = state.roleTemplates.filter(r => !r.baseRoleTemplateId);
    const role = pick(roles.map(t => [t.id, t.name]), plan.role);
    const selected = person.agentId ? 'agent:' + person.agentId : person.personaId ? 'persona:' + person.personaId : plan.chooseAgent ? '' : 'new';
    const choices = [
      ...(plan.chooseAgent ? [['', 'Choose an Agent']] : []),
      ...plan.candidates.map(c => ['agent:' + c.id, 'Use ' + c.name + ' · ' + c.state]),
      ...info.personas.filter(p => p.role === plan.role && !p.assigned.includes(data.domainId)).map(p => ['persona:' + p.id, 'Assign persona · ' + p.name]),
      ['new', 'Create a specialist']
    ];
    const assignment = pick(choices, selected);
    const groups = state.squads.filter(item => item.domainId === data.domainId && !item.kind);
    const squad = pick([...(plan.chooseSquad ? [['', 'Choose a Squad']] : []), ...groups.map(g => [g.id, g.name])], plan.squad.id);
    const specialistName = el('input', { maxlength: 100, value: selected === 'new' ? person.name : '' });
    const read = el('input', { type: 'checkbox', checked: Boolean(plan.data.read) });
    const canRead = roles.find(t => t.id === plan.role)?.capabilities?.includes('research.read');
    const provider = pick([['codex', 'Codex'], ['claude', 'Claude Code · API billing']], plan.data.provider);
    const custom = stack(setupField('Specialist name', specialistName), setupField('Provider', provider),
      canRead ? el('label', {}, read, 'Include research.read in the draft. Every tool still needs a separate grant.') : null);
    const team = setupField('Squad', squad);
    const hint = el('p', { role: 'status' });
    const key = crypto.randomUUID();
    const requiresChoice = plan.chooseSquad || plan.chooseAgent;
    const submit = button(person.agentId ? 'Use existing Agent' : plan.domain.id ? 'Save Agent draft' : 'Create Domain and draft',
      () => run(async () => {
        if (changed) {
          const typeChanged = change.value !== plan.type;
          const reset = typeChanged || role.value !== plan.role;
          return preview({ ...data, type: change.value, role: typeChanged ? '' : role.value,
            assignment: reset ? '' : assignment.value, squadId: squad.value,
            provider: !reset && assignment.value === 'new' ? provider.value : 'codex',
            read: !reset && assignment.value === 'new' && read.checked,
            specialistName: !reset && assignment.value === 'new' ? specialistName.value.trim() : '' });
        }
        const result = await post('install', { ...data, previewDigest: plan.previewDigest }, key);
        await reloadWorkspace();
        done(result, data);
      }), 'primary');
    let changed = false;
    submit.disabled = requiresChoice;
    if (requiresChoice) hint.textContent = 'Resolve the assignment before continuing.';
    const details = stack(
      label(person.agentId ? 'Reuse · permissions unchanged' : person.personaId ? 'New assignment · fresh grants' : 'Proposed draft'),
      title(person.name), el('p', {}, person.mission),
      note('Eligible outputs · ' + person.outputs.join(', ')),
      note(person.agentId ? 'Keep existing Squad, runtime and access.' :
        (plan.squad.id ? 'Reuse ' : 'Create ') + plan.squad.name + ' Squad. Add one draft.'),
      note('Assignment · ' + person.capabilities.join(', ')),
      note('Runtime · ' + person.provider + ' · ' + person.runtime + ' · ' + person.state),
      person.provider === 'claude' ? note(person.budget ? 'Claude Code · estimated stop at USD ' + person.budget + ' per question. Billing may exceed this estimate.' :
        'Claude Ask needs a reviewed host kit, Anthropic credentials and a host budget. Use the local worksheet while unavailable.') : null,
      note(person.canAsk ? 'Available for Ask. Login and capacity are checked again at dispatch.' :
        'Use the local worksheet now. Inspect the Agent plan to check provider login and sandbox before activation.'),
      person.blocked.length ? note('Provisioning · ' + person.blocked.map(item => item.message || String(item)).join(', ')) : null,
      note('Capacity · ' + (plan.capacity ? 'Waiting · ' + plan.capacity : 'No reported hold') +
        ' · Workflow coordinator ' + plan.coordinator + '. Neither is required for this exercise.'),
      label('Tools'),
      plan.tools.length ? plan.tools.map(t => note(t.title + ' · ' + t.target + ' · ' + t.reason)) :
        note('No scoped connection. For production checks the host can register a Vercel target, then grant an eligible Developer a read in Team & tools.'),
      note('Nothing leaves the host during setup. Ask previews what the selected provider will receive. No tool grant, execution, merge, deployment, posting or schedule follows from saving.'));
    details.hidden = requiresChoice;
    function fields() {
      custom.hidden = assignment.value !== 'new';
      team.hidden = !groups.length || assignment.value.startsWith('agent:');
    }
    function update() {
      changed = true;
      fields();
      details.hidden = true;
      const reset = change.value !== plan.type || role.value !== plan.role;
      submit.disabled = !reset && (!assignment.value || (!team.hidden && !squad.value));
      submit.textContent = 'Update preview';
      hint.textContent = reset ? 'Changing the work type or role refreshes the suggested assignment.' : 'Review your updated choices before saving.';
    }
    fields();
    for (const control of [change, role, assignment, squad, read, specialistName, provider]) control.oninput = update;
    const brief = panel(label('2 of 2 · Review'), title(plan.domain.name),
      note('Supplied by owner'), el('p', {}, plan.data.question),
      note((plan.domain.id || data.objective ? 'Objective' : 'Suggested objective') + ' · ' + plan.domain.objective),
      plan.data.metadata ? el('p', { class: 'setup-lines' }, plan.data.metadata) : null,
      plan.selected.map(item => note([item.kind, item.name, ...item.clients, ...item.checks].join(' · '))),
      col(setupField('Work type', change), setupField('Suggested role', role)),
      setupField('Assignment', assignment, 'Reuse a matching Agent to preserve its settings. A persona brings its mission and role only.'),
      team, custom, hint, row(button('Edit question', () => edit(plan.data, data.draftId ? { id: data.draftId, revision: data.expectedRevision } : null)), submit));
    show(el('div', { class: 'setup-split' }, brief, stack(panel(label('Suggested stopping point'),
      el('p', {}, job.success), note('You decide whether to continue. Only accepted plans can move on to work.')), panel(details))),
    el('details', { class: 'setup-help' }, el('summary', {}, 'Practice a deployment check first'),
      stack(note('Sample · same verifier with synthetic evidence'), info.samples.map(item => stack(
        el('strong', {}, item.label), note(item.reason + ' ' + item.nextAction))))));
  }
  function done(result, data) {
    const agent = state.agents.find(a => a.id === result.agentId && a.domainId === result.domainId);
    const who = agent?.state === 'active' && info.askReady.includes(agent.id) ? agent.id : 'local';
    const current = state.projects.find(d => d.id === result.domainId);
    const question = data.question.trim();
    const evidence = [data.metadata, ...(current?.resources || []).filter(r => data.resourceIds?.includes(r.id)).map(r => r.kind + ' · ' + r.name)].filter(Boolean);
    const full = [question, ...evidence].join('\n\n');
    const allow = el('input', { type: 'checkbox' });
    show(el('div', { class: 'setup-split' },
      panel(label('Ready for review · ' + (current?.name ?? 'Domain')), title('Setup saved'),
        el('p', {}, question),
        evidence.length ? el('p', { class: 'setup-lines' }, evidence.join('\n')) : null,
        evidence.length && full.length <= 4000 ? el('label', {}, allow, 'Include reviewed labels and notes in the Ask draft.') : null,
        evidence.length && full.length > 4000 ? note('The complete notes exceed the message limit. Add only the relevant details in Ask.') : null,
        note(who === 'local' ? agent?.state === 'active' ? 'Open a local worksheet while the specialist needs host configuration.' :
          'Open the question in a local worksheet. Activate the draft separately to use a model.' :
          'Open a question for ' + agent.name + '. Review before sending.'),
        row(button('Open Ask', () => prefillAsk(result.domainId, allow.checked ? full : question, { agent: who, type: result.type, intent: 'answer' }), 'primary', 'arrow'),
          link('Team & tools', '#team/' + result.domainId), link('Open Domain', '#domain/' + result.domainId)),
        note('Save a method after reviewing your first result. Each recurring schedule needs its own review.'),
        row(button('Preview a full starter team', () => openStarters(result.domainId)), back())),
      agent ? renderAgentCard(agent) : note('Refresh the roster to inspect this assignment.')));
  }
  run(() => load(true));
  return root;
}
