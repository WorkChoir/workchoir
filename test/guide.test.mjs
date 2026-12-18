import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DomainDirectory, loadDomainConfiguration } from '../lib/domains.mjs';
import { Guide } from '../lib/guide.mjs';
import { Planning } from '../lib/planning.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { Store, digest } from '../lib/store.mjs';

const file = (path, text) => ({ path, contentBase64: Buffer.from(text).toString('base64') });
const upload = (name, text, claimKind = 'design') => ({
  kind: 'upload', name, claimKind, topic: 'Expiry', files: [file('policies/expiry.md', text)],
});
const sourceRef = source => ({ sourceId: source.id, expectedRevision: source.revision });
const notAllowed = error => error.status >= 400 && error.status < 500;
const question = 'When do requests expire?';
const url = 'https://example.org/rules/';

function fixture(t, options = {}) {
  const store = new PlatformStore(':memory:');
  const cases = new Store(':memory:');
  t.after(() => { store.close(); cases.close(); });
  const a = 'editorial', b = 'support';
  const configured = options.configured ?? [a, b].map(id => ({
    id, name: id, enabled: true, resources: [], researchSources: [{ name: 'Policies', url }],
  }));
  const domains = new DomainDirectory({ store, configured });

  const guide = new Guide({ store, domains, cases, capture: async () => assert.fail('Unexpected remote source'), ...options });
  let seq = 0;
  const send = async (action, input, domain = a, reader, key = 'guide-command-' + ++seq) =>
    guide.execute(domain, action, input, key, reader);
  const view = (domain = a, reader) => guide.snapshot(domain, reader);
  return { send, view, a, b, guide, store, cases, domains };
}

function withBacklog(t) {
  const f = fixture(t);
  f.guide.planning = new Planning(f);
  f.guide.planning.guide = f.guide;
  return { ...f, planning: f.guide.planning };
}

test('C32 guide compares design, implementation and observations and requires a separate handbook decision', async t => {
  const { send, view, planning, store, a } = withBacklog(t);
  await send('add', upload('Expiry handbook', 'Requests expire after 14 days.'));
  await send('add', upload('Expiry worker', 'Requests expire after 7 days.', 'implementation'));
  await send('add', upload('Test receipt', 'Requests expire after 7 days in the test environment.', 'observation'));
  const answer = await send('ask', { question });
  assert.match(answer.answer, /14 days/);
  assert.match(answer.answer, /7 days/);
  assert.deepEqual([...new Set(answer.claims.map(item => item.kind))].sort(), ['design', 'implementation', 'observation']);
  for (const { citation } of answer.claims) {
    assert.ok(citation.versionId && citation.sourceId && citation.version && citation.retrievedAt);
    assert.match(citation.location, /expiry\.md/);
  }
  assert.equal(answer.conflicts.length, 1);
  assert.equal((await view()).conflicts.length, 1);
  const claimIds = answer.claims.map(claim => claim.id);
  const conflictId = answer.conflicts[0].id;
  const { correction } = await send('propose', { claimIds, text: 'Clarify the expiry period before release.', conflictId });
  assert.equal(correction.status, 'pending');
  assert.equal((await view()).handbook.length, 0);
  assert.deepEqual(planning.snapshot(a).ideas, []);
  const proposal = { claimIds, title: 'Reconcile expiry evidence' };
  const { idea } = await send('idea', proposal);
  assert.equal(idea.title, proposal.title);
  assert.equal(planning.snapshot(a).outcomes.length, 0);
  assert.equal(store.listOutbox().length, 0);
  assert.equal((await view()).handbook.length, 0);
  const review = { correctionId: correction.id, decision: 'approve', expectedRevision: correction.revision };
  await send('review', review);
  await assert.rejects(send('review', review), { status: 409 });
  assert.match(JSON.stringify((await view()).handbook), /Clarify the expiry period/);
});

test('one folder with an unreadable sibling preserves earlier citations on replacement and signals incomplete coverage', async t => {
  const { send, view, a } = fixture(t);
  const input = upload('Manual', 'Requests expire after 14 days.');
  const add = () => send('add', input, a, undefined, 'same-guide-add');
  const { source } = await add();
  assert.equal((await add()).source.id, source.id);
  await assert.rejects(send('add', { ...input, name: 'Changed' }, a, undefined, 'same-guide-add'), { status: 409 });
  const files = [file('policies/expiry.md', 'Requests expire after 21 days.'), file('policies/binary.txt', [0, 0xff, 0])];
  const replace = { ...sourceRef(source), files };
  await send('replace', replace);
  await assert.rejects(send('replace', replace), { status: 409 });
  const state = await view();
  assert.equal(state.sources.length, 1);
  const latest = state.sources[0];
  assert.equal(latest.status, 'partial');
  assert.ok(latest.gaps.length > 0);
  assert.notEqual(latest.versionId, source.versionId);
  assert.equal(latest.versions.length, 2);
  assert.match((await send('read', { versionId: source.versionId })).version.files[0].text, /14 days/);
  assert.match((await send('read', { versionId: latest.versionId })).version.files[0].text, /21 days/);
  assert.deepEqual(state.handbook, []);
  const unsupported = await send('ask', { question: 'Where are the oceanic habitats?' });
  assert.equal(unsupported.uncertain, true);
});

test('C33 limited readers cannot discover another source through answers, excerpts, conflicts or direct reads', async t => {
  const { send, view, a, b } = fixture(t);
  const privateInput = upload('Staff-only policy', 'Requests expire after 97 days for editors.');
  const { source } = await send('add', privateInput);
  const { source: visible } = await send('add', upload('Visible rule', 'Requests expire after 3 days for viewers.'));
  const restricted = { sourceIds: [visible.id] };
  const owner = await send('ask', { question });
  assert.match(JSON.stringify(owner), /97 days/);
  const reader = await send('ask', { question }, a, restricted);
  assert.match(JSON.stringify(reader.claims), /3 days/);
  assert.doesNotMatch(JSON.stringify(reader), /97 days|Staff-only policy/);
  assert.doesNotMatch(JSON.stringify(await view(a, restricted)), /97 days|Staff-only policy/);
  assert.deepEqual((await view(a, restricted)).conflicts, []);
  assert.deepEqual((await view(a, { sourceIds: [] })).sources, []);
  const { source: implementation } = await send('add', upload('Visible behavior', 'Requests expire after 7 days.', 'implementation'));
  const role = { sourceIds: [visible.id, implementation.id] };
  for (const result of [await view(a, role), await send('ask', { question }, a, role)]) {
    assert.equal(result.conflicts.length, 1);
    assert.equal(result.claims.length, 2);
    assert.deepEqual([...result.conflicts[0].claimIds].sort(), result.claims.map(claim => claim.id).sort());
    assert.ok(!JSON.stringify(result).includes(source.id));
    assert.doesNotMatch(JSON.stringify(result), /97 days|Staff-only policy/);
  }
  const historical = { versionId: source.versionId };
  await assert.rejects(send('read', historical, b), { status: 404 });
  await assert.rejects(send('read', historical, a, restricted), { status: 404 });
  await assert.rejects(send('add', privateInput, a, restricted), notAllowed);
  await send('remove', sourceRef(source));
  await assert.rejects(send('read', historical), { status: 404 });
  assert.doesNotMatch(JSON.stringify(await send('ask', { question })), /97 days|Staff-only policy/);
});

test('a summary grants only reviewed text to the destination and withdrawal removes it from linked work', async t => {
  const { a, b, send, view, planning } = withBacklog(t);
  const { source } = await send('add', upload('Original evidence', 'Requests expire after 37 days for early subscribers.'));
  const origin = (await view()).claims;
  const proposal = { targetDomainId: b, text: 'Expiry varies by subscription.', claimIds: origin.map(claim => claim.id) };
  await assert.rejects(send('idea', { title: 'Cross-Domain copy', claimIds: proposal.claimIds }, b), notAllowed);
  const { share } = await send('share', proposal);
  assert.doesNotMatch(JSON.stringify(await view(b)), /37 days|Original evidence|varies by subscription/);
  const { share: approved } = await send('approve-share', { shareId: share.id, expectedRevision: share.revision });
  const shared = await view(b);
  assert.match(JSON.stringify(shared.claims), /varies by subscription/);
  assert.doesNotMatch(JSON.stringify(shared), /Original evidence|37 days|early subscribers/);
  await assert.rejects(send('read', { versionId: source.versionId }, b), { status: 404 });
  const sourceId = shared.sources[0].id;
  const origins = () => send('origins', { sourceId }, b, undefined, 'origin-replay');
  assert.match(JSON.stringify((await origins()).claims), /37 days/);
  await assert.rejects(send('origins', { sourceId }, b, { sourceIds: [sourceId] }), notAllowed);
  const input = { title: 'Review policy wording', claimIds: shared.claims.map(c => c.id) };
  const refer = () => planning.execute(b, 'idea', { title: 'Confirm summary terms', guideRefs: input.claimIds }, 'stable-link');
  const save = () => send('idea', input, b, undefined, 'guide-replay');
  await save();
  assert.equal(planning.snapshot(b).ideas.length, 1);
  assert.equal(planning.snapshot(b).outcomes.length, 0);
  await refer();
  const release = { shareId: approved.id, expectedRevision: approved.revision };
  await assert.rejects(send('withdraw', release, b), notAllowed);
  await send('withdraw', release);
  assert.doesNotMatch(JSON.stringify(await view(b)), /varies by subscription/);
  assert.doesNotMatch(JSON.stringify(planning.snapshot(b)), /varies by subscription/);
  assert.deepEqual(planning.snapshot(b).ideas, []);
  await assert.rejects(origins(), notAllowed);
  await assert.rejects(save(), notAllowed);
  await assert.rejects(refer(), notAllowed);
  assert.match(JSON.stringify((await view(a)).claims), /37 days/);
});

test('work history cites local decisions and releases while excluding unrelated Domains and raw artifacts', async t => {
  const { cases, send, a, b, view } = fixture(t);
  const { record } = cases.create({ domainId: a, title: 'Editorial update', workflowId: 'development',
    issue: { number: 12, title: 'Improve navigation', body: 'Private issue details' } }, 'local-work');
  cases.create({ domainId: b, title: 'Unrelated case', workflowId: 'development' }, 'foreign-work');
  const { source } = await send('add', { kind: 'work' });
  const read = async versionId => (await send('read', { versionId })).version.files;
  const first = await read(source.versionId);
  assert.equal(first.length, 1);
  assert.match(first[0].text, /Issue #12 Improve navigation/);
  cases.update(record.id, { status: 'accepted', decision: { choice: 'accept', note: 'Private review note' },
    evidence: { patch: 'Private code patch' }, release: { state: 'merged', pr: { number: 22 } } }, 'Updated');
  await send('refresh', { sourceId: source.id });
  const latest = (await view()).sources[0];
  assert.notEqual(latest.versionId, source.versionId);
  assert.deepEqual(await read(source.versionId), first);
  const files = await read(latest.versionId);
  assert.match(files[0].text, /Decision accept/);
  assert.match(files[0].text, /Pull request #22 merged/);
  assert.doesNotMatch(JSON.stringify({ files, guide: await view() }), /Unrelated case|Private issue|Private review|Private code/);
});

test('C34 a failed refresh reports stale claims, preserves the last good revision and recovers without duplicates', async t => {
  let text = 'Requests expire after 14 days.', failed = false;
  const { send, view, domains, a } = fixture(t, { capture: async policy => {
    assert.deepEqual(policy.urls, [url]);
    if (failed) throw new Error('Failure contains details reserved for operators');
    return { sources: [{ url, text, sha256: digest(text) }], failures: [] };
  } });
  await assert.rejects(send('add', { kind: 'url', url: 'https://unlisted.example.org/' }), notAllowed);
  const { source } = await send('add', { kind: 'url', url });
  const refresh = () => send('refresh', { sourceId: source.id });
  await refresh();
  assert.equal((await view()).sources[0].versions.length, 1);
  failed = true;
  await refresh();
  const stale = await view();
  assert.equal(stale.sources[0].status, 'stale');
  assert.equal(stale.sources[0].versionId, source.versionId);
  assert.ok(stale.claims.some(c => c.stale && c.text.includes('14 days')));
  assert.doesNotMatch(JSON.stringify(stale), /reserved for operators/);
  failed = false;
  text = 'Requests expire after 30 days.';
  await refresh();
  await refresh();
  const fresh = await view();
  assert.equal(fresh.sources[0].status, 'ready');
  assert.equal(fresh.sources[0].versions.length, 2);
  assert.ok(fresh.claims.some(c => !c.stale && c.text.includes('30 days')));
  domains.configured.get(a).researchSources = [];
  assert.deepEqual((await view()).sources, []);
  await assert.rejects(send('read', { versionId: source.versionId }), { status: 404 });
});

test('two selected repositories at the same path cite distinct commits and exclude uncommitted content', async t => {
  const root = await mkdtemp(join(tmpdir(), 'home-lab-guide-'));
  t.after(() => rm(root, { force: true, recursive: true }));
  const resources = [], commits = [];
  for (const [id, days] of [['app', 7], ['service', 14]]) {
    const repo = join(root, id);
    const git = (...args) => execFileSync('git', ['-C', repo, '-c', 'user.name=Fixture', '-c', 'user.email=test@example.invalid',
      '-c', 'core.hooksPath=/dev/null', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' }).trim();
    await mkdir(repo);
    git('init', '--quiet');
    await writeFile(join(repo, 'policy.md'), 'Requests expire after ' + days + ' days.');
    await writeFile(join(repo, 'sensitive.md'), 'Unselected private file.');
    await symlink('sensitive.md', join(repo, 'redirect.md'));
    await symlink('.', join(repo, 'alias'));
    git('add', 'policy.md', 'sensitive.md', 'redirect.md', 'alias');
    git('commit', '--quiet', '-m', 'Fixture policy');
    commits.push(git('rev-parse', 'HEAD'));
    await writeFile(join(repo, 'policy.md'), 'Uncommitted content.');
    resources.push({ kind: 'repository', id, name: id + ' docs', repositoryPath: repo });
  }
  const config = join(root, 'config.json');
  await writeFile(config, JSON.stringify({ domains: [{ id: 'editorial', name: 'Documentation', resources }] }));
  const { send, view, domains, a } = fixture(t, { configured: await loadDomainConfiguration(config) });
  const input = { kind: 'repository', paths: ['policy.md', 'redirect.md', 'alias/sensitive.md'], topic: 'Expiry' };
  const make = repositoryBindingId => send('add', { ...input, repositoryBindingId });
  const app = (await make('app')).source;
  assert.equal(app.status, 'partial');
  assert.equal(app.gaps.length, 2);
  await make('service');
  const answer = await send('ask', { question });
  assert.deepEqual([...new Set(answer.claims.map(c => c.citation.version))].sort(), commits.sort());
  assert.equal(answer.conflicts.length, 1);
  assert.doesNotMatch(JSON.stringify(await view()), /Unselected private file|Uncommitted content|repositoryPath/);
  const source = (await send('read', { versionId: app.versionId })).version;
  assert.equal(source.files.length, 1);
  assert.equal(source.files[0].path, 'policy.md');
  assert.match(source.files[0].text, /7 days/);
  domains.configured.get(a).resources[0].enabled = false;
  await assert.rejects(send('read', { versionId: app.versionId }), { status: 404 });
  assert.equal((await view()).sources.length, 1);
  assert.deepEqual((await view()).conflicts, []);
});

test('guide intake rejects unbound paths, private files and arbitrary URLs before any retrieval', async t => {
  let fetches = 0;
  const { send, view } = fixture(t, { capture: async () => { fetches++; throw Error(); } });
  for (const input of [
    { kind: 'repository', repositoryPath: '/private', repositoryBindingId: 'primary', paths: ['README.md'] },
    { kind: 'url', url: 'https://other.invalid/private' },
    { kind: 'upload', files: [file('../outside.txt', 'outside')] },
    { kind: 'upload', files: [file('private/notes.txt', 'not public')] },
    { kind: 'upload', files: [file('.env', 'configuration')] },
    { kind: 'upload', files: [file('.token', 'hidden')] },
    { kind: 'upload', files: [file('docs/.secrets/notes.md', 'hidden')] },
    { kind: 'upload', files: [file('notes.md', 'api_key = synthetic-example-only')] },
  ]) await assert.rejects(send('add', input), notAllowed);
  assert.equal(fetches, 0);
  assert.equal((await view()).sources.length, 0);
});

test('mixed uploads retain readable workflow evidence while excluding oversized and sensitive siblings', async t => {
  const { send, view } = fixture(t);
  const path = '.github/workflows/ci.yml';
  const { source } = await send('add', { kind: 'upload', files: [
    file(path, 'name: Validate content'),
    file('archive.txt', 'x'.repeat(513 * 1024)),
    file('docs/notes.md', 'api_key = synthetic-example-only'),
  ] });
  assert.equal(source.status, 'partial');
  assert.equal(source.gaps.length, 2);
  const { version } = await send('read', { versionId: source.versionId });
  assert.deepEqual(version.files.map(f => f.path), [path]);
  assert.match(version.files[0].text, /Validate content/);
  assert.doesNotMatch(JSON.stringify(await view()), /synthetic-example-only|xxxxx/);
});

test('an allowed source cannot supply evidence from a different host after a redirect', async t => {
  const { send, view } = fixture(t, { capture: async () => ({ sources: [
    { url: 'https://other.invalid/rules/', text: 'Unapproved content.' },
  ] }) });
  const { source } = await send('add', { kind: 'url', url });
  assert.equal(source.status, 'error');
  assert.equal(source.versions.length, 0);
  assert.deepEqual((await view()).claims, []);
  assert.doesNotMatch(JSON.stringify(await view()), /Unapproved content|other.invalid/);
});

test('hourly source refresh deduplicates unchanged snapshots and an older concurrent response cannot overwrite a newer one', async t => {
  let time = Date.UTC(2026, 3, 5), reads = 0;
  let entered, finish;
  const started = new Promise(resolve => { entered = resolve; });
  const held = new Promise(resolve => { finish = resolve; });
  const capture = async () => {
    const index = ++reads;
    if (index === 3) { entered(); await held; }
    const text = 'Requests expire after ' + (index <= 2 ? 10 : index) + ' days.';
    return { sources: [{ url, text, sha256: digest(text) }], failures: [] };
  };
  const { guide, view, send } = fixture(t, { capture, now: () => new Date(time) });
  const { source } = await send('add', { kind: 'url', url });
  time += 59 * 60_000;
  await guide.tick();
  assert.equal(reads, 1);
  time += 61_000;
  await guide.tick();
  assert.equal(reads, 2);
  assert.equal((await view()).sources[0].versions.length, 1);
  const refresh = () => send('refresh', { sourceId: source.id });
  const previous = refresh();
  await started;
  await refresh();
  finish();
  await assert.rejects(previous, { status: 409 });
  const snapshot = await view();
  assert.equal(snapshot.sources[0].versions.length, 2);
  assert.match(snapshot.claims[0].text, /4 days/);
});

test('a later contradiction refreshes one open Idea and prevents approval of an obsolete handbook correction', async t => {
  const { a, planning, send, view } = withBacklog(t);
  await send('add', upload('Expiry policy', 'Requests expire after 14 days.'));
  const { source } = await send('add', upload('Expiry worker', 'Requests expire after 7 days.', 'implementation'));
  const [dispute] = (await view()).conflicts;
  const { correction } = await send('propose', { text: 'Change the policy to seven days.', conflictId: dispute.id, claimIds: dispute.claimIds });
  const { idea } = await send('idea', { title: 'Align the policy', claimIds: dispute.claimIds });
  await send('replace', { ...sourceRef(source), files: [file('policies/expiry.md', 'Requests expire after 8 days.')] });
  const seen = await view();
  assert.equal(seen.conflicts.length, 1);
  const latest = seen.conflicts[0];
  assert.equal(latest.id, dispute.id);
  assert.notDeepEqual(latest.claimIds, dispute.claimIds);
  await assert.rejects(send('review', { correctionId: correction.id, expectedRevision: correction.revision, decision: 'approve' }), { status: 409 });
  await send('idea', { title: 'Align expiry policy', claimIds: latest.claimIds });
  const plan = planning.snapshot(a);
  assert.equal(plan.ideas.length, 1);
  assert.equal(plan.ideas[0].id, idea.id);
  for (const id of [...latest.claimIds, ...dispute.claimIds]) assert.ok(plan.ideas[0].guideRefs.includes(id));
  assert.deepEqual((await view()).handbook, []);
});
