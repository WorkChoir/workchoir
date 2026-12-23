import { BacklogSync } from './backlog-sync.mjs';
import { shortText } from './domains.mjs';
import { bound, collect as readSource, sourceSpec } from './guide-sources.mjs';
import { lifecycleTemplates } from './lifecycle-templates.mjs';
import { workflowDigest } from './domain-workflows.mjs';
import { check, normalizeDefinition, preview, scoped, suggest, unchanged } from './planning-definition.mjs';
import { progress, record, resetStages, startOutcome } from './planning-progress.mjs';

const conflict = (condition, message) => check(condition, message, 409, 'planning_conflict');
const optional = (input, max = 200) => shortText(input, 'Text', max, true);
const sameTicket = (a, b) => a?.source === b?.source && a?.repositoryBindingId === b?.repositoryBindingId &&
  a?.externalId === b?.externalId;
const sameIssue = (a, b) => Boolean(a.subject && a.issue && a.subject === b.subject && a.issue === b.issue);
const byPriority = (a, b) => (a.priority ?? 10000) - (b.priority ?? 10000);
const closed = idea => ['dismissed', 'completed'].includes(idea.status);
const commandActions = ['idea', 'update', 'import', 'refresh', 'relate', 'draft', 'activate', 'revoke', 'select', 'progress'];

// Only filter the response. A hidden source must never remove the target
// or rewrite the evidence captured when its owner selected it.
function filterReferences(record, canRead) {
  if (record.predecessorId && !canRead(record.predecessorId)) delete record.predecessorId;
  record.evidence = record.evidence.filter(entry => !entry.relatedIdeaId || canRead(entry.relatedIdeaId));
}

function priority(input) {
  check(input == null || (Number.isInteger(input) && input > 0 && input <= 9999), 'Use a priority between 1 and 9999.');
  return input ?? null;
}

function localTicket(ticket) {
  if (!ticket) return null;
  const source = shortText(ticket.source, 'Ticket source');
  check(source !== 'backlog', 'Use a previewed backlog source.');
  check(source !== 'github', 'Fetch GitHub tickets through a configured repository.');
  check(source !== 'markdown' || ticket.repositoryBindingId == null, 'Read linked Markdown from the repository.');
  return { source, externalId: shortText(ticket.externalId, 'Ticket ID', 200),
    title: shortText(ticket.title, 'Ticket title', 240), revision: shortText(ticket.revision, 'Ticket revision', 300) };
}

async function markdownTicket(domain, ref) {
  check(typeof ref.externalId === 'string' && /\.(md|markdown)$/i.test(ref.externalId) &&
    typeof ref.repositoryBindingId === 'string' && ref.repositoryBindingId &&
    ref.path == null && ref.repositoryPath == null && (ref.domainId == null || ref.domainId === domain.id),
  'Select a repository and provide a relative Markdown file path.');
  const spec = sourceSpec(domain, { kind: 'repository', repositoryBindingId: ref.repositoryBindingId, paths: [ref.externalId] });
  const snapshot = await readSource(null, domain, spec).catch(() => {
    // Git errors may contain the host path or command arguments.
    check(false, 'Choose a readable Markdown file committed to this repository.', 422, 'ticket_unavailable');
  });
  const [file] = snapshot.files;
  const firstHeading = file.text.match(/^ {0,3}#[ \t]+(.+)$/m)?.[1].replace(/[ \t]+#+[ \t]*$/, '').trim();
  return {
    source: 'markdown', domainId: domain.id, repositoryBindingId: spec.repositoryBindingId,
    bindingDigest: spec.bindingDigest, externalId: file.path, revision: snapshot.version,
    contentDigest: file.sha256, title: (firstHeading || file.path.split('/').at(-1)).slice(0, 240),
    body: file.text.slice(0, 20000), truncated: file.text.length > 20000,
  };
}

function latestBatch(run) {
  const result = run.results?.findLast(item => Array.isArray(item.output?.topics) || Array.isArray(item.output?.recommendations));
  const topics = result?.output.topics ?? result?.output.recommendations;
  if (!Array.isArray(topics) || topics.length > 50) return null;
  return { topics, digest: result.outputDigest ?? workflowDigest(result.output) };
}

function topicIdea(topic, index) {
  const text = value => typeof value === 'string' ? value.trim() : '';
  const title = text(topic) || text(topic?.title) || text(topic?.topic) || 'Research topic ' + (index + 1);
  const description = text(topic?.summary) || text(topic?.rationale) || text(topic?.description) || text(topic?.angle);
  const urls = Array.isArray(topic?.sourceUrls) ? topic.sourceUrls.filter(url => typeof url === 'string') : [];
  const reason = text(topic?.priorityReason) || text(topic?.rationale) || text(topic?.angle);
  return { title: title.slice(0, 240), description: description.slice(0, 4000), suggestion: reason.slice(0, 2000),
    evidence: [text(topic?.evidence) || description || title, ...urls].join('\n').slice(0, 8000) };
}

export class Planning {
  constructor({ store, domains, cases, workflows, guide, fetchTicket, backlogConnections, backlogAdapters }) {
    Object.assign(this, { store, domains, cases, workflows, guide, fetchTicket });
    this.backlog = new BacklogSync(this, backlogConnections, backlogAdapters);
  }
  records(domainId, type) {
    return this.store.list(type).filter(record => record.domainId === domainId);
  }
  githubBinding(domainId, id) {
    check(this.domains.get(domainId).enabled !== false, 'The source binding is unavailable.', 404, 'record_not_found');
    return this.domains.repository(domainId, id);
  }
  // Recheck authorizations even when displaying a historical record or a
  // duplicate command. Withheld sources can affect the title and history too.
  visible(idea) {
    const { domainId, guideRefs } = idea;
    for (const { ticket } of idea.evidence) {
      this.backlog.checkTicket(domainId, ticket);
      if (ticket?.source === 'markdown' && ticket.repositoryBindingId) {
        check(bound(this.domains.get(domainId), ticket), 'The source binding changed.', 404, 'record_not_found');
      }
      if (ticket?.source !== 'github') continue;
      const current = this.githubBinding(domainId, ticket.repositoryBindingId);
      check(ticket.repository === current.githubRepository, 'The source binding changed.', 404, 'record_not_found');
    }
    if (!guideRefs?.length) return idea;
    check(this.guide, 'The cited sources are unavailable.', 404, 'record_not_found');
    const guideSources = [];
    for (let offset = 0; offset < guideRefs.length; offset += 100) {
      guideSources.push(...this.guide.resolveReferences(domainId, guideRefs.slice(offset, offset + 100)));
    }
    return { ...idea, guideSources };
  }
  idea(domainId, id) {
    const idea = scoped(this.store, domainId, 'ideas', id);
    this.visible(idea);
    return idea;
  }
  snapshot(domainId) {
    this.domains.get(domainId);
    const ideas = [];
    const all = this.records(domainId, 'ideas');
    for (const idea of all) {
      try { ideas.push(this.visible(idea)); }
      catch (error) {
        if (![403, 404, 422].includes(error.status)) throw error;
      }
    }
    const ids = new Set(ideas.map(item => item.id));
    const outcomes = this.records(domainId, 'outcomes').filter(outcome => ids.has(outcome.ideaId));
    const canRead = id => ids.has(id);
    for (const idea of ideas) filterReferences(idea, canRead);
    for (const outcome of outcomes) filterReferences(outcome.selection, canRead);
    ideas.sort(byPriority);
    return {
      backlog: this.backlog.snapshot(domainId, { all, ideas, ids, outcomes }),
      templates: lifecycleTemplates.map(normalizeDefinition), ideas, outcomes,
      lifecycles: this.records(domainId, 'lifecycles'),
    };
  }
  articleScope(domainId, { outcomeId, stageId, expectedRevision, runId }) {
    const outcome = scoped(this.store, domainId, 'outcomes', outcomeId);
    unchanged(outcome, expectedRevision);
    const stage = outcome.stages.find(item => item.id === stageId);
    const idea = this.idea(domainId, outcome.ideaId);
    const run = scoped(this.store, domainId, 'workflowRuns', runId);
    conflict(outcome.status === 'active' && stage?.status === 'active' && idea.runId === runId &&
      ['accepted', 'waiting_review'].includes(run.status) && idea.batchDigest === latestBatch(run)?.digest,
    'Select an active Stage and the current research proposal.');
    return { ideaId: idea.id, outcomeId, stageId, attempt: stage.attempt, topicIndex: idea.topicIndex };
  }
  collect(run, options = {}) {
    const batch = latestBatch(run);
    if (!['waiting_review', 'accepted'].includes(run.status) || !batch) return [];
    return this.store.transaction(() => batch.topics.map((topic, topicIndex) => {
      const source = { runId: run.id, topicIndex, batchDigest: batch.digest };
      return this.add(run.domainId, { ...topicIdea(topic, topicIndex), ...options }, undefined, source).idea;
    }));
  }
  async execute(domainId, action, input, key) {
    this.domains.get(domainId);
    check(typeof key === 'string' && /^[\w.:-]{8,160}$/.test(key), 'Provide a unique command key.', 400, 'invalid_idempotency_key');
    check(input && typeof input === 'object' && !Array.isArray(input), 'Provide an object.');
    check(input.domainId === undefined || input.domainId === domainId, 'Choose one Domain for this action.');
    if (action.startsWith('sync-')) return this.backlog.execute(domainId, action, input, key);
    if (action === 'chat') return { definition: suggest(input.prompt) };
    if (action === 'preview') {
      const lifecycle = scoped(this.store, domainId, 'lifecycles', input.lifecycleId);
      unchanged(lifecycle, input.expectedRevision);
      return preview(this.store, this.workflows, lifecycle, Date.now());
    }
    check(commandActions.includes(action), 'Unknown planning command.', 404, 'not_found');
    let ticket;
    const apply = () => {
      if (action === 'idea') return this.add(domainId, input, ticket);
      if (action === 'import') {
        const run = scoped(this.store, domainId, 'workflowRuns', input.runId);
        const ideas = this.collect(run, { lifecycleId: input.lifecycleId, squadId: input.squadId });
        conflict(ideas.length, 'Choose a reviewable Run with research proposals.');
        return { ideas };
      }
      if (action === 'progress') {
        const outcome = scoped(this.store, domainId, 'outcomes', input.outcomeId);
        const idea = this.idea(domainId, outcome.ideaId);
        return progress(this, idea, outcome, input);
      }
      if (['draft', 'activate', 'revoke'].includes(action)) return { lifecycle: this.lifecycle(domainId, action, input) };
      const idea = this.idea(domainId, input.ideaId);
      if (action === 'select') {
        const lifecycle = scoped(this.store, domainId, 'lifecycles', input.lifecycleId);
        if (idea.outcomeId) {
          const outcome = scoped(this.store, domainId, 'outcomes', idea.outcomeId);
          conflict(outcome.lifecycleId === lifecycle.id && outcome.activeRevisionId === input.activeRevisionId,
            'An outcome already exists for a different selection.');
          return { idea, outcome };
        }
        unchanged(idea, input.expectedRevision);
        conflict(idea.status === 'open', 'Reopen this Idea before selecting it.');
        conflict(lifecycle.activeRevisionId && input.activeRevisionId === lifecycle.activeRevisionId, 'Select the current activated Lifecycle.');
        return this.select(idea, lifecycle, input.owner, false);
      }
      unchanged(idea, input.expectedRevision);
      conflict(!closed(idea) || action === 'update' && input.status === 'open' && idea.status === 'dismissed',
        'Start a linked Idea for new work after closure.');
      if (action === 'relate') return { idea, ideas: this.relate(idea, input.targets) };
      if (action === 'refresh') return { idea: this.refresh(idea, ticket ?? localTicket(input.ticket)) };
      return { idea: this.update(idea, input) };
    };
    // Read linked tickets outside the SQLite transaction. Compare the original
    // revision again before persisting, and never fetch for a replay.
    const commandKey = 'plan:' + workflowDigest([domainId, key]);
    const exists = this.store.db.prepare('SELECT 1 FROM platform_commands WHERE key=?').get(commandKey);
    if (!exists && ['idea', 'refresh'].includes(action)) {
      const before = action === 'refresh' && this.idea(domainId, input.ideaId);
      if (before) unchanged(before, input.expectedRevision);
      const ref = before ? before.ticket : input.ticket;
      if (ref?.source === 'markdown' && ref.repositoryBindingId != null) {
        ticket = await markdownTicket(this.domains.get(domainId), ref);
        check(bound(this.domains.get(domainId), ticket), 'The source binding changed.', 404, 'record_not_found');
      }
      if (ref?.source === 'github') {
        check(this.fetchTicket, 'No GitHub reader is connected.', 422);
        check(typeof ref.repositoryBindingId === 'string' && ref.repositoryBindingId &&
          (typeof ref.externalId === 'string' || typeof ref.externalId === 'number') && /^[1-9]\d{0,9}$/.test(String(ref.externalId)),
        'Select a repository and provide the issue or pull request number.');
        const binding = this.githubBinding(domainId, ref.repositoryBindingId);
        ticket = await this.fetchTicket(domainId, ref);
        conflict(this.githubBinding(domainId, ref.repositoryBindingId).githubRepository === binding.githubRepository,
          'The source binding changed during refresh.');
        conflict(ticket?.source === 'github' && ticket.repositoryBindingId === binding.repositoryBindingId &&
          ticket.externalId === String(ref.externalId), 'The ticket reader returned a different target.');
        ticket = { ...ticket, repository: binding.githubRepository };
      }
    }
    // Store identifiers, not a second copy of every ticket, conversation and
    // Case history. Replays always apply current access checks.
    const { result, duplicate } = this.store.command(commandKey, { domainId, action, input }, () => {
      const { idea, ideas, outcome, lifecycle, runId } = apply();
      return { ideaId: idea?.id, ideaIds: ideas?.map(item => item.id), outcomeId: outcome?.id, lifecycleId: lifecycle?.id, runId };
    });
    const response = { duplicate };
    // Check linked sources independently. Do not follow links recursively:
    // two Ideas may each have contributed evidence to the other.
    const access = new Map();
    const canRead = id => {
      if (!access.has(id)) {
        try {
          this.idea(domainId, id);
          access.set(id, true);
        } catch (error) {
          if (![403, 404, 422].includes(error.status)) throw error;
          access.set(id, false);
        }
      }
      return access.get(id);
    };
    const read = id => {
      const item = this.visible(scoped(this.store, domainId, 'ideas', id));
      filterReferences(item, canRead);
      return item;
    };
    if (result.ideaId) response.idea = read(result.ideaId);
    if (result.ideaIds) response.ideas = result.ideaIds.map(read);
    if (result.outcomeId) {
      response.outcome = scoped(this.store, domainId, 'outcomes', result.outcomeId);
      this.idea(domainId, response.outcome.ideaId);
      filterReferences(response.outcome.selection, canRead);
    }
    if (result.lifecycleId) response.lifecycle = scoped(this.store, domainId, 'lifecycles', result.lifecycleId);
    if (result.runId) response.runId = result.runId;
    return response;
  }
  lifecycle(domainId, action, input) {
    const existing = input.lifecycleId ? scoped(this.store, domainId, 'lifecycles', input.lifecycleId) : null;
    if (existing) unchanged(existing, input.expectedRevision);
    if (action === 'draft') {
      const definition = normalizeDefinition(input.definition);
      for (const stage of definition.stages) {
        if (stage.squadId) scoped(this.store, domainId, 'squads', stage.squadId);
        for (const id of stage.workflowIds) scoped(this.store, domainId, 'workflows', id);
      }
      const fields = { domainId, definition, name: definition.name, status: 'draft' };
      if (!existing) return this.store.create('lifecycles', { ...fields, version: 0 });
      if (existing.activeRevisionId) fields.status = 'active_with_draft';
      return this.store.put('lifecycles', { ...existing, ...fields }, existing.revision);
    }
    check(existing, 'Select a saved Lifecycle.');
    if (action === 'revoke') {
      conflict(existing.activeDefinition?.autoSelect, 'There is no active automatic selection rule.');
      return this.store.put('lifecycles', { ...existing, revoked: true, revokedAt: new Date().toISOString() }, existing.revision);
    }
    const { digest, definition, pins } = preview(this.store, this.workflows, existing, Date.now());
    conflict(input.digest === digest, 'The preview changed. Review the current Lifecycle before activation.');
    const version = existing.version + 1;
    const active = this.store.create('lifecycleRevisions', { domainId, lifecycleId: existing.id, version, definition, digest, pins });
    return this.store.put('lifecycles', { ...existing, activeRevisionId: active.id, activeDefinition: definition,
      version, revoked: false, revokedAt: null, status: 'active' }, existing.revision);
  }
  select(idea, lifecycle, owner, automatic) {
    const revision = scoped(this.store, idea.domainId, 'lifecycleRevisions', lifecycle.activeRevisionId);
    for (const pin of revision.pins) {
      const workflow = scoped(this.store, idea.domainId, 'workflows', pin.workflowId);
      conflict(workflow.activeRevisionId === pin.revisionId, 'Review the revised Workflow before selection.');
      this.workflows.assertPins(scoped(this.store, idea.domainId, 'workflowRevisions', pin.revisionId));
    }
    const outcome = this.store.create('outcomes', startOutcome(idea, lifecycle, owner, automatic));
    record(idea, 'selected', 'Opened a Case on version ' + lifecycle.version + '.',
      { outcomeId: outcome.id, actor: automatic ? 'selection-rule' : 'local-owner' });
    const updated = this.store.put('ideas', { ...idea, status: 'selected', lifecycleId: lifecycle.id, outcomeId: outcome.id }, idea.revision);
    return { idea: updated, outcome };
  }
  add(domainId, input, ticket, research) {
    const lifecycleId = input.lifecycleId || input.suggestedLifecycleId;
    const lifecycle = lifecycleId && scoped(this.store, domainId, 'lifecycles', lifecycleId);
    if (input.squadId) scoped(this.store, domainId, 'squads', input.squadId);
    const guideRefs = input.guideRefs ?? [];
    check(Array.isArray(guideRefs) && guideRefs.length <= 100 && guideRefs.every(id => typeof id === 'string' && id.length <= 300),
      'Choose up to 100 source references.');
    const link = ticket ?? localTicket(input.ticket);
    const title = shortText(input.title || link?.title, 'Idea title', 240);
    const subject = optional(input.subject), issue = optional(input.issue);
    const occurrenceId = research ? 'research:' + workflowDigest(research) : optional(input.occurrenceId, 300);
    const occurrenceDigest = occurrenceId && workflowDigest(research ?? input);
    const evidence = { note: optional(input.evidence, 8000) || title, at: new Date().toISOString(), ...research,
      ...(link && { ticket: link }), ...(occurrenceId && { occurrenceId, occurrenceDigest }),
      ...(guideRefs.length && { guideRefs }) };
    const ideas = this.records(domainId, 'ideas');
    if (occurrenceId) {
      const previous = ideas.find(item => item.evidence.some(entry => entry.occurrenceId === occurrenceId));
      if (previous) {
        conflict(previous.evidence.find(entry => entry.occurrenceId === occurrenceId).occurrenceDigest === occurrenceDigest,
          'This occurrence was recorded with different evidence. Use a new occurrence for new information.');
        return { idea: this.idea(domainId, previous.id) };
      }
    }
    const linked = this.backlog.linkedIdea(domainId, link, ideas);
    const matches = ideas.filter(item => item.id === linked || sameIssue({ subject, issue }, item) ||
      (link && item.evidence.some(entry => sameTicket(link, entry.ticket))));
    const open = matches.filter(item => !closed(item));
    conflict(open.length <= 1, 'The topic and ticket match different open Ideas. Inspect them before attaching this report.');
    const earlier = open[0] ?? matches.at(-1);
    if (earlier && !closed(earlier)) {
      const current = this.idea(domainId, earlier.id);
      if (guideRefs.length) {
        current.guideRefs = [...new Set([...current.guideRefs, ...guideRefs])];
        this.visible(current);
      }
      if (link && sameTicket(link, current.ticket)) return { idea: this.refresh(current, link) };
      if (link && (!current.ticket || current.ticket.source === 'backlog')) current.ticket = link;
      this.enrich(current, evidence);
      return { idea: current };
    }
    const idea = {
      domainId, title, description: optional(input.description, 4000), subject, issue,
      status: 'open', priority: priority(input.priority), squadId: input.squadId || null, lifecycleId: lifecycle?.id ?? null,
      suggestion: optional(input.suggestion, 2000), guideRefs, ticket: link, evidence: [evidence], history: [], ...research,
      ...(earlier && closed(earlier) && { predecessorId: earlier.id }),
    };
    this.visible(idea);
    record(idea, 'created', title, { priority: idea.priority, actor: research ? 'research' : 'local-owner' });
    const saved = this.store.create('ideas', idea);
    const rule = lifecycle?.activeDefinition?.autoSelect;
    // Neither external tickets, recommendations, shared material nor a proposed
    // ranking may self-admit. Match only a submitted observation for this rule.
    if (input.lifecycleId && !guideRefs.length && !research && !link && rule && !lifecycle.revokedAt && rule.issue === issue && input.evidence?.trim() &&
      Date.parse(rule.expiresAt) > Date.now() && this.records(domainId, 'outcomes').filter(item =>
        item.activeRevisionId === lifecycle.activeRevisionId && item.selection.automatic).length < rule.limit) {
      try { return this.store.transaction(() => this.select(structuredClone(saved), lifecycle, 'Owner', true)); }
      catch (error) { if (![403, 404, 409, 422].includes(error.status)) throw error; }
    }
    return { idea: saved };
  }
  relate(source, targets) {
    check(Array.isArray(targets) && targets.length >= 1 && targets.length <= 40, 'Select between 1 and 40 affected Ideas.');
    const seen = new Set([source.id]);
    const ideas = targets.map(target => {
      check(target && (target.domainId === undefined || target.domainId === source.domainId), 'Choose Ideas from the same Domain.');
      const idea = this.idea(source.domainId, target.ideaId);
      check(!seen.has(idea.id), 'Select each affected Idea once and exclude the source.');
      seen.add(idea.id);
      unchanged(idea, target.expectedRevision);
      conflict(!closed(idea), 'Choose an open, deferred or selected Idea.');
      return idea;
    });
    const at = new Date().toISOString();
    for (const idea of ideas) {
      if (idea.evidence.some(entry => entry.relatedIdeaId === source.id && entry.relatedRevision === source.revision)) continue;
      this.enrich(idea, { relatedIdeaId: source.id, relatedRevision: source.revision, note: 'Linked evidence from another Idea.', at });
    }
    return ideas;
  }
  enrich(idea, evidence) {
    idea.evidence.push(evidence);
    record(idea, 'evidence', evidence.note);
    Object.assign(idea, this.store.put('ideas', idea, idea.revision));
    if (idea.outcomeId) {
      const outcome = scoped(this.store, idea.domainId, 'outcomes', idea.outcomeId);
      // An independent report can change what was submitted for review.
      // Owner notes remain additive. Keep prior decisions with their versions.
      const newReport = evidence.occurrenceId || evidence.guideRefs || evidence.relatedIdeaId;
      const decided = outcome.stages.some(item => ['satisfied', 'review'].includes(item.status));
      if (evidence.ticket || (newReport && decided)) {
        resetStages(outcome, 'Source changed. Reassess the updated evidence before proceeding.');
      }
      record(outcome, 'source', evidence.note, { ideaRevision: idea.revision });
      this.store.put('outcomes', outcome, outcome.revision);
    }
  }
  refresh(idea, ticket) {
    check(ticket && idea.ticket && sameTicket(ticket, idea.ticket), 'Refresh the original ticket in the same repository.');
    // An unrelated commit on the same branch does not invalidate a review.
    if (ticket.source === 'markdown' && ticket.contentDigest && ticket.contentDigest === idea.ticket.contentDigest) return idea;
    if (ticket.revision === idea.ticket.revision) {
      conflict(workflowDigest(ticket) === workflowDigest(idea.ticket), 'A changed ticket needs a new revision.');
      return idea;
    }
    idea.ticket = ticket;
    this.enrich(idea, { note: ticket.title, at: new Date().toISOString(), ticket });
    return idea;
  }
  update(idea, input) {
    if (input.status !== undefined) {
      conflict(!idea.outcomeId, 'An active Case must be managed through its Lifecycle.');
      check(['open', 'deferred', 'dismissed'].includes(input.status), 'Choose open, deferred or dismissed.');
      if (idea.status === 'dismissed' && input.status === 'open') {
        const duplicates = this.records(idea.domainId, 'ideas').some(other => !closed(other) &&
          (sameIssue(idea, other) || (idea.ticket && other.evidence.some(entry => sameTicket(idea.ticket, entry.ticket)))));
        conflict(!duplicates, 'This issue already has an open successor. Add the evidence there.');
      }
      idea.status = input.status;
    }
    if (input.priority !== undefined) idea.priority = priority(input.priority);
    if (input.squadId !== undefined) {
      if (input.squadId) scoped(this.store, idea.domainId, 'squads', input.squadId);
      idea.squadId = input.squadId || null;
    }
    if (input.suggestion !== undefined) idea.suggestion = optional(input.suggestion, 2000);
    record(idea, 'updated', optional(input.note, 4000), { status: idea.status, priority: idea.priority, suggestion: idea.suggestion });
    if (input.evidence) {
      this.enrich(idea, { note: shortText(input.evidence, 'Evidence', 8000), at: new Date().toISOString() });
      return idea;
    }
    return this.store.put('ideas', idea, idea.revision);
  }
}
