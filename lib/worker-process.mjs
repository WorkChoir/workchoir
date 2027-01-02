import { execFileSync } from 'node:child_process';

// A process ID can be reused after the worker exits. Its start time tells the
// original process apart from a later one. A fixed locale and time zone keep
// the value comparable after a restart.
function startedAt(pid) {
  try {
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { encoding: 'utf8', timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'], env: { PATH: process.env.PATH, LC_ALL: 'C', TZ: 'UTC' } }).trim() || null;
  } catch { return null; }
}

// Workers lead their own process group. Windows has no equivalent to inspect.
export function describeProcess(pid) {
  return process.platform === 'win32' || !Number.isInteger(pid) ? null : { group: pid, startedAt: startedAt(pid) };
}

// Only positive evidence counts as gone. A group that outlived its leader, or
// a leader that cannot be identified, still counts as running.
export function processGone({ group, startedAt: original }) {
  try { process.kill(-group, 0); }
  catch (error) { if (error.code === 'ESRCH') return true; }
  const current = startedAt(group);
  return Boolean(original && current && current !== original);
}
