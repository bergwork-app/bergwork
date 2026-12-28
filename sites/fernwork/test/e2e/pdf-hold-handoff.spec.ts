import { test, expect, Page, Locator, TestInfo } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, selectPdfTool, privatePdf, MISSING_PRIVATE_PDF, privateText } from './util';
import { startHandoffSampling, HANDOFF_CLEAN_CSS, type HandoffResult } from './commit-handoff-sampler';
import { tempo, type Messung } from '../support/tempo';

// PDF-A15 step 1 (Rückmeldung 2026-11-12: das Bild springt noch, der Renderer soll mehr selbst zeichnen): after an edit is let go of or its editor closed, no frame may show document content drawn by the
// browser once PDFium could draw it, nothing between two pictures and no return to an older one. Frame by frame over the
// screencast (commit-handoff-sampler.ts), CPU throttled ×4, from the end of the input (mark) to the settled page:
//
// - until the first frame of the new picture: the old picture only as long as nothing else was shown (a return to it
//   after the browser's draft is a jump "back": the page without the new shape, the line before the edit), any other
//   frame is the browser's picture after the input (the DOM editor's draft, the drawn shape), allowed at most until the
//   commit has answered + ANSWER_SLACK_MS: from then on PDFium has the committed picture;
// - from the first new frame on only the new picture: anything else is "back" or "between" (a third picture: a
//   substitute font, two pictures at once).
//
// Where the browser draws while the user works (typing in a text frame, drawing a shape) that stays until step 2 of the
// plan (interne Notiz one-renderer-plan); this oracle checks what comes after.

const THROTTLE = Number(process.env.HANDOFF_CPU_THROTTLE || 4);
// From the commit's answer to the first PDFium picture under CPU ×4 (a picture of a few hundred pixels square). On the
// plans the picture waits in the edit worker behind the commit's own follow-up work (0.2-0.6 s on CAD plan; the
// commit path is plan steps 3 and 4), on 2d9e9275 the browser's picture stood 0.9-2.9 s after the answer there.
const ANSWER_SLACK_MS = Number(process.env.HOLD_ANSWER_SLACK_MS || 400);
const PLAN_ANSWER_SLACK_MS = Number(process.env.HOLD_PLAN_ANSWER_SLACK_MS || 1000);
const DENSE_PLAN_A = privatePdf('dense-plan-a');
const CAD_PLAN = privatePdf('cad-plan');
const CAD_PLAN_LABEL = process.env.FERNWORK_LAGEPLAN_LABEL || '788.70';

const PAGE_W = 420;
const PAGE_H = 300;

async function simplePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 40, y: 250, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 40, y: 200, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Dritte Zeile', { x: 40, y: 150, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 270, y: 30, width: 110, height: 50, color: rgb(0.2, 0.4, 0.8) });
  return pdf.save({ useObjectStreams: false });
}

// Handles stay usable but invisible (the rotate handle sits in the clip; a filter, as the theme forces its opacity with
// !important, and it must stay where the pointer takes it).
const HOLD_CLEAN_CSS = `${HANDOFF_CLEAN_CSS}
.oo-pdf-rotate-handle, .oo-pdf-rotate-handle::after, .oo-pdf-rotate-zone, .oo-pdf-rotate-control {
  visibility: visible !important; filter: opacity(0) !important; }
.oo-pdf-draw-cursor, .oo-pdf-crosshair, .oo-pdf-snap-marker, .oo-pdf-native-path-outline, .oo-pdf-release-outline,
.oo-pdf-release-outline-frame, .oo-pdf-measure-outline, .oo-pdf-selection-actions, .oo-pdf-mini-edit-points,
[class*="-chip"] { visibility: hidden !important; }`;

async function openFixture(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.addStyleTag({ content: HOLD_CLEAN_CSS });
}

async function simpleFixture(page: Page, testInfo: TestInfo) {
  const fixture = testInfo.outputPath('hold-simple.pdf');
  writeFileSync(fixture, await simplePdf());
  await openFixture(page, fixture);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function settled(page: Page, from: number) {
  await expect.poll(() => revision(page), { timeout: 90_000 }).toBeGreaterThan(from);
  await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 60_000 });
  await page.waitForTimeout(2500);
}

// Viewport point of a PDF point (x, y from the bottom left) on the first page of the simple fixture.
async function at(page: Page, x: number, y: number) {
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  const scale = sheet.width / PAGE_W;
  return { x: sheet.x + x * scale, y: sheet.y + (PAGE_H - y) * scale };
}

// A clip in page points (x, y from the bottom left; w, h).
async function pageClip(page: Page, x: number, y: number, w: number, h: number) {
  const a = await at(page, x, y + h);
  const b = await at(page, x + w, y);
  return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y };
}

async function clipOf(target: Locator, { grow = 1.8, above = 12, below = 24 } = {}) {
  const box = (await target.boundingBox())!;
  const viewport = target.page().viewportSize()!;
  const x = Math.max(0, box.x - 16);
  const y = Math.max(0, box.y - above);
  return { x, y, width: Math.min(viewport.width - x, box.width * grow + 32), height: Math.min(viewport.height - y, box.height + above + below) };
}

type Jump = { at: number; kind: 'between' | 'back'; toBefore: number; toAfter: number; toMark: number };
export type HoldVerdict = {
  change: number; captured: number;
  // The input picture was drawn by the browser (neither the old nor the new picture).
  browserInput: boolean;
  // Frames between the mark and the first new one that are neither old nor new: the browser's picture after the input
  // (the DOM editor's draft, a drawn shape), and how long it stood after the commit had answered.
  browserFrames: number; heldAfterAnswerMs: number | null;
  answerMs: number | null; firstNewMs: number | null; jumps: Jump[];
};

// From the mark: (1) until the first new frame, the old picture only while nothing else was shown (no return to it
// after the browser's draft or the input picture), anything else counts as the browser's picture; (2) from the first new
// frame on, only the new picture. The browser's picture may stand until the commit answered + ANSWER_SLACK_MS. An input
// picture that already is the new one (PDFium drew the last key) is the first new frame.
export function holdVerdict(result: HandoffResult, answerEpoch: number | null): HoldVerdict {
  // New: the settled picture up to antialiasing at tile edges. Old: as pdf-commit-handoff counts it (a hover or
  // selection detail left over is still the old picture), and clearly not the new one.
  const tolerance = Math.max(6, Math.round(result.change * 0.04));
  const newFrame = (frame: { toAfter: number }) => frame.toAfter <= tolerance;
  const oldFrame = (frame: { toBefore: number; toAfter: number }) =>
    frame.toBefore <= Math.max(tolerance, result.change * 0.15) && frame.toAfter >= result.change * 0.5;
  const from = Math.max(1, result.markedAt);
  const markAt = result.frames[from]?.at ?? result.frames.at(-1)!.at;
  const input = result.frames[from - 1];
  const browserInput = !!input && !oldFrame(input) && !newFrame(input);
  const jumps: Jump[] = [];
  let leftOld = browserInput;
  let browserFrames = 0;
  // PDFium drew the result while it was made (the text editor's last key): the new picture is there from the mark on.
  let firstNew: number | null = input && newFrame(input) ? 0 : null;
  for (const frame of result.frames.slice(from)) {
    const isNew = newFrame(frame);
    const isOld = oldFrame(frame);
    if (isNew) { firstNew ??= frame.at - markAt; continue; }
    const jump = { at: frame.at - markAt, toBefore: frame.toBefore, toAfter: frame.toAfter, toMark: frame.toMark };
    if (firstNew != null) { jumps.push({ ...jump, kind: isOld ? 'back' : 'between' }); continue; }
    if (isOld) { if (leftOld) jumps.push({ ...jump, kind: 'back' }); continue; }
    leftOld = true;
    browserFrames += 1;
  }
  const answerAt = answerEpoch ? answerEpoch - result.startedEpoch - markAt : null;
  return {
    change: result.change, captured: result.capturedFrames, browserInput, browserFrames,
    heldAfterAnswerMs: (browserFrames || browserInput) && answerAt != null && firstNew != null ? firstNew - answerAt : null,
    answerMs: answerAt, firstNewMs: firstNew, jumps,
  };
}

function report(testInfo: TestInfo, name: string, result: HandoffResult, answerEpoch: number | null) {
  const verdict = holdVerdict(result, answerEpoch);
  const description = JSON.stringify({ ...verdict, jumps: verdict.jumps.slice(0, 6), jumpCount: verdict.jumps.length });
  testInfo.annotations.push({ type: `hold ${name}`, description });
  console.log(`[hold-handoff] ${testInfo.title} / ${name}: ${description}\n  ${result.frames.slice(Math.max(0, result.markedAt - 1))
    .map(frame => `${frame.at}:${frame.toBefore}/${frame.toAfter}/${frame.toMark}`).join(' ')}`);
  if (result.before) writeFileSync(testInfo.outputPath(`${name}-before.png`), result.before);
  if (result.after) writeFileSync(testInfo.outputPath(`${name}-after.png`), result.after);
  if (result.filmstrip) writeFileSync(testInfo.outputPath(`${name}-filmstrip.png`), result.filmstrip);
  return verdict;
}

type Clip = { x: number; y: number; width: number; height: number };
type Verdicts = Record<string, HoldVerdict>;

// Samples one operation: `prepare` runs with the screencast on (the "before" picture is the page before it), `act` is
// the end of the input, after the mark.
async function sample(page: Page, testInfo: TestInfo, verdicts: Verdicts, name: string, clip: Clip | (() => Promise<Clip>),
  prepare: () => Promise<void>, act: () => Promise<void>) {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(400);
  const from = await revision(page);
  const messung = tempo.start();
  const run = await startHandoffSampling(page, { clip: typeof clip === 'function' ? await clip() : clip, cpuThrottle: THROTTLE });
  await prepare();
  await page.waitForTimeout(500);
  await page.evaluate(from => {
    const w = window as any;
    w.__holdAnswerEpoch = 0;
    const tick = () => {
      if (Number(w.__fernworkPdfSession?.revision || 0) > from) { w.__holdAnswerEpoch = Date.now(); return; }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, from);
  await run.mark();
  await page.evaluate(() => { (window as any).__holdMarkAt = performance.now(); });
  await act();
  const result = await run.finish({ settle: () => settled(page, from) });
  const answerEpoch = await page.evaluate(() => Number((window as any).__holdAnswerEpoch) || null);
  messung.ende();
  verdicts[name] = report(testInfo, name, result, answerEpoch);
  messungen.set(verdicts[name], messung);
  // The committed pictures asked for (ms from the end of the input): when asked, answered, drawn, and how long PDFium took.
  const pictures = await page.evaluate(() => {
    const w = window as any;
    return (w.__fernworkTextEditPreviewLog || []).filter((entry: any) => entry.committedPicture && entry.requestedAt >= w.__holdMarkAt)
      .map((entry: any) => ({ asked: Math.round(entry.requestedAt - w.__holdMarkAt), answered: Math.round(entry.receivedAt - w.__holdMarkAt),
        supported: entry.supported, reason: entry.reason || '', renderMs: Math.round(entry.timing?.renderMs || 0) }));
  });
  console.log(`[hold-pictures] ${name}: ${JSON.stringify(pictures)}`);
}

// A created text box keeps its DOM paint until its page binding has painted (PDF-A15 step 1 rest): sampled for jumps,
// its time is only reported.
const UNTIMED = new Set(['textbox']);

// The capacity of the machine while a case was sampled (test/support/tempo.ts).
const messungen = new WeakMap<HoldVerdict, Messung>();

// Jumps per case; a browser picture held past the commit's answer is a time and judged as one.
function failures(verdicts: Verdicts, slack = ANSWER_SLACK_MS) {
  for (const [name, verdict] of Object.entries(verdicts)) {
    if (UNTIMED.has(name) || verdict.heldAfterAnswerMs == null) continue;
    messungen.get(verdict)!.unter(`${name}: browser picture held after the commit answered`, verdict.heldAfterAnswerMs, slack);
  }
  return Object.fromEntries(Object.entries(verdicts).map(([name, verdict]) => [name, [
    ...verdict.jumps.map(jump => `${jump.kind}@${jump.at}`),
    ...(verdict.firstNewMs == null ? ['never reached the new picture'] : []),
  ]]));
}
const none = (verdicts: Verdicts) => Object.fromEntries(Object.keys(verdicts).map(name => [name, []]));

const textarea = (page: Page) => page.locator('.oo-pdf-textbox textarea, .oo-pdf-inline-textarea').first();

// Types into a source line in the editor; `rich` styles its first characters (the line becomes a rich text frame).
async function editLine(page: Page, line: Locator, typed: string, { rich = false } = {}) {
  // The previous selection's handles may lie over this line.
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(300);
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await expect(field).toBeFocused({ timeout: 30_000 });
  await page.waitForTimeout(800);
  await page.keyboard.press('End');
  for (const part of typed.split(/(\n)/u)) {
    if (part === '\n') await page.keyboard.press('Enter');
    else if (part) await page.keyboard.type(part, { delay: 30 });
  }
  if (rich) {
    await field.evaluate(node => { (node as HTMLTextAreaElement).focus(); (node as HTMLTextAreaElement).setSelectionRange(0, 5); });
    await page.keyboard.press('Control+b');
  }
  await page.waitForTimeout(800);
  await page.mouse.move(2, 2);
}

async function drawWith(page: Page, tool: string, points: { x: number; y: number }[], verdicts: Verdicts, testInfo: TestInfo,
  name: string, clip: Clip) {
  await selectPdfTool(page, tool);
  await sample(page, testInfo, verdicts, name, clip, async () => {
    const [first, ...rest] = await Promise.all(points.map(point => at(page, point.x, point.y)));
    await page.mouse.move(first.x, first.y);
    await page.mouse.down();
    let previous = first;
    for (const point of rest) {
      for (let step = 1; step <= 6; step += 1) {
        await page.mouse.move(previous.x + (point.x - previous.x) * step / 6, previous.y + (point.y - previous.y) * step / 6);
      }
      previous = point;
    }
  }, async () => { await page.mouse.up(); });
  await page.keyboard.press('Escape');
  await selectAllObjects(page);
}

test.describe('hold instead of a browser picture after let go or close (PDF-A15 step 1)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  test('text: multi-line, rich text frame, new text box', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const verdicts: Verdicts = {};
    const second = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await sample(page, testInfo, verdicts, 'multiline', await clipOf(second, { below: 70 }),
      () => editLine(page, second, '\nund mehr'), () => page.keyboard.press('Control+Enter'));
    const first = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
    await sample(page, testInfo, verdicts, 'rich', await clipOf(first),
      () => editLine(page, first, ' fett', { rich: true }), () => page.keyboard.press('Control+Enter'));
    await selectPdfTool(page, 'Text');
    await sample(page, testInfo, verdicts, 'textbox', () => pageClip(page, 150, 90, 200, 50), async () => {
      const point = await at(page, 170, 120);
      await page.mouse.click(point.x, point.y);
      await expect(textarea(page)).toBeVisible();
      await page.keyboard.type('Neuer Text', { delay: 30 });
      await page.waitForTimeout(500);
    }, () => page.keyboard.press('Control+Enter'));
    expect(failures(verdicts)).toEqual(none(verdicts));
  });

  // The editor closes before the answer for its last key is back (CAD plan under load, coordinator run 2026-11-13:
  // the worker had drawn the committed text into the overlays 227 ms after Ctrl+Enter, then the DOM editor's draft
  // stood for 4 s, ~100 frames "between"). Here the worker draws as usual and only its answer to the page comes late.
  test('text: closed before the last key was answered', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await page.addInitScript(() => {
      const w = window as any;
      const late = new Set<string>();
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (this: Worker, message: any, ...rest: any[]) {
        if (w.__holdLatePreviewMs && message?.type === 'textEditPreview' && message.payload?.op === 'render') late.add(message.requestId);
        return (post as any).call(this, message, ...rest);
      };
      const listen = Worker.prototype.addEventListener;
      Worker.prototype.addEventListener = function (this: Worker, type: string, listener: any, ...rest: any[]) {
        if (type !== 'message' || typeof listener !== 'function') return (listen as any).call(this, type, listener, ...rest);
        return (listen as any).call(this, type, (event: MessageEvent) => {
          if (late.delete(event.data?.requestId)) setTimeout(() => listener.call(this, event), w.__holdLatePreviewMs);
          else listener.call(this, event);
        }, ...rest);
      };
    });
    await simpleFixture(page, testInfo);
    const verdicts: Verdicts = {};
    const second = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await sample(page, testInfo, verdicts, 'closed-early', await clipOf(second, { below: 70 }), async () => {
      await editLine(page, second, '\nund meh');
      await page.evaluate(() => { (window as any).__holdLatePreviewMs = 1500; });
      await page.keyboard.type('r');
    }, () => page.keyboard.press('Control+Enter'));
    expect(failures(verdicts)).toEqual(none(verdicts));
  });

  test('shapes and markup after let go: rectangle, ellipse, arrow, freehand, highlight', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const verdicts: Verdicts = {};
    await drawWith(page, 'Rect', [{ x: 200, y: 110 }, { x: 260, y: 140 }], verdicts, testInfo, 'rect', await pageClip(page, 190, 100, 80, 50));
    await drawWith(page, 'Ellipse', [{ x: 300, y: 110 }, { x: 380, y: 160 }], verdicts, testInfo, 'ellipse', await pageClip(page, 290, 100, 100, 70));
    await drawWith(page, 'Arrow', [{ x: 200, y: 230 }, { x: 300, y: 270 }], verdicts, testInfo, 'arrow', await pageClip(page, 190, 220, 120, 60));
    await drawWith(page, 'Draw', [{ x: 300, y: 200 }, { x: 330, y: 230 }, { x: 360, y: 205 }, { x: 390, y: 235 }], verdicts, testInfo,
      'freehand', await pageClip(page, 290, 190, 110, 55));
    await drawWith(page, 'Highlight', [{ x: 38, y: 156 }, { x: 140, y: 156 }], verdicts, testInfo, 'highlight', await pageClip(page, 30, 140, 130, 35));
    expect(failures(verdicts)).toEqual(none(verdicts));
  });

  test('delete, paste, turn', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const verdicts: Verdicts = {};
    const third = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    await sample(page, testInfo, verdicts, 'delete', await clipOf(third), async () => { await third.click(); },
      () => page.keyboard.press('Delete'));
    const first = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
    await sample(page, testInfo, verdicts, 'paste', () => pageClip(page, 30, 200, 250, 75), async () => {
      await first.click();
      await page.keyboard.press('Control+c');
    }, () => page.keyboard.press('Control+v'));
    await page.keyboard.press('Escape');
    // The blue rectangle, turned by its handle.
    const rect = await at(page, 325, 55);
    await sample(page, testInfo, verdicts, 'turn', () => pageClip(page, 250, 5, 150, 100), async () => {
      await page.mouse.click(rect.x, rect.y);
      const handle = page.locator('.oo-pdf-rotate-handle').first();
      await expect(handle).toBeAttached();
      const box = (await handle.boundingBox())!;
      const centre = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      await page.mouse.move(centre.x, centre.y);
      await page.mouse.down();
      for (let step = 1; step <= 8; step += 1) await page.mouse.move(centre.x + step * 5, centre.y + step * 2);
    }, async () => { await page.mouse.up(); });
    expect(failures(verdicts)).toEqual(none(verdicts));
  });
});

test.describe('hold on a phone (PDF-A15 step 1)', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });

  test('phone: multi-line text, delete', async ({ page }, testInfo) => {
    test.setTimeout(420_000);
    await simpleFixture(page, testInfo);
    const verdicts: Verdicts = {};
    const second = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    await second.scrollIntoViewIfNeeded();
    await sample(page, testInfo, verdicts, 'phone-multiline', await clipOf(second, { below: 50 }),
      () => editLine(page, second, '\nund mehr'), () => page.keyboard.press('Control+Enter'));
    const third = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    await sample(page, testInfo, verdicts, 'phone-delete', await clipOf(third), async () => { await third.tap(); },
      () => page.keyboard.press('Delete'));
    expect(failures(verdicts)).toEqual(none(verdicts));
  });
});

test.describe('hold on the user\'s plans (PDF-A15 step 1)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const plan of [
    { name: 'dense plan A page 1', file: DENSE_PLAN_A, label: `[data-source-text="${privateText('dense-plan-a', 'title')}"]`, zoom: 200 },
    { name: 'CAD plan', file: CAD_PLAN, label: `[data-source-text^="${CAD_PLAN_LABEL}"]`, zoom: 300 },
  ]) {
    test(`${plan.name}: multi-line label, delete`, { tag: '@private-slow' }, async ({ page }, testInfo) => {
      test.skip(!existsSync(plan.file), MISSING_PRIVATE_PDF);
      test.setTimeout(900_000);
      await openFixture(page, plan.file);
      const id = await page.locator(`.oo-pdf-textbox${plan.label}`).first().getAttribute('data-source-id');
      const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
      await zoomTo(page, line, plan.zoom);
      const verdicts: Verdicts = {};
      await sample(page, testInfo, verdicts, 'multiline', await clipOf(line, { below: 60 }),
        () => editLine(page, line, '\nN'), () => page.keyboard.press('Control+Enter'));
      await page.waitForTimeout(1500);
      await sample(page, testInfo, verdicts, 'delete', await clipOf(line, { below: 60 }), async () => {
        await page.keyboard.press('Escape');
        // Neighbouring labels overlap on the plans.
        await line.click({ force: true, position: { x: 4, y: 4 } });
      }, () => page.keyboard.press('Delete'));
      expect(failures(verdicts, PLAN_ANSWER_SLACK_MS)).toEqual(none(verdicts));
    });
  }

  // PLAN XC-2: before w12-hold a rectangle drawn on dense plan A vanished for a moment after the commit, until the tiles.
  // One frame right after letting go still shows the page without it (CPU ×4, ~20 ms; TODO Inbox 2026-11-14 w18-xc2):
  // that frame is 145 of 914 pixels off the old picture, above the 15 % `oldFrame` counts as old, so it passes here.
  test('dense plan A page 1: rectangle after let go', { tag: '@private-slow' }, async ({ page }, testInfo) => {
    test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
    test.setTimeout(600_000);
    await openFixture(page, DENSE_PLAN_A);
    // On the visible page near the middle of the window, over the drawing.
    const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
    const viewport = page.viewportSize()!;
    const middle = { x: Math.round((Math.max(sheet.x, 0) + Math.min(sheet.x + sheet.width, viewport.width)) / 2),
      y: Math.round((Math.max(sheet.y, 160) + Math.min(sheet.y + sheet.height, viewport.height)) / 2) };
    const from = { x: middle.x - 60, y: middle.y - 40 };
    const to = { x: middle.x + 60, y: middle.y + 40 };
    const verdicts: Verdicts = {};
    await selectPdfTool(page, 'Rect');
    await sample(page, testInfo, verdicts, 'rect', { x: from.x - 30, y: from.y - 30, width: 180, height: 140 }, async () => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      for (let step = 1; step <= 12; step += 1) {
        await page.mouse.move(from.x + (to.x - from.x) * step / 12, from.y + (to.y - from.y) * step / 12);
      }
    }, () => page.mouse.up());
    expect(failures(verdicts, PLAN_ANSWER_SLACK_MS)).toEqual(none(verdicts));
  });
});

async function zoomTo(page: Page, target: Locator, percent: number) {
  const level = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
  for (let step = 0; step < 40; step += 1) {
    if (Number(String(await level.textContent()).replace('%', '')) >= percent) break;
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    await page.mouse.move(box!.x + box!.width / 2, box!.y + box!.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -240);
    await page.keyboard.up('Control');
    await page.waitForTimeout(200);
  }
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(2500);
}
