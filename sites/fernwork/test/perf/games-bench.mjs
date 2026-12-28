#!/usr/bin/env node
/**
 * Games GPU benchmark: renders the busiest scene of each game back to back on the real GPU and compares the time per
 * frame with the budget in games-budget.json (the 2026-10-24 Fern Rangers figure). Run on a machine with a GPU:
 *   npm run bench:games            (serves the site itself on port 8799)
 *   npm run bench:games -- --update   (write the measured values as the new budget; only when they got faster)
 * Exit code 1 when a scene is more than 10 % over its budget.
 */
import '../support/not-a-test.mjs';
import { chromium } from 'playwright';
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const budgetFile = join(here, 'games-budget.json');
const budget = JSON.parse(readFileSync(budgetFile, 'utf8'));
const PORT = 8799;

// Scenes: scene id (the budget key), the game (defaults to the id), how to set it up in the page, and a label. Each
// leaves the scene in window.__glView.
const SCENES = [
  { id: 'fern-rangers', label: 'Fern Rangers, 100 soldiers, busy level', setup: `const g = __fwGames['fern-rangers']; await g.start(8); g.session.n = 100; g.session.syncSlots(true); g.session.weapon = 3; g.fastForward(16);` },
  // the shot-heavy worst case: 100 soldiers, the top weapon after fire-rate gates, the air full of tracers and sparks
  { id: 'fern-rangers-storm', game: 'fern-rangers', label: 'Fern Rangers, 100 soldiers, sun beam at triple fire rate', setup: `const g = __fwGames['fern-rangers']; await g.start(8); const s = g.session; s.n = 100; s.syncSlots(true); s.weapon = 4; s.rateMul = 3; s.hurt = () => false; g.fastForward(6);` },
  { id: 'pips-tower', label: "Pip's Tower, full tower with fluids", setup: `const g = __fwGames['pips-tower']; await g.start(10); g.session.pull(2); g.fastForward(2);` },
];

const server = spawn('python3', [join(root, 'serve.py'), String(PORT)], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));
const browser = await chromium.launch({ args: ['--enable-gpu', '--ignore-gpu-blocklist', '--use-angle=gl'] });
const results = {};
let failed = false;
try {
  for (const sc of SCENES) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
    const game = sc.game || sc.id;
    await page.goto(`http://127.0.0.1:${PORT}/tools/games.html#${game}`);
    await page.waitForFunction((id) => window.__fwGames?.[id]?.gl, game, { timeout: 30000 });
    await page.evaluate(`(async()=>{${sc.setup} __fwGames[${JSON.stringify(game)}].closeHelp();})()`);
    await page.waitForTimeout(1500);
    await page.evaluate((id) => { __fwGames[id].session.update = () => {}; }, game);
    const gpu = await page.evaluate(() => {
      const v = window.__glView, r = v.renderer, gl = r.getContext(), px = new Uint8Array(4);
      const run = (n) => { const t = performance.now(); for (let i = 0; i < n; i++) { r.shadowMap.needsUpdate = (i & 1) === 0; r.render(v.scene, v.camera); } gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); return (performance.now() - t) / n; };
      run(5);
      const samples = [run(30), run(30), run(30)].sort((a, b) => a - b);
      const d = gl.getExtension('WEBGL_debug_renderer_info');
      return { ms: samples[1], gpu: d ? gl.getParameter(d.UNMASKED_RENDERER_WEBGL) : '?' };
    });
    const limit = budget.scenes[sc.id]?.ms;
    const over = limit ? gpu.ms > limit * 1.1 : false;
    failed ||= over;
    results[sc.id] = +gpu.ms.toFixed(2);
    console.log(`${over ? 'OVER' : 'ok  '}  ${sc.label}: ${gpu.ms.toFixed(2)} ms/frame (budget ${limit ?? '—'})  [${gpu.gpu}]`);
    await page.close();
  }
} finally {
  await browser.close();
  server.kill();
}
if (process.argv.includes('--update')) {
  for (const [id, ms] of Object.entries(results)) {
    if (!budget.scenes[id] || ms < budget.scenes[id].ms) budget.scenes[id] = { ms, measured: new Date().toISOString().slice(0, 10) };
  }
  writeFileSync(budgetFile, JSON.stringify(budget, null, 2) + '\n');
  console.log('budget updated where faster');
}
process.exit(failed ? 1 : 0);
