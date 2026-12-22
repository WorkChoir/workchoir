import { parseArgs } from 'node:util';
import { identifier, known, readOperations, readReceipts, states } from '../lib/operations.mjs';

const views = ['agents', 'workflows', 'failures', 'environments', 'releases', 'publications'];
const usage = 'npm run status -- [--' + views.join('|--') + '] [--json]';
const limit = 6;

// Keep free text (including names, error messages and provider output) out of
// both renderers. Only opaque IDs and the known status vocabulary are useful.
const runtime = item => known(item.runtime, ['local', 'docker-microvm', 'docker-cloud']);
const next = {
  unknown: 'Run doctor --all to check readiness.',
  reconciliation_required: 'Verify termination before admitting new work.',
  action_required: 'Check runtime readiness and review Agent activation.',
  waiting_answer: 'Answer the blocking questions in Home Lab or reject the run.',
  waiting_review: 'Review the prepared work in Home Lab.',
  blocked: 'Inspect the handoff and approved workflow revision.',
  failed: 'Use diagnose --workflow with this run ID.',
  expired: 'Check worker availability and schedule catch-up.',
};

function bounded(items) {
  return { items: items.slice(0, limit), omitted: Math.max(0, items.length - limit) };
}

function report(snapshot, view) {
  const { agents, environments, domainWorkflows, workflowRuns, schedules, outbox, diagnostics, executionCapacity } = snapshot;
  const now = Date.now();
  function row(kind, record) {
    const state = known(record.state ?? record.status, states[kind]);
    const age = now - Date.parse(record.updatedAt);
    return {
      kind, id: identifier(record.id), state,
      ageSeconds: Number.isFinite(age) ? Math.max(0, Math.floor(age / 1000)) : null,
      ...(record.domainId && { domainId: identifier(record.domainId) }),
      ...(next[state] && { next: next[state] }),
    };
  }
  const slot = executionCapacity ?? { id: 'global' };
  const capacity = row('capacity', slot);
  if (slot.runId) capacity.runId = identifier(slot.runId);
  if (capacity.state === 'claimed' && !(Date.parse(slot.deadline) > now)) {
    capacity.next = 'Reservation deadline elapsed or unknown. Verify termination before retrying.';
  }
  const summary = {
    source: 'journal', view, capacity, reservations: (snapshot.executionSlots ?? [slot]).filter(s => s.attemptId).map(s =>
      ({ ...row('capacity', s), runId: identifier(s.runId) })), pendingCommands: outbox.length,
    totals: { agents: agents.length, environments: environments.length, workflows: domainWorkflows.length,
      runs: workflowRuns.length, waitingReview: workflowRuns.filter(run => ['waiting_review', 'waiting_answer'].includes(run.status)).length },
  };
  const agentRow = item => ({ ...row('agent', item), runtime: runtime(item) });
  const environmentRow = item => ({ ...row('environment', item), runtime: runtime(item), agentId: identifier(item.agentId) });
  const runRow = item => ({
    ...row('run', item), workflowId: identifier(item.workflowId),
    ...(Number.isSafeInteger(item.stepIndex) && { step: item.stepIndex + 1 }),
  });
  if (view === 'agents') return { ...summary, agents: bounded(agents.map(agentRow)) };
  if (view === 'environments') return { ...summary, environments: bounded(environments.map(environmentRow)) };
  if (view === 'workflows') {
    const byWorkflow = new Map(schedules.map(schedule => [schedule.workflowId, schedule]));
    const workflows = domainWorkflows.map(item => {
      const schedule = byWorkflow.get(item.id);
      return {
        ...row('workflow', item),
        schedule: schedule ? known(schedule.status, states.schedule) : 'manual',
        ...(schedule && { delivery: known(schedule.dispatchStatus, states.delivery) }),
        ...(schedule?.dispatchStatus === 'pending' && { next: 'Check schedule delivery with diagnose --workflow.' }),
      };
    });
    const live = run => ['running', 'queued', 'waiting_review', 'waiting_answer', 'reconciliation_required'].includes(run.status);
    const runs = [...workflowRuns.filter(live), ...workflowRuns.filter(run => !live(run))];
    return { ...summary, workflows: bounded(workflows), runs: bounded(runs.map(runRow)) };
  }
  const blockers = [
    ...workflowRuns.filter(run => ['blocked', 'reconciliation_required'].includes(run.status)).map(runRow),
    ...agents.filter(agent => agent.state === 'action_required').map(agentRow),
    ...environments.filter(env => ['unknown', 'reconciliation_required', 'action_required'].includes(env.state)).map(environmentRow),
  ];
  if (view === 'failures') {
    const failedRuns = workflowRuns.filter(run => ['failed', 'expired'].includes(run.status)).map(runRow);
    const history = diagnostics.map(event => ({
      id: event.correlationId, code: event.code, occurrences: event.occurrences, updatedAt: event.updatedAt,
      ...(event.runId && { runId: identifier(event.runId) }), next: event.recovery,
    }));
    return { ...summary, blockers: bounded(blockers), failedRuns: bounded(failedRuns), history: bounded(history) };
  }
  const reviews = workflowRuns.filter(run => ['waiting_review', 'waiting_answer'].includes(run.status)).map(runRow);
  return { ...summary, blockers: bounded(blockers), reviews: bounded(reviews) };
}

function printReport({ capacity, reservations = [], pendingCommands, totals, source, view, ...sections }) {
  console.log('Saved Home Lab journal | Age since last record update');
  function line({ kind, id, state, ageSeconds, next, ...fields }) {
    const age = Number.isFinite(ageSeconds) ? ageSeconds + 's ago' : '';
    const details = Object.entries(fields).map(([key, value]) => key + '=' + value);
    console.log([kind, id, state, age, ...details, next].filter(Boolean).join(' '));
  }
  if (capacity) {
    line(capacity);
    for (const other of reservations) if (other.id !== capacity.id) line(other);
    const count = (value, label) => value + ' ' + label + (value === 1 ? '' : 's');
    console.log([count(totals.agents, 'agent'), count(totals.environments, 'environment'), count(totals.workflows, 'workflow'),
      count(totals.runs, 'run'), totals.waitingReview + ' waiting for review', count(pendingCommands, 'pending command')].join(' | '));
  }
  const labels = { history: 'Historical diagnostics (may be resolved)', failedRuns: 'Finished unsuccessful runs', reviews: 'Owner reviews' };
  for (const [name, { items, omitted }] of Object.entries(sections)) {
    console.log(labels[name] ?? name, '(' + items.length + ' shown, ' + omitted + ' omitted)');
    for (const item of items) line(item);
  }
}

let options;
try {
  options = parseArgs({ options: Object.fromEntries([...views, 'json', 'help'].map(key => [key, { type: 'boolean' }])) }).values;
} catch { /* Do not echo unsupported arguments. */ }
const selected = views.filter(view => options?.[view]);
if (!options || options.help || selected.length > 1) {
  console.log(usage);
  if (!options?.help) process.exitCode = 2;
} else {
  try {
    const view = selected[0] ?? 'summary';
    const result = ['releases', 'publications'].includes(view)
      ? { source: 'journal', view, [view]: readReceipts(view, limit) }
      : report(readOperations(), view);
    if (options.json) console.log(JSON.stringify(result));
    else printReport(result);
  } catch {
    console.error('Could not read the Home Lab journal. Set HOMELAB_DATA_DIR to an existing Home Lab data directory.');
    process.exitCode = 1;
  }
}
