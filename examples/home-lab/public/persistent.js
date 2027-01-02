// The control plane owns commands, routing and approval. The example only renders them.
export function goalsView(ui) {
  const { el, button, section, card, text, badge, date, row, link, field, form, control, select, state, domain, goals, lessons } = ui;
  const actions = (goal, action, label, description, fields = [], extras = () => ({})) =>
    button(label, () => form(label, description, fields, label, post =>
      post('persistent', action, { id: goal.id, expectedRevision: goal.revision, ...extras() })), 'secondary compact');
  function addGoal() {
    const title = control('text', '', { maxlength: 240, required: true, placeholder: 'Grow returning readership' });
    const target = control('number', '', { min: 0.000001, step: 'any', required: true });
    const metric = select([['aggregate', 'Owner-supplied aggregate'], ['merges', 'Verified merges since activation'], ['publications', 'Verified publications since activation']]);
    const source = control('text', '', { placeholder: 'Returning readers per 28 days · analytics' });
    const sourceRow = field('Measure and approved source', source, 'Use comparable windows. Keep personal data out of the evidence.');
    const event = control('checkbox');
    const eventRow = ui.check('Run a pending check early when new verified evidence arrives', event);
    const sync = () => { eventRow.hidden = metric.value === 'aggregate'; sourceRow.hidden = metric.value !== 'aggregate'; source.required = !sourceRow.hidden; };
    metric.onchange = sync; sync();
    const until = control('datetime-local', '', { required: true });
    const eligible = state.domainWorkflows.filter(w => w.domainId === domain.id && w.activeRevisionId &&
      w.activeDefinition?.steps.some(s => s.capabilities.includes('research.read')) &&
      w.activeDefinition.steps.every(s => s.capabilities.every(c => ['research.read','context.read','artifact.write'].includes(c))));
    const workflow = select([['','Journal check only'], ...eligible.map(w => [w.id, w.activeDefinition.name])]);
    const due = control('datetime-local');
    const recheck = control('checkbox');
    form('Create Goal', 'Authorize up to two read-only checks in seven days. A check may suggest an Idea. Implementation, publication and recurrence need separate approval.',
      [field('Desired outcome', title), field('Measure', metric), sourceRow, field('Target', target), field('Review by', until),
        field('Research on a gap', workflow, 'Optional. Each gap can start this activated workflow and use its model allowance.'),
        eventRow,
        ui.check('Allow one automatic recheck in 24 hours if the first manual check finds a gap', recheck),
        field('One-time follow-up', due, 'Optional, in local time. Scheduled checks wait for the Temporal coordinator.')],
      'Activate Goal', post => post('persistent', 'goal', { title: title.value, target: Number(target.value), metric: metric.value,
        source: source.value, recheck: recheck.checked, onEvidence: event.checked, until: new Date(until.value).toISOString(), workflowId: workflow.value || undefined,
        revisionId: eligible.find(w => w.id === workflow.value)?.activeRevisionId,
        followUpAt: due.value ? new Date(due.value).toISOString() : undefined }));
  }
  function goalCard(g) {
    const latest = g.latest, next = g.pending;
    const value = control('number', '', { required: true, min: 0, step: 'any' });
    const note = control('text', '', { required: true, maxlength: 500 });
    const due = control('datetime-local', '', { required: true });
    const active = ['unmeasured','active','stale'].includes(g.state);
    const binding = state.domainWorkflows.find(w => w.id === g.workflowId && w.activeRevisionId === g.revisionId);
    const research = binding?.activeDefinition?.name;
    const agents = [...new Set((binding?.activeDefinition?.steps || []).map(s =>
      state.agents.find(a => a.id === s.agentId)?.name).filter(Boolean))];
    return card(row(el('h2', {}, g.title), badge(g.state)),
      el('div', { class: 'goal-measure' }, latest ? latest.value + ' / ' + g.target : 'Target · ' + g.target),
      latest && el('progress', { max: g.target, value: latest.value, 'aria-label': g.title }),
      text((g.metric === 'aggregate' ? g.source : 'Verified ' + g.metric + ' since ' + date(g.since)) + ' · Review by ' + date(g.until)),
      latest ? text(date(latest.at) + ' · ' + latest.evidence) : text('No evidence yet. A completed workflow alone cannot establish progress.'),
      text(g.remaining + ' of 2 checks left in seven days · ' + (g.workflowId ? 'Research on gap · ' + (research || 'Check binding') : 'Journal only')),
      agents.length > 0 && text('Assigned Agents · ' + agents.join(', ')),
      next && text('Next check · ' + date(next.due) + (g.onEvidence ? ' or earlier on new verified evidence' : '') + (state.workflowEngine?.state === 'ready' ? '' : ' · Waiting for coordinator')),
      g.lastWake === 'blocked' && text('The approved workflow or its grants changed. Inspect the research binding before creating a new Goal.'),
      g.lastWake === 'skipped' && text('The last check expired or lost authorization.'),
      row(active && g.metric === 'aggregate' && actions(g, 'measure', 'Record observation', 'Record an aggregate from ' + g.source,
        [field('Observed value', value), field('Evidence and time window', note)], () => ({ value: Number(value.value), evidence: note.value })),
      active && g.remaining > 0 && actions(g, 'check', 'Check now',
        'Evaluate the latest evidence and suggest an Idea for a gap.' + (next ? ' This consumes the pending check.' : '') + (g.workflowId ? ' A gap starts the approved research workflow.' : '')),
      active && !next && g.remaining > 0 && actions(g, 'schedule', 'Schedule one check', 'Run once before the review date. The coordinator must be available.',
        [field('Local time', due)], () => ({ followUpAt: new Date(due.value).toISOString() })),
      active && actions(g, 'pause', 'Pause Goal', 'Cancel its pending check and prevent new research steps. Work already sent cannot be recalled.'),
      g.state === 'paused' && actions(g, 'resume', 'Resume Goal', 'A canceled check stays canceled.')),
      g.checks.length > 0 && el('details', {}, el('summary', {}, 'Check history · ' + g.checks.length),
        g.checks.slice().reverse().map(c => row(text(date(c.at) + ' · ' + (c.trigger || 'manual') + ' · ' + c.observation),
          c.ideaId && link('#backlog/' + domain.id + '/' + c.ideaId, 'Backlog Idea'), c.runId && link('#run/' + encodeURIComponent(c.runId), 'Research run')))));
  }
  function lessonCard(l) {
    const draft = el('textarea', { required: true, rows: 4, maxlength: 600 });
    draft.value = l.text;
    return card(row(el('h3', {}, l.role), badge(l.state), link('#case/' + l.caseId, 'Source Case')),
      el('p', {}, l.text), text(l.expiresAt ? 'Expires ' + date(l.expiresAt) : 'Private to its Case until approved.'),
      row(l.state === 'proposed' && actions(l, 'edit', 'Edit lesson', 'Save the revised wording for review.',
        [field('Proposed guidance', draft)], () => ({ text: draft.value })),
        l.state === 'proposed' && actions(l, 'approve', 'Approve lesson', 'Use this exact wording for future ' + l.role + ' sessions in ' + domain.name + ' for 90 days.', [text(l.text)]),
        l.state === 'proposed' && actions(l, 'decline', 'Decline', 'Keep this feedback private to its Case.'),
        l.state === 'approved' && actions(l, 'withdraw', 'Withdraw lesson', 'Remove this guidance from future worker briefs.')));
  }
  return el('div', { class: 'persistent-stack' },
    section('Goals & lessons', 'Track an outcome across Cases and review what Agents can reuse.', button('Create Goal', addGoal, 'primary', 'plus')),
    goals.length ? goals.map(goalCard) : card(el('h2', {}, 'Choose an outcome to track'), text('Use a measured target, a source and a review date. Your first check can suggest an Idea without starting a Case.')),
    el('h2', {}, 'Lessons'), lessons.length ? lessons.slice().reverse().map(lessonCard) :
      card(text('Open a Case thread to propose reusable guidance. The conversation remains in its Case.')));
}

export function workersPage(ui) {
  const { el, state, button, heading, tag, projectFor, simpleSetup, setupField, api, relativeTime } = ui;
  const { reservations, effectiveLimit, policy, queuedQuestions = [] } = state.workers;
  const pending = state.cases.filter(c => !c.continuedBy && c.status === 'queued');
  const waiting = state.workflowRuns.filter(r => r.status === 'queued');
  function edit() {
    const limit = value => el('select', {}, [1,2].map(n => el('option', { value:n, selected:n === value }, String(n))));
    const total = limit(policy.limit), provider = limit(policy.providerLimit);
    const paused = el('input', { type:'checkbox', checked:policy.paused });
    const key = crypto.randomUUID();
    simpleSetup('Worker limits', 'Each Domain can use one model worker. Lowering a limit lets existing work finish. An unconfirmed worker keeps its slot.',
      [setupField('Concurrent Domains', total), setupField('Shared provider limit', provider),
        el('label', { class:'hub-check' }, paused, 'Pause new model work')],
      'Save worker limits', () => api('/api/capacity', { method:'POST', headers:{ 'Idempotency-Key':key },
        body: JSON.stringify({ limit:Number(total.value), providerLimit:Number(provider.value), paused:paused.checked, expectedRevision:policy.revision }) }));
  }
  function stop() {
    const key = crypto.randomUUID();
    simpleSetup('Stop model workers', 'Pause new starts and request cancellation of the current workers. Unconfirmed stops keep their slots. GitHub observations and already authorized releases are separate.',
      reservations.map(s => el('p', {}, title(s.domainId) + ' · ' + (s.kind || 'Worker'))), 'Pause and request stop',
      () => api('/api/capacity', { method:'POST', headers:{ 'Idempotency-Key':key },
        body: JSON.stringify({ action:'stop', expectedRevision:policy.revision, reservations:reservations.map(({ id, revision }) => ({ id, revision })) }) }));
  }
  function release(item) {
    const key = crypto.randomUUID();
    simpleSetup('Release worker', 'WorkChoir checks that the recorded process has ended. It cannot find a process that left that group. A leftover worker could overlap with the next one.',
      [el('label', { class:'hub-check' }, el('input', { type:'checkbox', required:true }), 'I looked for leftover Codex processes and none are running')],
      'Release worker', async () => {
        await api('/api/capacity/release', { method:'POST', headers:{ 'Idempotency-Key':key },
          body: JSON.stringify({ slotId:item.id, revision:item.revision, confirmed:true }) });
        ui.toast('Worker released. Queued work can start.');
      });
  }
  const link = (kind,id,label) => el('a', { class:'text-link', href:'#' + kind + '/' + encodeURIComponent(id) }, label);
  const title = id => projectFor(id)?.name || 'Shared installation';
  const date = value => value && new Date(value).toLocaleString();
  const slot = item => {
    const uncertain = item.status === 'reconciliation_required';
    const overdue = Date.parse(item.deadline) < Date.now();
    const c = state.cases.find(c => c.id === item.runId), run = state.workflowRuns.find(r => r.id === item.runId);
    return el('article', { class:'panel hub-card' }, el('div', { class:'hub-row' }, el('h2', {}, title(item.domainId)),
      tag(uncertain ? 'Stop unconfirmed' : item.stopRequestedAt ? 'Stopping' : overdue ? 'Past deadline' : 'Running', uncertain || item.stopRequestedAt || overdue ? '' : 'green')),
      c ? link('case', c.id, c.title) : run ? link('run', run.id, run.definition.name) : el('strong', {}, item.kind || 'Worker'),
      el('p', {}, 'Reserved ' + (date(item.startedAt) || 'before restart') + ' · Deadline ' + (date(item.deadline) || 'unknown')),
      uncertain && el('p', {}, item.reason || 'Verify termination before reuse. A timeout cannot release this reservation.'),
      item.canRelease && button('Release worker', () => release(item), 'secondary compact'),
      item.canCheck && button('Check worker', async event => {
        const check = event.currentTarget;
        check.disabled = true;
        try {
          await api('/api/capacity/check-guide', { method:'POST', body:JSON.stringify({ slotId:item.id, revision:item.revision }) });
          ui.toast('Worker check passed. The reservation was released.');
        } catch (error) { check.disabled = false; ui.toast(error.message, true); }
      }, 'secondary compact'));
  };
  return el('div', { class:'page persistent-stack' }, heading('SHARED CAPACITY', 'Workers',
    'Up to one worker per Domain. Waiting for review or CI uses no model slot.', button('Edit limits', edit, 'primary')),
    el('section', { class:'panel hub-card' }, el('h2', {}, policy.paused ? 'New starts paused' : reservations.length + ' of ' + effectiveLimit + ' reserved'),
      el('p', {}, 'Domain limit ' + policy.limit + ' · Shared provider limit ' + policy.providerLimit +
        ' · ' + reservations.filter(r => r.status === 'reconciliation_required').length + ' unconfirmed'),
      reservations.some(s => s.status === 'claimed' && !s.stopRequestedAt) && button('Stop model workers', stop, 'secondary compact')),
    reservations.map(slot), el('h2', {}, 'Waiting for a worker'),
    !pending.length && !waiting.length && !queuedQuestions.length && el('p', {}, 'The queue is empty.'),
    queuedQuestions.map(q => el('div', { class:'panel hub-card' },
      link('ask/' + encodeURIComponent(q.domainId), q.id, title(q.domainId) + ' · Queued question'),
      el('p', {}, 'Queued ' + relativeTime(q.updatedAt) + ' · ' + q.message))),
    pending.map(c => el('div', { class:'panel hub-card' }, link('case', c.id, title(c.domainId || c.projectId) + ' · ' + c.title),
      el('p', {}, 'Queued ' + relativeTime(c.createdAt) + ' · ' + (c.queue?.message || 'Awaiting admission.')))),
    waiting.map(r => el('div', { class:'panel hub-card' }, link('run', r.id, title(r.domainId) + ' · ' + r.definition.name),
      el('p', {}, 'Queued ' + relativeTime(r.createdAt) + ' · ' + (policy.paused ? 'New starts paused.' : state.workflowEngine?.state !== 'ready' ? state.workflowEngine?.reason : r.queue?.reason === 'ready' ? 'Awaiting the next coordinator check.' : r.queue?.message)))));
}

const proposeTip = c => {
  if (c.failureCode === 'diff_too_large' || /too large|review limit/i.test(c.error || '')) return 'Separate generated outputs and split large patches before requesting review. Account for all changed files.';
  if (/version|toolchain|install|build tool/i.test([c.error,c.summary,c.question].join(' '))) return 'Verify pinned tool versions and available dependencies before preparing changes.';
  if (c.release?.state === 'blocked') return 'Check the target branch and confirm the reviewed base before requesting release.';
  return '';
};

export function threadPage(ui, id) {
  const { el, api, heading, button, tag, projectFor, simpleSetup, setupField, state, errorPanel, navigate } = ui;
  const page = el('div', { class:'page persistent-stack' }, el('p', { role:'status' }, 'Opening work thread…'));
  const link = (kind, key, label) => el('a', { class:'text-link', href:'#' + kind + '/' + encodeURIComponent(key) }, label);
  const card = (...children) => el('section', { class:'panel hub-card' }, children);
  const row = (...children) => el('div', { class:'hub-row' }, children);
  const date = value => new Date(value).toLocaleString();
  const path = '/api/threads/' + encodeURIComponent(id);
  function lesson(data) {
    const source = state.cases.find(c => c.id === id);
    const input = el('textarea', { required:true, rows:4, maxlength:600, placeholder:'What should a future worker do differently?' });
    input.value = proposeTip(source || {});
    const key = crypto.randomUUID();
    simpleSetup('Propose a lesson', 'Remove private details. Your proposed wording stays with this Case until you approve it for a specific role.',
      [setupField('Reusable guidance',input)], 'Save for review', async () => {
        await api('/api/domains/' + data.domainId + '/persistent/propose', { method:'POST', headers:{ 'Idempotency-Key':key }, body:JSON.stringify({ caseId:id,text:input.value }) });
        navigate('goals',data.domainId);
      });
  }
  function draw(data) {
    if (!page.isConnected) return;
    const item = r => el('li', { class:'thread-step' },
      row(link('case',r.id,(r.change == null ? '' : 'Change ' + (r.change + 1) + ' · ') + r.title),
        tag(r.release === 'merged' && r.verified === false ? 'Merge unverified' : (r.release || r.status).replaceAll('_',' '),
          r.release === 'merged' && r.verified !== false ? 'green' : ''), r.pr && el('strong',{},'PR #' + r.pr)),
      r.feedback && el('p',{},'Owner · ' + r.feedback), r.question && el('p',{},'Worker · ' + r.question),
      r.decision && el('p',{},'Decision · ' + r.decision), el('small',{},date(r.updatedAt)));
    const timeline = el('ol',{class:'thread-list'});
    const more = button('Older events', async () => {
      more.disabled = true;
      try { append(await api(path + '?before=' + more.dataset.next)); }
      catch (error) { ui.toast(error.message,true); } finally { more.disabled=false; }
    },'secondary compact');
    function append(slice) {
      for (const event of slice.events) timeline.append(el('li',{class:'thread-step'},el('small',{},date(event.at),' · ', link('case', event.caseId, 'Open record')),el('p',{},event.message)));
      more.hidden=!slice.next; more.dataset.next=slice.next;
    }
    append(data);
    if (data.historyConflict) {
      page.replaceChildren(
        heading(projectFor(data.domainId)?.name || 'CASE', 'Work thread', data.objective),
        card(el('h2',{},'Conflicting work history'),
          el('p',{},'The current attempt is unclear. Inspect the records below before continuing.'),
          el('ol',{class:'thread-list'},data.records.map(item))),
        card(el('h2',{},'Activity'),timeline,more));
      return;
    }
    const current = data.records.find(r => r.id === data.currentId);
    const past = data.records.filter(r => r.superseded);
    const open = data.records.filter(r => !r.superseded);
    const next = data.deliveryReason ? current : open.find(r => r.parentId && !r.verified) || current;
    const completed = past.filter(r => r.verified);
    const active = state.cases.find(c => c.id === next.id);
    const owner = data.deliveryReason || next.question || ['design_review','outcome_review','review_ready','failed','rework','interrupted','delivery_paused'].includes(next.status) ||
      next.release === 'blocked' ? 'Owner' : next.release && next.release !== 'merged' ? 'GitHub' : 'WorkChoir';
    const action = data.deliveryReason ? 'Inspect plan' : next.question ? 'Answer the worker' : next.status === 'outcome_review' ? 'Verify outcome' : next.status === 'design_review' ? 'Review design' :
      next.status === 'review_ready' ? 'Review change' : next.status === 'failed' ? 'Inspect failure' : 'Open current work';
    page.replaceChildren(
      heading(projectFor(data.domainId)?.name || 'CASE', 'Work thread', data.objective,
        button('Propose a lesson',()=>lesson(data))),
      row(link('thread',data.id,'Permanent link'),el('a',{class:'text-link',href:'#graph/case/'+current.id},'Delivery graph'),
        link('goals',data.domainId,'Goals & lessons')),
      card(el('div',{class:'eyebrow'},'CURRENT DIRECTION'),el('h2',{},data.direction),
        row(tag((next.release||next.status).replaceAll('_',' ')),link('case',next.id,action)),
        el('p',{}, 'Revision ' + next.revision + ' · Updated ' + date(next.updatedAt) + ' · ' + owner),
        data.changeCount != null && el('p',{}, data.verifiedCount + ' of ' + data.changeCount + ' merges verified in this plan'),
        data.deliveryReason && el('p',{}, data.deliveryReason),
        (next.question || active?.queue?.message || active?.release?.reason || active?.error) &&
          el('p',{},next.question || active?.queue?.message || active?.release?.reason || active?.error),
        id !== next.id && link('case',id,'Return to original record')),
      ...(completed.length ? [card(el('h2',{},'Merged before this revision'),el('ol',{class:'thread-list'},completed.map(item)))] : []),
      card(el('h2',{},'Current path'),el('ol',{class:'thread-list'},open.map(item)),
        past.length > 0 && el('details',{},el('summary',{},'Previous records · '+past.length),el('ol',{class:'thread-list'},past.map(item))),
        data.publications.map(p=>el('p',{},'Publication · '+p.state+(p.verifiedAt?' · '+date(p.verifiedAt):''))),
        data.runs.map(r=>row(link('run',r.id,r.name),tag(r.status),r.decisions.map(d=>el('small',{},d.choice))))),
      card(el('h2',{},'Activity'),timeline,more));
  }
  api(path).then(draw).catch(error=>page.replaceChildren(errorPanel(error)));
  return page;
}
