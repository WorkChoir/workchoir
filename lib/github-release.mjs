import { AppError } from './store.mjs';
import { processEnv, runProcess } from './executor.mjs';

const MAX_PAGES = 5;
const SHA = /^[a-f0-9]{40}$/i;
const UUID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const QUERY = `query HomeLabRelease($owner:String!,$name:String!,$number:Int!,$ref:String!) {
  repository(owner:$owner,name:$name) {
    ref(qualifiedName:$ref) { branchProtectionRule { id } }
    pullRequest(number:$number) {
      number url state merged headRefOid baseRefOid baseRefName headRefName
      headRepository { nameWithOwner } baseRepository { nameWithOwner }
      isDraft mergeable mergeStateStatus reviewDecision mergeCommit { oid }
      mergeQueue { id } stack { id }
      reviewRequests(first:100) { totalCount pageInfo { hasNextPage } }
      latestOpinionatedReviews(first:100) { nodes { state } pageInfo { hasNextPage } }
      reviewThreads(first:100) { nodes { isResolved } pageInfo { hasNextPage } }
    }
  }
}`;

function invalid(message) { throw new AppError(422, 'github_release_input', message); }
function validate({ repository, branch, baseBranch, number, expectedHead, expectedBase }) {
  if (!/^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/.test(repository ?? '') || repository.endsWith('/.') || repository.endsWith('/..')) invalid('Configure a GitHub owner/repository binding.');
  for (const ref of [branch, baseBranch].filter(value => value !== undefined)) {
    if (typeof ref !== 'string' || ref.length > 180 || !/^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(ref) || ref.includes('..') || ref.includes('//') || ref.endsWith('/') || ref.endsWith('.') || ref.split('/').some(part => part.startsWith('.') || part.endsWith('.lock'))) invalid('Use a supported Git branch name.');
  }
  if (number !== undefined && (!Number.isSafeInteger(number) || number < 1)) invalid('A positive pull-request number is required.');
  if (expectedBase !== undefined && !SHA.test(expectedBase)) invalid('An exact reviewed base SHA is required.');
  if (expectedHead !== undefined && !SHA.test(expectedHead)) invalid('An exact commit SHA is required.');
}
function requireFields(input, fields) { for (const field of fields) if (input[field] === undefined) invalid(`Missing ${field}.`); }
export function baseChanged(expected, observed) {
  const error = new AppError(409, 'remote_base_changed',
    `GitHub main moved from ${expected.slice(0, 8)} to ${observed.slice(0, 8)}. Refresh the change against main and review it again.`);
  error.observedBase = observed;
  return error;
}
function apiError(message = 'GitHub inspection failed; check the host CLI login and repository permissions.') { return new AppError(502, 'github_release_unavailable', message); }
function httpsUrl(value) { try { const url = new URL(value); return url.protocol === 'https:' ? url.href : null; } catch { return null; } }
function normalPr(raw) {
  const graph = Object.hasOwn(raw ?? {}, 'headRefOid');
  const pr = {
    number: raw?.number, url: httpsUrl(graph ? raw.url : raw?.html_url),
    headSha: graph ? raw.headRefOid : raw?.head?.sha, baseSha: graph ? raw.baseRefOid : raw?.base?.sha,
    baseBranch: graph ? raw.baseRefName : raw?.base?.ref, headBranch: graph ? raw.headRefName : raw?.head?.ref,
    headRepository: graph ? raw.headRepository?.nameWithOwner : raw?.head?.repo?.full_name,
    baseRepository: graph ? raw.baseRepository?.nameWithOwner : raw?.base?.repo?.full_name,
    state: String(raw?.state ?? '').toLowerCase(), merged: raw?.merged === true || raw?.state === 'MERGED' || Boolean(raw?.merged_at),
    mergeSha: graph ? raw.mergeCommit?.oid ?? null : raw?.merge_commit_sha ?? null,
  };
  if (!Number.isSafeInteger(pr.number) || !SHA.test(pr.headSha ?? '') || !SHA.test(pr.baseSha ?? '') || !pr.url || !['open', 'closed', 'merged'].includes(pr.state)) throw apiError('GitHub returned incomplete pull-request identity.');
  return pr;
}
function sameRepo(a, b) { return typeof a === 'string' && a.toLowerCase() === b.toLowerCase(); }
function identity(pr, input) {
  return sameRepo(pr.headRepository, input.repository) && sameRepo(pr.baseRepository, input.repository) && pr.baseBranch === input.baseBranch &&
    (!input.expectedHead || pr.headSha === input.expectedHead) && (!input.branch || pr.headBranch === input.branch) &&
    pr.url.toLowerCase() === `https://github.com/${input.repository}/pull/${pr.number}`.toLowerCase();
}
function connection(value, name) {
  if (!value || value.pageInfo?.hasNextPage !== false) throw apiError(`${name} is incomplete or exceeds this adapter's 100-item review limit.`);
  return value;
}
function checkState(status, conclusion) {
  if (status !== 'completed') return 'pending';
  // Skipped and neutral checks do not prove that the approved change passed CI.
  return conclusion === 'success' ? 'success' : 'failure';
}

export class GitHubReleaseAdapter {
  constructor({ run = runProcess } = {}) { this.run = run; }

  async request(path, { method = 'GET', body, allowStatuses = [] } = {}) {
    const args = ['api', '--hostname', 'github.com', '--include', '--method', method,
      '-H', 'Accept: application/vnd.github+json', '-H', 'X-GitHub-Api-Version: 2026-03-10', path];
    if (body !== undefined) args.push('--input', '-');
    // CLI credentials stay in the host's normal credential store or environment.
    // Never return stderr, request headers, or raw API bodies in error messages.
    const credentials = Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]]));
    let response;
    try { response = await this.run('gh', args, { input: body === undefined ? undefined : JSON.stringify(body), timeout: 30_000,
      env: processEnv({ ...credentials, GH_HOST: 'github.com', GH_PROMPT_DISABLED: '1', GH_PAGER: 'cat' }) }); }
    catch { throw apiError(); }
    const split = response.stdout.search(/\r?\n\r?\n/);
    const status = Number(response.stdout.match(/^HTTP\/[\d.]+\s+(\d{3})\b/)?.[1]);
    if (split < 0 || !status) throw apiError('GitHub returned an unreadable or truncated response.');
    if ((response.code !== 0 || status >= 400) && !allowStatuses.includes(status)) throw apiError(`GitHub request failed (HTTP ${status}); no permission or policy bypass was attempted.`);
    let value;
    try { value = JSON.parse(response.stdout.slice(split).trim()); } catch { throw apiError('GitHub returned an unreadable or truncated response.'); }
    if (value?.errors) throw apiError('GitHub could not completely inspect the pull request and its policy.');
    // Fine-grained tokens may omit the OAuth scope header. Never expose raw headers.
    const scopes = response.stdout.slice(0, split).match(/^x-oauth-scopes:[ \t]*([^\r\n]*)/im)?.[1];
    return { status, value, workflowScope: scopes === undefined ? null : scopes.split(',').some(scope => scope.trim() === 'workflow') };
  }

  async publicationAccess(input) {
    requireFields(input, ['repository']); validate(input);
    const { value, workflowScope } = await this.request('repos/' + input.repository);
    if (!sameRepo(value?.full_name, input.repository)) throw apiError('GitHub returned a different repository.');
    if (value.archived || value.permissions?.push !== true) {
      throw new AppError(409, 'release_permission', 'GitHub did not confirm write access. Check the active GitHub CLI account and repository permissions.');
    }
    if (input.workflowChanges && workflowScope === false) {
      throw new AppError(409, 'release_workflow_permission', 'This commit changes GitHub Actions files. The GitHub CLI login is missing the workflow permission. On the Home Lab host, run gh auth refresh -h github.com -s workflow and complete sign-in.');
    }
    return { workflowScope };
  }

  async pages(path, key) {
    const all = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const { value } = await this.request(`${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${page}`);
      const items = key ? value?.[key] : value;
      if (!Array.isArray(items) || items.length > 100) throw apiError('GitHub returned an incomplete list.');
      all.push(...items);
      if (key && (!Number.isSafeInteger(value.total_count) || value.total_count < all.length)) throw apiError('GitHub changed or truncated a list during inspection.');
      if (items.length < 100) {
        if (key && value.total_count !== all.length) throw apiError('GitHub did not return all current results.');
        return all;
      }
    }
    throw apiError('GitHub results exceed the bounded 500-item inspection limit.');
  }

  async getBase(input) {
    requireFields(input, ['repository', 'baseBranch']); validate(input);
    const { value } = await this.request(`repos/${input.repository}/git/ref/heads/${encodeURIComponent(input.baseBranch)}`);
    if (value?.ref !== `refs/heads/${input.baseBranch}` || value.object?.type !== 'commit' || !SHA.test(value.object?.sha ?? '')) throw apiError('GitHub did not return the configured base branch.');
    return { sha: value.object.sha };
  }

  async findPullRequest(input) {
    requireFields(input, ['repository', 'branch', 'baseBranch']); validate(input);
    const params = new URLSearchParams({ state: 'all', head: `${input.repository.split('/')[0]}:${input.branch}` });
    if (!input.allBases) params.set('base', input.baseBranch);
    const candidates = (await this.pages(`repos/${input.repository}/pulls?${params}`)).map(normalPr);
    if (candidates.some(pr => !identity(pr, input)) || candidates.length > 1) throw apiError('The release branch has an ambiguous pull-request history; reconcile it manually.');
    return candidates[0] ?? null;
  }

  async createPullRequest(input) {
    requireFields(input, ['repository', 'branch', 'baseBranch']); validate(input);
    if (typeof input.title !== 'string' || !input.title.trim() || input.title.length > 256 || typeof input.body !== 'string' || input.body.length > 60_000) invalid('Provide a bounded pull-request title and body.');
    if (input.draft !== undefined && typeof input.draft !== 'boolean') invalid('Draft status must be a boolean.');
    const { value } = await this.request(`repos/${input.repository}/pulls`, { method: 'POST', body: { title: input.title, body: input.body, head: input.branch, base: input.baseBranch, maintainer_can_modify: false, draft: input.draft ?? false } });
    const pr = normalPr(value);
    if (!identity(pr, input)) throw apiError('The created pull request does not match the authorized repository and branches.');
    return pr;
  }

  async policy(input, classic) {
    const prefix = `repos/${input.repository}`;
    const rules = await this.pages(`${prefix}/rules/branches/${encodeURIComponent(input.baseBranch)}`);
    const inspection = await this.request(`${prefix}/branches/${encodeURIComponent(input.baseBranch)}/protection`, { allowStatuses: [404] });
    // A REST 404 alone also means hidden or inaccessible policy. Only the
    // independent GraphQL branch lookup can establish that no classic rule exists.
    if (inspection.status === 404 && classic) throw apiError('Classic branch protection could not be inspected.');
    const protection = inspection.status === 404 ? null : inspection.value;
    if (protection && (!Object.hasOwn(protection, 'required_status_checks') || !Object.hasOwn(protection, 'required_pull_request_reviews'))) throw apiError('Classic branch protection could not be fully inspected.');
    let reviews = false;
    const required = [], unsupported = [];
    const addChecks = checks => {
      if (!Array.isArray(checks)) throw apiError('Required check policy is incomplete.');
      for (const check of checks) {
        const appId = check.app_id ?? check.integration_id ?? null;
        if (typeof check.context !== 'string' || !check.context || (appId !== null && (!Number.isSafeInteger(appId) || appId < -1))) throw apiError('Required check policy is malformed.');
        required.push({ name: check.context, appId: appId === -1 ? null : appId });
      }
    };
    const needsReview = params => Number(params.required_approving_review_count) > 0 || params.require_code_owner_reviews === true || params.require_code_owner_review === true || params.require_last_push_approval === true || params.required_reviewers?.some(item => item.minimum_approvals > 0);
    if (protection) {
      reviews = Boolean(protection.required_pull_request_reviews && needsReview(protection.required_pull_request_reviews));
      const checks = protection.required_status_checks;
      if (checks) {
        addChecks(checks.checks ?? (checks.contexts ?? []).map(context => ({ context })));
        for (const context of checks.contexts ?? []) if (!required.some(check => check.name === context)) addChecks([{ context }]);
      }
      if (protection.lock_branch?.enabled || protection.restrictions) unsupported.push('restricted branch updates');
    }
    for (const rule of rules) {
      if (rule.type === 'required_status_checks') addChecks(rule.parameters?.required_status_checks);
      else if (rule.type === 'pull_request') {
        if (!rule.parameters || !Number.isInteger(rule.parameters.required_approving_review_count)) throw apiError('Pull-request review policy is incomplete.');
        reviews ||= Boolean(needsReview(rule.parameters));
        if (rule.parameters.allowed_merge_methods && !rule.parameters.allowed_merge_methods.includes('squash')) unsupported.push('squash merge is not permitted');
      } else if (!['creation', 'deletion', 'non_fast_forward', 'required_linear_history'].includes(rule.type)) unsupported.push(rule.type ?? 'unknown rule');
    }
    return { reviews, required, unsupported };
  }

  async observe(input) {
    requireFields(input, ['repository', 'number', 'expectedHead', 'baseBranch']); validate(input);
    const observedAt = new Date().toISOString(); let pr = null, checks = [], reviewDecision = null;
    const result = (state, reason, extra = {}) => ({ state, reason, pr, checks, reviewDecision, observedAt, ...extra });
    try {
      const [owner, name] = input.repository.split('/');
      const { value } = await this.request('graphql', { method: 'POST', body: { query: QUERY, variables: { owner, name, number: input.number, ref: `refs/heads/${input.baseBranch}` } } });
      const repository = value?.data?.repository, raw = repository?.pullRequest;
      pr = normalPr(raw);
      if (pr.number !== input.number || !identity(pr, input)) return result('blocked', 'The PR head, repository or base differs from the approved release. Prepare and review the changed code again.');
      // Terminal PRs reconcile even if credentials no longer permit policy inspection.
      if (pr.merged) return result('merged', 'GitHub reports that this pull request merged.');
      if (pr.state === 'closed') return result('closed', 'The pull request was closed without merging.');
      if (input.expectedBase && pr.baseSha !== input.expectedBase) {
        return result('blocked', baseChanged(input.expectedBase, pr.baseSha).message, { observedBase: pr.baseSha });
      }
      if (!repository.ref || !Object.hasOwn(repository.ref, 'branchProtectionRule')) throw apiError('The target branch policy is unavailable.');
      if (raw.stack || raw.mergeQueue) return result('blocked', 'Stacked pull requests and merge queues need a separate release adapter.');
      if (input.draft === true && raw.isDraft === true) return result('waiting_review', 'Draft PR opened. Mark it ready for review on GitHub when you are ready. Automatic merge is off.');
      if (raw.isDraft !== false) return result('blocked', 'The pull request is a draft or its draft state is unknown.');
      reviewDecision = raw.reviewDecision;
      const requests = connection(raw.reviewRequests, 'Requested reviews');
      const reviews = connection(raw.latestOpinionatedReviews, 'Review decisions');
      const threads = connection(raw.reviewThreads, 'Review threads');
      if (!Number.isSafeInteger(requests.totalCount) || requests.totalCount < 0 || !Array.isArray(reviews.nodes) || !Array.isArray(threads.nodes) || reviews.nodes.some(review => !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED', 'COMMENTED', 'PENDING'].includes(review?.state))) throw apiError('Review information is incomplete.');
      const policy = await this.policy(input, Boolean(repository.ref.branchProtectionRule));
      if (policy.unsupported.length) return result('blocked', `This adapter cannot verify the current policy: ${policy.unsupported.join(', ')}.`);
      const reviewPending = requests.totalCount > 0 || ['CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(reviewDecision) || reviews.nodes.some(review => review?.state === 'CHANGES_REQUESTED') || threads.nodes.some(thread => thread?.isResolved !== true) || (policy.reviews && reviewDecision !== 'APPROVED');
      if (reviewDecision !== null && !['APPROVED', 'CHANGES_REQUESTED', 'REVIEW_REQUIRED'].includes(reviewDecision)) throw apiError('GitHub returned an unknown review decision.');
      const prefix = `repos/${input.repository}`;
      const data = await Promise.all([
        this.pages(`${prefix}/commits/${input.expectedHead}/check-runs?filter=latest`, 'check_runs'),
        this.pages(`${prefix}/commits/${input.expectedHead}/status`, 'statuses'),
        this.pages(`${prefix}/actions/runs?head_sha=${input.expectedHead}`, 'workflow_runs'),
      ]);
      const [runs, statuses, workflows] = data;
      if (runs.some(run => run.head_sha !== input.expectedHead) || workflows.some(run => run.head_sha !== input.expectedHead)) throw apiError('CI evidence refers to a different commit.');
      const latestWorkflows = new Map();
      for (const run of workflows) {
        if (!Number.isSafeInteger(run.id) || !Number.isSafeInteger(run.workflow_id) || !run.event) throw apiError('Workflow identity is incomplete.');
        const key = `${run.workflow_id}:${run.event}:${run.head_branch}`;
        if (!latestWorkflows.has(key) || latestWorkflows.get(key).id < run.id) latestWorkflows.set(key, run);
      }
      checks = [
        ...runs.map(run => ({ name: run.name, state: checkState(run.status, run.conclusion), url: httpsUrl(run.html_url), appId: run.app?.id ?? null, kind: 'check' })),
        ...statuses.map(status => ({ name: status.context, state: status.state === 'success' ? 'success' : status.state === 'pending' ? 'pending' : 'failure', url: httpsUrl(status.target_url), appId: null, kind: 'status' })),
        ...[...latestWorkflows.values()].map(run => ({ name: run.name, state: checkState(run.status, run.conclusion), url: httpsUrl(run.html_url), appId: null, kind: 'workflow' })),
      ];
      if (checks.some(check => typeof check.name !== 'string' || !check.name)) throw apiError('CI result names are missing.');
      if (reviewPending) return result('waiting_review', 'GitHub review or conversation resolution requires human attention.');
      const missing = policy.required.filter(required => !checks.some(check => check.kind !== 'workflow' && check.name === required.name && (required.appId === null || check.appId === required.appId)));
      if (missing.length) return result('waiting_ci', 'Required checks have not reported from their configured apps.', { missingChecks: missing.map(check => check.name) });
      const absent = (input.requiredChecks ?? []).filter(name => !checks.some(check => check.kind !== 'workflow' && check.name === name));
      if (absent.length) return result('waiting_ci', 'Waiting for the required Domain checks on this commit.', { missingChecks: absent });
      if (checks.some(check => check.state === 'failure')) return result('blocked', 'At least one current CI result failed, was canceled, skipped or neutral. Inspect it before preparing another change.');
      // A deployment status alone is not evidence that a validation job ran.
      if (!input.requiredChecks?.length && !policy.required.length && statuses.length && !runs.length && !workflows.length) {
        return result('waiting_ci', 'Only commit statuses have reported. Run a CI check or explicitly require the intended status in the repository binding.');
      }
      if (!checks.length || checks.some(check => check.state !== 'success')) return result('waiting_ci', checks.length ? 'CI is still running for the approved commit.' : 'No CI result has reported for the approved commit; empty CI is not a pass.');
      if (raw.mergeable === 'UNKNOWN' || raw.mergeStateStatus === 'UNKNOWN') return result('waiting_ci', 'GitHub is still calculating mergeability.');
      if (raw.mergeable !== 'MERGEABLE' || raw.mergeStateStatus !== 'CLEAN') return result('blocked', 'GitHub does not report a clean, policy-compliant merge. Conflicts, an outdated branch or repository rules need attention.');
      return result('ready', 'Current CI passed, GitHub review requirements are satisfied, and GitHub reports a clean merge.');
    } catch (error) { return result('blocked', error instanceof AppError ? error.message : 'GitHub inspection was incomplete; merging remains blocked.'); }
  }

  async merge(input) {
    requireFields(input, ['expectedBase']);
    if (input.method !== 'squash') invalid('This adapter supports squash merges only.');
    const observation = await this.observe(input);
    if (observation.state === 'merged') return { merged: true, sha: observation.pr.mergeSha, url: observation.pr.url };
    if (observation.observedBase) throw baseChanged(input.expectedBase, observation.observedBase);
    if (observation.state !== 'ready') throw new AppError(409, 'github_merge_not_ready', observation.reason);
    // The PR head is pinned in the request. Re-read the target after all
    // policy and CI calls, as the branch can advance during observation.
    const latest = await this.getBase(input);
    if (latest.sha !== input.expectedBase) throw baseChanged(input.expectedBase, latest.sha);
    const { value } = await this.request(`repos/${input.repository}/pulls/${input.number}/merge-async`, { method: 'PUT', body: {
      sha: input.expectedHead, merge_method: 'squash', merge_action: 'direct_merge', bypass_rules: false,
    } });
    return this.mergeResult(value, input, observation.pr.url);
  }

  mergeResult(value, input, url) {
    if (value?.status === 'merged' && SHA.test(value.details?.sha ?? '')) return { merged: true, pending: false, sha: value.details.sha, url };
    if (value?.status === 'pending' && UUID.test(value.details?.uuid ?? '') && value.details.expected_head_sha === input.expectedHead && value.details.merge_method === 'squash' && value.details.merge_action === 'direct_merge' && value.details.bypass_rules === false) return { merged: false, pending: true, requestId: value.details.uuid, url };
    if (value?.status === 'failed') return { merged: false, pending: false, failed: true, reason: 'GitHub rejected the asynchronous merge. Inspect the pull request and repository rules before any new attempt.', url };
    throw apiError('GitHub did not confirm the requested merge operation. Reconcile the PR before retrying.');
  }

  async getMergeResult(input) {
    requireFields(input, ['repository', 'number', 'expectedHead', 'requestId']); validate(input);
    if (!UUID.test(input.requestId)) invalid('A merge request UUID is required.');
    const { value } = await this.request(`repos/${input.repository}/pulls/${input.number}/merge-async/${input.requestId}`);
    return { ...this.mergeResult(value, input, `https://github.com/${input.repository}/pull/${input.number}`), requestId: input.requestId };
  }
}
