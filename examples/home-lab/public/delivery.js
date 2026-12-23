// Follow explicit retry links only. A title can be shared by unrelated plans.
export function latestAttempt(record, cases) {
  const byId = new Map(cases.map(item => [item.id, item]));
  let current = record;
  while (current.continuedBy) {
    byId.delete(current.id);
    const next = byId.get(current.continuedBy);
    if (!next || next.recoveryOf !== current.id || next.projectId !== record.projectId ||
        next.deliveryMode !== 'phased') return null;
    current = next;
  }
  return current;
}

function changeAdvice(change) {
  if (change.question) return change.question;
  if (change.canRecheck) return 'The worker finished, but the patch exceeded the review limit. Open the change and choose Recheck saved work before retrying.';
  if (change.status === 'review_ready' && !change.evidence?.checks?.some(k => k.independent && k.status === 'fail')) {
    return 'Open the change to inspect its patch and validation evidence. Accepting it and opening a PR are separate decisions.';
  }
  return planImpact(change, change.decision?.note || change.feedback)
    ? 'This direction may change the plan. Rerun research and design, then review the updated sequence before implementation.'
    : 'Retry the change to keep its approved scope. Revise the whole plan to change the architecture, framework or remaining work.';
}

// An immediate suggestion while typing. The server independently checks
// instructions on a retry before giving any worker a writable checkout.
export function planImpact(change, note) {
  if (!change?.deliveryPart || !note?.trim()) return '';
  if (change.scopeReview && note.trim() === change.feedback) return change.scopeReview.action === 'revise' ? change.scopeReview.reason : '';
  const text = note.toLowerCase();
  if (/\b(?:do not|don't|never) (?:change|replace|switch|migrate|rethink)\b/.test(text)) return '';
  if (/\b(?:replan|re-plan|redesign|rethink|change|replace|switch|move|migrate|drop|abandon|revisit|rewrite|use)\b[^.!?\n]{0,80}\b(?:framework|stack|architecture|platform|language|database|goal|requirements?|approach|design|plan|instead of|away from)\b/.test(text) ||
      /\b(?:switch|migrate|move) (?:away from|from|to)\b|\breplace [^.!?\n]{1,60} with\b/.test(text)) {
    return 'This direction may change an earlier decision. A retry is limited to the approved architecture and files.';
  }
  return '';
}

// A plan is an owner decision about scope. Patch reviews stay on their individual Cases.
export function deliveryView(c, ui) {
  const { el, button, state, setupShell, getSource, sourceSummary, workspaceAction, navigate, errorPanel, workStatus, renderContext, cancelCase } = ui;
  const link = (id, label) => el('a', { class: 'continuation-link', href: '#case/' + id }, label, el('span', { 'aria-hidden': 'true' }, ' →'));
  const files = paths => el('div', { class: 'scope-paths' }, paths.map(path => el('code', {}, path)));
  const panel = (...children) => el('section', { class: 'panel delivery-section' }, ...children);
  const related = state.cases.find(item => item.briefFrom === c.id);
  const heading = title => el('h2', {}, title);
  const reviewText = (label, text) => el('p', { class: 'result-text', ...(text.length > 3000
    ? { class: 'result-text long-plan-text', role: 'region', 'aria-label': label, tabindex: 0 } : {}) }, text);
  const root = c.deliveryMode === 'phased';
  const retryResearch = root && c.status === 'failed' && !c.research && c.failureCode === 'invalid_research';
  const failure = retryResearch && c.error === 'The research findings must contain 1 to 6000 characters.'
    ? 'The citations passed, but the findings failed the previous length check. The response was discarded. New attempts accept longer findings.'
    : c.error;
  const unavailable = !state.capabilities.codexAvailable;
  const workerNotice = () => el('p', { class: 'inline-note', role: 'alert' },
    'Home Lab could not run Codex. Check codex --version in the server terminal, restart Home Lab and reload this Case. Your work is saved.');
  const error = el('div', { role: 'alert' });
  async function planFromBrief() {
    const { dialog, content } = setupShell(retryResearch ? 'Retry research' : root ? 'Revise the design' : 'Plan implementation from this brief',
      'Reuse the original objective, issue and attached files. Research and design use two read-only sessions. Implementation waits for you.');
    content.replaceChildren(el('p', { role: 'status' }, 'Checking GitHub main…'));
    let info;
    try { info = await getSource({ caseId: c.id }); }
    catch (err) { content.replaceChildren(errorPanel(err, planFromBrief)); return; }
    if (!content.isConnected || !dialog.open) return;
    const note = el('textarea', { rows: 4, maxlength: 2000, id: 'plan-feedback', placeholder: 'What should the implementation deliver? What should the design change?' });
    const settings = ui.developerControls(c.developerModel);
    const goal = el('textarea', { rows: 3, maxlength: 2000, placeholder: 'Describe the change people should see or use.' });
    goal.value = c.implementationGoal || '';
    note.value = c.feedback || '';
    const issue = el('div', { role: 'alert' });
    const start = button('Start research and design', async () => {
      start.disabled = true;
      try {
        const response = await workspaceAction('/api/cases/' + c.id + '/plan',
          { expectedRevision: c.revision, expectedBase: info.base, note: note.value.trim(),
            developerModel: settings.value(), ...(goal.value.trim() && { implementationGoal: goal.value.trim() }) });
        dialog.close();
        navigate('case', response.case.id);
      } catch (err) { issue.replaceChildren(errorPanel(err, planFromBrief)); start.disabled = false; }
    }, 'primary');
    start.disabled = Boolean(info.dependencies?.some(item => !item.available)) || !state.capabilities.codexAvailable;
    content.replaceChildren(sourceSummary(info, c.baseCommit), el('strong', {}, c.title),
      ui.setupField('Implementation goal', goal, 'The finished behavior takes priority over preparation steps in the original brief.'),
      settings.box,
      el('details', {}, el('summary', {}, 'Original brief'), el('p', { class: 'result-text' }, c.objective)), files(c.contextBundle?.files.map(item => item.path) || []),
      el('div', { class: 'form-field' }, el('label', { for: note.id }, 'Direction for the plan'), note),
      el('p', {}, 'The original work stays in history. Live sessions use your provider quota. No patch will be applied or published.'), issue, start);
  }
  if (c.deliveryPart) {
    const part = c.deliveryPart;
    return panel(link(part.parentId, 'Back to implementation plan'), heading('Change ' + (part.index + 1) + ' of ' + part.total),
      part.direction && el('p', {}, el('strong', {}, 'Approved direction · '), part.direction),
      el('p', {}, part.change.objective), files(part.change.files), el('strong', {}, 'Verify'), el('p', {}, part.change.validation),
      part.previousMerge && el('p', {}, 'Required previous merge · ', el('code', {}, part.previousMerge.slice(0, 8))),
      el('details', {}, el('summary', {}, 'Approved architecture decisions'), el('p', { class: 'result-text' }, part.decisions)));
  }
  if (!root) {
    if (related) return panel(link(related.id, 'Open implementation plan'));
    if (!c.canPlan || !ui.releaseEnabled) return null;
    return panel(heading('Need more than one change?'),
      el('p', {}, 'Use the same brief for research, design and a series of small implementation PRs. You review the plan before any code is prepared.'),
      unavailable ? workerNotice() : button('Plan implementation from this brief', planFromBrief, 'secondary compact'));
  }
  function previousAttempt() {
    const latest = latestAttempt(c, state.cases);
    const ready = latest?.status === 'design_review';
    const total = latest?.design?.changes.length;
    return el('section', { class: 'panel delivery-section attempt-panel' },
      el('div', { class: 'attempt-title' }, heading(latest ? 'Latest attempt' : 'Newer attempt'), latest && workStatus(latest)),
      el('p', {}, ready
        ? (total === 1 ? '1 proposed change is' : total + ' proposed changes are') + ' ready for your review. Implementation waits for your approval.'
        : 'This record is read-only. Work continued in a newer attempt.'),
      el('a', { class: 'button primary', href: '#case/' + (latest?.id ?? c.continuedBy) },
        ready ? 'Open current plan' : latest ? 'Open latest attempt' : 'Open the next attempt'),
      c.error && el('details', {}, el('summary', {}, 'Why this attempt stopped'), el('p', {}, c.error)));
  }
  const children = state.cases.filter(item => item.deliveryPart?.parentId === c.id && (!item.continuedBy || item.continuedBy === c.continuedBy));
  const openChange = children.find(item => item.id === c.revisionTarget?.changeId && item.revision === c.revisionTarget.changeRevision);
  const merged = children.filter(item => item.release?.state === 'merged').length;
  const count = c.design?.changes.length || 0;
  const actions = el('fieldset', { class: 'continuation-actions delivery-actions', 'aria-label': 'Delivery actions', disabled: Boolean(state.connection) });
  const control = (label, action, style) => button(label, async () => {
    for (const b of actions.querySelectorAll('button')) b.disabled = true;
    try {
      await workspaceAction('/api/cases/' + c.id + '/delivery',
        { action, expectedRevision: c.revision, actionDigest: c.planDigest });
    } catch (err) {
      error.replaceChildren(errorPanel(err));
      for (const b of actions.querySelectorAll('button')) b.disabled = false;
    }
  }, style);
  const busy = ['queued', 'preparing', 'running', 'validating'].includes(c.status);
  if (!c.continuedBy) {
    if (busy) actions.append(button('Cancel preparation', () => cancelCase(c)));
    else if (c.status === 'design_review') actions.append(control('Approve plan and prepare first change', 'approve', 'primary'), button('Request revised design', planFromBrief));
    else if (c.status === 'implementing') actions.append(control('Pause after current change', 'pause'));
    else if (c.status === 'delivery_paused') actions.append(control('Resume preparations', 'resume', 'primary'));
    else if (c.canPlan) actions.append(button(retryResearch ? 'Retry research' : 'Prepare a revised design', planFromBrief, 'primary'));
  }
  const missingWorker = unavailable && !c.continuedBy && !busy && (c.canPlan || ['design_review', 'delivery_paused'].includes(c.status));
  if (missingWorker) for (const b of actions.querySelectorAll('button')) b.disabled = true;
  const message = c.status === 'delivered'
    ? 'All planned changes merged into main. Verify deployment separately.'
    : retryResearch ? 'Research stopped before design. Retry with the original brief and attachments. Implementation waits for your approval.'
    : c.status === 'failed' && c.research && !c.design ? 'Research finished, but design stopped. A revised plan starts with fresh research. Implementation has not started.'
    : c.status === 'delivery_paused' ? 'Future preparations are paused. Current changes and PRs have their own controls.'
      : c.planApproval ? 'Review each patch and authorize its PR separately. The next worker starts only after the previous merge is confirmed on main.'
        : c.design ? 'Approval allows up to ' + count + ' implementation sessions, one at a time. Review each patch and authorize each PR separately.'
          : 'Two read-only sessions inspect the brief and document design decisions. Implementation waits for your approval.';
  const controls = !c.continuedBy && panel(el('p', {}, message), failure && errorPanel({ message: failure }), actions, error);
  return el('div', { class: 'page detail-page delivery-page' },
    el('a', { class: 'back-link', href: '#work' }, '← All work'),
    el('div', { class: 'eyebrow' }, c.continuedBy ? 'DEVELOPER · PREVIOUS ATTEMPT' : 'DEVELOPER · PHASED DELIVERY'),
    el('div', { class: 'attempt-title' }, el('h1', {}, c.title), workStatus(c)),
    el('p', { class: 'field-hint' }, ui.developerLabel(c)),
    c.implementationGoal && panel(heading('Implementation goal'), reviewText('Implementation goal', c.implementationGoal)),
    c.outcomeReview && panel(heading('Outcome verified'), reviewText('Observed behavior', c.outcomeReview.observed),
      el('strong', {}, 'Evidence · ' + c.outcomeReview.merge.slice(0, 8)), reviewText('Evidence', c.outcomeReview.evidence)),
    !c.continuedBy && ui.queuePanel(c.status === 'queued' ? c : children.find(child => child.status === 'queued')),
    missingWorker && workerNotice(),
    openChange && panel(el('div', { class: 'attempt-title' },
      heading('Change ' + (openChange.deliveryPart.index + 1) + ' · ' + openChange.deliveryPart.change.title), workStatus(openChange)),
    el('p', { class: 'result-text' }, changeAdvice(openChange)),
    el('div', { class: 'continuation-actions' },
      openChange.question && button('Answer Developer', () => ui.continuationDialog(openChange, c), 'primary compact', 'people'),
      link(openChange.id, 'Open current change'),
      button('Revise whole plan', () => ui.continuationDialog(openChange, c, true), 'secondary compact', 'design'))),
    c.planContext && panel(heading('Current direction'), el('p', { class: 'result-text' }, c.planContext.direction),
      c.revisesChange && link(c.revisesChange, 'View change that prompted revision')),
    c.status === 'failed' && controls,
    c.continuedBy ? previousAttempt() : ui.workPanel(ui, 'case', c.id, c.status === 'failed' ? 'failed' : 'embedded'),
    panel(heading('Brief'), el('p', { class: 'result-text' }, c.objective),
      c.criteria && el('p', {}, 'Acceptance criteria · ', c.criteria), !c.planContext && c.feedback && el('p', {}, 'Owner direction · ', c.feedback),
      c.briefFrom && link(c.briefFrom, c.recoveryOf === c.briefFrom ? 'Previous attempt' : 'Original brief'), c.baseCommit && el('p', {}, 'Research base · ', el('code', {}, c.baseCommit.slice(0, 8)))),
    renderContext(c),
    c.research && panel(heading('Research findings'), reviewText('Research findings', c.research.findings),
      el('strong', {}, c.research.attachments ? 'Repository files cited' : 'Files cited by the Agent'), files(c.research.sources),
      c.research.pins?.map(pin => el('p', {}, 'Pinned dependency · ', el('code', {}, pin.path + ' @ ' + pin.pin.slice(0, 12)))),
      c.research.attachments?.length && el('div', {}, el('strong', {}, 'Attachments cited'), files(c.research.attachments))),
    c.design && panel(heading('Architecture decisions'), reviewText('Architecture decisions', c.design.decisions)),
    c.design && panel(el('div', { class: 'attempt-title' }, heading('Implementation sequence'), el('strong', {}, merged + ' of ' + count + ' merged')),
      el('ol', { class: 'change-list' }, c.design.changes.map((change, index) => {
        const child = children.find(item => item.deliveryPart.index === index);
        const waiting = c.continuedBy ? 'Previous proposal' : !c.planApproval ? 'Awaiting plan approval' : index > merged ? 'After change ' + index + ' merges' : 'Waiting to start';
        return el('li', {}, el('div', { class: 'attempt-title' }, el('h3', {}, change.title),
          child ? workStatus(child) : el('span', {}, waiting)), el('p', {}, change.objective), files(change.files),
        el('p', {}, el('strong', {}, 'Verify · '), change.validation),
        child && link(child.id, child.release?.pr ? 'Open change and PR #' + child.release.pr.number : 'Open change ' + (index + 1)));
      }))),
    c.status !== 'failed' && controls,
    el('details', { class: 'panel delivery-section' }, el('summary', {}, 'Activity and decision history'),
      c.events?.map(event => el('p', {}, new Date(event.at).toLocaleString(), ' · ', event.message))));
}
