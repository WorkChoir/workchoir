import { readFile } from 'node:fs/promises';
import { AppError, digest } from './store.mjs';
import { workflowDigest } from './domain-workflows.mjs';
import { isDesigner } from './design-output.mjs';
import { normalizeAttachments, readAttachment, contextLimits } from './attachments.mjs';
import { phased, revisionTarget } from './delivery.mjs';
import { outcome } from './development.mjs';

export const clients = ['Web', 'Android', 'iOS', 'Desktop', 'Other'];
function ensure(condition, message, code = 'design_handoff') {
  if (!condition) throw new AppError(409, code, message);
}
function currentSteps(run) {
  return run.definition.steps.filter(s => s.kind === 'agent').map((step, index) => {
    const result = run.results.findLast(r => r.stepId === step.id);
    ensure(result && workflowDigest(result.output) === result.outputDigest, 'The recorded handoff changed. Refresh the review.');
    return { step, result, folder: 'step-' + (index + 1) };
  });
}
function reviewKey(run) {
  return workflowDigest({ runId: run.id, workflowDigest: run.workflowDigest, reworkCount: run.reworkCount,
    results: run.results.map(({ handoffId, outputDigest }) => ({ handoffId, outputDigest })) });
}
function direction(platform, run, requested) {
  const { step, result } = currentSteps(run).at(-1);
  const agent = platform.get('agents', step.agentId);
  ensure(isDesigner(agent) && agent.domainId === run.domainId, 'The last handoff must be a Designer in this Domain.');
  const supplement = platform.list('reviewImages').find(r => r.runId === run.id && r.domainId === run.domainId &&
    r.handoffId === result.handoffId && r.reviewDigest === reviewKey(run));
  const images = (supplement?.files ?? result.output.artifacts ?? []).filter(f => f.design);
  const choices = images.filter(f => f.design.viewport === 'desktop');
  const chosen = requested ? choices.find(f => f.id === requested) : choices.length === 1 && choices[0];
  ensure(chosen, 'Select one of the reviewed design directions for the Developer.', 'direction_required');
  const pair = images.filter(f => f.design.title === chosen.design.title);
  ensure(pair.length === 2 && pair.some(f => f.design.viewport === 'mobile'), 'The chosen direction needs both desktop and mobile images.');
  return { pair, title: chosen.design.title, id: chosen.id, illustrated: Boolean(supplement) };
}

async function designContext(platform, run, selection, route, prior, store) {
  const decision = run.decisions.at(-1);
  ensure(run.status === 'accepted' && decision?.choice === 'accept' && decision.actionDigest === reviewKey(run) &&
    decision.actionDigest === route.actionDigest && run.revision === route.runRevision, 'The accepted design changed.');
  const files = [], seen = new Set(), steps = [];
  let total = 0;
  const add = (path, content) => {
    total += content.length;
    ensure(total <= contextLimits.maxTotalBytes && files.length < contextLimits.maxFiles, 'Design context exceeds the Case limit. Narrow the handoff.');
    files.push({ path, contentBase64: content.toString('base64') });
  };
  if (prior?.contextBundle) {
    for (const [i, file] of prior.contextBundle.files.entries()) add(file.path, readAttachment(store, prior.contextBundle, i).content);
  }
  const folder = 'design-' + run.id.slice(-12) + '/';
  async function copy(file, path) {
    const stored = platform.get('workflowArtifacts', file.id);
    ensure(stored.domainId === run.domainId && file.domainId === run.domainId && stored.sha256 === file.sha256 &&
      stored.size === file.size && stored.mediaType === file.mediaType, 'Design artifact metadata changed.');
    const content = await readFile(stored.path);
    ensure(content.length === file.size && digest(content) === file.sha256, 'A design file changed after review.', 'artifact_changed');
    add(folder + path, content);
  }
  for (const { step, result, folder: stepFolder } of currentSteps(run)) {
    const handoff = platform.get('handoffs', result.handoffId);
    ensure(handoff.status === 'admitted' && handoff.domainId === run.domainId && handoff.runId === run.id &&
      handoff.sourceStepId === step.id && handoff.outputDigest === result.outputDigest &&
      workflowDigest(handoff.output) === result.outputDigest, 'The accepted design is missing a verified step.');
    const paths = [];
    for (const f of result.output.artifacts ?? []) {
      if (f.mediaType.startsWith('image/') || seen.has(f.sha256)) continue;
      seen.add(f.sha256);
      const path = stepFolder + '/' + f.name;
      await copy(f, path);
      paths.push(path);
    }
    steps.push({ name: step.name, summary: result.output.summary, limitations: result.output.limitations,
      questions: result.output.openQuestions, handoffId: result.handoffId, paths });
  }
  for (const f of selection.pair) await copy(f, 'selected/' + f.name);
  const source = { runId: run.id, actionDigest: decision.actionDigest, direction: selection.title,
    squadId: route.squadId, clients: route.clients, requestCaseId: route.requestCaseId };
  const manifest = { ...source, objective: run.definition.objective, ownerNote: decision.note, acceptedAt: decision.at,
    illustrated: selection.illustrated, images: selection.pair.map(f => 'selected/' + f.name), steps };
  add(folder + 'decision.json', Buffer.from(JSON.stringify(manifest, null, 2)));
  const context = normalizeAttachments(files);
  const goal = [
    'Plan the complete implementation of the accepted design “' + selection.title + '” for ' + route.clients.join(', ') + '.',
    'Owner comment (preserve all requirements): ' + (decision.note || 'No additional changes.'),
    'Read ' + folder + 'decision.json, both selected views and all supporting files. Use the final brief and its token and content contracts over earlier drafts. Other directions in the research are comparisons only.',
    'Inspect the existing system and UI. Map the approved journey to architecture, design tokens, reusable components, interaction states, data contracts, accessibility, responsive behavior and tests. Preserve supported behavior. Verify original sources and flag missing evidence and unresolved copy for owner review. Never invent claims or mark untested criteria as passed.',
    'Cover every requirement in the change plan. Use exact tracked paths for research citations. Separate implementation approval is required.',
    'Original design objective: ' + run.definition.objective.slice(0, 1800)
  ].join('\n');
  return { ...context, source, goal, criteria: 'Trace each decision and owner requirement to a component or system change and a validation step. Cover the selected views, supported themes and accessible interactions. Test the end-to-end journey and document evidence gaps. Keep code, PR and publishing approvals separate.' };
}

export class DevelopmentSquads {
  constructor({ platform, store, domains, workflows, delivery, executor }) {
    Object.assign(this, { platform, store, domains, workflows, delivery, executor });
    this.active = new Map();
  }
  teams() {
    const configured = this.platform.list('squads').filter(s => s.kind === 'development');
    const designers = this.platform.list('agents').filter(a => isDesigner(a) && a.state === 'active' && !a.guideOnly);
    return this.domains.list().flatMap(domain => {
      const agents = designers.filter(a => a.domainId === domain.id);
      return domain.resources.filter(r => r.kind === 'repository').flatMap(repo => {
        const saved = configured.find(s => s.domainId === domain.id && s.repositoryBindingId === repo.id);
        if (saved) return [saved];
        const targets = repo.clients?.length ? repo.clients : domain.publishing?.repositoryBindingId === repo.id ? ['Web'] : [];
        if (!targets.length) return [];
        return [{ id: 'development:' + domain.id + ':' + repo.id, kind: 'development', domainId: domain.id,
          name: 'Development', repositoryBindingId: repo.id, clients: targets, automatic: true, revision: 0,
          designerId: agents.length === 1 ? agents[0].id : null }];
      });
    });
  }
  configure(domainId, input) {
    const repo = this.domains.repository(domainId, input.repositoryBindingId);
    ensure(Array.isArray(input.clients) && input.clients.length && input.clients.every(c => clients.includes(c)), 'Choose a supported client.');
    if (input.designerId) {
      const a = this.platform.get('agents', input.designerId);
      ensure(a.domainId === domainId && isDesigner(a) && a.state === 'active' && !a.guideOnly, 'Choose an active Designer from this Domain.');
    }
    const current = this.teams().find(t => t.domainId === domainId && t.repositoryBindingId === repo.repositoryBindingId);
    ensure((current?.revision ?? 0) === input.expectedRevision, 'The Squad changed. Refresh and retry.');
    const data = { domainId, kind: 'development', name: 'Development', repositoryBindingId: repo.repositoryBindingId,
      clients: [...new Set(input.clients)], designerId: input.designerId || null };
    return current?.revision ? this.platform.put('squads', { ...current, ...data }, current.revision)
      : this.platform.create('squads', data, 'development:' + domainId + ':' + repo.repositoryBindingId);
  }
  team(domainId, repositoryBindingId) {
    const valid = this.teams().filter(t => t.domainId === domainId && (!repositoryBindingId || t.repositoryBindingId === repositoryBindingId));
    ensure(valid.length === 1, 'Choose a client repository in the Development Squad.');
    return valid[0];
  }
  review(runId, input, alreadyAccepted = false) {
    return this.platform.transaction(() => {
      const run = this.workflows.getRun(runId);
      const last = run.definition.steps.at(-2);
      const design = last && isDesigner(this.platform.get('agents', last.agentId));
      const request = this.platform.list('designRequests').find(r => r.runId === runId && r.domainId === run.domainId);
      const route = this.platform.list('designRoutes').find(r => r.id === runId);
      if (alreadyAccepted) {
        ensure(run.status === 'accepted' && run.revision === input.expectedRevision &&
          run.decisions.at(-1)?.actionDigest === input.actionDigest, 'Refresh the accepted design before starting planning.');
        if (route && route.status !== 'blocked') return { run, route };
      } else if (input.choice !== 'accept' || input.designOnly === true || !design ||
        !this.teams().some(t => t.domainId === run.domainId) || run.results.some(r => r.output.preparedCaseId) ||
        run.results.at(-1)?.output?.requiresCode === false && !request && !input.startPlanning) {
        return { run: this.workflows.review(runId, input) };
      }
      const team = this.team(run.domainId, request?.repositoryBindingId || input.repositoryBindingId);
      const repo = this.domains.repository(run.domainId, team.repositoryBindingId);
      const chosen = direction(this.platform, run, input.directionId);
      const accepted = alreadyAccepted ? run : this.workflows.review(runId, input);
      const data = { domainId: run.domainId, squadId: team.id, clients: team.clients, repositoryBindingId: team.repositoryBindingId,
        bindingDigest: repo.bindingDigest, directionId: chosen.id, title: chosen.title, actionDigest: input.actionDigest,
        runRevision: accepted.revision, requestCaseId: request?.caseId, status: 'pending' };
      const saved = route ? this.platform.put('designRoutes', { ...route, ...data, message: null }, route.revision)
        : this.platform.create('designRoutes', data, run.id);
      return { run: accepted, route: saved };
    });
  }
  dispatch(id) {
    if (this.active.has(id)) return this.active.get(id);
    const task = this.prepare(id).finally(() => this.active.delete(id));
    this.active.set(id, task);
    return task;
  }
  async prepare(id) {
    const route = this.platform.get('designRoutes', id);
    if (route.status !== 'pending') return route;
    const finish = patch => this.platform.put('designRoutes', { ...route, ...patch }, route.revision);
    try {
      // The Case and platform journals are separate. Recover a committed Case
      // before repeating preflight if the process stopped between the writes.
      const existing = this.store.list().find(c => c.designSource?.runId === id && !c.deliveryPart &&
        (c.domainId ?? c.projectId) === route.domainId);
      if (existing) this.store.assertCurrent(existing.id);
      if (existing) return finish({ status: 'linked', caseId: existing.id });
      this.delivery.requireWorker();
      const run = this.workflows.getRun(id);
      const repo = this.domains.repository(run.domainId, route.repositoryBindingId);
      ensure(repo.bindingDigest === route.bindingDigest && repo.id === route.domainId, 'The target repository changed. Review the binding again.');
      const request = route.requestCaseId && this.platform.get('designRequests', route.requestCaseId);
      const prior = request && this.store.get(request.caseId);
      if (prior) {
        ensure((prior.domainId ?? prior.projectId) === route.domainId && request.domainId === route.domainId,
          'The requesting Case and design must belong to this Domain.');
        this.store.assertCurrent(prior.id);
      }
      const chosen = direction(this.platform, run, route.directionId);
      const design = await designContext(this.platform, run, chosen, route, prior, this.store);
      const mode = { workflowId: 'development', expectedOutcome: 'implementation', deliveryMode: 'phased' };
      phased(repo, mode);
      const source = await this.executor.sources.inspect(repo);
      ensure(!source.dependencies?.some(d => !d.available), 'Restore the pinned dependencies before planning.');
      let record;
      if (request) {
        const parent = prior.deliveryPart ? this.store.get(prior.deliveryPart.parentId) : prior;
        const revise = prior.deliveryPart && revisionTarget(parent, this.store);
        ensure(request.runId === id && prior.revision === request.caseRevision && prior.projectId === repo.id &&
          prior.status === 'waiting_answer' && prior.bindingDigest === repo.bindingDigest &&
          (!prior.deliveryPart || revise?.changeId === prior.id), 'The requesting Case changed. Check its current plan before continuing.');
        record = await this.delivery.startFrom(parent.id, { expectedRevision: parent.revision, expectedBase: source.base,
          ...(revise && { revise }), note: ('Use the reviewed Designer response to “' + prior.designQuestion + '”. ' + chosen.title + '. ' +
            run.decisions.at(-1).note).slice(0, 2000) }, design);
      } else {
        const task = { ...mode, ...outcome({ ...mode, expectedBase: source.base, criteria: design.criteria }),
          projectId: repo.id, domainId: repo.id, repositoryBindingId: repo.repositoryBindingId, bindingDigest: repo.bindingDigest,
          title: (chosen.title + ' · ' + run.definition.name).slice(0, 250), objective: design.goal, issue: null,
          executor: repo.executor, context: 'project-work', policy: 'prepare-only-v1', contextBundle: design.bundle, designSource: design.source };
        const receipt = this.store.create(task, 'design-run-' + digest(id), () => {
          this.delivery.checkCapacity();
          this.store.saveContextFiles(design.files);
        });
        record = receipt.record;
        if (!receipt.duplicate) this.executor.enqueue(record.id);
      }
      return finish({ status: 'linked', caseId: record.id });
    } catch (error) {
      return finish({ status: 'blocked', message: error instanceof AppError ? error.message : 'Planning could not start. Check the repository and design files, then retry.' });
    }
  }

  // Only a verified, stopped Developer can ask for design. A workflow input
  // claiming a Case ID does not authorize a return path.
  requestDesign(c) {
    this.store.assertCurrent(c.id);
    ensure(c.status === 'waiting_answer' && c.designQuestion && (c.designSource?.rounds ?? 0) < 2 && !c.workflowRunId && !c.article &&
      c.workflowId === 'development' && c.context === 'project-work', 'This Case has no outstanding design question.');
    const team = this.team(c.projectId, c.repositoryBindingId);
    ensure(team.designerId, 'Choose an active Designer in the Development Squad.');
    const designer = this.platform.get('agents', team.designerId);
    ensure(designer.domainId === c.projectId && isDesigner(designer) && designer.state === 'active' && !designer.guideOnly,
      'The assigned Designer is unavailable. Check your Development Squad.');
    const repo = this.domains.repository(c.projectId, team.repositoryBindingId);
    ensure(repo.bindingDigest === c.bindingDigest && repo.enabled, 'The original repository must still be active.');
    return this.platform.transaction(() => {
      const previous = this.platform.list('designRequests').find(r => r.caseId === c.id);
      if (previous?.runId) return previous;
      const workflow = {
        domainId: c.projectId, name: 'Development · Design clarification',
        objective: 'Resolve the Developer question in context.json input. Limit the response to this client experience and the original scope.',
        steps: [{ id: 'clarify', agentId: designer.id, name: 'Resolve design question',
          capabilities: ['context.read', 'artifact.write'],
          instructions: 'Use input.question, objective, criteria, currentChange and approvedDirection. Provide the missing decision, updated component states, tokens and testable acceptance criteria. Show the proposed change on desktop and mobile. Attach a Markdown specification. Do not write code or publish.',
          outputContract: { mediaTypes: ['text/markdown', 'application/json', 'image/png'], requiredFields: ['summary'] } },
        { id: 'review', kind: 'owner-review', name: 'Approve response' }]
      };
      const pin = this.workflows.preview(workflow);
      ensure(pin.valid, pin.errors.map(e => e.message).join(' '));
      const template = this.platform.list('workflows').find(w => w.domainId === c.projectId && w.activeDigest === pin.digest);
      let workflowId = template?.id;
      if (!workflowId) {
        const draft = this.workflows.saveDraft(workflow);
        workflowId = this.workflows.activate(draft.id, { expectedRevision: draft.revision, previewDigest: pin.digest }).id;
      }
      const input = { question: c.designQuestion, clients: team.clients, objective: c.objective, criteria: c.criteria,
        findings: c.research?.findings?.slice(0, 4000), repositorySources: c.research?.sources,
        previousFeedback: c.feedback, currentChange: c.deliveryPart?.change, approvedDirection: c.designSource?.direction,
        requestedBy: c.id, originalBase: c.baseCommit };
      const run = this.workflows.start(workflowId, { idempotencyKey: 'design-' + c.id, input });
      const link = { caseId: c.id, caseRevision: c.revision, runId: run.id, squadId: team.id, domainId: c.projectId,
        repositoryBindingId: team.repositoryBindingId, status: 'requested' };
      return previous ? this.platform.put('designRequests', { ...previous, ...link, message: null }, previous.revision)
        : this.platform.create('designRequests', link, c.id);
    });
  }
  tick() {
    for (const route of this.platform.list('designRoutes')) if (route.status === 'pending') this.dispatch(route.id);
    const pending = this.store.designQuestions();
    if (!pending.length) return;
    const seen = new Set(this.platform.list('designRequests').map(r => r.caseId));
    for (const c of pending) {
      if (!c.designQuestion || c.status !== 'waiting_answer' || seen.has(c.id)) continue;
      const links = this.store.links(c.id);
      if (links.historyConflict || links.continuedBy) continue;
      try { this.requestDesign(c); } catch (error) {
        this.platform.create('designRequests', { caseId: c.id, domainId: c.projectId, status: 'blocked',
          message: error instanceof AppError ? error.message : 'Check the Development Squad and retry.' }, c.id);
      }
    }
  }
}
