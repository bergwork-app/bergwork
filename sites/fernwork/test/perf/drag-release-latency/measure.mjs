// Release-latency harness for Fernwork PDF Tools (report: interne Notiz 2026-10-29-release-latency).
// Real mouse: press, hold 300 ms, drag 1 s, release. Pixel truth comes from CDP
// screencast frames (analysed by analyse.py); state milestones from an in-page rAF sampler.
// Needs a running `python3 serve.py <port>`.
//
// node test/perf/drag-release-latency/measure.mjs --pdf <file> --mode sw|intel|nvidia --runs 4 \
//   --out <dir> [--port 8765] [--match "<line prefix>"] [--screencast 0] [--profile 1 --profileRun 0]
// python3 test/perf/drag-release-latency/analyse.py <dir>   (per run: see the column list in analyse.py)
// Modes: sw = SwiftShader; intel / nvidia = --use-angle=gl-egl (nvidia selects NVIDIA's EGL vendor library).
// Run Chromium with WAYLAND_DISPLAY unset so nothing reaches a real display.
import '../../support/not-a-test.mjs';
import { chromium } from 'playwright-core';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const argv = Object.fromEntries(process.argv.slice(2).reduce((pairs, value, index, all) => {
  if (value.startsWith('--')) pairs.push([value.slice(2), all[index + 1]?.startsWith('--') ? '1' : all[index + 1]]);
  return pairs;
}, []));
const pdf = argv.pdf;
const mode = argv.mode || 'sw';
const runs = Number(argv.runs || 3);
const port = Number(argv.port || 8765);
const out = argv.out || 'test/artifacts/drag-release-latency/runs/tmp';
const screencast = argv.screencast !== '0';
const dragDx = Number(argv.dx || 110), dragDy = Number(argv.dy || 46);
mkdirSync(out, { recursive: true });

const nvidiaEnv = { __EGL_VENDOR_LIBRARY_FILENAMES: '/usr/share/glvnd/egl_vendor.d/10_nvidia.json' };
const modes = {
  sw: { args: [] },
  intel: { args: ['--enable-gpu', '--use-angle=gl-egl', '--ignore-gpu-blocklist'] },
  nvidia: { args: ['--enable-gpu', '--use-angle=gl-egl', '--ignore-gpu-blocklist'], env: nvidiaEnv },
};
const config = modes[mode];
const profilePort = argv.profile ? 9339 : 0;
const browser = await chromium.launch({ headless: true,
  args: [...config.args, ...(profilePort ? [`--remote-debugging-port=${profilePort}`] : [])],
  env: { ...process.env, WAYLAND_DISPLAY: '', DISPLAY: '', ...(config.env || {}) } });
const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const page = await context.newPage();
const consoleLines = [];
page.on('console', message => {
  const text = message.text();
  if (/drag release|atomic|waiting for page|DBG|\[pdf\]/i.test(text)) consoleLines.push({ at: Date.now(), type: message.type(), text: text.slice(0, 600) });
});
await page.addInitScript(() => {
  window.__fernworkPdfDebug = true;
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
  const epoch = () => performance.timeOrigin + performance.now();
  const lat = { events: [], samples: [], worker: [], active: false, last: '' };
  window.__lat = lat;
  for (const type of ['pointerdown', 'pointerup', 'keydown']) {
    window.addEventListener(type, event => lat.events.push({ type, at: epoch(), key: event.key || '' }), true);
  }
  const original = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (message, ...rest) {
    if (!this.__latObserved) {
      this.__latObserved = true;
      this.addEventListener('message', event => {
        const data = event.data;
        if (typeof data?.requestId !== 'string') return;
        const post = lat.worker.find(entry => entry.requestId === data.requestId);
        if (post && !post.replyAt) { post.replyAt = epoch(); post.ok = data.ok !== false;
          if (post.type === 'applyTransaction') { post.timing = data.result?.diagnostics?.timing || null; post.error = data.error?.message || ''; } }
      });
    }
    if (typeof message?.requestId === 'string' && lat.active) {
      lat.worker.push({ requestId: message.requestId, type: String(message.type || ''), at: epoch() });
    }
    return original.call(this, message, ...rest);
  };
  const sample = () => {
    if (lat.active) {
      const pageId = lat.pageId;
      const sheet = pageId ? document.querySelector(`.oo-pdf-sheet[data-page-id="${CSS.escape(pageId)}"]`) : null;
      const surface = sheet?.querySelector('.oo-pdf-page-surface');
      const comp = document.querySelector('.oo-pdf-drag-composition');
      let compState = 'none';
      if (comp) {
        const layers = [...comp.querySelectorAll('.oo-pdf-drag-composition-layer')];
        const dest = comp.querySelector('.oo-pdf-drag-composition-window.is-destination');
        compState = layers.length >= 3 && layers.every(layer => layer.width > 0) &&
          dest && getComputedStyle(dest).display !== 'none' ? 'native-dest' : 'native-nodest';
      }
      const outline = document.querySelector('.oo-pdf-release-outline') ? 'outline' : '';
      const status = [...document.querySelectorAll('.oo-pdf-drag-preview-status,[role="status"]')]
        .map(node => node.textContent.trim()).filter(Boolean).join(' / ').slice(0, 120);
      const preview = window.__fernworkPdfDragPreview;
      const runtime = window.__fernworkPdfDebugRuntime;
      const state = {
        rev: Number(window.__fernworkPdfSession?.revision ?? -1),
        shown: Number(surface?.dataset.shownRevision ?? -1),
        prepared: Number(surface?.dataset.preparedRevision ?? -1),
        comp: compState, outline,
        preview: preview ? `${preview.previewKind}:${preview.ready ? 'ready' : 'pending'}:${preview.reason || ''}` : '',
        holds: Number(runtime?.atomicHoldHandles?.size ?? -1),
        status,
      };
      const key = JSON.stringify(state);
      if (key !== lat.last) { lat.last = key; lat.samples.push({ at: epoch(), ...state }); }
    }
    requestAnimationFrame(sample);
  };
  requestAnimationFrame(sample);
});

// Raw CDP for the PDFium worker (Playwright cannot profile dedicated workers).
async function workerProfiler() {
  const version = await (await fetch(`http://127.0.0.1:${profilePort}/json/version`)).json();
  const socket = new WebSocket(version.webSocketDebuggerUrl);
  await new Promise(resolve => socket.addEventListener('open', resolve, { once: true }));
  let id = 0; const pending = new Map();
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id); }
  });
  const send = (method, params = {}, sessionId) => new Promise(resolve => {
    const messageId = ++id; pending.set(messageId, resolve);
    socket.send(JSON.stringify({ id: messageId, method, params, ...(sessionId ? { sessionId } : {}) }));
  });
  const { result } = await send('Target.getTargets');
  const workers = result.targetInfos.filter(info => info.type === 'worker');
  console.error('worker targets', JSON.stringify(workers.map(t => t.url)));
  const sessions = [];
  for (const worker of workers) {
    const attached = await send('Target.attachToTarget', { targetId: worker.targetId, flatten: true });
    const sessionId = attached.result.sessionId;
    await send('Profiler.enable', {}, sessionId);
    await send('Profiler.setSamplingInterval', { interval: 250 }, sessionId);
    sessions.push({ sessionId, url: worker.url });
  }
  return {
    start: () => Promise.all(sessions.map(entry => send('Profiler.start', {}, entry.sessionId))),
    stop: async () => {
      const profiles = [];
      for (const entry of sessions) profiles.push((await send('Profiler.stop', {}, entry.sessionId)).result.profile);
      socket.close();
      // Busiest profile first.
      return profiles.sort((a, b) => b.samples.filter(s => s !== a.nodes[0].id).length -
        a.samples.filter(s => s !== b.nodes[0].id).length)
        .map(profile => ({ profile, idle: profile.nodes.find(n => n.callFrame.functionName === '(idle)')?.id }))
        .sort((a, b) => b.profile.samples.filter(s => s !== b.idle).length - a.profile.samples.filter(s => s !== a.idle).length)[0].profile;
    },
  };
}

const base = `http://127.0.0.1:${port}`;
await page.goto(`${base}/tools/pdf-tools#organize`);
await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell') &&
  (!!document.querySelector('.oo-pdf-empty') || !!document.querySelector('.oo-pdf-topbar')));
const renderer = await page.evaluate(() => {
  const gl = document.createElement('canvas').getContext('webgl2');
  const ext = gl?.getExtension('WEBGL_debug_renderer_info');
  return ext ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL) : 'none';
});
const openedAt = Date.now();
await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(pdf);
await page.waitForFunction(() => {
  const canvas = document.querySelector('.oo-pdf-sheet canvas');
  return !!canvas && canvas.width > 0;
}, undefined, { timeout: 120_000 });
const openMs = Date.now() - openedAt;
const main = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
if (await main.getAttribute('aria-pressed') !== 'true') await main.click();
await page.waitForFunction(() => document.querySelectorAll('.oo-pdf-textbox[data-source-id]').length > 0,
  undefined, { timeout: 120_000 });
const textReadyMs = Date.now() - openedAt;
await page.waitForTimeout(Number(argv.settle || 4000));

const settled = async (revisionBefore, timeoutMs) => page.waitForFunction(({ revisionBefore }) => {
  const lat = window.__lat;
  const rev = Number(window.__fernworkPdfSession?.revision ?? -1);
  const sheet = document.querySelector(`.oo-pdf-sheet[data-page-id="${CSS.escape(lat.pageId || '')}"]`);
  const shown = Number(sheet?.querySelector('.oo-pdf-page-surface')?.dataset.shownRevision ?? -1);
  return rev > revisionBefore && shown >= rev &&
    !document.querySelector('.oo-pdf-drag-composition,.oo-pdf-release-outline');
}, { revisionBefore }, { timeout: timeoutMs, polling: 100 }).then(() => true, () => false);

const used = new Set();
const results = [];
for (let run = 0; run < runs; run += 1) {
  // Pick a visible text object near the viewport centre whose moved destination stays visible.
  const target = await page.evaluate(({ used, dragDx, dragDy, match }) => {
    const viewport = document.querySelector('.oo-pdf-viewport').getBoundingClientRect();
    const nodes = [...document.querySelectorAll('.oo-pdf-textbox[data-source-id]:not(.is-invisible-text)')];
    const scored = nodes.map(node => {
      const box = node.getBoundingClientRect();
      const valid = !used.includes(node.dataset.sourceId) && (node.dataset.sourceText || '').trim().length >= 4 &&
        (!match || (node.dataset.sourceText || '').startsWith(match)) &&
        box.width >= 24 && box.width <= 520 && box.height >= 6 && box.height <= 60 &&
        box.left > viewport.left + 20 && box.right + dragDx < viewport.right - 40 &&
        box.top > viewport.top + 30 && box.bottom + dragDy < viewport.bottom - 30;
      const cx = box.left + box.width / 2, cy = box.top + box.height / 2;
      return { node, box, score: valid ? Math.hypot(cx - (viewport.left + viewport.width / 2),
        cy - (viewport.top + viewport.height * 0.45)) : Infinity };
    }).filter(entry => Number.isFinite(entry.score)).sort((a, b) => a.score - b.score);
    const chosen = scored[0];
    if (!chosen) return null;
    const sheet = chosen.node.closest('.oo-pdf-sheet[data-page-id]');
    window.__lat.pageId = sheet?.dataset.pageId || '';
    return { sourceId: chosen.node.dataset.sourceId, text: (chosen.node.dataset.sourceText || '').slice(0, 40),
      box: { x: chosen.box.x, y: chosen.box.y, w: chosen.box.width, h: chosen.box.height },
      pageId: window.__lat.pageId };
  }, { used: [...used], dragDx, dragDy, match: run === 0 ? (argv.match || "") : "" });
  if (!target) { results.push({ run, error: 'no-target' }); break; }
  used.add(target.sourceId);
  const revisionBefore = await page.evaluate(() => Number(window.__fernworkPdfSession?.revision ?? -1));
  const frames = [];
  let cdp = null;
  if (screencast) {
    cdp = await context.newCDPSession(page);
    cdp.on('Page.screencastFrame', frame => {
      frames.push({ ts: frame.metadata.timestamp * 1000, data: frame.data });
      cdp.send('Page.screencastFrameAck', { sessionId: frame.sessionId }).catch(() => {});
    });
    await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 90, everyNthFrame: 1 });
  }
  await page.evaluate(() => { const lat = window.__lat; lat.events = []; lat.samples = []; lat.worker = []; lat.last = ''; lat.active = true; });
  await page.waitForTimeout(400);
  const start = { x: target.box.x + Math.min(target.box.w / 2, 30), y: target.box.y + target.box.h / 2 };
  const profiler = profilePort && run === Number(argv.profileRun || 1) ? await workerProfiler() : null;
  if (profiler) await profiler.start();
  await page.mouse.move(start.x, start.y);
  await page.waitForTimeout(150);
  await page.mouse.down();
  await page.waitForTimeout(300);
  const dragStarted = Date.now();
  for (let step = 1; step <= 60; step += 1) {
    const due = dragStarted + step * (1000 / 60);
    await page.mouse.move(start.x + dragDx * step / 60, start.y + dragDy * step / 60);
    const wait = due - Date.now();
    if (wait > 0) await new Promise(resolve => setTimeout(resolve, wait));
  }
  await page.mouse.up();
  const ok = await settled(revisionBefore, Number(argv.timeout || 45000));
  await page.waitForTimeout(1500);
  if (profiler) writeFileSync(path.join(out, `worker-run-${run}.cpuprofile`), JSON.stringify(await profiler.stop()));
  if (cdp) { await cdp.send('Page.stopScreencast').catch(() => {}); await cdp.detach().catch(() => {}); }
  const lat = await page.evaluate(() => { const lat = window.__lat; lat.active = false;
    return { events: lat.events, samples: lat.samples, worker: lat.worker }; });
  const runDir = path.join(out, `run-${run}`);
  mkdirSync(runDir, { recursive: true });
  frames.forEach((frame, index) => writeFileSync(path.join(runDir, `f${String(index).padStart(4, '0')}-${frame.ts.toFixed(1)}.jpg`), Buffer.from(frame.data, 'base64')));
  const record = { run, mode, renderer, pdf: path.basename(pdf), openMs, textReadyMs, target, start,
    delta: { dx: dragDx, dy: dragDy }, revisionBefore, settled: ok, frameCount: frames.length, ...lat };
  writeFileSync(path.join(runDir, 'timeline.json'), JSON.stringify(record, null, 1));
  results.push({ run, settled: ok, frames: frames.length });
  await page.waitForTimeout(800);
}
writeFileSync(path.join(out, 'console.json'), JSON.stringify(consoleLines, null, 1));
console.log(JSON.stringify({ mode, renderer, pdf: path.basename(pdf), results }));
await browser.close();
