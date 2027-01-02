import test from 'node:test';
import assert from 'node:assert/strict';
import { Store } from '../lib/store.mjs';
import { createHomeLab } from '../examples/home-lab/server.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { ExecutionCapacity } from '../lib/execution-capacity.mjs';
import { WorkflowService } from '../lib/domain-workflows.mjs';
import { Planning } from '../lib/planning.mjs';
import { guidance, PersistentWork } from '../lib/persistence.mjs';
import { summary, workThread, workspaceIndex, activityIndex, fileActivity } from '../lib/work-threads.mjs';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createWorkflowActivities, TemporalWorkflowEngine } from '../lib/workflow-engine.mjs';

const day = 86400000;
function setup(t) {
  const cases = new Store(':memory:'), store = new PlatformStore(':memory:');
  t.after(() => { cases.close(); store.close(); });
  const domains = { get: id => store.get('domains', id) };
  for (const id of ['one','two','three']) store.create('domains', { name:id }, id);
  const capacity = new ExecutionCapacity(store, { bindingFor: id => ({ githubRepository: id === 'three' ? 'Example/One' : 'example/' + id }) });
  const workflows = new WorkflowService({ store, capacity });
  const planning = new Planning({ store, cases, domains, workflows });
  let time = Date.now(), counter = 0;
  const persistent = new PersistentWork({ store, cases, domains, workflows, planning, now:() => time });
  workflows.persistent = persistent;
  const add = (input = {}) => cases.create({ projectId:'one', domainId:'one', workflowId:'development', objective:'Test', title:'Example', ...input }, 'example-' + ++counter).record;
  const send = (action, input, domain = 'one', key = 'command-' + ++counter) => persistent.command(domain, action, input, key).result;
  const goal = { title:'Increase returning readership', target:100, until:new Date(time+30*day).toISOString(), metric:'aggregate', source:'Owner report' };
  const flow = domainId => {
    const agent = store.create('agents', { domainId, name:'Research', state:'active', capabilities:['research.read', 'context.read', 'artifact.write'] });
    const draft = workflows.saveDraft({ domainId, name:'Cited topics', objective:'Research', steps:[
      { id:'research', name:'Research', agentId:agent.id, capabilities:['research.read', 'context.read', 'artifact.write'], outputContract:{ requiredFields:['summary','topics'] } },
      { id:'review', name:'Review', kind:'owner-review' }
    ] });
    workflows.activate(draft.id, { expectedRevision:draft.revision, previewDigest:workflows.preview(draft.id).digest });
    return store.get('workflows',draft.id);
  };
  return { cases, store, capacity, workflows, persistent, add, send, goal, flow, advance:ms => { time += ms; } };
}
const version = row => ({ id:row.id, expectedRevision:row.revision });
function configure(capacity, limit, providerLimit, paused=false) {
  return capacity.configure({ limit, providerLimit, paused, expectedRevision:capacity.policy().revision });
}

test('mixed admissions obey the provider, Domain and repository limits across both slots', t => {
  const { capacity, workflows, flow } = setup(t);
  const first = capacity.acquire({id:'local',projectId:'one'});
  const run = workflows.start(flow('two').id, {idempotencyKey:'test-claims'});
  assert.equal(workflows.claim(run.id).status, 'busy');
  configure(capacity,2,1);
  assert.equal(workflows.claim(run.id).status, 'busy');
  configure(capacity,2,2);
  assert.equal(capacity.acquire({id:'alias',projectId:'three'}), null);
  assert.equal(capacity.acquire({id:'guide',domainId:'one'}), null);
  const { attempt } = workflows.claim(run.id);
  assert.equal(workflows.claim(run.id).attempt.id, attempt.id);
  assert.equal(capacity.occupied().length,2);
  workflows.markExecuting(run.id,attempt.id);
  capacity.release(first,true);
  workflows.failAttempt(run.id, attempt.id, {executionStopped:true});
  assert.equal(capacity.snapshot().reservations[0].status,'reconciliation_required');
  assert.equal(capacity.acquire({id:'same',projectId:'one'}),null);
  const other = capacity.acquire({id:'second',projectId:'two'});
  assert.ok(other);
  configure(capacity,1,1);
  assert.equal(capacity.occupied().length,2);
  capacity.release(other);
  assert.equal(capacity.acquire({id:'later',projectId:'two'}),null);
});

test('two activity executions overlap, scoped lessons reach one brief and duplicate delivery stays idle', { timeout: 10000 }, async t => {
  const { capacity, workflows, store, send, add } = setup(t);
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-overlap-'));
  t.after(() => rm(dataDir, { recursive:true, force:true }));
  configure(capacity, 2, 2);
  const draft = send('propose', { caseId:add({ feedback:'private correction' }).id, text:'Verify the installed version.' });
  send('approve', version(draft));
  function launch(domainId) {
    const agent = store.create('agents', { domainId, roleTemplateId:'developer', name:'Writer', state:'active', capabilities:['context.read','artifact.write'] });
    const draft = workflows.saveDraft({ domainId, name:'Prepare a brief', objective:'Draft', steps:[
      { id:'prepare', agentId:agent.id, name:'Draft', capabilities:['context.read','artifact.write'], outputContract:{ requiredFields:['summary'] } },
      { id:'review', kind:'owner-review', name:'Review' }
    ] });
    workflows.activate(draft.id, { expectedRevision:draft.revision, previewDigest:workflows.preview(draft.id).digest });
    const run = workflows.start(draft.id, { idempotencyKey:'parallel-' + domainId });
    const claim = workflows.claim(run.id);
    return { runId:run.id, attemptId:claim.attempt.id };
  }
  const first = launch('one'), second = launch('two');
  const entered = Promise.withResolvers(), release = Promise.withResolvers(), briefs = [];
  const runtime = { async execute(agent, input) {
    const brief = JSON.parse(await readFile(join(input.contextPath,'context.json'),'utf8'));
    briefs.push([agent.domainId, brief]);
    if (briefs.length === 2) entered.resolve();
    await release.promise;
    await writeFile(join(input.outputPath, 'result.json'), JSON.stringify({ status:'completed', summary:'Prepared', artifacts:[] }));
    return { code:0, executionStopped:true };
  } };
  const activities = createWorkflowActivities({ service:workflows, runtime, dataDir });
  const a = activities.executeWorkflowStep(first), b = activities.executeWorkflowStep(second);
  try {
    await Promise.race([entered.promise, a, b]);
    assert.equal(briefs.length, 2);
    assert.equal(capacity.occupied().length, 2);
    const duplicate = await activities.executeWorkflowStep(first);
    assert.equal(duplicate.status, 'running');
    assert.equal(briefs.length, 2);
    assert.equal(capacity.occupied().length, 2);
    const byDomain = Object.fromEntries(briefs);
    assert.equal(byDomain.one.approvedGuidance[0].text, draft.text);
    assert.equal(byDomain.two.approvedGuidance, undefined);
    assert.doesNotMatch(JSON.stringify(briefs), /private correction/);
  } finally { release.resolve(); }
  for (const result of await Promise.all([a,b])) assert.equal(result.status, 'waiting_review', result.error);
  assert.equal(capacity.occupied().length, 0);
});

test('restart and stale completion keep reservations fenced and unknown scope blocks the pool', t => {
  const { store,capacity } = setup(t);
  configure(capacity,2,2);
  const a = capacity.acquire({id:'old',domainId:'one'}); capacity.release(a);
  const b = capacity.acquire({id:'new',domainId:'one'});
  assert.throws(()=>capacity.release(a), /no longer holds/);
  const c = capacity.acquire({id:'parallel',domainId:'two'});
  capacity.recordLaunch(b); capacity.recordLaunch(c);
  const recovered = new ExecutionCapacity(store);
  assert.equal(recovered.occupied().length, 2);
  assert.ok(recovered.occupied().every(s=>s.status==='reconciliation_required'));
  assert.equal(recovered.acquire({id:'third',domainId:'three'}),null);
  assert.notEqual(b.id,c.id);
  assert.throws(() => capacity.release(b), /no longer holds/);
  configure(recovered,2,2,true);
  assert.equal(recovered.conflict({domainId:'two'}).reason,'paused');
});

test('a restart frees a Case slot only with proof that no worker launched', t => {
  const { store, capacity } = setup(t);
  const unlaunched = capacity.acquire({ id:'case', domainId:'one' });
  const reopened = new ExecutionCapacity(store);
  assert.deepEqual(reopened.occupied(), []);
  // The earlier process lost its reservation and can no longer launch.
  assert.throws(() => capacity.recordLaunch(unlaunched), { code:'stale_attempt' });
  const older = reopened.acquire({ id:'older', domainId:'one' });
  // Reservations written by an earlier version have no launch record.
  store.put('workflowSlots', { ...older, launchedAt:undefined }, older.revision);
  const [held] = new ExecutionCapacity(store).occupied();
  assert.equal(held.status, 'reconciliation_required');
});

test('reopening a paused host restores only work that never held a reservation', async t => {
  const dataDir = await mkdtemp(join(tmpdir(), 'workchoir-reopen-'));
  t.after(() => rm(dataDir, { recursive:true, force:true }));
  const options = { dataDir, port:0, temporal:{ address:'' }, configPath:'' };
  const host = await createHomeLab(options);
  let waiting, claimed;
  try {
    configure(host.capacity, 2, 1, true);
    const input = { projectId:'fieldnotes', domainId:'fieldnotes', workflowId:'development', executor:'demo', title:'Example', objective:'Test' };
    waiting = host.store.create(input, 'never-dispatched').record;
    // Simulate process loss immediately after a claim, before Case status changes.
    configure(host.capacity, 2, 1);
    claimed = host.store.create(input, 'claimed-before-crash').record;
    assert.ok(host.capacity.acquire(claimed));
    configure(host.capacity, 2, 1, true);
  } finally { await host.close(); }
  const reopened = await createHomeLab(options);
  try {
    assert.equal(reopened.capacity.policy().paused, true);
    assert.equal(reopened.capacity.snapshot().effectiveLimit, 1);
    assert.equal(reopened.store.get(waiting.id).status, 'queued');
    assert.equal(reopened.store.get(claimed.id).status, 'interrupted');
    assert.deepEqual(reopened.capacity.occupied(), [], 'no worker had launched');
    assert.deepEqual(reopened.executor.queue, [waiting.id]);
    assert.equal(reopened.executor.active, null);
  } finally { await reopened.close(); }
});

test('stopping workers pauses admission, signals current attempts and fences late results', t => {
  const { capacity, workflows, flow, store } = setup(t);
  const run = workflows.start(flow('one').id, { idempotencyKey: 'stop-test' });
  const { attempt } = workflows.claim(run.id);
  const controller = new AbortController();
  const unwatch = capacity.watch(attempt.id, controller);
  const input = { expectedRevision: capacity.policy().revision, reservations: capacity.occupied() };
  assert.throws(() => capacity.stop({ ...input, reservations: [] }), /workers changed/);
  store.command('stop-once', input, () => capacity.stop(input));
  capacity.signalStop();
  assert.ok(controller.signal.aborted);
  assert.throws(() => workflows.markExecuting(run.id, attempt.id), /stopped/);
  assert.equal(capacity.occupied().length, 1);
  workflows.failAttempt(run.id, attempt.id, { executionStopped: true });
  assert.equal(capacity.occupied().length, 0);
  assert.equal(capacity.conflict({ domainId: 'two' }).reason, 'paused');
  unwatch();
  configure(capacity, 1, 1);
  const next = capacity.acquire({ id:'after-stop', domainId:'one' });
  assert.equal(next.stopRequestedAt, null);
  const newController = new AbortController();
  capacity.watch(next.attemptId, newController)();
  assert.equal(newController.signal.aborted, false);
});

test('archived activity persists across restarts without changing a run or its evidence', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'workchoir-archive-'));
  const filename = join(dir, 'platform.sqlite');
  const cases = new Store(':memory:');
  let platform = new PlatformStore(filename);
  t.after(async () => { cases.close(); platform.close(); await rm(dir, { recursive: true, force: true }); });
  const run = platform.create('workflowRuns', { domainId: 'site', status: 'accepted', results: [{ summary: 'Retained' }] }, 'run:one');
  const view = () => activityIndex({ cases: [], workflowRuns: platform.list('workflowRuns') }, platform);
  const index = workspaceIndex(cases, platform, {}, view);
  const before = index('start');
  const archive = (action, archiveRevision) => fileActivity(cases, platform, 'run', run.id, action,
    { expectedRevision: run.revision, archiveRevision });
  archive('archive', 0);
  assert.equal(index(before.cursor).workflowRuns[0].archive.archived, true);
  assert.deepEqual(platform.get('workflowRuns', run.id), run);
  platform.close();
  platform = new PlatformStore(filename);
  assert.deepEqual(view().workflowRuns[0].archive, { archived: true, revision: 1 });
  assert.throws(() => archive('restore', 0), { code: 'archive_changed' });
  assert.equal(archive('restore', 1).archived, false);
  assert.throws(() => archive('archive', 0), { code: 'archive_changed' });
  archive('archive', 2);
  platform.put('workflowRuns', { ...run, results: [{ summary: 'New evidence' }] }, run.revision);
  assert.equal(view().workflowRuns[0].archive.archived, false);
  assert.throws(() => archive('restore', 3), { code: 'activity_changed' });
  assert.equal(platform.listOutbox().length, 0);
});

test('archiving pending decisions leaves approvals and work unchanged and restores the same revision', t => {
  const { cases, store, add } = setup(t);
  const roundTrip = (kind, item) => {
    const read = () => kind === 'run' ? store.get('workflowRuns', item.id) : cases.get(item.id);
    const change = (action, archiveRevision) => fileActivity(cases, store, kind, item.id, action,
      { expectedRevision: item.revision, archiveRevision });
    assert.equal(change('archive', 0).archived, true);
    assert.deepEqual(read(), item);
    assert.equal(change('restore', 1).archived, false);
    assert.deepEqual(read(), item);
  };
  for (const status of ['waiting_review', 'waiting_answer']) {
    roundTrip('run', store.create('workflowRuns', { status, reviewDigest: 'awaiting-review' }));
  }
  for (const status of ['design_review', 'review_ready', 'waiting_answer', 'outcome_review', 'delivered']) {
    roundTrip('case', cases.update(add().id, { status, deliveryMode: 'phased', planDigest: 'original' }));
  }
  assert.equal(store.listOutbox().length, 0);
});

test('filing cannot hide active workers or unresolved release effects', t => {
  const { cases, store, add } = setup(t);
  const archive = (kind, item) => fileActivity(cases, store, kind, item.id, 'archive',
    { expectedRevision: item.revision, archiveRevision: 0 });
  for (const status of ['running', 'queued', 'reconciliation_required']) {
    const run = store.create('workflowRuns', { status });
    assert.throws(() => archive('run', run), { code: 'activity_changed' });
  }
  const blocked = store.create('workflowRuns', { status: 'blocked', attempts: [{ status: 'executing' }] });
  assert.throws(() => archive('run', blocked), { code: 'activity_changed' });
  assert.ok(archive('run', store.create('workflowRuns', { status: 'blocked' })).archived);
  for (const patch of [{ status: 'implementing' }, { status: 'queued' }, { status: 'running' },
    { status: 'accepted', release: { state: 'waiting_ci' } }, { status: 'accepted', application: { state: 'applying' } },
    { status: 'accepted', reconciliation: { state: 'reconciliation_required' } }]) {
    const item = cases.update(add().id, patch);
    assert.throws(() => archive('case', item), { code: 'activity_changed' });
  }
  const item = cases.update(add().id, { status: 'accepted', release: { state: 'merged' } });
  const view = () => activityIndex({ cases: cases.list().map(summary), workflowRuns: [] }, store);
  const index = workspaceIndex(cases, store, {}, view);
  const before = index('start');
  archive('case', item);
  const delta = index(before.cursor).changes;
  assert.equal(delta.length, 1);
  assert.equal(delta[0].archive.archived, true);
  assert.deepEqual(cases.get(item.id), item);
});

test('one thread preserves earlier merges and paginates without crossing Domains or copied briefs', t => {
  const { store,cases,add }=setup(t);
  const old=add({deliveryMode:'phased'}), first=add({deliveryPart:{parentId:old.id,index:0}});
  cases.update(first.id,{release:{state:'merged',pr:{number:4}}},'Merged');
  const current=add({recoveryOf:old.id,feedback:'New direction'});
  add({briefFrom:old.id}); add({domainId:'two',recoveryOf:first.id});
  for(let i=0;i<60;i++)cases.recordEvent(current.id,'Update '+i);
  const a=workThread(cases,store,first.id), b=workThread(cases,store,current.id,a.next);
  assert.equal(a.id,old.id);assert.equal(a.currentId,current.id);assert.equal(a.direction,'New direction');
  assert.equal(a.records.length,3); assert.equal(a.records[1].pr,4);
  assert.equal(a.events.length,50); assert.equal(b.events.length,14);
  assert.equal(new Set([...a.events,...b.events].map(e=>e.sequence)).size,64);
});

test('incremental index drops evidence bytes, supports cursor loss and returns only changed rows', t=>{
  const {cases,store,add}=setup(t);
  for(let i=0;i<35;i++)add();
  const read=workspaceIndex(cases,store,{},()=>({cases:cases.list().map(summary)}));
  const initial=read(); assert.ok(JSON.stringify(initial).length<100000);
  assert.equal(read(initial.cursor).unchanged,true);
  cases.update(initial.cases[0].id,{status:'review_ready',evidence:{diff:'secret patch',checks:[],files:['example.md']}});
  const delta=read(initial.cursor);
  assert.equal(delta.changes.length,1); assert.doesNotMatch(JSON.stringify(delta),/secret patch/);
  assert.equal(read('expired').cases.length,35);
});

test('a thousand archived Cases resnapshot after a lost cursor and idle refreshes stay bounded', t => {
  const { cases, store, add } = setup(t);
  for (let i=0; i<1000; i++) add();
  let snapshots = 0;
  const read = workspaceIndex(cases, store, {}, () => {
    snapshots++;
    return { cases: cases.list().map(summary) };
  });
  const first = read('start');
  assert.equal(first.cases.length, 1000);
  assert.ok(Buffer.byteLength(JSON.stringify(read(first.cursor))) < 2000);
  assert.equal(snapshots, 1);
  const c = first.cases[0];
  let cursor = first.cursor;
  for (let i=0; i<7; i++) {
    cases.update(c.id, { status:'failed' });
    const delta = read(cursor);
    assert.deepEqual(delta.changes.map(r => r.id), [c.id]);
    cursor = delta.cursor;
  }
  assert.equal(read(first.cursor).cases.length, 1000);
});

test('lessons share only owner-approved wording with the correct role until withdrawn or expired',t=>{
  const {store,add,send,advance}=setup(t);
  const c=add({feedback:'private direction'});
  const draft=send('propose',{caseId:c.id,text:'Check build tools first.'});
  const brief=()=>guidance(store,'one','developer');
  assert.deepEqual(brief(),[]);
  assert.throws(()=>send('approve',version(draft),'two'));
  const edited = send('edit', { ...version(draft), text:'Check the pinned build tool.' });
  assert.throws(() => send('approve', version(draft)));
  assert.deepEqual(brief(), []);
  const approved=send('approve',version(edited));
  assert.deepEqual(brief(),[{id:draft.id,revision:3,text:edited.text}]);
  assert.deepEqual(guidance(store,'two','developer'),[]);
  assert.deepEqual(guidance(store,'one','designer'),[]);
  assert.throws(()=>send('approve',version(draft)));
  advance(91*day);
  assert.deepEqual(guidance(store,'one','developer',Date.now()+91*day),[]);
  send('withdraw',version(approved)); assert.deepEqual(brief(),[]);
});

test('a follow-up survives duplicate delivery, remains unmeasured, creates an Idea and never self-selects',async t=>{
  const {persistent,send,store,workflows,goal,advance}=setup(t);
  const g=send('goal',{...goal,followUpAt:new Date(Date.now()+day).toISOString()});
  const entry=store.listOutbox()[0], starts=[];
  const engine=new TemporalWorkflowEngine({service:workflows,client:{workflow:{start:async(...args)=>starts.push(args)}}});
  await engine.flush();
  assert.equal(starts[0][0],'goalFollowUp');
  assert.equal(starts[0][1].workflowIdReusePolicy,'REJECT_DUPLICATE');
  assert.throws(()=>persistent.wake(entry.input), /not due/);
  advance(day+100);
  assert.equal(persistent.wake(entry.input),'checked');
  assert.equal(persistent.wake(entry.input),'superseded');
  assert.equal(persistent.snapshot('one').goals[0].state,'unmeasured');
  assert.equal(store.list('ideas').length,1); assert.equal(store.list('outcomes').length,0);
  assert.throws(()=>send('check',version(g)),/Reload/);
  const latest=store.get('goals',g.id);
  const second=send('check',version(latest),'one','exact-check');
  assert.deepEqual(send('check',version(latest),'one','exact-check'),second);
  assert.equal(store.list('ideas').length,1);
  assert.throws(()=>send('check',version(second)),/Two checks/);
  advance(8*day);
  const measured=send('measure',{...version(second),value:110,evidence:'Owner report, last 28 days'});
  assert.equal(persistent.state(measured),'met');
  assert.throws(()=>send('check',version(measured)));
});

test('a verified merge and its timer compete for one check, with no cross-Domain wake', t => {
  const { send, persistent, advance, goal, store, cases, add } = setup(t);
  const active = send('goal', { ...goal, metric:'merges', target:1, onEvidence:true, followUpAt:new Date(Date.now()+day).toISOString() });
  const merge = row => cases.update(row.id, { release:{ state:'merged', mergedAt:active.since } }, 'Merge confirmed');
  merge(add({ domainId:'two', projectId:'two' }));
  persistent.observe();
  assert.equal(store.get('goals', active.id).checks.length, 0);
  merge(add());
  persistent.observe();
  persistent.observe();
  advance(day + 100);
  assert.equal(persistent.wake(store.listOutbox()[0].input), 'superseded');
  const g = store.get('goals', active.id);
  assert.equal(g.checks.length, 1);
  assert.equal(g.checks[0].trigger, 'evidence');
  assert.equal(persistent.state(g), 'met');
  assert.equal(store.list('ideas').length, 0);
});

test('an authorized recheck runs once, cannot chain and honors the rolling budget', t => {
  const { send, persistent, advance, goal, store } = setup(t);
  const active = send('goal', { ...goal, recheck: true });
  const checked = send('check', version(active));
  assert.equal(Date.parse(checked.pending.due), Date.parse(checked.checks[0].at) + day);
  advance(day + 100);
  assert.equal(persistent.wake(store.listOutbox()[0].input), 'checked');
  const current = store.get('goals', active.id);
  assert.equal(current.pending, null);
  assert.equal(current.checks.length, 2);
  assert.equal(store.listOutbox().length, 1);
  assert.throws(() => send('check', version(current)), /Two checks/);
});

test('paused goal fences delayed and already queued research with no second launch',t=>{
  const {send,store,persistent,workflows,flow,goal}=setup(t);
  const w=flow('one');
  const g=send('goal',{...goal,workflowId:w.id,revisionId:w.activeRevisionId,followUpAt:new Date(Date.now()+day).toISOString()});
  const entry=store.listOutbox()[0];
  const checked=send('check',version(g));
  assert.equal(persistent.wake(entry.input),'superseded');
  const paused = send('pause',version(checked));
  send('resume',version(paused));
  assert.throws(()=>workflows.claim(checked.checks[0].runId), /authorization changed/);
  assert.equal(store.list('workflowRuns').length,1);
});

test('Temporal fires a scheduled Goal check once and stores its receipt', {
  skip: process.env.HOMELAB_TEST_TEMPORAL !== '1', timeout: 60000
}, async t => {
  const { TestWorkflowEnvironment } = await import('@temporalio/testing');
  const { Worker } = await import('@temporalio/worker');
  const { fileURLToPath } = await import('node:url');
  const env = await TestWorkflowEnvironment.createLocal(process.env.TEMPORAL_CLI_PATH ?
    { server: { executable: { type:'existing-path', path:process.env.TEMPORAL_CLI_PATH } } } : {});
  t.after(() => env.teardown());
  const {send,store,workflows,persistent,goal}=setup(t);
  persistent.now = () => Date.now();
  const taskQueue='goal-test';
  const worker=await Worker.create({ connection:env.nativeConnection, taskQueue,
    workflowsPath:fileURLToPath(new URL('../lib/temporal/workflows.cjs',import.meta.url)),
    activities:createWorkflowActivities({ service:workflows, dataDir:'.' }) });
  await worker.runUntil(async () => {
    const saved=send('goal',{...goal,followUpAt:new Date(Date.now()+1500).toISOString()});
    const delivery=store.listOutbox()[0];
    const engine=new TemporalWorkflowEngine({service:workflows,client:env.client,taskQueue});
    await engine.flush();
    const handle=env.client.workflow.getHandle('goal-'+saved.pending.id);
    assert.equal(await handle.result(),'checked');
    await engine.dispatch(delivery);
    assert.equal(store.get('goals',saved.id).checks.length,1);
    assert.equal(store.list('ideas').length,1);
  });
});

test('full and compact Archive agree before push, after filing, across stale tabs and held reservations', t => {
  const { cases, store, add } = setup(t);
  const capacity = new ExecutionCapacity(store);
  const release = { state: 'blocked', beforePush: true };
  const item = cases.update(add().id, { status: 'accepted', release, decision: { choice: 'accept' } });
  const get = compact => activityIndex({ cases: [cases.get(item.id)], workflowRuns: [] }, store, compact).cases[0];
  const index = workspaceIndex(cases, store, {}, () => ({ cases: [get(true)] }));
  const start = index('start');
  const file = (record, action, archiveRevision) => fileActivity(cases, store, 'case', item.id, action,
    { expectedRevision: record.revision, archiveRevision });
  assert.deepEqual(get(true).archive, get(false).archive);
  assert.equal(get(true).archive.archived, false);
  file(item, 'archive', 0);
  const delta = index(start.cursor);
  assert.equal(delta.changes[0].archive.archived, true);
  assert.deepEqual(get(false).archive, delta.changes[0].archive);
  assert.throws(() => file(item, 'archive', 0), { code: 'archive_changed' });
  file(item, 'restore', 1);
  assert.equal(index(delta.cursor).changes[0].archive.archived, false);
  assert.deepEqual(cases.get(item.id), item);
  const another = capacity.acquire({ ...item, id: 'other' });
  assert.ok(get(true).archive);
  capacity.release(another);
  const lease = capacity.acquire(item);
  assert.equal(get(true).archive, undefined);
  assert.match(get(false).archiveHold, /Worker/);
  assert.throws(() => file(item, 'archive', 2), { code: 'activity_changed' });
  capacity.release(lease);
  file(item, 'archive', 2);
  cases.update(item.id, { summary: 'Updated' });
  assert.equal(get(true).archive.archived, false);
  for (const missing of [{ beforePush: undefined }, { pr: { number: 2 } }, { pushedAt: 'now' }, { mergeRequestedAt: 'now' }, { mergeRequestId: 'pending' }]) {
    const uncertain = cases.update(item.id, { release: { ...release, ...missing } });
    assert.match(get(true).archiveHold, /GitHub/);
    assert.equal(get(false).archive, undefined);
    assert.throws(() => file(uncertain, 'archive', 3), { code: 'activity_changed' });
  }
});
