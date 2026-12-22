import { parseArgs } from 'node:util';
import { readTrace } from '../lib/trace.mjs';
import { AppError } from '../lib/store.mjs';

const usage = 'npm run trace -- (--run <id> | --case <id> | --pr owner/repository#number) [--json]';
function print(trace) {
  console.log('Domain', trace.domainId);
  if (trace.runId) console.log('Run', trace.runId);
  if (trace.caseId) console.log('Case', trace.caseId);
  if (trace.recoveryOf) console.log('Previous attempt', trace.recoveryOf);
  if (trace.continuedBy) console.log('Next attempt', trace.continuedBy);
  if (trace.socialRunId) console.log('Social run', trace.socialRunId);
  for (const stage of trace.stages) {
    const extras = [stage.targetStepId, stage.pr?.url, stage.code, stage.nextCheckAt && 'Next check ' + stage.nextCheckAt];
    console.log([stage.at ?? '—', stage.label, stage.status, ...extras].filter(Boolean).join('  '));
    if (stage.recovery) console.log('  ', stage.cause, stage.recovery, 'Reference', stage.correlationId);
  }
}

try {
  const { json, help, ...query } = parseArgs({ options: {
    run: { type: 'string' }, case: { type: 'string' }, pr: { type: 'string' },
    json: { type: 'boolean' }, help: { type: 'boolean' },
  } }).values;
  if (help) console.log(usage);
  else {
    const trace = readTrace(query);
    if (json) console.log(JSON.stringify(trace));
    else print(trace);
  }
} catch (error) {
  const invalid = !(error instanceof AppError) || error.status === 400;
  console.error(invalid ? usage : error.message);
  process.exitCode = invalid ? 2 : 1;
}
