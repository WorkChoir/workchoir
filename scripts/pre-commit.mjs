import { access, realpath } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = await realpath(dirname(dirname(fileURLToPath(import.meta.url))));
function git(args) {
  const result = spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (result.error || result.status !== 0) throw new Error(result.stderr?.trim() || result.error?.message || 'Git inspection failed.');
  return result.stdout;
}
// Git hands a hook variables that name this repository, such as GIT_DIR and GIT_INDEX_FILE. The checks
// above need them. Verification must not inherit them, or the test fixtures would act on this repository.
function verificationEnv() {
  const local = new Set(git(['rev-parse', '--local-env-vars']).split('\n').filter(Boolean));
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !local.has(key)));
}
try {
  const repository = await realpath(git(['rev-parse', '--show-toplevel']).trim());
  const path = `:(top)${relative(repository, root).split('\\').join('/')}`;
  const staged = git(['diff', '--cached', '--name-only', '-z', '--', path]).split('\0').filter(Boolean);
  if (staged.length) {
    const unstaged = new Set(git(['diff', '--name-only', '-z', '--', path]).split('\0').filter(Boolean));
    if (unstaged.size) throw new Error('Home Lab has unstaged tracked changes, including possibly partially staged files. Stage the complete reviewed application change before verification, so checked dependencies match the commit.');
    const untracked = git(['ls-files', '--others', '--exclude-standard', '-z', '--', path]).split('\0').filter(Boolean);
    if (untracked.length) throw new Error('Home Lab has nonignored untracked files that could affect verification. Review and stage intended source files, or move unrelated files outside the application before retrying.');
    try { await access(join(root, 'node_modules/eslint/bin/eslint.js')); }
    catch { throw new Error('Home Lab verification needs its locked development dependencies. Run npm ci in the Home Lab directory, then retry.'); }
    console.log('Checking the staged Home Lab change with npm run verify.');
    const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'verify'], { cwd: root, env: verificationEnv(), stdio: 'inherit' });
    if (result.error || result.status !== 0) process.exitCode = result.status || 1;
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
