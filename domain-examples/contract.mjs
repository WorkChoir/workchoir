import { createHash } from 'node:crypto';

const fail = code => { throw new Error(code); };
const need = (condition, code) => condition || fail(code);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const text = value => typeof value === 'string' && value.trim().length > 0;
const strings = value => Array.isArray(value) && value.every(text);
const shape = (value, fields) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === Object.keys(fields).length
  && Object.entries(fields).every(([key, check]) => Object.hasOwn(value, key) && check(value[key]));
const locale = value => shape(value, { title: text, instruction: text });
const schemas = {
  TravelProposal: value => shape(value, { replaces: text, alternative: text, reason: text, source: text }),
  GroceryProposal: value => shape(value, { items: items => Array.isArray(items) && items.length > 0
    && items.every(item => shape(item, { name: text, quantity: n => Number.isFinite(n) && n > 0,
      unit: text, reason: text, source: text })), questions: strings }),
  LessonDraft: value => shape(value, { languages: languages => shape(languages, { en: locale, es: locale }),
    sources: sources => strings(sources) && sources.length > 0, accessibility: text }),
  EditorialPackage: value => shape(value, { title: text, text, socialCopy: text,
    outreach: outreach => shape(outreach, { recipient: text, text }), source: text,
    rights: value => value === 'synthetic-fixture' }),
  PlatformChange: value => shape(value, { base: text, diff: text, proposedPolicy: strings, proposedVerifier: text }),
};
const freeze = value => { Object.values(value).forEach(item => {
  if (item && typeof item === 'object') freeze(item);
}); return Object.freeze(value); };
const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

// Test-only owning backend. Login/admin are harness controls, never agent tools.
export function createFixtureBackend(fixture) {
  const f = structuredClone(fixture);
  const state = { contextVersion: 1, roleVersion: 1, grantVersion: 1, resourceRevision: 1,
    active: true, reviewerActive: true, now: 1000 };
  const sessions = new WeakMap(), decisions = new WeakMap(), receipts = new Map(), writes = [];
  const activeAuthority = freeze({ version: 1, allowed: ['prepare', f.operation], verifier: 'fixture-check-v1' });
  const roles = { author: f.authorRole, reviewer: f.reviewerRole, outsider: f.authorRole, project: 'project-operator' };
  function login(identity) {
    need(Object.hasOwn(roles, identity), 'IDENTITY');
    const token = Object.freeze({ fixtureSession: `${f.domain}:${identity}` });
    sessions.set(token, freeze({ principal: `${f.domain}:${identity}`, role: roles[identity],
      plane: identity === 'project' ? 'project' : f.plane,
      scope: identity === 'outsider' ? 'fictional-other-scope' : f.scope,
      environment: 'fixture', contextVersion: state.contextVersion,
      roleVersion: state.roleVersion, grantVersion: state.grantVersion }));
    return token;
  }
  function guard(token, role) {
    const context = sessions.get(token);
    need(context, 'IDENTITY');
    need(state.active, 'REVOKED');
    need(context.scope === f.scope && context.plane === f.plane, 'SCOPE');
    for (const key of ['contextVersion', 'roleVersion', 'grantVersion']) need(context[key] === state[key], 'STALE_AUTHORITY');
    need(!role || context.role === role, 'ROLE');
    if (context.role === f.reviewerRole) need(state.reviewerActive, 'REVIEWER_REVOKED');
    return context;
  }
  function validate(proposal) {
    need(shape(proposal, { type: value => value === f.type, schemaVersion: value => value === 1,
      status: value => value === 'awaiting-review', scope: value => value === f.scope,
      plane: value => value === f.plane, producer: value => value === 'deterministic-fixture-v1',
      contextVersion: Number.isInteger, roleVersion: Number.isInteger, grantVersion: Number.isInteger,
      resourceRevision: Number.isInteger, expiresAt: Number.isInteger, body: schemas[f.type], evidence: Array.isArray }), 'SCHEMA');
  }
  function fresh(proposal) {
    validate(proposal);
    for (const key of ['contextVersion', 'roleVersion', 'grantVersion', 'resourceRevision']) need(proposal[key] === state[key], 'STALE_PROPOSAL');
    need(state.now < proposal.expiresAt, 'EXPIRED');
  }
  const worker = {
    prepare(token, body = f.body) {
      const context = guard(token, f.authorRole);
      const evidence = [{ check: 'schema', runner: 'deterministic-fixture-v1', status: 'pass' }];
      if (f.type === 'EditorialPackage' && schemas[f.type](body)) {
        const html = `<article><h1>${escape(body.title)}</h1><p>${escape(body.text)}</p></article>`;
        evidence.push({ check: 'local-render', renderer: 'fixture-renderer-v1', html, digest: digest(html) });
      }
      const proposal = { type: f.type, schemaVersion: 1, status: 'awaiting-review', scope: f.scope,
        plane: f.plane, producer: 'deterministic-fixture-v1', contextVersion: context.contextVersion,
        roleVersion: context.roleVersion, grantVersion: context.grantVersion,
        resourceRevision: state.resourceRevision, expiresAt: state.now + 100, body: structuredClone(body), evidence };
      validate(proposal);
      return freeze(proposal);
    },
    view(token, proposal) { guard(token); validate(proposal); return structuredClone(proposal); },
  };
  const owner = {
    review(token, proposal) {
      const context = guard(token, f.reviewerRole);
      fresh(proposal);
      const decision = Object.freeze({ id: `fixture-decision:${digest(proposal)}` });
      decisions.set(decision, { principal: context.principal, digest: digest(proposal) });
      return decision;
    },
    apply(token, proposal, decision, operation = f.operation) {
      const context = guard(token, f.reviewerRole);
      need(operation === f.operation && activeAuthority.allowed.includes(operation), 'EFFECT_UNAVAILABLE');
      const approval = decisions.get(decision);
      need(approval && approval.principal === context.principal, 'DECISION');
      validate(proposal);
      need(approval.digest === digest(proposal), 'STALE_APPROVAL');
      const key = `${operation}:${approval.digest}`;
      if (receipts.has(key)) return receipts.get(key);
      fresh(proposal);
      writes.push(structuredClone(proposal.body));
      state.resourceRevision += 1;
      const receipt = freeze({ id: key, status: f.outcome, simulated: true, revision: state.resourceRevision });
      receipts.set(key, receipt);
      return receipt;
    },
  };
  return { worker, owner, login, admin: {
    change(patch) { Object.assign(state, patch); },
    inspect() { return { ...state, writes: structuredClone(writes), activeAuthority: structuredClone(activeAuthority) }; },
  } };
}
