// interne Notiz add-text-box-next-change-refused-vertical and new-text-box-wraps-below-frame-narrow-page.md: on
// pdf.js `vertical.pdf` (a narrow page; the document asks for right-to-left reading) a text box placed with a click
// kept one line's height while its words wrapped onto a second line below the frame, and its next change (Rich text
// size) and its Undo were refused ("the page changed"). A pdf-lib page of the same size and reading direction shows
// both, the same page read left to right the frame part alone; FW_CORPUS_VERTICAL adds the corpus file. Shipped
// defaults.
import { expect, test, type Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { PDFDocument, ReadingDirection, StandardFonts } from 'pdf-lib';
import { recordToasts, shippedDefaults } from './support/editor';
import { TAG, nativeObjects, norm, openEveryday, settle, snap } from './support/everyday';
import { openLayers, selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
const lastError = (page: Page) => page.evaluate(() => String((window as any).__fernworkLastLivePdfError || ''));
const BAD = /paused|not live|no longer bound|binding|could not|couldn't|failed|page changed/i;
const WORDS = 'FRAME WORDS ONE TWO THREE';

async function committed(page: Page, before: number, what: string) {
  await expect.poll(() => revision(page), { timeout: 30_000, message: `${what} commits` }).toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
  await settle(page);
  expect(await lastError(page), `${what}: no live edit error`).toBe('');
}

// The new frame as the engine sees it, on the page: its rectangle and the bounds of the glyphs it draws.
const frameParts = (page: Page) => page.evaluate(async (words) => {
  const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
  const { objects } = await engine.inspectPage({ pageIndex: 0 });
  const frame = objects.find((object: any) => object.textFrame === true && String(object.text || '').includes(words));
  return { found: !!frame, frame: frame?.pageBounds || null, glyphs: frame?.paintedPageBounds || null };
}, WORDS);

async function narrowPage(file: string, rightToLeft: boolean) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([249.45, 321.02]);
  page.drawText('Kopfzeile', { x: 150, y: 290, size: 9, font });
  if (rightToLeft) pdf.catalog.getOrCreateViewerPreferences().setReadingDirection(ReadingDirection.R2L);
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

for (const source of ['pdf-lib', 'pdf-lib left to right', 'corpus'] as const) {
  test(`a text box clicked onto a narrow page (${source}) holds its lines and takes Size and Undo`, { tag: TAG }, async ({ page }, info) => {
    let file = process.env.FW_CORPUS_VERTICAL || '';
    if (source === 'corpus') test.skip(!file || !existsSync(file), 'set FW_CORPUS_VERTICAL to pdfjs/vertical.pdf of the corpus');
    else await narrowPage(file = info.outputPath('narrow.pdf'), source === 'pdf-lib');
    const toasts = await recordToasts(page);
    await openEveryday(page, file);
    await selectPdfTool(page, 'Text');
    const before = await revision(page);
    const surface = page.locator('.oo-pdf-page-surface').first();
    const sb = (await surface.boundingBox())!;
    await surface.click({ position: { x: sb.width * 0.3, y: sb.height * 0.75 } });
    const editor = page.locator('.oo-pdf-object.type-text textarea').last();
    await expect(editor).toBeVisible();
    await editor.fill(WORDS);
    await editor.blur();
    await committed(page, before, 'Add text');
    await snap(page, `new-text-${source}-added`);

    // The frame is found again as one text frame, and every line it draws lies inside it.
    const parts = await frameParts(page);
    expect(parts.found, `the new box is one text frame ${JSON.stringify(parts)}`).toBe(true);
    const { frame, glyphs } = parts as { frame: any; glyphs: any };
    expect(glyphs.bottom, `no line below the frame ${JSON.stringify(parts)}`).toBeGreaterThanOrEqual(frame.bottom - 1);
    expect(glyphs.top, `no line above the frame ${JSON.stringify(parts)}`).toBeLessThanOrEqual(frame.top + 1);
    expect(glyphs.right, `no line right of the frame ${JSON.stringify(parts)}`).toBeLessThanOrEqual(frame.right + 1);

    // Its next change: Rich text size 18 → 22 on all of its text.
    await openLayers(page, 'Layers');
    await page.getByRole('searchbox', { name: 'Find a layer' }).fill('FRAME WORDS');
    await page.locator('.oo-pdf-layer-item').filter({ hasText: 'FRAME WORDS' }).first().locator('.oo-pdf-layer-row').click();
    await settle(page);
    await openLayers(page, 'Properties');
    const item = page.locator('.oo-pdf-layer-item').filter({ hasText: 'FRAME WORDS' }).first();
    if (!await item.locator('.oo-pdf-layer-details').isVisible()) await item.locator('.oo-pdf-layer-row').click();
    const details = item.locator('.oo-pdf-layer-details');
    const rich = details.getByRole('textbox', { name: 'Rich text', exact: true });
    await rich.focus();
    await rich.press('Control+Home');
    await rich.press('Control+Shift+End');
    const size = details.getByLabel('Rich text size', { exact: true });
    const sized = await revision(page);
    await size.fill('22');
    await size.press('Enter');
    // A rich-text change applies with Ctrl+Enter in its text (as commitRich in live-edit-operation-matrix.spec.ts).
    await rich.press('ControlOrMeta+Enter');
    await committed(page, sized, 'Rich text size 22');
    expect(norm((await nativeObjects(page)).find(o => norm(o.text).includes('FRAME WORDS'))?.text || ''), 'the box keeps its words').toContain('FRAME WORDS');

    // Undo takes the size back, then the box away.
    await page.locator('.oo-pdf-viewport').click({ position: { x: 5, y: 5 } }).catch(() => {});
    for (let n = 0; n < 2; n += 1) {
      const r = await revision(page);
      await page.keyboard.press('Control+z');
      await committed(page, r, `Undo ${n + 1}`);
    }
    await snap(page, `new-text-${source}-undone`);
    const left = (await nativeObjects(page)).filter(o => norm(o.text).includes('FRAME WORDS'));
    const bad = toasts.toasts.filter(t => BAD.test(t.text) || t.type === 'error');
    expect(bad, `no refusal or failure notice ${JSON.stringify(toasts.toasts)}`).toEqual([]);
    expect(left.length, 'Undo took the text box away').toBe(0);
  });
}
