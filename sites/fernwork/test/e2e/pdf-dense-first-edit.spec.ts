// The first edit on the dense map (dense plan B page 2, 71 886 objects, over the inspection ceiling). Since 2026-12-12 such a
// page gets no content-probe warm-up at idle; the content regeneration check then runs on demand at the page's first edit.
// Measured here, desktop and phone, for a text edit (delete the last character + Ctrl+Enter) and a move of a text line: the time from the commit
// action to the new revision and to the page showing it, the worker's own time for the transaction (from its dequeue) with the
// probe's phases, whether the edit worker answers meanwhile (polls), and whether a Load more 1 s after the commit waits;
// on desktop the first run also saves the PDF (qpdf --check here).
// Private PDF, @private-slow. Red on main (the first edit never commits), green with the fixes; the line `[erstedit] {...}`
// carries the numbers.
import { test, expect, type Page, type Worker } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import { deviceOptions, gotoEditor, openPdf, editorState, zoomTo, DENSE_PLAN_B } from './support/editor';
import { FIXTURES, validatePdfWithRequiredQpdf, MISSING_PRIVATE_PDF } from './util';
import { touchDrag, touchSession } from './image-tools-touch';

test.use({ trace: 'off', video: 'off' });

// From the commit action to the page showing the new revision. This spec only checks that it comes at all and without an
// error (main: never); the numbers come from the exclusive runs in the note (2026-12-13: move 1.9 s, text 3.4 s). The guard
// is wide for runs beside 8 parallel workers: there the text case took 10.8 s (its preview alone 3.4 s) on 2026-12-13.
const SHOWN_GUARD_MS = 30_000;

async function workerQuiet(page: Page, timeout = 120_000) {
  await expect.poll(() => page.evaluate(() => {
    const entries = (globalThis as any).__fernworkDebugLog?.entries || [];
    const last = [...entries].reverse().find((entry: any) => entry.event === 'engine.response');
    return !last || Date.now() - last.t > 800;
  }), { timeout, intervals: [200] }).toBe(true);
}

async function nativeLines(page: Page) {
  return page.evaluate(() => [...document.querySelectorAll('.oo-pdf-sheet[data-page-index="1"] [data-source-id*=":txt:native:"]')]
    .map(node => {
      const r = node.getBoundingClientRect();
      // The point the edit presses: free when nothing (a bar, the object banner) lies over it there.
      const px = r.x + Math.min(r.width / 2, 20), py = r.y + r.height / 2;
      const hit = document.elementFromPoint(px, py);
      return { id: node.getAttribute('data-source-id') || '', x: r.x, y: r.y, w: r.width, h: r.height,
        free: Boolean(hit && (hit === node || node.contains(hit) || hit.closest('.oo-pdf-sheet[data-page-index="1"]'))) &&
          !hit?.closest('.oo-pdf-progressive-inspection, .oo-pdf-topbar, .oo-pdf-toolbar, .oo-pdf-contextbar, .oo-pdf-mobile-actionbar, .oo-pdf-island') };
    }));
}

/**
 * A point on a path of the map that a click selects. On the 71 886-object map the mounted path nodes are a capped set far
 * from the view (probe 089ebbc7f: 1 000 nodes of 8 × 8 px above the viewport), so neither a node query nor a pointer
 * scan finds one (probes 11d7a2e5a, 730be75f3, 162a4ae04). The page's own hit rule answers what a click selects
 * (`__fernworkPdfStackAt`, the rule of selection-stack.js); a grid point whose first answer is a painted or stroked
 * object that is neither text nor the page background is taken, and the selection is checked to be a path after the press.
 */
async function pathOnTheMap(page: Page, area: { x0: number; y0: number; x1: number; y1: number }) {
  // The map offers 1 000 of its 71 886 objects for selection; the banner's "Load more editable objects" adds more (the
  // screenshot of probe 31edc366b; before that every scan found text only). Load until a painted object lies under the view.
  const started = Date.now();
  for (let round = 0; ; round += 1) {
    const found = await scanForPath(page, area, round >= 30);
    if (found) {
      console.log(`[erstedit-path] selectable after ${round} loads, ${Date.now() - started} ms`);
      return found;
    }
    const more = page.getByRole('button', { name: 'Load more editable objects' });
    if (round >= 30 || !(await more.isVisible().catch(() => false))) {
      console.log(`[erstedit-path] no path after ${round} loads, more button ${await more.isVisible().catch(() => false)}`);
      return null;
    }
    await more.click();
    await expect(more).toBeEnabled({ timeout: 120_000 }).catch(() => {});
    await page.waitForTimeout(1_000);
  }
}

async function scanForPath(page: Page, area: { x0: number; y0: number; x1: number; y1: number }, report: boolean) {
  return page.evaluate(area => {
    const g = window as unknown as { __fernworkPdfStackAt?: (x: number, y: number) => Array<{ key: string; text: boolean;
      background?: boolean; paint?: unknown; stroke?: unknown; area: number }> };
    const seen: string[] = [];
    for (let y = area.y0; y <= area.y1; y += 23) {
      for (let x = area.x0; x <= area.x1; x += 29) {
        // The DOM answer (`__fernworkPdfStackAt`) knows only mounted nodes, which the 71k map caps; the inspection's data
        // answer (`__fernworkPdfNativeStackAt`) covers the whole page (probe 72c39686b: DOM answer text only).
        const first = (g as any).__fernworkPdfNativeStackAt?.(x, y)?.[0] || g.__fernworkPdfStackAt?.(x, y)?.[0];
        if (seen.length < 30) seen.push(first ? `${first.text ? 'text' : first.background ? 'bg' : 'obj'}:${first.area}` : '-');
        if (first && !first.text && !first.background && (first.paint || first.stroke) && first.area >= 1 && first.area < 360_000) {
          return { found: { id: first.key, x, y, w: 0, h: 0, px: x, py: y, area: first.area }, seen };
        }
      }
    }
    return { found: null, seen, hook: Boolean(g.__fernworkPdfStackAt) };
  }, area).then(result => {
    if (result.found || report) console.log(`[erstedit-path-scan] ${JSON.stringify({ area, found: result.found, seen: result.seen })}`);
    return result.found;
  });
}

/** The edit worker: the PDFium worker that has inspected a page. */
async function editWorker(page: Page): Promise<Worker | null> {
  for (const worker of page.workers().filter(w => /pdfium-worker/.test(w.url()))) {
    const types = await worker.evaluate(() => ((globalThis as any).__fernworkPdfWorkerRequests || []).map((r: any) => r.type))
      .catch(() => [] as string[]);
    if (types.includes('inspectPage')) return worker;
  }
  return null;
}

/** Polls the worker every 250 ms until stopped: answer latency of each poll (a busy worker answers when its loop is free). */
function pollWorker(worker: Worker | null) {
  const polls: { at: number; ms: number }[] = [];
  let stopped = false;
  const started = Date.now();
  const done = (async () => {
    while (worker && !stopped) {
      const at = Date.now();
      const ok = await Promise.race([
        worker.evaluate(() => 1).then(() => true, () => false),
        new Promise<boolean>(resolve => setTimeout(() => resolve(false), 400_000)),
      ]);
      polls.push({ at: at - started, ms: ok ? Date.now() - at : -1 });
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  })();
  return { stop: async () => { stopped = true; await done; return polls; } };
}

const DEVICES = [
  { name: 'desktop', options: {} },
  { name: 'phone', options: deviceOptions('phone') },
];

for (const device of DEVICES) {
  test.describe(device.name, () => {
    test.use(device.options);
    // `path`: the first move of a path on the 71 886-object map (blocker first-path-move-huge-page-raster-check: 250 s in the
    // cold Node path through the raster check), desktop only.
    for (const scenario of ['text', 'move', 'path', 'generated'] as const) {
      const generated = scenario === 'generated';
      if (generated && device.name !== 'desktop') continue;
      const kind = generated ? 'text' : scenario;
      test(`${device.name} ${scenario}: the first edit on the dense map (erstedit)`, { tag: '@private-slow' }, async ({ page }, testInfo) => {
        const source = generated ? join(FIXTURES, 'dense-plan.pdf') : DENSE_PLAN_B;
        test.skip(!generated && !existsSync(source), MISSING_PRIVATE_PDF);
        test.skip(kind === 'path' && device.name !== 'desktop', 'the path move is measured on the desktop');
        test.setTimeout(900_000);
        await page.addInitScript(() => {
          localStorage.setItem('oo-cookie-dismissed-v1', '1');
          // Save as a download (a headless browser cannot answer the native save dialog).
          Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
        });
        await gotoEditor(page);
        await openPdf(page, source, { timeout: 180_000 });
        const field = page.getByLabel('Page number', { exact: true }).first();
        await field.fill('2');
        await field.press('Enter');
        const edit = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main');
        await expect(edit).toBeEnabled({ timeout: 120_000 });
        if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
        const banner = page.locator('.oo-pdf-progressive-inspection').filter({ visible: true }).first();
        const control = page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-textbox[data-source-text="Feldweg Ost 12"]').first();
        if (generated) {
          await expect(control).toBeAttached({ timeout: 120_000 });
          await control.evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
          await expect(control).toBeVisible();
        } else {
          await expect(banner).toContainText(/1,000 of 71,886 page objects/u, { timeout: 120_000 });
          await expect.poll(async () => (await nativeLines(page)).length, { timeout: 90_000 }).toBeGreaterThan(500);
        }
        // On the phone the map opens at about 57 %, where its labels are a few pixels high: zoom to 100 % as a user
        // would before editing one.
        if (device.name === 'phone') await zoomTo(page, 1);
        await workerQuiet(page);
        await page.waitForTimeout(1500);
        const view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
        const margin = device.name === 'phone' ? 30 : 80;
        const inside = (entry: { x: number; y: number; w: number; h: number }) => entry.x > view.x + margin &&
          entry.x + entry.w < view.x + view.width - margin && entry.y > view.y + margin + 40 && entry.y + entry.h < view.y + view.height - margin - 60;
        const path = kind === 'path' ? await pathOnTheMap(page, { x0: view.x + margin + 20, y0: view.y + margin + 130, // below the selection banner
          x1: view.x + view.width - margin - 20, y1: view.y + view.height - margin - 80 }) : null;
        if (kind === 'path') expect(path, 'a point of the map whose click selects a painted object, not text or background').toBeTruthy();
        const line = generated
          ? await control.boundingBox().then(b => b && ({ ...b, w: b.width, h: b.height, id: 'generated' }))
          : path || (await nativeLines(page)).find(entry => entry.free && entry.w > (device.name === 'phone' ? 40 : 30) && entry.h > (device.name === 'phone' ? 9 : 6) && inside(entry));
        expect(line, 'a text line of the map inside the viewport').toBeTruthy();
        const at = path ? { x: path.px, y: path.py } : { x: line!.x + Math.min(line!.w / 2, 20), y: line!.y + line!.h / 2 };
        if (path) console.log(`[erstedit-path] ${JSON.stringify({ id: path.id.slice(-24), w: Math.round(path.w), h: Math.round(path.h) })}`);
        const worker = await editWorker(page);

        // Before the edit: select the line (a press on an unselected line) and let the selection settle.
        // On the phone with the finger (a mouse press there selects nothing): tap, then tap twice to edit, drag to move.
        const touch = device.name === 'phone' ? await touchSession(page) : null;
        if (touch) await page.touchscreen.tap(at.x, at.y);
        else await page.mouse.click(at.x, at.y);
        await expect.poll(async () => (await editorState(page)).selection, { timeout: 60_000 }).not.toBeNull();
        await workerQuiet(page);
        if (path) {
          const selected = await page.evaluate(() => [...document.querySelectorAll('.oo-pdf-native-object.is-selected')]
            .map(node => node.className.toString().split(' ').find(c => c.startsWith('type-')) || '-'));
          console.log(`[erstedit-path] selected ${JSON.stringify(selected)}`);
          expect(selected, 'the press selected a path of the map').toContain('type-path');
        }
        if (kind === 'text') {
          if (touch) {
            await page.waitForTimeout(700);
            // What the double tap delivers (erstedit 13.12.: the editor stayed shut in 3 of 5 runs on a rotated line):
            // the pointer and mouse events, their targets, and whether the first tap's target was still in the page.
            await page.evaluate(({ x, y }) => {
              const log: any[] = [];
              (window as any).__erstTaps = log;
              const name = (node: any) => node ? `${node.tagName?.toLowerCase()}.${String(node.className?.baseVal ?? node.className ?? '').split(/\s+/).slice(0, 2).join('.')}` : 'none';
              const box = (node: any) => node?.closest?.('.oo-pdf-textbox, .oo-pdf-object') || null;
              let firstDown: any = null;
              for (const type of ['pointerdown', 'pointerup', 'click', 'dblclick']) {
                window.addEventListener(type, (event: any) => {
                  if (type === 'pointerdown' && !firstDown) firstDown = event.target;
                  log.push({ type, t: Math.round(event.timeStamp), pointer: event.pointerType || '', target: name(event.target),
                    trusted: event.isTrusted, node: event.target,
                    // The same element as the first tap's, and the same text item around it (its tap memory lives there).
                    sameTarget: event.target === firstDown, sameItem: Boolean(box(firstDown)) && box(event.target) === box(firstDown),
                    firstStillIn: Boolean(firstDown?.isConnected) });
                }, { capture: true });
              }
              // Text items taken out of the page between the taps (a remount forgets the first tap).
              const removed: any[] = [];
              (window as any).__erstRemoved = removed;
              new MutationObserver(records => {
                for (const record of records) for (const node of record.removedNodes as any) {
                  if (node.nodeType === 1 && (node.matches?.('.oo-pdf-textbox, .oo-pdf-object') || node.querySelector?.('.oo-pdf-textbox, .oo-pdf-object'))) {
                    removed.push({ t: Math.round(performance.now()), what: name(node), held: Boolean(firstDown && node.contains(firstDown)) });
                  }
                }
              }).observe(document.body, { childList: true, subtree: true });
              (window as any).__erstHit = name(document.elementFromPoint(x, y));
            }, at);
            await page.touchscreen.tap(at.x, at.y);
            await page.waitForTimeout(80);
            await page.touchscreen.tap(at.x, at.y);
            const opened = await page.locator('.oo-pdf-textbox textarea').waitFor({ state: 'visible', timeout: 15_000 })
              .then(() => true, () => false);
            const taps = await page.evaluate(() => ({ hit: (window as any).__erstHit,
              events: ((window as any).__erstTaps || []).map((e: any) => ({ ...e, node: undefined, connected: e.node?.isConnected })),
              removed: ((window as any).__erstRemoved || []).slice(0, 12),
              selected: Boolean((globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection) }));
            console.log(`[erstedit-tap] ${JSON.stringify({ repeat: testInfo.repeatEachIndex, at, line: line!.id.slice(-24), opened, ...taps })}`);
            await testInfo.attach('taps.json', { body: JSON.stringify(taps), contentType: 'application/json' });
            await expect(page.locator('.oo-pdf-textbox textarea')).toBeVisible({ timeout: 45_000 });
            await page.locator('.oo-pdf-textbox textarea').focus();
          } else {
            await page.mouse.dblclick(at.x, at.y);
            await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 60_000 });
          }
          await page.waitForTimeout(800);
          // Even a deletion may require the substitute if the embedded font cannot encode the remaining text.
          await page.keyboard.press('End');
          await page.keyboard.press('Backspace');
          await page.waitForTimeout(400);
        }
        const from = await page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
        await page.evaluate(() => {
          const probe: any = { act: 0, revision: 0, shown: 0, editorClosed: 0, busyLast: 0, commits: [] as any[], logFrom: Date.now(),
            loadMoreClick: 0, loadMoreDone: 0, maxFrameGap: 0, lastFrame: 0 };
          (window as any).__erstedit = probe;
          const from = Number((window as any).__fernworkPdfSession?.revision || 0);
          const acted = () => { if (!probe.act) { probe.act = performance.now(); probe.actWall = Date.now(); } };
          window.addEventListener('keydown', event => { if (event.key === 'Enter') acted(); }, true);
          window.addEventListener('pointerup', acted, true);
          window.addEventListener('fernwork:pdf-committed', (event: any) => probe.commits.push({ at: performance.now(),
            revision: Number(event.detail?.revision) }));
          const loop = (now: number) => {
            if (probe.stopped) return;
            if (probe.act) {
              if (probe.lastFrame) probe.maxFrameGap = Math.max(probe.maxFrameGap, now - probe.lastFrame);
              probe.lastFrame = now;
              const revision = Number((window as any).__fernworkPdfSession?.revision || 0);
              if (!probe.revision && revision > from) probe.revision = now;
              const surface = document.querySelector<HTMLElement>('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-page-surface');
              if (!probe.shown && probe.revision && Number(surface?.dataset.shownRevision) >= revision) probe.shown = now;
              if (!probe.editorClosed && !document.querySelector('.oo-pdf-textbox textarea')) probe.editorClosed = now;
              const busy = [...document.querySelectorAll('.oo-pdf-session-notice, .oo-pdf-busy')]
                .some(node => node.getBoundingClientRect().width > 0 && !node.classList.contains('oo-pdf-progressive-inspection'));
              if (busy) probe.busyLast = now;
              // The commit can replace two text objects with one frame. Count
              // the available objects, even when the page total has changed.
              if (probe.loadMoreClick && !probe.loadMoreDone) {
                const text = document.querySelector('.oo-pdf-job-dock .oo-pdf-progressive-inspection')?.textContent || '';
                if (/^2,000 of [\d,]+ page objects/u.test(text.trim())) probe.loadMoreDone = now;
              }
            }
            requestAnimationFrame(loop);
          };
          requestAnimationFrame(loop);
        });
        const poller = pollWorker(worker);
        if (kind === 'text') {
          await page.keyboard.press('Control+Enter');
        } else if (touch) {
          await touchDrag(touch, at, { x: at.x + 40, y: at.y + 30 }, 10);
        } else {
          await page.mouse.move(at.x, at.y);
          await page.mouse.down();
          for (let step = 1; step <= 10; step += 1) await page.mouse.move(at.x + 4 * step, at.y + 3 * step);
          await page.mouse.up();
        }
        // Load more one second after the commit action.
        await page.waitForTimeout(1000);
        // What the user sees a few seconds after the commit (here once Load more is asked for, at +5 s).
        setTimeout(() => { void page.screenshot({ path: testInfo.outputPath(`mid-${device.name}-${kind}.png`) }).catch(() => {}); }, 4000);
        const more = banner.getByRole('button', { name: 'Load more editable objects' });
        const canLoad = !generated && await more.isVisible().catch(() => false);
        if (canLoad) {
          await page.evaluate(() => { (window as any).__erstedit.loadMoreClick = performance.now(); });
          await (touch ? more.tap({ timeout: 10_000 }) : more.click({ timeout: 10_000 })).catch(() => {});
        }
        await page.waitForFunction(() => {
          const probe = (window as any).__erstedit;
          return probe.shown > 0 && (!probe.loadMoreClick || probe.loadMoreDone > 0);
        }, undefined, { timeout: 120_000, polling: 200 }).catch(() => {});
        await page.waitForTimeout(1500);
        const polls = await poller.stop();
        const result = await page.evaluate(() => {
          const probe = (window as any).__erstedit;
          probe.stopped = true;
          const entries = ((globalThis as any).__fernworkDebugLog?.entries || []).filter((entry: any) => entry.t >= probe.logFrom);
          const rel = (t: number) => t ? Math.round(t - probe.act) : null;
          return {
            revisionMs: rel(probe.revision), shownMs: rel(probe.shown), editorClosedMs: rel(probe.editorClosed), busyLastMs: rel(probe.busyLast),
            loadMoreMs: probe.loadMoreClick ? (probe.loadMoreDone ? Math.round(probe.loadMoreDone - probe.loadMoreClick) : -1) : null,
            maxFrameGapMs: Math.round(probe.maxFrameGap),
            commits: probe.commits.map((commit: any) => ({ ms: rel(commit.at), revision: commit.revision })),
            responses: entries.filter((entry: any) => entry.event === 'engine.response' && !/render/i.test(String(entry.data?.type)))
              .map((entry: any) => ({ type: entry.data?.type, ok: entry.data?.ok, ms: entry.data?.ms, worker: entry.data?.worker,
                totalWorkerMs: entry.data?.workerTiming?.totalWorkerMs, probes: entry.data?.workerProbes,
                error: entry.data?.error?.message?.slice?.(0, 160) })),
            // The inspections from the start (the map's first batch classifies the page's transparency: postMs).
            inspections: ((globalThis as any).__fernworkDebugLog?.entries || [])
              .filter((entry: any) => entry.event === 'engine.response' && entry.data?.type === 'inspectPage' &&
                entry.data?.inspectionStats)
              .slice(0, 8).map((entry: any) => ({ ms: entry.data.ms, postMs: Math.round(entry.data.inspectionStats.postMs ?? -1),
                objects: entry.data.inspectionStats.objects })),
            // Renders after the commit action (time from it to the answer, the answer's own time, worker).
            renders: entries.filter((entry: any) => entry.event === 'engine.response' && /render/i.test(String(entry.data?.type)))
              .slice(0, 60).map((entry: any) => `${entry.data?.type}@${entry.t - probe.actWall}:${entry.data?.ms}:w${entry.data?.worker}:${entry.data?.ok ? 'ok' : entry.data?.error?.code}`),
            timeouts: entries.filter((entry: any) => entry.event === 'engine.timeout').map((entry: any) => JSON.stringify(entry.data).slice(0, 200)),
            toasts: [...document.querySelectorAll('.toast')].map(node => (node.textContent || '').trim().slice(0, 120)),
          };
        });
        // Each PDFium worker's long requests (over 300 ms): type, wait, run, finish (worker clock).
        const workerLogs: Record<string, unknown> = {};
        for (const [index, w] of page.workers().filter(w => /pdfium-worker/.test(w.url())).entries()) {
          workerLogs[`w${index}${w === worker ? '-edit' : ''}`] = await w.evaluate(() => ((globalThis as any).__fernworkPdfWorkerRequests || [])
            .filter((r: any) => r.runMs > 300).map((r: any) => `${r.type}:${r.waitMs}/${r.runMs}@${r.at}`)).catch(error => String(error).slice(0, 80));
        }
        const answered = polls.filter(poll => poll.ms >= 0);
        const line2 = JSON.stringify({ device: device.name, kind, generated, repeat: testInfo.repeatEachIndex, ...result,
          workerLogs, editWorker: Boolean(worker), polls: polls.length, pollMaxMs: Math.max(0, ...answered.map(poll => poll.ms)),
          pollsOver1s: answered.filter(poll => poll.ms > 1000).length, pollsUnanswered: polls.length - answered.length });
        console.log(`[erstedit] ${line2}`);
        await testInfo.attach('erstedit.json', { body: line2, contentType: 'application/json' });
        await page.screenshot({ path: testInfo.outputPath(`after-${device.name}-${kind}.png`) });
        // The first edit commits, nothing waits out the transport, and the page shows the new revision soon (main: the
        // commit timed out after 45 s with the edit worker silent for 188 s; with the probe skipped, the written map
        // took 163 s to render). The guard is wide for the cloud; the numbers are in the line above.
        expect(result.revisionMs, `the edit was committed: ${line2}`).not.toBeNull();
        if (!generated && kind === 'text' && device.name === 'desktop') {
          expect(result.loadMoreMs, 'the second batch became available').toBeGreaterThanOrEqual(0);
          await expect(banner).toContainText(/^2,000 of [\d,]+ page objects/u);
        }
        expect(result.timeouts, `no engine request timed out: ${line2}`).toEqual([]);
        expect(result.toasts.filter((toast: string) => /edit failed/i.test(toast)), `no failed edit: ${line2}`).toEqual([]);
        expect(result.shownMs ?? Infinity, `the page shows the new revision within ${SHOWN_GUARD_MS} ms: ${line2}`)
          .toBeLessThanOrEqual(SHOWN_GUARD_MS);
        // Fidelity: the saved PDF after the first edit (desktop, first run), checked by qpdf here; text and raster against the
        // original are compared off the machine (the file stays in the run's output, never in the repo).
        if (device.name === 'desktop' && testInfo.repeatEachIndex === 0) {
          await workerQuiet(page);
          // Save gave no download within 30 s on 2026-12-13 (before the writer fix): wait longer and time it.
          const savePath = testInfo.outputPath(`saved-${kind}.pdf`);
          const saveStarted = Date.now();
          const download = page.waitForEvent('download', { timeout: 300_000 });
          await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
          await (await download).saveAs(savePath);
          const saveMs = Date.now() - saveStarted;
          const saved = { path: savePath, bytes: readFileSync(savePath) };
          console.log(`[erstedit] ${JSON.stringify({ device: device.name, kind, saveMs, bytes: saved.bytes.length })}`);
          expect(saved.bytes.length, 'the saved PDF has content').toBeGreaterThan(100_000);
          expect(validatePdfWithRequiredQpdf(saved.path)).toBe('qpdf');
          if (kind === 'text') {
            // Compare bytes in memory. Private text must never appear in assertion output.
            const text = (file: string) => execFileSync('pdftotext', ['-f', '2', '-l', '2', '-layout', file, '-']);
            const original = text(source);
            const edited = text(saved.path);
            expect(edited.equals(original), 'the edit changed the text on page two').toBe(false);
            for (const [action, expected] of [['Undo', original], ['Redo', edited]] as const) {
              const revision = await page.evaluate(() => (window as any).__fernworkPdfSession.revision);
              await page.getByRole('button', { name: action, exact: true }).first().click();
              const surface = page.locator('.oo-pdf-sheet[data-page-index="1"] .oo-pdf-page-surface');
              await expect(surface).toHaveAttribute('data-shown-revision', String(revision + 1), { timeout: 60_000 });
              const file = testInfo.outputPath(action + '.pdf');
              const next = page.waitForEvent('download', { timeout: 60_000 });
              await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
              await (await next).saveAs(file);
              expect(text(file).equals(expected), action + ' restores page two').toBe(true);
            }
          }
        }
      });
    }
  });
}
