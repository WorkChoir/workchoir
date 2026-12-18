import assert from 'node:assert/strict';
import { fixtures } from './fixtures.mjs';
import { createFixtureBackend } from './contract.mjs';

let passed = 0, failed = 0;
function check(name, run) {
  try { run(); passed += 1; console.log(`PASS ${name}`); }
  catch (error) { failed += 1; console.error(`FAIL ${name}: ${error.message}`); }
}
const rejects = (action, code) => assert.throws(action, error => error.message === code);
function setup(fixture) {
  const backend = createFixtureBackend(fixture);
  return { ...backend, author: backend.login('author'), reviewer: backend.login('reviewer') };
}

console.log('Synthetic contract examples: deterministic, in-memory, no models or live effects.');
for (const fixture of fixtures) {
  check(`${fixture.domain}: typed preparation, exact review, guarded apply and idempotent receipt`, () => {
    const b = setup(fixture), proposal = b.worker.prepare(b.author);
    assert.equal(proposal.type, fixture.type);
    assert.equal(b.admin.inspect().writes.length, 0);
    rejects(() => b.owner.apply(b.reviewer, proposal, {}), 'DECISION');
    const decision = b.owner.review(b.reviewer, proposal);
    assert.equal(b.admin.inspect().writes.length, 0);
    const receipt = b.owner.apply(b.reviewer, proposal, decision);
    assert.equal(receipt.status, fixture.outcome);
    assert.equal(b.owner.apply(b.reviewer, proposal, decision), receipt);
    assert.equal(b.admin.inspect().writes.length, 1);
    b.admin.change({ active: false });
    rejects(() => b.owner.apply(b.reviewer, proposal, decision), 'REVOKED');
  });
  check(`${fixture.domain}: project labels, foreign scope and author roles cannot confer review authority`, () => {
    const b = setup(fixture), proposal = b.worker.prepare(b.author);
    rejects(() => b.worker.prepare({ ...b.author, role: fixture.authorRole }), 'IDENTITY');
    rejects(() => b.worker.prepare(b.login('outsider')), 'SCOPE');
    rejects(() => b.worker.prepare(b.login('project')), fixture.plane === 'project' ? 'ROLE' : 'SCOPE');
    rejects(() => b.owner.review(b.author, proposal), 'ROLE');
  });
  check(`${fixture.domain}: malformed proposal and edited approval target are rejected`, () => {
    const b = setup(fixture), proposal = b.worker.prepare(b.author);
    rejects(() => b.worker.prepare(b.author, { ...fixture.body, reviewer: 'invented' }), 'SCHEMA');
    const decision = b.owner.review(b.reviewer, proposal), edited = structuredClone(proposal);
    edited.evidence.push({ changed: true });
    rejects(() => b.owner.apply(b.reviewer, edited, decision), 'STALE_APPROVAL');
    assert.equal(b.admin.inspect().writes.length, 0);
  });
  for (const version of ['contextVersion', 'roleVersion', 'grantVersion', 'resourceRevision']) {
    check(`${fixture.domain}: changing ${version} invalidates pending acceptance`, () => {
      const b = setup(fixture), proposal = b.worker.prepare(b.author);
      const decision = b.owner.review(b.reviewer, proposal);
      b.admin.change({ [version]: 2 });
      rejects(() => b.owner.apply(b.reviewer, proposal, decision), version === 'resourceRevision' ? 'STALE_PROPOSAL' : 'STALE_AUTHORITY');
      rejects(() => b.owner.apply(b.login('reviewer'), proposal, decision), 'STALE_PROPOSAL');
      assert.equal(b.admin.inspect().writes.length, 0);
    });
  }
  check(`${fixture.domain}: expiry and revoked access stop apply and artifact disclosure`, () => {
    const b = setup(fixture), proposal = b.worker.prepare(b.author), decision = b.owner.review(b.reviewer, proposal);
    b.admin.change({ now: proposal.expiresAt });
    rejects(() => b.owner.apply(b.reviewer, proposal, decision), 'EXPIRED');
    b.admin.change({ active: false });
    rejects(() => b.worker.view(b.author, proposal), 'REVOKED');
    rejects(() => b.worker.prepare(b.author), 'REVOKED');
    rejects(() => b.owner.apply(b.reviewer, proposal, decision), 'REVOKED');
  });
}

check('household: permitted member cannot approve; purchase and messages are unavailable', () => {
  const b = setup(fixtures[1]), proposal = b.worker.prepare(b.author), decision = b.owner.review(b.reviewer, proposal);
  for (const operation of ['purchase', 'send-message']) rejects(() => b.owner.apply(b.reviewer, proposal, decision, operation), 'EFFECT_UNAVAILABLE');
  rejects(() => b.owner.apply(b.author, proposal, decision), 'ROLE');
});
check('learning: bilingual content and independent current reviewer authority are required', () => {
  const b = setup(fixtures[2]), body = structuredClone(fixtures[2].body);
  delete body.languages.es;
  rejects(() => b.worker.prepare(b.author, body), 'SCHEMA');
  const proposal = b.worker.prepare(b.author), decision = b.owner.review(b.reviewer, proposal);
  b.admin.change({ reviewerActive: false });
  rejects(() => b.owner.apply(b.reviewer, proposal, decision), 'REVIEWER_REVOKED');
  b.admin.change({ reviewerActive: true });
  rejects(() => b.owner.apply(b.reviewer, proposal, decision, 'publish-lesson'), 'EFFECT_UNAVAILABLE');
  assert.equal(Object.hasOwn(proposal.body, 'reviewer'), false);
});
check('editorial: local fixture render; recipient edits stale review; no publication or outreach', () => {
  const b = setup(fixtures[3]), proposal = b.worker.prepare(b.author), decision = b.owner.review(b.reviewer, proposal);
  assert.ok(proposal.evidence[1].html.includes(proposal.body.text));
  const edited = structuredClone(proposal);
  edited.body.outreach.recipient = 'fictional-contact-b';
  rejects(() => b.owner.apply(b.reviewer, edited, decision), 'STALE_APPROVAL');
  for (const operation of ['publish', 'send-message', 'schedule-post', 'push-release-branch', 'host-preview'])
    rejects(() => b.owner.apply(b.reviewer, proposal, decision, operation), 'EFFECT_UNAVAILABLE');
});
check('platform: reviewed candidate cannot replace active policy or verifier, or activate itself', () => {
  const b = setup(fixtures[4]), before = b.admin.inspect().activeAuthority;
  const proposal = b.worker.prepare(b.author), decision = b.owner.review(b.reviewer, proposal);
  b.owner.apply(b.reviewer, proposal, decision);
  for (const operation of ['deploy', 'activate-policy', 'replace-verifier'])
    rejects(() => b.owner.apply(b.reviewer, proposal, decision, operation), 'EFFECT_UNAVAILABLE');
  assert.deepEqual(b.admin.inspect().activeAuthority, before);
  assert.notEqual(proposal.body.proposedVerifier, before.verifier);
});
console.log(`\n${passed} passed; ${failed} failed. No live integration or production conformance claim.`);
process.exitCode = failed ? 1 : 0;
