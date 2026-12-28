// Spec coverage (test-suite speed, 2026-11-06): with test/coverage/tsconfig.json, every spec's '@playwright/test' import
// lands here. Every Chromium page (the `page` fixture's and the ones a spec opens itself) records V8's precise JS
// coverage; each worker writes, per project and spec file, the byte ranges that ran. test/coverage/analyze.mjs then
// finds the spec files whose coverage another spec file already has. Code in Web Workers is not measured.
// Next to that, tests-*.jsonl gets one line per page with the test that opened it, for the impact map's `byTest`
// (test/impact/build-map.mjs): appended at once, so a worker holds no test's ranges in memory.
import { test as base, type Browser, type BrowserContext, type Page } from 'playwright/test';
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join, relative } from 'node:path';

import { coveredRanges, union, type Entry } from './ranges';

export * from 'playwright/test';

const OUT = process.env.FW_COVERAGE_DIR || '';

// key "project|spec file" -> script path -> ranges; script path -> source length
const perSpec = new Map<string, Map<string, [number, number][]>>();
const scriptLength = new Map<string, number>();
const testsPerSpec = new Map<string, number>();
let pending = 0;

function flush(workerIndex: number) {
  if (!OUT || !perSpec.size) return;
  mkdirSync(OUT, { recursive: true });
  const specs = Object.fromEntries([...perSpec].map(([key, scripts]) => [key, {
    tests: testsPerSpec.get(key) ?? 0, scripts: Object.fromEntries(scripts),
  }]));
  writeFileSync(join(OUT, `worker-${workerIndex}-${process.pid}.json`),
    JSON.stringify({ scripts: Object.fromEntries(scriptLength), specs }));
  pending = 0;
}

let currentKey = '';
let currentWorker = 0;
const started = new WeakMap<Page, Promise<unknown>>();
const collected = new WeakSet<Page>();

function record(key: string, test: string, entries: Entry[]) {
  const scripts = perSpec.get(key) ?? new Map<string, [number, number][]>();
  perSpec.set(key, scripts);
  const own: Record<string, [number, number][]> = {};
  for (const entry of entries) {
    let url: URL;
    try { url = new URL(entry.url); } catch { continue; }
    if (!/^https?:$/.test(url.protocol) || !/^(127\.0\.0\.1|localhost)$/.test(url.hostname)) continue;
    if (entry.source !== undefined) scriptLength.set(url.pathname, entry.source.length);
    const ranges = coveredRanges(entry);
    scripts.set(url.pathname, union(scripts.get(url.pathname) ?? [], ranges));
    own[url.pathname] = union(own[url.pathname] ?? [], ranges);
  }
  if (!OUT || !test) return;
  mkdirSync(OUT, { recursive: true });
  appendFileSync(join(OUT, `tests-${currentWorker}-${process.pid}.jsonl`), `${JSON.stringify({ key, test, scripts: own })}\n`);
}

/** Stops a page's coverage and books it on the spec file running now (in a hook too: test.info() is the hook's). */
async function collect(page: Page) {
  if (!started.has(page) || collected.has(page)) return;
  collected.add(page);
  await started.get(page)?.catch(() => {});
  const entries: Entry[] = await page.coverage.stopJSCoverage().catch(() => []);
  let key = currentKey;
  let test = '';
  // The name as the test history writes it: "describe › title", without the file.
  try { const info = base.info(); key = `${info.project.name}|${relative(info.project.testDir, info.file)}`; test = info.titlePath.slice(1).join(' › '); } catch {}
  if (key) record(key, test, entries);
  if (++pending >= 10) flush(currentWorker);
}

/** Every page of the context records coverage from its first navigation; closing the context books it first. */
function instrument(context: BrowserContext) {
  const start = (page: Page) => {
    if (started.has(page)) return;
    started.set(page, page.coverage.startJSCoverage({ resetOnNavigation: false, reportAnonymousScripts: false }).catch(() => {}));
    const closePage = page.close.bind(page);
    page.close = async (options?: Parameters<Page['close']>[0]) => { await collect(page); return closePage(options); };
  };
  context.pages().forEach(start);
  context.on('page', start);
  const closeContext = context.close.bind(context);
  context.close = async (options?: Parameters<BrowserContext['close']>[0]) => {
    await Promise.all(context.pages().map(collect));
    return closeContext(options);
  };
  return context;
}

// The default context, contexts a spec opens itself (browser.newContext) and browser.newPage() all go through
// browser.newContext, so patching it in the worker-scoped browser fixture reaches every page.
export const test = base.extend<{ coverageSpec: void }, { coverageFlush: void }>({
  coverageFlush: [async ({}, use, workerInfo) => {
    currentWorker = workerInfo.workerIndex;
    await use();
    flush(workerInfo.workerIndex);
  }, { scope: 'worker', auto: true }],
  browser: [async ({ browser, browserName }, use) => {
    if (OUT && browserName === 'chromium') {
      const newContext = browser.newContext.bind(browser);
      browser.newContext = async (options?: Parameters<Browser['newContext']>[0]) => instrument(await newContext(options));
    }
    await use(browser);
  }, { scope: 'worker' }],
  coverageSpec: [async ({}, use, testInfo) => {
    currentKey = `${testInfo.project.name}|${relative(testInfo.project.testDir, testInfo.file)}`;
    testsPerSpec.set(currentKey, (testsPerSpec.get(currentKey) ?? 0) + 1);
    await use();
  }, { auto: true }],
});
