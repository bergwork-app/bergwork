/**
 * Ends a test file that hangs, so that a run gets red with its name instead of holding its place on the machine.
 * On 2026-12-24 one file waited for two hours (a forgotten process held a pipe open): `node --test` waits for ever then, with
 * `--test-timeout` too, which ends tests, not files.
 *
 * A file hangs when it and all processes it started have used no computing time for `idleS`, or when it runs for `mostS`. A slow
 * file on an overloaded machine still computes. Time the machine slept does not count. Linux only (/proc); elsewhere nothing is watched.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const read = file => { try { return readFileSync(file, 'utf8'); } catch { return ''; } };
const list = dir => { try { return readdirSync(dir); } catch { return []; } };
const childrenOf = pid => list(`/proc/${pid}/task`).flatMap(task => read(`/proc/${pid}/task/${task}/children`).split(' ').filter(Boolean).map(Number));
const treeOf = pid => [pid, ...childrenOf(pid).flatMap(treeOf)];
/** Computing time in ticks (1/100 s): its own and that of the children it has waited for. */
const ticks = pid => read(`/proc/${pid}/stat`).split(') ').at(-1).split(' ').slice(11, 15).reduce((sum, value) => sum + (Number(value) || 0), 0);
const fileOf = (pid, cwd) => { const file = read(`/proc/${pid}/cmdline`).split('\0').findLast(arg => /\.test\.[cm]?[jt]s$/.test(arg)); return file ? path.relative(cwd, path.resolve(cwd, file)) : ''; };
const kill = pid => { try { process.kill(pid, 'SIGKILL'); } catch { /* gone already */ } };

// Account for one sample. Small changes in CPU time accumulate until they count as progress.
export function checkProgress(entry, used, passed, idleS, mostS) {
  entry.ran += passed;
  entry.idle += passed;
  if (Math.abs(used - entry.used) >= 20) { entry.used = used; entry.idle = 0; }
  if (entry.idle >= idleS) return `has done nothing for ${Math.round(entry.idle)} s`;
  return entry.ran >= mostS ? `runs for ${Math.round(entry.ran)} s` : '';
}

/** Watches the test files `runner` (a running `node --test`) starts. `hung` fills with { file, why }; call `stop` when the run is over. */
export function watchTestFiles(runner, { cwd, idleS = 300, mostS = 1200, everyMs = 10_000, tell = console.error }) {
  const hung = [], seen = new Map();
  let last = Date.now();
  const look = () => {
    const now = Date.now(), passed = Math.min(now - last, everyMs * 3) / 1000;
    last = now;
    const running = childrenOf(runner.pid), files = running.length ? running : [runner.pid]; // no file left, but the run does not end: the runner itself
    for (const pid of seen.keys()) if (!files.includes(pid)) seen.delete(pid);
    for (const pid of files) {
      const tree = treeOf(pid), used = tree.reduce((sum, one) => sum + ticks(one), 0);
      const entry = seen.get(pid);
      if (!entry) { seen.set(pid, { used, idle: 0, ran: 0 }); continue; }
      const why = checkProgress(entry, used, passed, idleS, pid === runner.pid ? Infinity : mostS);
      if (!why) continue;
      const file = pid === runner.pid ? 'the test runner itself, after its last file' : fileOf(pid, cwd) || `process ${pid}`;
      hung.push({ file, why });
      tell(`test-known: HANGS: ${file} ${why}; stopped`);
      tree.reverse().forEach(kill);
      seen.delete(pid);
    }
  };
  const timer = process.platform === 'linux' ? setInterval(look, everyMs) : null;
  return { hung, stop: () => clearInterval(timer) };
}
