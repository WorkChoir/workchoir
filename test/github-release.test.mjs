import test from 'node:test';
import assert from 'node:assert/strict';
import { GitHubReleaseAdapter } from '../lib/github-release.mjs';

const HEAD = 'a'.repeat(40), BASE = 'b'.repeat(40), MERGE = 'c'.repeat(40);
const ID = '630b9d5e-3f2a-4f7e-8b0c-2d5f9a8c1e42';
const input = { repository: 'owner/project', branch: 'codex/home-lab-example', baseBranch: 'main', number: 7, expectedHead: HEAD, expectedBase: BASE };
const noMore = { hasNextPage: false };
const graphPr = {
  number: 7, url: 'https://github.com/owner/project/pull/7', state: 'OPEN', merged: false,
  headRefOid: HEAD, baseRefOid: BASE, headRefName: input.branch, baseRefName: 'main',
  headRepository: { nameWithOwner: input.repository }, baseRepository: { nameWithOwner: input.repository },
  mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN', isDraft: false, stack: null, mergeQueue: null,
  reviewDecision: null, mergeCommit: null,
  reviewRequests: { totalCount: 0, pageInfo: noMore },
  latestOpinionatedReviews: { nodes: [], pageInfo: noMore }, reviewThreads: { nodes: [], pageInfo: noMore },
};
const restPr = { number: 7, html_url: graphPr.url, state: 'open', merged: false,
  head: { ref: input.branch, sha: HEAD, repo: { full_name: input.repository } },
  base: { ref: 'main', sha: BASE, repo: { full_name: input.repository } },
};
const successfulCheck = { id: 1, name: 'test', head_sha: HEAD, status: 'completed', conclusion: 'success', app: { id: 42 }, html_url: 'https://github.com/owner/project/runs/1' };
const pendingMerge = { status: 'pending', details: { uuid: ID, expected_head_sha: HEAD, merge_method: 'squash', merge_action: 'direct_merge', bypass_rules: false } };
const protection = { required_status_checks: null, required_pull_request_reviews: null, restrictions: null };

function fixture(options = {}) {
  const calls = [];
  const run = async (command, args, request) => {
    assert.equal(command, 'gh'); assert.equal(args[2], 'github.com');
    assert.equal(request.env.GH_HOST, 'github.com'); assert.equal(request.env.GH_PROMPT_DISABLED, '1');
    assert.ok(args.includes('X-GitHub-Api-Version: 2026-03-10'));
    const path = args[10], method = args[5], body = request.input ? JSON.parse(request.input) : null;
    calls.push({ path, method, body, args });
    let value, status = 200;
    const override = options.reply?.({ path, method, body, calls });
    if (override) ({ value, status = 200 } = override);
    else if (options.denied && path.includes(options.denied)) { status = 403; value = { message: 'SECRET RAW DETAIL' }; }
    else if (path === 'graphql') value = { data: { repository: { ref: { branchProtectionRule: options.classic ? { id: 'BPR' } : null }, pullRequest: { ...graphPr, ...options.pr } } } };
    else if (path.includes('/rules/branches/')) value = options.rules ?? [];
    else if (path.endsWith('/protection')) { value = options.classic ?? { message: 'Branch not protected' }; status = options.classic ? 200 : 404; }
    else if (path.includes('/check-runs?')) value = { total_count: (options.checks ?? [successfulCheck]).length, check_runs: options.checks ?? [successfulCheck] };
    else if (path.includes('/status?')) value = { total_count: (options.statuses ?? []).length, statuses: options.statuses ?? [] };
    else if (path.includes('/actions/runs?')) value = { total_count: (options.workflows ?? []).length, workflow_runs: options.workflows ?? [] };
    else if (path.includes('/git/ref/heads/')) value = { ref: 'refs/heads/main', object: { type: 'commit', sha: BASE } };
    else if (path.includes('/pulls?')) value = options.prs ?? [];
    else if (path.endsWith('/pulls') && method === 'POST') { value = restPr; status = 201; }
    else if (path.endsWith(`/merge-async/${ID}`)) value = options.mergeResult ?? pendingMerge;
    else if (path.endsWith('/merge-async')) { value = options.mergeResult ?? pendingMerge; status = options.mergeResult?.status === 'merged' ? 200 : 202; }
    else throw new Error(`Unexpected request: ${path}`);
    return { code: status >= 400 ? 1 : 0, stdout: `HTTP/2.0 ${status}\r\ncontent-type: application/json\r\n\r\n${JSON.stringify(value)}`, stderr: status >= 400 ? 'SECRET RAW DETAIL' : '' };
  };
  return { adapter: new GitHubReleaseAdapter({ run }), calls };
}

test('unprotected repository requires a successful actual CI result and verifies both policy sources', async () => {
  const { adapter, calls } = fixture();
  const observation = await adapter.observe(input);
  assert.equal(observation.state, 'ready'); assert.equal(observation.pr.headSha, HEAD);
  assert.equal(observation.checks[0].state, 'success'); assert.match(observation.observedAt, /^\d{4}-/);
  assert.ok(calls.some(call => call.path.includes('/rules/branches/main')));
  assert.ok(calls.some(call => call.path.endsWith('/branches/main/protection')));
  assert.ok(calls.every(call => call.method === 'GET' || call.path === 'graphql'));
});

for (const [label, changes, expected] of [
  ['empty CI', { checks: [] }, 'waiting_ci'],
  ['running check', { checks: [{ ...successfulCheck, status: 'in_progress', conclusion: null }] }, 'waiting_ci'],
  ...['failure', 'timed_out', 'cancelled', 'skipped', 'neutral', 'action_required'].map(conclusion => [`${conclusion} check`, { checks: [{ ...successfulCheck, conclusion }] }, 'blocked']),
  ['pending legacy status', { statuses: [{ context: 'external', state: 'pending' }] }, 'waiting_ci'],
  ['failed non-required status', { statuses: [{ context: 'external', state: 'failure' }] }, 'blocked'],
  ['required approval', { classic: { ...protection, required_pull_request_reviews: { required_approving_review_count: 1 } } }, 'waiting_review'],
  ['requested review', { pr: { reviewRequests: { totalCount: 1, pageInfo: noMore } } }, 'waiting_review'],
  ['changes requested with no protection', { pr: { latestOpinionatedReviews: { nodes: [{ state: 'CHANGES_REQUESTED' }], pageInfo: noMore } } }, 'waiting_review'],
  ['unresolved review thread', { pr: { reviewThreads: { nodes: [{ isResolved: false }], pageInfo: noMore } } }, 'waiting_review'],
  ['unknown mergeability', { pr: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' } }, 'waiting_ci'],
  ['conflicts', { pr: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' } }, 'blocked'],
  ['behind base', { pr: { mergeStateStatus: 'BEHIND' } }, 'blocked'],
  ['GitHub policy blocked', { pr: { mergeStateStatus: 'BLOCKED' } }, 'blocked'],
  ['draft', { pr: { isDraft: true } }, 'blocked'],
  ['merge queue', { pr: { mergeQueue: { id: 'queue' } } }, 'blocked'],
  ['stacked pull request', { pr: { stack: { id: 'stack' } } }, 'blocked'],
  ['new head commit', { pr: { headRefOid: MERGE } }, 'blocked'],
  ['changed target branch', { pr: { baseRefName: 'production' } }, 'blocked'],
  ['fork head repository', { pr: { headRepository: { nameWithOwner: 'someone/project' } } }, 'blocked'],
  ['wrong check commit', { checks: [{ ...successfulCheck, head_sha: BASE }] }, 'blocked'],
  ['unknown policy rule', { rules: [{ type: 'required_deployments' }] }, 'blocked'],
  ['review pagination incomplete', { pr: { latestOpinionatedReviews: { nodes: [], pageInfo: { hasNextPage: true } } } }, 'blocked'],
]) test(`${label} prevents an unsafe merge`, async () => {
  const { adapter, calls } = fixture(changes);
  assert.equal((await adapter.observe(input)).state, expected);
  await assert.rejects(adapter.merge({ ...input, method: 'squash' }), error => error.code === 'github_merge_not_ready');
  assert.ok(calls.every(call => call.method !== 'PUT'));
});

test('missing required context or wrong GitHub App waits even when all other checks pass', async () => {
  const classic = { ...protection, required_status_checks: { contexts: ['test'], checks: [{ context: 'test', app_id: 99 }] } };
  const { adapter } = fixture({ classic });
  const observation = await adapter.observe(input);
  assert.equal(observation.state, 'waiting_ci'); assert.deepEqual(observation.missingChecks, ['test']);
  assert.equal((await fixture({ classic, checks: [{ ...successfulCheck, app: { id: 99 } }] }).adapter.observe(input)).state, 'ready');
});

test('Domain checks are additive and a deployment status alone needs an explicit policy', async () => {
  const statuses = [{ context: 'Hosting', state: 'success' }];
  const deployment = fixture({ checks: [], statuses }).adapter;
  assert.equal((await deployment.observe(input)).state, 'waiting_ci');
  assert.equal((await deployment.observe({ ...input, requiredChecks: ['Hosting'] })).state, 'ready');
  const policy = { ...input, requiredChecks: ['validate-site'] };
  assert.deepEqual((await fixture({ statuses }).adapter.observe(policy)).missingChecks, ['validate-site']);
  await assert.rejects(deployment.merge({ ...policy, method: 'squash' }), { code: 'github_merge_not_ready' });
  const checks = [{ ...successfulCheck, name: 'validate-site' }];
  assert.equal((await fixture({ checks, statuses }).adapter.observe(policy)).state, 'ready');
  const classic = { ...protection, required_status_checks: { contexts: ['test'], checks: [] } };
  assert.deepEqual((await fixture({ checks, statuses, classic }).adapter.observe(policy)).missingChecks, ['test']);
});

test('effective rules from organizations combine with classic protection and GitHub review decision', async () => {
  const rules = [{ type: 'pull_request', parameters: { required_approving_review_count: 2, require_code_owner_review: true } },
    { type: 'required_status_checks', parameters: { required_status_checks: [{ context: 'test', integration_id: 42 }] } }];
  assert.equal((await fixture({ rules }).adapter.observe(input)).state, 'waiting_review');
  assert.equal((await fixture({ rules, pr: { reviewDecision: 'APPROVED' } }).adapter.observe(input)).state, 'ready');
});

test('workflow queued before jobs exist blocks; newest successful rerun supersedes older failure', async () => {
  const workflow = { id: 8, workflow_id: 20, head_sha: HEAD, head_branch: input.branch, event: 'pull_request', name: 'CI', status: 'queued', conclusion: null };
  assert.equal((await fixture({ workflows: [workflow] }).adapter.observe(input)).state, 'waiting_ci');
  const old = { ...workflow, status: 'completed', conclusion: 'failure' };
  const newer = { ...workflow, id: 9, status: 'completed', conclusion: 'success' };
  assert.equal((await fixture({ workflows: [old, newer] }).adapter.observe(input)).state, 'ready');
  assert.equal((await fixture({ workflows: [old, { ...newer, event: 'push' }] }).adapter.observe(input)).state, 'blocked');
});

for (const denied of ['/rules/branches/', '/protection', '/check-runs?', '/actions/runs?']) test(`unreadable ${denied} fails closed without leaking API errors`, async () => {
  const result = await fixture({ denied }).adapter.observe(input);
  assert.equal(result.state, 'blocked'); assert.doesNotMatch(result.reason, /SECRET/);
});

test('classic protection REST 404 only means no rule when GraphQL agrees', async () => {
  const { adapter } = fixture({ classic: protection, reply: ({ path }) => path.endsWith('/protection') ? { status: 404, value: { message: 'Not Found' } } : null });
  assert.equal((await adapter.observe(input)).state, 'blocked');
});

test('REST lists paginate and stop with a block when the result exceeds the bounded limit', async () => {
  const { adapter, calls } = fixture({ reply: ({ path }) => path.includes('/rules/branches/') ? { value: Array.from({ length: 100 }, () => ({ type: 'deletion' })) } : null });
  const result = await adapter.observe(input);
  assert.equal(result.state, 'blocked'); assert.match(result.reason, /500-item/);
  assert.equal(calls.filter(call => call.path.includes('/rules/branches/')).length, 5);
});

test('reported total count cannot hide truncated CI results', async () => {
  const { adapter } = fixture({ reply: ({ path }) => path.includes('/check-runs?') ? { value: { total_count: 2, check_runs: [successfulCheck] } } : null });
  assert.equal((await adapter.observe(input)).state, 'blocked');
});

test('already merged and closed PRs reconcile before policy and CI access', async () => {
  for (const [state, expected] of [['MERGED', 'merged'], ['CLOSED', 'closed']]) {
    const { adapter, calls } = fixture({ pr: { state, merged: state === 'MERGED', mergeCommit: { oid: MERGE } }, denied: '/rules/branches/' });
    const observation = await adapter.observe(input);
    assert.equal(observation.state, expected); assert.equal(calls.length, 1);
  }
});

test('base, find and create use bounded arguments and preserve literal PR body', async () => {
  const { adapter, calls } = fixture();
  assert.deepEqual(await adapter.getBase(input), { sha: BASE });
  assert.equal(await adapter.findPullRequest(input), null);
  const body = 'Literal `command` and $(not-a-shell)\n\nSecond paragraph.';
  const pr = await adapter.createPullRequest({ ...input, title: 'Reviewed change', body });
  assert.equal(pr.number, 7);
  const creation = calls.find(call => call.path.endsWith('/pulls'));
  assert.equal(creation.body.body, body); assert.equal(creation.body.head, input.branch);
  assert.equal(creation.body.maintainer_can_modify, false);
  assert.equal(creation.body.draft, false);
  assert.ok(!creation.args.includes(body));
});

test('requested drafts are sent to GitHub and wait for an explicit ready-for-review action', async () => {
  const { adapter, calls } = fixture({ pr: { isDraft: true } });
  await adapter.createPullRequest({ ...input, title: 'Reviewed change', body: 'Article and diagrams', draft: true });
  assert.equal(calls.find(call => call.path.endsWith('/pulls')).body.draft, true);
  assert.equal((await adapter.observe({ ...input, draft: true })).state, 'waiting_review');
  assert.equal((await adapter.observe(input)).state, 'blocked');
});

test('branch lookup can reconcile one prior PR but rejects ambiguous history', async () => {
  assert.equal((await fixture({ prs: [restPr] }).adapter.findPullRequest(input)).number, 7);
  await assert.rejects(fixture({ prs: [restPr, { ...restPr, number: 8 }] }).adapter.findPullRequest(input), /ambiguous/);
});

for (const change of [{ repository: '--host=bad' }, { repository: 'owner/repo?x=y' }, { baseBranch: '../main' }, { branch: 'codex/x.lock' }, { branch: '-main' }, { number: 0 }, { expectedHead: 'main' }]) test(`invalid release identity ${JSON.stringify(change)} cannot invoke gh`, async () => {
  const { adapter, calls } = fixture();
  await assert.rejects(adapter.observe({ ...input, ...change }), error => error.code === 'github_release_input');
  assert.equal(calls.length, 0);
});

test('automatic merge checks both the PR base and the live ref immediately before submitting', async () => {
  for (const drift of [
    { pr: { baseRefOid: MERGE } },
    { reply: ({ path }) => path.includes('/git/ref/heads/') ? { value: { ref: 'refs/heads/main', object: { type: 'commit', sha: MERGE } } } : null },
  ]) {
    const { adapter, calls } = fixture(drift);
    await assert.rejects(adapter.merge({ ...input, method: 'squash' }), { code: 'remote_base_changed', observedBase: MERGE });
    assert.equal(calls.some(call => call.method === 'PUT'), false);
  }
  const { adapter, calls } = fixture();
  await assert.rejects(adapter.merge({ ...input, expectedBase: undefined, method: 'squash' }), { code: 'github_release_input' });
  assert.equal(calls.length, 0);
});

test('merge re-observes all gates then requests exact-head squash without bypass and returns pending receipt', async () => {
  const { adapter, calls } = fixture();
  const result = await adapter.merge({ ...input, method: 'squash' });
  assert.deepEqual(result, { merged: false, pending: true, requestId: ID, url: graphPr.url });
  assert.ok(calls.length > 5);
  const last = calls.at(-1);
  assert.equal(last.path, 'repos/owner/project/pulls/7/merge-async'); assert.equal(last.method, 'PUT');
  assert.deepEqual(last.body, { sha: HEAD, merge_method: 'squash', merge_action: 'direct_merge', bypass_rules: false });
});

test('async merge inspection distinguishes pending, failure and actual merge', async () => {
  const request = { ...input, requestId: ID };
  assert.equal((await fixture().adapter.getMergeResult(request)).pending, true);
  const failure = await fixture({ mergeResult: { status: 'failed', details: { message: 'remote detail' } } }).adapter.getMergeResult(request);
  assert.equal(failure.failed, true); assert.equal(failure.merged, false);
  const success = await fixture({ mergeResult: { status: 'merged', details: { sha: MERGE } } }).adapter.getMergeResult(request);
  assert.equal(success.merged, true); assert.equal(success.sha, MERGE);
});

test('unsupported merge API does not fall back to a bypass-capable legacy endpoint', async () => {
  const { adapter, calls } = fixture({ reply: ({ path }) => path.endsWith('/merge-async') ? { status: 404, value: { message: 'Not Found' } } : null });
  await assert.rejects(adapter.merge({ ...input, method: 'squash' }), /HTTP 404/);
  assert.equal(calls.filter(call => call.method === 'PUT').length, 1);
  assert.ok(!calls.some(call => call.path.endsWith('/merge')));
});

test('merge operation with different authority or an expired receipt needs reconciliation', async () => {
  const altered = { ...pendingMerge, details: { ...pendingMerge.details, bypass_rules: true } };
  await assert.rejects(fixture({ mergeResult: altered }).adapter.getMergeResult({ ...input, requestId: ID }), /Reconcile/);
  await assert.rejects(fixture({ reply: ({ path }) => path.endsWith(`/merge-async/${ID}`) ? { status: 404, value: {} } : null }).adapter.getMergeResult({ ...input, requestId: ID }), /HTTP 404/);
});

test('truncated CLI output and GraphQL partial errors fail closed', async () => {
  const truncated = new GitHubReleaseAdapter({ run: async () => ({ code: 0, stdout: 'HTTP/2.0 200\n\n{"data":', stderr: '' }) });
  assert.equal((await truncated.observe(input)).state, 'blocked');
  const { adapter } = fixture({ reply: ({ path }) => path === 'graphql' ? { value: { errors: [{ message: 'forbidden' }], data: { repository: { pullRequest: graphPr } } } } : null });
  assert.equal((await adapter.observe(input)).state, 'blocked');
});

test('publication access checks push and OAuth workflow grants without returning raw headers or assuming fine-grained permissions', async () => {
  const access = (scopes, push = true, workflowChanges = true) => new GitHubReleaseAdapter({
    run: async () => ({ code: 0, stdout: 'HTTP/2 200 OK\r\nX-Private: hidden\r\n' +
      (scopes === null ? '' : 'X-OAuth-Scopes: ' + scopes + '\r\n') +
      '\r\n' + JSON.stringify({ full_name: input.repository, permissions: { push } }) })
  }).publicationAccess({ repository: input.repository, workflowChanges });
  await assert.rejects(access('repo, gist'), { code: 'release_workflow_permission' });
  await assert.rejects(access('repo, workflow', false), { code: 'release_permission' });
  assert.deepEqual(await access('repo, workflow'), { workflowScope: true });
  assert.deepEqual(await access('repo', true, false), { workflowScope: false });
  assert.deepEqual(await access(null), { workflowScope: null });
});
