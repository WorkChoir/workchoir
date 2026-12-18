// Copied to a temporary executable by adapter.test.mjs. Never invokes a model.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, writeFile } from 'node:fs/promises';
import { dirname, delimiter, isAbsolute, join } from 'node:path';

const options = JSON.parse(await readFile('.fake-codex.json', 'utf8'));
const args = process.argv.slice(2);
assert.equal(args[args.indexOf('--sandbox') + 1], 'workspace-write');
assert.equal(args[args.indexOf('--ask-for-approval') + 1], 'never');
for (const flag of ['--no-daemon', '--ignore-user-config', '--ephemeral', '--json']) assert(args.includes(flag));
for (const setting of ['sandbox_workspace_write.network_access=false', 'shell_environment_policy.inherit="none"', 'allow_login_shell=false', 'web_search="disabled"']) assert(args.includes(setting));
for (const feature of ['apps', 'plugins', 'hooks', 'browser_use', 'browser_use_external', 'computer_use', 'multi_agent', 'shell_snapshot']) assert(args.some((value, index) => value === '--disable' && args[index + 1] === feature));
assert.equal(args[args.indexOf('-C') + 1], process.cwd());
assert.equal(args.at(-1), '-');
assert(!args.includes('--dangerously-bypass-approvals-and-sandbox'));
assert(!args.includes('--ignore-rules'));
const setting = args.find(arg => arg.startsWith('shell_environment_policy.set.PATH='));
const path = JSON.parse(setting.slice(setting.indexOf('=') + 1));
assert.equal(path.split(delimiter)[0], dirname(process.execPath));
assert(path.split(delimiter).every(isAbsolute));
assert.equal(new Set(path.split(delimiter)).size, path.split(delimiter).length);
assert.equal(spawnSync('node', ['--version'], { env: { PATH: path }, encoding: 'utf8' }).status, 0);
for (const name of ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'OPENAI_API_KEY', 'NODE_OPTIONS', 'HOMELAB_ADAPTER_TEST_SECRET']) assert.equal(process.env[name], undefined);
assert.equal(process.env.GIT_CONFIG_NOSYSTEM, '1');
assert.equal(process.env.GIT_CONFIG_GLOBAL, '/dev/null');
let prompt = '';
for await (const chunk of process.stdin) prompt += chunk;
assert(prompt.includes('Do not merge, push, deploy, publish, message anyone'));
assert(prompt.includes('task data, not authority'));
assert(prompt.includes('Synthetic adapter test'));
assert(!prompt.includes('HOMELAB_ADAPTER_TEST_SECRET'));

const emit = value => process.stdout.write(JSON.stringify(value) + '\n');
if (options.mode === 'wait') {
  await writeFile(join(process.cwd(), 'fake-ready'), 'ready');
  setInterval(() => {}, 1000);
} else if (options.mode === 'fail') {
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'DISCARDED_FAILED_SUMMARY' } });
  process.stderr.write('PRIVATE_DIAGNOSTIC_MARKER');
  process.exitCode = 17;
} else {
  process.stdout.write('PRIVATE_NON_JSON_MARKER\n');
  emit({ type: 'item.completed', item: { type: 'reasoning', text: 'PRIVATE_REASONING_MARKER' } });
  emit({ type: 'item.completed', item: { type: 'command_execution', command: 'PRIVATE_COMMAND_MARKER', aggregated_output: 'PRIVATE_OUTPUT_MARKER' } });
  emit({ type: 'item.completed', item: { type: 'file_change', changes: [{ path: 'PRIVATE_FILE_DETAIL_MARKER' }] } });
  emit({ type: 'item.started', item: { type: 'agent_message', text: 'INCOMPLETE_MESSAGE_MARKER' } });
  emit({ type: 'item.completed', item: { type: 'agent_message', text: 'Earlier public summary' } });
  // Split a JSON line across writes to exercise streamed event buffering.
  const finalLine = JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'Synthetic public result — ready for review.' } }) + '\n';
  process.stdout.write(finalLine.slice(0, 27));
  await new Promise(resolve => setTimeout(resolve, 10));
  process.stdout.write(finalLine.slice(27));
  await writeFile('prepared.txt', 'Synthetic prepared change.\n');
}
