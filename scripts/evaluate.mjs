import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import { webVerdict } from '../lib/outcome-web.mjs';
import { workTypes, directionFor } from '../lib/job-starters.mjs';
import { builtInJob, parseJobTemplate } from '../lib/setup-jobs.mjs';
import { setupPractice } from '../lib/setup.mjs';
import { outcomeChecks } from '../lib/development.mjs';
import { library } from '../lib/skills.mjs';

let count = 0;
function evaluate(label, actual, expected) {
  count++;
  if (actual !== expected) {
    process.exitCode = 1;
    console.error('FAIL', label, 'expected', expected, 'observed', actual);
  }
}

// Explicit expected values make regressions visible even when the rehearsal
// and real read share the same implementation.
const rows = [
  ['old production page', 'mismatch', 'unknown', true, 'mismatch'],
  ['correct revision, stale cache', 'mismatch', 'match', true, 'mismatch'],
  ['unknown provenance', 'match', 'unknown', true, 'unknown'],
  ['content only', 'match', 'unknown', false, 'match'],
  ['no page', 'unknown', 'match', true, 'unknown'],
  ['live', 'match', 'match', true, 'match'],
  ['rollback', 'match', 'mismatch', true, 'mismatch']
];
for (const [label,content,deployment,requireRevision,expected] of rows)
  evaluate(label, webVerdict({content,deployment,requireRevision}).status, expected);
evaluate('guided setup', setupPractice().map(r => r.status).join(','), 'mismatch,match,unknown,denied');
for (const [message,expected] of [['Replace the framework','revise'],['Change it','clarify'],
  ['Fix a typo',undefined],['Do not replace the framework',undefined]])
  evaluate(message, directionFor(message, {decisions:['Preserve navigation']})?.kind, expected);
for (const [files, expected] of [[['plan.md'],'fail'], [[], 'fail'], [['plan.md','src/site.ts'],'pass']])
  evaluate('implementation scope', outcomeChecks({expectedOutcome:'implementation'},{files})[0].status,expected);
evaluate('unique work types',new Set(workTypes.map(t => t.id)).size,10);
for (const t of workTypes) {
  const job = builtInJob(t);
  evaluate(t.id + ' Skill', library.some(skill => skill.id === t.skill), true);
  evaluate(t.id + ' starter', parseJobTemplate(job).fixtures.map(f => f.status).join(','),'match,mismatch,unknown');
}

const status = s => ['unknown','match','mismatch'].includes(s);
const files = process.argv.slice(2);
for (const [i,file] of files.entries()) {
  const label = 'example ' + (i + 1);
  try {
    const meta = await stat(file);
    assert(meta.isFile() && meta.size <= 16384);
    const row = JSON.parse(await readFile(file, 'utf8'));
    if (row.format === 'workchoir.job/v1') {
      evaluate(label,parseJobTemplate(row).fixtures.length,3);
      continue;
    }
    assert(row.format === 'workchoir.eval/v1' && status(row.expected));
    assert.deepEqual(Object.keys(row).sort(), ['expected','format','input']);
    assert.deepEqual(Object.keys(row.input).sort(), ['content','deployment','requireRevision']);
    assert(status(row.input.content) && status(row.input.deployment) && typeof row.input.requireRevision === 'boolean');
    evaluate(label, webVerdict(row.input).status, row.expected);
  } catch {
    console.error('Invalid', label, '· use a redacted check or job starter JSON file.');
    process.exitCode = 1;
  }
}
console.log(count + ' offline comparisons · ' + (process.exitCode ? 'review failures' : 'passed'));
