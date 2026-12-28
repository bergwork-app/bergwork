// Everyday use across a reload: what was written is there again and the document can be worked on. Found 2026-12-26, live: a text written in
// a shape, the tab reloaded, "Some changes could not be restored" and the document locked. Runs with every editor change (test/tiers.json).
import { expect, test, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import { gotoEditor, openPdf, recordToasts, shippedDefaults, waitIdle } from './support/editor';
import { clickAndDownload, openLayers, openPropertySection, openToolbarPopover, selectPdfTool } from './util';

test.describe.configure({ mode: 'parallel' });
test.beforeEach(({ page }) => page.addInitScript(() =>
  Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined })));
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 860 } });

const SIZE = 900;
async function at(page: Page, x: number, y: number) {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  return [box.x + box.width * x / SIZE, box.y + box.height * y / SIZE] as const;
}

const WRITTEN: Record<string, { write: (page: Page) => Promise<void>; text: string; font?: RegExp }> = {
  'a text in a shape': { text: 'Eingang', write: async page => {
    await selectPdfTool(page, 'Rect');
    await page.mouse.move(...await at(page, 100, 120));
    await page.mouse.down();
    await page.mouse.move(...await at(page, 300, 240), { steps: 6 });
    await page.mouse.up();
    await waitIdle(page);
    await page.keyboard.type('Eingang');
    await page.keyboard.press('Escape');
  } },
  'a text box with a font of the library': { text: 'Eingang', font: /Montserrat\S*\s.*\syes\s+yes/, write: async page => {
    await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Text box', exact: true }).click();
    await page.mouse.click(...await at(page, 200, 200));
    await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
    await page.keyboard.type('Eingang');
    await page.keyboard.press('Control+Enter');
    await waitIdle(page);
    await page.keyboard.press('Escape');
    await selectPdfTool(page, 'Select');
    await page.mouse.click(...await at(page, 220, 208));
    await openLayers(page, 'Properties');
    const row = page.locator('.oo-pdf-layer-item.is-active').first();
    if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
    const details = row.locator('.oo-pdf-layer-details').first();
    if (await details.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(details, 'Font');
    const font = details.getByRole('combobox', { name: 'Font', exact: true });
    await font.click();
    const picker = page.getByRole('listbox', { name: 'Font' });
    await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
    await picker.getByRole('option', { name: 'Montserrat', exact: true }).first().click();
    await expect(font).not.toHaveText(/Helvetica/, { timeout: 60_000 });
  } },
};
for (const [name, { write, text, font }] of Object.entries(WRITTEN)) {
  test(`${name} is there after a reload, twice, and Undo and Redo work on it`, async ({ page }, info) => {
    test.setTimeout(150_000);
    const plan = await PDFDocument.create(), path = info.outputPath('plan.pdf');
    plan.addPage([SIZE, SIZE]);
    writeFileSync(path, await plan.save());
    const recorder = await recordToasts(page);
    await gotoEditor(page);
    await openPdf(page, path);
    await write(page);
    await waitIdle(page);
    const check = async (when: string, there = true) => {
      const { bytes } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), when);
      const annots = (await PDFDocument.load(bytes, { updateMetadata: false })).getPages()[0].node.Annots();
      const texts = Array.from({ length: annots?.size() || 0 }, (_, index) => (annots!.lookup(index, PDFDict).lookup(PDFName.of('Contents')) as any)?.decodeText() || '');
      // Undo takes the font back from the text box, the text from the shape.
      expect(texts.includes(text), `${when}: ${JSON.stringify(texts)}`).toBe(there || Boolean(font));
      if (!font) return;
      const file = info.outputPath(`${when}.pdf`);
      writeFileSync(file, bytes);
      const fonts = String(spawnSync('pdffonts', [file]).stdout);
      if (there) expect(fonts, when).toMatch(font); else expect(fonts, when).not.toMatch(font);
    };
    await check('written');
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await check('undone-at-once', false);
    await page.keyboard.press('Control+y');
    await waitIdle(page);
    await check('redone-at-once');
    for (const when of ['once', 'twice']) {
      await page.reload();
      await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
      await waitIdle(page);
      await expect(page.getByText('Some changes could not be restored')).toHaveCount(0);
      await check(when);
    }
    await page.keyboard.press('Control+z');
    await waitIdle(page);
    await check('undone', false);
    await page.keyboard.press('Control+y');
    await waitIdle(page);
    await check('redone');
    expect(recorder.toasts.filter(toast => toast.type === 'error')).toEqual([]);
    expect(recorder.errors).toEqual([]);
  });
}
