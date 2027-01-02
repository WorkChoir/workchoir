import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { digest } from '../lib/store.mjs';
import { ReviewHistory, reviewBundle, validateBundle } from '../lib/review-history.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';
import { requestIndex } from '../lib/requests.mjs';
import { directionFor } from '../lib/job-starters.mjs';

const root = { kind:'case', id:'a', revision:2 };
const sensitive = 'private unreviewed content';
function example() {
  const links = [{href:'#case/a',label:sensitive},{href:'#run/b'},{href:'#run/c'}];
  return { requests:[
    {...root,href:'#case/a',domainId:'d',links,title:sensitive,group:'waiting'},
    {kind:'run',id:'b',revision:4,href:'#run/b',domainId:'d',links},
    {kind:'run',id:'c',revision:1,href:'#run/c',domainId:'other',links}
  ], cases:[{id:'a',projectId:'d',decision:{choice:'accept',note:sensitive},contextBundle:{files:[{sha256:digest('a'),path:sensitive}]}}],
  workflowRuns:[{id:'b',domainId:'d',results:[{output:{artifacts:[{sha256:digest('b')}]}}]}],
  outcomeChecks:[{caseId:'a',domainId:'d',required:true,status:'unknown',reason:sensitive}] };
}

test('review family contains finite states and artifact fingerprints, excluding foreign or unreviewed material', () => {
  const bundle = reviewBundle(example(),root);
  assert.equal(bundle.records.length,2);
  assert.deepEqual(bundle.records.map(r => r.links),[[1],[0]]);
  assert.deepEqual(bundle.records.map(r => r.artifacts),[[digest('a')],[digest('b')]]);
  assert.deepEqual(bundle.records[0].checks,[{required:true,status:'unknown'}]);
  assert.equal(JSON.stringify(bundle).includes(sensitive),false);
  assert.throws(() => reviewBundle(example(),{...root,revision:1}),{status:409});
  for (const change of [{links:[2]}, {links:[]}, {grant:true}, {artifacts:['key']}, {checks:[{status:'match',required:true,note:sensitive}]}]) {
    const data = structuredClone(bundle);
    Object.assign(data.records[0],change);
    data.checksum = digest(data.records);
    assert.throws(() => validateBundle(data),{status:400});
  }
});

test('embedding host rechecks current roles, limits visibility and cannot restore authority', t => {
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  let role = 'operator';
  const history = new ReviewHistory(store,(actor,domain) => actor === 'u' && ['d','x'].includes(domain) ? role : undefined);
  const bundle = reviewBundle(example(),root);
  const {id} = history.restore('u','d',bundle);
  assert.equal(history.restore('u','d',bundle).id,id);
  assert.equal(history.list('u','d').length,1);
  assert.equal(history.list('u','x').length,0);
  assert.throws(() => history.read('u','d',id),{status:403});
  role = 'reviewer';
  assert.deepEqual(history.read('u','d',id),bundle);
  assert.throws(() => history.read('u','x',id),{status:404});
  assert.throws(() => history.restore('u','d',bundle),{status:403});
  for (role of ['viewer','requester',undefined]) {
    assert.throws(() => history.read('u','d',id),{status:403});
    assert.throws(() => history.authorize('u','d','export'),{status:403});
  }
  assert.deepEqual(store.db.prepare('select distinct type from platform_records').all().map(row => row.type),['reviewHistory']);
});

test('a later child rollback reopens the plan and the repository-free lifecycle without reviving retired attempts', t => {
  const store = new PlatformStore(':memory:');
  t.after(() => store.close());
  const parent = { id:'root',projectId:'d',title:'Result',status:'delivered',revision:4,planDigest:'p',
    delivery:{finalMerge:'v'},outcomeReview:{merge:'v'} };
  const child = { id:'child',projectId:'d',status:'accepted',title:'Part',revision:1,deliveryPart:{parentId:'root',planDigest:'p'} };
  store.create('outcomes',{domainId:'d',ideaId:'idea',status:'completed',title:'Live',definition:{stages:[]},
    stages:[{status:'completed',runs:[],caseIds:['root']}]},'outcome');
  const snapshot = {domains:[{id:'d'}],cases:[parent,child],agents:[],workflowRuns:[],outcomeChecks:[
    {domainId:'d',caseId:'child',required:true,title:'Heading',status:'mismatch'}]};
  const groups = () => requestIndex(snapshot,{store,planning:{idea(){}}})
    .filter(r => ['root','outcome'].includes(r.id)).map(r => r.group);
  assert.deepEqual(groups(),['needs-me','needs-me']);
  snapshot.outcomeChecks[0].status = 'match';
  assert.deepEqual(groups(),['verified','verified']);
  snapshot.cases.push({...child,id:'retired',continuedBy:'child'});
  snapshot.outcomeChecks.push({...snapshot.outcomeChecks[0],caseId:'retired',status:'stale'});
  assert.deepEqual(groups(),['verified','verified']);
});

test('direction is advisory and preserves affected goals, without inferring an approval', () => {
  const prior = { decisions:['Keep the theme'],steps:[{title:'Build a preview'}],approved:true };
  assert.equal(directionFor('Replace the framework'),undefined);
  assert.equal(directionFor('Fix punctuation',prior),undefined);
  assert.equal(directionFor('Don’t change the architecture',prior),undefined);
  assert.equal(directionFor('Something is off.',prior).kind,'clarify');
  const next = directionFor('Keep the theme, but switch to a different framework.',prior);
  assert.deepEqual(next.affected,['Keep the theme','Build a preview']);
  assert.equal(next.approved,undefined);
});

test('offline replay rejects unexpected fields and a changed verdict without printing inputs', t => {
  const dir = mkdtempSync(join(tmpdir(),'wc-eval-'));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const row = {format:'workchoir.eval/v1',input:{content:'match',deployment:'unknown',requireRevision:true},expected:'unknown'};
  for (const [file,status] of [[row,0],[{...row,expected:'match'},1],[{...row,note:sensitive},1]]) {
    writeFileSync(join(dir,'case.json'),JSON.stringify(file));
    const result = spawnSync(process.execPath,['scripts/evaluate.mjs',join(dir,'case.json')],{encoding:'utf8'});
    assert.equal(result.status,status,result.stderr);
    assert.equal((result.stdout+result.stderr).includes(sensitive),false);
  }
});
