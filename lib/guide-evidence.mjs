import { digest } from './store.mjs';

const labels = { design: 'Intended design', implementation: 'Implemented behavior', observation: 'Observed outcome' };
const ignores = new Set('a an how why was were when in our does have has this to for the what and it is of or do on did which can there i about are will please from'.split(' '));
const words = text => (text.toLowerCase().match(/[\p{L}\d]+/gu) || []).filter(w => !ignores.has(w))
  .map(word => word.replace(/^expir(?:es?|ed|y|ation|ing)$/, 'expire').replace(/(.{3})s$/, '$1'));
const normalized = text => words(text).join(' ');

function classify(source, path) {
  if (source.claimKind) return source.claimKind;
  if (source.kind === 'work' && /^(Workflow|Lifecycle)\//.test(path)) return 'design';
  if (['work', 'url', 'ticket', 'summary'].includes(source.kind)) return 'observation';
  if (/\.(?:mjs|cjs|js|ts|jsx|tsx|py|rb|sh|go|rs|java|swift|json|yaml|yml|toml|sql|css|html)$/i.test(path)) return 'implementation';
  return 'design';
}

// Visit both ends and progressively subdivide each range. A large file
// receives a sample from across its length even on a small excerpt budget.
function* spread(indices) {
  if (!indices.length) return;
  yield indices[0];
  if (indices.length > 1) yield indices.at(-1);
  for (let parts = 2; parts < indices.length * 2; parts *= 2) {
    for (let i = 1; i < parts; i += 2) {
      const start = Math.floor((indices.length - 1) * (i - 1) / parts);
      const end = Math.floor((indices.length - 1) * (i + 1) / parts);
      if (end > start + 1) yield indices[Math.floor((indices.length - 1) * i / parts)];
    }
  }
}

function* sections(file, managed) {
  const lines = file.text.split(/\r?\n/);
  if (!managed) {
    for (let i = 0; i < lines.length; i++) yield* fragments(lines[i], i);
    return;
  }
  const groups = [[], [], [], [], []];
  const seen = new Set();
  for (const [i, raw] of lines.entries()) {
    const text = raw.trim().slice(0, 480);
    if (!text || seen.has(text) || !/[\p{L}\d]/u.test(text)) continue;
    seen.add(text);
    let category = 4;
    if (/^#{1,6}\s/.test(text)) category = 3;
    else if (/^(?:import |from \S+ import |using |#include |package )|= require\(/.test(text)) continue;
    else if (/\b(?:GET|POST|PUT|PATCH|DELETE)\s+\/|\/api\/|\b(?:router|app)\.(?:get|post|patch|put|delete)|authoriz|permission|access.?denied|\b(?:npm|pnpm|yarn|docker|make|curl|uv|go|cargo)\s+|^(?:\d+[.)] |Step |Stage |-\s+run:)/i.test(text)) category = 0;
    else if (/^(?:return |raise |throw |if[ (]|guard |await |yield |case |run: |-\s+uses:)|\b(?:publish|deploy|approve|reject|submit|validate|fetch|dispatch|send|create|update|delete)\w*\s*\(/i.test(text)) category = 1;
    else if (/^(?:export |public |async |static )*(?:def |class |function |interface |func |service |module |type |const )/.test(text)) category = 2;
    else if (/[\p{L}]{2,}\s+[\p{L}]{2,}/u.test(text)) category = 1;
    groups[category].push(i);
  }
  const streams = groups.map(spread);
  const later = [];
  let emitted;
  do {
    emitted = false;
    for (const category of [0, 1, 2, 1, 3, 0, 1, 4, 1, 2, 0, 1]) {
      const { value: i, done } = streams[category].next();
      if (done) continue;
      emitted = true;
      const parts = fragments(lines[i], i);
      yield parts.next().value;
      if (lines[i].length > 480) later.push(parts);
    }
  } while (emitted);
  for (const parts of later) yield* parts;
}
function* fragments(raw, i) {
  const line = raw.trim();
  for (let offset = 0; offset < line.length; offset += 480) {
    yield { line: i + 1, text: line.slice(offset, offset + 480), part: line.length > 480 ? ' (part ' + (1 + offset / 480) + ')' : '' };
  }
}

// Every extract points back to an immutable file and line. No source text is executed.
export function passages(source, data, versionId, retrievedAt) {
  const claims = [];
  const limit = source.managed ? 960 : 240;
  const queues = data.files.map(file => ({ file, iterator: sections(file, source.managed) }));
  while (queues.length) {
    const { file, iterator } = queues.shift();
    const { value, done } = iterator.next();
    if (done) continue;
    if (claims.length >= limit) {
      data.gaps.push('Search covers ' + limit + ' representative passages. Open the source for the remaining text.');
      return claims;
    }
    const { text, line, part } = value;
    claims.push({ id: versionId + '.' + claims.length, kind: classify(source, file.path), text, topic: source.topic || '',
      citation: { sourceId: source.id, versionId, name: source.name, version: data.version, location: file.path + ':' + line + part,
        line, path: file.path, sha256: file.sha256, retrievedAt, observedAt: file.observedAt } });
    queues.push({ file, iterator });
  }
  return claims;
}

// Conservative discrepancy candidates, never a verdict. Compare like quantities and
// opposite outcomes only within the same named topic or a matching statement.
export function discrepancies(claims) {
  const groups = new Map();
  for (const claim of claims) {
    const text = normalized(claim.text.replace(/([a-z])([A-Z])/g, '$1 $2'));
    const values = [...text.matchAll(/\b(\d+)\s+(day|week|month|hour|minute|second|year|attempt|time|request)\b/g)];
    const state = text.match(/\b(enabled|disabled|passed|failed|allowed|denied|accepted|rejected)\b/);
    const comparisons = values.map(match => [match[2], match[1]]);
    if (!values.length) {
      const assignment = text.match(/\b(day|week|month|hour|minute|second|year|attempt)\s+(\d+)\b/);
      if (assignment) comparisons.push([assignment[1], assignment[2]]);
    }
    if (state) comparisons.push(['status', state[1]]);
    if (!comparisons.length && claim.topic && /\b\d+\b/.test(text)) comparisons.push(['value', text.match(/\b\d+\b/)[0]]);
    for (const [unit, value] of comparisons) {
      const topic = claim.topic || text.replace(/\b(?:\d+|enabled|disabled|passed|failed|allowed|denied|accepted|rejected)\b/g, '').replace(/\s+/g, ' ').trim().slice(0, 120);
      if (!topic) continue;
      const key = digest([normalized(topic), unit]);
      if (!groups.has(key)) groups.set(key, { topic, key, values: new Map(), sources: new Set() });
      const group = groups.get(key);
      group.values.set(claim.id, value);
      group.sources.add(claim.citation.sourceId + '/' + claim.citation.path);
    }
  }
  return [...groups.values()].filter(group => group.sources.size > 1 && new Set(group.values.values()).size > 1)
    .map(({ topic, key, values }) => ({ topic, key, claimIds: [...values.keys()].slice(0, 40),
      proposal: 'Compare the cited versions for ' + topic + ' and confirm which rule applies before changing the handbook.' }));
}

export function answerGuide(view, question) {
  const terms = new Set(words(question));
  const score = text => {
    const available = new Set(words(text));
    return [...terms].filter(term => available.has(term)).length;
  };
  const current = new Map(view.claims.map(item => [item.id, item]));
  const handbook = view.handbook.filter(item => !item.stale && score(item.text) && item.claimIds.every(id => current.has(id))).at(-1);
  const ranked = view.claims.map(claim => {
    const context = [claim.topic, claim.citation.name, claim.citation.path].join(' ');
    return { claim, score: 3 * score(claim.text) + score(context) };
  }).filter(item => item.score).sort((a, b) => b.score - a.score);
  const related = new Set(handbook?.claimIds);
  for (const { claim } of ranked.slice(0, 12)) if (related.size < 100) related.add(claim.id);
  const conflicts = [];
  let limited = false;
  for (const conflict of view.conflicts.filter(c => c.claimIds.some(id => related.has(id)))) {
    const additional = conflict.claimIds.filter(id => !related.has(id));
    if (related.size + additional.length > 100) { limited = true; continue; }
    for (const id of additional) related.add(id);
    conflicts.push(conflict);
  }
  const claims = [...related].map(id => current.get(id));
  const lines = [], unknown = [];
  if (handbook) lines.push('Approved handbook [' + handbook.claimIds.map((_, i) => i + 1).join(', ') + '] ' + handbook.text);
  for (const [kind, label] of Object.entries(labels)) {
    const index = claims.findIndex(claim => claim.kind === kind);
    if (index < 0) { unknown.push(label); continue; }
    lines.push(label + ' [' + (index + 1) + '] “' + claims[index].text + '”');
  }
  if (!claims.length) lines.push('No permitted source answers this question. Try a specific term or add supporting evidence.');
  else if (unknown.length) lines.push('Unknown from these passages — ' + unknown.join(', ') + '.');
  if (conflicts.length) lines.push('The sources disagree. Compare the cited versions before relying on this result.');
  if (limited) lines.push('More conflicts are available. Narrow your question to compare them.');
  const incomplete = limited || view.sources.some(source => source.status !== 'ready');
  if (incomplete) lines.push('Coverage is incomplete or stale. Check source status before relying on these passages.');
  return { claims, conflicts, answer: lines.join('\n'), uncertain: Boolean(unknown.length || conflicts.length || incomplete),
    citations: claims.map(claim => claim.citation) };
}
