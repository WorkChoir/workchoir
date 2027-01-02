import { digest } from './store.mjs';
import { workflows } from './catalog.mjs';

// The Review inbox and the board share this rule. Home Lab reads the result as
// needsOwner, so the two can never disagree about what waits on the owner.
const caseStates = new Set(['design_review', 'review_ready', 'outcome_review', 'waiting_answer']);
const runStates = new Set(['waiting_review', 'waiting_answer']);

export function needsOwner(kind, record) {
  return kind === 'run' ? runStates.has(record.status)
    : !record.historyConflict && !record.continuedBy && caseStates.has(record.status);
}

function runQuestion(run) {
  if (run.status !== 'waiting_answer') return '';
  return (run.results?.at(-1)?.output?.openQuestions ?? []).filter(q => q.blocking).map(q => q.question).join('\n');
}

// The few fields a notice may carry. Summaries, evidence, files and errors
// stay out of this object, so no later formatting change can publish them.
export function ownerItem(kind, record, agentName = () => undefined) {
  if (record.archive?.archived || !needsOwner(kind, record)) return null;
  const run = kind === 'run';
  const steps = run ? record.definition?.steps ?? [] : [];
  const step = record.status === 'waiting_answer' ? steps[record.stepIndex] : steps.findLast(s => s.kind === 'agent');
  const question = (run ? runQuestion(record) : record.question) || '';
  const proof = run ? record.reviewDigest : record.evidence?.digest ?? record.planDigest;
  return {
    key: kind + ':' + record.id, kind, id: record.id, domainId: record.domainId || record.projectId, status: record.status,
    title: (run ? record.definition?.name : record.title) || 'Untitled work',
    agent: (run ? step?.agentId && agentName(step.agentId) : workflows.find(w => w.id === record.workflowId)?.role) || 'Agent',
    question, signature: digest([record.status, question, proof ?? null])
  };
}
