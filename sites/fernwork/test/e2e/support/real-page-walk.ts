import { expect, test, type Browser, type Page, type TestInfo } from '@playwright/test';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodePng } from '../../helpers/drag-composition-pixels';
import { busyNotices, editorState } from './editor';

// What a user does in the first minute with a file, on every file of the corpus, in the real page with mouse and keyboard:
// open, Edit PDF, click, delete, drag, type, and Undo after each. The matrix (apps/bergwork-pdf/tests/matrix) drives the engine
// without the page; on 2027-01-02 a plan whose hatching is 10 000 small pictures hung the app at "Edit PDF" while files of
// the same build were green there every night. Nothing here knows the file: a step is red when the page stands still, looks
// different from what it should, or shows an error.

const MANIFEST = fileURLToPath(new URL('../../../../../apps/bergwork-pdf/tests/corpus/manifest.json', import.meta.url));
const CORPUS = [process.env.BERGWORK_PDF_CORPUS, path.join(homedir(), 'fw', 'pdf-corpus')]
  .find(dir => dir && existsSync(dir));

export const LIMITS = {
  openMs: 30_000, // until the first page is painted and the session is open
  standstillMs: 3_000, // the longest time without a frame during a step: longer reads as "it hangs"
  settleMs: 20_000, // until a change is written
  editShare: 0.06, // pixels that may look different after "Edit PDF": thin frames, not areas
  undoShare: 0.002, // pixels that may differ after an Undo
};

export interface Cell { datei: string; erzeuger: string; bedienung: string; ergebnis: 'ok' | 'rot' | 'fehler' | 'nicht-anwendbar'; grund?: string; messwerte?: Record<string, number> }
interface CorpusFile { id: string; bytes: number; producer: string | null; tags: string[] }

export function corpusFiles(): { root: string; files: CorpusFile[] } | null {
  if (!CORPUS || !existsSync(MANIFEST)) return null;
  const only = process.env.FW_WALK_FILES?.split(',').filter(Boolean);
  const files = (JSON.parse(readFileSync(MANIFEST, 'utf8')).files as CorpusFile[])
    .filter(file => (only ? only.includes(file.id) : !file.tags.some(tag => ['broken', 'encrypted'].includes(tag)) && file.bytes < 40e6))
    .filter(file => existsSync(path.join(CORPUS, file.id)));
  return { root: CORPUS, files };
}

// The sheet as it is shown, without the bars that float above it. Nothing is made visible: that showed the editor's hidden
// previews too, and a half-transparent circle looked darker after an Undo that was right.
const HIDE_BARS = `body *:not(:has(.oo-pdf-sheet), .oo-pdf-sheet, .oo-pdf-sheet *),
  .oo-pdf-sheet :is(.oo-pdf-mini-toolbar, .oo-pdf-selection-menu, .oo-pdf-stack-chip) { visibility: hidden !important; }
  .oo-pdf-sheet :is(.oo-pdf-mini-toolbar, .oo-pdf-selection-menu, .oo-pdf-stack-chip) * { visibility: hidden !important; }`;

type Picture = { width: number; height: number; rgba: Uint8Array; png: Buffer };
async function picture(page: Page, clip: { x: number; y: number; width: number; height: number }): Promise<Picture> {
  const png = await page.screenshot({ clip, style: HIDE_BARS, timeout: 30_000 });
  return { ...decodePng(png), png };
}

/** The share of pixels that clearly changed. */
export function changedShare(a: Omit<Picture, 'png'>, b: Omit<Picture, 'png'>): number {
  if (a.width !== b.width || a.height !== b.height) return 1;
  let changed = 0;
  for (let at = 0; at < a.rgba.length; at += 4) {
    if (Math.max(Math.abs(a.rgba[at] - b.rgba[at]), Math.abs(a.rgba[at + 1] - b.rgba[at + 1]), Math.abs(a.rgba[at + 2] - b.rgba[at + 2])) > 40) changed += 1;
  }
  return changed / (a.rgba.length / 4);
}

const blank = ({ rgba }: Picture) => { for (let at = 0; at < rgba.length; at += 4) if (Math.min(rgba[at], rgba[at + 1], rgba[at + 2]) < 245) return false; return true; };

async function walkFile(browser: Browser, baseURL: string, file: string, id: string, producer: string, info: TestInfo): Promise<Cell[]> {
  const cells: Cell[] = [], errors: string[] = [];
  const context = await browser.newContext({ baseURL, viewport: { width: 1280, height: 900 }, locale: 'en-US' });
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(`page error: ${error.message}`.slice(0, 200)));
  page.on('crash', () => errors.push('the page crashed'));
  await page.addInitScript(() => {
    const state = (window as any).__walk = { last: performance.now(), gap: 0, toasts: [] as string[] };
    const frame = () => { const now = performance.now(); state.gap = Math.max(state.gap, now - state.last); state.last = now; requestAnimationFrame(frame); };
    requestAnimationFrame(frame);
    new MutationObserver(records => { for (const record of records) for (const node of record.addedNodes) {
      const toast = node instanceof Element ? (node.matches('.toast-error') ? node : node.querySelector('.toast-error')) : null;
      if (toast) state.toasts.push((toast.textContent || '').trim().slice(0, 160));
    } }).observe(document, { childList: true, subtree: true });
  });
  const step = async (name: string, run: () => Promise<Record<string, number> | string | null>) => {
    await page.evaluate(() => { const w = (window as any).__walk; w.gap = 0; w.last = performance.now(); w.toasts.length = 0; });
    errors.length = 0; stillBefore = null;
    let cell: Cell = { datei: id, erzeuger: producer, bedienung: name, ergebnis: 'ok' };
    try {
      const result = await run();
      await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(done))));
      const gap = await stillTime();
      const seen = { gap, ...await page.evaluate(() => ({ toasts: [...(window as any).__walk.toasts] as string[] })) };
      if (result === null) cell.ergebnis = 'nicht-anwendbar';
      else if (typeof result === 'string') cell = { ...cell, ergebnis: 'rot', grund: result };
      else cell.messwerte = Object.fromEntries(Object.entries({ ...result, stillMs: gap }).map(([key, value]) => [key, Math.round(value * 1000) / 1000]));
      const trouble = seen.gap > LIMITS.standstillMs ? `stands still for ${(seen.gap / 1000).toFixed(1)} s` : errors[0] || (seen.toasts[0] && `error shown: ${seen.toasts[0]}`);
      if (trouble && cell.ergebnis !== 'rot') cell = { ...cell, ergebnis: 'rot', grund: trouble };
    } catch (error: any) {
      cell = { ...cell, ergebnis: 'rot', grund: errors[0] || String(error?.message || error).replace(/\u001b\[\d+m/g, '').split('\n').slice(0, 2).join(' ').slice(0, 200) };
    }
    cells.push(cell);
    if (cell.ergebnis === 'rot') {
      await page.screenshot({ path: info.outputPath(`${id.replace(/[^\w.-]+/g, '_')}-${name}.png`), timeout: 10_000 }).catch(() => {});
    }
    return cell.ergebnis;
  };
  // The longest time without a frame so far in this step. Read before a picture is taken: that stops the page itself.
  let stillBefore: number | null = null;
  const stillTime = async () => (stillBefore ??= await page.evaluate(() => (window as any).__walk.gap as number));
  const idle = async () => {
    const started = Date.now();
    await page.waitForTimeout(150);
    // A question to the user ("Choose a font to continue") waits for an answer, nothing is being written then.
    const asks = () => page.locator('.oo-pdf-session-notice.is-actionable').filter({ visible: true }).count();
    await expect.poll(async () => (await asks() ? 0 : (await busyNotices(page)).length), { timeout: LIMITS.settleMs, intervals: [100, 200], message: 'a change is still being written' }).toBe(0);
    return Date.now() - started;
  };
  const past = async () => (await editorState(page)).history?.past ?? 0;

  try {
    let clip = { x: 0, y: 0, width: 1, height: 1 };
    await page.goto('/tools/pdf-tools#organize');
    await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
    const opened = await step('oeffnen', async () => {
      const started = Date.now();
      await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
      await page.waitForFunction(() => (document.querySelector('.oo-pdf-sheet canvas') as HTMLCanvasElement | null)?.width! > 0 &&
        (window as any).__fernworkPdfSession?.status === 'open', undefined, { timeout: LIMITS.openMs });
      return { ms: Date.now() - started };
    });
    if (opened !== 'ok') return cells;
    await page.waitForTimeout(800);
    const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
    const left = Math.max(sheet.x, 4), top = Math.max(sheet.y, 130);
    clip = { x: Math.ceil(left), y: Math.ceil(top), width: Math.floor(Math.min(sheet.x + sheet.width, 1276) - left), height: Math.floor(Math.min(sheet.y + sheet.height, 830) - top) };
    if (clip.width < 20 || clip.height < 20) return cells;
    // At rest: two pictures in a row are the same (a large map is drawn in tiles, sharper ones come later).
    const scroll = await page.evaluate(() => { const view = document.querySelector('.oo-pdf-viewport')!; return [view.scrollLeft, view.scrollTop]; });
    const settled = async () => {
      // Undo shows the place it changed: back to where the first picture was taken.
      await page.evaluate(([x, y]) => document.querySelector('.oo-pdf-viewport')!.scrollTo({ left: x, top: y, behavior: 'instant' }), scroll);
      // The bars above may have grown or shrunk and pushed the page: the clip goes with the sheet.
      const now = (await page.locator('.oo-pdf-sheet').first().boundingBox()) || sheet;
      const view = { ...clip, x: Math.round(clip.x + now.x - sheet.x), y: Math.round(clip.y + now.y - sheet.y) };
      let last = await picture(page, view);
      for (let n = 0; n < 12; n += 1) {
        await page.waitForTimeout(500);
        const next = await picture(page, view);
        if (changedShare(last, next) === 0) return next;
        last = next;
      }
      return last;
    };
    const keep = (name: string, image: Picture) => writeFileSync(info.outputPath(`${id.replace(/[^\w.-]+/g, '_')}-${name}.png`), image.png);
    let plain = await settled();
    // A page that is still white may be a blank one or one not painted yet: it gets the time a page has to open.
    for (const until = Date.now() + LIMITS.openMs; blank(plain) && Date.now() < until;) { await page.waitForTimeout(1000); plain = await settled(); }

    await step('bearbeiten', async () => {
      const started = Date.now();
      const button = page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first();
      await button.click({ timeout: LIMITS.openMs });
      await expect.poll(async () => (await editorState(page)).tool).toBe('select');
      const ms = Date.now() - started;
      await page.waitForTimeout(1200);
      const stillMs = await stillTime();
      const before = plain;
      plain = await settled();
      const share = changedShare(before, plain);
      if (share > LIMITS.editShare) {
        keep('vorher', before); keep('nachher', plain);
        return `the page looks different after "Edit PDF" (${(share * 100).toFixed(1)} % of it)`;
      }
      return { ms, share, stillMs, nodes: await page.evaluate(() => document.querySelectorAll('.oo-pdf-sheet *').length) };
    });

    // Places with ink, spread over the page: what someone would click.
    const spots: { x: number; y: number }[] = [];
    const ink = (x: number, y: number) => { const at = (y * plain.width + x) * 4; return Math.min(plain.rgba[at], plain.rgba[at + 1], plain.rgba[at + 2]) < 200; };
    for (const [fx, fy] of [[0.3, 0.2], [0.6, 0.45], [0.45, 0.7], [0.75, 0.25], [0.2, 0.55]]) {
      search: for (let r = 0; r < 90; r += 3) for (let a = 0; a < 12; a += 1) {
        const x = Math.round(plain.width * fx + r * Math.cos(a * Math.PI / 6)), y = Math.round(plain.height * fy + r * Math.sin(a * Math.PI / 6));
        if (x > 8 && y > 8 && x < plain.width - 8 && y < plain.height - 8 && ink(x, y)) { spots.push({ x: clip.x + x, y: clip.y + y }); break search; }
      }
    }
    const undone = async (before: number, name: string) => {
      // Undo until the history is where it was; a step may be several only if the editor made it several.
      await page.keyboard.press('Escape'); await page.keyboard.press('Escape');
      for (let n = 0; n < 4 && await past() > before; n += 1) { await page.keyboard.press('Control+z'); await idle(); }
      if (await past() !== before) return 'Undo did not take the change back';
      await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); await page.mouse.move(2, 500); await page.waitForTimeout(300);
      await stillTime();
      await page.keyboard.press('Escape'); await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur?.());
      const after = await settled(), share = changedShare(plain, after);
      if (share <= LIMITS.undoShare) return share;
      keep(`${name}-vorher`, plain); keep(`${name}-nachher`, after);
      return `the page looks different after Undo (${(share * 100).toFixed(2)} % of it)`;
    };
    const selected = async () => Boolean((await editorState(page)).selection);

    await step('klicken', async () => {
      if (!spots.length) return null;
      for (const spot of spots) { await page.mouse.click(spot.x, spot.y); await page.waitForTimeout(250); }
      await page.keyboard.press('Escape');
      return { spots: spots.length };
    });
    const change = async (name: string, spot: { x: number; y: number } | undefined, act: (spot: { x: number; y: number }) => Promise<void>) => step(name, async () => {
      if (!spot) return null;
      const before = await past();
      await page.mouse.click(spot.x, spot.y); await page.waitForTimeout(300);
      if (!await selected()) return null;
      await act(spot);
      const ms = await idle();
      if (await past() === before) return null;
      const back = await undone(before, name);
      return typeof back === 'string' ? back : { ms, share: back };
    });
    await change('loeschen', spots[0], async () => { await page.keyboard.press('Delete'); });
    await change('ziehen', spots[1] || spots[0], async spot => {
      await page.mouse.move(spot.x, spot.y); await page.mouse.down(); await page.mouse.move(spot.x + 40, spot.y + 30, { steps: 6 }); await page.mouse.up();
    });
    await step('tippen', async () => {
      const box = await page.evaluate(({ x, y, width, height }) => {
        for (const node of document.querySelectorAll('.oo-pdf-sheet .oo-pdf-textbox')) {
          const r = node.getBoundingClientRect();
          if (r.width > 30 && r.height > 6 && r.left > x && r.top > y && r.right < x + width && r.bottom < y + height) return { x: r.left + Math.min(r.width / 2, 60), y: r.top + r.height / 2 };
        }
        return null;
      }, clip);
      if (!box) return null;
      const before = await past();
      await page.mouse.dblclick(box.x, box.y); await page.waitForTimeout(400);
      if (!await page.evaluate(() => document.activeElement?.matches('textarea, input, [contenteditable="true"]'))) return null;
      await page.keyboard.press('End'); await page.keyboard.type('ab'); await page.waitForTimeout(200);
      await page.keyboard.press('Escape');
      const ms = await idle();
      if (await page.locator('.oo-pdf-session-notice.is-actionable').filter({ visible: true }).count()) return null;
      // The same text once more: a change that leaves it locked or lost shows only now.
      await page.waitForTimeout(1_500);
      await page.keyboard.press('Escape'); await page.mouse.dblclick(box.x, box.y); await page.waitForTimeout(400);
      if (!await page.evaluate(() => document.activeElement?.matches('textarea, input, [contenteditable="true"]'))) return 'the text cannot be edited a second time';
      await page.keyboard.press('End'); await page.keyboard.type('c'); await page.waitForTimeout(200); await page.keyboard.press('Escape'); await idle();
      const back = await undone(before, 'tippen');
      return typeof back === 'string' ? back : { ms, share: back };
    });
    return cells;
  } catch (error: any) {
    cells.push({ datei: id, erzeuger: producer, bedienung: 'ablauf', ergebnis: 'fehler', grund: String(error?.message || error).slice(0, 200) });
    return cells;
  } finally {
    await context.close().catch(() => {});
  }
}

/** Walks through every `parts`-th file from `part`; red cells fail the test, all cells are attached for the comparison of the nights. */
export async function walkPart(browser: Browser, baseURL: string, part: number, parts: number, info: TestInfo): Promise<Cell[]> {
  const corpus = corpusFiles()!;
  const cells: Cell[] = [];
  for (const [index, file] of corpus.files.entries()) {
    if (index % parts !== part - 1) continue;
    const found = await walkFile(browser, baseURL, path.join(corpus.root, file.id), file.id, file.producer || '', info);
    cells.push(...found);
    const red = found.filter(cell => ['rot', 'fehler'].includes(cell.ergebnis));
    console.log(`${file.id}: ${red.length ? red.map(cell => `${cell.bedienung}: ${cell.grund}`).join(' | ') : 'ok'}`);
  }
  await info.attach(`zellen-${part}.jsonl`, { body: cells.map(cell => JSON.stringify(cell)).join('\n'), contentType: 'text/plain' });
  return cells;
}

/** The tests of one browser: the corpus in 24 parts, which run side by side. */
export function walkTests(where: string) {
  const parts = Number(process.env.FW_WALK_PARTS || 24);
  test.describe(`every file of the corpus in the real page, ${where}`, { tag: '@weekly' }, () => {
    test.skip(!['all', undefined].includes(process.env.PW_SPEC_SET), 'runs by itself at night');
    test.skip(!corpusFiles(), 'The corpus is not on this machine.');
    test.describe.configure({ mode: 'parallel' });
    for (let part = 1; part <= parts; part += 1) test(`part ${part} of ${parts}`, { tag: '@private-slow' }, async ({ browser, baseURL }, info) => {
      test.skip(info.project.name !== 'chromium', 'one size is enough');
      test.setTimeout(45 * 60_000);
      const red = (await walkPart(browser, baseURL!, part, parts, info)).filter(cell => cell.ergebnis === 'rot' || cell.ergebnis === 'fehler');
      expect(red.map(cell => `${cell.datei} · ${cell.bedienung}: ${cell.grund}`), 'steps that hang, look wrong or show an error').toEqual([]);
    });
  });
}
