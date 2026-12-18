const args = process.argv.slice(2);
const allowed = new Set(['--all', '--live', '--auth', '--json', '--config', '--help']);
let configPath = process.env.HOMELAB_CONFIG;
let invalid = false;
for (let index = 0; index < args.length; index++) {
  if (!allowed.has(args[index])) { invalid = true; break; }
  if (args[index] === '--config') {
    configPath = args[++index];
    if (!configPath || configPath.startsWith('--')) { invalid = true; break; }
  }
}
if (invalid || args.includes('--help')) {
  console.log('Usage: npm run doctor -- [--all] [--live] [--auth] [--config /absolute/private-config.json] [--json]\nDefault checks local demo prerequisites. --live checks Codex flags. --auth adds login status. --all includes both plus Docker, Temporal and workflow state. Use the same HOMELAB_CONFIG, HOMELAB_DATA_DIR, HOMELAB_TEMPORAL_ADDRESS and optional HOMELAB_TEMPORAL_NAMESPACE as the server. No model or GitHub request is made.');
  process.exitCode = invalid ? 2 : 0;
} else {
  const [major, minor] = process.versions.node.split('.').map(Number);
  if (major < 22 || major === 22 && minor < 13) {
    console.error('Home Lab requires Node.js 22.13 or newer. Upgrade Node before running these prerequisite checks.');
    process.exit(1);
  }
  const { inspectEnvironment } = await import('../lib/doctor.mjs');
  const report = await inspectEnvironment({ all: args.includes('--all'), live: args.includes('--live'), auth: args.includes('--auth'), configPath });
  if (args.includes('--json')) console.log(JSON.stringify(report, null, 2));
  else {
    console.log(`Home Lab ${report.mode}: ${report.ok ? 'prerequisite checks passed' : 'prerequisites need attention'}`);
    for (const check of report.checks) console.log(`${check.status.toUpperCase()} ${check.id}: ${check.message}`);
  }
  process.exitCode = report.ok ? 0 : 1;
}
