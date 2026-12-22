// This module executes inside Temporal's deterministic workflow isolate.
const { proxyActivities, defineSignal, setHandler, condition, sleep, workflowInfo } = require('@temporalio/workflow');
const control = proxyActivities({ startToCloseTimeout: '30 seconds', retry: { maximumAttempts: 5 } });
const execution = proxyActivities({ startToCloseTimeout: '20 minutes', heartbeatTimeout: '45 seconds', retry: { maximumAttempts: 1 }, cancellationType: 'WAIT_CANCELLATION_COMPLETED' });
const reviewChanged = defineSignal('reviewChanged');

async function domainWorkflow(input) {
  let wakeVersion = 0;
  setHandler(reviewChanged, () => { wakeVersion += 1; });
  let runId = input.runId;
  if (!runId) {
    const info = workflowInfo();
    const admitted = await control.admitScheduledWorkflow({ ...input, occurrenceId: info.workflowId, scheduledAt: info.startTime.toISOString(), engineWorkflowId: info.workflowId });
    if (!admitted.id) return admitted;
    runId = admitted.id;
  }
  while (true) {
    const observed = wakeVersion;
    const run = await control.readWorkflowRun(runId);
    if (['accepted', 'rejected', 'failed', 'canceled', 'expired', 'no_change', 'blocked', 'reconciliation_required'].includes(run.status)) return { runId, status: run.status };
    if (run.status === 'waiting_review' || run.status === 'waiting_answer') { await condition(() => wakeVersion !== observed); continue; }
    const claimed = await control.claimWorkflowStep(runId);
    if (claimed.status === 'busy') { await sleep('5 seconds'); continue; }
    if (claimed.status !== 'claimed') continue;
    try { await execution.executeWorkflowStep({ runId, attemptId: claimed.attempt.id }); }
    catch (error) { await control.failWorkflowAttempt({ runId, attemptId: claimed.attempt.id, message: `Worker result unavailable: ${error.message}` }); }
  }
}
async function goalFollowUp(input) {
  const wait = Date.parse(input.due) - Date.now();
  if (wait > 0) await sleep(wait);
  return control.evaluateGoal(input);
}
module.exports = { domainWorkflow, goalFollowUp };
