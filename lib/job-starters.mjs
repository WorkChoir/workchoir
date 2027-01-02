import { AppError } from './store.mjs';

// A starter is a suggestion. The conversation, Agent and review policies
// still decide what can actually be read or started.
export const workTypes = [
  ['diagnose', 'Diagnose a problem', 'Investigate', 'developer', 'investigate', 'The preview changed but the live site is old.', 'Separate the symptom from possible causes and find the smallest useful check.', 'Explain the cause with evidence or identify the exact missing observation.'],
  ['research', 'Research and recommend', 'Investigate', 'researcher', 'wayfinder', 'What should we write about next week?', 'Compare approved sources and suggest distinct ideas with trade-offs.', 'Cite evidence and uncertainty for each idea. Leave selection to the owner.'],
  ['triage', 'Triage and respond', 'Investigate', 'product-manager', 'investigate', 'Several readers reported the same problem.', 'Group reports, reproduce the problem and draft a response.', 'Verify the resolution or record a disposition. Review any reply before sending.'],
  ['design', 'Decide or design', 'Make a change', 'designer', 'grill-with-docs', 'Simplify the first visit on mobile and desktop.', 'Compare options and describe components, states and accessibility.', 'Review one version with annotated screens, acceptance criteria and an explicit handoff.'],
  ['deliver', 'Implement and deliver', 'Make a change', 'developer', 'plan', 'Ship the approved experience in small changes.', 'Prepare a sequence of independently reviewable changes and target environments.', 'Confirm required releases and the requested behavior. Documentation alone cannot prove implementation.'],
  ['publish', 'Publish or correct content', 'Make a change', 'content-editor', 'plan', 'Correct an existing article and prepare distribution drafts.', 'Define the exact revision and its canonical destination.', 'Verify the live content and review requested social drafts separately from posting.'],
  ['refresh', 'Reconcile and refresh', 'Make a change', 'content-editor', 'map', 'Our directory and search show different opening hours.', 'Resolve the source of truth and list affected downstream views.', 'Verify both the record and downstream search results with dated evidence.'],
  ['transfer', 'Onboard or transfer responsibility', 'Make a change', 'product-manager', 'document', 'Hand a release check to a new maintainer.', 'Prepare a reproducible procedure, permission checklist and escalation route.', 'The recipient can repeat the task with independent credentials and explain how to escalate.'],
  ['experiment', 'Experiment and learn', 'Check a result', 'product-manager', 'clarify', 'Did the new introduction improve completion?', 'Compare an approved aggregate with a baseline over an agreed window.', 'Report limitations. Decide to continue, revise, stop or mark the result inconclusive.'],
  ['monitor', 'Operate and monitor', 'Check a result', 'developer', 'investigate', 'Check whether production serves the approved revision.', 'Identify the target, threshold, owner, next observation and expiry.', 'Record the observation and escalate exceptions. Get separate approval for recurring work.']
].map(([id, name, group, role, skill, example, objective, success]) => Object.freeze({
  version: 1, id, name, group, role, skill, example, objective, success,
  capabilities: ['context.read', 'artifact.write'], automatic: false
}));

export const intents = {
  answer: 'Answer the question with evidence and uncertainties. Return no steps. Do not prepare a workflow.',
  plan: 'Propose reviewable steps and their owners. No work has started.',
  prepare: 'Draft a precise handoff for a change, including scope, constraints, files or outputs, and independent acceptance checks. No change has been authorized.'
};

export function jobFor(turn) {
  const type = workTypes.find(t => t.id === (turn.workType ?? 'diagnose'));
  const intent = turn.intent ?? 'plan';
  if (!type || typeof intent !== 'string' || !Object.hasOwn(intents, intent)) throw new AppError(400, 'invalid_job', 'Choose an available work type and intent.');
  return { type, intent };
}

// Advice only. A change of direction never carries forward a decision.
export function directionFor(message, previous) {
  if (!previous) return;
  message = message.trim().replace(/\b(?:do not|don['’]t|never|avoid|no need to)\s+(?:replace|migrate|switch|change|remove|rethink|abandon|rewrite|drop|stop using)\b[^.!?,;]*/gi, '');
  if (/\b(?:typo|spelling|punctuation|grammar)\b/i.test(message) && !/\b(?:replace|rethink|instead|framework|architecture)\b/i.test(message)) return;
  if (/\b(?:replace|migrate|switch|change|remove|rethink|instead|abandon|move (?:off|away|out)|different|rewrite|drop|no longer|stop using)\b/i.test(message) &&
      /\b(?:platform|framework|design|architecture|database|stack|language|approach|provider|strategy|requirements?|target|scope|audience|goals?|instead|from|to)\b/i.test(message)) {
    return { kind: 'revise', reason: 'The new direction may change an earlier decision. Revisit design and review the affected steps before implementation.',
      affected: [...(previous.decisions ?? []), ...(previous.steps ?? []).map(s => s.title)].slice(0, 24) };
  }
  if (/^(?:do it differently|change (?:it|this|that)|start over|try again|something is off)[.!?\s]*$/i.test(message))
    return { kind: 'clarify', reason: 'Which result or constraint should change?' };
}
