import { boardSection } from './cookout.js';

const providers = {
  'github-issues': 'GitHub Issues', 'github-projects': 'GitHub Projects', jira: 'Jira Cloud',
  markdown: 'Repository Markdown', vercel: 'Vercel', mcp: 'Remote MCP', cookout: 'Cookout board'
};

// Generated from examples only. Never return the operator's connection file.
export function connectionExample(provider, domainId) {
  const sources = {
    'github-issues': { repository: 'example/product', tokenEnv: 'GITHUB_READ_TOKEN' },
    'github-projects': { ownerType: 'organization', owner: 'example', projectNumber: 1, tokenEnv: 'GITHUB_READ_TOKEN' },
    jira: { site: 'example.atlassian.net', projectKey: 'APP', tokenEnv: 'JIRA_READ_TOKEN', emailEnv: 'JIRA_EMAIL' },
    markdown: { folder: 'tickets' }
  };
  if (Object.hasOwn(sources, provider)) return { backlog: [
    { id: provider + '-source', name: providers[provider], provider, domains: [domainId], intervalMinutes: 0, ...sources[provider] }
  ] };
  if (provider === 'cookout') return { boards: [
    { id: 'team', kind: 'cookout', name: 'Team board', url: 'https://cookout.example.com', tokenEnv: 'COOKOUT_KEY',
      owner: 'your-cookout-name', domains: { [domainId]: 'your-channel' } }
  ] };
  return { tools: [provider === 'vercel'
    ? { id: 'production', name: 'Production', kind: 'vercel', domainId, productionHost: 'www.example.org',
      projectId: 'prj_example', teamId: 'team_example', tokenEnv: 'VERCEL_READ_TOKEN' }
    : { id: 'status', name: 'Project status', kind: 'mcp', domainId, endpoint: 'https://tools.example.org/mcp',
      tokenEnv: 'TOOLS_TOKEN', roles: ['developer'],
      reads: [{ name: 'project_status', title: 'Read project status', arguments: { project: 'example' }, fields: ['status', 'revision'] }] }
  ] };
}

function showConnection(ui) {
  const { el, setupField, setupShell, state, button } = ui;
  const { content } = setupShell('Set up a connection', 'Choose a provider and Domain for a configuration example. The host controls credentials and endpoints.');
  const provider = el('select', {}, Object.entries(providers).map(([id, name]) => el('option', { value: id }, name)));
  const domain = el('select', {}, state.projects.length
    ? state.projects.map(d => el('option', { value: d.id }, d.name))
    : el('option', { value: 'product' }, 'Example Domain'));
  const snippet = el('pre', { class: 'org-sample', tabindex: 0 });
  const result = el('p', { role: 'status' });
  const update = () => {
    snippet.textContent = JSON.stringify(connectionExample(provider.value, domain.value), null, 2);
    result.textContent = '';
  };
  provider.onchange = domain.onchange = update;
  update();
  content.append(setupField('Provider', provider), setupField('Domain', domain), snippet,
    button('Copy example', async () => {
      try { await navigator.clipboard.writeText(snippet.textContent); result.textContent = 'Example copied.'; }
      catch { result.textContent = 'Select the example text above to copy it.'; }
    }, 'secondary compact'), result,
    el('ol', { class: 'org-steps' },
      el('li', {}, 'Replace the sample values. Add the entry to the corresponding array in connections.local.json. Store only variable names for credentials.'),
      el('li', {}, 'Set WORKCHOIR_CONNECTIONS to the private file path and set the referenced environment variables on the host. Restart WorkChoir.'),
      el('li', {}, 'For a backlog, open the Domain and choose Sync sources. For a tool, grant a specific Agent access in Team & tools. For a board, switch each Domain on below.')));
}

export function organizationPage(ui) {
  const { el, button, heading, sectionTitle, api, errorPanel, tag, setupShell, setupField, toast, state } = ui;
  const link = (href, label) => el('a', { class: 'button secondary compact', href }, label);
  const body = el('div', { class: 'panel org-list' }, el('p', { role: 'status' }, 'Reading backlog connections…'));
  const names = new Map(state.projects.map(d => [d.id, d.name]));
  const domainName = id => names.get(id) || id;
  function edit(source) {
    const { dialog, content } = setupShell('Default refresh for ' + source.name,
      'This suggestion applies to future previews. Existing schedules stay unchanged. Each Domain decides whether to enable sync.');
    const interval = el('input', { type: 'number', min: 0, max: 10080, step: 1, value: source.intervalMinutes, required: true });
    const issue = el('p', { role: 'alert' });
    const save = button('Save default', async () => {
      const minutes = interval.valueAsNumber;
      if (!interval.reportValidity()) return;
      if (minutes > 0 && minutes < 15) { issue.textContent = 'Enter zero or at least 15 minutes.'; return; }
      save.disabled = true;
      try {
        const updated = await api('/api/organization', { method: 'POST', body: JSON.stringify({
          id: source.id, intervalMinutes: minutes, expectedRevision: source.revision
        }) });
        draw(updated);
        if (save.isConnected) dialog.close();
        toast('Default saved. Current schedules are unchanged.');
      } catch (error) { issue.textContent = error.message; }
      finally { save.disabled = false; }
    }, 'primary');
    content.append(setupField('Minutes between refreshes', interval, 'Use 0 for manual sync or 15 to 10,080 minutes for recurring sync.'), issue, save);
  }
  function draw({ backlog }) {
    body.replaceChildren(...backlog.map(source => el('div', { class: 'org-row' },
      el('div', {}, el('h3', {}, source.name), el('p', {}, providers[source.provider], ' · ',
        source.domains.includes('*') ? 'All private Domains eligible' : source.domains.map(domainName).join(', ') || 'No eligible Domains')),
      tag(source.ready ? 'Configured' : 'Missing credentials', source.ready ? 'green' : ''),
      el('span', {}, source.intervalMinutes ? 'Every ' + source.intervalMinutes + ' min' : 'Manual'),
      button('Edit default', () => edit(source), 'secondary compact'))));
  }
  const load = () => api('/api/organization').then(draw).catch(error => body.replaceChildren(errorPanel(error, load)));
  load();
  return el('div', { class: 'page org-page' },
    heading('WORKSPACE', 'Organization settings', 'Manage shared connections and choose where teams can use them.',
      button('Set up a connection', () => showConnection(ui), 'primary', 'plus')),
    sectionTitle('Backlog connections', 'Domains opt in after a read-only preview. Changing a default never starts a sync. Sample Domains use offline tickets only.'),
    body,
    ...boardSection(ui),
    sectionTitle('Domain access', 'Install a starter team or open a Domain to manage its sources and Agent permissions.', link('#team', 'Team & tools')),
    el('div', { class: 'panel org-list' }, state.projects.length ? state.projects.map(d =>
      el('div', { class: 'org-row' }, el('div', {}, el('h3', {}, d.name), el('p', {}, d.mode === 'demo' ? 'Sample data only' : d.id)),
        link('#backlog/' + d.id, 'Backlog'), link('#team/' + d.id, 'Team & tools'),
        button('Add starter team', () => ui.openStarters(d.id), 'secondary compact')))
      : el('p', {}, 'Start by creating a Domain. ', button('Create Domain', () => ui.openStarters(), 'secondary compact'))));
}
