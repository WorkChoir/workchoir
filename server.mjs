import { developerModels, developerSelection } from './lib/developer-models.mjs';
import { library } from './lib/skills.mjs';
export { createACPReviewer } from './lib/acp-review.mjs';
export { ReviewHistory } from './lib/review-history.mjs';
import { ReviewHistory, handleHistory } from './lib/review-history.mjs';
import { workTypes } from './lib/job-starters.mjs';
import { requestIndex, conversationLink } from './lib/requests.mjs';
import { handleSetup } from './lib/setup.mjs';
import { OutcomeChecks } from './lib/outcome-checks.mjs';
import { Conversations } from './lib/conversations.mjs';
import { DevelopmentSquads } from './lib/development-squads.mjs';
import { Delivery, phased, canPlan, pendingQuestion, revisionTarget, needsOutcomeReview, deliveryProgress } from './lib/delivery.mjs';
import { DevelopmentSources, outcome, recoverCase, recoveryOptions } from './lib/development.mjs';
import http from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { readFile, mkdir, open, unlink } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { extname, join, resolve } from 'node:path';
import { finished } from 'node:stream/promises';
import { PersistentWork } from './lib/persistence.mjs';
import { workspaceIndex, workThread, activityIndex, fileActivity } from './lib/work-threads.mjs';
import { Store, AppError, digest } from './lib/store.mjs';
import { Executor, canRecheck, createDemoRepository, available, runProcess, processEnv, inspectEvidence } from './lib/executor.mjs';
import { GitReleaseAdapter } from './lib/git-release.mjs';
import { GitHubReleaseAdapter } from './lib/github-release.mjs';
import { ReleaseManager, canRetryPublication } from './lib/release.mjs';
import { inspectReconciliation, synchronizeRepository } from './lib/reconciliation.mjs';
import { readTrace } from './lib/trace.mjs';
import { workflows, demoIssues } from './lib/catalog.mjs';
import { createCodePreparer } from './lib/workflow-code.mjs';
import { captureSources } from './lib/research-sources.mjs';
import { DomainAPI } from './lib/domain-api.mjs';
import { handleStarterTeams } from './lib/starter-teams.mjs';
import { CookoutBoard } from './lib/cookout.mjs';
import { needsOwner, ownerItem } from './lib/owner-queue.mjs';
import { Organization, readConnections } from './lib/organization.mjs';
import { TeamTools } from './lib/team-tools.mjs';
import { Planning } from './lib/planning.mjs';
import { Guide } from './lib/guide.mjs';
import { Documentation } from './lib/documentation.mjs';
import { documentationModel } from './lib/documentation-model.mjs';
import { TicketService } from './lib/tickets.mjs';
import { EditorialService } from './lib/editorial.mjs';
import { listDiagnostics, recordDiagnostic } from './lib/diagnostics.mjs';
import { DispatchFailure } from './lib/workflow-engine.mjs';
import { ExecutionCapacity } from './lib/execution-capacity.mjs';
import { PlatformStore } from './lib/platform-store.mjs';
import { DomainDirectory, loadDomainConfiguration, safeDomain } from './lib/domains.mjs';
import { contextLimits, intakeBodyLimit, normalizeAttachments, readAttachment } from './lib/attachments.mjs';

const contentTypes = new Map([
  ['.html', 'text/html; charset=utf-8'],
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml']
]);

// The trusted host supplies exact routes. Never turn a request path into a
// filesystem path. Only the API can serve sessions or authenticated data.
function uiFiles(assets = new Map()) {
  const routes = new Map();
  for (const [route, url] of assets) {
    if (typeof route !== 'string' || !/^\/[A-Za-z0-9._/-]*$/.test(route) ||
        route.startsWith('//') || route.split('/').some(s => s === '.' || s === '..') ||
        route === '/api' || route.startsWith('/api/') ||
        !(url instanceof URL) || url.protocol !== 'file:' || url.host || url.search || url.hash) {
      throw new TypeError('Invalid UI asset route or file URL.');
    }
    const path = fileURLToPath(url);
    const type = contentTypes.get(extname(path));
    if (!type) throw new TypeError('Unsupported UI asset type.');
    routes.set(route, { path, type });
  }
  return routes;
}

function safeCase(record, store, capacity, compact = false) {
  const { sourceRepository, reviewGitPath, contextPath, ...publicRecord } = record;
  const links = store.links(record.id);
  if (links.historyConflict) {
    // Never return a malformed link to a different Domain.
    delete publicRecord.recoveryOf;
    delete publicRecord.revisesChange;
    delete publicRecord.briefFrom;
    delete publicRecord.deliveryPart;
  }
  if (record.deliveryPart && !links.historyConflict && !links.continuedBy && record.release?.state === 'merged') {
    const plan = store.get(record.deliveryPart.parentId);
    publicRecord.mergeEvidence = deliveryProgress(plan, store).changes.find(change => change.id === record.id);
  }
  if (record.deliveryMode === 'phased') {
    const progress = deliveryProgress(record, store);
    publicRecord.delivery = progress;
    if (needsOutcomeReview(record)) {
      publicRecord.status = 'outcome_review';
      if (progress.finalMerge) publicRecord.finalMerge = progress.finalMerge;
      else publicRecord.error = progress.reason;
    }
  }
  const question = pendingQuestion(record);
  if (question) Object.assign(publicRecord, { status: 'waiting_answer', question, error: null, failureCode: null, stage: 1 });
  if (publicRecord.release) {
    const { directory, ...release } = publicRecord.release;
    publicRecord.release = release;
    if (!links.historyConflict && !links.continuedBy && canRetryPublication(record)) publicRecord.canRetryPublication = true;
  }
  if (record.status === 'queued') publicRecord.queue = capacity.queueInfo(record);
  Object.assign(publicRecord, links);
  publicRecord.needsOwner = needsOwner('case', publicRecord);
  if (!links.historyConflict && !links.continuedBy) {
    Object.assign(publicRecord, { canRecheck: canRecheck(record), recoveryOptions: recoveryOptions(record),
      canPlan: canPlan(record), revisionTarget: revisionTarget(record, store) });
  }
  if (!compact) publicRecord.events = store.events(record.id);
  return publicRecord;
}
// The list may still show a running worker when its Case is ready for review.
// Read both revisions together and send only the fields needed to request a revision.
function caseDetail(id, store, capacity) {
  const detail = safeCase(store.get(id), store, capacity);
  if (!detail.deliveryPart) return detail;
  detail.revisionPlan = null;
  if (detail.continuedBy) return detail;
  const parent = store.get(detail.deliveryPart.parentId);
  const target = revisionTarget(parent, store);
  if (target?.changeId === detail.id && target.changeRevision === detail.revision &&
      (parent.domainId || parent.projectId) === (detail.domainId || detail.projectId)) {
    detail.revisionPlan = { id: parent.id, revision: parent.revision, title: parent.title,
      feedback: parent.feedback, revisionTarget: target };
  }
  return detail;
}
function json(response, status, value) { response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' }); response.end(JSON.stringify(value)); }
async function body(request, maximum = 40_000) {
  if (!request.headers['content-type']?.startsWith('application/json')) throw new AppError(415, 'content_type', 'Commands require JSON.');
  request.setEncoding('utf8');
  let content = '', bytes = 0;
  // Destroying an unfinished HTTP request on iterator exit can strand
  // server.close() on Node 22. The error handler owns the rejected stream.
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += Buffer.byteLength(chunk);
    if (bytes > maximum) throw new AppError(413, 'body_too_large', 'The request exceeds the local intake limit.');
    content += chunk;
  }
  try { const value = JSON.parse(content); if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error(); return value; }
  catch { throw new AppError(400, 'invalid_json', 'Provide a JSON object.'); }
}
function requireText(value, name, maximum) {
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new AppError(400, 'invalid_input', `${name} is required and must be at most ${maximum} characters.`);
  return value.trim();
}

async function githubIssues(project) {
  if (project.mode === 'demo') return demoIssues(project);
  if (!project.githubRepository) throw new AppError(422, 'github_not_configured', 'This project has no GitHub repository binding.');
  // The host chooses the repository. No arbitrary URL, method or shell reaches gh.
  const result = await runProcess('gh', ['api', '--method', 'GET', `repos/${project.githubRepository}/issues?state=open&per_page=50`], {
    timeout: 20_000,
    env: processEnv(Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_CONFIG_DIR'].filter(key => process.env[key]).map(key => [key, process.env[key]])))
  });
  if (result.code !== 0) throw new AppError(502, 'github_unavailable', 'GitHub could not be read. Check gh authentication and repository access locally.');
  let items; try { items = JSON.parse(result.stdout); } catch { throw new AppError(502, 'github_response', 'GitHub returned an unreadable response.'); }
  if (!Array.isArray(items)) throw new AppError(502, 'github_response', 'GitHub did not return an issue list.');
  return items.filter(item => !item.pull_request).map(item => ({ number: item.number, title: String(item.title).slice(0, 250), body: String(item.body ?? '').slice(0, 20_000), url: item.html_url, updatedAt: item.updated_at, source: 'github', projectId: project.id, repository: project.githubRepository }));
}

export async function createWorkChoir(options = {}) {
  const connections = await readConnections(options.connections);
  const assets = uiFiles(options.assets);
  const { configPath, demoDomains = [], productExamples = [] } = options;
  const demo = !configPath && demoDomains.length > 0;
  const dataDir = resolve(options.dataDir ?? '.workchoir');
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const lockPath = join(dataDir, 'server.lock');
  async function acquireLock() {
    try { const handle = await open(lockPath, 'wx', 0o600); await handle.writeFile(String(process.pid)); await handle.close(); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const pid = Number(await readFile(lockPath, 'utf8'));
      if (!Number.isInteger(pid) || pid <= 0) throw new Error('The local server lock is invalid. Inspect it before restarting.', { cause: error });
      let alive = true; try { process.kill(pid, 0); } catch (check) { alive = check.code !== 'ESRCH'; }
      if (alive) throw new Error('Another server owns this data directory.', { cause: error });
      await unlink(lockPath); await acquireLock();
    }
  }
  await acquireLock();
  let store, platformStore, domains, domainAPI, executor, releases, server, temporal, relayTimer, editorial, guideTimer, checkingGuide;
  let closing = false;
  const workflowEngine = { state: 'unconfigured', reason: 'Configure and start the durable coordinator before running Domain workflows.' };
  try {
    const demoRepository = join(dataDir, 'demo-repository');
    if (demo) await createDemoRepository(demoRepository);
    platformStore = new PlatformStore(join(dataDir, 'platform.sqlite'));
    domains = new DomainDirectory({ store: platformStore, configured: await loadDomainConfiguration(configPath, demoRepository, demoDomains) });
    const projectFor = (id, record) => {
      const binding = domains.repository(id, record?.repositoryBindingId, { legacy: !record?.domainId });
      if (record?.bindingDigest && binding.bindingDigest !== record.bindingDigest) throw new AppError(409, 'binding_changed', 'The repository binding changed. Prepare new work with its current configuration.');
      return binding;
    };
    store = new Store(join(dataDir, 'homelab.sqlite')); const reservations = platformStore.list('workflowSlots').filter(slot => slot.attemptId);
    const resume = [];
    store.recover(record => {
      if (reservations.some(slot => slot.runId === record.id) || record.checkoutPath || record.workflowRunId || store.successor(record.id)) return false;
      resume.unshift(record.id);
      return true;
    });
    const capabilities = { codexAvailable: await available('codex'), githubAvailable: await available('gh') };
    capabilities.developerModels = !demo && capabilities.codexAvailable ? await developerModels(options.codexCatalog) : [];
    const limitations = [
      'This local WorkChoir runtime persists records, defaults to one model worker and requires manual reconciliation after interruption.',
      'Preparation is isolated. Accepted Development work has separate local application and GitHub release commands. Release can commit, open a PR and conditionally merge the exact approved commit without bypassing GitHub requirements.',
      'PR observation runs while this local server is running, for 24 hours per authorization or resume. Missing CI, unreadable rules and unsupported policies prevent automatic merge. Existing branch workflows may deploy after merge.',
      'Live execution needs an authenticated supported Codex CLI. Command networking, app connectors, browser/computer tools, plugins and hooks are disabled for the worker. Model requests still use the CLI account.',
      'Live runs have a 10-minute timeout; a hard monetary cap is not available through this CLI adapter. Independent application tests may still be required.',
      'After abrupt server termination an agent may remain running. Inspect and stop orphaned processes before starting new live work. Interrupted work is never automatically resumed.'
    ];
    const sessionToken = randomBytes(32).toString('hex');
    const issueCache = new Map();
    const rateLimit = new Map();
    const capacity = new ExecutionCapacity(platformStore, { bindingFor: projectFor });
    const repositoryServices = new DevelopmentSources({
      git: options.releaseAdapters?.git ?? new GitReleaseAdapter(), github: options.releaseAdapters?.github ?? new GitHubReleaseAdapter(),
    });
    domainAPI = new DomainAPI({ store: platformStore, capacity, domains, dataDir, runtimeConfig: options.runtimeConfig, runtime: options.agentRuntime });
    const tickets = new TicketService({ store: platformStore, domains, adapter: options.ticketAdapter });
    const services = { store: platformStore, domains, cases: store, workflows: domainAPI.workflows,
      fetchTicket: (domainId, ticket) => tickets.read(domainId, ticket), dataDir };
    const planning = new Planning({ ...services, backlogConnections: connections.backlog, backlogAdapters: options.backlogAdapters });
    const history = new ReviewHistory(platformStore, actor => actor === 'local-owner' ? 'owner' : null);
    const organization = new Organization(platformStore, planning.backlog);
    const teamTools = new TeamTools({ store: platformStore, domains, domainAPI, tools: connections.tools, fetch: options.toolFetch });
    const checks = new OutcomeChecks({ ...services, teamTools, planning, options: options.outcomeChecks ?? { targets: connections.outcomeTargets ?? [] } });
    planning.checks = checks;
    const persistent = new PersistentWork({ ...services, planning });
    domainAPI.workflows.persistent = persistent;
    const guide = new Guide({ ...services, planning, capture: options.guideCapture ?? captureSources });
    planning.guide = guide;
    const model = options.documentationModel ?? documentationModel({ ...services, capacity, runtime: domainAPI.runtime });
    const documentation = new Documentation({ ...services, planning, guide, model });
    const conversations = new Conversations({ ...services, teamTools, documentation, model, workflowEngine, capacity });
    function answerWaitingQuestions() {
      if (closing || !conversations.queue.size) return;
      try { conversations.drain(); }
      catch { console.error('Conversation queue check failed. Check the local journal.'); }
    }
    const managedDomains = () => domains.list().filter(d => d.documentation && (d.enabled || d.guideEnabled));
    const discoveries = new Map();
    function discover(id) {
      if (!domains.get(id).documentation) return;
      if (!discoveries.has(id)) discoveries.set(id, guide.discover(id).finally(() => discoveries.delete(id)));
      return discoveries.get(id);
    }
    async function discoverAll() {
      for (const domain of managedDomains()) {
        if (closing) break;
        try { await discover(domain.id); }
        catch { console.error('Guide discovery deferred for %s. Check its source bindings.', domain.id); }
      }
    }
    let writing;
    function maintain() {
      if (closing || writing) return;
      writing = (async () => {
        for (const domain of managedDomains()) {
          if (closing) break;
          answerWaitingQuestions();
          if (executor?.queue.some(id => store.get(id).projectId === domain.id) || capacity.conflict({ domainId: domain.id })) continue;
          if (domain.documentation.model === 'codex' && !options.documentationModel &&
            !platformStore.list('agents').some(a => a.domainId === domain.id && a.guideOnly && a.state === 'active')) continue;
          try { await documentation.maintain(domain.id); }
          catch { console.error('Guide generation deferred for %s. Check its sources and Agent.', domain.id); }
        }
      })().finally(() => { writing = null; });
    }
    domainAPI.workflows.onReview = run => planning.collect(run);
    const temporalAddress = options.temporal?.address;
    if (temporalAddress) {
      const report = diagnostic => {
        Object.assign(workflowEngine, { state: 'action_required', code: diagnostic.code, correlationId: diagnostic.correlationId, reason: diagnostic.cause + ' ' + diagnostic.recovery });
      };
      try {
        const createTemporalRuntime = options.temporal?.createRuntime ?? (await import('./lib/temporal/worker.mjs')).createTemporalRuntime;
        temporal = await createTemporalRuntime({ service: domainAPI.workflows, runtime: domainAPI.runtime, dataDir, sourceCapture: captureSources, codePrepare: createCodePreparer({ store, domains, dataDir, sources: repositoryServices, runtime: domainAPI.runtime }), address: temporalAddress, namespace: options.temporal?.namespace ?? 'workchoir' });
        let workerStopped = false, flushing = false;
        const markWorkerStopped = error => {
          if (closing) return;
          workerStopped = true;
          report(recordDiagnostic(platformStore, 'temporal.worker', error));
        };
        temporal.start().then(markWorkerStopped, markWorkerStopped);
        const flush = async () => {
          if (flushing || closing) return;
          flushing = true;
          try {
            await temporal.engine.flush();
            if (!workerStopped) {
              try { persistent.observe(); }
              catch { console.error('Goal evidence inspection deferred. Timed checks remain scheduled.'); }
            }
            if (workerStopped || closing) return;
            delete workflowEngine.code;
            delete workflowEngine.correlationId;
            workflowEngine.state = 'ready';
            workflowEngine.reason = 'Durable coordinator connected; schedules and waits are persisted by Temporal.';
          } catch (error) {
            if (closing) return;
            const diagnostic = error instanceof DispatchFailure ? error.diagnostic : recordDiagnostic(platformStore, 'temporal.flush', error);
            if (!workerStopped) report(diagnostic);
          } finally { flushing = false; }
        };
        await flush(); relayTimer = setInterval(flush, 1000); relayTimer.unref();
      } catch (error) { report(recordDiagnostic(platformStore, 'temporal.startup', error)); }
    }
    executor = new Executor({ store, dataDir, projectFor, capacity });
    editorial = new EditorialService({ journal: platformStore, cases: store, workflows: domainAPI.workflows,
      domains, executor, planning, readArticle: options.readArticle });
    releases = new ReleaseManager({ store, dataDir, projectFor, git: repositoryServices.adapter, github: repositoryServices.github,
      verifyEvidence: async record => {
        await executor.verifyAttachments(record);
        const evidence = await inspectEvidence(record.checkoutPath, record.baseCommit, [], '', record.reviewGitPath, undefined, record.contextBundle?.digest);
        if (evidence.digest !== record.evidence.digest || evidence.checks.some(check => check.independent && check.status === 'fail')) throw new AppError(409, 'evidence_changed', 'The approved files changed. Prepare and review a new result before release.');
      } });
    executor.sources = repositoryServices;
    executor.developerModels = capabilities.developerModels;
    const delivery = new Delivery(executor, capabilities.codexAvailable);
    delivery.checks = checks;
    const development = new DevelopmentSquads({ platform: platformStore, store, domains, workflows: domainAPI.workflows, delivery, executor });
    executor.canRequestDesign = c => c.workflowId === 'development' && c.context === 'project-work' && !c.workflowRunId &&
      !c.article && !c.preparationMode?.includes('reapply') && (c.designSource?.rounds ?? 0) < 2 &&
      development.teams().some(team => team.domainId === c.projectId && team.repositoryBindingId === c.repositoryBindingId);
    await releases.recover();
    // Attach the owner's replies from the board to the record they are about.
    const withReplies = (kind, records) => {
      const notes = cookout.notes();
      for (const record of records) {
        const boardReplies = notes(kind + ':' + record.id, () => ownerItem(kind, record));
        if (boardReplies) record.boardReplies = boardReplies;
      }
    };
    const cookout = new CookoutBoard({ store: platformStore, domains, config: connections.boards, dataDir, fetch: options.boardFetch,
      waiting: () => {
        const agents = new Map(platformStore.list('agents').map(agent => [agent.id, agent.name]));
        const { cases, workflowRuns } = activityIndex({ workflowRuns: platformStore.list('workflowRuns'),
          cases: store.list().map(item => safeCase(item, store, capacity, true)) }, platformStore);
        return [...cases.map(item => ownerItem('case', item)), ...workflowRuns.map(run => ownerItem('run', run, id => agents.get(id)))].filter(Boolean);
      } });
    const bootstrap = compact => {
      const index = workspace(compact);
      withReplies('case', index.cases);
      withReplies('run', index.workflowRuns);
      return index;
    };
    const workspace = compact => {
      const snapshot = activityIndex({ ...domainAPI.snapshot(), ...checks.snapshot(), workTypes, workflowEngine,
      agentSkills: [...library, ...platformStore.list('skills')].map(({ id, name, agentId, domainId }) => ({ id, name, agentId, domainId })),
      developmentSquads: development.teams(), designRoutes: platformStore.list('designRoutes'), designRequests: platformStore.list('designRequests'), projects: domains.list().map(safeDomain),
      domains: domains.list().map(safeDomain), squads: platformStore.list('squads'), workflows, productExamples,
      cases: store.list().map(item => safeCase(item, store, capacity, compact)), mode: demo ? 'demo' : 'private',
      capabilities, limitations, contextLimits, workers: { ...capacity.snapshot(), queuedQuestions: conversations.waiting() } }, platformStore, compact);
      snapshot.requests = requestIndex(snapshot, { store: platformStore, planning, conversations });
      return snapshot;
    };
    const readIndex = workspaceIndex(store, platformStore, workflowEngine, () => {
      const index = bootstrap(true);
      for (const run of index.workflowRuns) {
        if (run.status === 'queued') run.queue = domainAPI.workflows.queueInfo(run);
      }
      return index;
    });
    let activePort;
    function verifyRequest(request, authenticated) {
      const allowedHosts = [`127.0.0.1:${activePort}`, `localhost:${activePort}`];
      if (!allowedHosts.includes(request.headers.host)) throw new AppError(403, 'host_denied', 'Use the local server address.');
      const origin = request.headers.origin;
      if (origin && !allowedHosts.some(host => origin === `http://${host}`)) throw new AppError(403, 'origin_denied', 'Cross-origin requests are not allowed.');
      if (request.headers['sec-fetch-site'] === 'cross-site') throw new AppError(403, 'origin_denied', 'Cross-site requests are not allowed.');
      if (authenticated) {
        const supplied = request.headers.authorization?.replace(/^Bearer /, '') ?? '';
        const suppliedBytes = Buffer.from(supplied);
        const expectedBytes = Buffer.from(sessionToken);
        if (suppliedBytes.length !== expectedBytes.length || !timingSafeEqual(suppliedBytes, expectedBytes)) throw new AppError(401, 'unauthorized', 'Reload the local application to establish a session.');
      }
    }
    server = http.createServer(async (request, response) => {
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'no-referrer');
      response.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
      try {
        verifyRequest(request, false);
        const url = new URL(request.url, `http://${request.headers.host}`); const pathname = url.pathname;
        if (request.method === 'GET' && assets.has(pathname)) {
          const { path, type } = assets.get(pathname);
          const content = await readFile(path);
          response.writeHead(200, { 'Content-Type': type, 'Cache-Control': 'no-store' });
          response.end(content);
          return;
        }
        if (request.method === 'GET' && pathname === '/api/session') { json(response, 200, { token: sessionToken }); return; }
        if (!pathname.startsWith('/api/')) throw new AppError(404, 'not_found', 'Route not found.');
        verifyRequest(request, true);
        const activity = pathname.match(/^\/api\/activity\/(run|case)\/([^/]+)\/(archive|restore)$/);
        if (request.method === 'POST' && activity) {
          const [, kind, rawId, action] = activity;
          const archive = fileActivity(store, platformStore, kind, decodeURIComponent(rawId), action, await body(request));
          json(response, 200, { archive });
          return;
        }
        if (await handleHistory(request, pathname, { body, json, response, history, domains, bootstrap })) return;
        if (await checks.handle(request, pathname, { body, json, response })) return;
        if (await handleSetup(request, pathname, { body, json, response, domainAPI, dataDir, demo, teamTools, workflowEngine, capacity, cases: store, reconnect: options.reconnectWorkspaces })) return;
        if (await handleStarterTeams(request, pathname, { body, json, response, domainAPI })) return;
        if (pathname === '/api/team') {
          if (request.method === 'GET') return json(response, 200, teamTools.view());
          if (request.method === 'POST') return json(response, 200, await teamTools.command(await body(request), request.headers['idempotency-key']));
        }
        if (pathname === '/api/board') {
          if (request.method === 'GET') return json(response, 200, cookout.view());
          if (request.method === 'POST') return json(response, 200, await cookout.command(await body(request)));
        }
        if (pathname === '/api/organization') {
          if (request.method === 'GET') return json(response, 200, organization.view());
          if (request.method === 'POST') return json(response, 200, organization.setDefault(await body(request)));
        }
        if (request.method === 'POST' && pathname === '/api/capacity/check-guide') {
          const { caseId, revision, slotId } = await body(request);
          const queued = typeof caseId === 'string' && store.get(caseId);
          if (!Number.isInteger(revision) || (caseId === undefined ? !['global', 'parallel'].includes(slotId)
            : queued?.status !== 'queued' || capacity.queueInfo(queued).slotId !== (slotId ?? 'global'))) {
            throw new AppError(409, 'queue_changed', 'The queue changed. Refresh before checking this worker.');
          }
          if (!await capacity.checkGuide(domainAPI.runtime, revision, slotId)) {
            throw new AppError(409, 'worker_unconfirmed', 'Docker could not confirm worker shutdown. Check the local Docker connection and worker status. The queue is still paused.');
          }
          json(response, 200, { released: true }); return;
        }
        if (request.method === 'POST' && pathname === '/api/capacity/release') {
          const input = await body(request);
          const receipt = platformStore.command(request.headers['idempotency-key'], { operation: 'capacity.release', input }, () => capacity.releaseWorker(input ?? {}));
          const { runId, processCheck } = receipt.result;
          if (!receipt.duplicate && store.list().some(record => record.id === runId)) store.recordEvent(runId, 'You released the worker. ' +
            (processCheck === 'gone' ? 'WorkChoir confirmed that its process group had ended.' : 'WorkChoir had no process record to check.'));
          executor.drain();
          json(response, 200, { released: true, processCheck }); return;
        }
        const workspace = pathname.match(/^\/api\/domains\/([a-z0-9-]+)\/(planning|guide|tickets|documentation|conversations)(?:\/([a-z-]+))?$/);
        if (workspace) {
          const [, domainId, area, action] = workspace;
          domains.get(domainId);
          const service = { planning, guide, tickets, documentation, conversations }[area];
          if (!action && request.method === 'GET') {
            json(response, 200, await service.snapshot(domainId)); return;
          }
          if (action && request.method === 'POST') {
            const key = request.headers['idempotency-key'];
            if (!key || !/^[\w.:-]{8,120}$/.test(key)) throw new AppError(400, 'invalid_idempotency_key', 'Provide a unique command key.');
            const input = await body(request, area === 'guide' && ['add', 'replace'].includes(action) ? intakeBodyLimit : 160_000);
            if (input.domainId !== undefined && input.domainId !== domainId) throw new AppError(400, 'domain_conflict', 'Choose one Domain for this action.');
            if (area === 'documentation' && action === 'generate') await discover(domainId);
            const result = await service.execute(domainId, action, input, key);
            json(response, 200, result); return;
          }
          throw new AppError(404, 'not_found', 'Route not found.');
        }
        if (request.method === 'GET' && pathname === '/api/trace') {
          if (url.searchParams.size !== 1) throw new AppError(400, 'trace_query', 'Supply one run, case or PR identifier.');
          json(response, 200, readTrace(Object.fromEntries(url.searchParams), dataDir)); return;
        }
        if (request.method === 'GET' && pathname === '/api/diagnostics') {
          json(response, 200, { workflowEngine, diagnostics: listDiagnostics(platformStore) }); return;
        }
        const artifactMatch = pathname.match(/^\/api\/workflow-artifacts\/([^/]+)$/);
        if (request.method === 'GET' && artifactMatch) {
          const artifact = platformStore.get('workflowArtifacts', decodeURIComponent(artifactMatch[1]));
          domains.get(artifact.domainId);
          const bytes = await readFile(artifact.path);
          if (bytes.length !== artifact.size || digest(bytes) !== artifact.sha256) throw new AppError(409, 'artifact_changed', 'The artifact no longer matches the recorded handoff.');
          const name = encodeURIComponent(artifact.name.split('/').at(-1)).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
          response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bytes.length, 'Content-Disposition': `attachment; filename="workflow-artifact"; filename*=UTF-8''${name}`, 'Cache-Control': 'no-store' }); response.end(bytes); return;
        }
        if (request.method === 'GET' && pathname === '/api/domains') { json(response, 200, { domains: domains.list().map(safeDomain) }); return; }
        if (request.method === 'POST' && pathname === '/api/domains') {
          const input = await body(request);
          const receipt = platformStore.command(`domain:${request.headers['idempotency-key'] ?? ''}`, input, () => domains.create(input));
          json(response, receipt.duplicate ? 200 : 201, { domain: safeDomain(domains.get(receipt.result.id)), duplicate: receipt.duplicate }); return;
        }
        const squadMatch = pathname.match(/^\/api\/domains\/([a-z0-9-]+)\/squads$/);
        if (request.method === 'POST' && squadMatch) {
          const input = await body(request);
          const receipt = platformStore.command(`squad:${request.headers['idempotency-key'] ?? ''}`, { ...input, domainId: squadMatch[1] }, () => domains.addSquad(squadMatch[1], input));
          json(response, receipt.duplicate ? 200 : 201, { squad: receipt.result, duplicate: receipt.duplicate }); return;
        }
        if (request.method === 'POST' && pathname === '/api/development/preflight') {
          const input = await body(request);
          const project = input.caseId
            ? projectFor(store.get(input.caseId).projectId, store.get(input.caseId))
            : domains.repository(input.domainId, input.repositoryBindingId);
          json(response, 200, await executor.sources.inspect(project)); return;
        }
        const team = pathname.match(/^\/api\/domains\/([a-z0-9-]+)\/development-squad$/);
        if (request.method === 'POST' && team) {
          json(response, 200, { squad: development.configure(team[1], await body(request)) }); return;
        }
        const designReview = pathname.match(/^\/api\/workflow-runs\/([^/]+)\/(review|development)$/);
        if (request.method === 'POST' && designReview) {
          const result = development.review(decodeURIComponent(designReview[1]), await body(request), designReview[2] === 'development');
          if (result.route?.status === 'pending') result.route = await development.dispatch(result.run.id);
          json(response, 200, result); return;
        }
        const requestDesign = pathname.match(/^\/api\/cases\/([a-f0-9-]+)\/request-design$/);
        if (request.method === 'POST' && requestDesign) {
          const input = await body(request);
          const c = store.get(requestDesign[1]);
          if (c.revision !== input.expectedRevision) throw new AppError(409, 'revision_conflict', 'Refresh the Developer Case.');
          json(response, 200, { request: development.requestDesign(c) }); return;
        }
        const article = pathname.match(/^\/api\/workflow-runs\/([^/]+)\/article$/);
        if (request.method === 'POST' && article) {
          if (!capabilities.codexAvailable) throw new AppError(422, 'executor_unavailable', 'The Developer requires a configured coding CLI.');
          const result = await editorial.assign(decodeURIComponent(article[1]), await body(request));
          json(response, result.duplicate ? 200 : 202, { case: safeCase(store.get(result.record.id), store, capacity), duplicate: result.duplicate }); return;
        }
        const publication = pathname.match(/^\/api\/cases\/([a-f0-9-]+)\/publication$/);
        if (request.method === 'POST' && publication) {
          await body(request);
          json(response, 200, { publication: await editorial.check(publication[1]) }); return;
        }
        if (await domainAPI.handle(request, pathname, { body, json, response })) return;
        const ongoing = pathname.match(/^\/api\/domains\/([a-z0-9-]+)\/persistent(?:\/([a-z-]+))?$/);
        if (ongoing) {
          const [, domainId, action] = ongoing;
          if (!action && request.method === 'GET') { json(response, 200, persistent.snapshot(domainId)); return; }
          if (action && request.method === 'POST') {
            const receipt = persistent.command(domainId, action, await body(request), request.headers['idempotency-key']);
            json(response, 200, receipt); return;
          }
        }
        const thread = pathname.match(/^\/api\/threads\/([a-zA-Z0-9-]+)$/);
        if (request.method === 'GET' && thread) {
          json(response, 200, workThread(store, platformStore, thread[1], url.searchParams.get('before'))); return;
        }
        if (request.method === 'GET' && pathname === '/api/bootstrap') {
          const cursor = request.headers['x-workchoir-index'];
          json(response, 200, cursor ? readIndex(cursor) : bootstrap(false)); return;
        }
        if (request.method === 'POST' && pathname === '/api/capacity') {
          const input = await body(request);
          const receipt = platformStore.command(request.headers['idempotency-key'], { operation: 'capacity', input }, () => input?.action === 'stop' ? capacity.stop(input) : capacity.configure(input));
          if (input?.action === 'stop') capacity.signalStop();
          executor.drain();
          json(response, 200, receipt); return;
        }
        if (request.method === 'GET' && pathname === '/api/cases') {
          const cases = store.list().map(item => safeCase(item, store, capacity));
          activityIndex({ cases, workflowRuns: [] }, platformStore);
          json(response, 200, { cases }); return;
        }
        const issueMatch = pathname.match(/^\/api\/(?:projects|domains)\/([a-z0-9-]+)\/issues$/);
        if (request.method === 'GET' && issueMatch) {
          const project = domains.repository(issueMatch[1], url.searchParams.get('repositoryBindingId') || undefined, { legacy: pathname.startsWith('/api/projects/') });
          if (Date.now() - (rateLimit.get(project.id) ?? 0) < 2000) throw new AppError(429, 'rate_limited', 'Wait a moment before refreshing issues.');
          rateLimit.set(project.id, Date.now());
          const issues = await githubIssues(project); issueCache.set(`${project.id}:${project.repositoryBindingId}`, issues);
          json(response, 200, { issues, limit: 50, truncated: issues.length === 50 }); return;
        }
        if (request.method === 'POST' && pathname === '/api/cases') {
          const input = await body(request, intakeBodyLimit);
          if (input.domainId && input.projectId && input.domainId !== input.projectId) throw new AppError(400, 'domain_conflict', 'Choose one Domain for this work.');
          const project = domains.repository(input.domainId ?? input.projectId, input.repositoryBindingId, { legacy: !input.domainId });
          if (!project.enabled) throw new AppError(422, 'project_disabled', project.disabledReason || 'This project is disabled in local configuration.');
          if (!workflows.some(workflow => workflow.id === input.workflowId)) throw new AppError(400, 'workflow_invalid', 'Choose an installed project workflow.');
          if (project.mode !== 'demo' && input.workflowId !== 'development') throw new AppError(422, 'role_runtime_required', 'Create a Domain Agent and workflow for this role. The legacy coding executor cannot enforce its filesystem and capability boundaries.');
          if (project.executor === 'codex' && !capabilities.codexAvailable) throw new AppError(422, 'executor_unavailable', 'Codex is not installed or reachable from this server.');
          let issue = null;
          if (input.issue) {
            const cached = issueCache.get(`${project.id}:${project.repositoryBindingId}`) ?? (project.mode === 'demo' ? demoIssues(project) : []);
            issue = cached.find(item => item.number === input.issue.number);
            if (!issue) throw new AppError(409, 'issue_not_loaded', 'Load the project issue list before starting work from an issue.');
          }
          const attachments = normalizeAttachments(input.attachments);
          const selection = developerSelection(input, input.workflowId === 'development' && project.executor === 'codex' ? executor.developerModels : []);
          const admitted = { ...conversationLink(conversations, project.id, input.conversation), ...selection, ...phased(project, input), ...(input.workflowId === 'development' && outcome(input)), projectId: project.id, ...(input.domainId ? { domainId: project.id, repositoryBindingId: project.repositoryBindingId, bindingDigest: project.bindingDigest } : {}), workflowId: input.workflowId, title: requireText(input.title, 'Title', 250), objective: requireText(input.objective, 'Objective', 8000), issue, executor: project.executor, context: 'project-work', policy: 'prepare-only-v1', ...(attachments.bundle ? { contextBundle: attachments.bundle } : {}) };
          const result = store.create(admitted, request.headers['idempotency-key'], () => {
            if (store.list().filter(record => ['queued', 'preparing', 'running', 'validating'].includes(record.status)).length >= 10) throw new AppError(429, 'queue_full', 'The local queue is full. Finish or cancel existing work.');
            store.saveContextFiles(attachments.files);
          });
          if (!result.duplicate) executor.enqueue(result.record.id);
          json(response, result.duplicate ? 200 : 202, { case: safeCase(store.get(result.record.id), store, capacity), duplicate: result.duplicate }); return;
        }
        const contextMatch = pathname.match(/^\/api\/cases\/([a-f0-9-]+)\/context\/(\d{1,3})$/);
        if (request.method === 'GET' && contextMatch) {
          const record = store.get(contextMatch[1]);
          if (!record.contextBundle) throw new AppError(404, 'attachment_not_found', 'This work has no attached context.');
          const { file, content } = readAttachment(store, record.contextBundle, Number(contextMatch[2]));
          const name = file.path.split('/').at(-1);
          const encoded = encodeURIComponent(name).replace(/['()*]/g, character => `%${character.charCodeAt(0).toString(16).toUpperCase()}`);
          response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': content.length, 'Content-Disposition': `attachment; filename="context-file"; filename*=UTF-8''${encoded}`, 'Cache-Control': 'no-store' });
          response.end(content); return;
        }
        const deliveryMatch = pathname.match(/^\/api\/cases\/([a-f0-9-]+)\/(plan|delivery)$/);
        if (request.method === 'POST' && deliveryMatch) {
          const [, id, action] = deliveryMatch;
          const input = await body(request);
          const record = action === 'plan' ? await delivery.startFrom(id, input) : await delivery.decide(id, input);
          json(response, 202, { case: safeCase(store.get(record.id), store, capacity) }); return;
        }
        const recovery = pathname.match(/^\/api\/cases\/([a-f0-9-]+)\/continue$/);
        if (request.method === 'POST' && recovery) {
          const result = await recoverCase({ executor, releases, editorial, id: recovery[1], input: await body(request), codexAvailable: capabilities.codexAvailable });
          json(response, result.duplicate ? 200 : 202, { case: safeCase(store.get(result.record.id), store, capacity), duplicate: result.duplicate }); return;
        }
        const releaseMatch = pathname.match(/^\/api\/cases\/([a-f0-9-]+)\/release(?:\/(observe|pause|resume|inspect|sync|check-retry|retry))?$/);
        if (request.method === 'POST' && releaseMatch) {
          const [, id, action] = releaseMatch; const input = await body(request);
          if (action !== 'pause') store.assertCurrent(id);
          if (!Number.isInteger(input.expectedRevision)) throw new AppError(400, 'revision_required', 'The current revision is required.');
          if (action === 'check-retry') {
            json(response, 200, { inspection: await releases.checkRetry(id, input) }); return;
          }
          if (action === 'retry') {
            const record = await releases.retry(id, input);
            json(response, 202, { case: safeCase(record, store, capacity) }); return;
          }
          if (action === 'inspect' || action === 'sync') {
            const record = store.get(id);
            if (record.revision !== input.expectedRevision || record.release?.state !== 'merged') {
              throw new AppError(409, 'merge_required', 'Refresh the case and confirm the pull request has merged.');
            }
            const options = { record, project: releases.authority(record), store, input, git: releases.git };
            if (action === 'inspect') json(response, 200, { inspection: await inspectReconciliation(options) });
            else json(response, 200, { case: safeCase(await synchronizeRepository(options), store, capacity) });
            return;
          }
          const record = !action ? await releases.start(id, input) : action === 'observe' ? await releases.observe(id, input.expectedRevision) : action === 'pause' ? releases.pause(id, input.expectedRevision) : releases.resume(id, input.expectedRevision);
          json(response, !action ? 202 : 200, { case: safeCase(record, store, capacity) }); return;
        }
        const match = pathname.match(/^\/api\/cases\/([a-f0-9-]+)(?:\/(review|recheck|cancel|patch|apply))?$/);
        if (match) {
          const [, id, action] = match;
          if (request.method === 'GET' && !action) {
            const detail = caseDetail(id, store, capacity);
            withReplies('case', [detail]);
            activityIndex({ cases: [detail], workflowRuns: [] }, platformStore);
            json(response, 200, detail);
            return;
          }
          if (request.method === 'GET' && action === 'patch') {
            const record = store.get(id);
            if (!record.evidence) throw new AppError(409, 'no_evidence', 'No review snapshot is available.');
            response.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8', 'Content-Disposition': `attachment; filename="${id}.patch"`, 'Cache-Control': 'no-store' }); response.end(record.evidence.diff); return;
          }
          if (request.method === 'POST' && ['review', 'recheck', 'cancel', 'apply'].includes(action)) {
            const input = await body(request);
            if (!Number.isInteger(input.expectedRevision)) throw new AppError(400, 'revision_required', 'The current revision is required.');
            const record = action === 'cancel' ? executor.cancel(id, input.expectedRevision) : await executor[action](id, input);
            json(response, 200, { case: safeCase(record, store, capacity) }); return;
          }
        }
        throw new AppError(404, 'not_found', 'Route not found.');
      } catch (error) {
        if (error.code === 'body_too_large' && !response.headersSent) {
          response.setHeader('Connection', 'close');
          request.resume();
          // Closing while a finite client is writing can turn the 413 into
          // EPIPE. Discard its tail without buffering or waiting indefinitely.
          if (request.headers['content-length'] && !request.complete) {
            try { await finished(request, { cleanup: true, signal: AbortSignal.timeout(2000) }); }
            catch { /* Deadline or client disconnect. Finish the refusal now. */ }
          }
        }
        if (!response.headersSent) json(response, error.status ?? 500, { error: { code: error.code ?? 'internal_error', message: error.status ? error.message : 'The local server could not complete this request.' } });
        else response.end();
      }
    });
    await new Promise((resolveListen, reject) => { server.once('error', reject); server.listen(options.port ?? 0, '127.0.0.1', resolveListen); });
    activePort = server.address().port;
    releases.startLoop();
    editorial.start();
    await discoverAll();
    await capacity.checkWorkers(domainAPI.runtime);
    conversations.recover();
    const conversationTimer = setInterval(answerWaitingQuestions, 1500);
    conversationTimer.unref();
    maintain();
    guideTimer = setInterval(() => {
      if (closing || checkingGuide) return;
      checkingGuide = discoverAll().then(async () => {
        await capacity.checkWorkers(domainAPI.runtime);
        await guide.tick();
      }).then(maintain).catch(() => {
        console.error('Guide refresh interrupted. Inspect source status and retry the refresh.');
      }).finally(() => { checkingGuide = null; });
    }, 30_000);
    guideTimer.unref();
    for (const id of resume) executor.enqueue(id);
    const routeDesigns = () => {
      try { development.tick(); } catch { console.error('Development Squad routing deferred. Check the workflow and Case status.'); }
    };
    routeDesigns();
    const deliveryTimer = setInterval(() => { delivery.advance(); routeDesigns(); }, 3000);
    deliveryTimer.unref();
    const scanDue = () => {
      if (!closing) planning.backlog.tick().catch(() => console.error('Backlog refresh deferred. Check the source status in each Domain.'));
    };
    const syncTimer = setInterval(scanDue, 60_000);
    syncTimer.unref();
    scanDue();
    const checkBoard = () => { cookout.check().catch(() => console.error('Board check deferred. Inspect the local journal.')); };
    const boardTimer = setInterval(checkBoard, 60_000);
    boardTimer.unref();
    checkBoard();
    return { server, store, platformStore, domains, domainAPI, persistent, capacity, executor, releases, planning, guide, documentation, dataDir, url: `http://127.0.0.1:${activePort}`, close: async () => {
      if (closing) return; closing = true;
      clearInterval(syncTimer);
      clearInterval(boardTimer);
      clearInterval(conversationTimer);
      clearInterval(deliveryTimer); clearInterval(guideTimer); clearInterval(relayTimer); await Promise.all([planning.backlog.close(), cookout.close(), temporal?.close(), editorial.close(), checkingGuide, writing, ...development.active.values()]);
      await Promise.all([executor.stop(), releases.stop()]); await new Promise(resolveClose => server.close(resolveClose));
      await Promise.allSettled([...conversations.pending.values()]);
      store.close(); platformStore.close(); await unlink(lockPath).catch(() => {});
    } };
  } catch (error) { clearInterval(relayTimer); await temporal?.close(); await executor?.stop(); await releases?.stop(); server?.close(); store?.close(); platformStore?.close(); await unlink(lockPath).catch(() => {}); throw error; }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await createWorkChoir({
      port: Number(process.env.WORKCHOIR_PORT ?? 4319),
      dataDir: process.env.WORKCHOIR_DATA_DIR,
      configPath: process.env.WORKCHOIR_CONFIG,
      temporal: { address: process.env.WORKCHOIR_TEMPORAL_ADDRESS, namespace: process.env.WORKCHOIR_TEMPORAL_NAMESPACE }
    });
    console.log(`WorkChoir API listening on ${app.url}/api/ (loopback only).`);
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close().then(() => process.exit(0)); });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
