#!/usr/bin/env node
// Text-edit commit latency harness.
//
// Opens each PDF, switches to Select, retypes the first few prose lines
// ("Neu " inserted at the start, Ctrl+Enter) and reports, per commit:
//   - commitMs: in-page time from the Ctrl+Enter keydown to the session
//     revision increment (rAF-observed, no Playwright polling in between),
//   - the worker requests issued during the commit with their round trip and
//     payload sizes (checkpoint bytes, transaction), captured by wrapping the
//     page's Worker instances,
//   - the worker's own transaction breakdown (diagnostics.timing).
//
// Usage (against a running `python3 serve.py <port>`):
//   PW_PORT=8765 node test/perf/text-edit-commit.mjs [pdf ...]
// Options (env):
//   FW_BUNDLE_DIR=/path/to/pdf-tools   serve /tools/vendor/pdf-tools/** from this
//                                      directory instead (base-vs-branch runs in
//                                      one server/one load condition)
//   FW_EDITS=4                          lines edited per file
//   FW_THINK_MS=1500                    idle time before each edit starts
//                                       (a user reading the next line)
//   FW_JSON=/tmp/out.json               write the raw result
//   FW_CPU_PROFILE=/tmp/dir             record main-thread and worker CPU
//                                       profiles per commit (build with
//                                       FERNWORK_BUNDLE_MINIFY=0 for names);
//                                       FW_VERBOSE=1 prints their summaries
//   FWBASE=http://host:port             full origin instead of PW_PORT
// Default PDFs are the 2026-09-24 audit files under /tmp/fw-eval2/pdfs.
import '../support/not-a-test.mjs';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { chromium } from 'playwright';

const BASE = process.env.FWBASE || `http://127.0.0.1:${process.env.PW_PORT || 8765}`;
const BUNDLE_DIR = process.env.FW_BUNDLE_DIR || '';
const EDITS = Number(process.env.FW_EDITS || 4);
const CPU_PROFILE_DIR = process.env.FW_CPU_PROFILE || '';
const DEFAULT_PDFS = ['wiki-berlin.pdf', 'rki-epibull.pdf', 'irs-w4.pdf']
  .map(name => join('/tmp/fw-eval2/pdfs', name));
const pdfs = (process.argv.slice(2).length ? process.argv.slice(2) : DEFAULT_PDFS)
  .filter(path => existsSync(path) || (console.error(`skip missing ${path}`), false));

const MIME = { '.js': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm',
  '.json': 'application/json', '.ttf': 'font/ttf', '.otf': 'font/otf', '.woff2': 'font/woff2' };

// React render counter (FW_RENDER_COUNT=1): a DevTools-style global hook
// that, per React commit, counts the function components that actually
// rendered (PerformedWork flag), by component name.
function instrumentReactRenders() {
  const counts = [];
  window.__fwPerfRenderCommits = counts;
  const nameOf = type => (type && (type.displayName || type.name)) ||
    (type?.type && (type.type.displayName || type.type.name)) ||
    (type?.render && (type.render.displayName || type.render.name)) || '';
  window.__REACT_DEVTOOLS_GLOBAL_HOOK__ = {
    supportsFiber: true,
    renderers: new Map(),
    inject(renderer) { this.renderers.set(1, renderer); return 1; },
    checkDCE() {},
    onScheduleFiberRoot() {},
    onCommitFiberUnmount() {},
    onPostCommitFiberRoot() {},
    onCommitFiberRoot(_id, root) {
      const byName = {};
      // A subtree React did not visit keeps the very same fiber objects (with
      // their stale flags); a re-processed fiber is the alternate object.
      const previous = this.previousFibers || new WeakSet();
      const current = new WeakSet();
      this.previousFibers = current;
      const stack = [root.current];
      while (stack.length) {
        const fiber = stack.pop();
        current.add(fiber);
        // Function, forwardRef, simple memo and memo components.
        if ([0, 11, 14, 15].includes(fiber.tag) && (fiber.flags & 1) === 1 && !previous.has(fiber)) {
          const name = nameOf(fiber.type) || nameOf(fiber.elementType) || '(anonymous)';
          byName[name] = (byName[name] || 0) + 1;
          // Which props changed identity (why a memoised component rendered).
          const before = fiber.alternate?.memoizedProps;
          const after = fiber.memoizedProps;
          if (before && after && typeof before === 'object') {
            for (const key of Object.keys(after)) {
              if (before[key] !== after[key]) byName[`${name}.${key}`] = (byName[`${name}.${key}`] || 0) + 1;
            }
          }
        }
        if (fiber.sibling) stack.push(fiber.sibling);
        if (fiber.child) stack.push(fiber.child);
      }
      counts.push({ at: performance.now(), byName });
    },
  };
}

function instrumentWorkers() {
  const log = [];
  window.__fwPerfWorkerLog = log;
  const NativeWorker = window.Worker;
  const sizeOf = value => {
    let bytes = 0;
    const seen = new Set();
    const walk = (node, depth) => {
      if (!node || typeof node !== 'object' || depth > 3 || seen.has(node)) return;
      seen.add(node);
      if (ArrayBuffer.isView(node)) { bytes += node.byteLength; return; }
      if (node instanceof ArrayBuffer) { bytes += node.byteLength; return; }
      if (Array.isArray(node)) return;
      for (const key of Object.keys(node)) walk(node[key], depth + 1);
    };
    walk(value, 0);
    return bytes;
  };
  window.__fwPerfLongTasks = [];
  try {
    new PerformanceObserver(list => {
      for (const entry of list.getEntries()) window.__fwPerfLongTasks.push({ start: entry.startTime, duration: entry.duration });
    }).observe({ type: 'longtask', buffered: true });
  } catch {}
  window.Worker = class extends NativeWorker {
    constructor(...args) {
      super(...args);
      const types = new Map();
      this.addEventListener('message', event => {
        const id = event.data?.requestId;
        if (typeof id !== 'string' || !types.has(id)) return;
        const sent = types.get(id);
        types.delete(id);
        if (sent.type === 'extractFontResource') {
          const result = event.data?.result;
          (window.__fwPerfFontImports ||= []).push(result ? {
            family: result.family, format: result.format, subset: result.subset, sourceHash: result.sourceHash,
            bytes: result.bytes?.byteLength || 0, mappings: result.verifiedMappings?.length || 0,
            unicodeMappingRequired: result.unicodeMappingRequired,
            ms: Math.round(performance.now() - sent.at),
          } : { error: event.data?.error?.message || 'failed' });
        }
        const recent = event.data?.result?.timing?.recentRequests;
        if (Array.isArray(recent)) window.__fwPerfRecentWorkerRequests = recent;
        log.push({ type: sent.type, sentAt: sent.at, receivedAt: performance.now(),
          requestBytes: sent.bytes, responseBytes: sizeOf(event.data), ok: event.data?.ok !== false });
      });
      const post = this.postMessage.bind(this);
      this.postMessage = (message, transfer) => {
        if (typeof message?.requestId === 'string') {
          types.set(message.requestId, { type: message.type, at: performance.now(), bytes: sizeOf(message) });
        }
        return post(message, transfer);
      };
    }
  };
}

async function openPdf(browser, file) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  await context.addInitScript(() => {
    try { delete window.showSaveFilePicker; window.showSaveFilePicker = undefined; } catch {}
    try { localStorage.setItem('fw-consent-dismissed', '1'); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
  });
  await context.addInitScript(instrumentWorkers);
  if (process.env.FW_RENDER_COUNT === '1') await context.addInitScript(instrumentReactRenders);
  if (process.env.FW_RENDER_FROM === 'edit-start') {
    await context.addInitScript(() => { window.__fwPerfRenderFromEditStart = true; });
  }
  if (BUNDLE_DIR) {
    await context.route('**/tools/vendor/pdf-tools/**', async route => {
      const path = new URL(route.request().url()).pathname.replace(/^\/tools\/vendor\/pdf-tools\//u, '');
      const local = join(BUNDLE_DIR, decodeURIComponent(path));
      if (!existsSync(local)) return route.fulfill({ status: 404, body: '' });
      await route.fulfill({ status: 200, body: readFileSync(local), headers: {
        'content-type': MIME[extname(local)] || 'application/octet-stream',
        'cache-control': 'no-store', 'cross-origin-resource-policy': 'same-origin',
        'cross-origin-embedder-policy': 'require-corp', 'cross-origin-opener-policy': 'same-origin',
      } });
    });
  }
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(`${BASE}/tools/pdf-tools.html`);
  const ok = page.getByRole('button', { name: 'OK' });
  if (await ok.isVisible().catch(() => false)) await ok.click();
  const openedAt = Date.now();
  await page.locator('input[type=file]').first().setInputFiles(file);
  await page.waitForFunction(() => window.__fernworkPdfSession?.status === 'open', null, { timeout: 180_000 });
  const openMs = Date.now() - openedAt;
  await page.getByRole('button', { name: 'Select', exact: true }).click();
  await page.waitForTimeout(3000);
  return { context, page, errors, openMs };
}

// Self time per function name, plus inclusive time of the heaviest frames.
function summarizeCpuProfile(profile) {
  const nodes = new Map(profile.nodes.map(node => [node.id, node]));
  const self = new Map();
  const deltas = profile.timeDeltas || [];
  const sampleMs = new Map();
  profile.samples.forEach((id, index) => sampleMs.set(id, (sampleMs.get(id) || 0) + (deltas[index] || 0) / 1000));
  const parent = new Map();
  for (const node of profile.nodes) for (const child of node.children || []) parent.set(child, node.id);
  const inclusive = new Map();
  for (const [id, ms] of sampleMs) {
    const node = nodes.get(id);
    const name = `${node.callFrame.functionName || '(anon)'}:${node.callFrame.lineNumber}`;
    self.set(name, (self.get(name) || 0) + ms);
    const seen = new Set();
    for (let cursor = id; cursor != null; cursor = parent.get(cursor)) {
      const frame = nodes.get(cursor).callFrame;
      const key = `${frame.functionName || '(anon)'}:${frame.lineNumber}`;
      if (seen.has(key)) continue;
      seen.add(key);
      inclusive.set(key, (inclusive.get(key) || 0) + ms);
    }
  }
  const top = (map, count) => [...map].sort((a, b) => b[1] - a[1]).slice(0, count)
    .map(([name, ms]) => `${name} ${Math.round(ms)}`);
  return { self: top(self, 25), inclusive: top(inclusive, 60) };
}

// Worker CPU profiles through a browser-level CDP session (the page session
// cannot reach dedicated workers).
async function startWorkerProfiles(browserSession) {
  const { targetInfos } = await browserSession.send('Target.getTargets');
  const workers = targetInfos.filter(info => info.type === 'worker' && /pdfium-worker/u.test(info.url));
  const sessions = [];
  let nextId = 1;
  const pending = new Map();
  const onMessage = event => {
    const message = JSON.parse(event.message);
    const waiter = message.id != null ? pending.get(`${event.sessionId}:${message.id}`) : null;
    if (waiter) waiter(message.result || {});
  };
  browserSession.on('Target.receivedMessageFromTarget', onMessage);
  const call = (sessionId, method, params = {}) => new Promise(resolve => {
    const id = nextId++;
    pending.set(`${sessionId}:${id}`, resolve);
    void browserSession.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) });
  });
  for (const worker of workers) {
    const { sessionId } = await browserSession.send('Target.attachToTarget', { targetId: worker.targetId, flatten: false });
    await call(sessionId, 'Profiler.enable');
    await call(sessionId, 'Profiler.setSamplingInterval', { interval: 500 });
    await call(sessionId, 'Profiler.start');
    sessions.push(sessionId);
  }
  return async () => {
    const profiles = [];
    for (const sessionId of sessions) {
      const result = await call(sessionId, 'Profiler.stop');
      if (result.profile) profiles.push(result.profile);
      await browserSession.send('Target.detachFromTarget', { sessionId }).catch(() => {});
    }
    browserSession.off('Target.receivedMessageFromTarget', onMessage);
    return profiles;
  };
}

async function editLine(page, sourceId, profileName = '') {
  const box = page.locator(`.oo-pdf-textbox[data-source-id="${sourceId}"]`).first();
  await box.scrollIntoViewIfNeeded();
  // Let visible-page warmups settle like a user reading the line first.
  await page.waitForTimeout(Number(process.env.FW_THINK_MS || 1500));
  const revision = await page.evaluate(() => window.__fernworkPdfSession?.revision || 0);
  await page.evaluate(() => { window.__fwPerfEditStartAt = performance.now(); });
  await box.dblclick();
  const textarea = page.locator('.oo-pdf-textbox textarea').first();
  await textarea.waitFor({ timeout: 20_000 });
  await textarea.evaluate(node => {
    node.focus();
    node.setSelectionRange(0, 0);
    document.execCommand('insertText', false, 'Neu ');
  });
  await page.evaluate(baseRevision => {
    const probe = { baseRevision, startedAt: 0, committedAt: 0, logStart: window.__fwPerfWorkerLog.length };
    window.__fwPerfCommit = probe;
    const onKey = event => {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey)) return;
      window.removeEventListener('keydown', onKey, true);
      probe.startedAt = performance.now();
      const observe = () => {
        if ((window.__fernworkPdfSession?.revision || 0) > baseRevision) {
          probe.committedAt = performance.now();
          return;
        }
        if (performance.now() - probe.startedAt < 180_000) requestAnimationFrame(observe);
      };
      requestAnimationFrame(observe);
    };
    window.addEventListener('keydown', onKey, true);
  }, revision);
  const cdp = profileName ? await page.context().newCDPSession(page) : null;
  const stopWorkerProfiles = profileName ? await startWorkerProfiles(globalThis.__fwBrowserSession) : null;
  if (cdp) {
    await cdp.send('Profiler.enable');
    await cdp.send('Profiler.setSamplingInterval', { interval: 500 });
    await cdp.send('Profiler.start');
  }
  await textarea.press('Control+Enter');
  let prompt = false;
  const startedAt = Date.now();
  while (Date.now() - startedAt < 180_000) {
    // A plain DOM check: Playwright role queries cost seconds of main-thread
    // time on pages with thousands of text boxes and would skew commitMs.
    const state = await page.evaluate(() => ({
      done: window.__fwPerfCommit.committedAt > 0,
      prompt: [...document.querySelectorAll('button')].some(button =>
        /^Use /u.test(button.textContent || '') && button.offsetParent !== null),
    }));
    if (state.done) break;
    if (state.prompt) {
      prompt = true;
      break;
    }
    await page.waitForTimeout(500);
  }
  let cpu = null;
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop');
    mkdirSync(CPU_PROFILE_DIR, { recursive: true });
    writeFileSync(join(CPU_PROFILE_DIR, `${profileName}.cpuprofile`), JSON.stringify(profile));
    cpu = summarizeCpuProfile(profile);
    await cdp.detach();
    const workerProfiles = await stopWorkerProfiles();
    cpu.workers = workerProfiles.map((workerProfile, index) => {
      writeFileSync(join(CPU_PROFILE_DIR, `${profileName}-worker${index}.cpuprofile`), JSON.stringify(workerProfile));
      return summarizeCpuProfile(workerProfile);
    });
  }
  if (process.env.FW_RENDER_COUNT === '1') await page.waitForTimeout(2500);
  const measured = await page.evaluate(() => {
    const probe = window.__fwPerfCommit;
    const requests = window.__fwPerfWorkerLog.slice(probe.logStart)
      .filter(entry => entry.sentAt >= probe.startedAt && (!probe.committedAt || entry.sentAt <= probe.committedAt))
      .map(entry => ({
        type: entry.type,
        startMs: Math.round(entry.sentAt - probe.startedAt),
        roundTripMs: Math.round(entry.receivedAt - entry.sentAt),
        requestBytes: entry.requestBytes,
        responseBytes: entry.responseBytes,
      }));
    const end = probe.committedAt || performance.now();
    const longTasks = window.__fwPerfLongTasks.filter(task => task.start >= probe.startedAt && task.start < end);
    let renders = null;
    if (window.__fwPerfRenderCommits) {
      renders = { commits: 0, byName: {} };
      for (const commit of window.__fwPerfRenderCommits) {
        // FW_RENDER_FROM=edit-start also counts opening the inline editor.
        const from = window.__fwPerfRenderFromEditStart ? window.__fwPerfEditStartAt : probe.startedAt;
        if (commit.at < from || commit.at > (probe.committedAt || performance.now()) + 2000) continue;
        renders.commits += 1;
        for (const [name, count] of Object.entries(commit.byName)) renders.byName[name] = (renders.byName[name] || 0) + count;
      }
    }
    const log = window.__fernworkPdfSession?.transactionLog || [];
    const last = log[log.length - 1];
    return {
      commitMs: probe.committedAt ? Math.round(probe.committedAt - probe.startedAt) : null,
      requests,
      renders,
      longTaskMs: Math.round(longTasks.reduce((sum, task) => sum + task.duration, 0)),
      longTaskCount: longTasks.length,
      timing: probe.committedAt ? last?.diagnostics?.timing || null : null,
      effects: probe.committedAt ? (last?.effects || []).map(effect => effect.action) : [],
    };
  });
  if (prompt) await page.getByRole('button', { name: /^Use / }).first().click();
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
  // What the worker ran recently (attached to render results): long entries
  // show what a commit request queued behind.
  const workerRecent = await page.evaluate(() => (window.__fwPerfRecentWorkerRequests || [])
    .slice(-24).filter(entry => entry.runMs >= 150)
    .map(entry => `${entry.type}${entry.tile ? '(tile)' : ''}:${entry.runMs}`));
  const fontImports = await page.evaluate(() => window.__fwPerfFontImports || []);
  return { sourceId, prompt, cpu, ...measured, workerRecent, fontImports };
}

function round(value) {
  return typeof value === 'number' ? Math.round(value) : value;
}

function summarize(file, edit) {
  const t = edit.timing || {};
  const cache = t.descriptorCacheStats || {};
  const probes = (t.fidelityProbes || []).map(probe => Object.fromEntries(
    Object.entries(probe).filter(([key, value]) => key === 'cacheHit' || (typeof value === 'number' && value >= 1))
      .map(([key, value]) => [key, round(value)])));
  const byType = {};
  for (const request of edit.requests) {
    const entry = byType[request.type] ||= { n: 0, ms: 0, bytes: 0 };
    entry.n += 1;
    entry.ms += request.roundTripMs;
    entry.bytes += request.requestBytes + request.responseBytes;
  }
  return {
    file,
    commitMs: edit.commitMs,
    prompt: edit.prompt,
    mainLongTaskMs: edit.longTaskMs,
    timeline: edit.requests.map(request => `${request.type}@${request.startMs}+${request.roundTripMs}`).join(' '),
    workerRecent: edit.workerRecent,
    fontImports: edit.fontImports,
    ...(edit.renders ? { renders: { commits: edit.renders.commits, ...Object.fromEntries(Object.entries(edit.renders.byName)
      .sort((a, b) => b[1] - a[1]).slice(0, Number(process.env.FW_RENDER_TOP || 14))) } } : {}),
    worker: {
      total: round(t.totalWorkerMs), preflight: round(t.preflightMs), apply: round(t.itemsApplyMs),
      generate: round(t.generateContentMs), inspect: round(t.textFrameInspectMs),
      rebind: round(t.rebindEffectsMs), save: round(t.committedSnapshotSaveMs),
      cacheHits: cache.hits, cacheMisses: cache.misses, describeMs: round(cache.descriptorsMs),
      refreshMs: round(cache.refreshMs), probes,
    },
    requests: byType,
  };
}

const browser = await chromium.launch();
if (CPU_PROFILE_DIR) globalThis.__fwBrowserSession = await browser.newBrowserCDPSession();
const results = [];
try {
  for (const file of pdfs) {
    const { context, page, errors, openMs } = await openPdf(browser, file);
    const ids = await page.locator('.oo-pdf-textbox').evaluateAll((nodes, count) => nodes
      .filter(node => (node.dataset.sourceText || '').length > 30 && /^[A-Za-z]/u.test(node.dataset.sourceText))
      .slice(0, count)
      .map(node => node.dataset.sourceId), EDITS);
    const edits = [];
    for (const [index, id] of ids.entries()) {
      const name = CPU_PROFILE_DIR ? `${file.split('/').pop()}-${index}` : '';
      const edit = await editLine(page, id, name);
      edits.push(edit);
      console.log(JSON.stringify(summarize(file.split('/').pop(), edit)));
      if (edit.cpu && process.env.FW_VERBOSE) console.log(JSON.stringify(edit.cpu, null, 1));
    }
    results.push({ file, openMs, edits, errors });
    await context.close();
  }
} finally {
  await browser.close();
}
if (process.env.FW_JSON) writeFileSync(process.env.FW_JSON, JSON.stringify(results, null, 2));
