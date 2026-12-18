import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Store } from '../lib/store.mjs';
import { PlatformStore } from '../lib/platform-store.mjs';

const script = fileURLToPath(new URL('../scripts/report.mjs', import.meta.url));
const runId = 'run:private';
const pr = 'private/site#7';
const header = name => '> workchoir@0.1.0 ' + name + '\n> private command\n';
const summary = 'ℹ tests 2\nℹ suites 0\nℹ pass 2\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nℹ duration_ms 2.4\n';
const verify = header('verify') + header('lint') + header('check') + 'Syntax checked 9 JavaScript files.\n' +
  header('test') + summary.replace('pass 2', 'pass 1').replace('skipped 0', 'skipped 1') +
  header('examples') + '4 passed; 0 failed. No live integration or production conformance claim.\n' +
  header('acceptance') + 'PASS editorial — private\nPASS design-to-development — private\n' +
  header('release:check') + 'Release source verified: 20 files.\n';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'home-lab-private-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const cases = new Store(join(dir, 'homelab.sqlite'));
  const platform = new PlatformStore(join(dir, 'platform.sqlite'));
  const domainId = 'private';
  platform.create('workflowRuns', { domainId, status: 'accepted' }, runId);
  const { record } = cases.create({ domainId, workflowId: 'development', workflowRunId: runId, title: 'private' }, 'report-case');
  cases.update(record.id, { status: 'accepted', release: { repository: 'private/site', pr: { number: 7 }, state: 'merged' } });
  cases.close();
  platform.close();
  const log = (name, body, date = '2024-01-01') => {
    const path = join(dir, name);
    writeFileSync(path, body);
    utimesSync(path, new Date(date), new Date(date));
    return path;
  };
  const cli = (...args) => {
    const result = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', env: { ...process.env, HOMELAB_DATA_DIR: dir } });
    assert.doesNotMatch(result.stdout + result.stderr, /private|github\.com/);
    return result;
  };
  const json = (...args) => {
    const result = cli(...args, '--json');
    assert.equal(result.status, 0, result.stderr);
    return JSON.parse(result.stdout);
  };
  return { dir, id: record.id, log, cli, json };
}

test('report shows saved state independently from dated historical evidence and leaves journals untouched', t => {
  const { dir, id, log, cli, json } = fixture(t);
  const journals = () => ['homelab.sqlite', 'platform.sqlite'].map(file => readFileSync(join(dir, file)));
  const before = journals();
  const options = ['--verify-log', log('v', verify), '--browser-log', log('b', header('test:browser') +
    summary.replaceAll('ℹ', '#'), '2024-01-02'), '--durability-log', log('d', header('test:durability') + summary, '2024-01-03')];
  const { generatedAt, savedOutcome, testEvidence, evidenceNote } = json('--run', runId, ...options);
  assert.ok(Number.isFinite(Date.parse(generatedAt)));
  assert.ok(Number.isFinite(Date.parse(savedOutcome.latestRecordedAt)));
  assert.deepEqual(savedOutcome.stages.map(stage => stage.status), ['accepted', 'accepted', 'merged']);
  assert.deepEqual(json('--pr', pr).savedOutcome, savedOutcome);
  assert.deepEqual(json('--case', id).savedOutcome, savedOutcome);
  assert.match(evidenceNote, /Historical npm log/);
  assert.deepEqual(Object.values(testEvidence).map(item => item.status), ['reported_pass', 'reported_pass', 'reported_pass']);
  assert.deepEqual(Object.values(testEvidence).map(item => item.logModifiedAt.slice(0, 10)), ['2024-01-01', '2024-01-02', '2024-01-03']);
  assert.equal(testEvidence.verify.skipped, 1);
  assert.equal(testEvidence.browser.tests, 2);
  const text = cli('--case', id, ...options);
  assert.match(text.stdout, /Pull request merged/);
  assert.match(text.stdout, /2024-01-02.*browser reported_pass/);
  assert.deepEqual(journals(), before);
});

test('missing, inaccessible and incomplete evidence never implies a pass', t => {
  const { dir, id, log, cli, json } = fixture(t);
  const evidence = (...args) => json('--case', id, ...args).testEvidence;
  assert.ok(Object.values(evidence()).every(result => result.status === 'not_supplied'));
  const partial = log('partial', verify.slice(0, -10));
  const failure = log('failure', header('test:browser') + summary.replace('pass 2', 'pass 1').replace('fail 0', 'fail 1') + 'private failure\n');
  const wrong = evidence('--verify-log', partial, '--browser-log', failure, '--durability-log', failure);
  assert.equal(wrong.verify.status, 'incomplete');
  assert.equal(wrong.browser.status, 'reported_failure');
  assert.equal(wrong.browser.fail, 1);
  assert.equal(wrong.durability.status, 'incomplete');
  const link = join(dir, 'link');
  symlinkSync(partial, link);
  const unavailable = evidence('--verify-log', link, '--browser-log', dir, '--durability-log', join(dir, 'missing'));
  assert.ok(Object.values(unavailable).every(result => result.status === 'unavailable'));
  const ambiguous = evidence('--verify-log', log('duplicated', verify + verify),
    '--browser-log', log('inconsistent', header('test:browser') + summary.replace('tests 2', 'tests 1')),
    '--durability-log', log('skipped', header('test:durability') + summary.replace('pass 2', 'pass 1').replace('skipped 0', 'skipped 1')));
  assert.ok(Object.values(ambiguous).every(result => result.status === 'incomplete'));
  assert.equal(cli('--case', id, '--run', runId, '--verify-log', partial).status, 2);
});
