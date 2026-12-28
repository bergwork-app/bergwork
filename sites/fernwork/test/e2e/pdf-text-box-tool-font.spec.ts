// Markup › Text box (FreeText) writes the font chosen in Properties (text-box-fonts-fall-back-to-helvetica, boxschrift).
// A Box and a Typewriter get Montserrat from the library: the saved file embeds it, its FreeText keeps PDFium's frame
// and background with the normal text writer's text (/NM fwtb-…, record kind textbox, /RC), MuPDF prints it, and a cold
// reopen gives the Text box back: typing there keeps Montserrat. On main the face does not reach the file.
import { test, expect, type Page } from '@playwright/test';
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { clickAndDownload, openLayers, openPropertySection, openToolbarPopover, selectPdfTool } from './util';
import {
  greyPage, inkMask, openEditor, openSaved, revision, savedAnnotations, settle, surfaceOf, withSwitch,
} from './support/text-over-shape';
import { decodePng } from '../helpers/drag-composition-pixels';

test.use({ storageState: async ({ baseURL }, use) => use(withSwitch(baseURL!)) });
test.describe.configure({ timeout: 300_000 });

const TEXT = 'Schrift Probe 123';
const AT = { x: 330, y: 230 }; // displayed page pt: below the white page box, on grey
const BOX = [AT.x - 4, AT.y - 4, 220, 40] as const;
type Editor = Awaited<ReturnType<typeof openEditor>>;

async function placeTextBox(page: Page, at: Editor['at'], style: 'Box' | 'Typewriter') {
  const panel = await openToolbarPopover(page, 'Markup');
  await panel.getByRole('button', { name: 'Text box', exact: true }).click();
  await page.getByRole('radiogroup', { name: 'Text box style' }).getByRole('radio', { name: style }).click();
  const size = page.getByLabel('Text box options', { exact: true }).locator('input[aria-label="Size"]').first();
  await size.fill('16');
  await size.press('Enter');
  const before = await revision(page);
  const p = await at(AT.x, AT.y);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(400);
  await page.keyboard.type(TEXT, { delay: 10 });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => revision(page), { timeout: 30_000 }).toBeGreaterThan(before);
  await settle(page);
  await page.keyboard.press('Escape');
}

async function boxProperties(page: Page, at: Editor['at']) {
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Select');
  const p = await at(AT.x + 30, AT.y + 8);
  await page.mouse.click(p.x, p.y);
  await page.waitForTimeout(600);
  await openLayers(page, 'Properties');
  const row = page.locator('.oo-pdf-layer-item.is-active').first();
  if (!await row.locator('.oo-pdf-layer-details').isVisible()) await row.locator('.oo-pdf-layer-row').click();
  const details = row.locator('.oo-pdf-layer-details').first();
  if (await details.getByRole('button', { name: 'Font', exact: true }).count()) await openPropertySection(details, 'Font');
  return details;
}

async function chooseMontserrat(page: Page, at: Editor['at']) {
  const details = await boxProperties(page, at);
  const before = await revision(page);
  await details.getByRole('combobox', { name: 'Font', exact: true }).click();
  const picker = page.getByRole('listbox', { name: 'Font' });
  await picker.getByRole('searchbox', { name: 'Search fonts' }).fill('mont');
  await picker.getByRole('option', { name: 'Montserrat', exact: true }).first().click();
  await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
  await settle(page);
}

for (const style of ['Box', 'Typewriter'] as const) {
  test(`${style}: Montserrat chosen in Properties is what the PDF shows, also after reopening and typing`, async ({ page }, info) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(String(error).slice(0, 300)));
    const editor = await openEditor(page, await greyPage(info));
    await placeTextBox(page, editor.at, style);
    const helvetica = await editor.shot('1-helvetica.png');
    await chooseMontserrat(page, editor.at);
    const montserrat = await editor.shot('2-montserrat.png');
    // The editor shows the box's text in the new face (other glyph widths than Helvetica): checked at the end.
    const changed = inkMask(helvetica, BOX).count !== inkMask(montserrat, BOX).count;
    info.annotations.push({ type: 'after the face', description: JSON.stringify({ changed,
      alerts: await page.locator('[role="alert"]').allInnerTexts().catch(() => []),
      session: await page.evaluate(() => (window as any).__fernworkLastLivePdfTransaction || null) }) });

    const first = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `box-font-${info.testId}-${info.repeatEachIndex}`);
    const firstFile = info.outputPath('first.pdf');
    writeFileSync(firstFile, first.bytes);
    const fonts = String(spawnSync('pdffonts', [firstFile]).stdout);
    info.annotations.push({ type: 'fonts', description: fonts.slice(0, 600) });
    expect(fonts).toMatch(/Montserrat\S*\s.*\syes\s+yes/);
    const saved = (await savedAnnotations(first.bytes)).freeTexts;
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({ F: 4, Contents: TEXT });
    expect(saved[0].NM).toMatch(/^fwtb-/);
    expect(JSON.parse(saved[0].record)).toMatchObject({ v: 1, kind: 'textbox', text: TEXT });
    expect(saved[0].RC).toMatch(/font-family:Montserrat/);
    // Other programs: MuPDF draws the text (and the Box its frame) from the /AP.
    const drawn = spawnSync('mutool', ['draw', '-r', '144', '-o', info.outputPath('mupdf.png'), firstFile, '1']);
    expect(drawn.status).toBe(0);
    const mupdf = decodePng(info.outputPath('mupdf.png'));
    expect(inkMask(mupdf, BOX).count).toBeGreaterThan(200);

    // Cold reopen: the Text box is the editor's again; typing keeps Montserrat.
    const reopened = await openSaved(page, firstFile);
    await reopened.shot('3-reopened.png');
    await page.keyboard.press('Escape');
    await selectPdfTool(page, 'Select');
    const p = await reopened.at(AT.x + 30, AT.y + 8);
    await page.mouse.dblclick(p.x, p.y);
    const textarea = page.locator('.oo-pdf-inline-textarea').first();
    await expect(textarea).toBeFocused({ timeout: 15_000 });
    await textarea.press('End');
    await textarea.pressSequentially(' neu', { delay: 20 });
    const before = await revision(page);
    await textarea.press('Control+Enter');
    await expect.poll(() => revision(page), { timeout: 60_000 }).toBeGreaterThan(before);
    await settle(page);
    await reopened.shot('4-retyped.png');
    const second = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `box-font-2-${info.testId}-${info.repeatEachIndex}`);
    const secondFile = info.outputPath('second.pdf');
    writeFileSync(secondFile, second.bytes);
    expect(String(spawnSync('pdffonts', [secondFile]).stdout)).toMatch(/Montserrat\S*\s.*\syes\s+yes/);
    const again = (await savedAnnotations(second.bytes)).freeTexts;
    expect(again).toHaveLength(1);
    expect(again[0]).toMatchObject({ Contents: `${TEXT} neu`, NM: saved[0].NM });
    expect(changed, 'the editor picture changed with the face').toBe(true);
    expect(errors).toEqual([]);
    void surfaceOf;
  });
}
