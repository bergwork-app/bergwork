import { expect, Locator, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import {
  PDFDocument, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, rgb,
} from 'pdf-lib';
import { clickAndDownload, openLayers, openPdfTools, uploadPdf, selectAllObjects, layerMenuItem, closeLayerMenu } from './util';

// Text in a PDF is often drawn over a Form XObject (a background block) or
// inside one. Double-clicking selected text over such a block must open the
// text editor, not cycle to the block below. Form-local text is directly
// editable, including when the holder is shared by several placements.
async function writeFormFixture(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const form = (content: string, bbox: number[], resources = {}) => pdf.context.register(pdf.context.stream(content,
    { Type: 'XObject', Subtype: 'Form', BBox: bbox, Resources: resources }));
  const textForm = (text: string, color: string) => form(
    `${color} rg 0 0 260 60 re f 0 0 0 rg BT /F1 22 Tf 12 20 Td (${text}) Tj ET`, [0, 0, 260, 60], { Font: { F1: font.ref } });
  const names = {
    background: page.node.newXObject('FmBg', form('0.2 0.4 0.8 rg 0 0 400 80 re f', [0, 0, 400, 80])),
    single: page.node.newXObject('FmSingle', textForm('Inside form', '0.8 0.9 1')),
    shared: page.node.newXObject('FmShared', textForm('Shared form', '1 0.9 0.8')),
  };
  const place = (name: keyof typeof names, x: number, y: number) => page.pushOperators(
    pushGraphicsState(), concatTransformationMatrix(1, 0, 0, 1, x, y), drawObject(names[name]), popGraphicsState());
  place('background', 60, 700);
  page.drawText('Heading on a box', { x: 80, y: 730, size: 28, font, color: rgb(1, 1, 1) });
  place('single', 60, 560);
  place('shared', 60, 420);
  place('shared', 320, 300);
  page.drawText('Top-level body text', { x: 60, y: 200, size: 14, font });
  writeFileSync(path, await pdf.save());
}

const textBox = (page: Page, text: string) => page.locator(`.oo-pdf-textbox[data-source-text="${text}"]`);
const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

async function center(locator: Locator) {
  const box = await locator.boundingBox();
  expect(box).toBeTruthy();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

async function openFixture(page: Page, path: string) {
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await selectAllObjects(page);
  if ((await page.locator('.oo-pdf-drawer').getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
  await expect(textBox(page, 'Inside form')).toHaveCount(1, { timeout: 30_000 });
  await expect(page.locator('.oo-pdf-native-object.type-form')).toHaveCount(4, { timeout: 30_000 });
}

test('text over and inside Form XObjects edits directly and shared holders use copy-on-write', async ({ page }, testInfo) => {
  test.setTimeout(180_000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  const fixture = testInfo.outputPath('form-xobject-text.pdf');
  await writeFormFixture(fixture);
  await openFixture(page, fixture);

  // Overlap cycling with nothing selected must not throw (null selection).
  const heading = textBox(page, 'Heading on a box');
  const headingPoint = await center(heading);
  await page.mouse.click(headingPoint.x, headingPoint.y);
  await expect(heading).toHaveClass(/is-selected/u);
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-selection-key].is-selected')).toHaveCount(0);
  await page.mouse.click(headingPoint.x, headingPoint.y);
  await expect(heading).toHaveClass(/is-selected/u);
  expect(errors).toEqual([]);

  // Double-clicking the already selected heading edits it instead of
  // cycling the selection to the background Form below.
  await page.mouse.dblclick(headingPoint.x, headingPoint.y);
  const editor = page.locator('.oo-pdf-textbox textarea');
  await expect(editor).toHaveCount(1);
  await expect(editor).toHaveValue('Heading on a box');
  await expect(page.locator('.oo-pdf-native-object.type-form.is-selected')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Form-local text, used once, opens the normal editor and commits natively.
  const inside = textBox(page, 'Inside form');
  await inside.click();
  const insideInspector = await openLayers(page, 'Properties');
  const insideProperties = insideInspector.locator('.oo-pdf-layer-item.is-active');
  await expect(await layerMenuItem(insideProperties, 'Duplicate')).toBeEnabled();
  await closeLayerMenu(page);
  await expect(insideProperties.getByLabel('Underline', { exact: true })).toBeEnabled();
  await expect(insideProperties.getByLabel('Strikethrough', { exact: true })).toBeEnabled();
  const beforeInside = await revision(page);
  await inside.dblclick();
  await expect(editor).toHaveValue('Inside form');
  await editor.fill('Inside form edited');
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeInside + 1);
  expect(await page.evaluate(() => (window as any).__fernworkLastLivePdfUiTransitionError || null)).toBeNull();
  await expect(page.getByRole('alert', { name: 'Text inside a Form object' })).toHaveCount(0);

  // Editing one placement of a shared Form clones only that occurrence.
  await page.keyboard.press('Escape');
  const shared = textBox(page, 'Shared form').first();
  const sharedPoint = await center(shared);
  await shared.click();
  const inspector = await openLayers(page, 'Properties');
  await expect(inspector.getByText(/This block appears 2 times; your change applies here only\./)).toBeVisible();
  const beforeShared = await revision(page);
  await page.mouse.dblclick(sharedPoint.x, sharedPoint.y);
  await expect(editor).toHaveValue('Shared form');
  await editor.fill('Shared changed');
  await editor.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBe(beforeShared + 1);

  const exported = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), 'form-xobject-text');
  const text = execFileSync('pdftotext', ['-raw', exported.path, '-'], { encoding: 'utf8' });
  expect(text).toContain('Heading on a box');
  expect(text).toContain('Inside form edited');
  expect(text.match(/Shared form/gu)).toHaveLength(1);
  expect(text.match(/Shared changed/gu)).toHaveLength(1);
  expect(errors).toEqual([]);
});
