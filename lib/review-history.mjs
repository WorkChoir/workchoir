import { digest, AppError } from './store.mjs';

const requireThat = (ok, status = 400) => {
  if (!ok) throw new AppError(status, 'review_history', 'Check the review file, its integrity and current access.');
};
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const schema = 'workchoir.history/v1';
const fields = (item, keys) => item && typeof item === 'object' && !Array.isArray(item) &&
  Object.keys(item).sort().join(' ') === keys.split(' ').sort().join(' ');

// Only synthetic identifiers, finite states and artifact fingerprints leave the
// workspace. No user-authored string or executable object is a portable grant.
export function reviewBundle(snapshot, { kind, id, revision }) {
  const root = snapshot.requests.find(r => r.kind === kind && r.id === id);
  requireThat(root && root.revision === revision, 409);
  const scope = snapshot.requests.filter(r => r.domainId === root.domainId);
  const byHref = new Map(scope.map(r => [r.href,r]));
  const family = new Set([root]);
  for (const row of family) {
    for (const link of row.links) if (byHref.has(link.href)) family.add(byHref.get(link.href));
    requireThat(family.size <= 500, 413);
  }
  const ids = new Map([...family].map((r,index) => [r.href,index]));
  const records = [...family].map(r => {
    const run = r.kind === 'run' && snapshot.workflowRuns.find(i => i.id === r.id && i.domainId === r.domainId);
    const c = r.kind === 'case' && snapshot.cases.find(i => i.id === r.id && i.projectId === r.domainId);
    const checks = snapshot.outcomeChecks.filter(i => i.domainId === r.domainId &&
      ((r.kind === 'case' && i.caseId === r.id) || (r.kind === 'outcome' && i.outcomeId === r.id)));
    const artifacts = [
      ...(run?.results || []).flatMap(item => (item.output?.artifacts || []).map(f => f.sha256)),
      ...(c?.contextBundle?.files || []).map(f => f.sha256)
    ].filter(validHash);
    return { kind:r.kind, revision:r.revision, group:r.group ?? 'history', decision:Boolean(c?.decision || c?.planApproval || run?.decisions?.length),
      links:r.links.filter(l => ids.has(l.href) && l.href !== r.href).map(l => ids.get(l.href)),
      checks:checks.map(i => ({ required:i.required, status:i.status })), artifacts:[...new Set(artifacts)] };
  });
  return validateBundle({ format:schema, records, checksum:digest(records) });
}

export function validateBundle(input) {
  requireThat(fields(input,'format records checksum') && input.format === schema && Array.isArray(input.records) &&
    input.records.length && input.records.length <= 500 && JSON.stringify(input).length <= 480000 && input.checksum === digest(input.records));
  for (const r of input.records) {
    requireThat(fields(r,'kind revision group decision links checks artifacts') &&
      ['case','outcome','run','conversation'].includes(r.kind) && ['history','working','waiting','needs-me','verified'].includes(r.group) &&
      Number.isSafeInteger(r.revision) && r.revision > 0 && typeof r.decision === 'boolean' &&
      Array.isArray(r.links) && r.links.every(i => Number.isSafeInteger(i) && i >= 0 && i < input.records.length) &&
      Array.isArray(r.checks) && r.checks.every(c => fields(c,'required status') && ['unknown','mismatch','match','stale'].includes(c.status) && typeof c.required === 'boolean') &&
      Array.isArray(r.artifacts) && r.artifacts.every(validHash));
  }
  const visited = new Set([0]);
  for (const id of visited) for (const next of input.records[id].links) visited.add(next);
  requireThat(visited.size === input.records.length);
  return input;
}

// The embedding host supplies identity and current membership on every call.
// The local server retains its existing single-owner session boundary.
export class ReviewHistory {
  constructor(store, roles) { this.store = store; this.roles = roles; }
  authorize(actor, domainId, action) {
    const role = this.roles(actor,domainId);
    requireThat(['list','read','restore','export'].includes(action) && ({ list:['viewer','requester','operator','reviewer','owner'],
      read:['reviewer','owner'], restore:['operator','owner'], export:['owner'] })[action]?.includes(role), 403);
  }
  list(actor,domainId) {
    this.authorize(actor,domainId,'list');
    return this.store.list('reviewHistory').filter(r => r.domainId === domainId)
      .map(r => ({ id:r.id, count:r.bundle.records.length, createdAt:r.createdAt }));
  }
  restore(actor, domainId, input) {
    this.authorize(actor,domainId,'restore');
    const bundle = validateBundle(input);
    const id = digest([domainId,bundle.checksum]);
    this.store.transaction(() => {
      if (!this.store.list('reviewHistory').some(r => r.id === id))
        this.store.create('reviewHistory', { domainId, bundle }, id);
    });
    return { id };
  }
  read(actor,domainId,id) {
    this.authorize(actor,domainId,'read');
    requireThat(validHash(id));
    const row = this.store.get('reviewHistory',id);
    requireThat(row.domainId === domainId,404);
    return validateBundle(row.bundle);
  }
}

export function handleHistory(request, pathname, {body, json, response, history, domains, bootstrap}) {
  if (pathname !== '/api/review-history' || request.method !== 'POST') return false;
  return body(request, 520000).then(input => {
    const { domainId, action } = input;
    domains.get(domainId);
    const actor = 'local-owner';
    history.authorize(actor,domainId,action);
    let result;
    if (action === 'export') {
      const snapshot = bootstrap(false);
      requireThat(snapshot.requests.some(r => r.domainId === domainId && r.id === input.id && r.kind === input.kind),404);
      result = reviewBundle(snapshot, input);
    } else if (action === 'restore') result = history.restore(actor,domainId,input.bundle);
    else if (action === 'list') result = history.list(actor,domainId);
    else result = history.read(actor,domainId,input.id);
    json(response,200,result);
    return true;
  });
}
