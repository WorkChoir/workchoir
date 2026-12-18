import { mkdtemp, mkdir, writeFile, rm, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { RuntimeManager, defaultRuntimeConfig } from '../../lib/agent-runtime.mjs';
import { PlatformStore } from '../../lib/platform-store.mjs';
import { validateAgentDraft } from '../../lib/agent-policy.mjs';

export const network = { rules: [{ id: 'default-deny-all', scope: 'global', resource_type: 'network', decision: 'deny', resources: ['**'], status: 'active', actions: ['net:connect:tcp', 'net:connect:udp'] }, { scope: 'global', resource_type: 'network', decision: 'allow', resources: ['chatgpt.com:443'], status: 'active', actions: ['net:connect:tcp'] }] };
export const okay = value => ({ code: 0, stdout: typeof value === 'string' ? value : JSON.stringify(value), stderr: '' });
export async function fixture(t, options = {}) {
  const dataDir = await realpath(await mkdtemp(join(tmpdir(), 'home-lab-agent-runtime-')));
  const store = new PlatformStore(':memory:');
  t.after(async () => { store.close(); await rm(dataDir, { recursive: true, force: true }); });
  const calls = [], resources = new Map();
  const runProcess = async (command, input, settings) => {
    const args = input.slice(1); calls.push({ command, args, settings });
    if (args[0] === 'version') return okay('sbx version v0.57.0');
    if (args[0] === 'daemon') return okay({ status: 'running' });
    if (args[0] === 'settings') return okay(args[2] === 'ssh.agentForwardingEnabled' || args[2].startsWith('claude.') ? 'false' : '');
    if (args[0] === 'policy') {
      if (args.includes('http')) return okay({ rules: [] });
      if (resources.has(args[2]) && options.sandboxNetwork) return okay(options.sandboxNetwork);
      return okay(options.network ?? network);
    }
    if (args[0] === 'secret') return okay(args.includes('--json') ? { secrets: options.extraCredential ? [{ name: 'github' }] : [{ name: 'openai' }], custom_secrets: [], env_only_count: 0 } : options.noAuth ? '' : 'openai-oauth');
    if (args[0] === 'port') return okay([]);
    if (args[0] === 'ls') return okay([...resources.keys()].join('\n'));
    if (args[0] === 'create') {
      const name = args[args.indexOf('--name') + 1];
      const id = args[args.indexOf('--env') + 1].split('=')[1];
      const mounts = [];
      for (let i = 2; i < args.indexOf('--name'); i++) {
        const [source, target, mode] = args[i].split(':');
        mounts.push({ host_path: source, container_target: target ?? source, read_only: mode === 'ro' });
      }
      resources.set(name, { state: 'running', id, host_mounts: mounts, runtime_mounts: [], mcp_mode: 'static', mcp_servers: [], kits: [defaultRuntimeConfig.kits.codex], image_digest: defaultRuntimeConfig.templates.codex.split('@')[1], auth_mode: 'oauth · openai' });
      if (options.lostCreate) throw new Error('lost response');
      return okay(name);
    }
    if (args[0] === 'inspect') {
      const resource = resources.get(args[1]);
      if (!resource) return { code: 1, stdout: '', stderr: 'not found' };
      return okay({ ...resource, ...(options.inspectOverride ?? {}) });
    }
    if (args[0] === 'stop') { if (!options.stopUncertain) resources.get(args[1]).state = 'stopped'; return okay(''); }
    if (args[0] === 'exec') {
      if (args.includes('printenv')) return okay(resources.get(args[1]).id);
      if (options.onDispatch) await options.onDispatch(resources.get(args[4]), args, settings);
      if (options.executeError) throw new Error('provider connection lost');
      return okay('{"type":"turn.completed"}');
    }
    throw new Error(`Unexpected command ${args.join(' ')}`);
  };
  const runtime = new RuntimeManager({ dataDir, store, runProcess: options.runProcess ?? runProcess });
  const agent = { ...validateAgentDraft({ name: 'Researcher', domainId: 'blog', roleTemplateId: 'researcher', provider: 'codex', runtime: 'docker-microvm', purpose: 'Prepare cited topics' }, { domain: { id: 'blog' } }), id: 'agent', revision: 1, state: 'active' };
  store.create('agents', agent, agent.id);
  const contextPath = join(dataDir, 'workflow-artifacts', 'attempt', 'context'), outputPath = join(dataDir, 'workflow-artifacts', 'attempt', 'output');
  await mkdir(contextPath, { recursive: true }); await mkdir(outputPath);
  await writeFile(join(contextPath, 'context.json'), '{}');
  return { runtime, agent, calls, resources, store, dataDir, contextPath, outputPath };
}
export async function provision(f) { const preview = await f.runtime.preview(f.agent); return f.runtime.provision(f.agent, preview.digest); }
