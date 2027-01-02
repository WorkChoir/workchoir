import { AppError, digest } from './store.mjs';
import { shortText } from './domains.mjs';
import { confirmedOutcome, requirePriorMerge } from './delivery.mjs';
import { GitHubReleaseAdapter } from './github-release.mjs';
import { publicSourceUrl } from './research-sources.mjs';
import { caseFor } from './planning-progress.mjs';
import { checkWeb } from './outcome-web.mjs';

const requireThat = (ok, message, status = 400) => {
  if (!ok) throw new AppError(status, 'outcome_check', message);
};
const current = (ok, message = 'The check or work changed. Reload before continuing.') => requireThat(ok, message, 409);
const found = ok => requireThat(ok, 'The requested check or work is unavailable.', 404);
const stamp = () => new Date().toISOString();
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9.:_-]{0,159}$/.test(id);
const domainOf = row => row.domainId ?? row.projectId;
const unknown = { status: 'unknown', reason: 'No observation yet.', nextAction: 'Check the expected result.' };
const stale = { status: 'stale', reason: 'The decision, evidence or access changed.', nextAction: 'Review the requirement and check again.' };

function targets(config) {
  requireThat(Array.isArray(config) && config.length <= 100, 'Provide at most 100 host targets.');
  const ids = new Set();
  return config.map(({ id, domainId, url, environment = 'production', repositoryBindingId, toolId, browser = false, pages = false }) => {
    const page = publicSourceUrl(url);
    requireThat(validId(id) && !ids.has(id) && validId(domainId) && page.href.length <= 1000 && !page.search &&
      typeof browser === 'boolean' && typeof pages === 'boolean' && (toolId === undefined || validId(toolId)) &&
      (repositoryBindingId === undefined || validId(repositoryBindingId)) && (!toolId && !pages || repositoryBindingId) && !(toolId && pages),
    'Choose a unique target ID, Domain and exact public URL. Revision sources need a repository.');
    ids.add(id);
    return { id, domainId, url: page.href, repositoryBindingId, environment: shortText(environment, 'Environment', 100),
      toolId, browser, pages };
  });
}

// Bind accepted evidence to the decision and merge, not to unrelated Case
// bookkeeping such as a local checkout sync or an owner opening the history.
function revisionOf(cases, record) {
  let merge;
  try {
    merge = record.deliveryMode === 'phased' ? confirmedOutcome(record, cases) : requirePriorMerge(record);
  } catch (error) {
    if (error.code !== 'merge_unverified') throw error;
  }
  return { merge, pin: digest([record.id, record.bindingDigest, record.planDigest, record.planApproval?.actionDigest,
    record.evidence?.digest, record.decision?.actionDigest, record.decision?.choice, merge]) };
}

export class OutcomeChecks {
  constructor({ store, cases, planning, domains, teamTools, options = {} }) {
    Object.assign(this, { store, cases, planning, domains, teamTools });
    this.targets = targets(options.targets ?? []);
    this.github = options.github ?? new GitHubReleaseAdapter();
    this.readPage = options.readPage;
    this.inFlight = new Set();
  }

  subject(input, historical = false) {
    const { domainId, caseId, outcomeId, stageId, deliverableId } = input;
    requireThat(validId(domainId) && (validId(caseId) ? outcomeId === undefined && stageId === undefined && deliverableId === undefined
      : caseId === undefined && validId(outcomeId) && validId(stageId) && (deliverableId === undefined || validId(deliverableId))), 'Select a Case or Lifecycle Stage.');
    found(this.domains.get(domainId).enabled !== false);
    if (caseId) {
      const row = this.cases.get(caseId);
      found(domainOf(row) === domainId);
      const links = this.cases.links(caseId);
      const readOnly = Boolean(links.continuedBy || links.historyConflict);
      if (readOnly && !historical) this.cases.assertCurrent(caseId);
      const revision = revisionOf(this.cases, row);
      const version = row.deliveryMode === 'phased' ? digest([row.revision, revision.pin]) : row.revision;
      return { ref: { domainId, caseId }, row, readOnly, version, ...revision };
    }
    const row = this.store.get('outcomes', outcomeId);
    const stage = row.stages?.find(item => item.id === stageId);
    found(row.domainId === domainId && stage && (!deliverableId || stage.deliverables.some(item => item.id === deliverableId)));
    this.planning.idea(domainId, row.ideaId); // Recheck upstream ticket and Guide access.
    const linked = stage.caseIds.map(id => revisionOf(this.cases, caseFor(this, domainId, id)).pin);
    const pin = digest([row.activeRevisionId, stage.id, stage.attempt, deliverableId, linked.sort()]);
    // A linked retry can replace a Developer Case without rewriting the Stage.
    const version = linked.length ? digest([row.revision, pin]) : row.revision;
    return { ref: { domainId, outcomeId, stageId, deliverableId }, row, stage, pin, version };
  }

  resolve(check, subject) {
    if (check.method !== 'web') return { pin: subject.pin };
    const target = this.targets.find(t => t.id === check.targetId && t.domainId === check.domainId);
    current(target, 'The approved target is unavailable. Review the check settings.');
    let repository, bindingDigest;
    if (check.requireRevision) {
      requireThat(target.repositoryBindingId, 'This target has no GitHub binding.');
      const binding = this.domains.repository(check.domainId, target.repositoryBindingId);
      repository = binding.githubRepository;
      bindingDigest = binding.bindingDigest;
      requireThat(typeof repository === 'string' && /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(repository)
        && !repository.endsWith('/.') && !repository.endsWith('/..'), 'Configure a GitHub repository for this target.');
      if (check.caseId) {
        current((!subject.row.repositoryBindingId || subject.row.repositoryBindingId === target.repositoryBindingId) &&
          (!subject.row.bindingDigest || subject.row.bindingDigest === bindingDigest), 'The Case and target must use the same repository.');
        current(!check.pullNumber || !(subject.row.release || subject.row.deliveryMode === 'phased'),
          'Use the approved Case merge for this check.');
      } else requireThat(check.pullNumber, 'Provide the GitHub pull request for this Stage.');
      if (target.toolId) {
        const tool = this.teamTools.authorize(check.domainId, check.agentId, target.toolId, check.grantRevision);
        requireThat(tool.kind === 'vercel' && tool.target === new URL(target.url).hostname, 'Choose a grant for this exact production host.', 403);
      }
    }
    const binding = digest({ target, bindingDigest, agentId: check.agentId, grantRevision: check.grantRevision });
    return { target, binding, repository, merge: subject.merge, pin: digest([binding, subject.pin]) };
  }

  definition(input, subject) {
    requireThat(['manual', 'web'].includes(input.method) && typeof (input.required ?? true) === 'boolean', 'Choose a check method and requirement.');
    const check = { ...subject.ref, title: shortText(input.title, 'Check name', 150),
      expected: shortText(input.expected, 'Expected result', 500).replace(/\s+/gu, ' '),
      method: input.method, required: input.required ?? true };
    if (check.method === 'web') {
      requireThat(input.requireRevision === undefined || typeof input.requireRevision === 'boolean', 'Choose whether deployment proof is required.');
      check.targetId = shortText(input.targetId, 'Target ID', 160);
      check.requireRevision = input.requireRevision === true;
      if (check.requireRevision && input.pullNumber !== undefined) {
        requireThat(Number.isSafeInteger(input.pullNumber) && input.pullNumber > 0, 'Use a positive GitHub pull request number.');
        check.pullNumber = input.pullNumber;
      }
      if (check.requireRevision && this.targets.some(t => t.id === check.targetId && t.toolId)) {
        requireThat(validId(input.agentId) && Number.isSafeInteger(input.grantRevision), 'Select an active production read grant.', 403);
        Object.assign(check, { agentId: input.agentId, grantRevision: input.grantRevision });
      }
      const { target, binding } = this.resolve(check, subject);
      Object.assign(check, { binding, url: target.url });
    }
    return check;
  }

  historicalObservation(check, item, subject) {
    // Reauthorize the original scope. Revising a requirement can change the
    // target, revision source or grant, but must never transfer access.
    if (item.method === 'manual') return item;
    try {
      const { method, targetId, requireRevision, pullNumber, agentId, grantRevision } = item;
      const scope = this.resolve({ ...check, method, targetId, requireRevision, pullNumber, agentId, grantRevision }, subject);
      if (scope.binding && item.binding === scope.binding) return item;
    } catch (error) { if (!error.status) throw error; }
    return { observedAt: item.observedAt, status: 'stale', reason: 'Prior scope withheld.' };
  }

  visible(check, subject, history = false) {
    const { observations, pending, binding, revisions, ...view } = check;
    let scope;
    try { scope = this.resolve(check, subject); }
    catch (error) { if (!error.status) throw error; }
    const canRead = scope && scope.binding === binding;
    const latest = observations.at(-1);
    let status = unknown;
    if (subject.readOnly) status = { status: 'stale', reason: 'This Case is historical or has competing continuations.', nextAction: 'Inspect the work thread.' };
    else if (!canRead || (latest && latest.pin !== scope.pin)) status = stale;
    else if (pending) status = { status: 'unknown', reason: 'A new observation is unconfirmed.', nextAction: 'Wait for the read or check again after a restart.' };
    else if (latest) status = { status: latest.status, reason: latest.reason, nextAction: latest.nextAction, observedAt: latest.observedAt, facts: latest.facts };
    // The workspace summary is shared across screens. Keep free-form owner
    // evidence and revision notes in the authenticated detail view.
    if (!history && status.observedAt && (latest.method === 'manual' || latest.revised)) {
      status.reason = latest.revised ? 'Expectation revised. Check again.' : 'Owner observation recorded. See History for the evidence.';
    }
    return { ...view, ...status, readOnly: subject.readOnly, accessChanged: !canRead, subjectRevision: subject.version,
      observationCount: observations.length, ...(history && { revisions: canRead ? revisions : undefined,
        observations: observations.map(item => this.historicalObservation(check, item, subject)) }) };
  }

  get(id, domainId) {
    found(validId(id));
    const check = this.store.get('outcomeChecks', id);
    found(check.domainId === domainId);
    return { check, subject: this.subject(check) };
  }

  snapshot() {
    const outcomeChecks = [];
    for (const check of this.store.list('outcomeChecks')) {
      try { outcomeChecks.push(this.visible(check, this.subject(check, true))); }
      catch (error) { if (![403, 404, 409, 422].includes(error.status)) throw error; }
    }
    const outcomeTargets = this.targets.map(t => ({ ...t,
      grants: t.toolId ? this.teamTools.choices(t.domainId).filter(grant => grant.id === t.toolId && grant.target === new URL(t.url).hostname) : [] }));
    return { outcomeChecks, outcomeTargets };
  }

  // This guard only adds constraints. A check never accepts a patch, approves a
  // Stage, confirms an article publication, authorizes a merge or closes a Case.
  assertReady({ caseId, outcomeId, stageId }) {
    const linked = new Set();
    const stages = new Set();
    if (caseId) linked.add(caseId);
    if (outcomeId) {
      const outcome = this.store.get('outcomes', outcomeId);
      for (const stage of outcome.stages) {
        if ((stageId && stage.id !== stageId) || stage.status === 'skipped') continue;
        stages.add(stage.id);
        for (const id of stage.caseIds) linked.add(caseFor(this, outcome.domainId, id).id);
      }
    }
    for (const id of linked) {
      const item = this.cases.get(id);
      if (item.deliveryMode === 'phased') for (const part of this.cases.deliveryParts(id)) linked.add(part.id);
      this.cases.assertCurrent(id);
    }
    for (const check of this.store.list('outcomeChecks')) {
      if (!check.required || !(linked.has(check.caseId) || (outcomeId && check.outcomeId === outcomeId && stages.has(check.stageId)))) continue;
      const view = this.visible(check, this.subject(check));
      current(view.status === 'match', 'Required check “' + check.title + '” is ' + view.status + '. ' + view.nextAction);
    }
  }

  observe(check, result, scope) {
    const entry = { ...result, method: check.method, actor: 'local-owner', pin: scope.pin, binding: scope.binding,
      expected: check.expected, required: check.required, recordedAt: stamp(),
      ...(check.method === 'web' && { requireRevision: check.requireRevision, targetId: check.targetId,
        pullNumber: check.pullNumber, agentId: check.agentId, grantRevision: check.grantRevision }) };
    return this.store.put('outcomeChecks', { ...check, pending: false, observations: [...check.observations, entry] }, check.revision);
  }

  admit(input) {
    const { action, expectedRevision } = input;
    if (action === 'create') {
      const subject = this.subject(input);
      current(expectedRevision === subject.row.revision);
      const check = this.definition(input, subject);
      return { id: this.store.create('outcomeChecks', { ...check, observations: [] }).id };
    }
    const { check, subject } = this.get(input.checkId, input.domainId);
    current(check.revision === expectedRevision && !this.inFlight.has(check.id));
    current(input.expectedSubjectRevision === subject.version);
    if (action === 'revise') {
      const definition = this.definition(input, subject);
      const note = shortText(input.note, 'Reason for revision', 1000);
      const revisions = [...(check.revisions ?? []), { title: check.title, expected: check.expected, required: check.required,
        method: check.method, note, at: stamp(), actor: 'local-owner' }];
      // put() is a merge. Explicitly clear any former grant or target on a method change.
      const revised = { ...check, binding: undefined, targetId: undefined, requireRevision: undefined, agentId: undefined,
        grantRevision: undefined, pullNumber: undefined, url: undefined, ...definition, revisions };
      this.observe(revised, { ...unknown, revised: true, reason: 'Expectation revised. ' + note, observedAt: stamp() }, this.resolve(revised, subject));
      return { id: check.id };
    }
    const scope = this.resolve(check, subject);
    current(scope.binding === check.binding, 'The target changed. Review the check settings.');
    if (action === 'record') {
      requireThat(check.method === 'manual' && ['match', 'mismatch', 'unknown'].includes(input.status), 'Only manual checks accept owner observations.');
      const observedAt = input.observedAt ?? stamp();
      requireThat(typeof observedAt === 'string' && /^\d{4}-\d{2}-\d{2}T.+(Z|[+-]\d\d:\d\d)$/.test(observedAt) &&
        Date.parse(observedAt) <= Date.now() && (!check.observations.length || Date.parse(observedAt) >= Date.parse(check.observations.at(-1).observedAt)),
      'Use a valid observation time at or after the last observation, up to now.');
      const reason = shortText(input.note, 'Observed evidence', 2000);
      this.observe(check, { status: input.status, reason, observedAt: new Date(observedAt).toISOString(),
        nextAction: input.status === 'match' ? 'Review remaining requirements.' : 'Gather the missing evidence and record another observation.' }, scope);
      return { id: check.id };
    }
    requireThat(action === 'read' && check.method === 'web' && input.approved === true, 'Confirm the scoped public read.', 403);
    const pending = this.store.put('outcomeChecks', { ...check, pending: true }, expectedRevision);
    return { id: pending.id, revision: pending.revision, pin: scope.pin };
  }

  async command(input, key) {
    requireThat(input && typeof input === 'object' && typeof key === 'string' && /^[\w.:-]{8,160}$/.test(key), 'Provide a check and a unique command key.');
    const { result, duplicate } = this.store.command('check:' + key, input, () => this.admit(input));
    if (!duplicate && input.action === 'read') {
      this.inFlight.add(result.id);
      try {
        const { check, subject } = this.get(result.id, input.domainId);
        const scope = this.resolve(check, subject);
        const { images, ...observation } = await checkWeb({ ...scope, check, github: this.github, teamTools: this.teamTools, readPage: this.readPage });
        this.store.transaction(() => {
          const latest = this.get(check.id, input.domainId);
          current(latest.check.revision === result.revision && this.resolve(latest.check, latest.subject).pin === result.pin);
          if (images?.length) {
            observation.captures = images.map(({ width, sha256, content }) => ({
              width, sha256, id: this.store.create('outcomeImages', { checkId: check.id, content }).id }));
            this.store.pruneRecords('outcomeImages', 40);
          }
          this.observe(check, { ...observation, observedAt: stamp() }, scope);
        });
      } finally { this.inFlight.delete(result.id); }
    }
    const { check, subject } = this.get(result.id, input.domainId);
    return { check: this.visible(check, subject, true), duplicate };
  }

  async handle(request, pathname, { body, json, response }) {
    if (request.method === 'POST' && pathname === '/api/outcome-checks') {
      json(response, 200, await this.command(await body(request), request.headers['idempotency-key']));
      return true;
    }
    const match = pathname.match(/^\/api\/outcome-checks\/([\w-]+)(?:\/([\w-]+))?$/);
    if (request.method !== 'GET' || !match) return false;
    const check = this.store.get('outcomeChecks', match[1]);
    const view = this.visible(check, this.subject(check, true), true);
    if (match[2]) {
      const capture = view.observations.flatMap(row => row.captures ?? []).find(image => image.id === match[2]);
      found(capture);
      const image = this.store.get('outcomeImages', capture.id);
      found(image.checkId === check.id && digest(Buffer.from(image.content, 'base64')) === capture.sha256);
      json(response, 200, { content: image.content });
    } else json(response, 200, { check: view });
    return true;
  }
}
