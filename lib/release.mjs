import { mkdir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { AppError } from './store.mjs';
import { GitReleaseAdapter } from './git-release.mjs';
import { baseChanged, GitHubReleaseAdapter } from './github-release.mjs';

const WATCHING = new Set(['waiting_ci', 'waiting_review', 'ready', 'blocked', 'merging']);
const TERMINAL = new Set(['merged', 'closed', 'reconciliation_required']);
const fail = (code, message) => new AppError(409, code, message);

const changesWorkflow = record => record.evidence.files.some(path => path.startsWith('.github/workflows/'));
const retryFailures = new Set(['release_push_failed', 'release_push_unconfirmed', 'release_permission', 'release_workflow_permission']);

export function canRetryPublication(record) {
  const r = record.release;
  return Boolean(record.status === 'accepted' && record.workflowId === 'development' && r &&
    ['reconciliation_required', 'blocked'].includes(r.state) && retryFailures.has(r.failureCode) &&
    !r.pr && !r.pushedAt && !r.mergeRequestId && !r.mergeRequestedAt && !r.mergeSha &&
    r.commitSha && r.treeSha && r.directory && r.baseCommit === record.baseCommit &&
    r.actionDigest && r.actionDigest === record.evidence?.digest && r.actionDigest === record.decision?.actionDigest &&
    r.branch === 'codex/homelab-' + record.id + '-' + r.actionDigest.slice(0, 12) &&
    typeof r.autoMerge === 'boolean' && typeof r.draft === 'boolean' && !(r.draft && r.autoMerge) &&
    r.scope === (r.autoMerge ? 'commit-push-pr-and-conditional-merge' : 'commit-push-pr'));
}

export class ReleaseManager {
  constructor({ store, dataDir, projectFor, verifyEvidence, git = new GitReleaseAdapter(), github = new GitHubReleaseAdapter(), now = () => Date.now(), pollIntervalMs = 30_000, watchDurationMs = 24 * 60 * 60_000 }) {
    Object.assign(this, { store, dataDir, projectFor, verifyEvidence, git, github, now, pollIntervalMs, watchDurationMs });
    this.running = new Map(); this.stopping = false; this.timer = null;
  }
  stamp() { return new Date(this.now()).toISOString(); }
  save(id, patch, message) {
    return this.store.update(id, current => ({ release: { ...current.release, ...patch, updatedAt: this.stamp() } }), message);
  }
  authority(record) {
    this.store.assertCurrent?.(record.id);
    const project = this.projectFor(record.projectId, record);
    if (record.workflowId !== 'development' || record.status !== 'accepted' || record.decision?.choice !== 'accept' || record.decision.actionDigest !== record.evidence?.digest) throw fail('release_not_approved', 'Only the exact accepted Development result can be released.');
    if (project.mode === 'demo' || !project.enabled || !project.release?.enabled || !project.githubRepository) throw fail('release_disabled', 'GitHub release is not enabled for this configured project.');
    if (record.evidence.checks.some(check => check.independent && check.status === 'fail')) throw fail('checks_failed', 'An independent check failed. Prepare a corrected result before release.');
    if (record.release && (record.release.baseCommit !== record.baseCommit || record.release.actionDigest !== record.evidence.digest || record.release.repository !== project.githubRepository || record.release.baseBranch !== project.release.baseBranch || record.release.mergeMethod !== project.release.mergeMethod)) throw fail('release_authority_changed', 'The accepted change or project release binding changed. This release needs a new review.');
    if (record.release && JSON.stringify(record.release.requiredChecks ?? []) !== JSON.stringify(project.release.requiredChecks ?? [])) throw fail('release_authority_changed', 'Required CI checks changed. Review the current release policy before continuing.');
    return project;
  }
  async start(id, input) {
    if (this.stopping) throw fail('server_stopping', 'The server is stopping.');
    if (this.running.has(id)) throw fail('release_busy', 'A release operation is already running. Reload its receipt.');
    const current = this.store.get(id);
    const project = this.authority(current);
    if (input.actionDigest !== current.evidence.digest || typeof input.autoMerge !== 'boolean') throw fail('release_scope_required', 'Choose the exact accepted change and whether to merge when GitHub requirements are satisfied.');
    const draft = input.draft === undefined ? false : input.draft;
    if (typeof draft !== 'boolean' || (draft && input.autoMerge)) throw fail('release_scope_required', 'A draft pull request requires automatic merge to be off.');
    if (current.release) {
      if (current.release.actionDigest === input.actionDigest && current.release.autoMerge === input.autoMerge && (current.release.draft ?? false) === draft) return current;
      throw fail('release_exists', 'This case already has a release authorization. Its scope cannot be replaced.');
    }
    if (input.expectedRevision !== current.revision) throw fail('stale_release', 'This work has changed. Reload it before authorizing release.');
    if (await realpath(project.repositoryPath) !== current.sourceRepository) throw fail('source_binding_changed', 'The configured source repository changed. Prepare new work.');
    await this.verifyEvidence(current);
    const release = { state: 'preparing', actionDigest: input.actionDigest, repository: project.githubRepository, baseBranch: project.release.baseBranch,
      requiredChecks: [...(project.release.requiredChecks ?? [])],
      mergeMethod: project.release.mergeMethod, baseCommit: current.baseCommit, branch: `codex/homelab-${id}-${input.actionDigest.slice(0, 12)}`,
      draft, autoMerge: input.autoMerge, actor: 'local-owner', scope: input.autoMerge ? 'commit-push-pr-and-conditional-merge' : 'commit-push-pr', startedAt: this.stamp(), updatedAt: this.stamp(),
      deadlineAt: new Date(this.now() + this.watchDurationMs).toISOString(), pollCount: 0, reason: 'Preparing the exact approved patch in a separate release checkout.' };
    const admitted = this.store.update(id, { release }, `Release authorized for ${release.repository}:${release.baseBranch}; conditional merge ${release.autoMerge ? 'enabled' : 'disabled'}.`, input.expectedRevision);
    this.launch(id, () => this.publish(id));
    return admitted;
  }
  launch(id, operation) {
    if (this.running.has(id)) throw fail('release_busy', 'An observation or release operation is already running.');
    const pending = operation().catch(error => {
      const current = this.store.get(id);
      if (current.release?.state === 'paused' || TERMINAL.has(current.release?.state)) return current;
      const uncertain = ['publishing', 'merging'].includes(current.release?.state);
      return this.save(id, { failureCode: error.code ?? 'release_failed', ...(error.observedBase && { observedBase: error.observedBase }), beforePush: current.release.state === 'preparing', state: uncertain ? 'reconciliation_required' : 'blocked', reason: error.status ? error.message : 'The release operation failed. Inspect local prerequisites and its recorded receipt.', nextPollAt: current.release?.pr && !uncertain ? new Date(this.now() + this.pollIntervalMs).toISOString() : null }, uncertain ? 'Remote operation outcome needs reconciliation. No automatic replay.' : 'Release stopped before an external effect or during observation.');
    }).finally(() => this.running.delete(id));
    this.running.set(id, pending);
    return pending;
  }
  async publish(id) {
    let current = this.store.get(id); const project = this.authority(current); const release = current.release;
    const base = await this.github.getBase({ repository: release.repository, baseBranch: release.baseBranch });
    if (base.sha !== current.baseCommit) throw baseChanged(current.baseCommit, base.sha);
    await mkdir(join(this.dataDir, 'releases'), { recursive: true, mode: 0o700 });
    const prepared = await this.git.prepare({ record: current, project, directory: join(this.dataDir, 'releases', id), branch: release.branch });
    current = this.save(id, { ...prepared, state: 'preparing', reason: 'Approved commit prepared locally.' }, 'Prepared an isolated commit containing only the approved patch.');
    if (this.stopping) { this.save(id, { state: 'reconciliation_required', reason: 'Server stopped before publication. The local commit is retained; no automatic publication retry.' }, 'Release stopped before publication.'); return; }
    this.authority(current); await this.verifyEvidence(current);
    if (changesWorkflow(current)) await this.github.publicationAccess({ repository: release.repository, workflowChanges: true });
    const latest = await this.github.getBase({ repository: release.repository, baseBranch: release.baseBranch });
    if (latest.sha !== current.baseCommit) throw baseChanged(current.baseCommit, latest.sha);
    if (this.stopping) { this.save(id, { state: 'reconciliation_required', reason: 'Server stopped before publication. The local commit is retained; no automatic publication retry.' }, 'Release stopped before publication.'); return; }
    // This durable intent precedes both branch publication and PR creation.
    current = this.save(id, { state: 'publishing', reason: 'Publishing the approved branch and opening its pull request.' }, 'Remote branch and pull-request intent recorded before publication.');
    return this.finishPublication(current, project, 'push');
  }
  async checkRetry(id, input) {
    const current = this.store.get(id);
    const project = this.authority(current);
    const r = current.release;
    if (this.stopping || this.running.has(id)) throw fail('release_busy', 'The release is busy. Check it again shortly.');
    if (!canRetryPublication(current) || input.expectedRevision !== current.revision ||
        input.commitSha !== r.commitSha || input.actionDigest !== r.actionDigest) {
      throw fail('retry_unavailable', 'Refresh the Case. Only the exact retained commit from an unconfirmed push can be retried.');
    }
    const directory = join(this.dataDir, 'releases', id);
    if (r.directory !== directory || await realpath(directory).catch(() => null) !== directory) {
      throw fail('release_checkout_missing', 'The original release checkout is missing or moved. Restore it before retrying.');
    }
    await this.verifyEvidence(current);
    await this.git.verifyPrepared({ record: current, release: r, project });
    const { branch, repository, baseBranch, commitSha } = r;
    const remote = await this.git.remoteHead({ repository, branch });
    if (remote !== null && remote !== commitSha) throw fail('release_branch_conflict', 'The GitHub branch contains a different commit. It will not be overwritten.');
    const pr = await this.github.findPullRequest({ repository, branch, baseBranch, expectedHead: commitSha, allBases: true });
    if (pr && (!remote || pr.state !== 'open' || pr.merged || pr.headSha !== commitSha || pr.headBranch !== branch ||
        pr.baseBranch !== baseBranch || pr.headRepository?.toLowerCase() !== repository.toLowerCase())) {
      throw fail('release_pr_conflict', 'A closed or conflicting pull request exists for this branch. Inspect it on GitHub before proceeding.');
    }
    const mode = pr ? 'link' : remote ? 'create' : 'push';
    const workflowChanges = mode === 'push' && changesWorkflow(current);
    const access = pr ? {} : await this.github.publicationAccess({ repository, workflowChanges });
    const latest = await this.github.getBase({ repository, baseBranch });
    if (latest.sha !== current.baseCommit) throw baseChanged(current.baseCommit, latest.sha);
    const fresh = this.store.get(id);
    this.authority(fresh);
    if (this.stopping || this.running.has(id) || fresh.revision !== current.revision) {
      throw fail('stale_release', 'The release changed during verification. Refresh the Case.');
    }
    return { mode, number: pr?.number, workflowChanges, workflowScope: access.workflowScope };
  }
  async retry(id, input) {
    // Recheck the read-only preview. Never let a request to link an existing PR
    // silently become permission to push a branch or create a new PR.
    const check = await this.checkRetry(id, input);
    if (input.mode !== check.mode || input.number !== check.number) {
      throw fail('retry_changed', 'GitHub changed since the preview. Check again before confirming.');
    }
    const current = this.store.get(id);
    const project = this.authority(current);
    const release = { ...current.release, state: 'publishing', nextPollAt: null, failureCode: null,
      beforePush: false, updatedAt: this.stamp(), deadlineAt: new Date(this.now() + this.watchDurationMs).toISOString(),
      retryCount: (current.release.retryCount ?? 0) + 1, reason: 'Continuing publication of the approved commit.' };
    const admitted = this.store.update(id, { release }, 'Owner confirmed publication retry for ' + release.commitSha.slice(0, 8) +
      ' after checking the retained commit, GitHub branch and PR history.', input.expectedRevision);
    this.launch(id, () => this.finishPublication(admitted, project, check.mode, check.number));
    return admitted;
  }
  async finishPublication(current, project, mode, number) {
    const { id, release } = current;
    if (mode === 'push') await this.git.push({ release, project });
    else if (await this.git.remoteHead(release) !== release.commitSha) throw fail('release_branch_conflict', 'GitHub branch changed after verification. Inspect it before proceeding.');
    this.save(id, { pushedAt: this.stamp() }, 'Approved branch confirmed on GitHub.');
    const args = { repository: release.repository, branch: release.branch, baseBranch: release.baseBranch, expectedHead: release.commitSha };
    let pr = await this.github.findPullRequest({ ...args, allBases: true });
    if (mode === 'link' && pr?.number !== number) throw fail('pr_identity_changed', 'The verified pull request changed. No new PR was requested.');
    if (!pr) {
      const latest = await this.github.getBase({ repository: release.repository, baseBranch: release.baseBranch });
      if (latest.sha !== current.baseCommit) {
        const error = baseChanged(current.baseCommit, latest.sha);
        return this.save(id, { state: 'blocked', failureCode: error.code, observedBase: latest.sha, beforePush: false,
          reason: error.message + ' The branch is on GitHub. No PR was requested. Inspect the branch before continuing.', nextPollAt: null },
        'GitHub main changed after push. Stopped before opening a PR.');
      }
      pr = await this.github.createPullRequest({ ...args, draft: release.draft, title: current.title, body: this.pullRequestBody(current) });
    }
    if (pr.headSha !== release.commitSha || pr.baseBranch !== release.baseBranch || pr.headBranch !== release.branch || pr.headRepository?.toLowerCase() !== release.repository.toLowerCase()) throw fail('pr_identity_changed', 'The pull request does not match the authorized branch and commit.');
    this.save(id, { state: 'waiting_ci', pr, reason: 'Pull request opened. Waiting for current checks and GitHub requirements.', nextPollAt: this.stamp() }, `Pull request #${pr.number} linked to the exact approved commit.`);
    await this.observeOnce(id);
  }
  pullRequestBody(record) {
    return `## Change\n\n${record.title}\n\nApplies the approved patch to ${record.evidence.files.length} file(s). The diff contains the exact reviewed changes.\n\n## Review and validation\n\n${record.evidence.checks.map(check => `- ${check.name}: ${check.status} (${check.independent ? 'independent' : 'agent-reported'}).`).join('\n')}\n\nApplication behavior may still need independent validation.\n\nHome Lab case: \`${record.id}\`\nAccepted artifact: \`${record.evidence.digest}\`\nReviewed base: \`${record.baseCommit}\`\n\nConditional merge: ${record.release.autoMerge ? 'authorized only for this commit when current CI and GitHub requirements pass; no rule bypass' : 'disabled; merge remains manual'}.\n`;
  }
  async observe(id, expectedRevision) {
    const current = this.store.get(id);
    if (current.revision !== expectedRevision) throw fail('stale_release', 'Reload the latest release before observing.');
    if (!current.release?.pr || !WATCHING.has(current.release.state)) throw fail('release_not_observable', 'This release is not awaiting pull-request progress.');
    return this.launch(id, () => this.observeOnce(id));
  }
  async observeOnce(id) {
    let current = this.store.get(id); let release = current.release;
    if (!WATCHING.has(release.state) || this.stopping) return current;
    if (this.now() >= Date.parse(release.deadlineAt)) return this.save(id, { state: 'paused', resumeState: release.state, reason: 'The 24-hour observation window ended. Resume to continue watching; no merge was newly requested.', nextPollAt: null }, 'Release observation window ended.');
    this.authority(current);
    const args = { repository: release.repository, number: release.pr.number, expectedHead: release.commitSha, expectedBase: current.baseCommit, baseBranch: release.baseBranch, requiredChecks: release.requiredChecks ?? [] };
    const observation = await this.github.observe({ ...args, draft: release.draft });
    current = this.store.get(id); release = current.release;
    if (release.state === 'paused') return current;
    this.authority(current);
    const nextPollAt = new Date(this.now() + this.pollIntervalMs).toISOString();
    const common = { observation, lastObservedAt: this.stamp(), pollCount: (release.pollCount ?? 0) + 1, nextPollAt, pr: observation.pr ?? release.pr };
    if (['merged', 'closed'].includes(observation.state)) return this.save(id, { ...common, state: observation.state, reason: observation.reason, nextPollAt: null, ...(observation.state === 'merged' ? { mergedAt: this.stamp() } : {}) }, `Pull request observed ${observation.state}.`);
    if (release.state === 'merging') {
      if (!release.mergeRequestId) return this.save(id, { ...common, state: 'reconciliation_required', reason: 'Merge intent has no confirmed request receipt. Inspect GitHub before any retry.', nextPollAt: null }, 'Merge outcome is uncertain; no automatic resubmission.');
      const result = await this.github.getMergeResult({ ...args, requestId: release.mergeRequestId });
      if (result.merged) return this.save(id, { ...common, state: 'merged', mergeSha: result.sha, mergedAt: this.stamp(), reason: 'GitHub confirmed the merge.', nextPollAt: null }, 'GitHub confirmed the authorized merge.');
      if (result.failed) return this.save(id, { ...common, state: 'reconciliation_required', reason: result.reason || 'GitHub did not complete the merge. Inspect the merge request before retrying.', nextPollAt: null }, 'GitHub merge request failed; no automatic replay.');
      return this.save(id, { ...common, state: 'merging', reason: 'GitHub is processing the merge request.' });
    }
    // Terminal PRs and in-flight merge receipts above still need reconciliation
    // even if main has since advanced. No new merge may use another base.
    const blockMovedBase = sha => {
      const error = baseChanged(current.baseCommit, sha);
      return this.save(id, { ...common, state: 'blocked', failureCode: error.code, observedBase: sha, mergeRequestedAt: null,
        reason: error.message + ' Inspect the open PR before continuing. Automatic merge is blocked.' },
      release.observedBase !== sha ? 'The open PR targets a different revision of main. No merge was requested.' : undefined);
    };
    if (observation.pr?.baseSha && observation.pr.baseSha !== current.baseCommit) return blockMovedBase(observation.pr.baseSha);
    const reason = observation.reason || 'Waiting for GitHub.';
    current = this.save(id, { ...common, state: observation.state, reason }, observation.state !== release.state || reason !== release.reason ? `PR observation: ${reason}` : undefined);
    if (observation.state !== 'ready' || !release.autoMerge || this.stopping) return current;
    // The adapter repeats all remote gates immediately before its no-bypass merge.
    this.authority(current); await this.verifyEvidence(current);
    const latest = await this.github.getBase({ repository: release.repository, baseBranch: release.baseBranch });
    current = this.store.get(id);
    if (current.release.state === 'paused' || this.stopping) return current;
    this.authority(current);
    if (latest.sha !== current.baseCommit) return blockMovedBase(latest.sha);
    this.save(id, { state: 'merging', reason: 'CI and GitHub requirements passed. Requesting the authorized merge.', mergeRequestedAt: this.stamp() }, 'Exact-commit merge intent recorded before the GitHub request.');
    let result;
    try {
      result = await this.github.merge({ ...args, method: release.mergeMethod });
    } catch (error) {
      // The adapter detected a changed base before sending the merge request.
      // An unknown response must still follow the normal reconciliation path.
      if (error.code === 'remote_base_changed' && error.observedBase) return blockMovedBase(error.observedBase);
      throw error;
    }
    if (result.merged) return this.save(id, { state: 'merged', reason: 'GitHub confirmed the merge.', mergeSha: result.sha, mergedAt: this.stamp(), nextPollAt: null }, 'GitHub confirmed the authorized merge.');
    if (!result.pending || !result.requestId) throw fail('merge_uncertain', 'GitHub did not return a confirmed merge request receipt.');
    return this.save(id, { state: 'merging', mergeRequestId: result.requestId, reason: 'GitHub accepted the merge request. Waiting for its result.', nextPollAt }, 'GitHub merge request receipt saved.');
  }
  pause(id, expectedRevision) {
    const current = this.store.get(id); const release = current.release;
    if (!release?.pr || !WATCHING.has(release.state) || release.state === 'merging') throw fail('release_not_pausable', 'Pause is available while observing a PR, before a merge request starts. A submitted remote action cannot be canceled here.');
    return this.store.update(id, { release: { ...release, state: 'paused', resumeState: release.state, reason: 'Observation and future merge requests paused by the owner.', nextPollAt: null, updatedAt: this.stamp() } }, 'Release observation paused by the owner.', expectedRevision);
  }
  resume(id, expectedRevision) {
    const current = this.store.get(id); this.authority(current);
    if (current.release?.state !== 'paused' || !current.release.pr) throw fail('release_not_paused', 'Only paused PR observation can be resumed.');
    return this.store.update(id, { release: { ...current.release, state: current.release.resumeState === 'merging' ? 'merging' : 'waiting_ci', reason: 'Observation resumed; GitHub requirements will be checked again.', deadlineAt: new Date(this.now() + this.watchDurationMs).toISOString(), nextPollAt: this.stamp(), updatedAt: this.stamp() } }, 'Release observation resumed by the owner.', expectedRevision);
  }
  async recover() {
    for (const record of this.store.list()) {
      const release = record.release;
      if (!release || TERMINAL.has(release.state) || release.state === 'paused' ||
          this.store.links?.(record.id).historyConflict) continue;
      if (release.state === 'preparing') this.save(record.id, { state: 'reconciliation_required', reason: 'Local release preparation was interrupted. Inspect its checkout; no automatic replay.' }, 'Interrupted release preparation retained for inspection.');
      if (release.state === 'publishing') {
        // Discover the result of a possible completed POST; never repeat a push or
        // create request just because its response was lost.
        try {
          this.authority(record);
          const pr = await this.github.findPullRequest({ repository: release.repository, branch: release.branch, baseBranch: release.baseBranch, expectedHead: release.commitSha });
          if (pr && pr.headSha === release.commitSha && pr.headRepository?.toLowerCase() === release.repository.toLowerCase() && pr.baseBranch === release.baseBranch && pr.headBranch === release.branch) {
            this.save(record.id, { state: 'waiting_ci', pr, nextPollAt: this.stamp(), reason: 'Recovered the existing PR after restart.' }, 'Reconciled the existing PR without publishing again.');
          } else this.save(record.id, { state: 'reconciliation_required', reason: 'Publication was interrupted without a matching PR receipt. Inspect the branch and GitHub before retrying.' }, 'Uncertain publication retained; no automatic replay.');
        } catch { this.save(record.id, { state: 'reconciliation_required', reason: 'GitHub could not reconcile interrupted publication. Inspect it manually.' }, 'Publication recovery requires attention.'); }
      }
    }
  }
  startLoop() {
    if (this.timer || this.stopping) return;
    const cycle = async () => {
      this.timer = null;
      for (const record of this.store.list()) {
        if (this.stopping) break;
        if (this.store.links?.(record.id).historyConflict) continue;
        if (WATCHING.has(record.release?.state) && record.release.pr && !this.running.has(record.id) && Date.parse(record.release.nextPollAt ?? 0) <= this.now()) await this.launch(record.id, () => this.observeOnce(record.id));
      }
      if (!this.stopping) { this.timer = setTimeout(cycle, this.pollIntervalMs); this.timer.unref(); }
    };
    this.timer = setTimeout(cycle, 0); this.timer.unref();
  }
  async wait() { await Promise.allSettled([...this.running.values()]); }
  async stop() { this.stopping = true; clearTimeout(this.timer); this.timer = null; await this.wait(); }
}
