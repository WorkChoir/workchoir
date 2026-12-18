import { parseArgs } from 'node:util';
import { identifier, known, readOperations, releaseNext, states } from '../lib/operations.mjs';
import { readTrace } from '../lib/trace.mjs';
import { AppError } from '../lib/store.mjs';

const usage = 'npm run diagnose -- [--workflow <workflow-or-run-id> | --case <case-id>] [--json]';

// A run may have several Developer attempts. Keep only the selected case, and
// take the linked social run from the verified publication receipt.
function outcome({ domainId, runId, caseId, socialRunId, pr, stages }) {
  const result = { domainId, caseId, ...(runId && { runId }), ...(pr && { prNumber: pr.number }), ...(socialRunId && { socialRunId }) };
  for (const stage of stages) {
    if (stage.caseId !== caseId && !(socialRunId && stage.runId === socialRunId)) continue;
    if (['case', 'developer', 'application', 'release', 'reconciliation', 'publication', 'social'].includes(stage.kind)) {
      result[stage.kind] = stage.status;
    }
    if (stage.kind === 'release' && releaseNext[stage.status]) result.next = releaseNext[stage.status];
    if (stage.kind === 'publication') {
      for (const key of ['attempts', 'nextCheckAt', 'code', 'cause', 'recovery', 'correlationId']) {
        if (stage[key] != null) result[key] = stage[key];
      }
    }
  }
  return result;
}

function inspect({ workflow, case: caseId }) {
  if (caseId) {
    const trace = readTrace({ case: caseId });
    const details = trace.runId && trace.runId !== 'redacted' ? diagnose(readOperations(), trace.runId) : null;
    return { ...details, outcome: outcome(trace) };
  }
  const report = diagnose(readOperations(), workflow);
  if (workflow && report?.runs.length === 1 && report.runs[0].id !== 'redacted') {
    try {
      const trace = readTrace({ run: report.runs[0].id });
      if (trace.caseId) report.outcome = outcome(trace);
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      // Older installations can have a workflow journal without a case journal.
      report.outcome = { status: error.code };
    }
  }
  return report;
}

function diagnose({ domainWorkflows, workflowRuns, diagnostics, outbox, schedules, executionCapacity }, id) {
  const selectedRun = workflowRuns.find(run => run.id === id);
  const workflowId = selectedRun?.workflowId ?? id;
  if (id && !selectedRun && !domainWorkflows.some(workflow => workflow.id === workflowId) && !workflowRuns.some(run => run.workflowId === id)) return null;
  const runs = workflowRuns.filter(run => selectedRun ? selectedRun.id === run.id : !id || run.workflowId === workflowId);
  const schedule = schedules.find(item => item.workflowId === workflowId);
  const runIds = new Set(runs.map(run => run.id));
  const pending = outbox.filter(entry => !id || runIds.has(entry.runId) || (schedule && entry.scheduleId === schedule.id));
  const relevant = diagnostics.filter(event => !id || (event.runId ? runIds.has(event.runId) :
    event.workflowId === workflowId || (schedule && event.scheduleId === schedule.id)));
  const global = id ? diagnostics.filter(event => event.operation.startsWith('temporal.')) : [];
  return {
    ...(id ? { workflowId: identifier(workflowId), scheduleStatus: schedule ? known(schedule.status, states.schedule) : 'manual',
      delivery: schedule ? known(schedule.dispatchStatus, states.delivery) : undefined } : {}),
    capacity: known(executionCapacity?.status, states.capacity), pendingCommands: pending.length,
    runs: runs.slice(0, 5).map(run => ({
      id: identifier(run.id), status: known(run.status, states.run),
      step: Number.isSafeInteger(run.stepIndex) ? run.stepIndex + 1 : null,
      updatedAt: Number.isFinite(Date.parse(run.updatedAt)) ? new Date(run.updatedAt).toISOString() : null,
    })),
    history: relevant.slice(0, 8), coordinatorHistory: global.slice(0, 2),
  };
}

function printReport(report) {
  if (report.outcome) {
    const { cause, recovery, next, ...fields } = report.outcome;
    console.log('Outcome', Object.entries(fields).map(([key, value]) => key + '=' + value).join(' '));
    if (next) console.log(next);
    if (recovery) console.log(cause, recovery);
    if (!report.runs) return;
  }
  if (report.workflowId) console.log('Workflow', report.workflowId, '| Schedule', report.scheduleStatus, report.delivery ?? '');
  console.log('Global slot', report.capacity, '| Pending commands', report.pendingCommands);
  for (const run of report.runs) console.log(run.id, run.status, 'step', run.step, run.updatedAt);
  const history = [...report.history, ...report.coordinatorHistory];
  if (!history.length) console.log('No recorded failures in the retained history.');
  else console.log('Recent failures (historical, including resolved events)');
  for (const event of history) {
    console.log(event.updatedAt, event.operation, event.code, '×' + event.occurrences, event.retryable ? 'retryable' : 'inspect before retry');
    console.log(' ', event.cause, event.recovery);
    console.log(' ', [event.domainId, event.workflowId, event.agentId, event.attemptId ?? event.runId ?? event.scheduleId, event.correlationId].filter(Boolean).join(' '));
  }
}

let options;
try {
  options = parseArgs({ options: { workflow: { type: 'string' }, case: { type: 'string' }, json: { type: 'boolean' }, help: { type: 'boolean' } } }).values;
} catch { /* Report usage without echoing unexpected values. */ }
if (!options || options.help || options.workflow === '' || options.case === '' || (options.workflow && options.case)) {
  console.log(usage);
  if (!options?.help) process.exitCode = 2;
} else {
  try {
    const report = inspect(options);
    if (!report) { console.error('Unknown workflow or run. Check the ID and HOMELAB_DATA_DIR.'); process.exitCode = 1; }
    else if (options.json) console.log(JSON.stringify(report));
    else printReport(report);
  } catch (error) {
    console.error(error instanceof AppError ? error.message :
      'Could not read the Home Lab journal. Set HOMELAB_DATA_DIR to an existing Home Lab data directory.');
    process.exitCode = error instanceof AppError && error.status === 400 ? 2 : 1;
  }
}
