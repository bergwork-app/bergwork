#!/usr/bin/env node
/**
 * Pip’s Tower level audit: plays every pull order of every level headless (pips-tower-solver.mjs explore) and writes
 * pips-tower-analysis.json next to this file, which levels.test.mjs checks (non-trivial levels, a rising difficulty
 * curve, the stars that can be reached). Slow (a few minutes per level), so it runs on demand, not in the test suite:
 *   npm run analyze:pips                 every level (3 workers)
 *   npm run analyze:pips -- 12 13        only these levels (1-based), the rest of the file is kept
 * The test fails when a level changed since its entry was written; rerun this then.
 */
import { Worker, isMainThread, parentPort } from 'node:worker_threads';
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { createHash } from 'node:crypto';

const OUT = new URL('./pips-tower-analysis.json', import.meta.url);
/** What the analysis played (its name, hint, place and listed lines aside): a change to it makes the entry stale. */
export const levelHash = (level) => {
  const { name, hint, world, boss, lesson, solution, fails, ...play } = level;
  return createHash('sha1').update(JSON.stringify(play)).digest('hex').slice(0, 12);
};

if (isMainThread && process.argv[1] && import.meta.url.endsWith(process.argv[1].split('/').pop())) {
  const { LEVELS } = await import('../../../tools/js/games/pips-tower-levels.js');
  const only = process.argv.slice(2).map((n) => Number(n) - 1).filter((n) => n >= 0);
  const queue = only.length ? only : LEVELS.map((_, i) => i);
  const old = existsSync(OUT) ? JSON.parse(readFileSync(OUT, 'utf8')) : { levels: [] };
  const levels = old.levels.slice(0, LEVELS.length);
  const workers = Math.min(Number(process.env.WORKERS || 3), queue.length);
  const save = () => writeFileSync(OUT, JSON.stringify({ note: 'written by pips-tower-analyze.mjs; do not edit', levels }, null, 1) + '\n');
  await Promise.all(Array.from({ length: workers }, () => new Promise((done) => {
    const w = new Worker(new URL(import.meta.url));
    const next = () => { const i = queue.shift(); if (i == null) { w.terminate(); done(); } else w.postMessage(i); };
    w.on('message', (m) => {
      levels[m.i] = m;
      console.log(`${String(m.i + 1).padStart(2)} ${m.name.padEnd(18)} p ${m.pRandom.toFixed(3)}  min ${m.minPulls}  decisions ${m.decisions}  difficulty ${m.difficulty}  ★${m.stars}  ${(m.ms / 1000).toFixed(0)} s`);
      save();
      next();
    });
    w.on('error', (e) => { console.error(e); process.exitCode = 1; done(); });
    next();
  })));
} else if (!isMainThread) {
  const { PipsTowerSession } = await import('../../../tools/js/games/pips-tower.js');
  const { LEVELS } = await import('../../../tools/js/games/pips-tower-levels.js');
  const { explore, difficulty } = await import('./pips-tower-solver.mjs');
  parentPort.on('message', (i) => {
    const t = performance.now();
    const a = explore(PipsTowerSession, i);
    parentPort.postMessage({
      i, name: LEVELS[i].name, hash: levelHash(LEVELS[i]), controls: a.controls, pRandom: +a.pRandom.toFixed(4), minPulls: a.minPulls,
      decisions: a.decisions, bestLine: a.bestLine, firstWins: a.firstWins, stars: a.stars, difficulty: +difficulty(a).toFixed(2),
      nodes: a.nodes, truncated: a.truncated, ms: Math.round(performance.now() - t),
    });
  });
}
