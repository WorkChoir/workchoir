// Run from the repository root with npm run example:conversation.
// The model, owner and coordinator are scripted. All records stay in memory.
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { Conversations } from '../../lib/conversations.mjs';
import { WorkflowService } from '../../lib/domain-workflows.mjs';
import { PlatformStore } from '../../lib/platform-store.mjs';

const store = new PlatformStore(':memory:');
const evidence = 'The door sign says 2 pm. The newsletter says 4 pm. Both refer to Saturday.';
const question = 'Which closing time applies this Saturday, and from what date?';
const replies = [
  {
    reply: 'Start with the information visitors see.',
    question: 'What time do the door sign and newsletter give for Saturday?',
    recommendation: 'Compare the two notices before assuming either is correct.',
    open: [{ question: 'Do the notices disagree?', dependsOn: 'Read both notices' }],
    steps: []
  },
  {
    reply: 'The notices disagree. The Hours researcher can prepare the conflict for the owner.',
    question, recommendation: 'Ask the person responsible for opening hours.',
    open: [{ question, dependsOn: 'Owner confirmation' }],
    steps: [{ title: 'Compare notices', specialist: 1, skill: 'investigate',
      instructions: 'Quote both times and prepare one question for the owner.' }]
  }
];

try {
  const domain = store.create('domains', { name: 'Community library', enabled: true }, 'library');
  const capabilities = ['context.read', 'artifact.write'];
  const agent = store.create('agents', {
    domainId: domain.id, name: 'Hours researcher', state: 'active', capabilities
  }, 'researcher');
  const workflows = new WorkflowService({ store });
  const conversation = new Conversations({
    store, workflows, domains: { get: id => store.get('domains', id) },
    documentation: { context: () => ({ inputDigest: 'example', provider: false }) },
    model: async () => ({ refs: [], terms: [], decisions: [], excluded: ['Publication'],
      goal: 'Find out why visitors arrive after closing.',
      success: 'The owner can compare the two times and identify what needs confirmation.',
      ...replies.shift() }),
    workflowEngine: { state: 'ready' } // Simulated coordinator for this in-memory store only.
  });
  const command = (action, input) => conversation.execute(domain.id, action, input, crypto.randomUUID());
  async function ask(message, skillId, previous) {
    const { id } = command('send', { agentId: 'advisor', skillId, message,
      ...(previous && { id: previous.id, expectedRevision: previous.revision }) });
    await conversation.pending.get(id);
    const thread = command('open', { id });
    const { answer, error } = thread.turns.at(-1);
    assert.ok(answer, error);
    console.log('You · ' + message);
    console.log('Advisor · ' + answer.reply + ' ' + answer.question);
    return thread;
  }

  console.log('Community library · scripted example · no live services');
  const first = await ask('People keep arriving after we close on Saturdays.', 'investigate');
  const thread = await ask(evidence, 'grill-with-docs', first);
  const { goal, success, steps } = thread.turns.at(-1).answer;
  const instructions = await readFile(new URL('compare-notices/SKILL.md', import.meta.url), 'utf8');
  const { skill } = command('skill', { agentId: agent.id, name: 'compare-notices',
    instructions, parts: ['document'] });
  const input = {
    id: thread.id, expectedRevision: thread.revision,
    plan: { name: 'Check Saturday hours', goal, notes: evidence, success,
      steps: steps.map(step => ({ ...step, skillId: skill.id })) }
  };
  const { digest, definition, methods } = command('preview', input);
  assert.deepEqual(definition.steps.map(step => step.kind), ['agent', 'owner-review']);
  assert.deepEqual(definition.steps[0].capabilities, capabilities);
  assert.deepEqual(methods[0].parts, ['Record decisions', 'compare-notices']);
  assert.equal(store.list('workflowRuns').length, 0);
  console.log('Preview · ' + methods[0].parts.join(' → ') + ' → Owner review');
  console.log('Permissions · ' + capabilities.join(' · '));

  // A real UI waits for the owner's decision on the displayed preview.
  const approved = { ...input, digest };
  if (process.argv.includes('--save')) {
    const { workflowId } = command('save', approved);
    assert.equal(store.get('workflows', workflowId).status, 'draft');
    assert.equal(store.list('workflowRuns').length, 0);
    console.log('Save for reuse · One inactive draft in memory. No run started.');
  } else {
    const { runId } = command('run', approved);
    const { attempt } = workflows.claim(runId);
    const run = workflows.markExecuting(runId, attempt.id);
    const result = workflows.handoff(runId, {
      expectedRevision: run.revision, attemptId: attempt.id,
      result: { status: 'completed', summary: evidence + ' ' + question, artifacts: [] }
    });
    assert.equal(result.status, 'waiting_review');
    assert.equal(store.list('workflows').length, 0);
    console.log('Run once · ' + result.status + ' · No reusable workflow created.');
  }
  assert.equal(store.list('schedules').length, 0);
  console.log('No schedule created. Neither notice changed.');
} finally {
  store.close();
}
