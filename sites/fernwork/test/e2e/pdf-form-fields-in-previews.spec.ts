import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

// formular2: the tiles draw form fields with the page (formular1); the previews while typing and dragging rendered
// the page without them, so a field inside the preview rectangle vanished while text next to it was typed or an
// object was dragged over it. A field lies above all page content: in every frame it stays as the tiles draw it.

async function formPreviewFixture() {
  const pdf = await PDFDocument.create();
  const helvetica = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([420, 360]);
  page.drawText('Name label', { x: 30, y: 270, size: 14, font: helvetica, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 40, y: 120, width: 60, height: 40, color: rgb(0, 0.6, 0) });
  const form = pdf.getForm();
  const red = form.createTextField('red_field');
  red.addToPage(page, { x: 150, y: 262, width: 220, height: 30, textColor: rgb(0.85, 0, 0), backgroundColor: rgb(1, 1, 0),
    borderColor: rgb(0, 0, 0.85), borderWidth: 2, font: helvetica });
  red.setFontSize(14);
  red.setText('Red');
  form.updateFieldAppearances(helvetica);
  return pdf.save();
}

// Only the sheet: no frame, handles, caret, selection, toasts (as pdf-text-edit-preview-frames).
const SHEET_ONLY_CSS = `
body * { visibility: hidden !important; }
.oo-pdf-sheet, .oo-pdf-sheet * { visibility: visible !important; }
.oo-pdf-sheet .oo-pdf-mini-toolbar, .oo-pdf-sheet .oo-pdf-mini-toolbar *, .oo-pdf-sheet .oo-pdf-resize,
.oo-pdf-sheet .oo-pdf-rotate-handle, .oo-pdf-sheet [role="tooltip"], .oo-pdf-sheet [role="tooltip"] *,
.oo-pdf-sheet .oo-pdf-text-overflow-warning, .oo-pdf-sheet .oo-pdf-text-overflow-warning *,
.oo-pdf-sheet .oo-pdf-hit-cycle-hint, .oo-pdf-sheet .oo-pdf-stack-chip, .oo-pdf-sheet .oo-pdf-rotate-zone,
.oo-pdf-sheet .oo-pdf-rotate-control, .oo-pdf-sheet .oo-pdf-selection-outline, .oo-pdf-sheet .oo-pdf-marquee,
.oo-pdf-sheet [class*="-chip"], .oo-pdf-sheet .oo-pdf-selection-actions { visibility: hidden !important; }
.oo-pdf-textbox, .oo-pdf-textbox:hover, .oo-pdf-textbox.is-selected, [data-selection-key].is-overlap-candidate,
.oo-pdf-native-object, .oo-pdf-native-object:hover, .oo-pdf-native-object.is-selected {
  outline: none !important; box-shadow: none !important; border-color: transparent !important; background-color: transparent !important; }
.oo-pdf-textbox textarea { border-color: transparent !important; caret-color: transparent !important; box-shadow: none !important; }
.oo-pdf-positioned-caret, .oo-pdf-positioned-selection, .oo-pdf-text-composition { display: none !important; }
[data-text-edit-renderer="pdfium-caret"] { display: none !important; }
.oo-pdf-oriented-hit-surface { opacity: 0 !important; }
.oo-pdf-textbox::before, .oo-pdf-textbox::after { display: none !important; }
.oo-pdf-rotate-handle, .oo-pdf-rotate-handle::after, .oo-pdf-rotate-zone, .oo-pdf-rotate-control { filter: opacity(0) !important; }
.oo-pdf-form-layer .oo-pdf-form-field { box-shadow: none !important; }
`;

async function openFixture(page: Page, path: string) {
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear();
      localStorage.setItem('oo-pdf-text-edit-renderer', 'pdfium'); } catch {}
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 120_000 }).toBe('open');
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-field.is-drawn')).toHaveCount(1, { timeout: 30_000 });
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.waitForTimeout(800);
}

type Colours = { yellow: number; typed: number; green: number };

// Inside the field (away from its border): its yellow ground, black ink of typed text, the green of the dragged box.
async function fieldColours(page: Page): Promise<Colours> {
  const box = (await page.locator('.oo-pdf-form-layer [data-field-name="red_field"]').boundingBox())!;
  const png = await page.screenshot({ clip: { x: box.x + 3, y: box.y + 3, width: box.width - 6, height: box.height - 6 },
    animations: 'disabled', caret: 'hide' });
  return page.evaluate(async base64 => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d')!;
    context.drawImage(bitmap, 0, 0);
    const data = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const counts = { yellow: 0, typed: 0, green: 0 };
    for (let index = 0; index < data.length; index += 4) {
      const [r, g, b] = [data[index], data[index + 1], data[index + 2]];
      if (r > 220 && g > 220 && b < 90) counts.yellow += 1;
      if (r + g + b < 200 && r < 120) counts.typed += 1;
      if (g > 110 && r < 80 && b < 80) counts.green += 1;
    }
    return counts;
  }, png.toString('base64'));
}

const previewLog = (page: Page) => page.evaluate(() => ((window as any).__fernworkTextEditPreviewLog || []) as any[]);

test.describe('form fields in the previews (formular2)', () => {
  test('typing next to a coloured field: the field stays drawn in every frame', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const fixture = testInfo.outputPath('form-preview.pdf');
    writeFileSync(fixture, await formPreviewFixture());
    await openFixture(page, fixture);
    const line = page.locator('.oo-pdf-textbox[data-source-text="Name label"]');
    await expect(line).toBeVisible();
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const before = await fieldColours(page);
    expect(before.yellow, 'the field is drawn before editing').toBeGreaterThan(500);
    await line.dblclick();
    await expect(page.locator('textarea[data-text-edit-renderer="pdfium"]')).toBeFocused({ timeout: 15_000 });
    await page.keyboard.press('End');
    const frames: Colours[] = [];
    // The typed run grows under the field (it lies above the page content).
    for (const key of ' and a much longer text running under the field') {
      await page.keyboard.type(key);
      await page.waitForTimeout(90);
      frames.push(await fieldColours(page));
    }
    await expect.poll(async () => (await previewLog(page)).some(entry => entry.supported && entry.paintedAt &&
      String(entry.text || '').endsWith('under the field')), { timeout: 30_000 }).toBe(true);
    await page.waitForTimeout(300);
    frames.push(await fieldColours(page));
    await page.screenshot({ path: testInfo.outputPath('typed.png') });
    const log = await previewLog(page);
    const latency = log.filter(entry => entry.supported && entry.requestedAt != null)
      .map(entry => (entry.drawnAt ?? entry.receivedAt) - entry.requestedAt).filter(Number.isFinite).sort((a, b) => a - b);
    if (latency.length) console.log(`form page typing next to a field: key to picture median after ${Math.round(latency[Math.floor(latency.length / 2)])} ms`);
    console.log(`[form-preview] typing routes ${JSON.stringify([...new Set(log.filter(entry => entry.supported).map(entry => entry.route))])}`);
    console.log(`[form-preview] typing yellow ${before.yellow} -> min ${Math.min(...frames.map(frame => frame.yellow))}, typed ink max ${Math.max(...frames.map(frame => frame.typed))}`);
    frames.forEach((frame, index) => {
      expect(frame.yellow, `frame ${index}: the field's ground`).toBeGreaterThan(before.yellow * 0.95);
      expect(frame.typed, `frame ${index}: typed text shows through the field`).toBeLessThan(5);
    });
  });

  test('dragging a shape over a coloured field: the field stays above it in every frame', async ({ page }, testInfo) => {
    test.setTimeout(150_000);
    const fixture = testInfo.outputPath('form-preview.pdf');
    writeFileSync(fixture, await formPreviewFixture());
    await openFixture(page, fixture);
    const shape = page.locator('.oo-pdf-native-object.type-path').first();
    await expect(shape).toBeVisible();
    const field = (await page.locator('.oo-pdf-form-layer [data-field-name="red_field"]').boundingBox())!;
    const shapeBox = (await shape.boundingBox())!;
    const startX = shapeBox.x + shapeBox.width / 2;
    const startY = shapeBox.y + shapeBox.height / 2;
    await page.mouse.click(startX, startY);
    await expect(shape).toHaveAttribute('aria-pressed', 'true');
    const sourceId = await shape.getAttribute('data-source-id');
    // The compositor prepares the selected shape (a raster of the page below, the shape and what lies above it).
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfDragPreview?.ready === true),
      { timeout: 30_000 }).toBe(true);
    const prepared = await page.evaluate(() => {
      const value = (window as any).__fernworkPdfDragPreview;
      return { sourceId: value?.sourceId, previewKind: value?.previewKind, reason: value?.reason };
    });
    console.log(`[form-preview] drag prepared ${JSON.stringify(prepared)} for ${sourceId}`);
    expect(prepared.previewKind, 'the drag is drawn by PDFium (raster composition)').toBe('raster');
    await page.addStyleTag({ content: SHEET_ONLY_CSS });
    const before = await fieldColours(page);
    expect(before.yellow, 'the field is drawn before the drag').toBeGreaterThan(500);
    await page.mouse.move(startX, startY);
    await page.mouse.down();
    const endX = field.x + field.width / 2;
    const endY = field.y + field.height / 2;
    const frames: Colours[] = [];
    for (let step = 1; step <= 12; step += 1) {
      await page.mouse.move(startX + (endX - startX) * step / 12, startY + (endY - startY) * step / 12);
      await page.waitForTimeout(60);
      if (step >= 8) frames.push(await fieldColours(page));
    }
    await page.waitForTimeout(400);
    frames.push(await fieldColours(page));
    await page.screenshot({ path: testInfo.outputPath('dragged.png') });
    const preview = await page.evaluate(() => {
      const value = (window as any).__fernworkPdfDragPreview;
      return value ? { previewKind: value.previewKind, ready: value.ready } : null;
    });
    console.log(`[form-preview] drag ${JSON.stringify(preview)} yellow ${before.yellow} -> min ${Math.min(...frames.map(frame => frame.yellow))}, green max ${Math.max(...frames.map(frame => frame.green))}`);
    await page.mouse.up();
    frames.forEach((frame, index) => {
      expect(frame.green, `frame ${index}: the dragged shape shows over the field`).toBeLessThan(5);
      // The moving object's frame (an outline and a light tint, editor chrome) lies over part of the field: ~8 %.
      expect(frame.yellow, `frame ${index}: the field's ground`).toBeGreaterThan(before.yellow * 0.85);
    });
  });
});
