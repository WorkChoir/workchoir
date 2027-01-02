import { prefillAsk } from './conversations.js';

export function teamPage(ui, domainId) {
  const { el, button, heading, api, setupField, state, simpleSetup, toast } = ui;
  const post = input => api('/api/team', { method: 'POST', body: JSON.stringify(input) });
  const control = (label, action) => button(label, action, 'secondary compact');
  const hint = text => el('p', { class: 'field-hint' }, text);
  const stack = (...items) => el('div', { class: 'team-stack' }, items);
  const row = (...items) => el('div', { class: 'team-line' }, items);
  const role = id => state.roleTemplates.find(r => r.id === id);
  const domain = id => state.projects.find(d => d.id === id)?.name || id;
  const squad = id => state.squads.find(s => s.id === id)?.name || 'No Squad';
  const options = records => records.map(r => el('option', { value: r.id }, r.name));
  const select = (label, records) => el('select', { class: 'filter-select', 'aria-label': label }, options(records));
  const scope = select('Team Domain', [{ id: '', name: 'All Domains' }, ...state.projects]);
  if (state.projects.some(d => d.id === domainId)) scope.value = domainId;
  const search = el('input', { type: 'search', placeholder: 'Find an Agent, role or Squad', 'aria-label': 'Search team' });
  const section = el('section', { class: 'team-stack' });
  const tabs = el('div', { class: 'team-switch', role: 'group', 'aria-label': 'Manage team' });
  const agents = () => state.agents.filter(a => (!scope.value || scope.value === a.domainId) &&
    [a.name, role(a.roleTemplateId)?.name, squad(a.squadId), domain(a.domainId)].join(' ').toLowerCase().includes(search.value.trim().toLowerCase()));
  const main = el('div', { class: 'page work-hub team-page' },
    heading('ORGANIZATION', 'Team & tools', 'Manage each Agent’s role, Domain and access. Open an assignment to inspect its permissions.',
      button('Create Agent', () => ui.openAgentSetup(scope.value || undefined), 'primary', 'plus')),
    row(tabs, scope), search, section);
  let snapshot, tab = 'Roster';

  function savePersona(a) {
    const name = el('input', { required: true, maxlength: 100, value: a.name });
    const mission = el('textarea', { required: true, maxlength: 8000, rows: 5 });
    mission.value = a.purpose;
    simpleSetup('Create reusable persona', 'Check this mission for private details before sharing it across Domains. Existing assignments keep their settings.',
      [setupField('Persona name', name), setupField('Shared mission', mission),
        hint('Includes the ' + role(a.roleTemplateId).name + ' role. Tools, Skills, credentials, history and permissions stay in this Domain.')],
      'Save persona', async () => {
        await post({ action: 'persona', agentId: a.id, expectedRevision: a.revision, name: name.value, purpose: mission.value });
        toast('Persona saved. Open Personas to assign it to another Domain.');
      });
  }
  function assign(persona, assigned) {
    const targets = state.projects.filter(d => d.enabled && !assigned.some(a => a.domainId === d.id && a.state !== 'suspended'));
    const target = select('Assignment Domain', targets);
    if (targets.some(d => d.id === scope.value)) target.value = scope.value;
    const team = select('Assignment Squad', []);
    team.required = true;
    const populate = () => {
      const squads = state.squads.filter(s => s.domainId === target.value);
      team.replaceChildren(...options(squads.length ? squads : [{ id: '', name: 'Create a Squad in this Domain first' }]));
    };
    target.onchange = populate;
    populate();
    simpleSetup('Assign ' + persona.name, 'Create a separate draft with this mission and role. Check its permissions and activate it in the new Domain.',
      [setupField('Domain', target), setupField('Squad', team),
        hint('No tools, memories or credentials are transferred. The draft starts with only context and artifact permissions allowed by the role.')],
      'Create assignment draft', async () => {
        await post({ action: 'assign', personaId: persona.id, expectedRevision: persona.revision, domainId: target.value, squadId: team.value });
        toast('Assignment draft created. Inspect its plan before activation.');
        ui.navigate('team', target.value);
      });
  }
  function permission(a, tool, access) {
    const action = access.authorized ? 'revoke' : 'grant';
    const name = tool.name + ' · ' + tool.title;
    const change = control(access.authorized ? 'Revoke' : 'Grant read', async () => {
      change.disabled = true;
      try {
        await post({ action, agentId: a.id, expectedRevision: a.revision, grantRevision: access.revision, binding: access.binding, toolId: tool.id });
        toast(access.authorized ? 'Access revoked.' : 'Read granted. Select it with a message in Ask.');
        await load();
      } catch (error) {
        toast(error.message, true);
        change.disabled = false;
      }
    });
    change.setAttribute('aria-label', (access.authorized ? 'Revoke ' : 'Grant read ') + name + ' for ' + a.name);
    return row(el('div', {}, el('strong', {}, name), hint([tool.target, access.reason ||
      (access.granted ? 'Granted for Ask' : access.stale ? 'Settings changed · revoke and review again' : 'No access')].join(' · '))),
    access.granted && ['slack','linear'].includes(tool.kind) && (tool.conversationId
      ? el('a',{class:'text-link',href:'#ask/' + a.domainId + '/' + encodeURIComponent(tool.conversationId)},'Resume intake →')
      : control('Review intake', () => prefillAsk(a.domainId,
        'Triage this ' + tool.title + '. Summarize the request, identify missing evidence and draft a reply for my review. Do not send anything.',
        {agent:a.id,type:'triage',intent:'answer',intake:tool.id}))),
    (access.authorized || !access.reason) && change);
  }
  function roster(a, expanded) {
    const assignment = snapshot.assignments.find(item => item.agentId === a.id);
    const persona = snapshot.personas.find(p => p.id === assignment?.personaId);
    const access = snapshot.access.filter(item => item.agentId === a.id);
    const ready = access.filter(item => item.granted).length;
    const label = role(a.roleTemplateId)?.name || 'Role unavailable';
    const details = el('details', { class: 'panel team-member', 'data-agent': a.id, open: expanded },
      el('summary', {}, el('span', {}, el('strong', {}, a.name), hint(label + ' · ' + a.state)),
        el('span', {}, domain(a.domainId), hint(squad(a.squadId))),
        el('span', {}, ready + (ready === 1 ? ' tool' : ' tools'))),
      el('div', { class: 'team-details' }, ui.renderAgentCard(a),
        stack(row(el('h3', {}, 'Permissions'), !a.guideOnly && ['draft', 'action_required'].includes(a.state) &&
          control('Edit assignment', () => ui.openAgentSetup(a.domainId, a))),
        hint('Allowed · ' + (a.capabilities?.join(', ') || 'None')),
        hint('Outputs · ' + (a.allowedOutputs?.join(', ') || 'None')),
        a.boundaries && hint('Boundaries · ' + a.boundaries),
        persona ? hint('Company persona · ' + persona.name) : !a.guideOnly && role(a.roleTemplateId) && control('Save as persona', () => savePersona(a)),
        el('h3', {}, 'Tools & MCP'),
        access.length ? access.map(item => permission(a, snapshot.tools.find(t => t.id === item.id), item)) :
          hint('No tools configured for this Domain. See Tools & MCP for setup.'))));
    return details;
  }
  function personas() {
    return [hint('Reuse a mission and role while keeping each Domain’s access and memory separate. Choose Save as persona on a roster entry.'),
      ...snapshot.personas.map(p => {
        const assigned = snapshot.assignments.filter(item => item.personaId === p.id)
          .map(item => state.agents.find(a => a.id === item.agentId)).filter(Boolean);
        const another = state.projects.some(d => d.enabled && !assigned.some(a => a.domainId === d.id && a.state !== 'suspended'));
        return el('article', { class: 'panel team-record' },
          row(el('h3', {}, p.name), another && control('Assign to Domain', () => assign(p, assigned))),
          hint(role(p.roleTemplateId)?.name), el('p', {}, p.purpose),
          assigned.map(a => hint([domain(a.domainId), squad(a.squadId), a.state].join(' · '))));
      })];
  }
  function tools() {
    const configured = snapshot.tools.filter(t => !scope.value || t.domainId === scope.value);
    return [el('article', { class: 'panel team-record' },
      el('h3', {}, 'Read-only connections'),
      el('p', {}, 'Configure deployment, design, ticket, mobile, analytics or remote MCP reads in the host connections file. Grant each read on the Agent’s roster entry, then select it in Ask.'),
      hint('Credentials stay on the host. A tool cannot deploy, approve work or change a role.'),
      el('a', { class: 'text-link', href: 'https://github.com/WorkChoir/workchoir/blob/main/docs/team-tools.md', target: '_blank', rel: 'noopener noreferrer' }, 'Connection setup guide ↗')),
    ...configured.map(t => {
      const who = snapshot.access.filter(item => item.id === t.id && item.granted).map(item => state.agents.find(a => a.id === item.agentId)?.name);
      return el('article', { class: 'panel team-record' }, row(el('h3', {}, t.name + ' · ' + t.title), t.ready ? 'Host credential present' : 'Host sign-in required'),
        hint([domain(t.domainId), t.kind === 'mcp' ? 'Remote MCP' : t.kind === 'vercel' ? 'Vercel' : t.title, t.target, 'Eligible roles · ' + t.roles.join(', ')].join(' · ')),
        el('p', {}, who.length ? 'Granted to ' + who.join(', ') : 'No grants'));
    }), ...(!configured.length ? [hint('No tools configured in this view.')] : [])];
  }
  function draw() {
    if (!snapshot) return;
    const expanded = new Set([...section.querySelectorAll('details.team-member[open]')].map(node => node.dataset.agent));
    scope.hidden = !['Roster', 'Tools & MCP'].includes(tab);
    search.hidden = tab !== 'Roster';
    for (const item of tabs.children) item.setAttribute('aria-pressed', String(item.textContent === tab));
    if (tab === 'Roster') {
      const members = agents();
      section.replaceChildren(...members.map(a => roster(a, expanded.has(a.id))));
      if (!members.length) section.append(hint('No Agents match this view. Check the filter or create an Agent.'));
    } else if (tab === 'Roles') {
      section.replaceChildren(row(hint('Each role limits the actions an assignment can receive.'), control('Create role template', ui.openRoleTemplateSetup)),
        ...state.roleTemplates.map(r => el('article', { class: 'panel team-record' }, el('h3', {}, r.name), el('p', {}, r.purpose || r.description),
          hint('Allowed · ' + (r.capabilities.join(', ') || 'None')), hint('Denied · ' + (r.deniedCapabilities.join(', ') || 'None')))));
    } else section.replaceChildren(...(tab === 'Personas' ? personas() : tools()));
  }
  async function load() {
    try { snapshot = await api('/api/team'); draw(); }
    catch (error) { section.replaceChildren(hint(error.message), control('Reload team', load)); }
  }
  for (const name of ['Roster', 'Personas', 'Roles', 'Tools & MCP']) tabs.append(control(name, () => { tab = name; draw(); }));
  scope.onchange = search.oninput = draw;
  main.checkChanges = async changed => { if (changed) await load(); };
  load();
  return main;
}
