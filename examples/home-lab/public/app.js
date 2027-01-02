import { setupPage } from './setup.js';
import { inboxPage, requestPanel, startJob, designComparison } from './inbox.js';
import { outcomePanel } from './outcome-checks.js';
import { organizationPage } from './organization.js';
import { repliesPanel } from './cookout.js';
import { teamPage } from './team-tools.js';
import { openStarterTeam } from './starter-teams.js';
import { askLink, conversationPage } from './conversations.js';
let persistentUI;
import { graphPage, graphRows, workPanel } from './work-graph.js';
import { workGraph } from './graph-model.js';
import { deliveryView, latestAttempt, planImpact } from './delivery.js';
import { domainTabs, workspacePage } from './workspace.js';

const $ = (selector, root = document) => root.querySelector(selector);
const state = {
  token: null, projects: [], domains: [], squads: [], agents: [], roleTemplates: [], domainWorkflows: [], workflowRuns: [], recommendations: [], runtimeProfiles: [], workflows: [], productExamples: [], cases: [],
  capabilities: {}, limitations: [], mode: 'demo', loaded: false, polling: false,
  detail: null, detailRequest: 0, reviewNotes: new Map(), applyErrors: new Map(), applyUnknown: new Set(), releaseErrors: new Map(), releaseUnknown: new Set(), releaseMode: new Map(), pending: new Set(), workFilter: { project: '', status: 'all' },
};
const ACTIVE = new Set(['queued', 'preparing', 'running', 'validating']);
const RELEASE_ACTIVE = new Set(['preparing', 'publishing', 'waiting_ci', 'waiting_review', 'ready', 'blocked', 'merging']);
const RELEASE_STATUS = { preparing: 'Preparing commit', publishing: 'Opening pull request', waiting_ci: 'Waiting for CI', waiting_review: 'Waiting for GitHub review', ready: 'Ready to merge', blocked: 'Release blocked', merging: 'Merging pull request', merged: 'Merged', closed: 'Pull request closed', paused: 'Observation paused', reconciliation_required: 'Release needs inspection' };
const CONTEXT_LIMITS = { maxFiles: 100, maxFileBytes: 10 * 1024 * 1024, maxTotalBytes: 25 * 1024 * 1024, excludedDirectories: ['.git', '.aws', '.ssh', '.codex', '.agents', 'node_modules'], excludedNames: ['.env'] };
const STATUS = {
  design_review: 'Review design', implementing: 'In delivery', outcome_review: 'Verify outcome', delivered: 'Outcome verified', delivery_paused: 'Delivery paused',
  queued: 'Queued', preparing: 'Preparing', running: 'In progress', validating: 'Validating',
  review_ready: 'Ready for review', accepted: 'Accepted', rework: 'Rework requested',
  failed: 'Failed', interrupted: 'Interrupted', canceled: 'Canceled',
  waiting_review: 'Owner review', waiting_answer: 'Needs your answer', blocked: 'Blocked', rejected: 'Rejected', reconciliation_required: 'Needs inspection', no_change: 'No useful change', expired: 'Expired',
};
const paths = {
  archive: 'M3 4h18v4H3z M5 8v12h14V8 M10 12h4',
  restore: 'M4 10a8 8 0 1 1 2 8 M4 4v6h6 M12 8v5l3 2',
  grid: 'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
  work: 'M8 5V3h8v2 M3 6h18v14H3z M3 11c5 3 13 3 18 0 M10 12h4',
  inbox: 'M4 4h16l2 13v3H2v-3L4 4z M3 14h5l2 3h4l2-3h5',
  layers: 'm12 3 10 5-10 5L2 8l10-5z M2 12l10 5 10-5 M2 16l10 5 10-5',
  graph: 'M3 3h6v6H3z M15 15h6v6h-6z M3 15h6v6H3z M6 9v6 M6 12h12v3',
  target: 'M12 2v3m0 14v3M2 12h3m14 0h3 M20 12a8 8 0 1 1-16 0 8 8 0 0 1 16 0 M14 12a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  plus: 'M12 5v14 M5 12h14', arrow: 'M5 12h14 M13 6l6 6-6 6',
  chevron: 'm9 5 7 7-7 7', close: 'm6 6 12 12 M18 6 6 18',
  check: 'm5 12 4 4L19 6', clock: 'M12 8v5l3 2 M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0',
  code: 'm8 6-6 6 6 6 M16 6l6 6-6 6 M14 3l-4 18',
  design: 'm16 3 5 5-12 12-6 1 1-6L16 3z M13 6l5 5',
  spark: 'm12 2 3 7 7 3-7 3-3 7-3-7-7-3 7-3 3-7z',
  pulse: 'M2 12h5l3-8 4 16 3-8h5',
  people: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2 M22 21v-2a4 4 0 0 0-3-3.87 M16 3.13a4 4 0 0 1 0 7.75 M13 7a4 4 0 1 1-8 0 4 4 0 0 1 8 0',
  shield: 'm12 2 9 4v6c0 5-9 10-9 10S3 17 3 12V6l9-4z M8 12l3 3 5-6',
  github: 'M9 19c-4 1-4-2-6-2 M15 22v-4c0-1 .1-1.6-.5-2 4.5-.5 7.5-2.2 7.5-7a5.5 5.5 0 0 0-1.5-3.8A5 5 0 0 0 20 1s-1.5-.5-5 2a13 13 0 0 0-6 0C5.5.5 4 1 4 1a5 5 0 0 0-.5 4.2A5.5 5.5 0 0 0 2 9c0 4.8 3 6.5 7.5 7-.6.4-.5 1-.5 2v4',
  external: 'M14 3h7v7 M21 3 10 14 M10 3H3v18h18v-7',
  file: 'M14 2H4v20h16V8l-6-6z M14 2v6h6 M8 13h8 M8 17h5',
  refresh: 'M20 7V2l-3 3A9 9 0 0 0 3 10 M4 17v5l3-3a9 9 0 0 0 14-5 M20 2h-5 M4 22h5',
  download: 'M12 3v12 M7 10l5 5 5-5 M4 16v5h16v-5',
  alert: 'm12 3 10 18H2L12 3z M12 9v5 M12 17v1',
  lock: 'M6 10V7a6 6 0 0 1 12 0v3 M4 10h16v12H4z M12 14v4',
  menu: 'M3 6h18 M3 12h18 M3 18h18',
};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'text') node.textContent = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2).toLowerCase(), value);
    else if (key === 'disabled' || key === 'checked' || key === 'selected') node[key] = value;
    else node.setAttribute(key, value === true ? '' : String(value));
  }
  for (const child of children.flat(Infinity)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}
function icon(name, size = 20) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  for (const [key, val] of Object.entries({ viewBox: '0 0 24 24', width: size, height: size, fill: 'none', stroke: 'currentColor', 'stroke-width': '1.65', 'stroke-linecap': 'round', 'stroke-linejoin': 'round', 'aria-hidden': 'true' })) svg.setAttribute(key, val);
  const path = document.createElementNS(svg.namespaceURI, 'path');
  path.setAttribute('d', paths[name] || paths.layers); svg.append(path); return svg;
}
const button = (label, action, style = 'secondary', symbol) => el('button', { type: 'button', class: `button ${style}`, onclick: action }, symbol && icon(symbol, 17), label);
const projectFor = (id) => state.projects.find((p) => p.id === id);
const workflowFor = (id) => state.workflows.find((w) => w.id === id);
const caseList = (id, archived = false) => state.cases.filter(c => Boolean(c.archive?.archived) === archived && (!id || (c.domainId || c.projectId) === id)).sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
// The host decides what waits on the owner. The board connection uses the same answer.
const needsReview = c => c.needsOwner === true;
const needsAttention = c => c.historyConflict || !c.continuedBy && (c.queue?.blocked || ['delivery_paused', 'waiting_answer', 'rework', 'failed', 'canceled', 'interrupted'].includes(c.status) ||
  ['paused', 'blocked', 'reconciliation_required', 'waiting_review'].includes(c.release?.state) ||
  (c.status === 'accepted' && !c.release && selectedRepository(c)?.release?.enabled) ||
  (c.status === 'review_ready' && c.evidence?.checks?.some(k => k.independent && k.status === 'fail')));
const workInProgress = c => !c.continuedBy && (c.status === 'implementing' || ACTIVE.has(c.status) || (RELEASE_ACTIVE.has(c.release?.state) && (c.release.state !== 'blocked' || c.release.pr)));
function selectedRepository(c) {
  const project = projectFor(c.projectId);
  const binding = repositoryBindings(project).find(item => item.id === c.repositoryBindingId);
  return binding ? { ...project, ...binding, id: project.id } : project;
}
const activeCases = () => state.cases.filter(workInProgress);
const reviewCases = () => state.cases.filter(c => !c.archive?.archived && needsReview(c));
const formatBytes = (bytes) => bytes < 1024 ? `${bytes} B` : bytes < 1024 * 1024 ? `${(bytes / 1024).toFixed(1)} KiB` : `${(bytes / (1024 * 1024)).toFixed(1)} MiB`;
const relativeTime = (date) => {
  const seconds = Math.max(0, (Date.now() - new Date(date).getTime()) / 1000);
  if (!Number.isFinite(seconds)) return 'Just now';
  if (seconds < 60) return 'Just now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`;
  return new Date(date).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};
function route() {
  const [view = 'portfolio', id, graphId] = location.hash.slice(1).split('/');
  if (view === 'graph' && ['case', 'run'].includes(id)) {
    try { return { view, kind: id, id: decodeURIComponent(graphId || '') }; }
    catch { return { view, kind: id, id: null }; }
  }
  let decodedId = null;
  try { decodedId = id ? decodeURIComponent(id) : null; } catch { /* Invalid links fall back to the missing-record state. */ }
  return { view: view === 'project' ? 'domain' : view || 'portfolio', id: decodedId };
}
function navigate(view, id) { location.hash = `${view}${id ? `/${encodeURIComponent(id)}` : ''}`; }
function tag(text, kind = '') { return el('span', { class: `tag ${kind}` }, text); }
function statusBadge(status) { return el('span', { class: `status status-${status}` }, el('span', { class: 'status-dot' }), STATUS[status] || status); }
function workStatus(c) {
  if (c.historyConflict) return tag('Conflicting history');
  if (c.delivery?.reason) return tag('Progress held');
  if (c.mergeEvidence && !c.mergeEvidence.verified) return tag('Merge reported · needs verification');
  if (c.continuedBy) return tag('Continued');
  if (c.status === 'waiting_answer' && c.designQuestion) {
    const request = state.designRequests?.find(item => item.caseId === c.id);
    const response = state.workflowRuns.find(item => item.id === request?.runId);
    return tag(request?.status === 'blocked' ? 'Designer needed' : response?.status === 'waiting_review' ? 'Review Designer response' :
      response ? 'Designer · ' + labelFor(response.status) : 'Requesting design');
  }
  if (c.queue?.blocked) return statusBadge('blocked');
  if (c.status === 'implementing') {
    const current = workGraph(state, 'case', c.id)?.overall;
    if (current?.label === STATUS.waiting_answer) return statusBadge('waiting_answer');
    if (current?.tone === 'blocked') return statusBadge('blocked');
    if (current?.tone === 'review') return statusBadge('waiting_review');
  }
  if (c.status === 'review_ready' && needsAttention(c)) return tag('Changes needed'); return c.release ? el('span', { class: `status release-status release-${c.release.state}` }, el('span', { class: 'status-dot' }), RELEASE_STATUS[c.release.state] || c.release.state) : statusBadge(c.status); }
function executorBadge(project, large = false) {
  if (!project?.executor || !hasPreparationRepository(project)) return el('span', { class: 'executor-label' }, 'Domain workspace');
  return el('span', { class: `executor-label ${large ? 'large' : ''}` }, el('span', { class: `connection-dot ${project?.executor === 'demo' ? 'demo' : ''}` }), project?.executor === 'demo' ? 'Deterministic demo' : 'Live Codex');
}
function projectMark(project, small = false) {
  const node = el('span', { class: `project-mark ${small ? 'small' : ''}`, 'aria-hidden': 'true' }, (project?.name || '?').split(/\s+/).slice(0, 2).map((s) => s[0]).join(''));
  if (/^#[0-9a-f]{6}$/i.test(project?.color || '')) node.style.backgroundColor = project.color;
  return node;
}
function toast(message, error = false) {
  const node = $('#toast'); node.textContent = message; node.className = `toast ${error ? 'error' : ''}`; node.hidden = false;
  clearTimeout(toast.timer); toast.timer = setTimeout(() => { node.hidden = true; }, error ? 8000 : 4500);
}
function connectionWarning(reason) {
  if (reason === state.connection || state.connection === 'expired') return;
  state.connection = reason;
  const banner = $('#connection-warning');
  banner.hidden = !reason;
  for (const group of document.querySelectorAll('.delivery-actions')) group.disabled = Boolean(reason);
  if (!reason) { banner.replaceChildren(); return; }
  const message = reason === 'expired'
    ? 'Your Home Lab session has ended. Save any unsent edits, then reload to review the latest work.'
    : 'Home Lab is offline. The information shown may be out of date. Start your local server to reconnect.';
  banner.replaceChildren(el('span', {}, message), button('Reload Home Lab', () => window.location.reload(), 'secondary compact'));
}
async function api(path, options = {}) {
  const headers = { Authorization: `Bearer ${state.token}`, ...options.headers };
  if (options.body) { headers['Content-Type'] = 'application/json'; headers['Idempotency-Key'] ||= crypto.randomUUID(); }
  let response;
  try { response = await fetch(path, { ...options, headers, credentials: 'same-origin', cache: 'no-store' }); }
  catch (error) {
    if (error.name === 'AbortError') throw error;
    if (state.loaded) connectionWarning('offline');
    throw new Error('Home Lab could not confirm the request. Reconnect and check the latest state before trying again.', { cause: error });
  }
  if (!response.ok) {
    const data = await response.json().catch(() => ({}));
    if (response.status === 401 && data.error?.code === 'unauthorized' && state.loaded) connectionWarning('expired');
    const error = new Error(data.error?.message || `Request failed (${response.status}).`);
    error.code = data.error?.code; error.status = response.status; throw error;
  }
  return options.blob ? response.blob() : options.text ? response.text() : response.json();
}
function uploadCase(body, key, onProgress) {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest();
    request.open('POST', '/api/cases');
    request.setRequestHeader('Authorization', `Bearer ${state.token}`);
    request.setRequestHeader('Content-Type', 'application/json');
    request.setRequestHeader('Idempotency-Key', key);
    request.responseType = 'json';
    request.upload.addEventListener('progress', (event) => onProgress(event.lengthComputable ? Math.round(event.loaded / event.total * 100) : null));
    request.upload.addEventListener('load', () => onProgress(100));
    request.addEventListener('load', () => {
      if (request.status >= 200 && request.status < 300 && request.response) resolve(request.response);
      else {
        const error = new Error(request.response?.error?.message || `Request failed (${request.status}).`);
        error.code = request.response?.error?.code; error.status = request.status; reject(error);
      }
    });
    request.addEventListener('error', () => reject(new Error('The upload connection was interrupted. Retry with the same files to safely reopen any work already created.')));
    request.addEventListener('abort', () => reject(new Error('The upload was interrupted. Your selected files are still available to retry.')));
    request.send(body);
  });
}
function fileBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () => resolve(String(reader.result).slice(String(reader.result).indexOf(',') + 1)));
    reader.addEventListener('error', () => reject(new Error(`Could not read ${file.name}. Select the file again and retry.`)));
    reader.addEventListener('abort', () => reject(new Error(`Reading ${file.name} was interrupted. Retry the upload.`)));
    reader.readAsDataURL(file);
  });
}
function empty(title, detail, action) {
  return el('div', { class: 'empty-state' }, el('span', { class: 'empty-icon' }, icon('layers', 26)), el('h3', {}, title), el('p', {}, detail), action);
}
function errorPanel(error, retry) {
  return el('div', { class: 'error-panel', role: 'alert' }, icon('alert', 22), el('div', {}, el('h3', {}, 'Something needs attention'), el('p', {}, error.message || String(error)), retry && button('Try again', retry, 'secondary', 'refresh')));
}
function heading(kicker, title, description, actions) {
  return el('div', { class: 'page-heading' }, el('div', {}, el('div', { class: 'eyebrow' }, kicker), el('h1', {}, title), description && el('p', { class: 'page-description' }, description)), actions && el('div', { class: 'heading-actions' }, actions));
}
function sectionTitle(title, detail, action) {
  return el('div', { class: 'section-heading' }, el('div', {}, el('h2', {}, title), detail && el('p', {}, detail)), action);
}
function setupField(label, control, hint) {
  if (!control.id) control.id = `field-${crypto.randomUUID()}`;
  return el('div', { class: 'form-field' }, el('label', { for: control.id }, label), control, hint && el('p', { class: 'field-hint' }, hint));
}
const lines = (value) => String(value || '').split('\n').map((item) => item.trim()).filter(Boolean);
const labelFor = (value) => String(value || 'Unknown').replaceAll('_', ' ').replaceAll('-', ' ');
const agentFor = (id) => state.agents.find((item) => item.id === id);
const templateFor = (id) => state.roleTemplates.find((item) => item.id === id);
const domainAgents = (id) => state.agents.filter((item) => !id || item.domainId === id);
const domainFlows = (id) => state.domainWorkflows.filter((item) => !id || (item.domainId || item.draft?.domainId) === id);
const domainRuns = (id, archived = false) => state.workflowRuns.filter(item => Boolean(item.archive?.archived) === archived && (!id || item.domainId === id)).sort((a, b) => new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt));
const ownerDecision = run => run.needsOwner === true;
const workflowReviewRuns = () => state.workflowRuns.filter(run => !run.archive?.archived && ownerDecision(run));
const workflowActiveRuns = () => state.workflowRuns.filter((item) => ['queued', 'running'].includes(item.status));
const repositoryBindings = (domain) => (domain?.resources || []).filter((item) => item.kind === 'repository' && item.enabled !== false);
function hasPreparationRepository(domain) { return domain?.executor === 'demo' || Boolean(domain?.repositoryPath || domain?.githubRepository || repositoryBindings(domain).length); }
function runtimeName(value) { return ({ 'local-session': 'Local · fresh session', local: 'Local · fresh session', 'docker-microvm': 'Docker microVM', docker: 'Docker microVM', cloud: 'Cloud', 'docker-cloud': 'Cloud' })[value] || labelFor(value); }
function readableList(value) { return Array.isArray(value) ? value.map((item) => typeof item === 'string' ? item : item.message || item.reason || item.name || item.id || '').filter(Boolean) : typeof value === 'string' ? [value] : []; }
function dataNotice(message) { return el('div', { class: 'inline-note' }, icon('shield', 18), el('p', {}, message)); }
let workspaceRequest = 0;
async function reloadWorkspace() {
  const request = ++workspaceRequest;
  const data = await api('/api/bootstrap', { headers: { 'X-WorkChoir-Index': state.cursor || 'start' } });
  // A server started before this upgrade still serves the original asset list.
  if (data.workers && !persistentUI) persistentUI = await import('./persistent.js');
  if (request !== workspaceRequest) return false;
  connectionWarning(null);
  if (data.unchanged) return false;
  if (data.changes) {
    const { changes, removed, ...sections } = data;
    const cases = new Map(state.cases.map(item => [item.id, item]));
    for (const id of removed) cases.delete(id);
    for (const item of changes) cases.set(item.id, item);
    Object.assign(state, sections, { cases: [...cases.values()] });
    if (sections.domains) state.projects = sections.domains;
  } else {
    const projects = data.domains || data.projects || [];
    Object.assign(state, data, { domains: projects, projects, loaded: true });
  }
  return true;
}
async function workspaceAction(path, body, success, commandKey) {
  const result = await api(path, { method: 'POST', body: JSON.stringify(body), ...(commandKey ? { headers: { 'Idempotency-Key': commandKey } } : {}) });
  await reloadWorkspace(); render(); if (success) toast(success); return result;
}
function setupShell(title, description) {
  const dialog = $('#setup-dialog');
  dialog.returnValue = '';
  dialog.removeAttribute('aria-busy');
  const close = button('', () => { if (dialog.getAttribute('aria-busy') !== 'true') dialog.close(); }, 'icon-button', 'close'); close.setAttribute('aria-label', 'Close setup');
  const content = el('div', { class: 'setup-content' });
  dialog.replaceChildren(el('div', { class: 'setup-shell' }, el('div', { class: 'dialog-top' }, el('div', {}, el('div', { class: 'eyebrow' }, 'DOMAIN WORKSPACE'), el('h2', { id: 'setup-title' }, title)), close), el('p', { class: 'dialog-description' }, description), content));
  if (!dialog.open) dialog.showModal(); return { dialog, content };
}
function setupError(container, error) { container.replaceChildren(errorPanel(error)); container.scrollIntoView({ block: 'nearest' }); }
function simpleSetup(title, description, fields, submitLabel, action) {
  const { dialog, content } = setupShell(title, description); const errors = el('div');
  const submit = el('button', { type: 'submit', class: 'button primary' }, submitLabel);
  const form = el('form', { onsubmit: async (event) => {
    event.preventDefault(); if (!form.reportValidity()) return; submit.disabled = true; errors.replaceChildren();
    try { await action(); dialog.close(); await reloadWorkspace(); render(); } catch (error) { setupError(errors, error); } finally { submit.disabled = false; }
  } }, fields, errors, el('div', { class: 'setup-actions' }, button('Cancel', () => dialog.close()), submit));
  content.append(form);
}
function openDomainSetup() { openStarters(); }
function openStarters(domainId) {
  return openStarterTeam({ el, button, api, setupShell, setupField, setupError, reloadWorkspace, render, navigate, toast }, domainId);
}
function openSquadSetup(domainId) {
  const name = el('input', { required: true, maxlength: 100, placeholder: 'For example, Product team' });
  simpleSetup('Create a Squad', 'A Squad brings together Agents working toward related objectives in this Domain.', [setupField('Squad name', name)], 'Create Squad', async () => {
    await api(`/api/domains/${encodeURIComponent(domainId)}/squads`, { method: 'POST', body: JSON.stringify({ name: name.value.trim() }) }); toast('Squad created.');
  });
}
function guidedSetup(title, steps, preview, startAtReview = false) {
  const { dialog, content } = setupShell(title, 'Answer a few questions, then review the editable permissions and runtime plan.');
  let step = 0, busy = false; const answers = new Map();
  const conversation = el('ol', { class: 'setup-conversation', 'aria-label': 'Guided setup conversation' });
  const editor = el('form', { class: 'setup-editor' }); const errors = el('div');
  content.append(el('div', { class: 'setup-layout' }, conversation, editor));
  function draw() {
    conversation.replaceChildren(...steps.map((item, index) => el('li', { class: index === step ? 'current' : answers.has(index) ? 'answered' : '' }, el('span', { class: 'setup-question-number' }, index + 1), el('div', {}, el('strong', {}, item.prompt), answers.has(index) && el('p', {}, answers.get(index)), answers.has(index) && button('Edit answer', () => { step = index; draw(); }, 'quiet compact')))));
    const review = step === steps.length;
    const back = button('Back', () => { step = Math.max(0, step - 1); draw(); }); back.disabled = step === 0 || busy;
    const next = el('button', { type: 'submit', class: 'button primary', disabled: busy }, busy ? 'Preparing preview…' : review ? 'Preview permissions and plan' : 'Continue', icon('arrow', 16));
    editor.replaceChildren(el('div', { class: 'eyebrow' }, review ? 'EDITABLE REVIEW' : `QUESTION ${step + 1} OF ${steps.length}`), el('h3', {}, review ? 'Review the complete setup.' : steps[step].prompt), ...(review ? steps.flatMap((item) => [el('h4', {}, item.title || item.prompt), ...item.fields]) : steps[step].fields), errors, el('div', { class: 'setup-actions' }, back, next));
    editor.onsubmit = async (event) => {
      event.preventDefault(); if (busy || !editor.reportValidity()) return;
      errors.replaceChildren();
      if (!review) { answers.set(step, steps[step].summary()); step++; draw(); return; }
      busy = true; dialog.setAttribute('aria-busy', 'true'); draw();
      try { await preview({ dialog, content, back: () => { busy = false; content.replaceChildren(el('div', { class: 'setup-layout' }, conversation, editor)); draw(); } }); }
      catch (error) { setupError(errors, error); busy = false; draw(); }
      finally { dialog.setAttribute('aria-busy', 'false'); }
    };
  }
  if (startAtReview) {
    step = steps.length;
    steps.forEach((item, index) => answers.set(index, item.summary()));
  }
  draw();
}
function renderReadiness(readiness) {
  if (!readiness) return el('p', { class: 'field-hint' }, 'Readiness has not been reported.');
  const dimensions = readiness.checks || readiness.dimensions || readiness;
  const entries = Array.isArray(dimensions) ? dimensions.map((item) => [item.name || item.id || item.kind, item]) : Object.entries(dimensions).filter(([, value]) => value && typeof value === 'object');
  if (!entries.length) return el('p', { class: 'field-hint' }, readiness.reason || readiness.message || labelFor(readiness.status || readiness.state));
  return el('ul', { class: 'readiness-list' }, entries.map(([name, value]) => el('li', {}, el('strong', {}, labelFor(name)), tag(labelFor(value.status || value.state || (value.ready === true ? 'ready' : 'unknown')), value.ready === true || value.status === 'ready' ? 'green' : ''), el('p', {}, value.reason || value.message || value.detail || ''))));
}
function agentMethods(agent) {
  if (agent.state !== 'active') return null;
  const skills = (state.agentSkills || []).filter(s => !s.agentId || s.agentId === agent.id);
  const target = agent.guideOnly ? 'advisor' : agent.id;
  return el('div', { class: 'agent-methods' },
    el('details', {}, el('summary', {}, 'Capabilities and Skills'),
      el('p', {}, (agent.capabilities || []).join(' · ')),
      el('div', { class: 'talk-methods' }, skills.map(s =>
        askLink(el, agent.domainId, s.name, { agent: target, skill: s.id }, 'text-link'))),
      el('a', { class: 'text-link', href: '#skills/' + agent.domainId + '/new?agent=' + encodeURIComponent(target) }, 'All Skills →')),
    askLink(el, agent.domainId, agent.guideOnly ? 'Ask the advisor' : 'Talk to ' + agent.name, { agent: target }, 'button secondary compact'));
}
function renderAgentCard(agent) {
  const template = templateFor(agent.roleTemplateId); const squad = state.squads.find((item) => item.id === agent.squadId);
  const status = agent.state || agent.status || 'draft';
  const guideDomain = agent.guideOnly && status === 'active' && projectFor(agent.domainId);
  const summary = guideDomain
    ? 'Prepare the guide for ' + guideDomain.name + ' and answer questions with citations.'
    : agent.purpose || 'No purpose recorded.';
  return el('article', { class: 'agent-card panel' }, el('div', { class: 'agent-card-top' }, el('span', { class: 'role-icon' }, icon(template?.icon || 'people', 22)), tag(labelFor(status), status === 'active' ? 'green' : '')), el('h3', {}, agent.name), el('p', { class: 'agent-role' }, template?.name || agent.roleTemplateId || 'Role pending'), el('p', {}, summary), agentMethods(agent), el('div', { class: 'agent-card-meta' }, el('span', {}, squad?.name || 'Squad pending'), el('span', {}, runtimeName(agent.runtime?.kind || agent.runtime?.profile || agent.runtime || 'unknown'))), el('div', { class: 'agent-card-actions' }, button('Inspect plan', () => inspectAgent(agent), 'secondary compact', 'shield'), status === 'active' && button('Suspend', async () => { try { await workspaceAction(`/api/agents/${encodeURIComponent(agent.id)}/suspend`, { expectedRevision: agent.revision }, 'Agent suspended.'); } catch (error) { toast(error.message, true); } }, 'quiet compact')));
}
function renderAgents(domainId) {
  const agents = domainAgents(domainId);
  return el('div', { class: 'page' }, heading('THE PEOPLE IN THE WORK', 'Domain Agents', 'Named participants, clear roles and visible readiness. Each Agent belongs to one Domain and one Squad.', button('Create Agent', () => openAgentSetup(domainId), 'primary', 'plus')), agents.length ? el('div', { class: 'agent-grid' }, agents.map(renderAgentCard)) : el('div', { class: 'panel' }, empty('Build your first Squad.', 'Create a Domain and Squad, then configure the work an Agent may perform.', button('Create Agent', () => openAgentSetup(domainId), 'secondary', 'plus'))), el('section', { class: 'domain-section' }, sectionTitle('Company role templates', 'Reusable role definitions. Each Agent still needs its own Domain grants.', button('Create role template', openRoleTemplateSetup, 'secondary compact', 'plus')), el('div', { class: 'agent-grid' }, state.roleTemplates.map((template) => el('article', { class: 'panel agent-card' }, el('h3', {}, template.name), el('p', {}, template.purpose || template.description), el('p', { class: 'field-hint' }, readableList(template.allowedOutputs).map(labelFor).join(' · ')), tag(template.baseRoleTemplateId ? 'Company role' : 'Built-in role'))))));
}
function openRoleTemplateSetup() {
  const bases = state.roleTemplates.filter((template) => !template.baseRoleTemplateId);
  const name = el('input', { required: true, maxlength: 100, placeholder: 'For example, Technical researcher' });
  const purpose = el('textarea', { required: true, rows: 4, maxlength: 4000, placeholder: 'Describe the role’s reusable purpose and success criteria.' });
  const base = el('select', { required: true }, el('option', { value: '' }, 'Choose a base role'), bases.map((template) => el('option', { value: template.id }, template.name)));
  const boundaries = el('textarea', { rows: 4, maxlength: 4000, placeholder: 'One additional restriction per line' });
  const capabilities = new Map(), outputs = new Map(); const capabilityBox = el('div', { class: 'permission-choices' }), outputBox = el('div', { class: 'permission-choices' });
  base.addEventListener('change', () => {
    const template = templateFor(base.value); capabilities.clear(); outputs.clear();
    const choices = (values, target) => values.map((value) => { const check = el('input', { type: 'checkbox', checked: true }); target.set(value, check); return el('label', { class: 'choice-line' }, check, el('span', {}, labelFor(value))); });
    capabilityBox.replaceChildren(...choices(template?.capabilities || [], capabilities)); outputBox.replaceChildren(...choices(template?.allowedOutputs || [], outputs));
    boundaries.value = readableList(template?.deniedCapabilities).join('\n');
  });
  let commandKey = crypto.randomUUID(), lastPayload;
  guidedSetup('Create a company role', [
    { prompt: 'What reusable role do you need?', fields: [setupField('Role name', name), setupField('Purpose and acceptance', purpose), setupField('Base role', base, 'The base role sets the maximum permissions. A company role can narrow them.')], summary: () => `${name.value} · ${base.selectedOptions[0]?.textContent}` },
    { prompt: 'Which capabilities and outputs should it retain?', fields: [el('div', { class: 'form-field' }, el('label', {}, 'Allowed capabilities'), capabilityBox), el('div', { class: 'form-field' }, el('label', {}, 'Allowed artifact kinds'), outputBox), setupField('Additional boundaries', boundaries)], summary: () => `${[...capabilities.values()].filter((item) => item.checked).length} capabilities and ${[...outputs.values()].filter((item) => item.checked).length} artifact kinds.` },
  ], async ({ content, dialog, back }) => {
    const selected = (values) => [...values].filter(([, check]) => check.checked).map(([id]) => id);
    const draft = { name: name.value.trim(), purpose: purpose.value.trim(), baseRoleTemplateId: base.value, capabilities: selected(capabilities), allowedOutputs: selected(outputs), boundaries: boundaries.value.trim() };
    const payload = JSON.stringify(draft); if (payload !== lastPayload) { commandKey = crypto.randomUUID(); lastPayload = payload; }
    const errors = el('div'); const save = button('Save company role template', async () => {
      save.disabled = true; dialog.setAttribute('aria-busy', 'true');
      try { await api('/api/role-templates', { method: 'POST', body: payload, headers: { 'Idempotency-Key': commandKey } }); await reloadWorkspace(); dialog.close(); render(); toast('Company role template saved.'); }
      catch (error) { setupError(errors, error); save.disabled = false; }
      finally { dialog.setAttribute('aria-busy', 'false'); }
    }, 'primary', 'check');
    content.replaceChildren(el('div', { class: 'plan-preview' }, sectionTitle('Review the company role', draft.name), el('p', { class: 'setup-purpose' }, draft.purpose), el('div', { class: 'permission-columns' }, el('div', {}, el('h3', {}, 'Requested capabilities'), el('ul', { class: 'compact-list' }, draft.capabilities.map((item) => el('li', {}, labelFor(item))))), el('div', {}, el('h3', {}, 'Artifact kinds'), el('ul', { class: 'compact-list' }, draft.allowedOutputs.map((item) => el('li', {}, labelFor(item)))))), el('h3', {}, 'Additional boundaries'), el('ul', { class: 'compact-list' }, lines(draft.boundaries).map((item) => el('li', {}, item))), dataNotice('Saving creates a reusable company definition after server validation. It does not activate an Agent or grant access to any Domain.'), errors, el('div', { class: 'setup-actions' }, button('Edit role', back), save)));
  });
}
let runtimeRequest;
async function loadRuntimeProfiles(force = false) {
  if (runtimeRequest) return runtimeRequest;
  if (state.runtimeProfilesLoaded && !force) return;
  state.runtimeProfilesLoading = true;
  runtimeRequest = api('/api/runtimes').then((result) => { state.runtimeProfiles = result.runtimeProfiles || []; state.runtimeProfilesLoaded = true; state.runtimeError = null; }).catch((error) => { state.runtimeError = error; }).finally(() => { state.runtimeProfilesLoading = false; runtimeRequest = null; });
  return runtimeRequest;
}
function renderRuntimes() {
  if (!state.runtimeProfilesLoaded && !state.runtimeProfilesLoading && !state.runtimeError) loadRuntimeProfiles().then(() => { if (route().view === 'runtimes') render(); });
  const refresh = button(state.runtimeProfilesLoading ? 'Checking…' : 'Refresh readiness', async () => { refresh.disabled = true; await loadRuntimeProfiles(true); if (route().view === 'runtimes') render(); }, 'secondary', 'refresh'); refresh.disabled = state.runtimeProfilesLoading;
  const cards = state.runtimeProfiles.map((profile) => {
    const providers = profile.providers || [];
    const ready = providers.some((provider) => provider.ready === true);
    return el('article', { class: 'panel runtime-card' },
      el('div', { class: 'agent-card-top' }, icon('layers', 23), tag(ready ? 'Provider ready' : 'Setup needed', ready ? 'green' : '')),
      el('h2', {}, profile.name || runtimeName(profile.id || profile.kind)),
      providers.map((provider) => el('details', { class: 'provider-readiness', open: true }, el('summary', {}, provider.provider === 'claude' ? 'Claude Code' : 'Codex', tag(labelFor(provider.status), provider.ready ? 'green' : '')), renderReadiness(provider))));
  });
  return el('div', { class: 'page' },
    heading('WHERE WORK RUNS', 'Runtime readiness', 'Readiness comes from the configured host, credentials and enforced policy. A detected executable does not mean an Agent is ready.', refresh),
    dataNotice('Cloud remains disabled until its compute budget is configured. A blocked profile never falls back to another runtime or billing mode.'),
    state.runtimeError && errorPanel(state.runtimeError),
    cards.length ? el('div', { class: 'runtime-grid' }, cards) : el('div', { class: 'panel' }, empty(state.runtimeProfilesLoading ? 'Checking runtime prerequisites…' : 'No runtime report yet', 'Host tooling, provider sign-in, enforced boundaries and budget are checked separately.')));
}
function openAgentSetup(domainId, existingAgent) {
  if (!state.projects.length) { openDomainSetup(); return; }
  const domain = el('select', { required: true, disabled: Boolean(existingAgent) }, state.projects.map((item) => el('option', { value: item.id, disabled: item.enabled === false }, item.name))); domain.value = existingAgent?.domainId || domainId || state.projects[0].id;
  const squad = el('select', { required: true });
  const updateSquads = () => { squad.replaceChildren(el('option', { value: '' }, 'Choose a Squad'), ...state.squads.filter((item) => item.domainId === domain.value).map((item) => el('option', { value: item.id }, item.name))); if (squad.options.length === 2) squad.selectedIndex = 1; };
  domain.addEventListener('change', updateSquads); updateSquads();
  const name = el('input', { required: true, maxlength: 100, placeholder: 'For example, Research companion' });
  const purpose = el('textarea', { required: true, rows: 4, maxlength: 4000, placeholder: 'Describe a useful outcome and how you will judge it.' });
  const role = el('select', { required: true }, el('option', { value: '' }, 'Choose a reusable role'), state.roleTemplates.map((item) => el('option', { value: item.id }, item.name || labelFor(item.id))));
  const capabilityBox = el('div', { class: 'permission-choices' }); const capabilityChecks = new Map();
  const boundaries = el('textarea', { rows: 4, maxlength: 4000, placeholder: 'One restriction per line, such as: Do not publish or send messages.' });
  const outputs = el('textarea', { rows: 3, required: true, maxlength: 2000, placeholder: 'Describe the artifacts and acceptance criteria this Agent must produce.' });
  const provider = el('select', {}, el('option', { value: 'codex' }, 'Codex'), el('option', { value: 'claude' }, 'Claude Code'));
  const runtime = el('select', {}, el('option', { value: 'docker-microvm' }, 'Docker microVM · pilot profile'), el('option', { value: 'local' }, 'Local · fresh session'), el('option', { value: 'docker-cloud' }, 'Cloud · budget required'));
  const runtimeHint = el('div');
  const updateRuntime = () => {
    const profile = state.runtimeProfiles.find((item) => (item.id || item.kind) === runtime.value);
    runtimeHint.replaceChildren(profile ? renderReadiness(profile.providers?.find((item) => item.provider === provider.value)) : el('p', { class: 'field-hint' }, state.runtimeError?.message || 'Checking runtime prerequisites…'), provider.value === 'claude' && runtime.value === 'docker-cloud' ? dataNotice('Claude subscription authentication in Cloud is not verified. No API billing fallback is selected here.') : el('p', { class: 'field-hint' }, 'Use the provider’s supported sign-in flow. Credentials are not entered in this form.'));
  };
  runtime.addEventListener('change', updateRuntime); provider.addEventListener('change', updateRuntime); updateRuntime();
  loadRuntimeProfiles().then(updateRuntime);
  role.addEventListener('change', () => {
    const template = templateFor(role.value); capabilityChecks.clear();
    const caps = template?.capabilities || template?.allowedCapabilities || template?.defaultCapabilities || [];
    capabilityBox.replaceChildren(...caps.map((cap) => {
      const id = typeof cap === 'string' ? cap : cap.id || cap.capabilityId || cap.name;
      const check = el('input', { type: 'checkbox', checked: true, value: id }); capabilityChecks.set(id, check);
      return el('label', { class: 'choice-line' }, check, el('span', {}, typeof cap === 'string' ? labelFor(cap) : cap.name || id));
    }));
    if (!caps.length) capabilityBox.append(el('p', { class: 'field-hint' }, 'This role’s effective capabilities will be shown in the server-validated preview.'));
    boundaries.value = readableList(template?.boundaries || template?.forbidden || template?.deniedCapabilities || template?.denies).join('\n');
    outputs.value = readableList(template?.outputs || template?.allowedOutputs || template?.outputContract?.requiredFields || template?.deliverables).join('\n');
  });
  if (existingAgent) {
    name.value = existingAgent.name; squad.value = existingAgent.squadId || ''; role.value = existingAgent.roleTemplateId;
    role.dispatchEvent(new Event('change'));
    const [savedPurpose, savedOutputs] = existingAgent.purpose.split('\n\nRequired output and acceptance:\n');
    purpose.value = savedPurpose; outputs.value = savedOutputs || readableList(existingAgent.allowedOutputs).join('\n');
    boundaries.value = Array.isArray(existingAgent.boundaries) ? existingAgent.boundaries.join('\n') : existingAgent.boundaries || '';
    for (const [id, check] of capabilityChecks) check.checked = (existingAgent.capabilities || []).includes(id);
    provider.value = existingAgent.provider; runtime.value = existingAgent.runtime; updateRuntime();
  }
  let savedAgent = existingAgent || null, savedPayload = '', draftKey = crypto.randomUUID(), draftRequestPayload = '';
  guidedSetup(existingAgent ? 'Edit Agent draft' : 'Create an Agent', [
    { prompt: 'What should this Agent help you achieve?', fields: [setupField('Agent name', name), setupField('Purpose and success', purpose)], summary: () => `${name.value}: ${purpose.value}` },
    { prompt: 'Where does it belong, and which role fits?', fields: [setupField('Domain', domain), setupField('Squad', squad, 'Each Agent belongs to one Squad. Create a Squad from its Domain page first.'), setupField('Company role template', role)], summary: () => `${projectFor(domain.value)?.name} · ${squad.selectedOptions[0]?.textContent} · ${role.selectedOptions[0]?.textContent}` },
    { prompt: 'What may it do, and what must it deliver?', fields: [el('div', { class: 'form-field' }, el('label', {}, 'Requested capabilities'), capabilityBox), setupField('Forbidden behavior', boundaries, 'These constraints supplement the role’s enforced boundaries; they cannot remove required restrictions.'), setupField('Required output and acceptance', outputs)], summary: () => `${[...capabilityChecks.values()].filter((item) => item.checked).length} capabilities requested. ${outputs.value}` },
    { prompt: 'Which provider and runtime should it use?', fields: [setupField('Provider', provider), setupField('Runtime', runtime), runtimeHint, dataNotice('Initial limits: one active Agent globally, twenty minutes per step and two rework cycles.')], summary: () => `${provider.selectedOptions[0].textContent} · ${runtimeName(runtime.value)}` },
  ], async ({ content, dialog, back }) => {
    const draft = { domainId: domain.value, squadId: squad.value, name: name.value.trim(), purpose: `${purpose.value.trim()}\n\nRequired output and acceptance:\n${outputs.value.trim()}`, roleTemplateId: role.value, provider: provider.value, runtime: runtime.value, capabilities: [...capabilityChecks].filter(([, check]) => check.checked).map(([id]) => id), boundaries: lines(boundaries.value) };
    const payload = JSON.stringify(draft);
    if (draftRequestPayload !== payload) { draftKey = crypto.randomUUID(); draftRequestPayload = payload; }
    if (!savedAgent || savedPayload !== payload) { const result = await api(savedAgent ? `/api/agents/${encodeURIComponent(savedAgent.id)}/draft` : '/api/agents', { method: 'POST', body: savedAgent ? JSON.stringify({ ...draft, expectedRevision: savedAgent.revision }) : payload, headers: { 'Idempotency-Key': draftKey } }); savedAgent = result.agent || result; savedPayload = payload; }
    const result = await api(`/api/agents/${encodeURIComponent(savedAgent.id)}/preview`, { method: 'POST', body: '{}' }); savedAgent = result.agent || savedAgent;
    renderAgentPreview(content, savedAgent, result.preview || result, dialog, back);
  });
}
async function inspectAgent(agent) {
  const { dialog, content } = setupShell(agent.name, 'Inspect the current permission and runtime plan before authorizing activation.');
  content.append(el('div', { class: 'loading-state', role: 'status' }, el('span', { class: 'spinner' }), 'Checking the plan…'));
  try { const result = await api(`/api/agents/${encodeURIComponent(agent.id)}/preview`, { method: 'POST', body: '{}' }); const current = result.agent || agent; renderAgentPreview(content, current, result.preview || result, dialog, !current.guideOnly && ['draft', 'action_required'].includes(current.state) ? () => openAgentSetup(current.domainId, current) : undefined); }
  catch (error) { content.replaceChildren(errorPanel(error, () => inspectAgent(agent))); }
}
function renderAgentPreview(content, agent, preview, dialog, back) {
  const errors = el('div'); const digest = preview.digest || preview.planDigest || preview.approvedDigest;
  const blockers = readableList(preview.errors || preview.blockers || preview.blockedReasons);
  const grants = preview.capabilities || preview.permissions?.capabilities || preview.effectivePolicy?.capabilities || agent.capabilities || [];
  const denials = preview.boundaries || preview.permissions?.denies || preview.effectivePolicy?.deniedCapabilities || preview.effectivePolicy?.denies || agent.boundaries || [];
  const activate = button('Activate reviewed plan', async () => {
    activate.disabled = true;
    try { await workspaceAction(`/api/agents/${encodeURIComponent(agent.id)}/activate`, { expectedRevision: agent.revision, approvedDigest: digest }, 'Activation recorded. Check the Agent’s runtime status.'); dialog.close(); }
    catch (error) { setupError(errors, error); activate.disabled = false; }
  }, 'primary', 'check');
  activate.disabled = !digest || preview.valid === false || blockers.length > 0 || !['draft', 'action_required'].includes(agent.state || agent.status);
  content.replaceChildren(el('div', { class: 'plan-preview' }, sectionTitle('Review the exact plan', `${agent.name} · ${templateFor(agent.roleTemplateId)?.name || agent.roleTemplateId}`), el('p', { class: 'setup-purpose' }, agent.purpose), el('div', { class: 'permission-columns' }, el('div', {}, el('h3', {}, 'Allowed capabilities'), el('ul', { class: 'compact-list' }, readableList(grants).map((item) => el('li', {}, labelFor(item))))), el('div', {}, el('h3', {}, 'Boundaries'), el('ul', { class: 'compact-list' }, readableList(denials).map((item) => el('li', {}, item))))), el('div', { class: 'permission-columns' }, el('div', {}, el('h3', {}, 'Permitted artifacts'), el('p', {}, readableList(preview.effectivePolicy?.allowedOutputs || agent.allowedOutputs).map(labelFor).join(' · '))), el('div', {}, el('h3', {}, 'Separate owner approval'), el('p', {}, readableList(preview.effectivePolicy?.requiresOwnerApproval).map(labelFor).join(' · ') || 'No external action is authorized by this plan.'))), agent.boundaries && el('div', { class: 'setup-purpose' }, el('h3', {}, 'Additional owner instructions'), el('p', {}, agent.boundaries)), sectionTitle('Runtime readiness', runtimeName(agent.runtime?.kind || agent.runtime)), renderReadiness(preview.readiness || preview.runtime?.readiness || preview.runtimeReadiness), blockers.length > 0 && el('div', { class: 'form-error' }, el('strong', {}, 'Resolve these prerequisites before activation.'), el('ul', {}, blockers.map((item) => el('li', {}, item)))), dataNotice('Activation applies this versioned plan. It does not approve any publication. A blocked or unauthenticated runtime remains visibly unavailable.'), digest && el('details', { class: 'plan-receipt' }, el('summary', {}, 'Plan receipt'), el('code', {}, digest)), errors, el('div', { class: 'setup-actions' }, back && button('Edit setup', back), activate)));
}
function flowDefinition(workflow) { return workflow.draft || workflow.definition || workflow; }
function flowName(workflow) { return workflow.name || flowDefinition(workflow).name || 'Workflow'; }
function sequencePreview(steps) {
  return el('ol', { class: 'workflow-sequence', 'aria-label': 'Workflow sequence preview' }, (steps || []).map((step, index) => el('li', {}, el('span', { class: 'sequence-number' }, index + 1), el('div', {}, el('strong', {}, step.name || labelFor(step.kind)), el('p', {}, step.kind === 'owner-review' ? 'Owner decision · no publication' : agentFor(step.agentId)?.name || 'Agent assignment required')), index < steps.length - 1 && icon('arrow', 17))));
}
function viewArchive(project) {
  return button('View archive', () => {
    state.workFilter = { project: project || '', status: 'all' };
    navigate('work', 'archived');
  }, 'secondary compact', 'archive');
}

function archiveButton(kind, item, detail = false) {
  if (!item.archive) return null;
  const { archived, revision } = item.archive;
  const action = archived ? 'restore' : 'archive';
  const label = archived ? 'Restore' : 'Archive';
  const review = kind === 'run' ? ownerDecision(item) : needsReview(item);
  const control = button(label, async () => {
    control.disabled = true;
    try {
      await workspaceAction('/api/activity/' + kind + '/' + encodeURIComponent(item.id) + '/' + action,
        { expectedRevision: item.revision, archiveRevision: revision },
        review ? (archived ? 'Restored to the Review inbox.' : 'Review set aside. Restore it from All work → Archived.')
          : archived ? 'Restored to All work.' : 'Moved to All work → Archived. You can restore it there.');
    } catch (error) {
      toast(error.message, true);
      control.disabled = false;
      if (error.status === 409) { await reloadWorkspace(); render(); }
    }
  }, 'secondary compact archive-action', action);
  control.title = review
    ? (archived ? 'Return this pending decision to the Review inbox' : 'Set this review aside without approving or rejecting it')
    : archived ? 'Show in work lists again' : 'Hide this record from work lists. History and schedules stay intact.';
  if (!detail) control.setAttribute('aria-label', label + ' ' + (item.title || item.definition?.name || 'activity'));
  return control;
}

function activityRow(kind, item, link) {
  const action = archiveButton(kind, item);
  return action ? el('div', { class: 'activity-row' }, link, action) : link;
}

function workflowRunRow(run) {
  const flow = state.domainWorkflows.find((item) => item.id === run.workflowId);
  return activityRow('run', run, el('a', { class: 'work-row', href: `#run/${encodeURIComponent(run.id)}` }, el('span', { class: 'work-row-icon' }, icon('layers', 19)), el('div', { class: 'work-row-info' }, el('strong', {}, run.title || run.definition?.name || flowName(flow || {})), el('span', {}, projectFor(run.domainId)?.name || 'Domain work', ' · ', run.status === 'waiting_answer' ? 'Answer the Agent’s question' : run.status === 'waiting_review' ? 'Owner review required' : `Step ${Number(run.stepIndex || 0) + 1}`)), statusBadge(run.status), icon('chevron', 17)));
}
function scheduleLabel(schedule) {
  if (!schedule) return 'Manual start';
  const match = /^(\d+) (\d+) \* \* ([0-6])$/.exec(schedule.cron || '');
  return match ? `${['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][Number(match[3])]} ${match[2].padStart(2, '0')}:${match[1].padStart(2, '0')} · ${schedule.timezone}` : `${schedule.cron} · ${schedule.timezone}`;
}
function workflowCard(workflow) {
  const activated = Boolean(workflow.activeRevisionId); const definition = activated ? workflow.activeDefinition : flowDefinition(workflow); const pendingDraft = workflow.status === 'active_with_draft';
  const schedule = (state.schedules || []).find((item) => item.workflowId === workflow.id);
  const pause = schedule?.enabled && button('Pause weekly schedule', async () => {
    pause.disabled = true;
    try { await workspaceAction(`/api/domain-workflows/${encodeURIComponent(workflow.id)}/pause-schedule`, { expectedRevision: schedule.revision }, 'Weekly pause recorded. Coordinator delivery status is shown on the workflow.'); }
    catch (error) { toast(error.message, true); pause.disabled = false; }
  }, 'quiet compact', 'clock');
  const runKey = crypto.randomUUID();
  const run = button('Run now', async () => {
    run.disabled = true;
    try { const result = await workspaceAction(`/api/domain-workflows/${encodeURIComponent(workflow.id)}/run`, {}, 'Workflow run admitted.', runKey); navigate('run', (result.run || result.workflowRun || result).id); }
    catch (error) { toast(error.message, true); run.disabled = false; }
  }, 'secondary compact', 'arrow'); run.disabled = !activated || !definition || state.workflowEngine?.state !== 'ready';
  return el('article', { class: 'workflow-card panel' }, el('div', { class: 'agent-card-top' }, el('div', { class: 'eyebrow' }, projectFor(definition?.domainId || workflow.domainId)?.name || 'DOMAIN WORKFLOW'), tag(pendingDraft ? 'Active · draft changes' : activated ? 'Activated' : 'Draft', activated ? 'green' : '')), el('h3', {}, definition?.name || (activated ? 'Active workflow' : flowName(workflow))), el('p', {}, definition?.objective || 'Refresh the workspace to inspect the pinned active definition.'), sequencePreview(definition?.steps || []), el('div', { class: 'agent-card-meta' }, el('span', {}, definition ? `${schedule?.enabled === false && definition.schedule ? 'Weekly paused · ' : ''}${scheduleLabel(definition.schedule)}` : 'Active schedule unavailable'), el('span', {}, `One active Agent · ${(definition?.limits?.stepSeconds || 1200) / 60}m per step`)), schedule && el('p', { class: 'field-hint', role: 'status' }, `Schedule ${schedule.enabled ? 'enabled' : 'pause recorded'} · ${schedule.dispatchStatus === 'confirmed' ? 'coordinator confirmed' : schedule.dispatchStatus === 'pending' ? 'coordinator confirmation pending' : 'coordinator confirmation not recorded'}.`), schedule?.enabled === false && definition?.schedule && dataNotice('Future weekly admission is paused. Existing runs continue. Edit and activate a reviewed schedule to resume.'), pendingDraft && dataNotice(`Draft “${flowName(workflow)}” is saved for review. Run now and any enabled schedule still use the active version above.`), el('div', { class: 'agent-card-actions' }, run, pause, definition && button('Reuse steps', () => openWorkflowPaste(definition.domainId, workflowOutline(definition)), 'quiet compact'), button('Edit setup', () => openWorkflowSetup(workflow.domainId, workflow), 'quiet compact'), (!activated || pendingDraft) && button('Review draft', () => previewSavedWorkflow(workflow), 'quiet compact', 'shield')));
}
function coordinatorStatus() {
  const engine = state.workflowEngine || { state: 'unconfigured', reason: 'Durable coordinator readiness has not been reported.' };
  const capacity = state.executionCapacity;
  return el('div', { class: 'coordinator-status panel' }, el('div', {}, icon('pulse', 20), el('strong', {}, 'Durable coordinator'), tag(labelFor(engine.state), engine.state === 'ready' ? 'green' : '')), el('p', {}, engine.reason), capacity && el('p', { class: 'field-hint' }, `Shared capacity · ${state.workers?.reservations.length ?? 0} of ${state.workers?.effectiveLimit ?? 1} reserved · One worker per Domain.`));
}
function scheduled(flow) {
  return Boolean(flow.activeDefinition?.schedule || flow.draft?.schedule);
}
function renderDomainWorkflows(domainId, automatic = false) {
  const flows = domainFlows(domainId).filter(f => scheduled(f) === automatic);
  const matches = r => Boolean(r.definition?.schedule || r.scheduledOccurrence) === automatic;
  const runs = domainRuns(domainId).filter(matches);
  const hasArchive = domainRuns(domainId, true).some(matches);
  const create = button(automatic ? 'Schedule automation' : 'Create workflow', () => openWorkflowSetup(domainId, undefined, undefined, automatic), 'primary', 'plus');
  return el('div', { class: 'page' }, heading(automatic ? 'ON A SCHEDULE' : 'ON DEMAND', automatic ? 'Automations' : 'Reusable workflows',
    automatic ? 'These workflows start on a schedule. Pause a schedule or inspect its latest run.' :
      'Use a sequence again when you need it. Start with a conversation if the steps are unclear.',
    el('div', { class: 'action-group' }, !automatic && button('Paste workflow', () => openWorkflowPaste(domainId)), create)),
    el('nav', { class: 'domain-tabs', 'aria-label': 'Work by trigger' },
      el('a', { href: '#ask', class: 'text-link' }, 'One-time plans'),
      el('a', { href: '#workflows', 'aria-current': !automatic && 'page' }, 'Reusable workflows'),
      el('a', { href: '#automations', 'aria-current': automatic && 'page' }, 'Scheduled automations')),
    automatic && coordinatorStatus(),
    flows.length ? el('div', { class: 'workflow-grid' }, flows.map(workflowCard)) :
      el('div', { class: 'panel' }, empty(automatic ? 'No scheduled automations' : 'No reusable workflows yet',
        automatic ? 'Set a weekly time and review the schedule before activation.' : 'Save a one-time plan as a draft or choose the steps yourself.')),
    el('section', { class: 'recent-section' }, sectionTitle(automatic ? 'Automation runs' : 'Manual and one-time runs', 'Open a run to see its steps and review the output.', hasArchive && viewArchive(domainId)),
      el('div', { class: 'panel' }, runs.length ? runs.map(workflowRunRow) : empty(hasArchive ? 'All runs archived' : 'No runs yet', 'New results will appear here.'))));
}
// Outlines carry prose only. Resolve names in the destination Domain, then use
// the normal editable form, server preview and explicit activation.
function outlineAgentName(name) {
  return name.replace(/[\\|]/g, '\\$&');
}

function workflowOutline(definition) {
  function body(text) {
    return text.split('\n').map(line => /^(?:\\|#{1,2}(?:\s|$))/.test(line) ? '\\' + line : line).join('\n');
  }
  const header = text => String(text).replace(/[\r\n]+/g, ' ').trim();
  const parts = ['# ' + header(definition.name) + '\n' + body(definition.objective)];
  for (const step of definition.steps.filter(item => item.kind === 'agent')) {
    const agent = agentFor(step.agentId);
    const name = agent?.domainId === definition.domainId ? header(agent.name) : 'Assign Agent';
    parts.push('## ' + outlineAgentName(name) + ' | ' + header(step.name) + '\n' + body(step.instructions || ''));
  }
  return parts.join('\n\n');
}

function parseOutline(text) {
  const lines = text.trim().replace(/\r\n?/g, '\n').split('\n');
  if (/^```(?:md|markdown|text)?\s*$/i.test(lines[0]) && lines.at(-1) === '```') {
    lines.pop();
    lines.shift();
  }
  const name = /^#\s+(.+)$/.exec(lines.shift() || '')?.[1].trim();
  if (!name || name.length > 120) throw new Error('Start with # followed by a workflow name of up to 120 characters.');
  const objective = [], steps = [];
  let body = objective;
  for (const [i, line] of lines.entries()) {
    if (/^##\s+owner review\s*$/i.test(line)) {
      if (lines.slice(i + 1).some(l => l.trim())) throw new Error('Owner review belongs at the end. Home Lab adds it automatically.');
      break;
    }
    if (/^##(?:\s|$)/.test(line)) {
      const match = /^##\s+((?:\\[|\\]|[^|\\])+)\|(.+)$/.exec(line);
      const agentName = match?.[1].trim().replace(/\\([\\|])/g, '$1'), title = match?.[2].trim();
      if (!agentName || !title || /^owner review$/i.test(agentName)) throw new Error('Line ' + (i + 2) + ' needs “## Agent name | Step name”. Use ### for a heading inside instructions.');
      if (title.length > 120) throw new Error('Shorten step ' + (steps.length + 1) + ' to 120 characters.');
      if (steps.length === 11) throw new Error('Use up to 11 Agent steps. The last slot is reserved for owner review.');
      body = [];
      steps.push({ name: title, agentName, body });
    } else {
      if (/^#\s/.test(line)) throw new Error('Paste one workflow at a time. Use ## for each step.');
      body.push(line.replace(/^\\(?=\\|#{1,2}(?:\s|$))/, ''));
    }
  }
  const goal = objective.join('\n').trim();
  if (!goal || goal.length > 4000) throw new Error('Add an objective of up to 4,000 characters below the workflow name.');
  if (!steps.length) throw new Error('Add a step using “## Agent name | Step name” followed by the instructions.');
  return { name, objective: goal, steps: steps.map(({ name, agentName, body }, i) => {
    const instructions = body.join('\n').trim();
    if (!instructions || instructions.length > 12000) throw new Error('Step ' + (i + 1) + ' needs instructions of up to 12,000 characters.');
    return { name, agentName, instructions };
  }) };
}

function isDesigner(agent) {
  return (agent?.roleTemplateSnapshot?.baseRoleTemplateId ?? templateFor(agent?.roleTemplateId)?.baseRoleTemplateId ?? agent?.roleTemplateId) === 'designer';
}

function canAssignOutline(agent) {
  return !agent.guideOnly && (agent.state ?? agent.status) === 'active';
}

function openWorkflowPaste(domainId, initial = '') {
  if (!state.projects.length) return openDomainSetup();
  const { content, dialog } = setupShell('Paste workflow', 'Paste an outline or try the example. Home Lab adds the final owner review and opens a new, editable workflow.');
  const domain = el('select', {}, state.projects.map(p => el('option', { value: p.id }, p.name)));
  domain.value = domainId || state.projects[0].id;
  const input = el('textarea', { rows: 13, spellcheck: 'false', class: 'outline-text', placeholder: '# Workflow name\nDescribe the outcome.\n\n## Agent name | First step\nDescribe the work and how to check it.' });
  input.value = initial;
  const preview = el('div', { class: 'outline-preview', 'aria-live': 'polite' });
  const source = el('select');
  const sourceField = setupField('Public source for step 1', source, 'Selecting a Domain source enables research.read for the first step. You can edit this before saving.');
  let current;
  const next = button('Edit steps and permissions', () => {
    if (!current) return;
    openWorkflowSetup(domain.value, null, { ...current, sourceUrl: source.value });
    dialog.scrollTop = 0;
  }, 'primary', 'arrow');
  const example = button('Try example', () => {
    if (input.value.trim() && !window.confirm('Replace this outline with the example?')) return;
    const agents = eligible();
    input.value = '# Improve a reader journey\nHelp a new reader find one useful article.\n\n## ' + outlineAgentName(agents[0]?.name || 'Researcher') +
      ' | Identify friction\nMap the journey from the supplied evidence. State what is unknown.\n\n## ' + outlineAgentName(agents[1]?.name || agents[0]?.name || 'Designer') +
      ' | Design a test\nUse the first step’s findings. Propose two options and a measurable acceptance test.';
    update(); input.focus();
  }, 'quiet compact');
  const copy = button('Copy outline', async () => {
    try { await navigator.clipboard.writeText(input.value); toast('Outline copied. Check the text for private details before sharing.'); }
    catch { input.focus(); input.select(); copy.textContent = 'Text selected · copy manually'; }
  }, 'secondary compact');
  const eligible = () => domainAgents(domain.value).filter(canAssignOutline);
  const names = el('p', { class: 'field-hint' });
  function update() {
    const agents = eligible();
    const previousFirst = current?.steps[0].agentId, previousUrl = source.value;
    current = null;
    sourceField.hidden = true;
    source.replaceChildren(el('option', { value: '' }, 'None'));
    names.textContent = agents.length ? 'Active Agents · ' + agents.map(a => a.name).join(' · ') : 'Activate an Agent in this Domain to assign work.';
    next.disabled = true;
    copy.disabled = !input.value.trim();
    if (copy.textContent !== 'Copy outline') copy.textContent = 'Copy outline';
    preview.replaceChildren();
    if (!input.value.trim()) {
      preview.append(el('strong', {}, 'How to write an outline'), el('p', {}, 'Start with # and the workflow name. Put the objective on the next line.'),
        el('p', {}, 'For each step, write ## Agent name | Step name, then add instructions and acceptance criteria below it.'));
      return;
    }
    let outline;
    try { outline = parseOutline(input.value); }
    catch (error) { preview.append(el('p', { class: 'form-error' }, error.message)); return; }
    for (const step of outline.steps) {
      const matches = agents.filter(a => a.name.trim().toLowerCase() === step.agentName.toLowerCase());
      if (matches.length === 1) step.agentId = matches[0].id;
    }
    const owner = { kind: 'owner-review', name: 'Owner review' };
    preview.append(el('strong', {}, outline.name), sequencePreview([...outline.steps, owner]));
    const unresolved = outline.steps.filter(step => !step.agentId);
    if (unresolved.length) preview.append(el('p', { class: 'outline-warning' }, 'Choose an Agent in the editor for each unmatched or ambiguous name: ' + [...new Set(unresolved.map(s => s.agentName))].join(', ') + '.'));
    const first = agentFor(outline.steps[0].agentId);
    if (first?.capabilities?.some(cap => (cap.id ?? cap) === 'research.read')) {
      for (const { url, name } of projectFor(domain.value)?.researchSources || []) {
        source.append(el('option', { value: url }, name + ' · ' + url));
      }
      if (previousUrl && first.id === previousFirst) source.value = previousUrl;
      sourceField.hidden = source.options.length === 1;
    }
    current = outline;
    next.disabled = false;
  }
  input.addEventListener('input', update);
  domain.addEventListener('change', update);
  content.append(el('div', { class: 'outline-layout' },
    el('div', {}, setupField('Domain', domain), setupField('Workflow outline', input),
      el('div', { class: 'action-group' }, example, copy), names),
    el('div', {}, preview, sourceField, dataNotice('Only text and Agent names transfer. Review permissions and outputs in the editor. The plan preview saves a draft. Activation is separate and runs start manually by default.'))),
    el('div', { class: 'setup-actions' }, button('Cancel', () => dialog.close(), 'quiet'), next));
  update();
  input.focus();
}

function openWorkflowSetup(domainId, existingWorkflow, outline, automatic = false) {
  if (!state.projects.length) { openDomainSetup(); return; }
  const previous = existingWorkflow ? flowDefinition(existingWorkflow) : null;
  const domain = el('select', { required: true, disabled: Boolean(existingWorkflow || outline) }, state.projects.map((item) => el('option', { value: item.id }, item.name))); domain.value = previous?.domainId || domainId || state.projects[0].id;
  const starter = el('select', {}, el('option', { value: 'custom' }, 'One Agent and owner review'),
    el('option', { value: 'handoff' }, 'Two Agents with a handoff'),
    el('option', { value: 'research' }, 'Topic research and content proposals'));
  const name = el('input', { required: true, maxlength: 120, placeholder: 'Name this workflow' });
  const duration = el('input', { type: 'number', min: 1, max: 1200, required: true, value: previous?.limits?.stepSeconds ?? 1200 });
  const retries = el('input', { type: 'number', min: 0, max: 2, required: true, value: previous?.limits?.maxRework ?? 2 });
  const objective = el('textarea', { required: true, rows: 4, maxlength: 4000, placeholder: 'What useful result should arrive for review?' });
  const stepBox = el('div', { class: 'workflow-step-editor' }); const rows = [];
  const sourceUrls = el('textarea', { rows: 6, placeholder: 'One approved https:// source URL per line' });
  const scheduleEnabled = el('input', { type: 'checkbox' });
  const day = el('select', {}, ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'].map((label, index) => el('option', { value: index, selected: index === 1 }, label)));
  const time = el('input', { type: 'time', value: '09:00', required: true });
  const timezone = el('input', { value: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC', required: true, placeholder: 'IANA timezone, e.g. Europe/Madrid' });
  const scheduleFields = el('div', { class: 'form-row' }, setupField('Day', day), setupField('Local time', time), setupField('Timezone', timezone));
  scheduleEnabled.addEventListener('change', () => { scheduleFields.hidden = !scheduleEnabled.checked; day.disabled = time.disabled = timezone.disabled = !scheduleEnabled.checked; });
  scheduleEnabled.dispatchEvent(new Event('change'));
  function populateSources() {
    if (starter.value !== 'research') { sourceUrls.value = ''; return; }
    sourceUrls.value = [...new Set([...(projectFor(domain.value)?.researchSources || []), ...(state.sourceCatalog || [])].map((item) => typeof item === 'string' ? item : item.url).filter(Boolean))].join('\n');
  }
  function addStep(title = 'Agent step', roleId, instructions = '', original) {
    const agents = domainAgents(domain.value).filter(item => outline ? canAssignOutline(item) : !item.guideOnly);
    function optionLabel(item) {
      const label = item.name + ' · ' + (templateFor(item.roleTemplateId)?.name || item.roleTemplateId);
      return outline && agents.some(a => a.id !== item.id && a.name.trim().toLowerCase() === item.name.trim().toLowerCase())
        ? label + ' · ' + item.id : label;
    }
    const step = { id: `step-${crypto.randomUUID()}`, name: el('input', { required: true, value: title, maxlength: 120 }), agent: el('select', { required: true }, el('option', { value: '' }, 'Choose an Agent'), agents.map((item) => el('option', { value: item.id }, optionLabel(item)))), instructions: el('textarea', { required: true, rows: 3, value: instructions, placeholder: 'Describe the work, required evidence and output.' }), output: el('input', { value: roleId === 'researcher' ? 'summary, topics, citations' : ['content-editor', 'social-manager'].includes(roleId) ? 'summary, topics' : 'summary', required: true, placeholder: 'summary, topics, citations' }), capabilityBox: el('div', { class: 'permission-choices' }), checks: new Map() };
    // Textareas receive their initial text as content, not a value attribute.
    step.instructions.value = instructions;
    if (original?.agentName && !original.agentId) step.agent.options[0].textContent = 'Choose an Agent for “' + original.agentName + '”';
    if (original) { step.id = original.id ?? step.id; step.agent.value = original.agentId || ''; step.output.value = (original.outputContract?.requiredFields || ['summary']).join(', '); }
    step.maxTopics = el('input', { type: 'number', min: 0, max: 3, required: true, value: original?.outputContract?.maxTopics ?? 3 });
    step.repository = el('select', {}, el('option', { value: '' }, 'Choose a repository'), repositoryBindings(projectFor(domain.value)).map((resource) => el('option', { value: resource.id }, resource.name || resource.id)));
    if (step.repository.options.length === 2) step.repository.selectedIndex = 1;
    if (original?.repositoryBindingId) step.repository.value = original.repositoryBindingId;
    const repositoryField = setupField('Repository for code preparation', step.repository, 'This binding is pinned in the reviewed workflow.');
    step.mediaTypes = new Map();
    const mediaBox = el('div', { class: 'permission-choices' }, [['text/markdown', 'Markdown specification'], ['text/plain', 'Plain text'], ['application/json', 'Structured JSON'], ['image/png', 'PNG mockup or screenshot'], ['image/jpeg', 'JPEG mockup or screenshot']].map(([value, label]) => { const checkbox = el('input', { type: 'checkbox', checked: original ? (original.outputContract?.mediaTypes || ['text/markdown', 'application/json']).includes(value) : value === 'text/markdown' }); step.mediaTypes.set(value, checkbox); return el('label', { class: 'choice-line' }, checkbox, el('span', {}, label)); }));
    const updateRepository = () => { const required = Boolean(step.checks.get('code.prepare')?.checked); repositoryField.hidden = !required; step.repository.required = required; step.repository.disabled = !required; };
    const selected = roleId && agents.find((item) => item.roleTemplateId === roleId); if (selected) step.agent.value = selected.id;
    const designHint = el('p', { class: 'field-hint' }, 'Every design proposal includes desktop and mobile images in Workflow output. Allow PNG or JPEG so WorkChoir can render them before handoff.');
    step.skill = el('select', {});
    let initialCapabilities = true;
    const updateCapabilities = () => {
      step.checks.clear(); const agent = agentFor(step.agent.value);
      step.skill.replaceChildren(el('option', { value: '' }, 'Follow step instructions only'),
        ...(state.agentSkills || []).filter(s => !s.agentId || s.agentId === agent?.id && s.domainId === domain.value)
          .map(s => el('option', { value: s.id }, s.name)));
      if (initialCapabilities && original?.skillId) step.skill.value = original.skillId;
      designHint.hidden = !isDesigner(agent);
      step.capabilityBox.replaceChildren(...[...new Set([...(agent?.capabilities || []), ...(initialCapabilities ? original?.capabilities || [] : [])])].map((cap) => { const id = typeof cap === 'string' ? cap : cap.id; const checkbox = el('input', { type: 'checkbox', checked: outline ? ['context.read', 'artifact.write'].includes(id) : !['git.release', 'social.publish'].includes(id), disabled: ['git.release', 'social.publish'].includes(id), onchange: updateRepository }); step.checks.set(id, checkbox); return el('label', { class: 'choice-line' }, checkbox, el('span', {}, labelFor(id))); }));
      if (!agent) step.capabilityBox.append(el('p', { class: 'field-hint' }, 'Choose an Agent to see its requested capabilities.'));
      if (!original || outline) {
        const designer = isDesigner(agent);
        for (const [type, checkbox] of step.mediaTypes) checkbox.checked = type === 'text/markdown' || (designer && ['application/json', 'image/png', 'image/jpeg'].includes(type));
      }
      initialCapabilities = false; updateRepository();
    };
    step.agent.addEventListener('change', updateCapabilities); updateCapabilities();
    if (original && !outline) { for (const [id, check] of step.checks) check.checked = (original.capabilities || []).includes(id); updateRepository(); }
    const remove = button('Remove step', () => { rows.splice(rows.indexOf(step), 1); drawSteps(); }, 'quiet compact', 'close');
    step.up = button('Move up', () => { const index = rows.indexOf(step); if (index > 0) { [rows[index - 1], rows[index]] = [rows[index], rows[index - 1]]; drawSteps(); } }, 'quiet compact');
    step.down = button('Move down', () => { const index = rows.indexOf(step); if (index < rows.length - 1) { [rows[index + 1], rows[index]] = [rows[index], rows[index + 1]]; drawSteps(); } }, 'quiet compact');
    step.node = el('section', { class: 'editable-step panel' }, el('div', { class: 'agent-card-top' }, el('strong', {}, 'Agent step'), remove), setupField('Step name', step.name), setupField('Assigned Agent', step.agent), setupField('Skill (optional)', step.skill, 'Adds a method without changing permissions.'), setupField('Instructions and acceptance', step.instructions), setupField('Required output fields', step.output, 'Comma-separated field names in the result contract.'), setupField('Maximum topics', step.maxTopics, 'Zero to three topics in this step’s result.'), el('div', { class: 'form-field' }, el('label', {}, 'Permitted artifact formats'), mediaBox, designHint), el('div', { class: 'form-field' }, el('label', {}, 'Capabilities for this step'), step.capabilityBox), repositoryField, el('div', { class: 'setup-actions' }, step.up, step.down));
    rows.push(step); drawSteps();
  }
  function drawSteps() { rows.forEach((step, index) => { step.up.disabled = index === 0; step.down.disabled = index === rows.length - 1; }); stepBox.replaceChildren(...rows.map((step) => step.node), el('div', { class: 'owner-review-step' }, icon('shield', 21), el('div', {}, el('strong', {}, 'Owner review'), el('p', {}, 'The final step always waits for your decision. It does not publish.')))); }
  function resetSteps() {
    rows.length = 0;
    if (starter.value !== 'research') {
      addStep('Prepare the result');
      if (starter.value === 'handoff') addStep('Check and refine the result', undefined,
        'Review the prior handoff against the objective. Produce a revised result with evidence and open questions.');
      return;
    }
    addStep('Research useful topics', 'researcher', 'Research the approved sources. Propose up to three distinct useful topics with citations, relevance and uncertainty. Report no change when evidence is insufficient.');
    addStep('Prepare content proposals', 'content-editor', 'Use the research handoff to prepare source-linked content proposals. Preserve uncertainty and acceptance criteria.');
    if (!projectFor(domain.value)?.publishing) addStep('Prepare LinkedIn suggestions', 'social-manager', 'Prepare LinkedIn draft suggestions for the selected topics. Do not publish, send or claim approval.');
  }
  let starterValue = starter.value, domainValue = domain.value, edited = false;
  const changed = () => { edited = true; };
  stepBox.addEventListener('input', changed);
  stepBox.addEventListener('click', event => { if (event.target.closest('button')) changed(); });
  sourceUrls.addEventListener('input', changed);
  function restartSetup() {
    if (edited && !window.confirm('Replace the current steps and source list with the selected starting point?')) {
      starter.value = starterValue;
      domain.value = domainValue;
      return;
    }
    starterValue = starter.value;
    domainValue = domain.value;
    edited = false;
    resetSteps();
    populateSources();
  }
  starter.addEventListener('change', restartSetup);
  domain.addEventListener('change', restartSetup);
  if (previous) {
    name.value = previous.name; objective.value = previous.objective; sourceUrls.value = (previous.sourcePolicy?.urls || []).join('\n');
    for (const step of previous.steps.filter((item) => item.kind === 'agent')) addStep(step.name, undefined, step.instructions, step);
    scheduleEnabled.checked = Boolean(previous.schedule);
    if (previous.schedule) { const [minute, hour, , , weekday] = previous.schedule.cron.split(' '); day.value = weekday; time.value = `${hour.padStart(2, '0')}:${minute.padStart(2, '0')}`; timezone.value = previous.schedule.timezone; }
    scheduleEnabled.dispatchEvent(new Event('change'));
  } else if (outline) {
    name.value = outline.name;
    objective.value = outline.objective;
    for (const step of outline.steps) addStep(step.name, undefined, step.instructions, { ...step, outputContract: { maxTopics: 0 } });
    if (outline.sourceUrl && rows[0].checks.has('research.read')) {
      rows[0].checks.get('research.read').checked = true;
      sourceUrls.value = outline.sourceUrl;
    }
  } else { resetSteps(); populateSources(); }
  if (automatic) { scheduleEnabled.checked = true; scheduleEnabled.dispatchEvent(new Event('change')); }
  let savedWorkflow = existingWorkflow, savedPayload = previous ? JSON.stringify(previous) : '', requestPayload = '', draftKey = crypto.randomUUID();
  const add = button('Add Agent step', () => {
    if (rows.length >= 11) { toast('Use up to 11 Agent steps plus owner review.'); return; }
    changed(); addStep();
  }, 'secondary compact', 'plus');
  const paste = button('Paste workflow', () => {
    if ((edited || name.value || objective.value || scheduleEnabled.checked) && !window.confirm('Leave this setup and start a new workflow from an outline?')) return;
    openWorkflowPaste(domain.value);
  }, 'secondary compact');
  guidedSetup(existingWorkflow ? 'Edit workflow draft' : 'Create a workflow', [
    { prompt: 'What result should this workflow produce?', fields: [setupField('Domain', domain), ...(previous || outline ? [] : [setupField('Starting point', starter, 'You can edit every step before activation.'), paste]), setupField('Workflow name', name), setupField('Objective', objective)], summary: () => `${name.value} · ${projectFor(domain.value)?.name}` },
    { prompt: 'Which Agents should do each piece of work?', fields: [dataNotice('Handoffs are automatic within this approved sequence. Each receiving Agent keeps its own permissions.'), stepBox, add], summary: () => `${rows.length} Agent steps, followed by owner review.` },
    { prompt: 'Which sources and schedule should it use?', fields: [el('div', { class: 'form-row' }, setupField('Seconds per step', duration, 'Up to 1200 seconds.'), setupField('Rework cycles', retries, 'Answers and retries share this limit.')), setupField('Approved public sources', sourceUrls, 'Review exact source URLs. Do not enter credentials or private authenticated URLs.'), el('label', { class: 'choice-line schedule-choice' }, scheduleEnabled, el('span', {}, 'Run weekly')), scheduleFields, existingWorkflow?.activeDefinition?.schedule && dataNotice('To stop future weekly occurrences, clear Run weekly, then preview and activate the manual version. Existing runs keep their captured plan.'), dataNotice('Up to three topics · no overlapping occurrence · one active Agent · at most twenty minutes per step and two rework cycles.')], summary: () => `${lines(sourceUrls.value).length} source URLs · ${scheduleEnabled.checked ? `${day.selectedOptions[0].textContent} at ${time.value} (${timezone.value})` : 'Manual start only'}` },
  ], async ({ content, dialog, back }) => {
    if (!rows.length) throw new Error('Add at least one Agent step.');
    const [hour, minute] = time.value.split(':').map(Number);
    const draft = { domainId: domain.value, name: name.value.trim(), objective: objective.value.trim(), steps: [...rows.map((step) => ({ id: step.id, name: step.name.value.trim(), kind: 'agent', agentId: step.agent.value, ...(step.skill.value && { skillId: step.skill.value }), capabilities: [...step.checks].filter(([, checkbox]) => checkbox.checked).map(([id]) => id), ...(step.checks.get('code.prepare')?.checked ? { repositoryBindingId: step.repository.value } : {}), instructions: step.instructions.value.trim(), outputContract: { mediaTypes: [...step.mediaTypes].filter(([, checkbox]) => checkbox.checked).map(([id]) => id), requiredFields: step.output.value.split(',').map((item) => item.trim()).filter(Boolean), maxTopics: Number(step.maxTopics.value) } })), previous?.steps.at(-1) || { id: 'owner-review', name: 'Owner review', kind: 'owner-review' }], sourcePolicy: { urls: lines(sourceUrls.value) }, limits: { stepSeconds: Number(duration.value), maxRework: Number(retries.value), maxActiveAgents: 1 }, ...(scheduleEnabled.checked ? { schedule: { cron: `${minute} ${hour} * * ${day.value}`, timezone: timezone.value.trim(), catchupSeconds: previous?.schedule?.catchupSeconds || 86400, overlap: 'skip' } } : {}) };
    const response = await api('/api/domain-workflows/preview', { method: 'POST', body: JSON.stringify({ draft }) });
    const preview = response.preview || response; const normalized = preview.definition || draft; const payload = JSON.stringify(normalized);
    if (preview.definition && (!savedWorkflow || savedPayload !== payload)) {
      if (requestPayload !== payload) { draftKey = crypto.randomUUID(); requestPayload = payload; }
      const saved = await api(savedWorkflow ? `/api/domain-workflows/${encodeURIComponent(savedWorkflow.id)}/draft` : '/api/domain-workflows', { method: 'POST', headers: { 'Idempotency-Key': draftKey }, body: JSON.stringify({ draft: normalized, ...(savedWorkflow ? { expectedRevision: savedWorkflow.revision } : {}) }) });
      savedWorkflow = { ...(saved.workflow || saved), ...(existingWorkflow?.activeDefinition ? { activeDefinition: existingWorkflow.activeDefinition } : {}) }; savedPayload = payload;
    }
    renderWorkflowPreview(content, preview, normalized, dialog, back, preview.definition ? savedWorkflow : undefined);
  }, Boolean(outline));
}
async function previewSavedWorkflow(workflow) {
  const { content, dialog } = setupShell(flowName(workflow), 'Review this saved workflow before enabling its steps and schedule.');
  const draft = flowDefinition(workflow); content.append(el('p', { class: 'field-hint' }, 'Validating the saved draft…'));
  try { const result = await api('/api/domain-workflows/preview', { method: 'POST', body: JSON.stringify({ draft }) }); renderWorkflowPreview(content, result.preview || result, draft, dialog, () => openWorkflowSetup(workflow.domainId, workflow), workflow); }
  catch (error) { content.replaceChildren(errorPanel(error)); }
}
function renderWorkflowPreview(content, preview, draft, dialog, back, existing) {
  let saved = existing; const errorBox = el('div'); const problems = readableList(preview.errors); const saveKey = crypto.randomUUID();
  const keepDraft = async () => {
    try { await reloadWorkspace(); dialog.close(); render(); }
    catch (error) { setupError(errorBox, error); }
  };
  const activate = button(existing?.activeRevisionId ? 'Activate reviewed replacement' : 'Activate reviewed workflow', async () => {
    activate.disabled = true;
    try {
      if (!saved) { const result = await api('/api/domain-workflows', { method: 'POST', body: JSON.stringify({ draft }), headers: { 'Idempotency-Key': saveKey } }); saved = result.workflow || result; }
      await workspaceAction(`/api/domain-workflows/${encodeURIComponent(saved.id)}/activate`, { expectedRevision: saved.revision, previewDigest: preview.digest }, 'Workflow activated. Its review boundaries are preserved.');
      dialog.close(); navigate(draft.schedule ? 'automations' : 'workflows');
    } catch (error) { setupError(errorBox, error); activate.disabled = false; }
  }, 'primary', 'check'); activate.disabled = preview.valid === false || problems.length > 0 || !preview.digest;
  const limits = draft.limits;
  const boundaries = el('div', { class: 'source-summary' },
    (preview.methods || []).map(m => el('details', {}, el('summary', {}, draft.steps.find(step => step.id === m.stepId)?.name + ' · ' + m.name),
      el('p', { class: 'talk-copy' }, m.instructions))),
    el('strong', {}, 'Owner decisions and execution limits'),
    el('p', {}, 'One active Agent · ' + limits.stepSeconds + ' seconds per step · ' + limits.maxRework + ' rework cycles'),
    el('p', {}, 'A blocking question pauses the workflow. Your answer retries that step. You review the final result.'),
    draft.steps.some(step => step.repositoryBindingId) && el('p', {}, 'Repository steps prepare isolated patches. Applying a patch and opening a PR require separate decisions.'));
  const sources = [...new Set(draft.steps.map(step => step.repositoryBindingId).filter(Boolean))].map(repositoryBindingId => {
    const binding = repositoryBindings(projectFor(draft.domainId)).find(item => item.id === repositoryBindingId);
    const status = el('div', { 'aria-live': 'polite' });
    const check = async () => {
      status.textContent = 'Checking source…';
      try { status.replaceChildren(sourceSummary(await getSource({ domainId: draft.domainId, repositoryBindingId }))); }
      catch (error) { status.replaceChildren(errorPanel(error, check)); }
    };
    void check();
    return el('div', { class: 'source-box' }, el('strong', {}, binding?.name || repositoryBindingId), status,
      el('p', { class: 'field-hint' }, 'The worker checks the source again at execution.'));
  });
  const permissions = preview.permissions;
  const permissionsList = Array.isArray(permissions) ? permissions : permissions && typeof permissions === 'object' ? Object.entries(permissions).map(([name, value]) => ({ name, capabilities: value })) : [];
  content.replaceChildren(el('div', { class: 'plan-preview' }, sectionTitle('Preview the sequence', draft.name), existing && dataNotice(existing.activeRevisionId ? 'Draft saved. The active workflow and schedule stay in effect until this replacement is activated.' : 'Draft saved. It will run only after activation.'), el('p', { class: 'setup-purpose' }, draft.objective), sequencePreview(preview.steps || preview.definition?.steps || draft.steps), boundaries, sources, sectionTitle('Scope and permissions', 'Each Agent uses its own grants; this workflow cannot expand them.'), el('div', { class: 'workflow-permissions' }, (permissionsList.length ? permissionsList : draft.steps.filter((step) => step.kind === 'agent')).map((step) => el('div', { class: 'permission-summary' }, el('strong', {}, step.name || step.stepName || draft.steps.find((item) => item.id === step.stepId)?.name || agentFor(step.agentId)?.name || 'Step'), el('p', {}, readableList(step.capabilities || step.allowedCapabilities).map(labelFor).join(' · ') || 'No additional capabilities requested')))), el('div', { class: 'schedule-summary' }, icon('clock', 19), el('p', {}, draft.schedule ? `${scheduleLabel(draft.schedule)}. Overlaps are skipped; catch-up window: ${(draft.schedule.catchupSeconds || 86400) / 3600} hours.` : existing?.activeDefinition?.schedule ? 'Manual start only. Activation stops future weekly occurrences; existing runs keep their captured plan.' : 'Manual start only. No recurring schedule.')), el('details', { class: 'plan-receipt' }, el('summary', {}, `${draft.sourcePolicy?.urls?.length || 0} approved source URLs`), el('ul', { class: 'compact-list' }, (draft.sourcePolicy?.urls || []).map((url) => el('li', {}, safeUrl(url) ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url) : url)))), problems.length > 0 && el('div', { class: 'form-error' }, el('strong', {}, 'The plan needs changes.'), el('ul', {}, problems.map((item) => el('li', {}, item)))), dataNotice('Activation approves bounded research, preparation and handoffs. Publication still requires its own exact owner decision.'), preview.digest && el('details', { class: 'plan-receipt' }, el('summary', {}, 'Definition receipt'), el('code', {}, preview.digest)), errorBox, el('div', { class: 'setup-actions' }, back && button('Edit steps and permissions', back), existing && button('Keep draft and close', keepDraft, 'secondary'), activate)));
}
async function downloadWorkflowArtifact(artifact) {
  try {
    const blob = await api(`/api/workflow-artifacts/${encodeURIComponent(artifact.id)}`, { blob: true });
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
    const link = el('a', { href: url, download: (artifact.name || 'workflow-artifact').split('/').pop() });
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { toast(error.message, true); }
}
// Files are untrusted worker output. Build the readable subset with text nodes.
// Links and remote images stay inert, and fenced layouts keep their spacing.
const fileTypes = new Map([
  ['text/markdown', 'Markdown'], ['text/plain', 'Text'], ['application/json', 'JSON'],
  ['image/png', 'PNG'], ['image/jpeg', 'JPEG'],
]);

function fileLabel(file) {
  return [fileTypes.get(file.mediaType) || 'File', Number.isFinite(file.size) && formatBytes(file.size)].filter(Boolean).join(' · ');
}

function fileDownload(file) {
  const download = button('Download', () => downloadWorkflowArtifact(file), 'secondary compact', 'download');
  download.setAttribute('aria-label', 'Download ' + file.name);
  return download;
}

function readMarkdown(text, body, tools) {
  const lines = text.split(/\r?\n/);
  const sections = [];
  function inline(line) {
    return line.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/g).map((part, i) => {
      if (!(i % 2)) return part;
      return part.startsWith('**') ? el('strong', {}, part.slice(2, -2)) : el('code', {}, part.slice(1, -1));
    });
  }
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = /^(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      const title = el(heading[1].length === 1 ? 'h3' : 'h4', {}, inline(heading[2]));
      body.append(title);
      sections.push(title);
    } else if (/^\s*```/.test(line)) {
      const start = ++i;
      while (i < lines.length && !/^\s*```\s*$/.test(lines[i])) i++;
      body.append(el('pre', { tabindex: '0' }, lines.slice(start, i).join('\n')));
    } else if (line.startsWith('|') && /^\|\s*:?-+/.test(lines[i + 1] || '')) {
      const table = el('table');
      for (let j = 0; i < lines.length && lines[i].startsWith('|'); i++, j++) {
        if (j === 1) continue;
        const cells = lines[i].replace(/^\||\|\s*$/g, '').split('|');
        table.append(el('tr', {}, cells.map(value => el(j ? 'td' : 'th', {}, inline(value.trim())))));
      }
      body.append(el('div', { class: 'file-table', tabindex: '0' }, table));
      i--;
    } else body.append(el('p', {}, inline(line)));
  }
  if (!sections.length) return;
  const jump = el('select', { 'aria-label': 'Jump to section' },
    el('option', { value: '' }, 'Jump to section'),
    sections.map((title, i) => el('option', { value: i }, title.textContent)));
  const go = index => {
    const target = sections[index];
    body.scrollTop = target ? target.offsetTop - 14 : 0;
    body.focus({ preventScroll: true });
  };
  jump.onchange = () => go(jump.value);
  const layout = sections.findIndex(title => /wireframe|annotated layout|mockup/i.test(title.textContent));
  if (layout >= 0) tools.append(button('View layouts', () => { jump.value = String(layout); go(layout); }, 'secondary compact'));
  tools.append(jump);
}

async function showWorkflowImage(target, file, alt) {
  try {
    const blob = await api('/api/workflow-artifacts/' + encodeURIComponent(file.id), { blob: true });
    const image = el('img', { alt });
    const reader = new FileReader();
    const failed = () => target.replaceChildren(el('span', { role: 'alert' }, 'Preview unavailable. Download the image to inspect it.'));
    image.onerror = reader.onerror = failed;
    reader.onload = () => { image.src = reader.result; };
    reader.readAsDataURL(blob.slice(0, blob.size, file.mediaType));
    target.replaceChildren(image);
  } catch (error) {
    target.replaceChildren(el('span', { role: 'alert' }, 'Unable to load image. ' + error.message),
      el('span', {}, 'Open the full preview to retry.'));
  }
}

function designGallery(run, groups) {
  const sources = groups.map(({ step, files }) => ({ step, files: files.filter(file => file.design) }));
  if (run.reviewImages?.length) sources.unshift({ files: run.reviewImages });
  const panels = [];
  for (const { step, files } of sources) {
    const directions = new Map();
    for (const file of files) {
      if (!file.id || !['image/png', 'image/jpeg'].includes(file.mediaType) || !file.design?.title) continue;
      const title = file.design.title;
      if (!directions.has(title)) directions.set(title, []);
      directions.get(title).push(file);
    }
    for (const [title, pair] of directions) panels.push({ title, pair, step });
  }
  if (!panels.length) return null;
  const key = run.id + '/' + run.revision + '/' + panels.flatMap(({ pair }) => pair.map(file => file.id)).join('/');
  const previous = document.querySelector('.review-gallery');
  if (previous?.dataset.key === key) return previous;
  const grid = el('div', { class: 'design-grid' });
  for (const { title, pair, step } of panels) {
    const views = el('div', { class: 'design-pair' });
    for (const file of pair) {
      const label = file.design.viewport === 'mobile' ? 'Mobile' : 'Desktop';
      const alt = title + ' · ' + label;
      const preview = el('span', { class: 'design-image' }, 'Opening image…');
      const control = el('button', { type: 'button', class: 'design-preview', 'aria-label': 'Open ' + alt,
        onclick: () => openWorkflowFile(file) }, preview, el('span', {}, label, icon('arrow', 15)));
      views.append(el('div', { class: 'design-view ' + file.design.viewport }, control, fileDownload(file)));
      showWorkflowImage(preview, file, alt);
    }
    grid.append(el('article', { class: 'design-direction' },
      el('div', { class: 'eyebrow' }, step ? step.name : 'Added for this review'), el('h3', {}, title), views));
  }
  return el('section', { class: 'review-gallery', 'aria-label': 'Design previews', 'data-key': key },
    el('h2', {}, 'Design previews'), el('p', {}, run.reviewImages?.length
      ? 'Review illustrations show the Designer’s text layouts. They are separate from the original handoff. '
      : 'WorkChoir rendered these images from the Designer’s layouts. ', 'Open an image to see the full page.'), grid);
}

function fileViewer(file, expanded = false) {
  const tools = el('div', { class: 'file-tools' });
  const body = el('div', { class: 'file-body', tabindex: '0', role: 'region', 'aria-label': 'Preview of ' + file.name });
  const viewer = el('div', { class: 'file-viewer' },
    el('div', { class: 'file-header' }, el('strong', {}, file.name), el('span', {}, fileLabel(file)),
      !expanded && button('Expand', () => openWorkflowFile(file), 'quiet compact'), fileDownload(file)),
    tools, body);
  async function load() {
    body.replaceChildren(el('p', { role: 'status' }, 'Opening file…'));
    try {
      if (!fileTypes.has(file.mediaType)) {
        body.replaceChildren(el('p', {}, 'Preview unavailable for this format. Download the original to inspect it.'));
        return;
      }
      if (file.mediaType.startsWith('image/')) {
        await showWorkflowImage(body, file, file.name);
      } else {
        const blob = await api('/api/workflow-artifacts/' + encodeURIComponent(file.id), { blob: true });
        body.replaceChildren();
        const truncated = blob.size > 200000;
        const text = await blob.slice(0, 200000).text();
        if (truncated) body.append(el('p', { class: 'file-warning' }, 'Showing the first 200 KB. Download the original for the complete file.'));
        if (!text.trim()) body.append(el('p', {}, 'This file is empty.'));
        else if (file.mediaType === 'text/markdown' && text.split('\n', 3001).length <= 3000) readMarkdown(text, body, tools);
        else body.append(el('pre', { tabindex: '0' }, file.mediaType === 'application/json' && !truncated ? JSON.stringify(JSON.parse(text), null, 2) : text));
      }
    } catch (error) {
      body.replaceChildren(el('p', { role: 'alert' }, 'Could not preview this file. ' + error.message), button('Retry preview', load, 'secondary compact'));
    }
  }
  load();
  return viewer;
}

function openWorkflowFile(file) {
  const { content, dialog } = setupShell('File preview', 'Read the saved handoff or download the original file.');
  content.append(fileViewer(file, true));
  dialog.scrollTop = 0;
}

function resultFiles(files) {
  return files.length > 0 && el('ul', { class: 'artifact-list' }, files.map(file =>
    el('li', {}, icon('file', 16),
      el('div', { class: 'artifact-name' }, el('strong', {}, file.name || file.path || file.artifactId || 'Artifact'),
        el('span', {}, fileLabel(file)),
        (file.sha256 || file.digest) && el('details', {}, el('summary', {}, 'Checksum'), el('code', {}, file.sha256 || file.digest))),
      file.id && el('div', { class: 'action-group' },
        fileTypes.has(file.mediaType) && button('Preview', () => openWorkflowFile(file), 'secondary compact'), fileDownload(file)))));
}

function workflowReviewFiles(run, definition, note, reworkTarget) {
  if (!run.results?.length) return null;
  const reviewing = definition.steps[run.stepIndex]?.kind === 'owner-review';
  const waiting = run.status === 'waiting_review';
  const groups = definition.steps.filter(step => step.kind === 'agent').reverse().map(step => {
    const result = run.results.findLast(item => item.stepId === step.id);
    const output = result?.output || {};
    return { step, output, files: (output.artifacts || []).filter(file => file.id) };
  });
  const gallery = designGallery(run, groups.filter(({ step }) => definition.steps.indexOf(step) < run.stepIndex));
  if (!reviewing) return gallery && el('section', { class: 'panel run-output', 'aria-label': 'Workflow output' }, gallery);
  const final = groups[0];
  if (!final) return null;
  const questions = final.output.openQuestions || [];
  const agent = agentFor(final.step.agentId);
  const noImages = isDesigner(agent) && !gallery && !groups.some(group => group.files.some(f => f.mediaType?.startsWith('image/')));
  const available = groups.filter(group => group.files.length);
  const count = final.files.length;
  const focusDecision = () => {
    note.closest('.workflow-review').scrollIntoView({ block: 'center' });
    note.focus({ preventScroll: true });
  };
  const formats = final.step.outputContract?.mediaTypes || [];
  const canRequest = waiting && noImages && !reworkTarget.disabled && formats.some(type => type === 'image/png' || type === 'image/jpeg');
  const draftRequest = () => {
    if (!note.value.trim()) {
      reworkTarget.value = final.step.id;
      note.value = 'Attach desktop and mobile mockups as image files in the approved formats. Label each direction, explain the recommendation and flag unverified copy. Include the files in the handoff. If images cannot be produced, explain what is missing. Stop for owner review.';
      note.dispatchEvent(new Event('input'));
    } else toast('Your current note is preserved. Edit it to request the mockups you need.');
    focusDecision();
  };
  const panel = el('section', { class: 'panel run-output', 'aria-label': 'Workflow output' },
    el('div', { class: 'output-summary' },
      el('div', {}, el('div', { class: 'eyebrow' }, 'Final handoff', agent && ' · ' + agent.name),
        el('h2', {}, final.step.name), el('p', {}, final.output.summary || 'Review the recorded step results below.'),
        el('details', {}, el('summary', {}, 'Original objective'), el('p', {}, definition.objective))),
      waiting && el('div', { class: 'owner-question' }, el('div', { class: 'eyebrow' }, 'Your decision'),
        questions.length ? questions.map(q => el('p', {}, q.question)) : el('p', {}, 'Is the prepared work ready to accept, or should a step be revised?'),
        el('div', { class: 'action-group' }, button('Go to decision', focusDecision, 'secondary compact', 'arrow'),
          canRequest && button('Draft mockup request', draftRequest, 'secondary compact')))),
    gallery,
    el('div', { class: 'output-count' }, icon('file', 16),
      count ? count + (count === 1 ? ' file' : ' files') + ' in the final handoff' : 'The final step returned no files.',
      noImages && available.length > 0 && ' · No image mockups attached. Check the documents for text layouts.',
      !count && (available.length ? ' Files below come from earlier steps.' : ' Review the written results below.')));
  if (!available.length) return panel;
  // Preserve the reader and its scroll position during unrelated workspace updates.
  const key = run.id + '/' + run.revision;
  const previous = document.querySelector('.run-files');
  if (previous?.dataset.key === key) {
    panel.append(previous);
    return panel;
  }
  const viewer = el('div', { class: 'selected-file' });
  const list = el('div', { class: 'file-list', role: 'group', 'aria-label': 'Files by step' });
  let active;
  function show(file, control) {
    active?.setAttribute('aria-pressed', 'false');
    active = control;
    control.setAttribute('aria-pressed', 'true');
    viewer.replaceChildren(fileViewer(file));
  }
  for (const { step, files } of available) {
    const group = el('div', { class: 'file-group' }, el('h3', {}, 'Step ' + (definition.steps.indexOf(step) + 1) + ' · ' + step.name));
    for (const file of files) {
      const control = button(file.name, () => show(file, control), 'file-choice', 'file');
      control.setAttribute('aria-pressed', 'false');
      group.append(control);
      if (!active && fileTypes.has(file.mediaType)) show(file, control);
    }
    list.append(group);
  }
  if (!active) list.querySelector('button').click();
  panel.append(el('div', { class: 'run-files', 'data-key': key }, list, viewer));
  return panel;
}

function renderEvidenceCoverage(quality) {
  if (!quality) return null;
  const label = { supported: 'Sources linked', needs_review: 'Check the evidence', abstained: 'No recommendation' }[quality.verdict];
  return el('aside', { class: 'evidence-coverage', 'aria-label': 'Research evidence' },
    el('strong', {}, label || 'Research evidence'),
    el('p', {}, `${quality.citedPages} of ${quality.capturedPages} captured pages cited · ${quality.articleCitations} article citations · ${quality.datedCitations} dated citations`),
    quality.failedPages > 0 && el('p', {}, `Could not capture ${quality.failedPages} ${quality.failedPages === 1 ? 'page' : 'pages'}.`),
    quality.warnings.length > 0 && el('ul', { class: 'compact-list' }, quality.warnings.map(warning => el('li', {}, warning))),
    el('p', {}, 'These checks measure source coverage. Verify claims against the cited material before using them.'));
}
function renderResultContent(result) {
  const output = result.output || result.result || result;
  const topics = Array.isArray(output.topics) ? output.topics : Array.isArray(output.recommendations) ? output.recommendations : [];
  const drafts = Array.isArray(output.socialDrafts) ? output.socialDrafts : Array.isArray(output.drafts) ? output.drafts : [];
  const sources = Array.isArray(output.sources) ? output.sources : Array.isArray(output.citations) ? output.citations : [];
  const artifacts = result.artifacts || output.artifacts || output.artifactRefs || [];
  return el('div', { class: 'workflow-result' }, renderEvidenceCoverage(output.researchQuality),
    (output.preparedCaseId || result.preparedCaseId) && el('a', { class: 'button secondary compact', href: `#case/${encodeURIComponent(output.preparedCaseId || result.preparedCaseId)}` }, 'Review prepared code and evidence', icon('arrow', 16)), output.summary && el('p', { class: 'result-text' }, output.summary), output.content && el('p', { class: 'result-text' }, output.content), output.markdown && el('pre', { class: 'text-artifact', tabindex: '0' }, output.markdown),
    topics.map((topic, index) => {
      const flags = output.researchQuality?.topics?.find(item => item.index === index + 1)?.flags ?? [];
      const links = output.researchQuality && Array.isArray(topic?.sourceUrls)
        ? [...new Set(topic.sourceUrls.filter(url => typeof url === 'string' && safeUrl(url)))] : [];
      return el('article', { class: 'recommendation-card' },
        el('h4', {}, typeof topic === 'string' ? topic : topic?.title || topic?.topic || 'Research topic'),
        el('p', {}, topic?.summary || topic?.rationale || topic?.description || topic?.angle || ''),
        typeof topic?.evidence === 'string' && topic.evidence && el('p', { class: 'field-hint' }, el('strong', {}, 'Agent evidence · '), topic.evidence),
        links.length > 0 && el('ul', { class: 'citation-list' }, links.map(url => el('li', {}, el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, url)))),
        topic?.uncertainty && el('p', { class: 'field-hint' }, topic.uncertainty),
        flags.length > 0 && el('ul', { class: 'compact-list evidence-flags' }, flags.map(flag => el('li', {}, flag))));
    }),
    drafts.map((draft) => el('div', { class: 'social-draft' }, el('span', { class: 'eyebrow' }, typeof draft === 'object' ? draft.channel || 'SOCIAL DRAFT' : 'SOCIAL DRAFT'), el('p', { class: 'result-text' }, typeof draft === 'string' ? draft : draft.text || draft.content || draft.body || ''))), sources.length > 0 && el('ul', { class: 'citation-list' }, sources.map((source) => { const url = typeof source === 'string' ? source : source.url; return el('li', {}, safeUrl(url) ? el('a', { href: url, target: '_blank', rel: 'noopener noreferrer' }, typeof source === 'string' ? source : source.title || url) : typeof source === 'string' ? source : source.title || source.locator || 'Source reference'); })),
    resultFiles(artifacts), output.openQuestions?.length > 0 && el('div', { class: 'result-questions' }, el('h4', {}, 'Open questions'), output.openQuestions.map((item) => el('p', {}, item.blocking ? tag('Blocking') : null, item.question))), (output.limitations || output.knownLimitations)?.length > 0 && el('div', {}, el('h4', {}, 'Limitations'), el('ul', { class: 'compact-list' }, readableList(output.limitations || output.knownLimitations).map((item) => el('li', {}, item)))));
}
function openWritingBrief(run, note, plan) {
  const domain = projectFor(run.domainId);
  const site = domain.publishing;
  const topics = [...run.results].reverse().find(item => item.output.topics?.length)?.output.topics ?? [];
  const options = topics.map(item => typeof item === 'string' ? item : item?.title).filter(Boolean);
  const selected = el('select', {}, el('option', { value: '' }, 'Use my own direction'), options.map(title => el('option', { value: title }, title)));
  const brief = el('textarea', { required: true, rows: 5, maxlength: 3500, placeholder: 'What should the Developer write and illustrate?' });
  brief.value = note.value.trim() || run.decisions.at(-1)?.note || '';
  const slug = el('input', { required: true, maxlength: 100, pattern: '[a-z0-9]+(?:\\x2d[a-z0-9]+)*', placeholder: 'my-article' });
  const released = repositoryBindings(domain).find(item => item.id === site.repositoryBindingId)?.release?.enabled;
  const mode = el('select', {}, el('option', { value: 'create' }, 'New article'),
    el('option', { value: 'correct', disabled: !released }, 'Correct an existing article'));
  const expectedTitle = el('input', { maxlength: 500, disabled: true });
  const titleField = setupField('Existing public title', expectedTitle,
    'Keep this title. Replace a distinct prose paragraph of at least 70 characters. Drafts wait for the verified merge and corrected public text.');
  const preview = el('p', { class: 'field-hint' });
  const update = () => {
    const correcting = mode.value === 'correct';
    titleField.hidden = !correcting;
    expectedTitle.required = correcting;
    expectedTitle.disabled = !correcting;
    const name = slug.value || 'my-article';
    preview.textContent = site.directory + '/' + name + '.md → ' + site.baseUrl + name + '/';
  };
  mode.onchange = update;
  const proposeSlug = () => {
    slug.value = brief.value.split('\n')[0].normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 85).replace(/^-|-$/g, ''); update();
  };
  proposeSlug();
  if (plan) { selected.value = note.value; selected.disabled = true; }
  selected.onchange = () => { if (selected.value) { brief.value = selected.value; proposeSlug(); } };
  slug.oninput = update;
  const agents = domainAgents(run.domainId).filter(agent => agent.state === 'active' &&
    ['content-editor', 'social-manager'].includes(agent.roleTemplateSnapshot?.baseRoleTemplateId ?? agent.roleTemplateId) &&
    ['context.read', 'artifact.write', 'social.draft'].every(grant => agent.capabilities.includes(grant)));
  const manager = el('select', { required: true }, agents.map(agent => el('option', { value: agent.id }, agent.name)));
  const social = agents.find(agent => agent.roleTemplateId === 'social-manager');
  if (social) manager.value = social.id;
  const accepting = run.status === 'waiting_review';
  simpleSetup('Write the blog post', 'The Developer gets the latest editorial files and your feedback in an isolated checkout. You review the patch before release.',
    [setupField('Article action', mode, released ? 'The slug determines the exact file and URL.' : 'Corrections require GitHub release setup.'),
      setupField('Suggested angle', selected), setupField('Writing brief', brief), titleField, setupField('Article slug', slug, 'Lowercase letters, numbers and hyphens.'), preview,
      setupField('After publication · X and LinkedIn', manager, agents.length ? 'Home Lab checks the production page after patch acceptance. The chosen manager drafts both posts for review only.' : 'Activate a Content or Social manager with social.draft in this Domain first.'),
      dataNotice('Repository · ' + (repositoryBindings(domain).find(item => item.id === site.repositoryBindingId)?.name || site.repositoryBindingId) + ' · ' + site.directory)],
    accepting ? 'Accept and assign Developer' : 'Assign Developer', async () => {
      const agent = agentFor(manager.value);
      if (!agent) throw new Error('Choose a manager for the post-publication drafts.');
      const result = await api('/api/workflow-runs/' + encodeURIComponent(run.id) + '/article', {
        method: 'POST', body: JSON.stringify({ expectedRevision: run.revision, actionDigest: accepting ? run.reviewDigest : run.decisions.at(-1).actionDigest,
          brief: brief.value.trim(), note: note.value.trim(), plan,
          ...(mode.value === 'correct' && { mode: mode.value, expectedTitle: expectedTitle.value.trim() }), slug: slug.value, agentId: agent.id, agentRevision: agent.revision }),
      });
      state.reviewNotes.delete('run:' + run.id);
      navigate('case', result.case.id);
    });
}

let openTrace = '';
function workHistory(kind, id) {
  const query = new URLSearchParams({ [kind]: id }).toString();
  const body = el('div', { 'aria-live': 'polite' });
  const panel = el('details', { class: 'panel work-history', open: openTrace === query },
    el('summary', {}, 'Full work history'), body);
  panel.addEventListener('toggle', async () => {
    if (!panel.open) { if (openTrace === query) openTrace = ''; return; }
    openTrace = query;
    body.textContent = 'Reading linked work…';
    try {
      const trace = await api('/api/trace?' + query);
      body.replaceChildren(el('ol', {}, trace.stages.map(stage => {
        const href = stage.runId ? '#run/' + encodeURIComponent(stage.runId) : stage.caseId ? '#case/' + encodeURIComponent(stage.caseId) : null;
        const label = stage.label;
        return el('li', {},
          el('div', {}, href && href !== location.hash ? el('a', { class: 'text-link', href }, label) : el('strong', {}, label),
            stage.kind === 'release' && safeUrl(stage.pr?.url) && el('a', { class: 'text-link', href: stage.pr.url, target: '_blank', rel: 'noopener noreferrer' }, ' · PR #' + stage.pr.number),
            stage.targetStepId && el('span', {}, ' · ' + labelFor(stage.targetStepId))),
          el('span', {}, labelFor(stage.status)),
          stage.at && el('time', { datetime: stage.at }, new Date(stage.at).toLocaleString()));
      })));
    } catch (error) { body.textContent = error.message; }
  });
  return panel;
}

function articleProgress(c, fromRun = false) {
  if (!c?.article || c.continuedBy) return null;
  const receipt = state.publications?.find(item => item.id === c.id);
  const social = state.workflowRuns.find(item => item.id === receipt?.socialRunId);
  const manager = agentFor(c.article.agentId)?.name ?? 'Assigned manager';
  const accepted = c.status === 'accepted';
  const correction = c.article.mode === 'correct';
  const published = Boolean(receipt?.socialRunId && receipt.state === 'published');
  const labels = {
    article_mismatch: 'The page does not match the reviewed title and article text. Check the URL and published copy.',
    configuration_changed: 'The assigned manager, site or repository has changed. Check the Domain configuration.',
    awaiting_publication: 'The production page is not verified yet.',
  };
  const verify = button('Check publication', async () => {
    verify.disabled = true;
    try {
      const result = await workspaceAction('/api/cases/' + c.id + '/publication', {});
      toast(result.publication.state === 'published' ? 'Article verified. Drafting work linked.' : result.publication.cause || labels[result.publication.state] || 'Waiting for publication.');
    } catch (error) { toast(error.message, true); } finally { verify.disabled = false; }
  }, 'secondary compact');
  const step = (title, detail, ready) => el('div', { class: ready ? 'reached' : '' }, el('strong', {}, title), el('span', {}, detail));
  return el('section', { class: 'panel article-progress' }, sectionTitle('Article and distribution', c.title),
    el('div', { class: 'article-route' },
      step('1 · Developer', accepted ? 'Patch accepted' : STATUS[c.status] || labelFor(c.status), true),
      step('2 · Pull request', c.release ? (c.release.pr ? '#' + c.release.pr.number + ' · ' : '') + (RELEASE_STATUS[c.release.state] || labelFor(c.release.state)) : accepted ? 'No PR requested' : 'After patch review', Boolean(c.release?.pr)),
      step('3 · Public article', published ? 'Verified live' : receipt?.code ? labelFor(receipt.state) : accepted ? 'Awaiting verification' : 'After patch review', published),
      step('4 · X and LinkedIn', social ? STATUS[social.status] || labelFor(social.status) : manager + ' · waiting', Boolean(social))),
    el('p', {}, published ? (social?.status === 'accepted' ? 'You accepted both drafts. No social posts were sent.' : 'The published page was verified. Both drafts require your review. Nothing is posted automatically.') :
      accepted ? (receipt?.cause || labels[receipt?.state] || 'Watching for the approved article on the production site.') :
        'A release may deploy the article. The manager starts only after the reviewed article is verified on the public site.'),
    receipt?.recovery && el('p', {}, receipt.recovery),
    correction && !published && receipt?.socialRunId && el('p', {}, 'Earlier drafts are on file. Verify the corrected page again before accepting them.'),
    correction && receipt?.history?.length > 0 && el('details', {}, el('summary', {}, 'Previous checks'),
      el('ul', {}, receipt.history.map(item => el('li', {}, new Date(item.checkedAt).toLocaleString(), ' · ', labelFor(item.state))))),
    receipt?.checkedAt && el('p', { class: 'field-hint' }, 'Check ' + receipt.attempts + ' · ' + new Date(receipt.checkedAt).toLocaleString(),
      receipt.correlationId && ' · Reference ' + receipt.correlationId),
    el('p', { class: 'field-hint' }, published ? el('a', { class: 'text-link', href: c.article.url, target: '_blank', rel: 'noopener noreferrer' }, c.article.url) : c.article.url,
      receipt?.nextCheckAt && ' · Next check ' + new Date(receipt.nextCheckAt).toLocaleString()),
    el('div', { class: 'setup-actions' },
      el('a', { class: 'button secondary compact', href: fromRun ? '#case/' + c.id : '#run/' + encodeURIComponent(c.article.runId) }, fromRun ? 'Open Developer work' : 'Editorial history'),
      c.article.plan && el('a', { class: 'button secondary compact', href: '#backlog/' + (c.domainId || c.projectId) + '/' + encodeURIComponent(c.article.plan.outcomeId) }, 'Open lifecycle case'),
      accepted && (!published || correction) && verify,
      published && el('a', { class: 'button primary compact', href: '#run/' + encodeURIComponent(receipt.socialRunId) }, 'Open social drafts')));
}

function runConversation(run, definition) {
  const items = [];
  const results = run.results ?? [];
  const when = iso => iso ? new Date(iso).toLocaleString() : '';
  for (let round = 0; round <= (run.reworkCount || 0); round++) {
    for (const result of results.filter(item => (item.reworkOrdinal ?? 0) === round)) {
      const attempt = run.attempts?.find(item => item.id === result.attemptId);
      const step = definition.steps.find(item => item.id === result.stepId);
      const versions = results.filter(item => item.stepId === result.stepId);
      const index = versions.indexOf(result);
      const prior = index < versions.length - 1;
      const title = (step?.name || result.stepId) + (versions.length > 1 ? ' · V' + (index + 1) : '');
      const author = agentFor(attempt?.agentId || step?.agentId)?.name || 'Recorded output';
      const detail = [author, when(attempt?.completedAt), prior && 'Earlier version'].filter(Boolean).join(' · ');
      items.push(prior ? el('details', { class: 'panel result-panel' }, el('summary', {}, title + ' · ' + detail), renderResultContent(result))
        : el('section', { class: 'panel result-panel' }, sectionTitle(title, detail), renderResultContent(result)));
    }
    const decision = run.decisions?.[round];
    if (decision) {
      const target = definition.steps.find(step => step.id === decision.targetStepId);
      const choice = decision.choice === 'rework' ? (decision.answersAttemptId ? 'You answered ' : 'You requested changes from ') + (agentFor(target?.agentId)?.name || target?.name || 'the team') :
        decision.choice === 'accept' ? 'You accepted the preparation' : 'You rejected the preparation';
      items.push(el('section', { class: 'panel decision-receipt' }, el('h3', {}, choice), el('p', { class: 'field-hint' }, when(decision.at)),
        decision.note && el('blockquote', {}, decision.note)));
    }
  }
  return el('div', { class: 'workflow-results' }, items);
}

function developmentTeams(id) {
  return (state.developmentSquads || []).filter(t => t.domainId === id);
}

function squadRoutes(domain) {
  return repositoryBindings(domain).map(repo => {
    const team = developmentTeams(domain.id).find(t => t.repositoryBindingId === repo.id);
    const designer = agentFor(team?.designerId);
    function edit() {
      const targets = ['Web', 'Android', 'iOS', 'Desktop', 'Other'].map(name =>
        el('input', { type: 'checkbox', value: name, checked: team?.clients.includes(name) }));
      const select = el('select', {}, el('option', { value: '' }, 'Unassigned · pause design questions'),
        domainAgents(domain.id).filter(a => isDesigner(a) && a.state === 'active' && !a.guideOnly).map(a => el('option', { value: a.id }, a.name)));
      select.value = team?.designerId || '';
      simpleSetup('Development Squad', 'Configure the client experience for ' + repo.name + '. The Developer works from the selected repository. Agents retain their own permissions.', [
        el('div', { class: 'permission-choices' }, targets.map(t => el('label', { class: 'choice-line' }, t, t.value))),
        setupField('Designer for missing context', select, 'The Designer receives the question and brief. You review the answer before the Developer plans again.'),
        dataNotice('Accepted design changes start read-only planning. Code, pull requests and releases keep their existing review gates.')
      ], 'Save Development Squad', async () => {
        await api('/api/domains/' + domain.id + '/development-squad', { method: 'POST', body: JSON.stringify({
          expectedRevision: team?.revision || 0, repositoryBindingId: repo.id, designerId: select.value, clients: targets.filter(t => t.checked).map(t => t.value)
        }) });
      });
    }
    const configure = button(team ? 'Edit routing' : 'Set up Development Squad', edit, 'secondary compact');
    return team ? el('section', { class: 'panel article-progress', 'aria-label': 'Development Squad ' + repo.name },
      sectionTitle('Development Squad' + (team.automatic ? ' · Default' : ''), repo.name + ' · ' + team.clients.join(' · '), configure),
      el('p', {}, 'Accepted design → Developer plan → Your approval'),
      el('p', { class: 'field-hint' }, designer ? 'Design questions go to ' + designer.name + '. You approve the response before planning resumes.' :
        'No Designer assigned. Questions pause until you assign one.')) : configure;
  });
}

function designDecision(run) {
  const request = state.designRequests?.find(item => item.runId === run.id);
  const route = state.designRoutes?.find(item => item.id === run.id);
  const teams = developmentTeams(run.domainId).filter(t => !request || request.repositoryBindingId === t.repositoryBindingId);
  const last = run.definition?.steps.at(-2);
  if (!last || !isDesigner(agentFor(last.agentId)) || run.results.some(r => r.output.preparedCaseId) ||
      !['accepted', 'waiting_review'].includes(run.status)) return {};
  const images = (run.reviewImages || run.results.at(-1)?.output.artifacts || []).filter(f => f.design?.viewport === 'desktop');
  const approved = run.status === 'accepted';
  const note = approved && run.decisions.at(-1)?.note;
  const details = el('section', { class: 'panel article-progress', 'aria-label': 'Development handoff' });
  if (request) details.append(el('a', { class: 'text-link', href: '#case/' + request.caseId }, 'Developer question'), el('p', {}, run.input.question));
  if (note) details.append(el('p', { class: 'result-text' }, note));
  if (route?.caseId) {
    const initial = state.cases.find(item => item.id === route.caseId && item.projectId === run.domainId && item.designSource?.runId === run.id);
    const c = initial && (latestAttempt(initial, state.cases) || initial);
    details.prepend(sectionTitle('Development Squad · ' + route.title, c ? labelFor(c.status) + ' · ' + (c.contextBundle?.files.length || 0) + ' context files' : 'Developer planning',
      el('a', { class: 'button primary compact', href: '#case/' + (c?.id || route.caseId) }, 'Open Developer work')));
    return { details };
  }
  if (route?.status === 'pending') {
    details.append(dataNotice('Preparing the verified design and repository for the Developer.'));
    return { details };
  }
  if (!teams.length || !images.length) {
    if (approved) details.append(dataNotice(!teams.length ? 'Set up the Development Squad on the Domain to start planning.' : 'This handoff has no selectable design images.'));
    return { details: approved ? details : null, designOnly: true };
  }
  const key = run.id + '/' + run.revision;
  const selected = state.designChoices?.get(key) || {};
  const direction = el('select', { required: true }, images.length > 1 && el('option', { value: '' }, 'Choose one direction'),
    images.map(file => el('option', { value: file.id }, file.design.title)));
  const repo = el('select', { required: true }, teams.length > 1 && el('option', { value: '' }, 'Choose a repository'),
    teams.map(t => el('option', { value: t.repositoryBindingId }, t.repositoryBindingId + ' · ' + t.clients.join(', '))));
  if (selected.directionId || route?.directionId) direction.value = selected.directionId || route.directionId;
  if (selected.repositoryBindingId || route?.repositoryBindingId) repo.value = selected.repositoryBindingId || route.repositoryBindingId;
  const selection = () => ({ directionId: direction.value, repositoryBindingId: repo.value });
  direction.onchange = repo.onchange = () => { state.designChoices ??= new Map(); state.designChoices.set(key, selection()); };
  const valid = () => direction.reportValidity() && repo.reportValidity();
  const controls = el('div', {}, setupField('Design for the Developer', direction), setupField('Development Squad repository', repo),
    el('p', { class: 'field-hint' }, 'Includes your comment, both selected views, latest step documents, tokens and criteria. You review the implementation plan before any code changes.'));
  const code = request || run.results.at(-1)?.output.requiresCode !== false;
  if (!approved) return { details: request ? details : null, controls, selection, valid, code };
  const start = button(route ? 'Retry Developer planning' : 'Start Developer planning', async () => {
    if (!valid()) return;
    start.disabled = true;
    try {
      const response = await workspaceAction('/api/workflow-runs/' + encodeURIComponent(run.id) + '/development',
        { ...selection(), expectedRevision: run.revision, actionDigest: run.decisions.at(-1).actionDigest });
      if (response.route.caseId) navigate('case', response.route.caseId);
      else toast(response.route.message, true);
    } catch (error) { toast(error.message, true); } finally { start.disabled = false; }
  }, 'primary', 'code');
  details.prepend(sectionTitle('Development Squad', route?.message || 'Accepted design · Developer planning has not started.'));
  details.append(controls, start);
  return { details };
}

function caseDesign(c) {
  const request = state.designRequests?.find(item => item.caseId === c.id);
  if (!c.designQuestion && !c.designSource) return null;
  const panel = el('section', { class: 'panel article-progress', 'aria-label': 'Design context' });
  if (c.designSource) panel.append(sectionTitle('Design · ' + c.designSource.direction, c.designSource.clients.join(', '),
    el('a', { class: 'button secondary compact', href: '#run/' + encodeURIComponent(c.designSource.runId) }, 'Open design and decision')));
  const compare = designComparison({ el, api, state, button, setupShell }, c);
  if (compare) panel.append(compare);
  if (c.designQuestion) {
    panel.append(el('h3', {}, 'Developer design request'), el('p', {}, c.designQuestion));
    if (request?.runId) {
      const run = state.workflowRuns.find(r => r.id === request.runId);
      panel.append(el('a', { class: 'text-link', href: '#run/' + encodeURIComponent(request.runId) }, 'Open Designer workflow · ' + labelFor(run?.status || 'queued')));
    } else if (request?.message) panel.append(dataNotice(request.message), button('Retry design request', async () => {
      try { await workspaceAction('/api/cases/' + c.id + '/request-design', { expectedRevision: c.revision }); }
      catch (error) { toast(error.message, true); }
    }, 'secondary compact'));
    else panel.append(dataNotice('Routing to the Development Squad’s Designer.'));
  }
  return panel;
}

function renderWorkflowRun(id) {
  const run = state.workflowRuns.find((item) => item.id === id);
  if (!run) return el('div', { class: 'page' }, empty('Workflow run not found', 'Refresh the workspace or open a run from its Domain.', button('View workflows', () => navigate('workflows'))));
  const workflow = state.domainWorkflows.find((item) => item.id === run.workflowId); const definition = run.definition || flowDefinition(workflow || {});
  const agentSteps = (definition.steps || []).filter((step) => step.kind === 'agent');
  const reworkTarget = el('select', { 'aria-label': 'Restart rework from step' }, agentSteps.map((step) => el('option', { value: step.id }, step.name))); reworkTarget.value = agentSteps.at(-1)?.id || '';
  const note = el('textarea', { rows: 3, placeholder: 'Record your judgment or explain the requested changes.', 'aria-label': 'Workflow review note', oninput: (event) => state.reviewNotes.set(`run:${id}`, event.target.value) }); note.value = state.reviewNotes.get(`run:${id}`) || '';
  const answering = run.status === 'waiting_answer';
  if (answering) {
    reworkTarget.value = definition.steps[run.stepIndex].id;
    note.placeholder = 'Answer the blocking questions above. Keep the approved scope and permissions.';
    note.maxLength = 4000;
    note.setAttribute('aria-label', 'Your answer');
  }
  const handoff = designDecision(run);
  const review = async (choice, designOnly = false) => {
    if (choice === 'accept' && !designOnly && handoff.valid && !handoff.valid()) return;
    if (answering && choice === 'rework' && !note.value.trim()) { note.focus(); toast('Enter your answer to continue.', true); return; }
    if (state.pending.has(id)) return; state.pending.add(id); render();
    try {
      const result = await workspaceAction(`/api/workflow-runs/${encodeURIComponent(id)}/review`, {
        choice, expectedRevision: run.revision, actionDigest: run.reviewDigest, note: note.value.trim(),
        ...(choice === 'rework' ? { targetStepId: reworkTarget.value } : {}),
        ...(choice === 'accept' && (designOnly || handoff.designOnly ? { designOnly: true } : handoff.selection && { ...handoff.selection(), startPlanning: true }))
      });
      state.reviewNotes.delete('run:' + id);
      if (result.route?.caseId) navigate('case', result.route.caseId);
      else if (result.route?.message) toast(result.route.message, true);
      else toast(choice === 'accept' ? 'Prepared work accepted. Nothing was published.' : choice === 'rework' ? 'Bounded rework requested.' : 'Prepared work rejected.');
    }
    catch (error) { toast(error.message, true); }
    finally { state.pending.delete(id); render(); }
  };
  const accept = button('Accept prepared result', () => review('accept'), 'primary', 'check'); const rework = button('Request rework', () => review('rework')); const reject = button('Reject', () => review('reject'), 'quiet');
  accept.disabled = rework.disabled = reject.disabled = state.pending.has(id) || !run.reviewDigest;
  rework.disabled ||= Number(run.reworkCount || 0) >= (definition.limits?.maxRework ?? 2);
  reworkTarget.disabled = rework.disabled;
  if (answering) rework.textContent = 'Answer and retry step';
  const designOnly = handoff.controls && button('Accept design only', () => review('accept', true), handoff.code ? 'secondary' : 'primary');
  if (designOnly) {
    designOnly.disabled = accept.disabled;
    accept.textContent = 'Accept and start Developer planning';
    if (!handoff.code) accept.className = 'button secondary';
  }
  const articles = state.cases.filter(item => !item.continuedBy && item.article?.runId === id);
  const developer = articles.length > 0;
  const source = state.cases.find(item => state.publications?.some(p => p.id === item.id && p.socialRunId === id));
  const editorial = !handoff.controls && !handoff.details && !handoff.designOnly && projectFor(run.domainId)?.publishing && run.results?.some(result => result.output?.topics?.length);
  if (editorial) { accept.textContent = 'Accept only'; accept.className = 'button secondary'; }
  const assign = editorial && !developer && button(run.status === 'accepted' ? 'Assign Developer' : 'Accept and assign Developer',
    () => openWritingBrief(run, note), 'primary', 'code');
  return el('div', { class: 'page' }, el('a', { class: 'back-link', href: '#workflows' }, '← Workflows'),
    heading(projectFor(run.domainId)?.name || 'DOMAIN WORK', run.title || run.definition?.name || flowName(workflow || {}),
      'Agent handoffs and your decisions in order.', el('div', { class: 'action-group' }, statusBadge(run.status),
        run.archive?.archived && tag('Archived'), archiveButton('run', run))), run.archiveHold && el('small', {}, run.archiveHold),
    run.workflowId?.startsWith('once:') && run.input?.conversationId && el('a', { class: 'text-link', href: '#ask/' + run.domainId + '/' + run.input.conversationId }, 'One-time plan · Open conversation'),
    workflowReviewFiles(run, definition, note, reworkTarget), handoff.details,
    requestPanel({ state, el }, 'run', run.id), workPanel({ state, el, icon, button }, 'run', run.id), coordinatorStatus(),
    el('div', { class: 'run-summary panel' }, el('span', {}, 'Step ' + (Number(run.stepIndex || 0) + 1)),
      el('span', {}, (run.reworkCount || 0) + ' of ' + (definition.limits?.maxRework ?? 2) + ' rework cycles used'), el('span', {}, 'Revision ' + run.revision)),
    (run.error || run.blockedReason || run.reason) && errorPanel({ message: run.error?.message || run.error || run.blockedReason || run.reason }),
    workHistory('run', id), articles.map(item => articleProgress(item, true)),
    source && el('section', { class: 'panel article-progress' }, sectionTitle('Verified publication', 'Drafts are private until you choose to post them separately.'),
      el('a', { class: 'text-link', href: source.article.url, target: '_blank', rel: 'noopener noreferrer' }, run.input.article.title),
      el('div', { class: 'setup-actions' }, el('a', { class: 'button secondary compact', href: '#case/' + source.id }, 'Developer work'))),
    run.status === 'accepted' && assign && el('section', { class: 'panel article-progress' },
      sectionTitle('Ready to write', 'Your acceptance saved the editorial direction. Choose the article and assign the Developer to prepare a patch.', assign)),
    runConversation(run, definition),
    !run.results?.length && el('div', { class: 'panel' }, empty('Results will appear here', run.status === 'blocked' ? 'Resolve the recorded prerequisite to continue.' : 'The work record is saved independently of this browser.')),
    boardReplies(run, ownerDecision(run) && (!answering || !rework.disabled) ? useReply(note) : undefined),
    answering && el('section', { class: 'panel workflow-review' },
      sectionTitle('Your answer is needed', rework.disabled && !state.pending.has(id)
        ? 'The rework limit has been reached. Reject this run and revise the workflow before starting again.'
        : 'Your answer returns to ' + definition.steps[run.stepIndex].name + '. Retrying uses one rework cycle. The next step waits for a new result.'),
      !rework.disabled && note, el('div', { class: 'setup-actions' }, reject, rework)),
    run.status === 'blocked' && run.results?.at(-1)?.output?.openQuestions?.some(q => q.blocking) &&
      dataNotice('This earlier run ended with open questions. Add your answers to the workflow brief before starting another run.'),
    run.status === 'waiting_review' && el('section', { class: 'panel workflow-review' },
      sectionTitle('Your review', handoff.controls ? (handoff.code ? 'This design requires code. Accept and start read-only planning, or save the design only.' : 'This is a design study. Start Developer planning only if implementation is needed.') : editorial ? 'Assign a Developer to write the post, or save this decision without starting work.' : 'Acceptance records your decision. Implementation and publication require separate approval.'),
      setupField('Start requested rework from', reworkTarget, 'The selected step and following steps run again within the rework limit.'), note,
      handoff.controls, el('div', { class: 'setup-actions' }, reject, rework, designOnly, accept, assign)),
    run.status === 'accepted' && !handoff.details && !developer && !assign && dataNotice('The preparation was accepted. No publication is performed by this workflow.'));
}
function navItem(label, symbol, view, count) {
  const current = route();
  return el('a', { class: `nav-item ${current.view === view || (view === 'work' && ['case', 'graph', 'graphs'].includes(current.view)) ? 'active' : ''}`, href: `#${view}`, 'aria-current': current.view === view ? 'page' : undefined }, icon(symbol, 20), el('span', {}, label), count ? el('span', { class: 'nav-count' }, count) : null);
}
function syncNavigation() {
  const hidden = window.matchMedia('(max-width: 740px)').matches && !document.body.classList.contains('nav-open');
  $('#sidebar').inert = hidden;
  $('#sidebar').setAttribute('aria-hidden', String(hidden));
}
function setNavigation(open) {
  document.body.classList.toggle('nav-open', open);
  $('.mobile-menu')?.setAttribute('aria-expanded', String(open));
  syncNavigation();
}
function renderChrome() {
  const current = route();
  const closeNav = button('', () => { setNavigation(false); $('.mobile-menu')?.focus(); }, 'icon-button nav-close', 'close');
  closeNav.setAttribute('aria-label', 'Close navigation');
  $('#sidebar').replaceChildren(
    closeNav,
    el('a', { href: '#portfolio', class: 'brand', 'aria-label': 'Home Lab home' }, el('img', { class: 'brand-mark', src: '/workchoir.svg', alt: '' }), el('span', {}, 'home', el('strong', {}, 'lab'), el('span', { class: 'brand-period' }, '.'))),
    el('a', { class: 'workspace-label', href: '#organization', 'aria-current': current.view === 'organization' ? 'page' : undefined }, el('span', { class: 'workspace-avatar' }, 'H'), el('div', {}, el('strong', {}, 'Organization settings'), el('span', {}, 'Connections & access')), icon('arrow', 16)),
    el('div', { class: 'nav-label' }, 'WORKSPACE'),
    el('nav', { class: 'primary-nav', 'aria-label': 'Main navigation' }, navItem('Portfolio', 'grid', 'portfolio'), navItem('Ask an Agent', 'spark', 'ask'), navItem('Needs me', 'inbox', 'inbox', state.requests?.filter(r => r.visible && r.group === 'needs-me').length), navItem('All work', 'work', 'work', activeCases().length + workflowActiveRuns().length), navItem('Review inbox', 'inbox', 'reviews', reviewCases().length + workflowReviewRuns().length), navItem('Team & tools', 'people', 'team'), navItem('Skills', 'layers', 'skills'), navItem('Workflows', 'layers', 'workflows'), navItem('Automations', 'clock', 'automations'), navItem('Workers', 'clock', 'workers'), navItem('Runtimes', 'pulse', 'runtimes'), navItem('Capabilities', 'shield', 'capabilities')),
    el('div', { class: 'sidebar-project-heading' }, el('div', { class: 'nav-label' }, 'YOUR DOMAINS'), el('span', {}, state.projects.length)),
    el('nav', { class: 'project-nav', 'aria-label': 'Domains' }, state.projects.map((p) => el('a', { href: `#domain/${encodeURIComponent(p.id)}`, class: `project-nav-item ${['domain', 'ask', 'skills', 'backlog', 'lifecycles', 'guide', 'goals'].includes(current.view) && current.id === p.id ? 'active' : ''}`, 'aria-current': ['domain', 'backlog', 'lifecycles', 'guide', 'goals'].includes(current.view) && current.id === p.id ? 'page' : undefined }, projectMark(p, true), el('span', {}, p.name), (caseList(p.id).some(needsReview) || domainRuns(p.id).some(ownerDecision)) && el('span', { class: 'project-notification', 'aria-label': 'Review waiting' })))),
    el('div', { class: 'sidebar-bottom' }, el('div', { class: 'local-indicator' }, icon('lock', 15), 'Your local workspace'), el('p', {}, 'Prepared here. Decided by you.'), el('div', { class: 'sidebar-version' }, el('span', {}, 'REFERENCE APP'), el('span', {}, 'v0.1'))),
  );
  const titles = { setup: 'Guided setup', inbox: 'Needs me', organization: 'Organization settings', team: 'Team & tools', ask: 'Ask an Agent', skills: 'Skills', automations: 'Automations', goals: 'Goals & lessons', thread: 'Work thread', workers: 'Workers', graphs: 'Work graphs', graph: 'Work graph', backlog: 'Backlog', lifecycles: 'Lifecycles', guide: 'Domain guide', portfolio: 'Portfolio', domain: projectFor(current.id)?.name || 'Domain', agents: 'Agents', workflows: 'Workflows', runtimes: 'Runtimes', run: 'Workflow run', work: 'All work', case: 'Work detail', reviews: 'Review inbox', capabilities: 'Capabilities' };
  document.title = (titles[current.view] || 'Portfolio') + ' · Home Lab';
  const mobile = button('', () => { setNavigation(!document.body.classList.contains('nav-open')); if (document.body.classList.contains('nav-open')) closeNav.focus(); }, 'icon-button mobile-menu', 'menu');
  mobile.setAttribute('aria-label', 'Toggle navigation'); mobile.setAttribute('aria-controls', 'sidebar'); mobile.setAttribute('aria-expanded', String(document.body.classList.contains('nav-open')));
  $('#topbar').replaceChildren(el('div', { class: 'breadcrumbs' }, mobile, el('span', { class: 'breadcrumb-root' }, 'Workspace'), icon('chevron', 13), el('span', {}, titles[current.view] || 'Portfolio')), el('div', { class: 'topbar-actions' }, el('span', { class: 'environment-tag' }, el('span', { class: 'connection-dot demo' }), state.mode === 'demo' ? 'DEMO WORKSPACE' : 'LOCAL WORKSPACE'), button('New work', () => openNewWork(['domain','backlog','lifecycles','guide'].includes(current.view) ? current.id : undefined), 'primary compact', 'plus')));
  syncNavigation();
}
function workRow(c) {
  const project = projectFor(c.projectId); const workflow = workflowFor(c.workflowId);
  return activityRow('case', c, el('a', { class: 'work-row', href: `#case/${encodeURIComponent(c.id)}` }, el('div', { class: 'work-row-icon' }, icon(workflow?.icon || 'code', 19)), el('div', { class: 'work-row-info' }, el('strong', {}, c.title), el('span', {}, project?.name || c.projectId, el('span', { class: 'dot-divider' }, '·'), workflow?.name || c.workflowId)), workStatus(c), el('time', { datetime: c.updatedAt, class: 'work-time' }, relativeTime(c.updatedAt)), icon('chevron', 17)));
}
function projectCard(project) {
  const cases = caseList(project.id); const reviews = cases.filter(needsReview).length + domainRuns(project.id).filter(ownerDecision).length;
  const ready = project.enabled !== false && (domainAgents(project.id).some((agent) => agent.state === 'active') || (hasPreparationRepository(project) && (project.executor === 'demo' || state.capabilities.codexAvailable)));
  return el('a', { class: 'project-card', href: `#domain/${encodeURIComponent(project.id)}` }, el('div', { class: 'project-card-top' }, projectMark(project), tag(project.archetype || 'Domain')), el('h3', {}, project.name), el('p', { class: 'project-objective' }, project.objective), el('div', { class: 'project-card-work' }, el('span', {}, icon('work', 14), `${cases.length + domainRuns(project.id).length} work items`), reviews ? el('span', { class: 'review-count' }, `${reviews} to review`) : el('span', { class: 'muted' }, ready ? 'Ready when you are' : 'Setup needed')), el('div', { class: 'project-card-bottom' }, executorBadge(project), icon('arrow', 19)));
}
function renderPortfolio() {
  const reviews = [...reviewCases(), ...workflowReviewRuns()]; const cases = caseList();
  return el('div', { class: 'page portfolio-page' }, heading('THE BIG PICTURE', 'A home for work in progress.', 'Keep your Domains moving, with a clear intention and control over the next action.', button('Create Domain', openDomainSetup, 'primary', 'plus')),
    el('div', { class: 'job-welcome' }, el('div', {}, el('strong', {}, state.mode === 'demo' ? 'Demo workspace' : state.projects.length ? 'Existing local workspace' : 'New local workspace'),
      el('p', {}, state.projects.length + ' Domains · ' + (state.requests?.[0]?.updatedAt ? 'Last work ' + relativeTime(state.requests[0].updatedAt) : 'No previous work'))),
    el('a', { class: 'button secondary compact', href: '#setup' }, 'Guided setup'),
    el('a', { class: 'button primary compact', href: '#inbox' }, 'Open decision inbox')),
    el('div', { class: 'overview-stats' },
      el('div', { class: 'stat' }, el('span', { class: 'stat-label' }, 'Domains in your orbit'), el('div', {}, el('strong', {}, String(state.projects.length).padStart(2, '0')), el('span', { class: 'stat-caption' }, 'different possibilities'))),
      el('div', { class: 'stat' }, el('span', { class: 'stat-label' }, 'Work in motion'), el('div', {}, el('strong', {}, String(activeCases().length + workflowActiveRuns().length).padStart(2, '0')), el('span', { class: 'stat-caption' }, 'Agent work and release progress'))),
      el('a', { class: 'stat stat-link', href: '#reviews' }, el('span', { class: 'stat-label' }, 'Your next decisions'), el('div', {}, el('strong', {}, String(reviews.length).padStart(2, '0')), el('span', { class: 'stat-caption' }, reviews.length ? 'ready for your review' : 'all clear for now'), icon('arrow', 20))),
    ),
    state.mode === 'demo' && el('div', { class: 'demo-banner' }, el('span', { class: 'demo-art', 'aria-hidden': 'true' }, icon('spark', 32)), el('div', {}, el('div', { class: 'eyebrow' }, 'A SMALL START, A REAL RESULT'), el('h2', {}, 'Take the workflow for a spin.'), el('p', {}, 'Prepare a sample change, inspect its diff, and review the test evidence. Deterministic output; no live model or cloud credentials.')), button('Try the demo', () => openNewWork(state.projects.find((p) => p.executor === 'demo')?.id, true), 'dark', 'arrow')),
    sectionTitle('Your Domains', 'Different ambitions. One place to move them forward.', button('Create Domain', openDomainSetup, 'secondary compact', 'plus')),
    el('div', { class: 'project-grid' }, state.projects.map(projectCard)),
    el('section', { class: 'recent-section' }, sectionTitle('Recent work', 'From an intention to something you can inspect.', cases.length ? el('a', { class: 'text-link', href: '#work' }, 'View all work', icon('arrow', 16)) : null), el('div', { class: 'panel work-list' }, cases.length ? cases.slice(0, 5).map(workRow) : empty('A fresh page.', 'Create your first work item. Your agent will prepare a result for you to review.', button('Start something', () => openNewWork(), 'secondary', 'plus')))),
  );
}
function roleCard(workflow, project) {
  const runnable = workflow.runnable && project?.enabled !== false && hasPreparationRepository(project) && (project.executor === 'demo' || workflow.id === 'development');
  const start = project && button('Start', () => openNewWork(project.id, false, workflow.id), 'quiet', 'arrow');
  if (start) { start.disabled = !runnable; start.setAttribute('aria-label', `Start ${workflow.name.toLowerCase()} work`); }
  return el('div', { class: 'role-card' }, el('span', { class: 'role-icon' }, icon(workflow.icon || 'layers', 21)), el('div', {}, el('h3', {}, workflow.role), el('p', {}, workflow.outcome)), start, !project && tag(workflow.runnable ? 'Preparation workflow' : 'Contract only', workflow.runnable ? 'green' : ''));
}
function renderProject(id) {
  const domain = projectFor(id); if (!domain) return empty('Domain not found', 'This Domain is not part of the current workspace.', button('Back to portfolio', () => navigate('portfolio')));
  const cases = caseList(id), agents = domainAgents(id), flows = domainFlows(id), runs = domainRuns(id);
  const squads = state.squads.filter((item) => item.domainId === id && item.kind !== 'development');
  const prepare = button('New preparation', () => openNewWork(id), 'secondary compact', 'plus'); prepare.disabled = !hasPreparationRepository(domain) || domain.enabled === false;
  return el('div', { class: 'page domain-page' }, el('a', { class: 'back-link', href: '#portfolio' }, '← All Domains'), heading(domain.archetype || 'DOMAIN', domain.name, domain.description, el('div', { class: 'action-group' }, button('Create Agent', () => openAgentSetup(id), 'secondary', 'people'), button('Create workflow', () => openWorkflowSetup(id), 'primary', 'plus'))),
    domainTabs(el, domain.id, 'domain'),
    el('div', { class: 'talk-start' }, icon('spark', 25), el('div', {}, el('h2', {}, 'Something feels off?'),
      el('p', {}, 'Describe the problem. Explore possible causes and review a plan before anyone gets to work.')), askLink(el, id)),
    startJob({ el, state }, domain),
    el('div', { class: 'project-intent panel' }, projectMark(domain), el('div', { class: 'intent-copy' }, el('div', { class: 'eyebrow' }, 'THE CURRENT OBJECTIVE'), el('h2', {}, domain.objective || 'Set an objective for this Domain.')), el('div', { class: 'domain-counts' }, el('span', {}, `${squads.length} Squads`), el('span', {}, `${agents.length} Agents`), el('span', {}, `${domain.resources?.length || 0} resources`))),
    squadRoutes(domain),
    el('section', { class: 'domain-section' }, sectionTitle('Squads and Agents', 'Manage assignments and permissions for this Domain.', el('div', { class: 'action-group' }, el('a', { class: 'button secondary compact', href: '#team/' + id }, 'Team & tools'), el('a', { class: 'button secondary compact', href: '#setup/' + id }, 'Guided setup'), button('Add starter team', () => openStarters(id), 'secondary compact', 'people'), button('Create Squad', () => openSquadSetup(id), 'secondary compact', 'plus'))), squads.length ? el('div', { class: 'squad-list' }, squads.map((squad) => el('div', { class: 'squad-label' }, icon('people', 17), el('strong', {}, squad.name), el('span', {}, `${agents.filter((agent) => agent.squadId === squad.id).length} Agents`)))) : el('p', { class: 'field-hint' }, 'Create a Squad before assigning an Agent.'), agents.length ? el('div', { class: 'agent-grid' }, agents.map(renderAgentCard)) : el('div', { class: 'panel' }, empty('Give the work a team.', 'Create a Squad, then configure an Agent from a reusable company role.', squads.length ? button('Create Agent', () => openAgentSetup(id), 'secondary', 'plus') : button('Create Squad', () => openSquadSetup(id), 'secondary', 'plus')))),
    el('section', { class: 'domain-section' }, sectionTitle('Reusable workflows', 'Start these sequences when needed.', button('Paste workflow', () => openWorkflowPaste(id), 'secondary compact')),
      flows.some(f => !scheduled(f)) && el('div', { class: 'workflow-grid' }, flows.filter(f => !scheduled(f)).map(workflowCard))),
    el('section', { class: 'domain-section' }, sectionTitle('Scheduled automations', 'These workflows can start while you are away.',
      button('Schedule automation', () => openWorkflowSetup(id, undefined, undefined, true), 'secondary compact')),
      flows.some(scheduled) && el('div', { class: 'workflow-grid' }, flows.filter(scheduled).map(workflowCard))),
    (runs.length > 0 || domainRuns(id, true).length > 0) && el('section', { class: 'domain-section' },
      sectionTitle('Workflow work', 'Results, blockers and recommendations stay with this Domain.', domainRuns(id, true).length > 0 && viewArchive(id)),
      runs.length > 0 && el('div', { class: 'panel' }, runs.map(workflowRunRow))),
    (state.recommendations || []).some((item) => item.domainId === id) && el('section', { class: 'domain-section' }, sectionTitle('Recommendations', 'Recorded proposals with their source evidence.'), el('div', { class: 'recommendation-grid' }, state.recommendations.filter((item) => item.domainId === id).map((item) => el('article', { class: 'panel result-panel' }, el('h3', {}, item.title || 'Research recommendation'), renderResultContent(item))))),
    el('section', { class: 'domain-section' }, sectionTitle('Prepared repository work', 'Existing review, local application and release records are preserved.', el('div', { class: 'action-group' }, caseList(id, true).length > 0 && viewArchive(id), prepare)), el('div', { class: 'panel' }, cases.length ? cases.map(workRow) : empty(caseList(id, true).length ? 'All repository work archived' : 'No repository preparation yet', hasPreparationRepository(domain) ? 'Prepare an isolated change and review the exact result.' : 'This Domain has no repository binding. Its Agents and research workflows can still be configured.'))),
    hasPreparationRepository(domain) && el('section', { class: 'domain-section' }, sectionTitle('Preparation workflows', 'Existing bounded preparation adapters.'), el('div', { class: 'role-grid' }, state.workflows.filter((workflow) => domain.executor === 'demo' || workflow.id === 'development').map((workflow) => roleCard(workflow, domain)))),
    el('section', { class: 'domain-section' }, sectionTitle('Bound resources', 'Resources are configured privately and granted explicitly to each Agent.'), el('div', { class: 'resource-list panel' }, domain.resources?.length ? domain.resources.map((resource) => el('div', { class: 'resource-row' }, icon(resource.kind === 'repository' ? 'github' : 'file', 18), el('div', {}, el('strong', {}, resource.name || resource.id), el('p', {}, labelFor(resource.kind))), tag(resource.enabled === false ? 'Disabled' : 'Configured'))) : el('p', { class: 'panel-empty' }, 'No resources are bound to this Domain yet.'))));
}
function renderWork(grouped = false) {
  const switchView = el('a', { class: 'button secondary', href: grouped ? '#work' : '#graphs' },
    icon(grouped ? 'layers' : 'graph', 16), grouped ? 'All records' : 'Work graphs');
  const node = el('div', { class: 'page' }, heading('THE WORKBENCH', grouped ? 'Work graphs' : 'All work',
    grouped ? 'Each row groups a workflow with its workers, retries and decisions.'
      : 'A record of what is being prepared, what needs a decision, and what you have reviewed.', switchView));
  node.append(el('a', { class: 'text-link', href: '#inbox' }, 'Needs me · Decisions and next checks across Domains →'));
  const list = el('div', { class: 'panel work-list' });
  const select = el('select', { class: 'filter-select', 'aria-label': 'Filter work by Domain' }, el('option', { value: '' }, 'All Domains'), state.projects.map((p) => el('option', { value: p.id }, p.name)));
  select.value = state.workFilter.project;
  const filter = el('div', { class: 'segmented-control', role: 'group', 'aria-label': 'Filter work by status' });
  const archived = !grouped && route().id === 'archived';
  let selected = archived ? 'archived' : state.workFilter.status;
  const update = () => {
    state.workFilter = { project: select.value, status: archived ? 'all' : selected };
    const rows = grouped ? graphRows({ state, el, icon }, select.value, selected) : records();
    list.replaceChildren(...(rows.length ? rows : selected === 'archived' ? [empty('No archived activity', 'Archive a run or Case to find it here.')] : [empty('No work in this view', 'A new objective is a good place to start.', button('New work', () => openNewWork(select.value || undefined), 'secondary', 'plus'))]));
    [...filter.children].forEach((b) => { b.classList.toggle('active', b.dataset.filter === selected); b.setAttribute('aria-pressed', String(b.dataset.filter === selected)); });
  };
  function records() {
    if (archived) return [
      ...domainRuns(select.value, true).map(workflowRunRow), ...caseList(select.value, true).map(workRow)
    ];
    const workflowItems = domainRuns(select.value).filter((run) => selected === 'all' || (selected === 'active' ? ['queued', 'running'].includes(run.status) : selected === 'review' ? ownerDecision(run) : selected === 'attention' ? ['waiting_answer', 'blocked', 'failed', 'reconciliation_required'].includes(run.status) : ['accepted', 'rejected', 'no_change', 'canceled', 'expired'].includes(run.status)));
    const items = caseList(select.value).filter((c) => selected === 'all' || (selected === 'active' ? workInProgress(c) : selected === 'review' ? needsReview(c) : selected === 'attention' ? needsAttention(c) : !needsAttention(c) && !workInProgress(c) && !needsReview(c)));
    return [...workflowItems.map(workflowRunRow), ...items.map(workRow)];
  }
  for (const [value, label] of [['all', 'All work'], ['active', 'In progress'], ['review', 'To review'], ['attention', 'Needs attention'], ['finished', 'Finished'], ['archived', 'Archived']]) filter.append(el('button', { type: 'button', 'data-filter': value, onclick: () => {
    if (value === 'archived') return navigate('work', 'archived');
    if (archived) { state.workFilter.status = value; navigate('work'); return; }
    selected = value;
    update();
  } }, label));
  select.addEventListener('change', update); update();
  node.append(el('div', { class: 'work-toolbar' }, filter, select));
  if (archived) node.append(sectionTitle('Archived activity', 'Restore a record to show it in work lists again. Its history and linked work stay available.'));
  node.append(list);
  return node;
}
function renderReviews() {
  const cases = reviewCases();
  const count = cases.length + workflowReviewRuns().length;
  const archived = state.cases.some(c => c.archive?.archived && needsReview(c)) ||
    state.workflowRuns.some(run => run.archive?.archived && ownerDecision(run));
  return el('div', { class: 'page' }, heading('THE HUMAN HANDOFF', 'Your judgment belongs here.', 'Inspect the evidence, understand the impact, and decide what happens next.'),
    el('div', { class: 'review-explainer' }, icon('shield', 23), el('div', {}, el('strong', {}, 'Review what happens next.'), el('p', {}, 'Approve a design to begin implementation, answer a question to retry its step, or review an exact patch. Opening a PR and publishing require separate decisions.'))),
    sectionTitle('Waiting for review', `${count} pending decision${count === 1 ? '' : 's'}`, archived && viewArchive()),
    workflowReviewRuns().length > 0 && el('div', { class: 'panel workflow-review-list' }, workflowReviewRuns().map(workflowRunRow)),
    cases.length ? el('div', { class: 'review-grid' }, cases.map((c) => el('a', { class: 'review-card panel', href: `#case/${encodeURIComponent(c.id)}` }, el('div', { class: 'review-card-top' }, projectMark(projectFor(c.projectId), true), el('span', {}, projectFor(c.projectId)?.name || c.projectId), statusBadge(c.status)), el('h2', {}, c.title), el('p', {}, c.question || c.summary || c.objective), el('div', { class: 'review-card-footer' }, el('span', {}, `Revision ${c.revision} · ${relativeTime(c.updatedAt)}`), el('span', { class: 'text-link' }, c.question ? 'Open question' : 'Open review', icon('arrow', 17)))))) : workflowReviewRuns().length ? null : el('div', { class: 'panel' }, empty('A clear inbox.', 'Prepared work will arrive here with a diff and validation evidence. You’ll decide when it is ready.', button('Explore your Domains', () => navigate('portfolio'), 'secondary', 'arrow'))),
  );
}
function renderCapabilities() {
  return el('div', { class: 'page' }, heading('THE CAPABILITY LIBRARY', 'Small roles. Clear boundaries.', 'Choose how an agent can help your Domains, and see where product-specific authority begins.'),
    sectionTitle('Domain work', 'Roles that prepare artifacts in an isolated workspace. Every result returns for review.'), el('div', { class: 'role-grid capability-roles' }, state.workflows.map((w) => roleCard(w))),
    el('div', { class: 'executor-panel panel' }, el('div', {}, el('h3', {}, 'Two ways to prepare work'), el('p', {}, 'Each Domain selects its executor through local configuration.')), el('div', {}, executorBadge({ executor: 'demo' }, true), el('p', {}, 'Fixed sample output with a real diff and deterministic tests. No live model.')), el('div', {}, executorBadge({ executor: 'codex' }, true), el('p', {}, `${state.capabilities.codexAvailable ? 'CLI detected.' : 'CLI not available.'} Requires local authentication and a configured repository.`))),
    el('section', { class: 'product-section' }, sectionTitle('Inside the products', 'Separate product capabilities. These are contract examples, not runnable tools.', tag('CONTRACT ONLY')), el('div', { class: 'product-grid' }, state.productExamples.map((p) => el('article', { class: 'product-capability panel' }, el('div', { class: 'eyebrow' }, p.archetype), el('h3', {}, p.name), el('code', {}, p.id), el('p', {}, p.boundary), el('div', { class: 'product-boundary' }, icon('lock', 14), 'Application-owned authority')))), el('p', { class: 'scope-footnote' }, icon('shield', 16), 'A portfolio view does not grant access to household, traveler, or learner data. Product execution has its own identity, resources, and permissions.')),
    state.limitations.length > 0 && el('details', { class: 'limitations panel' }, el('summary', {}, 'About this local reference application'), el('ul', {}, state.limitations.map((item) => el('li', {}, typeof item === 'string' ? item : item.message || JSON.stringify(item))))),
  );
}
const sourceLabel = info => info.origin === 'github' ? 'GitHub main' : 'Local HEAD';
const shortCommit = sha => el('code', { title: sha }, sha.slice(0, 8));
const getSource = data => api('/api/development/preflight', { method: 'POST', body: JSON.stringify(data) });
const missingModules = info => info.dependencies?.filter(item => !item.available) || [];

function sourceSummary(info, previous) {
  const differs = previous && previous !== info.base;
  const missing = missingModules(info);
  const localDiffers = info.local !== info.base;
  return el('div', { class: 'source-summary' + (differs || missing.length ? ' needs-check' : '') },
    el('div', { class: 'source-heading' }, icon(missing.length ? 'shield' : 'code', 17),
      el('strong', {}, sourceLabel(info)), shortCommit(info.base),
      differs && el('span', {}, 'Previously ', shortCommit(previous))),
    localDiffers && el('p', {}, 'Your checkout is at ', shortCommit(info.local), '. Preparation uses GitHub main in a separate copy. Local-only commits stay on your machine.'),
    info.dirty && el('p', {}, 'Local edits detected. Uncommitted files are excluded.'),
    info.dependencies === null && el('p', {}, 'Pinned dependencies will be checked after fetching the commit, before the Agent runs.'),
    info.dependencies?.length > 0 && el('p', {}, missing.length ? 'Set up these trusted submodules at the listed revisions, then check again.' : 'Pinned dependencies available locally.'),
    info.dependencies?.map(item => el('div', { class: 'module-pin' }, icon(item.available ? 'check' : 'clock', 14), item.path, shortCommit(item.pin))));
}

function currentPlan(c) {
  // A null detail result rules out a stale revision target in the workspace list.
  if (Object.hasOwn(c, 'revisionPlan')) return c.revisionPlan;
  return c.deliveryPart && state.cases.find(item =>
    item.id === c.deliveryPart.parentId && item.revisionTarget?.changeId === c.id && item.revisionTarget.changeRevision === c.revision);
}

function developerControls(prior) {
  const catalog = state.capabilities.developerModels || [];
  const model = el('select', {}, el('option', { value: '' }, 'Codex default'),
    catalog.map(entry => el('option', { value: entry.model }, entry.model)));
  const effort = el('select');
  const help = el('p', { class: 'field-hint' });
  const box = el('div', {}, el('div', { class: 'form-row' }, setupField('Developer model', model),
    setupField('Reasoning effort', effort)), help);
  function update() {
    const chosen = catalog.find(entry => entry.model === model.value);
    effort.replaceChildren(el('option', { value: '' }, 'Model default'),
      ...(chosen?.efforts || []).map(value => el('option', { value }, value)));
    effort.disabled = !chosen?.efforts.length;
    help.textContent = !catalog.length ? 'No model catalog found. Refresh the host Codex catalog and restart Home Lab to choose a model.'
      : chosen ? 'Applies to this preparation and its Developer steps. More reasoning can use more time and quota.'
        : 'Choose a model to set reasoning. Codex defaults can vary between sessions.';
  }
  model.addEventListener('change', update);
  if (prior && catalog.some(item => item.model === prior.model)) model.value = prior.model;
  update();
  if (prior?.reasoningEffort && Array.from(effort.options).some(option => option.value === prior.reasoningEffort)) {
    effort.value = prior.reasoningEffort;
  }
  return { box, value: () => model.value ? { model: model.value, ...(effort.value && { reasoningEffort: effort.value }) } : null };
}

function developerLabel(c) {
  if (c.preparationMode === 'reapply') return 'Patch reapplication · No model';
  return c.developerModel ? 'Requested Codex model · ' + c.developerModel.model + ' · Reasoning ' +
    (c.developerModel.reasoningEffort || 'default') : 'Codex · CLI defaults';
}

function continuationDialog(c, plan, revise = false, reply = '') {
  const answering = c.status === 'waiting_answer' && c.question;
  const settings = developerControls(c.developerModel || plan?.developerModel);
  const { dialog, content } = setupShell(revise ? 'Revise whole plan' : answering ? 'Answer Developer' : 'Continue Developer work',
    plan ? plan.title + ' · Change ' + (c.deliveryPart.index + 1) + ' of ' + c.deliveryPart.total + ' · ' + c.deliveryPart.change.title
      : 'Keep the original brief, issue and attached files. Each attempt has its own evidence, review and release decision.');
  const note = el('textarea', { id: 'continue-note', rows: 5, maxlength: 2000, placeholder: 'What should the Agent change or check this time?' });
  if (answering) note.placeholder = 'Give your decision or explain what should change.';
  else note.value = state.reviewNotes.get(c.id) || c.decision?.note || c.feedback || plan?.feedback || '';
  if (reply) note.value = reply.slice(0, note.maxLength);
  let explicit = revise;
  let selected = revise ? 'revise' : '';
  let sending = false;
  const load = async () => {
    content.replaceChildren(el('p', { role: 'status' }, 'Checking the latest revision…'));
    let info;
    try { info = await getSource({ caseId: c.id }); }
    catch (error) { content.replaceChildren(errorPanel(error, load)); return; }
    if (!content.isConnected || !dialog.open) return;
    const canApply = c.recoveryOptions.includes('reapply') && info.base !== c.baseCommit;
    const mode = el('select', { id: 'continue-mode' },
      canApply && el('option', { value: 'reapply' }, 'Reapply patch without a model'),
      el('option', { value: 'prepare' }, c.deliveryPart ? 'Retry this change within approved files' : 'Prepare again from the brief'),
      plan && el('option', { value: 'revise' }, 'Revise whole plan'));
    if (selected && (selected !== 'reapply' || canApply)) mode.value = selected;
    const hint = el('p', { class: 'field-hint' });
    const detail = el('p', { class: 'field-hint' });
    const impact = el('div', { role: 'status' });
    const label = el('label', { for: note.id });
    const noteField = el('div', { class: 'form-field' }, label, note);
    const errorBox = el('div', { role: 'alert' });
    const submit = button('Create new attempt', async () => {
      if (submit.disabled || sending) return;
      const replan = mode.value === 'revise';
      sending = true;
      sync();
      dialog.setAttribute('aria-busy', 'true');
      try {
        const path = replan ? plan.id + '/plan' : c.id + '/continue';
        const payload = replan
          ? { revise: plan.revisionTarget, expectedRevision: plan.revision, expectedBase: info.base, note: note.value.trim() }
          : { mode: mode.value, expectedRevision: c.revision, expectedBase: info.base,
            actionDigest: c.evidence?.digest, note: mode.value === 'prepare' ? note.value : '' };
        if (mode.value !== 'reapply' && c.executor === 'codex') payload.developerModel = settings.value();
        const result = await api('/api/cases/' + path, { method: 'POST', body: JSON.stringify(payload) });
        dialog.close();
        navigate('case', result.case.id);
        await reloadWorkspace();
        toast(replan ? 'Research started. Review the revised design before implementation.' : 'Opened a linked attempt. Review the new evidence before release.');
      } catch (error) {
        errorBox.replaceChildren(errorPanel(error, load));
      } finally {
        sending = false;
        dialog.removeAttribute('aria-busy');
        sync();
      }
    }, 'primary');
    const again = button('Check again', load, 'secondary');
    function sync() {
      const reason = plan && planImpact(c, note.value);
      if (plan && !explicit) mode.value = reason ? 'revise' : 'prepare';
      selected = mode.value;
      const transfer = selected === 'reapply';
      const replan = selected === 'revise';
      mode.disabled = note.disabled = again.disabled = sending;
      noteField.hidden = transfer;
      settings.box.hidden = transfer || c.executor !== 'codex';
      label.textContent = replan ? 'Direction for the plan' : answering ? 'Your answer' : 'Instructions for this attempt';
      const checking = c.deliveryPart && selected === 'prepare' && note.value.trim();
      const advice = reason && !transfer ? reason + ' Rerun research and design, then review the new plan before implementation.' : '';
      if (impact.textContent !== advice) impact.replaceChildren(...(advice ? [el('p', { class: 'inline-note' }, advice)] : []));
      detail.textContent = transfer ? 'Try the previous patch on the current revision. Overlapping edits stop the attempt. Repeat any build and behavior checks.'
        : replan ? 'Your direction takes priority over conflicting parts of the original brief. Two read-only sessions use the attached files and current main to research and design a replacement.'
        : c.deliveryPart ? 'The approved architecture and file list stay fixed.' + (plan ? ' Choose Revise whole plan for a different approach.' : '')
        : 'Run the configured Agent in a fresh checkout. The previous patch is kept in history. Live preparation uses provider quota.';
      hint.textContent = replan ? 'Starting research retires the old plan and its open change. Your history and merged work stay intact. Implementation waits for new approval. Both sessions use provider quota.'
        : answering ? 'A read-only session checks your answer against the plan. If it fits, a fresh worker retries this change. Both use provider quota. Patch acceptance and release need separate decisions.'
        : checking ? 'One read-only session checks your direction first. If it fits, a second session prepares this change. If it changes an earlier decision, work stops for you to revise the plan. Both sessions use provider quota.'
        : 'The current attempt becomes read-only. This action never pushes, opens a PR or approves a merge.';
      submit.textContent = replan ? 'Start research and design' : answering ? 'Answer and retry change' : checking ? 'Check scope and retry' : c.deliveryPart && !transfer ? 'Retry this change' : 'Create new attempt';
      submit.disabled = sending || !selected || ((replan || answering) && !note.value.trim()) ||
        (!transfer && (missingModules(info).length > 0 || (state.mode !== 'demo' && !state.capabilities.codexAvailable)));
    }
    mode.addEventListener('change', () => { explicit = true; sync(); });
    note.oninput = sync;
    content.replaceChildren(...(answering ? [el('div', { class: 'result-text' }, c.question)] : []), sourceSummary(info, c.baseCommit),
      !revise && el('div', { class: 'form-field' }, el('label', { for: mode.id }, plan ? 'Scope' : 'Preparation method'), mode), detail,
      noteField, impact, settings.box, hint, errorBox, el('div', { class: 'continuation-actions' }, again, submit));
    sync();
  };
  load();
}

function retryPublication(c) {
  const r = c.release;
  const { dialog, content } = setupShell('Retry publication',
    r.repository + ' → ' + r.baseBranch + ' · Approved commit ' + r.commitSha.slice(0, 8));
  const scope = { actionDigest: r.actionDigest, commitSha: r.commitSha };
  const check = async () => {
    content.replaceChildren(el('p', { role: 'status' }, 'Checking the saved commit, permissions, branch and pull requests on GitHub…'));
    let result;
    try {
      result = await api('/api/cases/' + c.id + '/release/check-retry', {
        method: 'POST', body: JSON.stringify({ ...scope, expectedRevision: c.revision })
      });
    } catch (error) {
      if (!content.isConnected || !dialog.open) return;
      content.replaceChildren(errorPanel(error), el('p', {}, 'The approved commit is still saved. Nothing was published by this check.'),
        button('Check permissions again', check, 'secondary', 'refresh'));
      return;
    }
    if (!content.isConnected || !dialog.open) return;
    const { mode, number, workflowScope, workflowChanges } = result.inspection;
    const kind = r.draft ? 'draft PR' : 'PR';
    const action = mode === 'link' ? 'Link PR #' + number : mode === 'create' ? 'Open ' + kind : 'Push and open ' + kind;
    const confirm = button(action, () => {
      if (confirm.disabled) return;
      confirm.disabled = true;
      dialog.close();
      submitRelease(c, 'retry', { ...scope, mode, number });
    }, 'primary', 'github');
    content.replaceChildren(
      el('strong', {}, mode === 'link' ? 'Matching pull request found' : mode === 'create' ? 'Approved commit already on GitHub' : 'Ready to retry'),
      el('p', {}, mode === 'link' ? 'WorkChoir will track the existing pull request. No new branch or PR will be created.'
        : mode === 'create' ? 'The branch already points to this commit. Only the missing ' + kind + ' will be opened.'
        : 'No branch or pull request was found. WorkChoir will push the saved commit and open a ' + kind + ' without running the Developer again.'),
      el('div', { class: 'scope-paths' }, el('code', {}, r.branch)),
      el('p', {}, 'Verified the approved patch and the base commit ', shortCommit(r.baseCommit), '.',
        workflowChanges && (workflowScope ? ' GitHub Actions workflow permission confirmed.' : ' GitHub did not report OAuth scopes. Workflow access may still be required.')),
      el('p', { class: 'inline-note' }, r.autoMerge ? 'Automatic merge remains authorized when CI and GitHub requirements pass.' : 'Automatic merge is off. You control the merge on GitHub.'),
      el('div', { class: 'continuation-actions' }, button('Cancel', () => dialog.close()), confirm));
  };
  check();
}

function publicationRecovery(c) {
  const retry = button('Retry publication', () => retryPublication(c), 'primary compact', 'refresh');
  retry.disabled = state.pending.has(c.id) || state.releaseUnknown.has(c.id) || Boolean(state.connection);
  return el('section', { class: 'panel attempt-panel attention' },
    el('div', { class: 'attempt-title' }, el('h3', {}, 'Commit saved · Publication stopped'), retry),
    el('p', {}, 'Change ', shortCommit(c.release.commitSha), ' is safe locally. Retry checks GitHub first. You confirm before anything is published.'),
    c.release.failureCode === 'release_workflow_permission' && el('p', {}, c.release.reason));
}

// Copy a board reply into the field the owner is about to submit. Keep what
// they already typed and send nothing.
function useReply(field) {
  return text => {
    const current = field.value.trim();
    field.value = (current ? current + '\n\n' + text : text).slice(0, field.maxLength > 0 ? field.maxLength : undefined);
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.scrollIntoView({ block: 'center' });
    field.focus();
  };
}
const boardReplies = (record, use) => repliesPanel(record, { el, button }, use);
function caseReplies(c) {
  if (c.continuedBy) return boardReplies(c);
  if (c.question && currentPlan(c)) return boardReplies(c, text => continuationDialog(c, currentPlan(c), false, text));
  return boardReplies(c, c.status === 'review_ready' ? text => useReply($('#review-note'))(text) : undefined);
}

function questionPanel(c) {
  const plan = currentPlan(c);
  const answer = button('Answer Developer', () => continuationDialog(c, plan), 'primary compact', 'people');
  answer.disabled = !plan || Boolean(state.connection);
  return el('section', { class: 'panel attempt-panel attention', 'aria-label': 'Developer question' },
    el('div', { class: 'attempt-title' }, el('h3', {}, 'The Developer needs your answer')),
    el('p', { class: 'result-text' }, c.question),
    el('div', { class: 'continuation-actions' }, answer, plan && button('Revise whole plan', () => continuationDialog(c, plan, true), 'secondary compact', 'design')),
    el('p', { class: 'field-hint' }, plan ? 'The change stays paused until you respond. Answer within the approved scope or revise the plan to change it.' : 'Refresh the plan to check which change is current.'));
}

function nextStep(c) {
  const release = c.release;
  const current = c.recoveryOptions?.length;
  const link = (id, label) => el('a', { class: 'continuation-link', href: '#case/' + id }, label, icon('arrow', 15));
  const failed = c.evidence?.checks?.find(check => check.independent && check.status === 'fail');
  const issue = release?.state === 'blocked' && !release.pr;
  if (!c.workflowRunId && !c.continuedBy && !current && !c.recoveryOf && !c.criteria && !c.baseCommit) return null;
  let title = 'Preparation details';
  if (c.continuedBy) title = 'Continued in another attempt';
  else if (issue) title = current ? 'Release stopped before push' : 'Check GitHub before proceeding';
  else if (failed || c.status === 'rework') title = 'Changes needed';
  else if (c.status === 'failed') title = 'Preparation stopped';
  else if (c.status === 'accepted' && !release) title = 'Patch accepted';
  else if (c.status === 'review_ready') title = 'Check the prepared result';
  const actions = el('div', { class: 'continuation-actions' });
  const result = el('div', { 'aria-live': 'polite' });
  const plan = currentPlan(c);
  const previous = c.recoveryOf && state.cases.find(item => item.id === c.recoveryOf);
  const impact = plan && planImpact(c, c.decision?.note || c.feedback);
  if (impact) title = 'Revisit the plan';
  const recheck = c.canRecheck && plan;
  if (recheck) {
    title = 'Worker finished · Patch too large to review';
    const retry = button('Recheck saved work', async () => {
      if (retry.disabled) return;
      retry.disabled = true;
      result.textContent = 'Checking the original files, attachments and approved scope…';
      try {
        await workspaceAction('/api/cases/' + c.id + '/recheck', { expectedRevision: c.revision }, 'Saved work rechecked. Inspect the patch and checks before deciding.');
      } catch (error) {
        result.replaceChildren(errorPanel(error));
        retry.disabled = false;
      }
    }, 'primary compact', 'refresh');
    retry.disabled = Boolean(state.connection);
    actions.append(retry);
  }
  const watch = !release && !failed && c.workflowId === 'development' && c.baseCommit &&
    !state.pending.has(c.id) && ['accepted', 'review_ready'].includes(c.status);
  if ((current || watch) && !c.continuedBy) {
    const resume = button(issue && release.observedBase ? 'Refresh against main' : 'Continue work', () => continuationDialog(c, plan),
      (issue || failed || c.status === 'rework' ? 'primary' : 'secondary') + ' compact', 'refresh');
    const check = button('Check source', checkSource, 'secondary compact');
    async function checkSource() {
      if (check.disabled || !result.isConnected) return;
      const page = result.closest('.detail-page');
      const controls = page.querySelectorAll('[data-current-source]');
      for (const action of controls) action.disabled = true;
      check.disabled = true;
      try {
        const info = await getSource({ caseId: c.id });
        const changed = c.baseCommit && info.base !== c.baseCommit;
        if (!result.isConnected) return;
        for (const action of controls) {
          const wrongCheckout = action.dataset.localApply && info.local !== c.baseCommit;
          action.disabled = Boolean(changed || wrongCheckout || action.dataset.currentSource === 'disabled');
        }
        if (watch) page.querySelector('.attempt-panel')?.classList.toggle('attention', Boolean(changed));
        if (changed) {
          resume.textContent = info.origin === 'github' ? 'Refresh against main' : 'Refresh against HEAD';
          const advice = current
            ? 'Use ' + resume.textContent + ' to prepare a new attempt. The original patch stays here for comparison.'
            : 'Return to the originating workflow to prepare a new change.';
          result.replaceChildren(dataNotice(sourceLabel(info) + ' moved from ' + c.baseCommit.slice(0, 8) + ' to ' +
            info.base.slice(0, 8) + '. This patch needs a fresh review. ' + advice), sourceSummary(info, c.baseCommit));
        } else {
          if (!issue) resume.textContent = 'Continue work';
          result.replaceChildren(sourceSummary(info, c.baseCommit));
          if (info.local !== info.base && page.querySelector('[data-local-apply]')) {
            result.append(dataNotice('Local application requires your checkout to match the reviewed base. You can still open a PR on GitHub.'));
          }
        }
      } catch (error) { result.replaceChildren(errorPanel(error)); }
      finally { check.disabled = false; }
    }
    if (current) actions.append(resume);
    if (current && plan) actions.append(button('Revise whole plan', () => continuationDialog(c, plan, true), 'secondary compact', 'design'));
    actions.append(check);
    if (watch) {
      if (c.sourceSnapshot?.origin === 'github') check.dataset.watchSource = 'true';
      queueMicrotask(checkSource);
    }
  }
  return el('section', { class: 'panel attempt-panel' + (!c.continuedBy && (issue || failed || c.error) ? ' attention' : '') },
    el('div', { class: 'attempt-title' }, el('h3', {}, title), c.baseCommit && el('span', {}, 'Base ', shortCommit(c.baseCommit)), release?.observedBase && el('span', {}, 'GitHub main ', shortCommit(release.observedBase))),
    recheck && el('p', {}, 'The patch reached the review limit. Recheck the same work without starting a worker. If a new ignored .build/ folder is outside the plan, Home Lab keeps it in the original checkout and reviews a separate copy. If the patch is still too large, split this change with Revise whole plan.'),
    c.evidence?.retainedOutput && el('details', {}, el('summary', {}, 'Kept ' + c.evidence.retainedOutput.files + ' build files outside the patch'), el('code', {}, c.evidence.retainedOutput.path)),
    c.continuedBy ? link(c.continuedBy, state.cases.some(item => item.id === c.continuedBy && item.revisesChange === c.id) ? 'Open revised plan' : 'Open the next attempt') :
      issue && current ? el('p', {}, 'The original authorization is closed. No PR was opened. Prepare a new attempt on the current revision and review it separately.') :
        failed ? el('p', {}, failed.detail) :
          !impact && !c.workflowRunId && c.status === 'rework' && el('p', {}, 'Your feedback is saved. Continue work to run another preparation.'),
    c.expectedOutcome && el('p', {}, el('strong', {}, labelFor(c.expectedOutcome)), c.criteria && ' · ' + c.criteria),
    impact ? el('p', { class: 'inline-note' }, impact, ' Rerun research and design, then review the new plan before implementation.')
      : c.deliveryPart && current && el('p', {}, 'A retry keeps the approved architecture and files.', plan && ' For a new framework or a wider scope, revise the whole plan.'),
    previous?.question && el('details', {}, el('summary', {}, 'Previous Developer question'), el('p', {}, previous.question)),
    c.feedback && el('p', {}, previous?.question ? 'Your answer · ' : 'Owner feedback · ', c.feedback),
    c.recoveryOf && link(c.recoveryOf, 'Previous attempt'),
    c.workflowRunId && el('a', { class: 'continuation-link', href: '#run/' + encodeURIComponent(c.workflowRunId) }, 'Open originating workflow'),
    c.sourceSnapshot && c.sourceSnapshot.local !== c.baseCommit && el('p', {}, 'Prepared from GitHub main. Your local checkout was at ', shortCommit(c.sourceSnapshot.local), '.'),
    actions, result);
}

function renderStages(c) {
  const stages = workflowFor(c.workflowId)?.stages || ['Intake', 'Prepare', 'Validate', 'Review'];
  const index = ['review_ready', 'accepted', 'rework'].includes(c.status) ? stages.length - 1 : Number.isInteger(c.stage) ? Math.min(stages.length - 1, Math.max(0, c.stage)) : c.status === 'queued' ? 0 : ['preparing', 'running'].includes(c.status) ? 1 : c.status === 'validating' ? 2 : 0;
  if (c.workflowId === 'development' && selectedRepository(c)?.release?.enabled) {
    const release = c.release;
    const steps = ['Brief', 'Prepare', 'Validate', 'Review', 'Pull request', 'Checks', 'Merge'];
    const step = c.status !== 'accepted' ? Math.min(index, 3) : !release?.pr ? 4 : release.state === 'merged' ? 7 :
      ['ready', 'merging'].includes(release.state) ? 6 : 5;
    return el('ol', { class: 'delivery-steps', 'aria-label': 'Work through release' }, steps.map((name, i) => {
      const current = i === step;
      return el('li', { class: i < step ? 'done' : current ? (needsAttention(c) ? 'attention' : 'active') : '',
        'aria-current': current ? 'step' : undefined }, el('span', {}, i < step ? icon('check', 14) : i + 1), name);
    }));
  }
  return el('ol', { class: 'stage-track', 'aria-label': 'Preparation stages' }, stages.map((s, i) => el('li', { class: i < index ? 'complete' : i === index ? 'current' : '', 'aria-current': i === index ? 'step' : undefined }, el('span', { class: 'stage-number' }, i < index ? icon('check', 14) : i + 1), el('span', {}, s))));
}
function renderChecks(evidence) {
  const checks = evidence?.checks || [];
  return el('section', { class: 'panel evidence-panel' }, sectionTitle('Validation evidence', 'Independent checks are distinguished from executor-reported results.'), checks.length ? el('div', { class: 'checks-list' }, checks.map((c) => el('div', { class: 'check-row' }, el('span', { class: `check-icon ${['passed', 'pass', 'success', 'ok'].includes(c.status) ? 'pass' : ['failed', 'fail', 'error'].includes(c.status) ? 'fail' : ''}` }, icon(['passed', 'pass', 'success', 'ok'].includes(c.status) ? 'check' : ['failed', 'fail', 'error'].includes(c.status) ? 'close' : 'clock', 16)), el('div', {}, el('div', { class: 'check-title' }, el('strong', {}, c.name), tag(c.independent ? 'Independent' : 'Executor reported', c.independent ? 'green' : '')), el('p', {}, c.detail || c.status)), el('span', { class: 'check-result' }, c.status)))) : el('p', { class: 'panel-empty' }, 'No validation evidence has been recorded yet.'));
}
function renderDiff(c) {
  const evidence = c.evidence || {};
  const download = button('Download patch', () => downloadPatch(c), 'secondary compact', 'download');
  download.disabled = !evidence.diff;
  const files = evidence.files || [];
  return el('section', { class: 'panel diff-panel' }, sectionTitle('The prepared change', `${files.length} ${files.length === 1 ? 'file' : 'files'} · Compared with the captured base revision`, download),
    files.length > 0 && el('div', { class: 'changed-files' }, files.map((f) => el('span', {}, icon('file', 14), typeof f === 'string' ? f : f.path || f.name || 'Changed file'))),
    evidence.diff ? el('pre', { class: 'diff', tabindex: '0', 'aria-label': 'Prepared patch' }, el('code', {}, evidence.diff.split('\n').map((line) => el('span', { class: `diff-line ${line.startsWith('+++') || line.startsWith('---') ? 'diff-file' : line.startsWith('+') ? 'diff-add' : line.startsWith('-') ? 'diff-remove' : line.startsWith('@@') ? 'diff-hunk' : line.startsWith('diff ') || line.startsWith('index ') ? 'diff-meta' : ''}` }, line || ' ', '\n')))) : el('div', { class: 'panel-empty' }, ACTIVE.has(c.status) ? 'The diff will appear after preparation and validation.' : 'No patch was recorded for this work item.'),
    evidence.baseCommit && el('div', { class: 'diff-base' }, 'BASE REVISION ', el('code', {}, evidence.baseCommit)),
  );
}
function renderContext(c) {
  const bundle = c.contextBundle;
  if (!bundle?.files?.length) return null;
  return el('section', { class: 'panel context-panel', 'aria-label': 'Attached context' },
    sectionTitle('Attached context', `${bundle.files.length} ${bundle.files.length === 1 ? 'file' : 'files'} · ${formatBytes(bundle.totalBytes)} · Captured with this work`),
    el('p', { class: 'context-explainer' }, c.executor === 'demo' ? 'These original files are kept with the work. The fixed demonstration does not interpret their contents.' : 'Original files supplied to the agent as reference material. Reading documents, images and other formats depends on the executor’s available tools.'),
    el('ul', { class: 'context-files' }, bundle.files.map((file, index) => {
      const download = button('Download', async () => {
        download.disabled = true;
        try { await downloadContext(c, file, index); }
        finally { download.disabled = false; }
      }, 'quiet compact', 'download');
      download.setAttribute('aria-label', `Download ${file.path}`);
      return el('li', { class: 'context-file' }, icon('file', 17), el('div', { class: 'context-file-info' }, el('span', { class: 'context-file-path' }, file.path), el('span', { class: 'context-file-size' }, formatBytes(file.size))), download);
    })),
    el('details', { class: 'context-receipt' }, el('summary', {}, 'Context fingerprint'), el('code', {}, bundle.digest)),
  );
}
function renderApplication(c) {
  if (c.workflowId !== 'development' || c.status !== 'accepted') return null;
  const application = c.application;
  if (!application && c.release?.state === 'merged') return null;
  const box = el('div', { class: 'application-decision', 'aria-label': 'Local patch application' });
  if (application?.state === 'applied') {
    box.append(el('div', { class: 'eyebrow' }, 'LOCAL APPLICATION RECEIPT'), el('h3', {}, 'Patch applied to repository.'), el('p', {}, 'The reviewed files were written as uncommitted local changes. No commit, push, merge, or deployment was performed.'));
    if (application.appliedAt) box.append(el('time', { datetime: application.appliedAt }, new Date(application.appliedAt).toLocaleString()));
    box.append(el('ul', { class: 'application-files' }, (application.files || []).map((file) => el('li', {}, el('code', {}, file)))), el('details', {}, el('summary', {}, 'Applied review fingerprint'), el('code', { class: 'digest' }, application.actionDigest)));
  } else if (application) {
    const applying = application.state === 'applying';
    box.append(el('div', { class: 'eyebrow' }, applying ? 'APPLICATION IN PROGRESS' : 'INSPECTION REQUIRED'), el('h3', {}, applying ? 'Applying the reviewed patch…' : 'Application needs reconciliation.'), el('p', {}, applying ? 'A local write has started. Keep this work record open for its receipt. Home Lab will not start the action again.' : 'The local write did not finish with a confirmed receipt. Inspect the configured repository and this work record before taking further action. Home Lab will not automatically reapply the patch.'));
  } else if (state.applyUnknown.has(c.id) && !state.pending.has(c.id)) {
    box.append(el('h3', {}, 'Check the application status.'), el('p', {}, 'The response could not be confirmed. Refresh this work record before taking further action; the patch may already have been applied.'), button('Refresh work record', () => showCase(c.id), 'secondary', 'refresh'));
  } else {
    const pending = state.pending.has(c.id);
    const apply = button(pending ? 'Applying patch…' : 'Apply patch to repository', () => submitApply(c), 'primary', 'code');
    apply.disabled = pending || !c.evidence?.digest || c.decision?.actionDigest !== c.evidence.digest;
    apply.dataset.currentSource = apply.disabled ? 'disabled' : 'enabled';
    apply.dataset.localApply = 'true';
    box.append(el('div', { class: 'eyebrow' }, 'OPTIONAL LOCAL ACTION'), el('h3', {}, 'Bring this change into your Domain.'), el('p', {}, `Writes the reviewed patch into ${projectFor(c.projectId)?.name || 'this Domain'}’s configured repository as uncommitted changes. Source files and the index must match the captured base revision. Keep other editing tools idle while applying.`), el('p', {}, 'This action does not commit, push, merge, deploy, publish, or send messages.'), apply);
  }
  if (state.applyErrors.has(c.id) && !application) box.append(el('p', { class: 'application-error', role: 'alert' }, state.applyErrors.get(c.id)));
  return box;
}
function repositorySync(c) {
  const feedback = el('div', { 'aria-live': 'polite' });
  const inspect = button('Check local repository', async () => {
    inspect.disabled = true;
    feedback.textContent = 'Checking the local checkout against the merged change…';
    try {
      const result = await api('/api/cases/' + c.id + '/release/inspect', { method: 'POST', body: JSON.stringify({ expectedRevision: c.revision }) });
      const { state: status, reason, mode, localHead, remoteHead } = result.inspection;
      feedback.replaceChildren(el('p', {}, reason));
      if (status === 'ready') {
        const sync = button('Synchronize local repository', () => submitRelease(c, 'sync', {
          actionDigest: c.evidence.digest, localHead, remoteHead,
        }), 'secondary compact');
        feedback.append(el('p', {}, 'Update local main from ' + localHead.slice(0, 8) + ' to ' + remoteHead.slice(0, 8) +
          (mode === 'adopt_applied' ? ' and track the identical files already applied here.' : ' by fast-forwarding the checkout.')), sync);
      }
    } catch (error) { feedback.textContent = error.message; }
    finally { inspect.disabled = false; }
  }, 'secondary compact');
  inspect.disabled = state.pending.has(c.id) || state.releaseUnknown.has(c.id);
  return el('section', { class: 'repository-sync' }, el('h3', {}, 'Local repository'),
    el('p', {}, c.reconciliation ? 'Last synchronization · ' + labelFor(c.reconciliation.state) : 'The PR merged on GitHub. Local files are managed separately.'), inspect, feedback);
}

function renderRelease(c) {
  if (c.continuedBy && !c.release) return null;
  if (c.workflowId !== 'development' || c.status !== 'accepted') return null;
  const domain = projectFor(c.domainId || c.projectId); const binding = domain?.resources?.find((item) => item.id === c.repositoryBindingId && item.kind === 'repository'); const project = binding ? { ...domain, ...binding, id: domain.id } : domain; const release = c.release;
  const panel = el('section', { class: 'panel release-panel', 'aria-label': 'GitHub release' });
  const pending = state.pending.has(c.id); const unknown = state.releaseUnknown.has(c.id);
  if (!release) {
    panel.append(sectionTitle('From reviewed change to pull request', 'Commit the accepted patch in an isolated checkout, then follow its progress on GitHub.'));
    if (!project?.release?.enabled || project.executor === 'demo') {
      panel.append(el('div', { class: 'release-body' }, el('p', {}, project?.executor === 'demo' ? 'The demonstration does not create remote branches, pull requests or merges.' : 'Enable GitHub releases in this Domain’s private configuration to use this step.')));
      return panel;
    }
    const repository = project.githubRepository; const baseBranch = project.release.baseBranch || 'main';
    const selected = state.releaseMode.get(c.id) ?? 'draft';
    const mode = el('select', { id: 'release-mode', disabled: pending || unknown, onchange: event => state.releaseMode.set(c.id, event.target.value) },
      el('option', { value: 'draft', selected: selected === 'draft' }, 'Draft PR · manual merge'),
      el('option', { value: 'manual', selected: selected === 'manual' }, 'Ready for review · manual merge'),
      el('option', { value: 'auto', selected: selected === 'auto' }, 'Ready for review · merge when CI and GitHub requirements pass'));
    const start = button(pending ? 'Starting release…' : 'Commit and open PR', () => submitRelease(c, '', { actionDigest: c.evidence.digest, draft: mode.value === 'draft', autoMerge: mode.value === 'auto' }), 'primary', 'github');
    start.disabled = pending || unknown || !c.evidence?.digest || c.decision?.actionDigest !== c.evidence.digest;
    start.dataset.currentSource = start.disabled ? 'disabled' : 'enabled';
    panel.append(el('div', { class: 'release-body' },
      el('p', {}, 'This action commits the reviewed patch, pushes a dedicated branch and opens a pull request in ', el('strong', {}, repository || 'the configured GitHub repository'), ' targeting ', el('code', {}, baseBranch), '. Your Domain’s local working files stay unchanged.'),
      project.release.requiredChecks?.length > 0 && el('p', {}, 'Required checks · ' + project.release.requiredChecks.join(', ')),
      setupField('Pull request and merge policy', mode, 'Home Lab tracks all three options. Mark a draft ready for review on GitHub. Manual merge leaves the final decision to you.'),
      el('p', { class: 'release-scope' }, 'Automatic merge authorizes a squash merge after CI passes and GitHub requirements are satisfied. Merging may deploy the site. Accepting or applying the patch locally leaves this PR step pending.'),
      unknown ? el('div', { class: 'release-notice', role: 'status' }, el('p', {}, 'The release response could not be confirmed. Refresh this record to find its receipt before taking further action. A branch or pull request may already exist.'), button('Refresh work record', () => showCase(c.id), 'secondary', 'refresh')) : start,
      state.releaseErrors.has(c.id) && el('p', { class: 'release-error', role: 'alert' }, state.releaseErrors.get(c.id)),
    ));
    return panel;
  }
  panel.append(sectionTitle('GitHub release', `${release.repository} → ${release.baseBranch}`, workStatus(c)));
  const observation = release.observation; const body = el('div', { class: 'release-body' });
  if (safeUrl(release.pr?.url)) body.append(el('a', { class: 'release-pr-link', href: release.pr.url, target: '_blank', rel: 'noopener noreferrer' }, icon('github', 20), `Open pull request #${release.pr.number}`, icon('external', 15)));
  const reason = release.reason || observation?.reason;
  if (release.state === 'merged') body.append(repositorySync(c));
  if (observation?.missingChecks?.length) body.append(el('p', {}, 'Waiting for · ' + observation.missingChecks.join(', ')));
  if (reason && !c.canRetryPublication) body.append(el('p', { class: ['blocked', 'reconciliation_required'].includes(release.state) ? 'release-notice' : '' }, reason));
  if (c.canRetryPublication && !c.continuedBy) {
    const check = button('Check GitHub and retry', () => retryPublication(c), 'secondary compact', 'refresh');
    check.disabled = pending || unknown || Boolean(state.connection);
    body.append(el('div', { class: 'release-notice' },
      el('p', {}, release.failureCode === 'release_push_failed' || release.failureCode === 'release_push_unconfirmed'
        ? 'Git could not confirm the push. Check the branch, permissions and PR history before retrying the saved commit.' : reason), check));
  }
  if (release.state === 'reconciliation_required' && !c.canRetryPublication) body.append(el('p', { class: 'release-notice' }, 'A remote effect could not be confirmed. Inspect this record and GitHub before making further changes. Home Lab will not repeat the publish or merge action automatically.'));
  if (release.state === 'paused') body.append(el('p', {}, 'Automatic observation and future merges are paused. An action already in flight may finish; pausing does not close the PR or undo a merge.'));
  if (release.state === 'ready' && !release.autoMerge) body.append(el('p', {}, 'Automatic merge was not authorized for this release. Review the current result and merge on GitHub when ready.'));
  body.append(el('dl', { class: 'release-meta' },
    el('dt', {}, release.pr || release.pushedAt ? 'Branch' : 'Planned branch'), el('dd', {}, el('code', {}, release.branch)),
    release.commitSha && [el('dt', {}, 'Commit'), el('dd', {}, el('code', { title: release.commitSha }, release.commitSha))],
    el('dt', {}, 'Automatic merge'), el('dd', {}, release.state === 'blocked' && !release.pr ? 'Inactive for this attempt' : release.autoMerge ? 'Authorized when CI and GitHub requirements are satisfied' : 'Off — observe only'),
    observation?.reviewDecision && [el('dt', {}, 'GitHub review'), el('dd', {}, observation.reviewDecision.replaceAll('_', ' ').toLowerCase())],
    release.lastObservedAt && [el('dt', {}, 'Last observed'), el('dd', {}, el('time', { datetime: release.lastObservedAt }, new Date(release.lastObservedAt).toLocaleString()))],
    release.nextPollAt && [el('dt', {}, 'Next observation'), el('dd', {}, el('time', { datetime: release.nextPollAt }, new Date(release.nextPollAt).toLocaleString()))],
  ));
  if (observation?.checks?.length) body.append(el('div', { class: 'release-checks' }, el('h3', {}, 'GitHub checks'), el('ul', {}, observation.checks.map((check) => {
    const status = String(check.state || 'unknown').toLowerCase(); const passed = ['success', 'passed', 'pass'].includes(status); const failed = ['failure', 'failed', 'fail', 'error', 'cancelled', 'timed_out'].includes(status);
    return el('li', {}, el('span', { class: `check-icon ${passed ? 'pass' : failed ? 'fail' : ''}` }, icon(passed ? 'check' : failed ? 'close' : 'clock', 15)), safeUrl(check.url) ? el('a', { href: check.url, target: '_blank', rel: 'noopener noreferrer' }, check.name, icon('external', 12)) : el('span', {}, check.name), el('span', { class: 'release-check-state' }, status.replaceAll('_', ' ')));
  }))));
  else if (release.pr) body.append(el('p', { class: 'release-scope' }, observation ? 'No CI checks were reported in the latest observation. Home Lab does not treat an empty check list as success.' : 'GitHub checks will appear after the first observation.'));
  if (release.pr && (RELEASE_ACTIVE.has(release.state) || release.state === 'paused')) {
    const controls = el('div', { class: 'release-actions' });
    if (release.state === 'paused') {
      const resume = button('Resume observation', () => submitRelease(c, 'resume'), 'primary', 'refresh'); resume.disabled = pending || unknown; controls.append(resume);
    } else {
      const observe = button('Check PR now', () => submitRelease(c, 'observe'), 'secondary', 'refresh');
      const pause = button('Pause observation', () => submitRelease(c, 'pause'), 'secondary');
      observe.disabled = pause.disabled = pending || unknown || ['preparing', 'publishing', 'merging'].includes(release.state);
      controls.append(observe, pause);
    }
    body.append(controls, el('p', { class: 'release-scope' }, 'The server follows this PR while running, even if this tab is closed. Pausing stops future observation and merge attempts after any action in flight finishes.'));
  }
  if (!c.canRetryPublication && release.state === 'blocked' && !release.pr && !c.continuedBy && !c.recoveryOptions?.length) body.append(el('p', { class: 'release-notice' }, 'No pull request was confirmed for this release. Inspect the reported condition and any retained release checkout. This record cannot restart publication; resolve the condition, then prepare and approve new work.'));
  if (unknown) body.append(el('div', { class: 'release-notice', role: 'status' }, el('p', {}, 'The last command response could not be confirmed. Refresh to inspect the latest release state.'), button('Refresh work record', () => showCase(c.id), 'secondary', 'refresh')));
  if (state.releaseErrors.has(c.id)) body.append(el('p', { class: 'release-error', role: 'alert' }, state.releaseErrors.get(c.id)));
  body.append(el('details', { class: 'release-receipt' }, el('summary', {}, 'Approved patch fingerprint'), el('code', {}, release.actionDigest)));
  panel.append(body); return panel;
}
function reviewBox(c) {
  const box = el('section', { class: `panel decision-panel ${c.status === 'review_ready' ? 'decision-ready' : ''}` });
  if (c.continuedBy) return el('div', { class: 'panel decision-panel' }, el('h2', {}, 'Previous attempt'), el('p', {}, 'This record is read-only. Follow the new attempt for review and release.'), el('a', { class: 'continuation-link', href: '#case/' + c.continuedBy }, 'View current work'));
  if (c.question) return el('div', { class: 'panel decision-panel' }, el('h2', {}, 'Waiting for input'),
    el('p', {}, 'The worker paused before preparing a patch. Your answer does not approve any files or authorize a release.'));
  if (c.status === 'review_ready') {
    const note = el('textarea', { id: 'review-note', rows: 4, maxlength: '2000', placeholder: 'What should stay? What needs another pass?', oninput: (event) => state.reviewNotes.set(c.id, event.target.value) });
    note.value = state.reviewNotes.get(c.id) || '';
    const plan = currentPlan(c);
    const advice = el('div', { role: 'status' });
    function suggest() {
      const reason = plan && planImpact(c, note.value);
      advice.replaceChildren(...(reason ? [el('p', {}, reason, ' Rerun research and design to update the plan.'),
        button('Review new direction', () => continuationDialog(c, plan, true), 'secondary compact')] : []));
    }
    note.addEventListener('input', suggest);
    suggest();
    const accept = button('Accept prepared result', () => submitReview(c, 'accept'), 'primary', 'check');
    const rework = button('Request rework', () => submitReview(c, 'rework'), 'secondary', 'refresh');
    accept.disabled = rework.disabled = state.pending.has(c.id) || !c.evidence?.digest;
    const failedCheck = c.evidence?.checks?.some((check) => check.independent && ['fail', 'failed', 'error'].includes(check.status));
    if (failedCheck) { accept.disabled = true; accept.title = 'An independent check failed. Request rework before acceptance.'; }
    accept.dataset.currentSource = accept.disabled ? 'disabled' : 'enabled';
    box.append(el('div', { class: 'eyebrow' }, 'YOUR NEXT DECISION'), el('h2', {}, 'Ready for a closer look.'), el('p', {}, 'Review the complete patch and checks before accepting this prepared result.'), el('div', { class: 'review-impact' }, icon('shield', 19), el('p', {}, 'Acceptance records this revision as reviewed. Applying a Development patch to the repository is a separate local action.')), el('label', { for: 'review-note' }, 'Review note ', el('span', { class: 'optional' }, '(optional)')), note, advice, el('div', { class: 'decision-buttons' }, accept, rework), el('p', { class: 'revision-label' }, `BOUND TO REVISION ${c.revision}`), c.evidence?.digest && el('code', { class: 'digest', title: c.evidence.digest }, c.evidence.digest));
  } else if (c.scopeReview?.action === 'revise' && currentPlan(c)) {
    box.append(el('h2', {}, 'Plan revision needed'), el('p', {}, c.scopeReview.reason),
      el('p', {}, 'The read-only check stopped before any files were edited. Revise the plan or narrow your instructions.'),
      button('Review new direction', () => continuationDialog(c, currentPlan(c), true), 'primary'));
  } else if (c.status === 'accepted' || c.status === 'rework') {
    box.append(el('span', { class: 'decision-success-icon' }, icon(c.status === 'accepted' ? 'check' : 'refresh', 24)), el('h2', {}, c.status === 'accepted' ? 'Prepared result accepted.' : 'Another pass requested.'), el('p', {}, c.status === 'accepted' ? 'The review milestone is complete. Acceptance itself records a decision without changing the source repository.' : c.workflowRunId ? 'Request a revision in the originating workflow.' : 'Your feedback is saved. Use Continue work to prepare the next attempt when ready.'));
    if (c.decision?.note) box.append(el('blockquote', {}, c.decision.note));
    const application = renderApplication(c);
    if (application) box.append(application);
    box.append(button('Start new work', () => openNewWork(c.projectId), 'secondary', 'plus'));
  } else if (ACTIVE.has(c.status)) {
    const cancel = button('Cancel preparation', () => cancelCase(c), 'secondary'); cancel.disabled = state.pending.has(c.id);
    box.append(el('span', { class: 'preparing-icon' }, icon('pulse', 26)), el('h2', {}, 'A little work in motion.'), el('p', {}, 'Your objective is being prepared in an isolated checkout. The result will return here for your review.'), el('div', { class: 'live-progress' }, el('span', { class: 'spinner small' }), STATUS[c.status]), cancel);
  } else {
    box.append(el('h2', {}, c.status === 'failed' ? 'Preparation needs attention.' : c.status === 'interrupted' ? 'Preparation was interrupted.' : 'Preparation canceled.'), el('p', {}, c.status === 'interrupted' ? 'The process stopped before a complete result was recorded. Inspect the available evidence before starting new work.' : c.status === 'failed' ? 'Inspect the recorded error and available evidence. Work is not automatically retried.' : 'The work record and any available evidence are kept for inspection.'), button('Start new work', () => openNewWork(c.projectId), 'secondary', 'plus'));
  }
  return box;
}
function queuePanel(c) {
  if (!c?.queue || c.status !== 'queued') return null;
  const { blocked, message, canCheck, revision } = c.queue;
  const result = el('div', { role: 'status' });
  const check = button('Check worker', async () => {
    if (check.disabled) return;
    check.disabled = true;
    result.textContent = 'Inspecting the worker sandbox and local Docker inventory…';
    try {
      await workspaceAction('/api/capacity/check-guide', { caseId: c.id, revision, slotId: c.queue?.slotId }, 'Worker check passed. The reservation was released.');
    } catch (error) {
      result.textContent = error.message;
      check.disabled = false;
    }
  }, 'secondary compact', 'refresh');
  return el('section', { class: 'panel attempt-panel' + (blocked ? ' attention' : ''), 'aria-label': 'Worker queue' },
    el('div', { class: 'attempt-title' }, el('h3', {}, blocked ? 'Queue blocked' : 'Waiting for a worker'),
      el('span', {}, 'Queued since ', el('time', { datetime: c.createdAt }, new Date(c.createdAt).toLocaleString()))),
    el('p', {}, message),
    canCheck && el('p', {}, 'WorkChoir checks again automatically. You can check now without starting another attempt.'),
    canCheck && check, result);
}

function renderCase(c) {
  if (c.historyConflict) return el('div', { class: 'page detail-page' },
    el('a', { class: 'back-link', href: '#work' }, '← All work'), heading('Conflicting work history', c.title),
    dataNotice('This history needs manual repair. WorkChoir cannot safely select a continuation.'),
    el('a', { class: 'text-link', href: '#thread/' + encodeURIComponent(c.id) }, 'Inspect work history'),
    ['queued','preparing','running','validating'].includes(c.status) && button('Cancel preparation', () => cancelCase(c)),
    c.release?.pr && ['waiting_ci', 'waiting_review', 'ready', 'blocked'].includes(c.release.state) &&
      button('Pause observation', () => submitRelease(c, 'pause'), 'secondary'),
    el('a', { class: 'text-link', href: '#workers' }, 'Inspect or stop Workers'),
    c.events?.map(event => el('p', {}, event.message)));
  const archive = c.archiveHold ? el('small', { class: 'field-hint' }, c.archiveHold) : c.archive && el('div', { class: 'action-group' },
    c.archive.archived && tag('Archived'), archiveButton('case', c, true));
  const delivery = deliveryView(c, { el, button, icon, workPanel, state, archive, setupShell, getSource, sourceSummary, workspaceAction, navigate, errorPanel, developerControls, developerLabel, setupField,
    workStatus, renderContext, boardReplies, cancelCase, continuationDialog, queuePanel, releaseEnabled: selectedRepository(c)?.release?.enabled });
  const thread = el('a', { class:'text-link thread-link', href:'#thread/' + encodeURIComponent(c.id) }, 'Work thread · history & lessons');
  const ask = askLink(el, c.projectId, 'Ask about this Case', { case: c.id }, 'button secondary compact');
  const checks = outcomePanel({state, el, button, api, workspaceAction, setupShell}, {domainId:c.projectId, caseId:c.id, expectedRevision:c.revision});
  const summary = requestPanel({state, el}, 'case', c.id);
  if (c.deliveryMode === 'phased') { delivery.querySelector('.back-link').after(thread, ask, ...[summary, checks].filter(Boolean)); const design = caseDesign(c); if (design) thread.after(design); return delivery; }
  const p = projectFor(c.projectId); const evidence = c.evidence || {}; const issue = c.issue || c.sourceIssue;
  return el('div', { class: 'page detail-page' }, el('a', { class: 'back-link', href: '#work' }, '← All work'), heading(`${p?.name || c.projectId} / ${workflowFor(c.workflowId)?.name || c.workflowId}`, c.title, null, workStatus(c)),
    el('div', { class: 'case-meta' }, thread, ask, archive, executorBadge({ executor: c.executor }), el('span', {}, `Revision ${c.revision}`), el('span', {}, `Updated ${relativeTime(c.updatedAt)}`)), renderStages(c), summary, checks,
    c.executor === 'codex' && c.workflowId === 'development' && !c.workflowRunId &&
      el('p', { class: 'field-hint' }, developerLabel(c)),
    c.implementationGoal && el('section', { class: 'panel delivery-section' }, el('h2', {}, 'Implementation goal'), el('p', { class: 'result-text' }, c.implementationGoal)),
    queuePanel(c),
    caseReplies(c),
    caseDesign(c), c.question && !c.designQuestion && !c.continuedBy && questionPanel(c),
    c.canRetryPublication && !c.continuedBy && publicationRecovery(c),
    workPanel({ state, el, icon, button }, 'case', c.id, 'compact'),
    ((!c.canRetryPublication && !c.question) || c.continuedBy) && nextStep(c), delivery,
    el('div', { class: 'detail-columns' }, el('div', { class: 'detail-content' },
      el('section', { class: 'panel objective-panel' }, el('div', { class: 'eyebrow' }, 'THE INTENTION'), el('p', { class: 'objective-text' }, c.objective),
        issue && el('details', { class: 'source-snapshot' }, el('summary', {}, icon('github', 16), `Source snapshot · #${issue.number} ${issue.title || ''}`), el('p', {}, issue.body || 'No description supplied.'), el('span', { class: 'muted' }, issue.source === 'synthetic' ? 'Synthetic demonstration issue' : 'Captured GitHub issue'), safeUrl(issue.url) && el('a', { href: issue.url, target: '_blank', rel: 'noopener noreferrer', class: 'text-link' }, 'Open source issue', icon('external', 14))),
        (!c.question || c.continuedBy) && (evidence.summary || c.summary) && el('div', { class: 'result-summary' }, el('div', { class: 'eyebrow' }, 'PREPARATION SUMMARY'), el('p', {}, evidence.summary || c.summary))),
      workHistory('case', c.id), articleProgress(c), renderContext(c),
      c.executor === 'demo' && el('div', { class: 'inline-note' }, icon('spark', 18), el('p', {}, 'This is deterministic demonstration output, prepared from a sample fixture. It was not generated by a live model.')),
      c.error && !(c.canRecheck && currentPlan(c)) && errorPanel({ message: typeof c.error === 'string' ? c.error : c.error.message || JSON.stringify(c.error) }),
      c.mergeEvidence?.reason && dataNotice('Merge reported · needs verification. ' + c.mergeEvidence.reason),
      renderRelease(c), !c.question && renderChecks(evidence), !c.question && renderDiff(c),
      el('section', { class: 'panel activity-panel' }, sectionTitle('Work record', 'A concise history of preparation and decisions.'), c.events?.length ? el('ol', { class: 'activity-list' }, c.events.map((event) => el('li', {}, el('span', { class: 'activity-dot' }), el('div', {}, el('p', {}, event.message), el('time', { datetime: event.at }, new Date(event.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })))))) : el('p', { class: 'panel-empty' }, 'No events recorded yet.')),
    ), el('aside', { class: 'detail-aside' }, reviewBox(c),
      el('div', { class: 'evidence-receipt' }, el('h3', {}, 'A bounded preparation'), el('p', {}, 'The executor prepares work in a copy of committed source. Local application and GitHub release are separate actions using the exact accepted patch.'), evidence.checkoutPath && el('details', {}, el('summary', {}, 'Prepared checkout'), el('code', {}, evidence.checkoutPath))),
    )),
  );
}
function safeUrl(url) { try { const u = new URL(url); return u.protocol === 'https:' || u.protocol === 'http:'; } catch { return false; } }
async function showCase(id, quiet = false) {
  const request = ++state.detailRequest;
  if (!quiet) $('#main').replaceChildren(el('div', { class: 'loading-state', role: 'status' }, el('span', { class: 'spinner' }), 'Opening the work record…'));
  try {
    const data = await api(`/api/cases/${encodeURIComponent(id)}`); const c = data.case || data;
    if (request !== state.detailRequest || route().view !== 'case' || route().id !== id) return;
    if (!state.pending.has(id)) state.applyUnknown.delete(id);
    if (!state.pending.has(id)) state.releaseUnknown.delete(id);
    const checks = JSON.stringify([state.outcomeChecks?.filter(check => check.caseId === id), state.requests?.find(r => r.kind === 'case' && r.id === id)]);
    if (!quiet || c.deliveryMode === 'phased' || state.detailChecks !== checks || JSON.stringify(state.detail) !== JSON.stringify(c)) {
      state.detail = c;
      state.detailChecks = checks;
      $('#main').replaceChildren(renderCase(c));
    }
  } catch (error) { if (request === state.detailRequest) { if (quiet) toast(error.message, true); else $('#main').replaceChildren(el('div', { class: 'page' }, errorPanel(error, () => showCase(id)))); } }
}
function render() {
  renderChrome(); const current = route();
  if (current.view === 'case') { showCase(current.id); return; }
  state.detailRequest++; state.detail = null;
  if (current.view === 'inbox' || current.view === 'setup') {
    const ui = { state, el, button, heading, api, navigate, setupField, toast, reloadWorkspace, errorPanel, openAgentSetup, openStarters, renderAgentCard, openSquadSetup, relativeTime, setupShell, workspaceAction };
    $('#main').replaceChildren(current.view === 'setup' ? setupPage(ui, current.id) : inboxPage(ui));
    return;
  }
  if (current.view === 'organization') {
    $('#main').replaceChildren(organizationPage({ el, button, heading, sectionTitle, api, errorPanel, tag, setupShell,
      setupField, toast, state, openStarters }));
    return;
  }
  if (current.view === 'team') {
    $('#main').replaceChildren(teamPage({ el, button, heading, api, navigate, setupField, toast, reloadWorkspace, state,
      openAgentSetup, openRoleTemplateSetup, renderAgentCard, simpleSetup }, current.id));
    return;
  }
  if (['ask', 'skills'].includes(current.view)) {
    $('#main').replaceChildren(conversationPage({ state, el, heading, button, api, navigate, setupField, setupShell, toast, reloadWorkspace,
      errorPanel, relativeTime, openNewWork, openAgentSetup, icon }, projectFor(current.id), current.view === 'skills'));
    return;
  }
  if (!state.workers && ['workers', 'thread', 'goals'].includes(current.view)) {
    $('#main').replaceChildren(el('p', { class: 'panel hub-card', role: 'status' },
      'Restart the WorkChoir server after active work finishes to enable Workers, work threads and Goals. Then reload this tab.'));
    return;
  }
  if (current.view === 'workers' || current.view === 'thread') {
    const ui = { el, api, state, toast, heading, tag, button, projectFor, relativeTime, navigate, setupField, simpleSetup, errorPanel };
    $('#main').replaceChildren(current.view === 'workers' ? persistentUI.workersPage(ui) : persistentUI.threadPage(ui, current.id));
    return;
  }
  if (current.view === 'graph') {
    $('#main').replaceChildren(graphPage({ state, el, icon, button }, current.kind, current.id));
    return;
  }
  if (['backlog', 'lifecycles', 'guide', 'goals'].includes(current.view) && projectFor(current.id)) {
    const page = workspacePage({ el, button, state, api, heading, navigate, setupShell, setupField, empty, labelFor, dataNotice,
      fileBase64, toast, errorPanel, reloadWorkspace, workspaceAction, openWritingBrief, inspectAgent }, projectFor(current.id), current.view);
    $('#main').replaceChildren(page);
    return;
  }
  const views = { portfolio: renderPortfolio, domain: () => renderProject(current.id), agents: renderAgents, workflows: renderDomainWorkflows, automations: () => renderDomainWorkflows(undefined, true), runtimes: renderRuntimes, run: () => renderWorkflowRun(current.id), work: renderWork, graphs: () => renderWork(true), reviews: renderReviews, capabilities: renderCapabilities };
  $('#main').replaceChildren((views[current.view] || renderPortfolio)());
}
async function refresh() {
  const runningAgents = state.agents.some((agent) => ['provisioning', 'verifying'].includes(agent.state || agent.status));
  const active = activeCases().length || workflowActiveRuns().length || runningAgents || state.cases.some((item) => item.application?.state === 'applying') || state.detail?.application?.state === 'applying';
  if (!state.loaded || state.connection === 'expired' || state.polling || document.hidden || (!active && Date.now() - (state.lastRefresh || 0) < 15000)) return;
  state.polling = true; state.lastRefresh = Date.now();
  try {
    const changed = await reloadWorkspace();
    const hub = $('.work-hub');
    if (hub && !document.querySelector('dialog[open]')) await hub.checkChanges(changed);
    if (changed) {
      renderChrome();
      if (hub || route().view === 'setup') return;
      if (route().view === 'case') await showCase(route().id, true);
      else if (!$('#new-work-dialog').open && !$('#setup-dialog').open && !state.pending.size) render();
    }
  } catch (error) { if (!state.connection) toast(`Progress refresh failed: ${error.message}`, true); }
  finally { state.polling = false; }
}
async function submitReview(c, choice) {
  if (state.pending.has(c.id)) return;
  state.pending.add(c.id); const note = state.reviewNotes.get(c.id) || ''; $('#main').replaceChildren(renderCase(c));
  try {
    await api(`/api/cases/${encodeURIComponent(c.id)}/review`, { method: 'POST', body: JSON.stringify({ choice, expectedRevision: c.revision, actionDigest: c.evidence.digest, note }) });
    await reloadWorkspace(); state.reviewNotes.delete(c.id);
    toast(choice === 'accept' ? 'Prepared result accepted. No merge or publication performed.' : 'Rework requested. Your feedback is recorded.');
  } catch (error) { toast(error.status === 409 ? `The review has changed. Inspect the latest evidence before deciding. ${error.message}` : error.message, true); }
  finally { state.pending.delete(c.id); state.detail = null; renderChrome(); if (route().view === 'case' && route().id === c.id) await showCase(c.id, true); }
}
async function submitApply(c) {
  if (state.pending.has(c.id) || state.applyUnknown.has(c.id) || c.application) return;
  let latest = c;
  state.pending.add(c.id); state.applyUnknown.add(c.id); state.applyErrors.delete(c.id); $('#main').replaceChildren(renderCase(c));
  try {
    const result = await api(`/api/cases/${encodeURIComponent(c.id)}/apply`, { method: 'POST', body: JSON.stringify({ expectedRevision: c.revision, actionDigest: c.evidence.digest }) });
    latest = result.case; state.applyUnknown.delete(c.id);
    state.cases = state.cases.map((record) => record.id === c.id ? result.case : record);
    if (result.case.application?.state === 'applied') toast('Patch applied as uncommitted local changes.');
  } catch (error) {
    state.applyErrors.set(c.id, error.message);
    toast(error.message, true);
  } finally {
    state.pending.delete(c.id); state.detail = null; renderChrome();
    if (route().view === 'case' && route().id === c.id) { $('#main').replaceChildren(renderCase(latest)); await showCase(c.id, true); }
  }
}
async function submitRelease(c, action = '', payload = {}) {
  if (state.pending.has(c.id) || state.releaseUnknown.has(c.id) || (!action && c.release)) return;
  let latest = c;
  state.pending.add(c.id); state.releaseErrors.delete(c.id); $('#main').replaceChildren(renderCase(c));
  try {
    const result = await api(`/api/cases/${encodeURIComponent(c.id)}/release${action ? `/${action}` : ''}`, { method: 'POST', body: JSON.stringify({ expectedRevision: c.revision, ...payload }) });
    latest = result.case;
    state.cases = state.cases.map((record) => record.id === c.id ? result.case : record);
    toast(action === 'retry' ? 'Publication retry confirmed. Follow the GitHub release below.' : action === 'sync' ? 'Local synchronization · ' + labelFor(latest.reconciliation?.state) : action === 'pause' ? 'Observation paused after any action in flight.' : action === 'resume' ? 'PR observation resumed.' : action === 'observe' ? 'PR progress refreshed.' : 'Release started. Follow its progress in this work record.');
  } catch (error) {
    if (!error.status || error.status >= 500) state.releaseUnknown.add(c.id);
    state.releaseErrors.set(c.id, error.status === 409 ? `The work or release state changed. Inspect the latest record. ${error.message}` : error.message);
    toast(state.releaseErrors.get(c.id), true);
  } finally {
    state.pending.delete(c.id); state.detail = null; renderChrome();
    if (route().view === 'case' && route().id === c.id) { $('#main').replaceChildren(renderCase(latest)); await showCase(c.id, true); }
  }
}
async function cancelCase(c) {
  if (state.pending.has(c.id)) return; state.pending.add(c.id); $('#main').replaceChildren(renderCase(c));
  try { await api(`/api/cases/${encodeURIComponent(c.id)}/cancel`, { method: 'POST', body: JSON.stringify({ expectedRevision: c.revision }) }); await reloadWorkspace(); toast('Preparation canceled. The work record is preserved.'); }
  catch (error) { toast(error.message, true); }
  finally { state.pending.delete(c.id); state.detail = null; renderChrome(); if (route().view === 'case' && route().id === c.id) await showCase(c.id, true); }
}
async function downloadPatch(c) {
  try { const text = await api(`/api/cases/${encodeURIComponent(c.id)}/patch`, { text: true }); const url = URL.createObjectURL(new Blob([text], { type: 'text/plain' })); const link = el('a', { href: url, download: `${c.id}.patch` }); document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000); }
  catch (error) { toast(error.message, true); }
}
async function downloadContext(c, file, index) {
  try {
    const blob = await api(`/api/cases/${encodeURIComponent(c.id)}/context/${index}`, { blob: true });
    const url = URL.createObjectURL(new Blob([blob], { type: 'application/octet-stream' }));
    const link = el('a', { href: url, download: file.path.split('/').pop() || 'context-file' });
    document.body.append(link); link.click(); link.remove(); setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { toast(error.message, true); }
}
async function openNewWork(projectId, demo = false, workflowId = 'development', brief) {
  const dialog = $('#new-work-dialog');
  const projectSelect = el('select', { id: 'new-project', required: true }, state.projects.map((p) => el('option', { value: p.id, disabled: p.enabled === false || !hasPreparationRepository(p) }, `${p.name}${hasPreparationRepository(p) ? '' : ' · no repository'}`)));
  projectSelect.value = projectId || state.projects.find((p) => p.enabled !== false && hasPreparationRepository(p))?.id || '';
  const repositorySelect = el('select', { id: 'new-repository', required: true });
  const workflowSelect = el('select', { id: 'new-workflow', required: true }, state.workflows.map((w) => el('option', { value: w.id, disabled: !w.runnable }, w.name)));
  workflowSelect.value = workflowId;
  const issueSelect = el('select', { id: 'new-issue' }, el('option', { value: '' }, 'Describe your own work'));
  const title = el('input', { id: 'new-title', type: 'text', required: true, maxlength: '200', placeholder: 'Give this work a clear name', autocomplete: 'off' });
  const objective = el('textarea', { id: 'new-objective', required: true, rows: 5, maxlength: '8000', placeholder: 'Describe the outcome, useful context, and how you’ll know it is ready.' });
  const executor = el('div', { class: 'form-executor' });
  const issueHint = el('div', { class: 'field-hint' });
  const formError = el('div', { class: 'form-error', role: 'alert', hidden: true });
  const submit = el('button', { type: 'submit', class: 'button primary' }, 'Prepare work', icon('arrow', 17));
  const cancel = button('Cancel', () => dialog.close());
  const close = button('', () => dialog.close(), 'icon-button', 'close'); close.setAttribute('aria-label', 'Close new work');
  let issues = [], issueRequest = 0, busy = false, pendingKey, pendingPayload;
  const contextLimits = state.contextLimits || CONTEXT_LIMITS;
  const attachments = new Map(), encodedFiles = new WeakMap();
  const fileInput = el('input', { type: 'file', multiple: true, hidden: true, 'aria-label': 'Choose context files' });
  const folderInput = el('input', { type: 'file', multiple: true, webkitdirectory: true, hidden: true, 'aria-label': 'Choose a context folder' });
  const addFiles = button('Add files', () => fileInput.click(), 'secondary compact', 'plus');
  const addFolder = button('Add folder', () => folderInput.click(), 'secondary compact', 'layers');
  const attachmentList = el('ul', { class: 'context-files selected-context', 'aria-label': 'Selected context files', hidden: true });
  const attachmentSummary = el('p', { class: 'context-selection-summary', role: 'status', 'aria-live': 'polite' });
  const attachmentNotice = el('p', { class: 'field-hint', role: 'status', hidden: true });
  const attachmentError = el('p', { class: 'form-error context-error', role: 'alert', hidden: true });
  const uploadLabel = el('p', { role: 'status', 'aria-live': 'polite' });
  const uploadProgress = el('progress', { max: 100, 'aria-label': 'Context upload progress' });
  const uploadStatus = el('div', { class: 'context-upload-status', hidden: true }, uploadLabel, uploadProgress);
  const clearFiles = button('Remove all', () => { attachments.clear(); attachmentError.hidden = true; attachmentNotice.hidden = true; renderAttachments(); addFiles.focus(); }, 'quiet compact');
  function renderAttachments() {
    const items = [...attachments.values()];
    const bytes = items.reduce((total, item) => total + item.file.size, 0);
    attachmentSummary.textContent = items.length ? `${items.length} ${items.length === 1 ? 'file' : 'files'} selected · ${formatBytes(bytes)}` : 'No files attached yet.';
    attachmentList.hidden = clearFiles.hidden = items.length === 0;
    attachmentList.replaceChildren(...items.map((item, index) => {
      const remove = button('', () => {
        attachments.delete(item.path.toLowerCase()); attachmentError.hidden = true; renderAttachments();
        const remaining = attachmentList.querySelectorAll('button'); (remaining[Math.min(index, remaining.length - 1)] || addFiles).focus();
      }, 'icon-button', 'close');
      remove.setAttribute('aria-label', `Remove ${item.path}`);
      return el('li', { class: 'context-file' }, icon('file', 17), el('div', { class: 'context-file-info' }, el('span', { class: 'context-file-path' }, item.path), el('span', { class: 'context-file-size' }, formatBytes(item.file.size))), remove);
    }));
  }
  function selectContext(input, folder) {
    attachmentError.hidden = true; attachmentNotice.hidden = true;
    const proposed = new Map(attachments);
    let skipped = 0;
    try {
      for (const file of input.files) {
        const path = file.webkitRelativePath || file.name;
        const segments = path.split('/');
        const excluded = segments.some((segment) => contextLimits.excludedDirectories.includes(segment.toLowerCase()) || contextLimits.excludedNames.includes(segment.toLowerCase()) || segment.toLowerCase().startsWith('.env.'));
        if (excluded && folder) { skipped++; continue; }
        if (excluded) throw new Error(`${path} is excluded from work context. Choose a file without credentials or runtime configuration.`);
        if (file.size > contextLimits.maxFileBytes) throw new Error(`${path} is too large. Each context file can be at most ${formatBytes(contextLimits.maxFileBytes)}.`);
        const key = path.toLowerCase();
        if (proposed.has(key)) throw new Error(`${path} is already selected, or differs only in letter case. Remove the existing entry before replacing it.`);
        proposed.set(key, { path, file });
        if (proposed.size > contextLimits.maxFiles) throw new Error(`Choose at most ${contextLimits.maxFiles} files. None of this selection was added.`);
      }
      const total = [...proposed.values()].reduce((sum, item) => sum + item.file.size, 0);
      if (total > contextLimits.maxTotalBytes) throw new Error(`The selected files exceed ${formatBytes(contextLimits.maxTotalBytes)} in total. None of this selection was added.`);
      attachments.clear(); for (const [key, item] of proposed) attachments.set(key, item);
      renderAttachments();
    } catch (error) { attachmentError.textContent = error.message; attachmentError.hidden = false; }
    finally {
      input.value = '';
      if (skipped) { attachmentNotice.textContent = `Skipped ${skipped} ${skipped === 1 ? 'file' : 'files'} from excluded configuration, repository metadata or dependency folders.`; attachmentNotice.hidden = false; }
    }
  }
  fileInput.addEventListener('change', () => selectContext(fileInput, false));
  folderInput.addEventListener('change', () => selectContext(folderInput, true));
  const contextPicker = el('fieldset', { class: 'context-picker', 'aria-describedby': 'context-hint context-limits' },
    el('legend', {}, 'Files and folders ', el('span', { class: 'optional' }, '(optional)')),
    el('p', { id: 'context-hint', class: 'context-picker-description' }, 'Add reference documents, images, source files or a folder for this work. Folder paths are preserved; empty folders are not included.'),
    el('div', { class: 'context-picker-actions' }, addFiles, addFolder, clearFiles), fileInput, folderInput,
    el('p', { id: 'context-limits', class: 'field-hint' }, `Up to ${contextLimits.maxFiles} files · ${formatBytes(contextLimits.maxFileBytes)} each · ${formatBytes(contextLimits.maxTotalBytes)} total. Folder selection skips .git, dependencies and known credential/configuration files. Review the list before sending.`),
    attachmentSummary, attachmentList, attachmentNotice, attachmentError,
  );
  renderAttachments();
  const sourceBox = el('div', { class: 'source-box', 'aria-live': 'polite' });
  const expected = el('select', { id: 'expected-outcome' },
    el('option', { value: 'implementation' }, 'Working implementation'),
    el('option', { value: 'documentation' }, 'Documentation or audit'),
    el('option', { value: 'change' }, 'Content or other change'));
  const criteria = el('textarea', { id: 'acceptance-criteria', rows: 2, maxlength: 2000, placeholder: 'What should work? Which checks or evidence would prove it?' });
  const deliveryMode = el('select', { id: 'delivery-mode' },
    el('option', { value: 'phased' }, 'Research → design review → sequential PRs'),
    el('option', { value: 'single' }, 'One reviewed patch'));
  const settings = developerControls();
  const goal = el('textarea', { rows: 2, maxlength: 2000, placeholder: 'What should someone be able to do in the finished product?' });
  const goalField = setupField('Implementation goal', goal, brief
    ? 'Describe the result you want the Developer to build. The advisor’s plan below is background for this goal.'
    : 'Optional if the objective already specifies the finished behavior. This goal takes priority over preparation steps.');
  const deliveryHint = el('p', { class: 'field-hint' });
  let info;
  const updateSubmit = () => {
    const p = projectFor(projectSelect.value);
    const development = workflowSelect.value === 'development';
    for (const control of [expected, criteria]) if (control.parentElement) control.parentElement.hidden = !development;
    sourceBox.hidden = !development;
    settings.box.hidden = !development || p?.executor !== 'codex';
    goalField.hidden = !development || expected.value !== 'implementation';
    goal.required = Boolean(brief && !goalField.hidden);
    const canDeliver = development && expected.value === 'implementation' && info?.origin === 'github' && p?.executor === 'codex';
    deliveryMode.parentElement.hidden = !canDeliver;
    const phased = canDeliver && deliveryMode.value === 'phased';
    deliveryHint.textContent = phased ? 'Two read-only sessions use your brief and attachments. Approve the design once. Each change gets a fresh worker, patch review and separate PR approval after the previous merge.' : 'Prepare a single patch directly for review.';
    if (!busy) submit.replaceChildren(phased ? 'Start research and design' : 'Prepare work', icon('arrow', 17));
    submit.disabled = busy || (workflowSelect.value === 'development' && (!info || missingModules(info).length > 0)) || !p || p.enabled === false || !hasPreparationRepository(p) || (repositoryBindings(p).length > 0 && !repositorySelect.value) || !workflowFor(workflowSelect.value)?.runnable || (p.executor !== 'demo' && (!state.capabilities.codexAvailable || workflowSelect.value !== 'development'));
  };
  const updateDomain = () => {
    const p = projectFor(projectSelect.value); const bindings = repositoryBindings(p);
    repositorySelect.replaceChildren(el('option', { value: '' }, bindings.length ? 'Choose a repository' : 'No repository bound'), ...bindings.map((binding) => el('option', { value: binding.id }, binding.name || binding.githubRepository || binding.id)));
    if (bindings.length === 1) repositorySelect.value = bindings[0].id;
    for (const option of workflowSelect.options) option.disabled = !workflowFor(option.value)?.runnable || (p?.executor !== 'demo' && option.value !== 'development');
    if (p?.executor !== 'demo') workflowSelect.value = 'development';
    loadIssues();
  };
  const fillIssue = () => {
    const issue = issues.find((i) => String(i.number) === issueSelect.value);
    if (issue) { title.value = issue.title; objective.value = issue.body || issue.title; }
  };
  issueSelect.addEventListener('change', fillIssue);
  async function loadIssues() {
    const request = ++issueRequest; const p = projectFor(projectSelect.value);
    const bound = Boolean(p && hasPreparationRepository(p) && (repositorySelect.value || !repositoryBindings(p).length));
    info = null;
    sourceBox.replaceChildren();
    if (bound) {
      sourceBox.textContent = 'Checking source and pinned dependencies…';
      const checkButton = button('Check again', loadIssues, 'secondary compact');
      getSource({ domainId: projectSelect.value, repositoryBindingId: repositorySelect.value || undefined }).then(result => {
        if (request !== issueRequest) return;
        info = result;
        sourceBox.replaceChildren(sourceSummary(info), checkButton);
        updateSubmit();
      }).catch(error => {
        if (request === issueRequest) sourceBox.replaceChildren(errorPanel(error, loadIssues));
      });
    }
    const ready = bound && p?.enabled !== false && (p?.executor === 'demo' || state.capabilities.codexAvailable);
    updateSubmit();
    executor.replaceChildren(executorBadge(p, true), el('p', {}, !bound ? 'Choose a configured repository for Development preparation. Repository-free work uses Domain Agent workflows.' : p?.executor === 'demo' ? 'Fixed sample output and real validation. Attached files are kept, but the demo does not interpret their contents.' : ready ? 'Codex prepares Development work using the selected repository and your attached context. Use Domain Agent workflows for other roles.' : 'The Codex CLI is not available. Complete local executor setup before preparing work.'));
    issueSelect.disabled = true; issues = []; issueSelect.replaceChildren(el('option', { value: '' }, 'Describe your own work')); issueHint.textContent = 'Loading available issues…';
    if (!bound) { issueHint.textContent = 'Choose a repository to load its issues.'; return; }
    try { const result = await api(`/api/domains/${encodeURIComponent(projectSelect.value)}/issues${repositorySelect.value ? `?repositoryBindingId=${encodeURIComponent(repositorySelect.value)}` : ''}`); if (request !== issueRequest) return; issues = result.issues; issueSelect.append(...issues.map((i) => el('option', { value: String(i.number) }, `#${i.number} ${i.title}`))); issueHint.textContent = p?.executor === 'demo' ? 'Synthetic sample issues. Selecting one captures its current content.' : issues.length ? 'Read-only issue intake. The current issue content is captured with this work.' : 'No open issues available. You can describe your own work.'; if (demo && issues.length) { issueSelect.value = String(issues[0].number); fillIssue(); demo = false; } }
    catch (error) { if (request === issueRequest) issueHint.textContent = `Issue intake unavailable: ${error.message} You can still describe your own work.`; }
    finally { if (request === issueRequest) issueSelect.disabled = busy; }
  }
  projectSelect.addEventListener('change', updateDomain);
  repositorySelect.addEventListener('change', loadIssues);
  workflowSelect.addEventListener('change', updateSubmit);
  deliveryMode.addEventListener('change', updateSubmit);
  expected.addEventListener('change', updateSubmit);
  const field = (label, id, control, hint) => el('div', { class: 'form-field' }, el('label', { for: id }, label), control, hint);
  const form = el('form', { class: 'new-work-form', onsubmit: async (event) => {
    event.preventDefault(); if (busy) return;
    const payload = { domainId: projectSelect.value, ...(repositorySelect.value ? { repositoryBindingId: repositorySelect.value } : {}), workflowId: workflowSelect.value, title: title.value.trim(), objective: objective.value.trim() };
    if (brief?.conversation) payload.conversation = brief.conversation;
    if (payload.workflowId === 'development') {
      if (!info || missingModules(info).length) return;
      if (!settings.box.hidden) payload.developerModel = settings.value();
      if (!goalField.hidden && goal.value.trim()) payload.implementationGoal = goal.value.trim();
      if (goal.required && !payload.implementationGoal) { goal.focus(); return; }
      if (!deliveryMode.parentElement.hidden) payload.deliveryMode = deliveryMode.value;
      Object.assign(payload, { expectedBase: info.base, expectedOutcome: expected.value, criteria: criteria.value.trim() });
    }
    if (!payload.title || !payload.objective) { formError.hidden = false; formError.textContent = 'Add a title and an objective to prepare work.'; return; }
    const issue = issues.find((i) => String(i.number) === issueSelect.value); if (issue) payload.issue = issue;
    busy = true; form.setAttribute('aria-busy', 'true'); formError.hidden = true; [...form.elements].forEach((node) => { node.disabled = true; }); close.disabled = true; submit.replaceChildren(el('span', { class: 'spinner small' }), 'Preparing context…');
    uploadStatus.hidden = false; uploadProgress.removeAttribute('value'); uploadLabel.textContent = 'Preparing the work request…';
    try {
      const selected = [...attachments.values()].sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
      if (selected.length) {
        payload.attachments = [];
        for (const [index, item] of selected.entries()) {
          uploadLabel.textContent = `Reading context file ${index + 1} of ${selected.length}: ${item.path}`;
          if (!encodedFiles.has(item.file)) encodedFiles.set(item.file, await fileBase64(item.file));
          payload.attachments.push({ path: item.path, contentBase64: encodedFiles.get(item.file) });
        }
      }
      const serialized = JSON.stringify(payload); if (pendingPayload !== serialized) { pendingPayload = serialized; pendingKey = crypto.randomUUID(); }
      submit.replaceChildren(el('span', { class: 'spinner small' }), 'Uploading work…');
      uploadLabel.textContent = 'Uploading the work request…'; uploadProgress.value = 0;
      const result = await uploadCase(serialized, pendingKey, (percent) => {
        if (percent === null) uploadProgress.removeAttribute('value'); else uploadProgress.value = percent;
        uploadLabel.textContent = percent === 100 ? 'Upload complete. Saving the work record…' : percent === null ? 'Uploading the work request…' : `Uploading the work request… ${percent}%`;
      });
      await reloadWorkspace(); dialog.close(); toast(result.duplicate ? 'Opened the existing work item.' : 'Work created. Preparation is underway.'); navigate('case', result.case.id); if (route().view === 'case' && route().id === result.case.id) render();
    } catch (error) { formError.hidden = false; formError.textContent = error.message; }
    finally { busy = false; form.setAttribute('aria-busy', 'false'); [...form.elements].forEach((node) => { node.disabled = false; }); close.disabled = false; uploadStatus.hidden = true; submit.replaceChildren('Prepare work', icon('arrow', 17)); updateSubmit(); }
  } },
  el('div', { class: 'dialog-top' }, el('div', {}, el('div', { class: 'eyebrow' }, 'FROM INTENTION TO ACTION'), el('h2', { id: 'new-work-title' }, 'What shall we work on?')), close),
  el('p', { class: 'dialog-description' }, 'Set a clear objective. An agent prepares the result; you decide whether it is ready.'),
  el('div', { class: 'form-row' }, field('Domain', 'new-project', projectSelect), field('Kind of work', 'new-workflow', workflowSelect)),
  field('Repository', 'new-repository', repositorySelect, el('p', { class: 'field-hint' }, 'Preparation uses only this explicitly selected repository binding.')),
  sourceBox, field('Start from an issue (optional)', 'new-issue', issueSelect, issueHint),
  field('Work title', 'new-title', title), goalField, field(brief ? 'Advisor brief' : 'The objective', 'new-objective', objective),
  field('Expected result', expected.id, expected), field('Delivery approach', deliveryMode.id, deliveryMode, deliveryHint), field('Acceptance criteria', criteria.id, criteria), settings.box, contextPicker, executor, uploadStatus, formError,
  el('div', { class: 'dialog-footer' }, el('span', {}, icon('shield', 15), 'Prepared in isolation. Reviewed by you.'), el('div', {}, cancel, submit)),
  );
  if (brief) {
    projectSelect.disabled = true;
    workflowSelect.disabled = true;
    title.value = brief.title; objective.value = brief.objective; criteria.value = brief.criteria;
    criteria.placeholder = 'What will prove the requested behavior works for a real user?';
  }
  dialog.replaceChildren(form); if (!dialog.open) dialog.showModal(); updateDomain();
}

async function boot() {
  try {
    const response = await fetch('/api/session', { credentials: 'same-origin', cache: 'no-store' });
    if (!response.ok) throw new Error('The local session could not be opened. Check that the Home Lab server is running.');
    state.token = (await response.json()).token;
    await reloadWorkspace(); render();
  } catch (error) { $('#main').replaceChildren(el('div', { class: 'page' }, heading('HOME LAB', 'Let’s get connected.', 'This workspace connects to your local Home Lab server.'), errorPanel(error, boot))); }
}
window.addEventListener('hashchange', () => { setNavigation(false); if (state.loaded) { render(); $('#main').focus({ preventScroll: true }); window.scrollTo(0, 0); } });
window.matchMedia('(max-width: 740px)').addEventListener('change', syncNavigation);
document.addEventListener('keydown', (event) => { if (event.key === 'Escape' && document.body.classList.contains('nav-open')) { setNavigation(false); $('.mobile-menu')?.focus(); } });
$('.skip-link').addEventListener('click', (event) => { event.preventDefault(); $('#main').focus(); });
$('#new-work-dialog').addEventListener('click', (event) => { if (event.target === event.currentTarget && $('#new-work-dialog form')?.getAttribute('aria-busy') !== 'true') event.currentTarget.close(); });
$('#new-work-dialog').addEventListener('cancel', (event) => { if ($('#new-work-dialog form')?.getAttribute('aria-busy') === 'true') event.preventDefault(); });
$('#new-work-dialog').addEventListener('close', () => { if (state.loaded && route().view !== 'case') render(); });
$('#setup-dialog').addEventListener('click', (event) => { if (event.target === event.currentTarget && event.currentTarget.getAttribute('aria-busy') !== 'true') event.currentTarget.close(); });
$('#setup-dialog').addEventListener('cancel', (event) => { if (event.currentTarget.getAttribute('aria-busy') === 'true') event.preventDefault(); });
$('#setup-dialog').addEventListener('close', async event => {
  if (!state.loaded || event.currentTarget.open) return;
  if (event.currentTarget.returnValue === 'workspace-ready') {
    renderChrome();
    return;
  }
  try {
    const hub = $('.work-hub');
    if (hub && !event.currentTarget.querySelector('form')) {
      await hub.checkChanges();
      return;
    }
    const changed = await reloadWorkspace();
    if (route().view !== 'case') render();
    else if (changed) await showCase(route().id, true);
  } catch (error) { toast(error.message, true); }
});
// A push outside Home Lab does not change the Case revision.
function refreshReviewSource() {
  if (!document.hidden && !document.querySelector('dialog[open]')) $('.attempt-panel [data-watch-source]')?.click();
}
document.addEventListener('visibilitychange', () => {
  if (!document.hidden) { refresh(); refreshReviewSource(); }
});
setInterval(refreshReviewSource, 60_000);
setInterval(refresh, 3000);
boot();
