// A unit suite takes its place in the machine's queue by itself (coordinator, 2026-12-22: two suites with all threads ran
// at once on the laptop, one of them past `heavy`, load 52). On a machine with `heavy` (~/.agents/bin/heavy, one queue
// for every agent) a run that is not inside it yet starts itself again there, one Fernwork suite at a time, with as many
// threads as are free. Without `heavy` (another machine, GitHub, the Oracle job) nothing changes.
import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const LOCKED = 'FW_SUITE_LOCKED';

/** The `heavy` of this machine, or null. */
export function heavyPath(env = process.env, exists = existsSync) {
  return [...(env.PATH ?? '').split(path.delimiter).filter(Boolean).map(dir => path.join(dir, 'heavy')),
    path.join(env.HOME ?? os.homedir(), '.agents', 'bin', 'heavy')].find(file => exists(file)) ?? null;
}

const fromProc = pid => {
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
    return { parent: Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1]), args: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') };
  } catch { return null; }
};

/** Whether a process above this one is `heavy` (a script: its path is the first or second word of the command line). */
export function insideHeavy(pid = process.ppid, look = fromProc) {
  for (let depth = 0; pid > 1 && depth < 64; depth += 1) {
    const entry = look(pid);
    if (!entry) return false;
    if (entry.args.slice(0, 2).some(word => path.basename(word) === 'heavy')) return true;
    pid = entry.parent;
  }
  return false;
}

/** Threads for a suite: the ones other work leaves free, but at least a quarter, so it still comes to an end. */
export const freeThreads = (threads = os.availableParallelism(), load = os.loadavg()[0]) =>
  Math.max(1, Math.ceil(threads / 4), Math.min(threads, Math.floor(threads - load)));

/**
 * Call first in a suite's script. Returns null where there is no queue, else the number of threads to use; when the
 * script is not in the queue yet, it runs itself again there and ends with that result.
 */
export function anstellen(label) {
  const heavy = process.platform === 'linux' ? heavyPath() : null;
  if (!heavy) return null;
  if (process.env[LOCKED] === '1') return freeThreads();
  // First the place, then the lock: who holds the lock is running, so nobody waits for a place while holding it.
  const lock = path.join(os.homedir(), '.agent-locks', 'fernwork-suite.lock');
  const again = ['flock', lock, process.execPath, ...process.argv.slice(1)];
  const priority = process.env.FW_HEAVY_PRIORITY ? ['--priority', process.env.FW_HEAVY_PRIORITY] : [];
  const [command, ...args] = insideHeavy() ? again : [heavy, ...priority, '--label', label, '--', ...again];
  if (command === heavy) console.error(`${label}: waiting for a place (heavy --status shows the queue)`);
  const run = spawnSync(command, args, { stdio: 'inherit', env: { ...process.env, [LOCKED]: '1' } });
  if (run.error) { console.error(`${label}: ${run.error.message}`); process.exit(1); }
  process.exit(run.status ?? 1);
}
