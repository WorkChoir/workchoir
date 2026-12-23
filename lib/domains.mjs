import { existsSync, readdirSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppError, digest } from './store.mjs';
import { publicSourceUrl } from './research-sources.mjs';
import { documentationConfig } from './guide-discovery.mjs';

const identifier = /^[a-z0-9][a-z0-9-]{0,62}$/;
const github = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
export function shortText(value, label, maximum = 100, optional = false) {
  if (optional && (value === undefined || value === '')) return '';
  if (typeof value !== 'string' || !value.trim() || value.length > maximum) throw new AppError(400, 'invalid_input', `${label} must contain 1–${maximum} characters.`);
  return value.trim();
}
function clientPlatforms(input) {
  if (input.clients !== undefined) {
    if (!Array.isArray(input.clients) || !input.clients.every(value => ['Web', 'Android', 'iOS', 'Desktop', 'Other'].includes(value)))
      throw new Error('Choose Web, Android, iOS, Desktop or Other for each client.');
    return [...new Set(input.clients)];
  }
  if (!input.repositoryPath) return [];
  const markers = {
    Web: ['index.html', 'web', 'apps/web', 'public/index.html', 'src/app/page.tsx', 'src/pages/index.astro', 'vite.config.ts', 'next.config.ts', 'next.config.js', 'hugo.toml', 'examples/home-lab/public/index.html'],
    Android: ['android', 'apps/android', 'app/src/main/AndroidManifest.xml'],
    iOS: ['ios', 'iOS', 'apps/ios', 'iosApp'],
    Desktop: ['desktop', 'apps/desktop', 'src-tauri', 'electron']
  };
  let applications = [];
  try {
    applications = readdirSync(resolve(input.repositoryPath, 'apps'), { withFileTypes: true })
      .filter(entry => entry.isDirectory()).map(entry => entry.name.toLowerCase().split(/[-_.]/));
  } catch { /* No readable apps directory. Explicit clients remain available. */ }
  return Object.keys(markers).filter(key => applications.some(parts => parts.includes(key.toLowerCase())) ||
    markers[key].some(path => existsSync(resolve(input.repositoryPath, path))));
}

function repository(input, id, legacy = false) {
  if (!identifier.test(id)) throw new Error('Resource IDs must be lowercase identifiers.');
  if (input.repositoryPath && (!isAbsolute(input.repositoryPath) || typeof input.repositoryPath !== 'string')) throw new Error('Repository bindings require absolute paths.');
  if (input.githubRepository && !github.test(input.githubRepository)) throw new Error('Use an owner/repository identifier for GitHub.');
  const release = { enabled: input.release?.enabled === true, baseBranch: input.release?.baseBranch ?? 'main', mergeMethod: input.release?.mergeMethod ?? 'squash' };
  const checks = input.release?.requiredChecks;
  if (checks !== undefined) {
    if (!Array.isArray(checks) || checks.length > 50 || checks.some(name => typeof name !== 'string' ||
      !name || name !== name.trim() || name.length > 200 || /\p{Cc}/u.test(name)) || new Set(checks).size !== checks.length) {
      throw new Error('release.requiredChecks must list up to 50 distinct, nonempty GitHub check names.');
    }
    if (checks.length) release.requiredChecks = [...checks].sort();
  }
  if (release.baseBranch !== 'main' || release.mergeMethod !== 'squash') throw new Error('The local release profile supports main with squash merges.');
  if (release.enabled && !input.githubRepository) throw new Error('GitHub release requires a configured repository.');
  const result = { id, kind: 'repository', name: String(input.name ?? id), repositoryPath: input.repositoryPath ? resolve(input.repositoryPath) : null, githubRepository: input.githubRepository ?? null, enabled: input.enabled !== false, release, legacy };
  // Reply authority is independent from source and release permissions.
  const targets = clientPlatforms(input);
  return { ...result, ...(targets.length && { clients: targets }), bindingDigest: digest(result), ...(input.allowTicketReplies === true && { allowTicketReplies: true }) };
}
export async function loadDomainConfiguration(configPath, demoRepository, demoProjects = []) {
  const config = configPath ? JSON.parse(await readFile(configPath, 'utf8')) : null;
  const inputs = config ? (config.domains ?? config.projects) : demoProjects;
  if (!Array.isArray(inputs) || inputs.length > 100 || (config?.projects && !inputs.length)) throw new Error('Private configuration must contain up to 100 domains (legacy projects require at least one).');
  const seen = new Set();
  return inputs.map(input => {
    if (!identifier.test(input.id) || seen.has(input.id)) throw new Error('Domain IDs must be unique lowercase identifiers.');
    seen.add(input.id);
    if (config && (input.executor ?? 'codex') !== 'codex') throw new Error('Private projects require the Codex executor. The deterministic demo is restricted to the generated fixture.');
    const resources = [];
    if (!config || input.repositoryPath) resources.push(repository({ ...input, repositoryPath: config ? input.repositoryPath : demoRepository }, 'primary', true));
    if (input.resources !== undefined && (!Array.isArray(input.resources) || input.resources.length > 100)) throw new Error('Domain resources must be a list of up to 100 bindings.');
    for (const resource of input.resources ?? []) {
      if (!identifier.test(resource.id) || resources.some(item => item.id === resource.id)) throw new Error('Resource IDs must be unique within a Domain.');
      if (resource.kind === 'repository') resources.push(repository(resource, resource.id));
      else if (['document', 'tool'].includes(resource.kind)) resources.push({ id: resource.id, kind: resource.kind, name: shortText(resource.name, 'Resource name'), enabled: resource.enabled !== false });
      else throw new Error('Unknown Domain resource kind.');
    }
    const researchSources = (input.researchSources ?? []).map(source => ({ name: shortText(source.name, 'Source name'), url: publicSourceUrl(source.url).href }));
    let publishing;
    if (input.publishing) {
      const { directory, repositoryBindingId, baseUrl } = input.publishing;
      const root = publicSourceUrl(baseUrl);
      if (root.search || !root.pathname.endsWith('/') || typeof directory !== 'string' ||
          !/^[a-zA-Z0-9_-]+(?:\/[a-zA-Z0-9_-]+)*$/.test(directory) || directory.length > 200 ||
          !resources.some(r => r.kind === 'repository' && r.id === repositoryBindingId)) {
        throw new Error('Publishing needs a repository binding, a relative content directory and an HTTPS posts root ending in /.');
      }
      publishing = { directory, repositoryBindingId, baseUrl: root.href };
    }
    const domain = { ...(publishing ? { publishing } : {}), researchSources, id: input.id, companyId: 'personal', name: shortText(input.name, 'Domain name'), archetype: String(input.archetype ?? 'Software'), description: String(input.description ?? ''), objective: String(input.objective ?? ''), color: /^#[0-9a-f]{6}$/i.test(input.color ?? '') ? input.color : '#b3f68b', mode: config ? 'private' : 'demo', executor: config ? 'codex' : 'demo', enabled: input.enabled !== false, disabledReason: String(input.disabledReason ?? ''), resources };
    return hostConfig(domain, documentationConfig(input.documentation, resources));
  });
}
function hostConfig(domain, documentation) {
  // Keep the library root and model settings out of projections, binding
  // spreads, command hashes and persisted business records.
  Object.defineProperty(domain, 'documentation', { value: documentation, writable: true, configurable: true });
  domain.guideEnabled = domain.enabled !== false || Boolean(documentation?.library);
  return domain;
}
export function safeDomain(domain) {
  const { documentation, ...metadata } = domain;
  const resources = domain.resources.map(({ repositoryPath, bindingDigest, legacy, ...resource }) => resource);
  const primary = resources.length === 1 && resources[0].kind === 'repository' ? resources[0] : null;
  return { ...metadata, guideEnabled: domain.enabled !== false || Boolean(documentation?.library), resources,
    githubRepository: primary?.githubRepository ?? null, release: primary?.release ?? { enabled: false, baseBranch: 'main', mergeMethod: 'squash' } };
}
export class DomainDirectory {
  constructor({ store, configured }) {
    this.store = store; this.configured = new Map(configured.map(domain => [domain.id, domain]));
    for (const domain of configured) {
      if (!store.list('domains').some(item => item.id === domain.id)) {
        const { resources, publishing, documentation, guideEnabled, ...metadata } = domain;
        store.create('domains', metadata, domain.id);
      }
    }
  }
  get(id) {
    const record = this.store.get('domains', id);
    const configured = this.configured.get(id);
    return hostConfig({ ...record, ...(configured ? { mode: configured.mode, executor: configured.executor,
      enabled: configured.enabled, disabledReason: configured.disabledReason, researchSources: configured.researchSources } : {}),
      publishing: configured?.publishing, resources: configured?.resources ?? [] }, configured?.documentation);
  }
  list() { return this.store.list('domains').map(record => this.get(record.id)); }
  create(input) {
    return this.store.create('domains', { companyId: 'personal', name: shortText(input.name, 'Domain name'), objective: shortText(input.objective, 'Objective', 4000, true), description: shortText(input.description, 'Description', 4000, true), archetype: 'Personal work', color: '#b3f68b', enabled: true, mode: 'private', executor: 'codex' }, `domain-${randomUUID()}`);
  }
  addSquad(domainId, input) {
    this.get(domainId);
    return this.store.create('squads', { domainId, name: shortText(input.name, 'Squad name'), objective: shortText(input.objective, 'Squad objective', 4000, true) });
  }
  repository(domainId, bindingId, { legacy = false } = {}) {
    const domain = this.get(domainId);
    const repositories = domain.resources.filter(resource => resource.kind === 'repository');
    const binding = bindingId ? repositories.find(resource => resource.id === bindingId) : legacy ? repositories.find(resource => resource.legacy) : repositories.length === 1 ? repositories[0] : null;
    if (!binding) throw new AppError(422, 'repository_required', repositories.length > 1 ? 'Select the repository binding for this work.' : 'This workflow needs a configured repository binding.');
    if (!binding.enabled) throw new AppError(422, 'binding_disabled', 'The selected repository binding is disabled.');
    return { ...domain, ...binding, id: domain.id, name: domain.name, repositoryBindingId: binding.id };
  }
}
