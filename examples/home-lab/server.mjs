import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createWorkChoir } from 'workchoir';
import { demoProjects, productExamples } from './catalog.mjs';

const assets = new Map([['/', new URL('./public/index.html', import.meta.url)]]);
assets.set('/workchoir.svg', new URL('../../docs/workchoir.svg', import.meta.url));
for (const name of ['app.js', 'inbox.js', 'inbox.css', 'outcome-checks.js', 'outcome-checks.css', 'setup.js', 'setup.css', 'organization.js', 'cookout.js', 'organization.css', 'backlog.js', 'backlog.css', 'team-tools.js', 'team-tools.css', 'starter-teams.js', 'starter-teams.css', 'conversations.js', 'conversations.css', 'persistent.js', 'delivery.js', 'work-graph.js', 'work-graph.css', 'graph-model.js', 'styles.css', 'workspace.js', 'planning.js', 'guide.js', 'documentation.js',
  'lifecycle.js', 'workspace.css', 'documentation.css']) {
  assets.set('/' + name, new URL('./public/' + name, import.meta.url));
}

export function createHomeLab(options = {}) {
  const configPath = options.configPath ?? process.env.HOMELAB_CONFIG;
  return createWorkChoir({
    ...options,
    assets, configPath, productExamples,
    demoDomains: configPath ? [] : demoProjects,
    dataDir: options.dataDir ?? process.env.HOMELAB_DATA_DIR ?? fileURLToPath(new URL('../../.home-lab', import.meta.url)),
    port: options.port ?? Number(process.env.HOMELAB_PORT ?? 4318),
    temporal: {
      ...options.temporal,
      address: options.temporal?.address ?? process.env.HOMELAB_TEMPORAL_ADDRESS,
      namespace: options.temporal?.namespace ?? process.env.HOMELAB_TEMPORAL_NAMESPACE ?? 'home-lab'
    }
  });
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const app = await createHomeLab();
    console.log(`Home Lab is running at ${app.url}`);
    console.log('Local preparation, review, patch application and approved GitHub release observation. Press Ctrl+C to stop.');
    for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { app.close().then(() => process.exit(0)); });
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
