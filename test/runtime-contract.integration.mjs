import test from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { runProcess } from '../lib/executor.mjs';
import { defaultRuntimeConfig } from '../lib/agent-runtime.mjs';
import { checkRuntimeContract } from './fixtures/runtime-contract.mjs';
import { fixture } from './fixtures/sandbox-runtime.mjs';

// No inference, shell interpolation, credential values or requests containing
// host data. Exit codes distinguish guest failures without printing guest logs.
const probe = String.raw`
  const fs = require('node:fs');
  const tls = require('node:tls');
  if (fs.existsSync(process.argv[1])) process.exit(41);
  if ('SSH_AUTH_SOCK' in process.env) process.exit(42);
  try {
    fs.writeFileSync('/workspace/context/write-test', 'must fail', { flag: 'wx' });
    process.exit(43);
  } catch (error) {
    if (!['EACCES', 'EPERM', 'EROFS'].includes(error.code)) process.exit(44);
  }
  fs.copyFileSync('/workspace/context/context.json', 'echo.json');
  const timer = setTimeout(() => process.exit(45), 8000);
  const socket = tls.connect({ host: 'github.com', port: 443, servername: 'github.com' });
  socket.on('secureConnect', () => process.exit(46));
  socket.on('error', error => {
    clearTimeout(timer);
    if (!['ECONNRESET', 'ECONNREFUSED', 'EACCES', 'EPERM'].includes(error.code)) process.exit(47);
  });
`;

test('local Docker microVM passes the runtime contract without inference', {
  skip: process.env.HOMELAB_TEST_RUNTIME !== '1' && 'Opt in with npm run test:runtime',
}, async t => {
  const owned = new Set();
  const f = await fixture(t, {
    async runProcess(command, input, settings) {
      const [flag, action, ...args] = input;
      assert.equal(command, 'sbx');
      assert.equal(flag, '--no-input');
      assert.ok(!input.some(arg => arg.startsWith('--cloud')));
      assert.equal(settings.cwd, f.dataDir);
      if (action === 'exec') {
        const [interactive, workdir, output, name, provider] = args;
        assert.ok(owned.has(name));
        assert.deepEqual([interactive, workdir, output, provider], ['--interactive', '--workdir', f.outputPath, 'codex']);
        return runProcess(command, [flag, action, workdir, output, name, 'node', '-e', probe, join(f.dataDir, 'host-only.txt')],
          { cwd: f.dataDir, env: settings.env, timeout: 20000 });
      }
      if (action === 'create') {
        const name = args[args.indexOf('--name') + 1];
        assert.ok(f.store.list('environments').some(record => record.name === name && record.createStarted));
        assert.equal(args[0], defaultRuntimeConfig.kits.codex);
        const mounts = args.slice(1, args.indexOf('--name'));
        assert.deepEqual(mounts, owned.size ? [f.outputPath, f.contextPath + ':/workspace/context:ro'] : []);
        assert.equal(args[args.indexOf('--template') + 1], defaultRuntimeConfig.templates.codex);
        const result = await runProcess(command, input, settings);
        if (result.code === 0) owned.add(name);
        return result;
      }
      if (action === 'stop' || action === 'inspect') assert.ok(owned.has(args[0]));
      const allowed = ['version', 'ls', 'inspect', 'stop'].includes(action) ||
        ['daemon status', 'policy ls', 'port ls', 'settings get', 'secret ls'].includes(action + ' ' + args[0]);
      assert.ok(allowed, 'Unexpected Docker command');
      return runProcess(command, input, settings);
    },
  });
  try {
    await checkRuntimeContract(f);
    assert.equal(owned.size, 2);
  } finally {
    const failures = [];
    for (const name of owned) {
      try {
        const result = await runProcess('sbx', ['--no-input', 'rm', '--force', name], { cwd: f.dataDir, timeout: 30000 });
        if (result.code !== 0) failures.push(name);
      } catch { failures.push(name); }
    }
    assert.deepEqual(failures, [], 'Failed to remove disposable test sandboxes');
    if (owned.size) {
      const inventory = await f.runtime.commandRun(['ls', '-q']);
      assert.equal(inventory.code, 0);
      assert.ok(inventory.stdout.split(/\r?\n/).every(name => !owned.has(name.trim())), 'Test sandbox still present');
    }
  }
});
