import { test, expect, Page, Locator, TestInfo } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { deflateSync } from 'node:zlib';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects, openLayers, openPropertySection, privatePdf, MISSING_PRIVATE_PDF, privateText } from './util';
import { startHandoffSampling, HANDOFF_CLEAN_CSS, type HandoffVerdict, type HandoffResult } from './commit-handoff-sampler';

// PDF-F6: "after an edit (text in particular) the text jumps back to the old state and only then takes the new one".
// Frame by frame from the end of the input to the settled page (commit-handoff-sampler.ts): once a frame has left the
// old picture, no later frame may show it again. Under CPU throttling, because the jump back is a race between
// "commit landed in the model" and "tile of the new revision painted". Desktop 1440 × 900, PDFium-drawn editor and
// `textEditRenderer=dom`, a simple page and the dense map (dense plan A, private).

const THROTTLE = Number(process.env.HANDOFF_CPU_THROTTLE || 4);
const DENSE_PLAN_A = privatePdf('dense-plan-a');
// the user's CAD site plan (CAD plan, private, as in pdf-selection-shape.spec.ts): the turned label "788.70" set with
// horizontal scaling.
const CAD_PLAN = privatePdf('cad-plan');
const CAD_PLAN_LABEL = process.env.FERNWORK_LAGEPLAN_LABEL || '788.70';

type Renderer = 'pdfium' | 'dom';

async function simplePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([420, 300]);
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 40, y: 240, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 40, y: 190, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawText('Dritte Zeile', { x: 40, y: 140, size: 18, font: helvetica, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 220, y: 40, width: 120, height: 50, color: rgb(0.2, 0.4, 0.8) });
  page.drawImage(await pdf.embedPng(stripesPng()), { x: 40, y: 30, width: 80, height: 60 });
  page.drawLine({ start: { x: 240, y: 125 }, end: { x: 390, y: 165 }, thickness: 3, color: rgb(0.8, 0.1, 0.1) });
  return pdf.save({ useObjectStreams: false });
}

// A 32 × 24 RGB PNG with orange and green stripes.
function stripesPng() {
  const width = 32;
  const height = 24;
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const offset = y * (width * 3 + 1) + 1 + x * 3;
      const orange = Math.floor(x / 4) % 2 === 0;
      raw[offset] = orange ? 240 : 40; raw[offset + 1] = orange ? 140 : 170; raw[offset + 2] = orange ? 20 : 60;
    }
  }
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (bytes: Buffer) => {
    let c = 0xffffffff;
    for (const byte of bytes) c = crcTable[(c ^ byte) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4); length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const sum = Buffer.alloc(4); sum.writeUInt32BE(crc(body));
    return Buffer.concat([length, body, sum]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(width, 0); header.writeUInt32BE(height, 4); header[8] = 8; header[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header),
    chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function openFixture(page: Page, path: string, renderer: Renderer) {
  await page.goto('/');
  await page.evaluate(flag => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear();
      localStorage.setItem('oo-pdf-text-edit-renderer', flag); } catch {}
  }, renderer);
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.addStyleTag({ content: HANDOFF_CLEAN_CSS });
}

async function simpleFixture(page: Page, renderer: Renderer, testInfo: TestInfo) {
  const fixture = testInfo.outputPath('handoff-simple.pdf');
  writeFileSync(fixture, await simplePdf());
  await openFixture(page, fixture, renderer);
}

// Viewport point of a PDF point (x, y from the bottom left) on the first page.
async function pagePointOf(page: Page, x: number, y: number) {
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  const scale = sheet.width / 420;
  return { x: sheet.x + x * scale, y: sheet.y + (300 - y) * scale };
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const previewLog = (page: Page) => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []) as any[]);

// PDFium's picture of `text` is up, or the editor went over to the DOM editor (slow keys on a dense page, a missing
// glyph: by design); either way the optimistic picture is on screen.
async function waitForPreviewOf(page: Page, text: string) {
  await expect.poll(async () => (await previewLog(page))
    .some(entry => entry.text === text && entry.supported && !entry.superseded && entry.paintedAt) ||
    await page.locator('.oo-pdf-textbox textarea:not([data-text-edit-renderer="pdfium"])').count() > 0,
  { timeout: 60_000 }).toBe(true);
}

// The page is settled: a newer revision, no optimistic layer left, and time for the last tiles.
async function settled(page: Page, from: number) {
  await expect.poll(() => revision(page), { timeout: 90_000 }).toBeGreaterThan(from);
  await expect(page.locator('canvas[data-text-edit-overlay]')).toHaveCount(0, { timeout: 60_000 });
  await page.waitForTimeout(2500);
}

async function clipOf(target: Locator, { grow = 1.8, below = 0 } = {}) {
  const box = (await target.boundingBox())!;
  const viewport = target.page().viewportSize()!;
  const x = Math.max(0, box.x - 16);
  const y = Math.max(0, box.y - 12);
  return { x, y, width: Math.min(viewport.width - x, box.width * grow + 32), height: Math.min(viewport.height - y, box.height + 24 + below) };
}

// Starts the screencast on a quiet page: the pointer away, the hover gone.
async function sampling(page: Page, clip: { x: number; y: number; width: number; height: number }) {
  await page.mouse.move(2, 2);
  await page.waitForTimeout(300);
  return startHandoffSampling(page, { clip, cpuThrottle: THROTTLE });
}

function report(testInfo: TestInfo, name: string, verdict: HandoffResult) {
  const { frames, before, after, oldFrame, filmstrip, ...summary } = verdict;
  const description = JSON.stringify({ ...summary, oldFrames: summary.oldFrames.slice(0, 5) });
  testInfo.annotations.push({ type: `handoff ${name}`, description });
  // Per frame: ms after the start, pixels away from the old picture / from the result.
  console.log(`[handoff] ${testInfo.title} / ${name}: ${description}\n  ${frames.map(frame => `${frame.at}:${frame.toBefore}/${frame.toAfter}`).join(' ')}`);
  if (oldFrame) writeFileSync(testInfo.outputPath(`${name}-old-frame.png`), oldFrame);
  if (before) writeFileSync(testInfo.outputPath(`${name}-before.png`), before);
  if (after) writeFileSync(testInfo.outputPath(`${name}-after.png`), after);
  if (filmstrip) writeFileSync(testInfo.outputPath(`${name}-filmstrip.png`), filmstrip);
  return verdict;
}

// Opens the editor on `line`, types `typed` at its end, waits until the optimistic picture is up and commits; sampled
// from before the double click to the settled page, CPU throttled from the commit key on.
async function typeAndCommit(page: Page, line: Locator, typed: string, renderer: Renderer, name: string, testInfo: TestInfo) {
  await line.scrollIntoViewIfNeeded();
  const clip = await clipOf(line, { below: typed.includes('\n') ? 60 : 0 });
  const sampler = await sampling(page, clip);
  const sourceText = String(await line.getAttribute('data-current-text') || await line.getAttribute('data-source-text') || '');
  const pdfiumDrawn = renderer === 'pdfium' && !typed.includes('\n');
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  if (pdfiumDrawn) await waitForPreviewOf(page, sourceText);
  await page.keyboard.press('End');
  for (const part of typed.split(/(\n)/u)) {
    if (part === '\n') await page.keyboard.press('Enter');
    else if (part) await page.keyboard.type(part, { delay: 40 });
  }
  if (pdfiumDrawn) await waitForPreviewOf(page, sourceText + typed);
  else await page.waitForTimeout(800);
  await page.mouse.move(2, 2);
  await page.waitForTimeout(300);
  const from = await revision(page);
  await sampler.mark();
  await page.keyboard.press('Control+Enter');
  return report(testInfo, name, await sampler.finish({ settle: () => settled(page, from) }));
}

const counts = (verdicts: Record<string, HandoffVerdict>) =>
  Object.fromEntries(Object.entries(verdicts).map(([name, verdict]) => [name, verdict.oldFrames.length]));
const zeros = (verdicts: Record<string, HandoffVerdict>) => Object.fromEntries(Object.keys(verdicts).map(name => [name, 0]));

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

test.describe('commit hand-off: no frame shows the old state after the input (PDF-F6)', () => {
  test.use({ viewport: { width: 1440, height: 900 } });

  for (const renderer of ['pdfium', 'dom'] as const) {
    // The PDFium-drawn editor is the default: its case guards the error class in the critical set.
    test(`single-line text, first and second edit (${renderer})`, renderer === 'pdfium' ? { tag: '@critical' } : {}, async ({ page }, testInfo) => {
      test.setTimeout(240_000);
      await simpleFixture(page, renderer, testInfo);
      const line = page.locator('.oo-pdf-textbox[data-source-text="Erste Zeile Hallo"]');
      const verdicts = {
        first: await typeAndCommit(page, line, ' neu', renderer, 'first', testInfo),
        second: await typeAndCommit(page, line, ' 2', renderer, 'second', testInfo),
      };
      expect(verdicts.first.capturedFrames, 'the screencast saw the hand-off').toBeGreaterThan(5);
      expect(counts(verdicts)).toEqual(zeros(verdicts));
      if (renderer === 'pdfium') {
        // Esc without a change commits nothing: the preview goes in the next frame, not when a tile repaints (Inbox).
        await line.dblclick();
        await waitForPreviewOf(page, 'Erste Zeile Hallo neu 2');
        const frames = await page.evaluate(() => new Promise<number>(resolve => {
          document.querySelector<HTMLTextAreaElement>('.oo-pdf-textbox textarea')!
            .dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
          let count = 0;
          const tick = () => {
            count += 1;
            if (!document.querySelector('canvas[data-text-edit-overlay]') || count > 60) resolve(count);
            else requestAnimationFrame(tick);
          };
          requestAnimationFrame(tick);
        }));
        expect(frames, 'frames until the preview of an unchanged line is gone after Esc').toBeLessThanOrEqual(3);
      }
    });
  }

  test('multi-line text (DOM editor fallback)', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await simpleFixture(page, 'pdfium', testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]');
    const verdicts = { multiline: await typeAndCommit(page, line, '\nund mehr', 'pdfium', 'multiline', testInfo) };
    expect(counts(verdicts)).toEqual(zeros(verdicts));
  });

  test('font size and colour from Properties, Undo and Redo', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await simpleFixture(page, 'pdfium', testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    await line.click();
    const inspector = await openLayers(page, 'Properties');
    const layer = inspector.locator('.oo-pdf-layer-item.is-active');
    await expect(layer).toBeVisible();
    const row = layer.locator('.oo-pdf-layer-row');
    if (await row.getAttribute('aria-expanded') !== 'true') await row.click();
    await openPropertySection(layer, 'Font');
    const size = layer.getByRole('textbox', { name: 'Rich text size', exact: true });
    const colour = layer.getByRole('textbox', { name: 'Rich text color', exact: true });
    await page.waitForTimeout(800);
    const clip = await clipOf(line, { grow: 1.6, below: 24 });
    const verdicts: Record<string, HandoffVerdict> = {};
    const sample = async (name: string, act: () => Promise<void>) => {
      const from = await revision(page);
      const sampler = await sampling(page, clip);
      await sampler.mark();
      await act();
      verdicts[name] = report(testInfo, name, await sampler.finish({ settle: () => settled(page, from) }));
    };
    await sample('size', async () => { await size.fill('26'); await size.press('Enter'); });
    await sample('colour', async () => { await colour.fill('#d02020'); await colour.press('Enter'); });
    await sample('undo', async () => { await page.getByRole('button', { name: 'Undo', exact: true }).click(); });
    await sample('redo', async () => { await page.getByRole('button', { name: 'Redo', exact: true }).click(); });
    expect(counts(verdicts)).toEqual(zeros(verdicts));
  });

  test('moving a text line', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await simpleFixture(page, 'pdfium', testInfo);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Dritte Zeile"]');
    await line.click();
    const box = (await line.boundingBox())!;
    const clip = { x: box.x - 16, y: box.y - 12, width: box.width + 120, height: box.height + 110 };
    const from = await revision(page);
    const sampler = await sampling(page, clip);
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(box.x + box.width / 2 + step * 6, box.y + box.height / 2 + step * 8);
    }
    await sampler.mark();
    await page.mouse.up();
    const verdicts = { move: report(testInfo, 'move', await sampler.finish({ settle: () => settled(page, from) })) };
    expect(counts(verdicts)).toEqual(zeros(verdicts));
  });

  test('moving a shape and an image, Undo and Redo', async ({ page }, testInfo) => {
    test.setTimeout(240_000);
    await simpleFixture(page, 'pdfium', testInfo);
    const verdicts: Record<string, HandoffVerdict> = {};
    // The rectangle is the lowest path on the page (the line lies above it).
    const lowest = async (kind: string) => {
      const objects = page.locator(kind === 'image' ? '.oo-pdf-imagebox[data-source-id]'
        : `.oo-pdf-native-object[data-object-type="${kind}"][data-selection-key]`);
      let best = 0;
      let bestY = -Infinity;
      for (let index = 0; index < await objects.count(); index += 1) {
        const y = (await objects.nth(index).boundingBox())?.y ?? -Infinity;
        if (y > bestY) { bestY = y; best = index; }
      }
      return objects.nth(best);
    };
    for (const kind of ['path', 'image'] as const) {
      const object = await lowest(kind);
      await object.click();
      const box = (await object.boundingBox())!;
      const clip = { x: box.x - 16, y: box.y - 16, width: box.width + 110, height: box.height + 90 };
      const sample = async (name: string, act: (sampler: { mark(): Promise<void> }) => Promise<void>) => {
        const from = await revision(page);
        const sampler = await sampling(page, clip);
        await act(sampler);
        verdicts[name] = report(testInfo, name, await sampler.finish({ settle: () => settled(page, from) }));
      };
      await sample(`${kind}-move`, async sampler => {
        await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
        await page.mouse.down();
        for (let step = 1; step <= 10; step += 1) {
          await page.mouse.move(box.x + box.width / 2 + step * 7, box.y + box.height / 2 + step * 6);
        }
        await sampler.mark();
        await page.mouse.up();
      });
      for (const round of [1, 2]) {
        await sample(`${kind}-undo-${round}`, async sampler => {
          await sampler.mark();
          await page.getByRole('button', { name: 'Undo', exact: true }).click();
        });
        await sample(`${kind}-redo-${round}`, async sampler => {
          await sampler.mark();
          await page.getByRole('button', { name: 'Redo', exact: true }).click();
        });
      }
    }
    // A straight line's end point (its own draft, NativePdfObject's line-end drag).
    const start = await pagePointOf(page, 240, 125);
    const end = await pagePointOf(page, 390, 165);
    await page.mouse.click((start.x + end.x) / 2, (start.y + end.y) / 2);
    const handle = page.getByRole('button', { name: 'Move line end', exact: true });
    await expect(handle).toBeVisible();
    const handleBox = (await handle.boundingBox())!;
    const lineClip = { x: Math.min(start.x, end.x) - 20, y: Math.min(start.y, end.y) - 20,
      width: Math.abs(end.x - start.x) + 90, height: Math.abs(end.y - start.y) + 100 };
    const from = await revision(page);
    const sampler = await sampling(page, lineClip);
    await page.mouse.move(handleBox.x + handleBox.width / 2, handleBox.y + handleBox.height / 2);
    await page.mouse.down();
    for (let step = 1; step <= 10; step += 1) {
      await page.mouse.move(handleBox.x + handleBox.width / 2 + step * 4, handleBox.y + handleBox.height / 2 + step * 6);
    }
    await sampler.mark();
    await page.mouse.up();
    verdicts['line-end'] = report(testInfo, 'line-end', await sampler.finish({ settle: () => settled(page, from) }));
    expect(counts(verdicts)).toEqual(zeros(verdicts));
  });

  for (const renderer of ['pdfium', 'dom'] as const) {
    test(`dense map dense plan A: a label, first and second edit (${renderer})`, { tag: '@private-slow' }, async ({ page }, testInfo) => {
      test.skip(!existsSync(DENSE_PLAN_A), MISSING_PRIVATE_PDF);
      test.setTimeout(480_000);
      await openFixture(page, DENSE_PLAN_A, renderer);
      const id = await page.locator(`.oo-pdf-textbox[data-source-text="${privateText('dense-plan-a', 'title')}"]`).first().getAttribute('data-source-id');
      const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
      await zoomTo(page, line, 200);
      const verdicts = {
        first: await typeAndCommit(page, line, ' Nord', renderer, 'first', testInfo),
        second: await typeAndCommit(page, line, ' 2', renderer, 'second', testInfo),
      };
      expect(counts(verdicts)).toEqual(zeros(verdicts));
    });
  }

  test('CAD plan: a turned CAD label, first and second edit', { tag: '@private-slow' }, async ({ page }, testInfo) => {
    test.skip(!existsSync(CAD_PLAN), MISSING_PRIVATE_PDF);
    test.setTimeout(480_000);
    await openFixture(page, CAD_PLAN, 'pdfium');
    // One label for both edits: the plan has several "788.70…" and their order may change after a commit.
    const id = await page.locator(`.oo-pdf-textbox[data-source-text^="${CAD_PLAN_LABEL}"]`).first().getAttribute('data-source-id');
    const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`);
    await zoomTo(page, line, 300);
    const verdicts = {
      first: await typeAndCommit(page, line, ' N', 'pdfium', 'first', testInfo),
      second: await typeAndCommit(page, line, '2', 'pdfium', 'second', testInfo),
    };
    expect(counts(verdicts)).toEqual(zeros(verdicts));
  });
});
