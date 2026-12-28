/** Full-frame, read-only comparison harness for the Fernworld conversion.
 * Runs unchanged legacy or new game trees. No budget updates, no game mutations on disk.
 * Example: node test/perf/fernworld-bench.mjs --root /path/to/checkout --out /path/to/result.json
 * Includes simulation, animation, scenery, shadows and GPU completion in real RAF callbacks.
 * gl.finish deliberately measures completed work; results are NOT ordinary browser FPS.
 */
import '../support/not-a-test.mjs';
import { chromium } from '@playwright/test';
import { spawn, execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const argv = process.argv.slice(2);
const value = (key, fallback) => argv.includes(key) ? argv[argv.indexOf(key) + 1] : fallback;
const root = resolve(value('--root', fileURLToPath(new URL('../..', import.meta.url))));
const output = resolve(value('--out', 'test/artifacts/fernworld-full-frame.json'));
const samples = Number(value('--samples', '180'));
const port = Number(value('--port', '8829'));
const software = argv.includes('--software');
const warmup = Number(value('--warmup', software ? '5' : '60'));
const only = value('--only', '').split(',').filter(Boolean);
const scenes = [
  ...['fern-rangers', 'pips-tower', 'momo', 'tanks'].map(game => ({ id: `${game}-overworld`, game, menu: true })),
  { id: 'fern-rangers', game: 'fern-rangers', setup: `await g.start(8); const s=g.session; s.n=100; s.syncSlots(true); s.weapon=3; s.hurt=()=>false; g.fastForward(16);` },
  { id: 'fern-rangers-storm', game: 'fern-rangers', setup: `await g.start(8); const s=g.session; s.n=100; s.syncSlots(true); s.weapon=4; s.rateMul=3; s.hurt=()=>false; g.fastForward(6);` },
  { id: 'pips-tower', game: 'pips-tower', setup: `await g.start(10); g.session.pull(2); g.fastForward(2);` },
  { id: 'momo-crowd', game: 'momo', setup: `await g.start(39); const s=g.session; s.hp=s.maxHp=100000; s.autoPick=true; s.kit=0; g.fastForward(10); const kinds=['zorbling','klonkbot','zipper','shield','blorb','spitter','buzzbot']; while(s.en.n<160){const i=s.en.n,a=i*2.399963,r=4+(i%19)*.55,e=s.spawnEnemy(kinds[i%kinds.length],s.x+Math.cos(a)*r,s.y+Math.sin(a)*r,false); if(!e)break; e.hp=e.maxHp=100000;} ` },
  { id: 'tanks-late', game: 'tanks', setup: `await g.start(42); const s=g.session; s.player.hp=100000; for (const t of s.tanks) if(t.team===1) t.cd=0.1; g.fastForward(2);` },
];
await mkdir(dirname(output), { recursive: true });
const server = spawn('python3', [resolve(root, 'serve.py'), String(port)], { cwd: root, stdio: 'ignore' });
let browser;
const report = { root, commit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), date: new Date().toISOString(), software, warmup, viewport: [1440, 900], methodology: 'Actual RAF callback including game simulation and rendering; GPU drained via gl.finish. Same instrumentation required for comparison. No budget changes. Momo crowd is populated to 160 high-health enemies to sustain the same stress load.', results: [] };
try {
  for (let i=0; i<50; i++) {
    if (server.exitCode !== null) throw new Error(`Server failed: ${server.exitCode}`);
    try { if ((await fetch(`http://127.0.0.1:${port}/tools/games.html`)).ok) break; } catch {}
    await new Promise(r=>setTimeout(r,100));
  }
  browser = await chromium.launch({ headless: true, args: ['--ozone-platform=headless', '--enable-gpu', '--ignore-gpu-blocklist', ...(software ? ['--use-angle=swiftshader-webgl', '--enable-unsafe-swiftshader'] : ['--use-angle=gl'])] });
  for (const spec of scenes.filter(s => !only.length || only.includes(s.id))) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
    const errors=[];
    page.on('pageerror', e=>errors.push(String(e)));
    await page.addInitScript(() => {
      localStorage.setItem('oo-cookie-dismissed-v1','1');
      const contexts = new Map();
      const originalGet = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function(...args) {
        const gl = originalGet.apply(this,args);
        if (gl && /webgl/.test(args[0]) && !contexts.has(gl)) {
          const counts={draws:0,pixel:new Uint8Array(4)}; contexts.set(gl,counts);
          for (const name of ['drawArrays','drawElements','drawArraysInstanced','drawElementsInstanced']) {
            if (!gl[name]) continue;
            const fn=gl[name].bind(gl); gl[name]=(...a)=>{counts.draws++; return fn(...a);};
          }
        }
        return gl;
      };
      const raf = window.requestAnimationFrame.bind(window);
      window.__frameProbe={active:false,frames:[],warmup:60};
      window.requestAnimationFrame = cb => raf(t=>{
        const p=window.__frameProbe;
        if (!p.active) return cb(t);
        for (const count of contexts.values()) count.draws=0;
        const begin=performance.now(); cb(t);
        let draws=0;
        for(const [gl,count] of contexts) if(count.draws){gl.finish();gl.readPixels(0,0,1,1,gl.RGBA,gl.UNSIGNED_BYTE,count.pixel);draws+=count.draws;}
        if(draws){const frame={ms:performance.now()-begin,draws}; if(p.warmup>0)p.warmup--; else p.frames.push(frame);}
      });
    });
    await page.goto(`http://127.0.0.1:${port}/tools/games.html#${spec.game}`, { waitUntil: 'networkidle' });
    await page.waitForFunction(id=>window.__fwGames?.[id]?.gl && window.__fwGames[id].overworld && window.__fwGames[id].overworld.loaded !== false, spec.game, { timeout: 45000 });
    if(spec.setup) await page.evaluate(async({game,setup})=>{ const g=window.__fwGames[game]; await eval(`(async()=>{${setup}})()`); g.closeHelp(); },spec);
    await page.waitForTimeout(1200);
    const before = await page.evaluate(({game,menu})=>{
      const g=window.__fwGames[game],v=menu?window.__owView:window.__glView,gl=v.renderer.getContext();
      const ext=gl.getExtension('WEBGL_debug_renderer_info');
      return {screen:g.screen, gpu:ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):'unknown', canvas:[gl.drawingBufferWidth,gl.drawingBufferHeight], perf:g.perf(), population:g.session?.en?.n??g.session?.tanks?.length??g.session?.n??null};
    },spec);
    if(before.screen !== (spec.menu?'menu':'play')) throw new Error(`${spec.id} did not enter intended scene: ${before.screen}`);
    if (!software && /swiftshader|llvmpipe|software/i.test(before.gpu)) throw new Error(`Hardware benchmark got ${before.gpu}`);
    await page.evaluate(n=>{window.__frameProbe.warmup=n;window.__frameProbe.active=true;},warmup);
    try {
      await page.waitForFunction(n=>window.__frameProbe.frames.length>=n,samples,{timeout:90000});
    } catch(error) {
      const diagnostic=await page.evaluate(id=>({probe:window.__frameProbe,screen:window.__fwGames[id].screen,help:window.__fwGames[id].helpOpen,choice:window.__fwGames[id].session?.choice,result:window.__fwGames[id].session?.result}),spec.game);
      await writeFile(resolve(dirname(output),`${spec.id}-failure.json`),JSON.stringify({diagnostic,errors},null,2));
      await page.screenshot({path:resolve(dirname(output),`${spec.id}-failure.png`)});
      throw error;
    }
    const result=await page.evaluate(({game,menu,n})=>{
      window.__frameProbe.active=false;
      const frames=window.__frameProbe.frames.slice(0,n), a=frames.map(f=>f.ms).sort((a,b)=>a-b);
      const g=window.__fwGames[game], v=menu?window.__owView:window.__glView;
      return { p50:a[Math.floor(a.length*.5)], p95:a[Math.floor(a.length*.95)], max:a.at(-1), mean:a.reduce((x,y)=>x+y,0)/a.length, samples:a.length, drawCallsMean:frames.reduce((s,f)=>s+f.draws,0)/frames.length, memory:v.renderer.info.memory, finalPerf:g.perf(), finalScreen:g.screen, frames };
    },{...spec,n:samples});
    await page.screenshot({path:resolve(dirname(output),`${spec.id}.png`)});
    report.results.push({id:spec.id,...before,...result,errors});
    await writeFile(output,JSON.stringify(report,null,2)+'\n');
    console.log(JSON.stringify({id:spec.id,p50:result.p50,p95:result.p95,drawCalls:result.drawCallsMean,gpu:before.gpu,screen:result.finalScreen,errors}));
    await page.close();
  }
} finally {
  await browser?.close(); server.kill();
}
