import { AppError } from './store.mjs';

const day = 86400000;
function check(ok, message, status = 400) {
  if (!ok) throw new AppError(status, 'invalid_persistent_work', message);
}
function text(value, limit = 240) {
  check(typeof value === 'string' && value.trim() && value.length <= limit && !value.includes('\0'), 'Enter text up to ' + limit + ' characters.');
  return value.trim();
}
function amount(value) {
  check(Number.isFinite(value) && value >= 0 && value <= 1e12, 'Enter a nonnegative measurement.');
  return value;
}
function scoped(store, type, id, domainId) {
  check(typeof id === 'string', 'Choose a record.');
  const row = store.get(type, id);
  check(row.domainId === domainId, 'The record is outside this Domain.', 404);
  return row;
}
const roles = { development: 'developer', design: 'designer', marketing: 'marketing', observability: 'observability', connections: 'connections' };
export function caseRole(record) { return roles[record.workflowId]; }

// Never expose private evidence, source notes or a draft to another worker.
export function guidance(store, domainId, role, now = Date.now()) {
  if (!store || !domainId || !role) return [];
  return store.list('lessons').filter(l => l.domainId === domainId && l.role === role && l.state === 'approved' && Date.parse(l.expiresAt) > now)
    .slice(-8).map(({ id, revision, text }) => ({ id, revision, text }));
}

export class PersistentWork {
  constructor({ store, domains, cases, planning, workflows, now = () => Date.now() }) {
    Object.assign(this, { store, domains, cases, planning, workflows, now });
  }
  snapshot(domainId) {
    this.domains.get(domainId);
    const list = type => this.store.list(type).filter(row => row.domainId === domainId);
    return {
      goals: list('goals').map(g => ({ ...g, state: this.state(g), remaining: this.remaining(g) })),
      lessons: list('lessons').map(l => l.state === 'approved' && Date.parse(l.expiresAt) <= this.now() ? { ...l, state: 'expired' } : l)
    };
  }
  state(goal) {
    if (goal.paused) return 'paused';
    if (goal.latest?.value >= goal.target) return 'met';
    if (this.now() >= Date.parse(goal.until)) return 'expired';
    if (!goal.latest) return 'unmeasured';
    return Date.parse(goal.latest.at) < this.now() - 7 * day ? 'stale' : 'active';
  }
  remaining(goal) { return 2 - goal.checks.filter(c => Date.parse(c.at) > this.now() - 7 * day).length; }
  command(domainId, action, input, key) {
    const domain = this.domains.get(domainId);
    check(domain.enabled !== false && input && typeof input === 'object', 'Choose an enabled Domain.');
    return this.store.command(key, { domainId, action, input }, () => {
      if (action === 'propose') {
        const c = this.cases.get(text(input.caseId));
        check((c.domainId || c.projectId) === domainId && caseRole(c), 'Choose a Case in this Domain.');
        const role = c.agentId ? scoped(this.store, 'agents', c.agentId, domainId).roleTemplateId : caseRole(c);
        check(role, 'This Agent has no role.');
        return this.store.create('lessons', { domainId, caseId: c.id, caseRevision: c.revision, role, text: text(input.text, 600), state: 'proposed' });
      }
      if (action === 'edit') {
        const draft = scoped(this.store, 'lessons', input.id, domainId);
        check(draft.state === 'proposed', 'Only a pending Lesson can be edited.', 409);
        return this.store.put('lessons', { ...draft, text: text(input.text, 600) }, input.expectedRevision);
      }
      if (['approve', 'decline', 'withdraw'].includes(action)) {
        const l = scoped(this.store, 'lessons', input.id, domainId);
        check(l.state === (action === 'withdraw' ? 'approved' : 'proposed'), 'This Lesson has already changed.', 409);
        const state = { approve: 'approved', decline: 'declined', withdraw: 'withdrawn' }[action];
        const decision = { state, actor: 'local-owner', at: new Date(this.now()).toISOString(), version: l.revision };
        return this.store.put('lessons', { ...l, state, decisions: [...(l.decisions ?? []), decision],
          ...(state === 'approved' ? { expiresAt: new Date(this.now() + 90 * day).toISOString() } : {}) }, input.expectedRevision);
      }
      if (action === 'goal') {
        check(['aggregate', 'merges', 'publications'].includes(input.metric), 'Choose a supported source.');
        const until = Date.parse(input.until);
        check(until > this.now() && until <= this.now() + 730 * day, 'Set a future review date within two years.');
        const target = amount(input.target);
        check(target > 0, 'Choose a positive target.');
        const goal = { domainId, owner: 'local-owner', title: text(input.title), metric: input.metric,
          source: input.metric === 'aggregate' ? text(input.source) : 'WorkChoir journal',
          target, recheck: input.recheck === true, onEvidence: input.onEvidence === true && input.metric !== 'aggregate',
          until: new Date(until).toISOString(), since: new Date(this.now()).toISOString(), checks: [], paused: false };
        if (input.workflowId) {
          const workflow = scoped(this.store, 'workflows', input.workflowId, domainId);
          const revision = scoped(this.store, 'workflowRevisions', workflow.activeRevisionId, domainId);
          this.workflows.assertPins(revision);
          check(revision.id === input.revisionId && revision.definition.steps.every(s => s.kind === 'owner-review' ||
            s.capabilities.every(c => ['research.read','context.read','artifact.write'].includes(c))) &&
            revision.definition.steps.some(s => s.capabilities.includes('research.read')), 'Choose an activated read-only research workflow.');
          Object.assign(goal, { workflowId: workflow.id, revisionId: revision.id });
        }
        const saved = this.store.create('goals', goal);
        if (!input.followUpAt) return saved;
        return this.schedule(saved, input.followUpAt);
      }
      const goal = scoped(this.store, 'goals', input.id, domainId);
      check(goal.revision === input.expectedRevision, 'Reload this Goal before making another decision.', 409);
      if (action === 'pause' || action === 'resume') {
        return this.store.put('goals', { ...goal, paused: action === 'pause', generation: (goal.generation ?? 0) + 1, pending: null }, goal.revision);
      }
      check(['unmeasured', 'active', 'stale'].includes(this.state(goal)), 'This Goal is no longer active.', 409);
      if (action === 'measure') {
        check(goal.metric === 'aggregate', 'Only owner-supplied metrics accept a manual observation.');
        const latest = { at: new Date(this.now()).toISOString(), value: amount(input.value), evidence: text(input.evidence, 500) };
        return this.store.put('goals', { ...goal, latest, observations: [...(goal.observations || []), latest].slice(-30),
          pending: latest.value >= goal.target ? null : goal.pending }, goal.revision);
      }
      if (action === 'schedule') return this.schedule(goal, input.followUpAt);
      check(action === 'check', 'Unknown Goal action.');
      return this.evaluate(goal);
    });
  }
  schedule(goal, when) {
    const due = Date.parse(when);
    check(!goal.pending && this.remaining(goal) > 0 && due > this.now() && due < Date.parse(goal.until), 'Choose one future check before review, within the two-check weekly budget.');
    const pending = { id: goal.id + '-' + goal.revision, due: new Date(due).toISOString(),
      ...(goal.onEvidence ? { baseline: this.count(goal) } : {}) };
    this.store.addOutbox('workflow.followup', { goalId: goal.id, ...pending }, 'followup:' + pending.id);
    return this.store.put('goals', { ...goal, pending }, goal.revision);
  }
  // A timer and fresh evidence compete for one persisted pending ID.
  observe() {
    const stamp = [this.cases.db, this.store.db].map(db =>
      db.prepare('SELECT total_changes() AS n').get().n + '/' + db.prepare('PRAGMA data_version').get().data_version).join('-');
    if (this.lastObservation === stamp) return;
    for (const goal of this.store.list('goals')) {
      if (goal.onEvidence && goal.pending && this.count(goal) > goal.pending.baseline) {
        this.wake({ goalId: goal.id, id: goal.pending.id }, true);
      }
    }
    this.lastObservation = stamp;
  }
  wake({ goalId, id }, onEvidence = false) {
    return this.store.transaction(() => {
      const goal = this.store.get('goals', goalId);
      if (goal.pending?.id !== id) return 'superseded';
      const due = Date.parse(goal.pending.due);
      if (onEvidence && (!goal.onEvidence || this.count(goal) <= goal.pending.baseline)) return 'unchanged';
      if (!onEvidence && this.now() < due) throw new AppError(409, 'early_followup', 'Follow-up is not due.');
      if (this.now() - due > day || !['unmeasured', 'active', 'stale'].includes(this.state(goal)) ||
        this.domains.get(goal.domainId).enabled === false || this.remaining(goal) < 1) {
        this.store.put('goals', { ...goal, pending: null, lastWake: 'skipped' }, goal.revision);
        return 'skipped';
      }
      try {
        this.store.transaction(() => this.evaluate(goal, onEvidence ? 'evidence' : 'timer'));
        return 'checked';
      } catch (error) {
        if (error.status !== 409 && error.status !== 404) throw error;
        this.store.put('goals', { ...goal, pending: null, lastWake: 'blocked' }, goal.revision);
        return 'blocked';
      }
    });
  }
  count(goal) {
    if (goal.metric === 'merges') {
      return this.cases.db.prepare(`SELECT count(*) AS n FROM cases WHERE coalesce(json_extract(payload,'$.domainId'),json_extract(payload,'$.projectId'))=?
        AND json_extract(payload,'$.release.state')='merged' AND json_extract(payload,'$.release.mergedAt') >= ?`).get(goal.domainId, goal.since).n;
    }
    return this.store.list('publications').filter(p => p.domainId === goal.domainId && p.state === 'published' && p.verifiedAt >= goal.since).length;
  }
  evaluate(goal, trigger = 'manual') {
    check(this.remaining(goal) > 0, 'Two checks were already used in the past seven days.', 409);
    const at = new Date(this.now()).toISOString();
    let latest = goal.latest ?? null;
    if (goal.metric !== 'aggregate') {
      const count = this.count(goal);
      latest = { value: count, at, evidence: 'Verified ' + goal.metric + ' since ' + goal.since };
    }
    const observation = !latest ? 'No measurement is available.' : Date.parse(latest.at) < this.now() - 7 * day ?
      'An updated measurement is needed.' : latest.value + ' of ' + goal.target + ' observed on ' + latest.at;
    const entry = { at, observation, trigger };
    if (!latest || latest.value < goal.target) {
      const gap = !latest || Date.parse(latest.at) < this.now() - 7 * day;
      const title = (gap ? 'Measure progress · ' : 'Investigate the gap · ') + goal.title;
      const idea = this.planning.add(goal.domainId, { title: title.slice(0, 240), subject: goal.id, issue: gap ? 'measurement' : 'progress',
        suggestion: gap ? 'Collect a current aggregate from the approved source.' : 'Review the evidence and propose a small experiment.',
        evidence: observation + ' Source · ' + goal.source, occurrenceId: 'goal:' + goal.id + ':' + goal.revision }).idea;
      entry.ideaId = idea.id;
      if (goal.workflowId) {
        const current = scoped(this.store, 'workflows', goal.workflowId, goal.domainId);
        check(current.activeRevisionId === goal.revisionId, 'The research workflow changed. Review the Goal again.', 409);
        const run = this.workflows.start(current.id, { idempotencyKey: 'goal:' + goal.id + ':' + goal.revision,
          input: { goalId: goal.id, objective: goal.title, observation } });
        entry.runId = run.id;
        this.store.create('goalRuns', { goalId: goal.id, domainId: goal.domainId, generation: goal.generation ?? 0 }, run.id);
      }
    }
    const evaluated = this.store.put('goals', { ...goal, latest, checks: [...goal.checks, entry].slice(-30), pending: null, lastWake: 'checked' }, goal.revision);
    // Only the first interactive observation can propose one automatic check.
    // A timer never chains to another timer, even after a coordinator restart.
    const due = this.now() + day;
    if (trigger === 'manual' && !goal.pending && goal.recheck && !goal.checks.length && entry.ideaId && due < Date.parse(goal.until)) {
      return this.schedule(evaluated, new Date(due).toISOString());
    }
    return evaluated;
  }
  assertActive(run) {
    if (!run.input?.goalId) return;
    const link = this.store.list('goalRuns').find(item => item.id === run.id);
    if (!link) return;
    const goal = scoped(this.store, 'goals', link.goalId, run.domainId);
    check((link.generation ?? 0) === (goal.generation ?? 0) && ['unmeasured', 'active', 'stale'].includes(this.state(goal)) &&
      this.domains.get(run.domainId).enabled !== false && scoped(this.store, 'workflows', goal.workflowId, run.domainId).activeRevisionId === goal.revisionId,
    'The Goal or its research authorization changed.', 409);
  }
}
