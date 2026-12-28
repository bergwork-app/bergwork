// A text box of the editor in the hands of a person: write, choose, drag, give it a font, and what the document and the saved file hold.
// Pages are W × H points, the box starts at 150, 138; BOX is a point in it.
import { spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, type Page, type TestInfo } from '@playwright/test';
import { recordToasts, waitIdle } from './editor';
import { clickAndDownload, selectPdfTool } from '../util';

export const W = 420, H = 400, BOX = [185, 150] as const;
export async function at(page: Page, x: number, y: number, sheet = 0) {
  const place = (await page.locator('.oo-pdf-page-surface').nth(sheet).boundingBox())!;
  return [place.x + place.width * x / W, place.y + place.height * y / H] as const;
}
export const settle = async (page: Page) => { await page.waitForTimeout(500); await waitIdle(page); await page.waitForTimeout(300); };
export const bar = (page: Page) => page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first();
export const boxes = (page: Page) => page.locator('.oo-pdf-sheet .oo-pdf-object.type-text');
export async function choose(page: Page) { await page.mouse.click(...await at(page, ...BOX)); await expect(bar(page)).toBeVisible(); }
export async function type(page: Page, text: string, x: number = BOX[0], y: number = BOX[1]) {
  await page.mouse.dblclick(...await at(page, x, y), { delay: 25 });
  await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text, { delay: 30 });
  await page.keyboard.press('Escape');
  await settle(page);
}
export async function drag(page: Page, from: readonly [number, number], dx: number, dy: number) {
  await page.mouse.move(...from);
  await page.mouse.down();
  await page.mouse.move(from[0] + dx, from[1] + dy, { steps: 10 });
  await page.mouse.up();
}
export async function pickFont(page: Page, name: string) {
  await bar(page).getByRole('combobox', { name: 'Font', exact: true }).click();
  const list = page.getByRole('listbox', { name: 'Font' });
  await list.getByRole('searchbox', { name: 'Search fonts' }).fill(name);
  await list.getByRole('option', { name, exact: true }).first().click();
}
/** What the page of the engine holds: every text with its place, look and fonts. */
export async function content(page: Page, pageIndex = 0) {
  await settle(page);
  return page.evaluate(async index => {
    const { objects } = await (window as any).__fernworkPdfDebugRuntime.engine.inspectPage({ pageIndex: index });
    return objects.map((object: any) => ({ text: String(object.text || '').replace(/\s+/gu, ' ').trim(),
      box: object.bounds && ['left', 'bottom', 'right', 'top'].map(side => Math.round(object.bounds[side])),
      // Regular and Bold are one family: the look of its runs tells them apart.
      look: (object.richTextDocument?.runs || []).map((run: any) => `${run.style.weight} ${run.style.style} ${run.style.fontSize}`).join(),
      fonts: [...new Set(object.usedFontFamilies || [])].sort() })).filter((item: any) => item.text);
  }, pageIndex);
}
/** To compare two states: a text all in the regular face names its look once it has been written anew only. */
export const plain = (items: any[]) => items.map(item => ({ ...item, look: /^400 normal \d+$/u.test(item.look) ? '' : item.look }));
export async function saved(page: Page, info: TestInfo, name: string) {
  const file = info.outputPath(`${name}.pdf`);
  writeFileSync(file, (await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name)).bytes);
  return { file, text: String(spawnSync('pdftotext', [file, '-']).stdout).replace(/\s+/gu, ' '), fonts: String(spawnSync('pdffonts', [file]).stdout) };
}
export const listen = async (page: Page) => {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; }); // content() asks the engine
  const recorder = await recordToasts(page);
  return async () => {
    await expect(page.getByText('Your text was not applied')).toHaveCount(0);
    await expect(page.locator('[data-pdf-paused-session="true"]')).toHaveCount(0);
    expect(recorder.toasts.filter(toast => toast.type === 'error').map(toast => toast.text)).toEqual([]);
    expect(recorder.errors).toEqual([]);
  };
};

/** Writes a text box and gives it a font of the library. It stays chosen. */
export async function writeBox(page: Page, text: string, font = '', y = 138, sheet = 0) {
  await selectPdfTool(page, 'Text');
  await page.mouse.click(...await at(page, 150, y, sheet));
  await expect(page.locator('textarea:focus, [contenteditable="true"]:focus')).toHaveCount(1);
  await page.keyboard.type(text, { delay: 30 });
  await page.keyboard.press('Escape');
  await settle(page);
  if (!font) return;
  await pickFont(page, font);
  await settle(page);
}
