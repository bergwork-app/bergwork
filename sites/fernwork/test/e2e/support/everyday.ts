// Umbau U0: the user's everyday sequences as tests (A1–A16, docs/pdf/UMBAU-2026-11.md "Abnahme"). Shared driver: the
// editor as a new user sees it (shipped defaults: mini toolbar and snapping on, no forced rotate handle), a LibreOffice
// Writer export (test/fixtures/*.fodt), a real mouse with intermediate steps and the keyboard. Nothing is selected or
// set through an API; the tests read the DOM, the native inspection of the page and the rendered page.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { decodePng, type DecodedPng } from '../../helpers/drag-composition-pixels';
import { expectTextStoreParity, nativeObjects, settle, type NativeObject } from './office-drag';
import { SHAPE_FRAME_OFF } from './selection-chrome';

export { expectTextStoreParity, nativeObjects, settle, type NativeObject };
export const PAGE_W = 595.304;
export const PAGE_H = 841.89;
export const TAG = '@everyday';

type Bounds = { left: number; bottom: number; right: number; top: number };
export type Fixture = 'office-report' | 'office-everyday' | 'writer-office-letter';

const OUT = path.resolve('test-results', 'pdf-everyday');

/**
 * The Writer export of test/fixtures/<name>.fodt (kept as <name>.pdf.base64), written next to the test results.
 * Rebuild after editing a .fodt: `soffice -env:UserInstallation=file:///tmp/lo-fixtures --headless --convert-to pdf
 * <name>.fodt && base64 -w 0 <name>.pdf > <name>.pdf.base64` (office-everyday: LibreOffice 26.8, 15.11.2026).
 */
export function fixturePdf(name: Fixture | string) {
  // Each worker its own copy (same file name, so the document tab reads the same). Chrome reads a file given to
  // setInputFiles only later and refuses it when the file at that path was replaced meanwhile ("The requested file
  // could not be read", NotReadableError): with one path for all workers another worker's rename did that (farbrest
  // 03.12.: 3 of 40 on 8 workers, also in a warm cloud run). Within a worker the tests run one after the other.
  const dir = path.join(OUT, `worker-${process.env.TEST_WORKER_INDEX ?? process.pid}`);
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${name}.pdf`);
  // Write a private copy and rename it into place (atomic), so the file is never read truncated (empty PDF, openEveryday
  // waited 60 s; 1–3 of 8 in A20 ×8 before 26.11.).
  const temporary = `${file}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(temporary, Buffer.from(readFileSync(path.resolve(`test/fixtures/${name}.pdf.base64`), 'utf8'), 'base64'));
  renameSync(temporary, file);
  return file;
}

/** A file in this test's output folder (pictures, measurements). */
export const outFile = (name: string) => test.info().outputPath(name);

/**
 * Opens a Writer export in the editor as a user does: the page at 100 % fits the window (1400 × 1200, DPR 1), Edit PDF
 * is on, nothing selected. Before the page loads: the debug flag (for the native inspection), the cookie notice
 * dismissed, no native save picker (Save downloads, as in the suite) and a counter of mini-toolbar mounts plus a
 * 30 ms sampler of its rectangle (reading only).
 */
export async function openEveryday(page: Page, name: Fixture | string, { viewport = { width: 1400, height: 1200 } } = {}) {
  await page.setViewportSize(viewport);
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    w.__barMounts = 0;
    w.__barSamples = [] as any[];
    const isBar = (n: any) => n?.nodeType === 1 && (n.matches?.('.oo-pdf-mini-toolbar') || n.querySelector?.('.oo-pdf-mini-toolbar'));
    const start = () => {
      new MutationObserver(records => {
        for (const r of records) for (const n of r.addedNodes) if (isBar(n)) w.__barMounts += 1;
      }).observe(document.body, { childList: true, subtree: true });
      setInterval(() => {
        if (!w.__barSampling) return;
        const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(e => {
          const b = e.getBoundingClientRect();
          return b.width > 0 && b.right > 0 && b.bottom > 0 && b.left < innerWidth && b.top < innerHeight;
        });
        const r = bar?.getBoundingClientRect();
        w.__barSamples.push({ t: Math.round(performance.now()), mounts: w.__barMounts,
          rect: r ? [Math.round(r.left), Math.round(r.top), Math.round(r.width), Math.round(r.height)] : null });
      }, 30);
    };
    if (document.body) start(); else document.addEventListener('DOMContentLoaded', start, { once: true });
  });
  await page.goto('/tools/pdf-tools#document');
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
  const before = await page.locator('.oo-pdf-doc-tab').count();
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(name.includes('/') ? name : fixturePdf(name));
  await expect.poll(() => page.locator('.oo-pdf-doc-tab').count(), { timeout: 60_000 }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await mouseClick(page, await centre(page, edit));
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  await settle(page);
  await page.waitForTimeout(800);
  await page.mouse.move(60, 600, { steps: 3 });
}

// ---------------------------------------------------------------------------------------------- page and screen
export async function surfaceBox(page: Page) {
  const box = await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface').boundingBox();
  if (!box) throw new Error('page surface not on screen');
  return box;
}
/** Screen pixels per page point (1 at 100 %). */
export const scaleOf = (box: { width: number }) => box.width / PAGE_W;
export async function toScreen(page: Page, x: number, y: number) {
  const box = await surfaceBox(page);
  return { x: box.x + x * box.width / PAGE_W, y: box.y + (PAGE_H - y) * box.height / PAGE_H };
}
/** A point on an object's text: fx of its width (at most 80 pt in), vertical centre. */
export async function pointOn(page: Page, o: NativeObject, fx = 0.3) {
  const b = o.bounds;
  const x = b.left + Math.max(3, Math.min((b.right - b.left) * fx, fx <= 0.5 ? 80 : 1e9));
  return toScreen(page, x, (b.top + b.bottom) / 2);
}
export async function centre(page: Page, locator: ReturnType<Page['locator']>) {
  const box = await locator.boundingBox();
  if (!box) throw new Error('control not on screen');
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}

/** An empty spot of the page (left margin, middle height): a click there deselects. */
export async function emptySpot(page: Page) { return toScreen(page, 30, 250); }

// ---------------------------------------------------------------------------------------------- the mouse
export async function mouseClick(page: Page, p: { x: number; y: number }, { wait = 600, count = 1 } = {}) {
  await page.mouse.move(p.x, p.y, { steps: 6 });
  await page.waitForTimeout(60);
  await page.mouse.click(p.x, p.y, { clickCount: count, delay: 40 });
  if (wait) await page.waitForTimeout(wait);
  await expectTextStoreParity(page, 'after a click');
}
export async function mouseDblclick(page: Page, p: { x: number; y: number }, { wait = 900 } = {}) {
  await page.mouse.move(p.x, p.y, { steps: 4 });
  await page.waitForTimeout(60);
  await page.mouse.dblclick(p.x, p.y, { delay: 40 });
  if (wait) await page.waitForTimeout(wait);
  await expectTextStoreParity(page, 'after a double click');
}
/** Press, hold, move with steps, hold, release: a person dragging. */
export async function mouseDrag(page: Page, a: { x: number; y: number }, b: { x: number; y: number }, { steps = 20, wait = 0 } = {}) {
  await page.mouse.move(a.x, a.y, { steps: 5 });
  await page.waitForTimeout(80);
  await page.mouse.down();
  await page.waitForTimeout(120);
  await page.mouse.move(a.x + (b.x - a.x) * 0.3, a.y + (b.y - a.y) * 0.3, { steps: Math.max(3, Math.round(steps / 3)) });
  await page.mouse.move(b.x, b.y, { steps });
  await page.waitForTimeout(150);
  await page.mouse.up();
  if (wait) await page.waitForTimeout(wait);
  await expectTextStoreParity(page, 'after a drag');
}
/** Drags an object by (dx, dy) page points, grabbing it at fx of its width. */
export async function dragObject(page: Page, o: NativeObject, dx: number, dy: number, fx = 0.3) {
  const a = await pointOn(page, o, fx);
  const s = scaleOf(await surfaceBox(page));
  await mouseDrag(page, a, { x: a.x + dx * s, y: a.y - dy * s });
  await settle(page);
}
/** A click on an empty spot of the page, then Escape twice: nothing selected, no caret. */
export async function deselect(page: Page) {
  // Clicking away first, as a user leaves a text; Escape afterwards only clears what is still selected.
  await mouseClick(page, await emptySpot(page), { wait: 400 });
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(60, 600, { steps: 2 });
  await settle(page);
}

/**
 * Holds the PDFium transactions that start within `windowMs` from now for `ms` each, as a long native commit would (the
 * worker's test hook `__fernworkPdfTestTransactionDelayMs`, see support/zoom-sharp.ts holdCommits); later ones run at
 * once. Keeps "Applying change" on screen long enough on a fast machine, so the next step surely starts inside it.
 * `ms` above `windowMs`: the next transaction can only start after the held one, so it is not held.
 */
export async function holdNextCommit(page: Page, ms = 1500, windowMs = 600) {
  for (const worker of page.workers().filter(w => /pdfium-worker/u.test(w.url()))) {
    await worker.evaluate(([hold, within]) => {
      const until = performance.now() + within;
      Object.defineProperty(globalThis, '__fernworkPdfTestTransactionDelayMs', {
        configurable: true, get: () => (performance.now() < until ? hold : 0),
      });
    }, [ms, windowMs] as const).catch(() => {});
  }
}
/**
 * Holds the next PDFium transaction until the spec opens the gate (the worker's test hook
 * `__fernworkPdfTestTransactionGate`, at most 30 s): its answer comes exactly when the spec says, not after a hold
 * time that a slower or faster typing may beat. Later transactions queue behind it as behind a long native commit.
 * `open()` lets it run and returns how many transactions the gate held (1 when it caught the step).
 */
export async function gateNextCommit(page: Page) {
  const workers = page.workers().filter(w => /pdfium-worker/u.test(w.url()));
  for (const worker of workers) {
    await worker.evaluate(() => {
      let open = () => {};
      const gate = new Promise<void>(resolve => { open = resolve; });
      Object.assign(globalThis, { __fernworkPdfTestTransactionGate: gate, __fernworkPdfTestOpenTransactionGate: open,
        __fernworkPdfTestTransactionGateHeld: 0 });
    }).catch(() => {});
  }
  return {
    /** How many transactions wait at the gate now. */
    async held() {
      let held = 0;
      for (const worker of workers) {
        held += await worker.evaluate(() => Number((globalThis as any).__fernworkPdfTestTransactionGateHeld || 0)).catch(() => 0);
      }
      return held;
    },
    async open() {
      let held = 0;
      for (const worker of workers) {
        held += await worker.evaluate(() => {
          const g = globalThis as any;
          g.__fernworkPdfTestOpenTransactionGate?.();
          g.__fernworkPdfTestTransactionGate = null;
          return Number(g.__fernworkPdfTestTransactionGateHeld || 0);
        }).catch(() => 0);
      }
      return held;
    },
  };
}
/** The status "Applying change …" (`.oo-pdf-apply-status`) once it shows (up to `timeout` ms); '' when it did not. */
export async function busyWithin(page: Page, timeout = 1000) {
  const end = Date.now() + timeout;
  for (;;) {
    const shown = await page.evaluate(() => [...document.querySelectorAll('.oo-pdf-apply-status')]
      .filter(node => { const r = node.getBoundingClientRect(); return r.width > 0 && r.height > 0; })
      .map(node => (node.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 80)).filter(Boolean).join(' | '));
    if (shown || Date.now() > end) return shown;
    await page.waitForTimeout(25);
  }
}

// ---------------------------------------------------------------------------------------------- the mini toolbar
export type BarState = {
  rect: [number, number, number, number]; pressed: Record<string, boolean>; size: string; swatch: string;
  labels: string[]; disabled: string[];
};
export const barState = (page: Page): Promise<BarState | null> => page.evaluate(() => {
  const bar = [...document.querySelectorAll('.oo-pdf-mini-toolbar')].find(e => {
    const r = e.getBoundingClientRect();
    return r.width > 0 && r.right > 0 && r.bottom > 0 && r.left < innerWidth && r.top < innerHeight;
  }) as HTMLElement | undefined;
  if (!bar) return null;
  const r = bar.getBoundingClientRect();
  const pressed: Record<string, boolean> = {};
  for (const name of ['Bold', 'Italic', 'Underline', 'Strikethrough']) {
    const b = bar.querySelector(`[aria-label="${name}"]`);
    if (b) pressed[name] = b.getAttribute('aria-pressed') === 'true';
  }
  // Two forms of the bar: the object bar ("Size", "Text colour") and the rich-text bar ("Rich text size", "Rich text color").
  const size = (bar.querySelector('input[aria-label="Size"], input[aria-label="Rich text size"]') as HTMLInputElement | null)?.value ?? '';
  const well = bar.querySelector('[aria-label="Text colour"], [aria-label="Rich text color"]') as HTMLElement | null;
  const swatch = ((well as HTMLInputElement | null)?.type === 'color' ? (well as HTMLInputElement).value
    : (well?.style.getPropertyValue('--oo-pdf-swatch') || well?.querySelector<HTMLElement>('[style*="--oo-pdf-swatch"]')?.style.getPropertyValue('--oo-pdf-swatch') || '')).trim().toLowerCase();
  const controls = [...bar.querySelectorAll('button, input:not([type="file"])')].filter(e => e.getBoundingClientRect().width > 0);
  return { rect: [r.left, r.top, r.width, r.height].map(Math.round) as [number, number, number, number], pressed, size, swatch,
    labels: controls.map(e => e.getAttribute('aria-label') || ''),
    disabled: controls.filter(e => (e as HTMLButtonElement).disabled).map(e => e.getAttribute('aria-label') || '') };
});
export const barMounts = (page: Page) => page.evaluate(() => (window as any).__barMounts as number);
export function barControl(page: Page, label: string) {
  return page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator(`[aria-label="${label}"]`).first();
}
/** Clicks a control of the mini toolbar with the mouse; false when the bar or the control is not there. */
export async function clickBar(page: Page, label: string, { wait = 900 } = {}) {
  const control = barControl(page, label);
  const box = await control.boundingBox({ timeout: 1500 }).catch(() => null);
  if (!box) return false;
  await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait });
  await settle(page);
  return true;
}
/** A click on a control of the mini toolbar with the mouse and no pause after it (no waiting for the page). */
export async function clickBarNow(page: Page, label: string) {
  const box = await page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first()
    .locator(`[aria-label="${label}"]`).first().boundingBox({ timeout: 1500 }).catch(() => null);
  if (!box) return false;
  await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
  return true;
}
export async function startBarSampling(page: Page) {
  await page.evaluate(() => { const w = window as any; w.__barSamples = []; w.__barSampling = true; });
}
export async function stopBarSampling(page: Page) {
  return page.evaluate(() => { const w = window as any; w.__barSampling = false;
    return w.__barSamples as { t: number; mounts: number; rect: [number, number, number, number] | null }[]; });
}

/** Opens the Properties panel with the top bar's Properties button when it is closed. */
export async function openProperties(page: Page) {
  const panel = page.locator('.oo-pdf-inspector.is-tab-properties').filter({ visible: true });
  if (!await panel.count()) await mouseClick(page, await centre(page, page.getByRole('button', { name: 'Properties', exact: true }).first()), { wait: 700 });
  return page.locator('.oo-pdf-inspector').filter({ visible: true }).first();
}
/** Clicks a control of the Properties panel (opening the panel first); false when the panel has no such control. */
export async function clickProperties(page: Page, label: string) {
  const panel = page.locator('.oo-pdf-inspector.is-tab-properties').filter({ visible: true });
  if (!await panel.count()) {
    await mouseClick(page, await centre(page, page.getByRole('button', { name: 'Properties', exact: true }).first()), { wait: 700 });
  }
  const control = page.locator('.oo-pdf-inspector').filter({ visible: true }).first().locator(`[aria-label="${label}"]`).filter({ visible: true }).first();
  const box = await control.boundingBox({ timeout: 5000 }).catch(() => null);
  if (!box) return false;
  await mouseClick(page, { x: box.x + box.width / 2, y: box.y + box.height / 2 }, { wait: 0 });
  return true;
}

// ---------------------------------------------------------------------------------------------- objects
export const norm = (s: string) => s.replace(/\s+/g, ' ').trim();
export function find(objects: NativeObject[], start: string, nth = 0) {
  const found = objects.filter(o => /text/i.test(o.type) && norm(o.text).startsWith(start))
    .sort((a, b) => b.bounds.top - a.bounds.top);
  expect(found.length, `a text object starting "${start}" (#${nth})`).toBeGreaterThan(nth);
  return found[nth];
}
export const exact = (objects: NativeObject[], text: string) => objects.filter(o => /text/i.test(o.type) && norm(o.text) === text)
  .sort((a, b) => b.bounds.top - a.bounds.top);
export const describe = (o: NativeObject) => `${o.type} "${norm(o.text).slice(0, 30)}" ${o.fill} [${[o.bounds.left, o.bounds.bottom, o.bounds.right, o.bounds.top].map(v => v.toFixed(1)).join(', ')}]`;
const sameBox = (a: Bounds, b: Bounds, tol = 0.5) => Math.abs(a.left - b.left) <= tol && Math.abs(a.right - b.right) <= tol &&
  Math.abs(a.top - b.top) <= tol && Math.abs(a.bottom - b.bottom) <= tol;
/** The object of `after` that is `o` unchanged (same kind, text, colour and box), matched by content and place. */
export const unchangedIn = (after: NativeObject[], o: NativeObject) =>
  after.find(a => a.type === o.type && norm(a.text) === norm(o.text) && a.fill === o.fill && sameBox(a.bounds, o.bounds));
/** Objects of `before` (other than the touched ones) that are no longer on the page unchanged. */
export function changedOthers(before: NativeObject[], after: NativeObject[], touched: NativeObject[]) {
  return before.filter(o => !touched.some(t => t === o || (t.stableId === o.stableId)))
    .filter(o => !unchangedIn(after, o)).map(describe);
}

// ---------------------------------------------------------------------------------------------- pixels
/** The rendered page without selection chrome (Escape, pointer off the page, outlines hidden). */
export async function rendered(page: Page, name: string): Promise<DecodedPng> {
  await page.keyboard.press('Escape');
  await page.mouse.move(60, 600, { steps: 2 });
  await settle(page);
  const box = await surfaceBox(page);
  const chrome = await page.addStyleTag({ content: `${SHAPE_FRAME_OFF} .oo-pdf-page-surface *::before { box-shadow: none !important; } .oo-pdf-page-surface *:not(canvas):not(img) { outline-color: transparent !important;
    border-color: transparent !important; box-shadow: none !important; } .oo-pdf-resize, .oo-pdf-rotate-handle { visibility: hidden !important; }` });
  const buffer = await page.screenshot({ path: outFile(`${name}.png`), clip: box });
  await chrome.evaluate(node => (node as Element).remove());
  return decodePng(new Uint8Array(buffer));
}
/** Screenshot of the whole window for the record (what the user sees, chrome included). */
export const snap = (page: Page, name: string) => page.screenshot({ path: outFile(`${name}.png`) });

/** Pixels that differ by more than `threshold` in any channel, outside the allowed page boxes (+ margin pt). */
export function pixelDiff(before: DecodedPng, after: DecodedPng, allowed: Bounds[] = [], { threshold = 48, margin = 8 } = {}) {
  expect(after.width).toBe(before.width);
  expect(after.height).toBe(before.height);
  const sx = before.width / PAGE_W, sy = before.height / PAGE_H;
  const inside = (px: number, py: number) => allowed.some(b => px >= (b.left - margin) * sx && px <= (b.right + margin) * sx &&
    py >= (PAGE_H - b.top - margin) * sy && py <= (PAGE_H - b.bottom + margin) * sy);
  let count = 0;
  let first: { x: number; y: number } | null = null;
  for (let py = 0; py < before.height; py += 1) for (let px = 0; px < before.width; px += 1) {
    const i = (py * before.width + px) * 4;
    const d = Math.max(Math.abs(before.rgba[i] - after.rgba[i]), Math.abs(before.rgba[i + 1] - after.rgba[i + 1]), Math.abs(before.rgba[i + 2] - after.rgba[i + 2]));
    if (d > threshold && !inside(px, py)) { count += 1; first ??= { x: +(px / sx).toFixed(1), y: +(PAGE_H - py / sy).toFixed(1) }; }
  }
  return { count, first };
}
/** Ink in a page box: dark pixels, and of those the clearly blue ones (b well above r and g). */
export function inkIn(image: DecodedPng, b: Bounds) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  let dark = 0, blue = 0, grey = 0;
  for (let py = Math.max(0, Math.floor((PAGE_H - b.top) * sy)); py < Math.min(image.height, Math.ceil((PAGE_H - b.bottom) * sy)); py += 1) {
    for (let px = Math.max(0, Math.floor(b.left * sx)); px < Math.min(image.width, Math.ceil(b.right * sx)); px += 1) {
      const i = (py * image.width + px) * 4;
      const [r, g, bl] = [image.rgba[i], image.rgba[i + 1], image.rgba[i + 2]];
      if (r + g + bl < 600) { dark += 1; if (bl > r + 50 && bl > g + 20) blue += 1; else if (Math.max(r, g, bl) - Math.min(r, g, bl) < 25) grey += 1; }
    }
  }
  return { dark, blue, grey };
}

// ---------------------------------------------------------------------------------------------- reporting
export function note(type: string, value: unknown) {
  const description = typeof value === 'string' ? value : JSON.stringify(value);
  test.info().annotations.push({ type, description });
  console.log(`[${test.info().title.slice(0, 40)}] ${type}: ${description}`);
}
export function writeJson(name: string, value: unknown) {
  writeFileSync(outFile(name), JSON.stringify(value, null, 1));
}

/**
 * Page `pageNumber` of `file` as MuPDF structured text (`mutool draw -F stext`), every `<char>` tag with its attributes
 * in one order: c, quad, x, y, color, then the rest. mutool 1.28 writes `c` first, 1.23 (Ubuntu 24.04, the cloud runner)
 * writes it last; readers matching `<char c="…" quad="…"` found no character there.
 */
export function stextXml(file: string, pageNumber = 1) {
  const xml = execFileSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', file, String(pageNumber)], { encoding: 'utf8', maxBuffer: 1 << 28 });
  const order = ['c', 'quad', 'x', 'y', 'color'];
  return xml.replace(/<char ([^>]*?)(\/?)>/g, (_, attrs: string, close: string) => {
    const all = [...attrs.matchAll(/([\w-]+)="([^"]*)"/g)].map(m => [m[1], m[2]] as const);
    const rank = (k: string) => (order.includes(k) ? order.indexOf(k) : order.length);
    all.sort((a, b) => rank(a[0]) - rank(b[0]));
    return `<char ${all.map(([k, v]) => `${k}="${v}"`).join(' ')}${close}>`;
  });
}

/**
 * mutool cuts a font's name at 31 characters, subset tag included ("LiberationSans-BoldItali"); pdffonts has it whole.
 * Returns what turns mutool's name of a font in `file` into the whole one, without the tag.
 */
export function wholeFontNames(file: string) {
  const untagged = (name: string) => name.replace(/^[A-Z]{6}\+/u, '');
  const whole = new Map(execFileSync('pdffonts', [file], { encoding: 'utf8' }).split('\n').slice(2).map(line => line.split(/\s/u)[0])
    .filter(name => name.length > 31).map(name => [untagged(name.slice(0, 31)), untagged(name)]));
  return (name: string) => whole.get(untagged(name)) || untagged(name);
}

/** The font names (subset prefix dropped) the saved page uses on the line that starts with `start` (mutool stext). */
export async function faceOf(page: Page, start: string) {
  const b64 = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const bytes = new Uint8Array((await engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`face-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  return faceInFile(file, start);
}

/** The same for a PDF on disk, as a user saved it. */
export function faceInFile(file: string, start: string) {
  const xml = stextXml(file);
  const wholeName = wholeFontNames(file);
  const names = new Set<string>();
  for (const line of xml.split('<line').slice(1)) {
    const body = line.split('</line>')[0];
    // mutool writes characters outside ASCII as numeric entities (ü is &#xfc;).
    const text = [...body.matchAll(/ c="([^"]*)"/g)].map(m => m[1].replace(/&#x([0-9a-f]+);/giu, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
      .replace(/&amp;/g, '&').replace(/&quot;/g, '"')).join('');
    if (!text.replace(/\s+/g, ' ').trim().startsWith(start)) continue;
    for (const m of body.matchAll(/<font name="([^"]*)"/g)) names.add(wholeName(m[1]));
  }
  return [...names];
}

/** The text the caret's field has selected (editing), or the document selection. */
export const selectedText = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLTextAreaElement | null;
  if (e && 'selectionStart' in e && typeof e.value === 'string') return e.value.slice(e.selectionStart ?? 0, e.selectionEnd ?? 0);
  return String(getSelection() || '');
});
export const editing = (page: Page) => page.evaluate(() => {
  const e = document.activeElement as HTMLElement | null;
  return !!e && (e.tagName === 'TEXTAREA' || e.isContentEditable);
});
/** The selected frame(s) on the page (screen rectangles). */
export const selectedFrames = (page: Page) => page.$$eval('.oo-pdf-sheet .is-selected', els => els.map(e => {
  const r = e.getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(v => +v.toFixed(1));
}).filter(r => r[2] > 0));
