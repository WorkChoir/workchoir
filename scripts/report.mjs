import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { readTrace } from '../lib/trace.mjs';
import { AppError } from '../lib/store.mjs';

const usage = 'npm run --silent report -- (--run <id> | --case <id> | --pr owner/repository#number) ' +
  '[--verify-log FILE] [--browser-log FILE] [--durability-log FILE] [--json]';
const evidenceNote = 'Historical npm log summaries only. Dates are file modification times. No tests or external checks ran for this report.';
const maxLogBytes = 4 * 1024 * 1024;
const verifySteps = ['verify', 'lint', 'check', 'test', 'examples', 'acceptance', 'release:check'];
const summaryFields = ['tests', 'suites', 'pass', 'fail', 'cancelled', 'skipped', 'todo'];
const nodeSummary = new RegExp('^' + summaryFields.map(name => '(?:ℹ|#) ' + name + ' (\\d{1,8})\\n').join('') +
  '(?:ℹ|#) duration_ms \\d+(?:\\.\\d+)?$', 'm');

// Accept the default Node spec and TAP summaries. Never copy arbitrary lines,
// command arguments, exception messages or filenames into the report.
function summarize(suite, log) {
  const headers = [...log.matchAll(/^> workchoir@\S+ (\S+)$/gm)].map(match => match[1]);
  const expected = suite === 'verify' ? verifySteps : [suite];
  if (!headers.length || headers.some((name, index) => name !== expected[index])) return { status: 'incomplete' };
  const summaries = log.match(/^(?:ℹ|#) tests \d+$/gm);
  const summary = log.match(nodeSummary);
  if (!summary || summaries?.length !== 1) return { status: 'incomplete' };
  const [tests, , pass, fail, cancelled, skipped, todo] = summary.slice(1).map(Number);
  if (!tests || tests !== pass + fail + cancelled + skipped + todo) return { status: 'incomplete' };
  const counts = { tests, pass, fail, cancelled, skipped, todo };
  if (fail || cancelled) return { status: 'reported_failure', ...counts };
  const complete = suite === 'verify'
    ? headers.length === expected.length && /^Syntax checked [1-9]\d* JavaScript files\.$/m.test(log) &&
      /^[1-9]\d* passed; 0 failed\. No live integration or production conformance claim\.$/m.test(log) &&
      /^PASS editorial — /m.test(log) && /^PASS design-to-development — /m.test(log) &&
      /\nRelease source verified: [1-9]\d* files\.$/.test(log)
    : log.endsWith(summary[0]) && !skipped;
  return { status: complete && pass && !todo ? 'reported_pass' : 'incomplete', ...counts };
}

function evidence(suite, path) {
  if (path === undefined) return { status: 'not_supplied' };
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > maxLogBytes) return { status: 'unavailable' };
    const bytes = Buffer.alloc(stat.size);
    const length = readSync(fd, bytes);
    const after = fstatSync(fd);
    if (length !== stat.size || stat.size !== after.size || stat.mtimeMs !== after.mtimeMs) return { status: 'incomplete' };
    const log = bytes.toString().replaceAll('\r\n', '\n').trimEnd();
    return { logModifiedAt: stat.mtime.toISOString(), ...summarize(suite, log) };
  } catch {
    return { status: 'unavailable' };
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function report({ 'verify-log': verify, 'browser-log': browser, 'durability-log': durability, ...query }) {
  const stages = readTrace(query).stages.map(({ kind, label, status, at, startedAt }) => ({ kind, label, status, at, startedAt }));
  const latestRecordedAt = stages.map(stage => stage.at ?? stage.startedAt).filter(Boolean).sort().at(-1) ?? null;
  return {
    generatedAt: new Date().toISOString(),
    savedOutcome: { source: 'Local Home Lab journals', latestRecordedAt, stages },
    evidenceNote,
    testEvidence: {
      verify: evidence('verify', verify),
      browser: evidence('test:browser', browser),
      durability: evidence('test:durability', durability),
    },
  };
}

function print({ generatedAt, savedOutcome, testEvidence }) {
  console.log('Report generated', generatedAt);
  console.log('\nSaved outcome from local Home Lab journals');
  for (const stage of savedOutcome.stages) {
    console.log(stage.at ?? (stage.startedAt ? 'Started ' + stage.startedAt : '—'), stage.label, stage.status);
  }
  console.log('\n' + evidenceNote);
  for (const [suite, result] of Object.entries(testEvidence)) {
    const { logModifiedAt, status, ...counts } = result;
    console.log(logModifiedAt ?? '—', suite, status, ...Object.entries(counts).map(([name, count]) => name + '=' + count));
  }
}

try {
  const { json, help, ...options } = parseArgs({ options: {
    run: { type: 'string' }, case: { type: 'string' }, pr: { type: 'string' },
    'verify-log': { type: 'string' }, 'browser-log': { type: 'string' }, 'durability-log': { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  } }).values;
  if (help) console.log(usage);
  else {
    const result = report(options);
    if (json) console.log(JSON.stringify(result));
    else print(result);
  }
} catch (error) {
  const invalid = !(error instanceof AppError) || error.status === 400;
  console.error(invalid ? usage : error.message);
  process.exitCode = invalid ? 2 : 1;
}
