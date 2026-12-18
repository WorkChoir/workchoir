import { access, chmod, readdir, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = await realpath(dirname(dirname(fileURLToPath(import.meta.url))));
function git(args, allowed = [0]) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.error || !allowed.includes(result.status)) throw new Error(result.stderr?.trim() || result.error?.message || 'Git configuration failed.');
  return result.stdout.trim();
}
try {
  const repository = await realpath(git(['rev-parse', '--show-toplevel']));
  const hookDirectory = join(root, '.githooks');
  const existing = git(['config', '--get', 'core.hooksPath'], [0, 1]);
  if (existing && resolve(repository, existing) !== hookDirectory) throw new Error('A different hooks directory is configured. Integrate the Home Lab hook explicitly; the installer will not replace it.');
  if (!existing) {
    const defaultHooks = resolve(root, git(['rev-parse', '--git-path', 'hooks']));
    let entries;
    try { entries = await readdir(defaultHooks, { withFileTypes: true }); }
    catch (error) { if (error.code !== 'ENOENT') throw error; entries = []; }
    for (const entry of entries) {
      if (entry.name.endsWith('.sample') || (!entry.isFile() && !entry.isSymbolicLink())) continue;
      let executable = false;
      try { await access(join(defaultHooks, entry.name), constants.X_OK); executable = true; }
      catch { /* Non-executable files are not active Git hooks. */ }
      if (executable) throw new Error(`An active default Git hook (${entry.name}) exists. Integrate the Home Lab hook explicitly; the installer will not replace it.`);
    }
  }
  await chmod(join(hookDirectory, 'pre-commit'), 0o755);
  const hookPath = relative(repository, hookDirectory).split('\\').join('/');
  git(['config', '--local', 'core.hooksPath', hookPath]);
  console.log(`Installed repository-local pre-commit hook: ${hookPath}`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
