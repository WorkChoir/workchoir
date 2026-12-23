import { digest } from './store.mjs';

// Compare observations of one ticket. A failed read retains the last snapshot.
// Among equally fresh observations, Project status takes precedence over Issues.
function precedence(a, b) {
  return Number(Boolean(a.error)) - Number(Boolean(b.error)) ||
    Number(b.provider === 'github-projects') - Number(a.provider === 'github-projects');
}

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

// The selected row can stay unchanged while a peer appears, disappears or
// reports a different status. Bind the capture to every visible report.
export function captureRevision(key, sources) {
  const versions = sources.map(source => [source.id, source.revision]).sort((a, b) => compare(a[0], b[0]));
  return digest([key, versions]);
}

function resolveTicket(observations) {
  // Break ties for presentation and linking only. A source ID cannot settle
  // a disagreement about the status, or choose disputed Evidence for the owner.
  observations.sort((a, b) => precedence(a.source, b.source) ||
    compare(a.source.settings.connectionId, b.source.settings.connectionId) || compare(a.source.id, b.source.id));
  const { row, source } = observations[0];
  const disputed = observations.some(other => precedence(source, other.source) === 0 && other.row.lane !== row.lane);
  return {
    key: row.key, reference: row.reference, lane: disputed ? 'waiting' : row.lane, disputed, stale: Boolean(source.error),
    displaySourceId: source.id, sourceIds: observations.map(item => item.source.id),
  };
}

function ideaLane(idea, outcome, tickets, missing) {
  if (outcome) {
    if (outcome.status === 'completed') return 'done';
    return outcome.stages.some(stage => ['blocked', 'choice', 'review'].includes(stage.status)) ||
      !outcome.stages.some(stage => stage.status === 'active') ? 'waiting' : 'progress';
  }
  if (idea.status === 'completed') return 'done';
  if (idea.status === 'deferred') return 'waiting';
  if (tickets.some(ticket => ticket.lane === 'waiting')) return 'waiting';
  if (tickets.some(ticket => ticket.lane === 'progress')) return 'progress';
  if (!missing && tickets.length && tickets.every(ticket => !ticket.stale && ticket.lane === 'done')) return 'done';
  return 'future';
}

// Only authorized rows and visible local work come in. The full link index
// lets us detect absent tickets without disclosing their keys or source names.
export function backlogCards(ideas, outcomes, sources, links) {
  const groups = new Map();
  for (const source of sources) {
    for (const row of source.rows) {
      if (!groups.has(row.key)) groups.set(row.key, []);
      groups.get(row.key).push({ source, row });
    }
  }
  const byIdea = new Map(ideas.map(idea => [idea.id, []]));
  const missing = new Set();
  for (const [key, ideaId] of links) {
    if (byIdea.has(ideaId) && !groups.has(key)) missing.add(ideaId);
  }
  const external = [];
  const tickets = [...groups.values()].map(resolveTicket);
  tickets.sort((a, b) => compare(a.reference, b.reference) || compare(a.key, b.key));
  for (const ticket of tickets) {
    const ideaId = links.get(ticket.key);
    if (ideaId) byIdea.get(ideaId).push(ticket);
    else external.push({ lane: ticket.lane, tickets: [ticket],
      captureRevision: captureRevision(ticket.key, groups.get(ticket.key).map(item => item.source)) });
  }
  const cases = new Map(outcomes.map(outcome => [outcome.id, outcome]));
  const local = ideas.map(idea => {
    const linked = byIdea.get(idea.id);
    const incomplete = missing.has(idea.id);
    const outcome = cases.get(idea.outcomeId);
    const lane = ideaLane(idea, outcome?.ideaId === idea.id ? outcome : undefined, linked, incomplete);
    return { ideaId: idea.id, lane, tickets: linked, incomplete };
  });
  return [...local, ...external];
}
