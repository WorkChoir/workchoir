import { digest } from './store.mjs';

// Only these descriptions may cross into the journal, API or CLI. Exceptions can
// contain provider output, credentials, connection strings and absolute paths.
const definitions = {
  temporal_startup: ['coordinator', 'Temporal could not start.', 'Check the Temporal service, namespace and installed dependencies.'],
  worker_stopped: ['worker', 'The durable worker stopped.', 'Check worker configuration and restart Home Lab.'],
  temporal_unavailable: ['connectivity', 'Temporal is unreachable.', 'Check the configured address and coordinator health.', true],
  temporal_namespace: ['configuration', 'Temporal could not find the namespace.', 'Check the configured namespace and its initialization.'],
  temporal_denied: ['configuration', 'Temporal denied access.', 'Check the configured identity and namespace permissions.'],
  schedule_calendar: ['configuration', 'Temporal rejected the schedule calendar.', 'Check calendar values and the SDK weekday encoding.'],
  schedule_timezone: ['configuration', 'Temporal rejected the schedule timezone.', 'Check that the configured IANA timezone is available.'],
  schedule_invalid: ['configuration', 'Temporal rejected the schedule definition.', 'Check the reviewed schedule and SDK compatibility.'],
  schedule_pending: ['dispatch', 'Schedule delivery is pending.', 'Inspect the schedule revision and Temporal service.', true],
  start_pending: ['dispatch', 'Run dispatch is pending.', 'Check the workflow identity and Temporal service.', true],
  signal_pending: ['dispatch', 'Review signal delivery is pending.', 'Check the target run and coordinator health.', true],
  relay_error: ['dispatch', 'Pending commands could not be read or delivered.', 'Check journal availability and the outbox relay.'],
  missing_record: ['journal', 'A required business record is missing.', 'Reconcile the affected workflow and its journal records.'],
  admission_failed: ['workflow', 'The workflow was not admitted.', 'Check the activated revision and Agent permissions.'],
  authority_changed: ['authority', 'The approved Agent or repository binding changed.', 'Review and activate a current workflow revision.'],
  execution_unknown: ['runtime', 'Agent termination could not be confirmed.', 'Reconcile the attempt and verify shutdown before starting more work.'],
  runtime_unavailable: ['runtime', 'The approved runtime is unavailable.', 'Inspect Agent readiness and native provider enrollment.'],
  runtime_boundary: ['runtime', 'Runtime isolation could not be verified.', 'Inspect the sandbox policy, mounts and pinned images.'],
  execution_failed: ['runtime', 'The Agent step failed.', 'Inspect runtime readiness and the recorded attempt.'],
  step_canceled: ['workflow', 'The step was canceled or timed out.', 'Check the deadline and attempt status before preparing new work.'],
  code_adapter_missing: ['configuration', 'The repository preparation adapter is unavailable.', 'Configure the trusted code adapter before starting new work.'],
  no_sources: ['research', 'No approved source evidence was captured.', 'Check source bindings, reachability and snapshot size limits.'],
  source_changed: ['integrity', 'Captured source evidence changed.', 'Inspect snapshot integrity and prepare new evidence.'],
  publication_merge: ['publication', 'The approved correction has no verified merge.', 'Check the exact reviewed patch and merge into main before observing the corrected article.', true],
  publication_checks: ['publication', 'A required outcome check is still open.', 'Open the Developer Case and verify every required check before requesting drafts.', true],
  publication_missing: ['publication', 'The article URL returned HTTP 404.', 'Confirm the release and the configured URL. Home Lab will check again.', true],
  publication_network: ['connectivity', 'The article check timed out or could not reach the site.', 'Check DNS and network access from the Home Lab host. Home Lab will retry.', true],
  publication_server: ['publication', 'The publisher returned a server error.', 'Inspect the hosting provider and deployment health. Home Lab will retry.', true],
  publication_mismatch: ['integrity', 'The public page did not match the reviewed article.', 'Check the title, canonical URL, article text and HTML response at the approved destination.'],
  publication_configuration: ['configuration', 'The Domain, repository, site or assigned manager changed.', 'Review the original publishing configuration and manager permissions before proceeding.'],
  publication_handoff: ['workflow', 'The verified article could not be handed to the manager.', 'Inspect the pinned manager, workflow permissions and journal. Recheck publication after resolving the failure.'],
  publication_check_failed: ['publication', 'The publication check could not complete.', 'Inspect the response format, host logs and journal availability. Recheck publication after resolving the failure.'],
  citation_invalid: ['research', 'A citation does not match approved captured evidence.', 'Check the citation URLs against the source snapshot.'],
  unsafe_artifact: ['integrity', 'An artifact failed collection or integrity checks.', 'Inspect the handoff and approved artifact types, sizes and hashes.'],
  invalid_result: ['contract', 'The worker result failed validation.', 'Check the declared output contract and result format.']
};
const defaults = {
  'publication.check': 'publication_check_failed',
  'temporal.startup': 'temporal_startup', 'temporal.worker': 'worker_stopped', 'temporal.flush': 'relay_error',
  'workflow.schedule': 'schedule_pending', 'workflow.start': 'start_pending', 'workflow.signal': 'signal_pending',
  'workflow.admit': 'admission_failed', 'workflow.claim': 'admission_failed', 'workflow.execute': 'execution_failed'
};
const scopeFields = ['domainId', 'workflowId', 'scheduleId', 'runId', 'attemptId', 'agentId', 'stepId'];
export function isDiagnosticIdentifier(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,255}$/.test(value) &&
    !/(?:^|:)(?:sk-|gh[pousr]_|github_pat_|xox[baprs]-|AKIA|ASIA)/i.test(value);
}
function scope(input) {
  return Object.fromEntries(scopeFields.filter(key => isDiagnosticIdentifier(input[key])).map(key => [key, input[key]]));
}
function classify(operation, error) {
  if (operation === 'publication.check') {
    const status = error?.statusCode ?? error?.status;
    if (status === 404) return 'publication_missing';
    if (error?.code === 'source_timeout' || error?.name === 'TimeoutError' || error?.name === 'AbortError' ||
        [error?.code, error?.cause?.code].some(code => ['ABORT_ERR', 'ENOTFOUND', 'EAI_AGAIN', 'ETIMEDOUT', 'ECONNREFUSED', 'ECONNRESET', 'ENETUNREACH', 'EHOSTUNREACH'].includes(code))) return 'publication_network';
    if (status >= 500 && status < 600) return 'publication_server';
    if (error?.code === 'publication_unconfirmed') return 'publication_mismatch';
    if (['publication_configuration', 'publication_handoff', 'publication_merge', 'publication_checks'].includes(error?.code)) return error.code;
    return defaults[operation];
  }
  if (operation === 'temporal.worker') return 'worker_stopped';
  if (operation === 'workflow.schedule') {
    const detail = typeof error?.message === 'string' ? error.message.slice(0, 512) : '';
    if (/CalendarSpec|dayOfWeek|calendar spec/i.test(detail)) return 'schedule_calendar';
    if (/time\s?zone/i.test(detail)) return 'schedule_timezone';
    if (error instanceof TypeError || error?.code === 3 || error?.cause?.code === 3) return 'schedule_invalid';
  }
  if (error?.code === 'record_not_found') return 'missing_record';
  if (operation === 'workflow.execute' || operation === 'workflow.claim' || operation === 'workflow.admit') {
    if (error?.executionStopped === false) return 'execution_unknown';
    switch (error?.code) {
      case 'source_snapshot_changed': return 'source_changed';
      case 'research_unavailable': case 'sources_unavailable': case 'sources_required': return 'no_sources';
      case 'unverified_citation': return 'citation_invalid';
      case 'artifact_changed': case 'unsafe_artifact': case 'handoff_changed': case 'cross_domain_handoff': return 'unsafe_artifact';
      case 'invalid_result': case 'code_evidence_missing': return 'invalid_result';
      case 'canceled': case 'step_deadline': case 'ABORT_ERR': return 'step_canceled';
      case 'code_adapter_missing': return 'code_adapter_missing';
      case 'agent_inactive': case 'agent_authority_changed': case 'binding_revision_changed': case 'agent_revision_changed':
      case 'workflow_authority_changed': case 'step_capability_denied': return 'authority_changed';
      case 'runtime_not_ready': case 'runtime_not_provisioned': case 'runtime_auth_missing': case 'runtime_command_failed': return 'runtime_unavailable';
      case 'runtime_stop_unknown': case 'runtime_create_unknown': case 'attempt_already_started': return 'execution_unknown';
    }
    if (typeof error?.code === 'string' && error.code.startsWith('runtime_')) return 'runtime_boundary';
    if (error instanceof SyntaxError) return 'invalid_result';
  } else {
    const codes = [error?.code, error?.cause?.code];
    if (error?.name === 'NamespaceNotFoundError' || (operation === 'temporal.startup' && codes.includes(5))) return 'temporal_namespace';
    if (codes.some(code => [7, 16].includes(code))) return 'temporal_denied';
    if (codes.some(code => [4, 14, 'ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND'].includes(code))) return 'temporal_unavailable';
  }
  return defaults[operation];
}

function describe(operation, code, identifiers) {
  const [category, cause, recovery, retryable = false] = definitions[code];
  const identity = { operation, code, ...scope(identifiers) };
  const correlationId = digest(identity);
  return { ...identity, category, cause, recovery, retryable, correlationId, id: correlationId };
}

// Reconstruct from the closed vocabulary even when reading an older journal.
export function safeDiagnostic(record) {
  if (!Object.hasOwn(defaults, record?.operation) || !Object.hasOwn(definitions, record?.code)) return null;
  const result = describe(record.operation, record.code, record);
  for (const key of ['createdAt', 'updatedAt']) {
    const value = record[key];
    if (typeof value === 'string' && Number.isFinite(Date.parse(value))) result[key] = new Date(value).toISOString();
  }
  for (const key of ['revision', 'occurrences']) if (Number.isSafeInteger(record[key]) && record[key] > 0) result[key] = record[key];
  return result;
}

export function recordDiagnostic(store, operation, error, identifiers = {}) {
  if (!Object.hasOwn(defaults, operation)) operation = 'temporal.flush';
  const event = describe(operation, classify(operation, error), identifiers);
  // Diagnostics must never replace a failed attempt's primary state transition,
  // hold its lease, or prevent the coordinator reporting a journal outage.
  try {
    return store.transaction(() => {
      let existing;
      try { existing = store.get('diagnostics', event.id); } catch (failure) { if (failure.status !== 404) throw failure; }
      if (existing) return store.put('diagnostics', { ...event, occurrences: existing.occurrences + 1 }, existing.revision);
      const saved = store.create('diagnostics', { ...event, occurrences: 1 }, event.id);
      store.pruneRecords('diagnostics', 100);
      return saved;
    });
  } catch { return event; }
}

export function listDiagnostics(store) {
  return store.list('diagnostics').map(safeDiagnostic).filter(Boolean).sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, 100);
}
