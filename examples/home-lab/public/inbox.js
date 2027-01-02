const groups = [['needs-me','Needs me'], ['waiting','Waiting elsewhere'], ['working','Working'], ['verified','Recently verified']];
const filters = { group:'needs-me', domain:'' };

export function startJob({el, state}, domain) {
  const available = state.workTypes || [];
  if (!available.length) return null;
  const entries = [
    ['Investigate','diagnose','answer','Find the cause or get a recommendation.'],
    ['Make a change','deliver','prepare','Define the change and review a handoff.'],
    ['Check a result','monitor','plan','Decide what would prove the outcome.']
  ];
  return el('section', { class:'job-start', 'aria-label':'Start with a goal' }, entries.map(([group,type,intent,copy]) =>
    el('a', { class:'panel', href:'#ask/' + domain.id + '/new?' + new URLSearchParams({type,intent}) },
      el('strong', {}, group + ' →'), el('span', {}, copy))),
  el('details', {}, el('summary', {}, 'Explore all work types'),
    el('div', { class:'job-types' }, available.map(job => el('a', {
      href:'#ask/' + domain.id + '/new?' + new URLSearchParams({ type:job.id, intent:job.group === 'Investigate' ? 'answer' : 'plan' })
    }, el('strong', {}, job.name), el('span', {}, job.example), el('small', {}, job.success))))));
}

export function selectedDesignFiles(c) {
  const id = c?.designSource?.runId;
  const files = c?.contextBundle?.files;
  if (typeof id !== 'string' || !id || !Array.isArray(files)) return [];
  const folder = 'design-' + id.slice(-12) + '/selected/';
  const pair = files.flatMap((f,index) => typeof f?.path === 'string' && f.path.startsWith(folder) &&
    /^[^/\\]+\.(?:png|jpe?g)$/i.test(f.path.slice(folder.length)) ? [{path:f.path,index}] : []);
  return pair.length === 2 && pair[0].path !== pair[1].path ? pair : [];
}

function imageData(blob, type) {
  return new Promise((resolve,reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.onerror = () => reject(new Error('Image could not be opened.'));
    reader.readAsDataURL(blob.slice(0,blob.size,type));
  });
}

export function designComparison({el, api, state, button, setupShell}, c) {
  const selected = selectedDesignFiles(c);
  if (!selected.length) return null;
  const available = state.outcomeChecks.filter(t => t.domainId === c.projectId && t.caseId === c.id && t.method === 'web');
  return button('Compare design and result', async () => {
    const { content } = setupShell('Compare design and result', 'Compare both layouts, interaction states and accessibility against the approved brief. Static previews cannot verify interactions.');
    const run = state.workflowRuns.find(r => r.id === c.designSource.runId && r.domainId === c.projectId);
    const decision = run?.decisions?.find(d => d.choice === 'accept' && d.actionDigest === c.designSource.actionDigest);
    const approved = el('div', {}, el('h3', {}, 'Approved · ' + c.designSource.direction));
    const actual = el('div', {}, el('h3', {}, 'Latest static observations'));
    if (decision?.note) content.append(el('blockquote', {}, decision.note));
    content.append(el('div', {class:'design-comparison'}, approved, actual));
    const figure = (label,src) => el('figure', {}, el('figcaption', {}, label), el('img', {alt:label,src}));
    for (const {path,index} of selected) {
      try {
        const blob = await api('/api/cases/' + encodeURIComponent(c.id) + '/context/' + index, {blob:true});
        approved.append(figure(path.split('/').pop(), await imageData(blob, /\.png$/i.test(path) ? 'image/png' : 'image/jpeg')));
      } catch { approved.append(el('p', {}, 'The approved image is unavailable. Check the original decision.')); }
    }
    if (!available.length) actual.append(el('p', {}, 'Add a web check with static previews on this Case or record a manual comparison.'));
    for (const candidate of available) {
      const url = '/api/outcome-checks/' + encodeURIComponent(candidate.id);
      try {
        const {check} = await api(url);
        const receipt = check.observations.at(-1);
        actual.append(el('h4', {}, check.title + ' · ' + check.status));
        if (check.caseId !== c.id || check.domainId !== c.projectId || !['match','mismatch'].includes(check.status) ||
            !receipt?.captures?.length || receipt.observedAt !== check.observedAt) {
          actual.append(el('p', {}, 'No current previews. ' + check.nextAction));
          continue;
        }
        for (const image of receipt.captures) {
          const result = await api(url + '/' + image.id);
          actual.append(figure(image.width + 'px · ' + new Date(receipt.observedAt).toLocaleString(), 'data:image/jpeg;base64,' + result.content));
        }
      } catch { actual.append(el('p', {}, 'Preview unavailable. Inspect check history.')); }
    }
  }, 'secondary compact');
}

function related(el, item) {
  const links = item.links.filter(l => l.href !== item.href);
  return links.length > 0 && el('details', {class:'request-trail'},
    el('summary', {}, 'Related work · ' + links.length),
    links.map(l => el('a', { class:'text-link', href:l.href }, l.label)));
}

function executionSummary(el, state, item) {
  const match = r => r.id === item.id && (r.projectId || r.domainId) === item.domainId;
  const c = item.kind === 'case' && state.cases.find(match);
  const run = item.kind === 'run' && state.workflowRuns.find(match);
  if (!c && !run) return null;
  const entries = [];
  if (c) {
    entries.push(c.executor, c.developerModel?.model || 'Default model', c.developerModel?.reasoningEffort && c.developerModel.reasoningEffort + ' reasoning');
    if (c.recoveryOf) entries.push('Recovery attempt');
  } else {
    entries.push((run.reworkCount || 0) + ' rework cycles');
    for (const attempt of run.attempts || []) {
      const pin = run.agentPins?.find(p => p.agentId === attempt.agentId && p.stepId === attempt.stepId);
      const agent = state.agents.find(a => a.id === attempt.agentId && a.domainId === item.domainId && a.revision === pin?.revision);
      const elapsed = Date.parse(attempt.completedAt) - Date.parse(attempt.startedAt);
      entries.push([agent?.name || 'Earlier assignment', agent?.provider, agent?.runtime?.kind ||
        (typeof agent?.runtime === 'string' && agent.runtime), attempt.status,
        elapsed >= 0 && (elapsed / 1000).toFixed(1) + 's'].filter(Boolean).join(' · '));
    }
  }
  entries.push(Number.isFinite((c || run).costUsd) ? 'Cost USD ' + (c || run).costUsd : 'Cost unavailable');
  return el('details', {}, el('summary', {}, 'Execution details'),
    el('ul', {}, entries.filter(Boolean).map(entry => el('li', {}, entry))));
}

export function requestPanel({el,state}, kind, id, revision) {
  const item = state.requests?.find(r => r.kind === kind && r.id === id);
  if (!item || (revision && revision !== item.revision)) return null;
  return el('section', { class:'request-summary', 'aria-label':'Request history' },
    item.owner && el('div', {}, el('strong', {}, item.owner, ' · ', item.reason), el('p', {}, item.nextAction)),
    item.origin && item.origin.href !== item.href && el('p', {}, 'Started with ', el('strong', {}, item.origin.title)),
    item.recentDecision && el('p', {}, 'Decision · ', el('strong', {}, item.recentDecision.choice)),
    related(el, item), executionSummary(el,state,item));
}

function portableHistory({el, state, button, api, setupShell, toast}) {
  const box = el('details', {class:'request-portable'}, el('summary',{},'Transfer redacted history'));
  const domain = el('select', {'aria-label':'History Domain',class:'filter-select'},
    state.projects.map(p => el('option',{value:p.id},p.name)));
  const source = el('select', {'aria-label':'History record',class:'filter-select'});
  const imported = el('div', {class:'request-tabs'});
  const file = el('input',{type:'file',accept:'application/json,.json','aria-label':'Redacted history JSON'});
  const error = el('p',{role:'alert'});
  const call = (action, data = {}) => api('/api/review-history',{method:'POST', body:JSON.stringify({ action, domainId:domain.value,...data })});
  let generation = 0, sourceDomain;
  async function load() {
    const current = ++generation;
    error.textContent = '';
    const domainId = domain.value;
    imported.replaceChildren();
    // Reopening the panel refreshes imports without resetting the chosen export root.
    if (sourceDomain !== domainId) {
      sourceDomain = domainId;
      source.replaceChildren(...state.requests.filter(r => r.domainId === domainId)
        .map(r => el('option',{value:r.href},r.kind + ' · ' + r.title)));
      download.disabled = !source.value;
    }
    try {
      const rows = await call('list');
      if (current !== generation || domainId !== domain.value) return;
      for (const row of rows) imported.append(button('Open history · ' + row.count + ' records · ' + new Date(row.createdAt).toLocaleString(), async () => {
        try {
          const data = await call('read',{id:row.id});
          if (current !== generation || domainId !== domain.value) return;
          const { content } = setupShell('Historical review', 'Imported records are read-only. Verify current work separately.');
          const record = el('div',{class:'request-history'});
          const show = i => {
            const r = data.records[i];
            record.replaceChildren(el('h3',{},(i+1) + ' · ' + r.kind + ' · Revision ' + r.revision),
              el('p',{},r.group + (r.decision ? ' · Historical decision only' : '')),
              ...r.checks.map(c => el('p',{},(c.required ? 'Required' : 'Optional') + ' · ' + c.status)),
              ...r.artifacts.map(hash => el('code',{},'SHA-256 · ' + hash)),
              el('div',{class:'request-tabs'},r.links.map(n => button('View ' + data.records[n].kind + ' ' + (n+1),() => show(n),'secondary compact'))));
          };
          content.append(record); show(0);
        } catch (e) { if (current === generation) error.textContent = e.message; }
      },'secondary compact'));
    } catch (e) { if (current === generation) error.textContent = e.message; }
  }
  const download = button('Export history', async () => {
    try {
      const row = state.requests.find(r => r.href === source.value);
      const bundle = await call('export',{kind:row.kind,id:row.id,revision:row.revision});
      const url = URL.createObjectURL(new Blob([JSON.stringify(bundle)],{type:'application/json'}));
      el('a',{href:url,download:'workchoir-history.json'}).click();
      setTimeout(() => URL.revokeObjectURL(url),30000);
    } catch (e) { error.textContent = e.message; }
  },'secondary compact');
  const restore = button('Import as read-only',async () => {
    try {
      const item = file.files[0], selected = domain.value;
      if (!item || item.size > 500000) throw Error('Choose a WorkChoir history JSON file of up to 500 KB.');
      const bundle = JSON.parse(await item.text());
      if (domain.value !== selected) throw Error('Confirm the destination again.');
      await call('restore',{bundle});
      toast('Imported read-only history. No work started.');
      file.value = ''; error.textContent = ''; await load();
    } catch (e) { error.textContent = e instanceof SyntaxError ? 'Unreadable JSON file.' : e.message; }
  },'secondary compact');
  domain.onchange = load;
  box.ontoggle = () => { if (box.open) load(); };
  box.append(el('p',{},'Transfer linked revisions, check states and artifact fingerprints. Text, files and credentials stay here. Imported decisions carry no authority.'),
    el('div',{class:'request-tabs'},domain,source,download),el('div',{class:'request-tabs'},file,restore),error,imported);
  return box;
}

export function inboxPage(ui) {
  const { el, heading, button, state, relativeTime } = ui;
  const tabs = el('div', { class:'request-tabs', role:'group', 'aria-label':'Decision groups' });
  const list = el('div', { class:'request-list', 'aria-live':'polite' });
  const select = el('select', { class:'filter-select', 'aria-label':'Inbox Domain' },
    el('option', {value:''}, 'All Domains'), state.projects.map(p => el('option',{value:p.id},p.name)));
  if (state.projects.some(p => p.id === filters.domain)) select.value = filters.domain;
  function draw() {
    const rows = (state.requests || []).filter(r => r.visible && (!select.value || select.value === r.domainId));
    const selected = rows.filter(r => r.group === filters.group);
    tabs.replaceChildren(...groups.map(([key,title]) => {
      const current = filters.group === key;
      const tab = button(title + ' · ' + rows.filter(r => r.group === key).length, () => {
        filters.group = key; draw(); tabs.querySelector('[aria-pressed=true]').focus();
      }, (current ? 'primary' : 'secondary') + ' compact');
      tab.setAttribute('aria-pressed',String(current));
      return tab;
    }));
    list.replaceChildren(...selected.map(row => el('article', { class:'panel request-row' },
      el('div', {}, el('div', { class:'eyebrow' }, state.projects.find(d => d.id === row.domainId)?.name, ' · ', row.kind),
        el('h2', {}, el('a', { href:row.href }, row.title)),
        el('p', {}, el('strong', {}, row.owner), ' · ', row.reason),
        el('small', {}, 'Updated ' + relativeTime(row.updatedAt), row.nextCheckAt ? ' · Next check ' + new Date(row.nextCheckAt).toLocaleString() : ' · No next check scheduled'),
        related(el, row)),
      el('a', { class:'button secondary compact', href:row.href }, row.nextAction + ' →'))));
    if (!selected.length) list.append(el('div', {class:'panel hub-card'}, el('h2', {}, 'Nothing here right now'),
      el('p', {}, 'Choose another group or start a conversation.'), el('a', {class:'text-link',href:'#ask'}, 'Ask an Agent →')));
  }
  select.onchange = () => { filters.domain = select.value; draw(); };
  draw();
  return el('div', { class:'page' }, heading('ACROSS DOMAINS', 'Decision inbox', 'Pick up a question, review evidence or see who is working next.', select), tabs, list, state.projects.length > 0 && portableHistory(ui));
}
