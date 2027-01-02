import { AppError } from './store.mjs';

export const library = [
  ['investigate', 'Investigate', 'Separate the symptom, observed evidence and possible causes. Suggest the smallest read-only check that could disprove the leading explanation.'],
  ['clarify', 'Clarify the goal', 'Use known facts first. Ask the next consequential question and explain a recommended answer. Wait for the owner before treating a recommendation as a decision.'],
  ['document', 'Record decisions', 'Preserve agreed vocabulary, trade-offs, rejected alternatives and owner decisions in the notes. Flag assumptions separately.'],
  ['map', 'Map decisions', 'Name the destination. Organize unresolved questions by dependency, starting with those answerable now. Explain which decision unlocks which later choices.'],
  ['plan', 'Plan the work', 'Propose the smallest useful sequence with an owner, handoff and evidence of success for each step. Preserve unresolved dependencies.'],
  ['grill-with-docs', 'Grill with docs', 'Clarify one decision at a time and keep a living record of the agreement.', ['clarify', 'document']],
  ['wayfinder', 'Wayfinder', 'Explore an uncertain goal across sessions and map decisions before committing to work.', ['investigate', 'map', 'clarify', 'document']]
].map(([id, name, instructions, parts = []]) => ({ id, name, instructions, parts }));

const specialist = a => !a.guideOnly &&
  ['context.read', 'artifact.write'].every(cap => a.capabilities?.includes(cap));

export const canConverse = a => a?.state === 'active' && specialist(a);

function check(condition, message) {
  if (!condition) throw new AppError(400, 'invalid_skill', message);
}
export function catalog(store, domainId) {
  return [...library, ...store.list('skills').filter(s => s.domainId === domainId)];
}

// A Skill is prose. The host resolves only explicit references, never paths,
// tools, front matter permissions or model-authored commands.
export function resolveSkill(skills, agentId, id) {
  const resolved = [], seen = new Set();
  function visit(key, path) {
    check(!path.includes(key) && path.length < 6, 'Skill references must be acyclic and at most six levels deep.');
    if (seen.has(key)) return;
    const skill = skills.find(item => item.id === key);
    check(skill && (!skill.agentId || skill.agentId === agentId), 'Choose a Skill available to this Agent in this Domain.');
    for (const part of skill.parts) visit(part, [...path, key]);
    seen.add(key);
    resolved.push(skill);
  }
  visit(id, []);
  const instructions = resolved.map(s => s.name + '\n' + s.instructions).join('\n\n');
  check(resolved.length <= 12 && instructions.length <= 24000, 'Use a smaller combination of Skills.');
  return { name: resolved.at(-1).name, instructions, parts: resolved.map(s => s.name) };
}

// Only the server's starter catalogue passes the fourth argument. A saved Skill cannot activate an Agent.
export function createSkill(store, domainId, { agentId, name, instructions, parts = [] }, { allowDraft = false } = {}) {
  check(typeof agentId === 'string' && agentId.length > 0, 'Choose an Agent.');
  const agent = store.get('agents', agentId);
  check(agent.domainId === domainId && (canConverse(agent) || (allowDraft && agent.state === 'draft' && specialist(agent))), 'Select an active specialist in this Domain.');
  check(typeof name === 'string' && name.trim() && name.length <= 80, 'Name the Skill in up to 80 characters.');
  check(Array.isArray(parts) && parts.length <= 8 && new Set(parts).size === parts.length, 'Choose up to eight distinct Skills.');
  check(typeof instructions === 'string' && (instructions.trim() || parts.length) && instructions.length <= 20000 &&
    !instructions.includes('\0'), 'Use up to 20,000 characters of plain instructions or select Skills to combine.');
  const skill = { name: name.trim(), agentId, domainId, instructions: instructions.trim(), parts };
  const existing = catalog(store, domainId);
  check(!existing.some(s => (!s.agentId || s.agentId === agentId) && s.name.toLowerCase() === skill.name.toLowerCase()), 'Choose a different Skill name for this Agent.');
  const preview = resolveSkill([...existing, { ...skill, id: 'preview' }], agentId, 'preview');
  // Advisory only. A Skill stays plain text regardless of this label.
  if (/^(?:\s*```(?:ba|z|fi)?sh|#!\/|\s*(?:requires|scripts|allowed-tools):)|\b(?:scripts\/|npm (?:run|install)|npx |pip install |python3? \S+\.py)/im.test(preview.instructions)) {
    skill.executableRequirements = true;
  }
  return store.create('skills', skill);
}
