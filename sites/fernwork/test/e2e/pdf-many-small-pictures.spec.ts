// A plan whose hatching is written as thousands of small pictures (Ghostscript, PDF24), and a picture written as hundreds
// of thin strips (2027-01-02: "Edit PDF" hung the app and covered every house in solid blue frames; a Delete waited 40 s).
import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName } from 'pdf-lib';
import { editorState, gotoEditor, openPdf, waitIdle } from './support/editor';
import { changedShare } from './support/real-page-walk';
import { decodePng } from '../helpers/drag-composition-pixels';

test.use({ trace: 'off', video: 'off', viewport: { width: 1280, height: 900 } });
const PAGE = { w: 595, h: 842 };
const TILE = 4;
// 9 x 9 houses of 6 x 6 tiles, each hatch painted twice as in the real file: 5 832 pictures.
const house = (n: number) => ({ x: 40 + (n % 9) * 58, y: 700 - Math.floor(n / 9) * 58 });

async function hatchedPlan(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.w, PAGE.h]);
  const ops: string[] = [];
  for (let copy = 0; copy < 2; copy += 1) for (let n = 0; n < 81; n += 1) {
    const { x, y } = house(n);
    ops.push('1 0.75 0.66 rg');
    for (let t = 0; t < 36; t += 1) {
      ops.push(`q ${TILE} 0 0 ${TILE} ${x + (t % 6) * TILE} ${y + Math.floor(t / 6) * TILE} cm BI /W 8 /H 8 /IM true /BPC 1 /F /AHx ID 0000000000000000> EI Q`);
    }
    ops.push(`0 0 0 RG 1 w ${x} ${y} 24 24 re S`);
  }
  // A disc of 200 thin strips of different length.
  for (let n = 0; n < 200; n += 1) {
    const half = Math.sqrt(1 - ((n - 99.5) / 100) ** 2) * 40;
    ops.push(`0.2 0.6 0.3 rg q ${(2 * half).toFixed(2)} 0 0 0.4 ${(300 - half).toFixed(2)} ${(60 + n * 0.4).toFixed(2)} cm BI /W 8 /H 1 /IM true /BPC 1 /F /AHx ID 00> EI Q`);
  }
  page.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(ops.join('\n'))));
  // A second page with 700 strips: below the limit of a page with many objects, but several such pages are mounted at once.
  const second = pdf.addPage([PAGE.w, PAGE.h]);
  second.node.set(PDFName.of('Contents'), pdf.context.register(pdf.context.flateStream(Array.from({ length: 700 }, (_, n) =>
    `0.2 0.4 ${(n / 700).toFixed(3)} rg q ${300 + (n % 7)} 0 0 1 100 ${800 - n} cm BI /W 8 /H 1 /IM true /BPC 1 /F /AHx ID 00> EI Q`).join('\n'))));
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

const sheetPicture = async (page: Page) => {
  const box = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const top = Math.max(box.y, 240);
  return decodePng(await page.screenshot({ clip: { x: box.x + 20, y: top, width: box.width - 40, height: 820 - top } }));
};

test('thousands of small pictures: no hang, no blue houses, a house is one thing', { tag: '@critical' }, async ({ page }, info) => {
  test.setTimeout(150_000);
  const file = info.outputPath('hatched-plan.pdf');
  await hatchedPlan(file);
  await gotoEditor(page);
  await page.getByRole('button', { name: 'OK', exact: true }).click({ timeout: 2_000 }).catch(() => {});
  await openPdf(page, file, { timeout: 120_000 });
  const boxes = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-imagebox');
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!, scale = sheet.width / PAGE.w;
  const middle = { x: sheet.x + (house(38).x + 10) * scale, y: sheet.y + (PAGE.h - house(38).y - 10) * scale };
  const house38 = async () => {
    const { rgba } = decodePng(await page.screenshot({ clip: { x: Math.round(middle.x), y: Math.round(middle.y), width: 1, height: 1 } }));
    return rgba[2] < 200 ? 'hatched' : 'white';
  };
  await expect.poll(house38, { timeout: 30_000 }).toBe('hatched');
  await page.waitForTimeout(500);
  const plain = await sheetPicture(page);
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main, .oo-pdf-tool-group-select > .oo-pdf-chrome-button').filter({ visible: true }).first().click();
  await expect.poll(async () => (await editorState(page)).tool).toBe('select');
  await page.waitForTimeout(1_000);
  expect(await boxes.count(), 'no node per picture').toBeLessThan(300);
  expect(await page.locator('.oo-pdf-viewport .oo-pdf-imagebox').count(), 'nor on the other pages').toBeLessThan(300);
  expect(changedShare(plain, await sheetPicture(page)), 'the page looks as before').toBeLessThan(0.002);

  // A click on a hatch takes the whole hatch, both copies, and Delete and Undo work on it.
  await page.mouse.move(middle.x - 3, middle.y - 3);
  await page.mouse.click(middle.x, middle.y);
  await expect.poll(async () => (await editorState(page)).selection?.count || 0).toBe(72);
  const started = Date.now();
  await page.keyboard.press('Delete');
  await expect.poll(house38, { timeout: 30_000 }).toBe('white');
  await waitIdle(page);
  expect(Date.now() - started, 'the pictures are not asked for one by one').toBeLessThan(15_000);
  await expect(page.locator('.toast-error')).toHaveCount(0);
  await page.keyboard.press('Control+z');
  await expect.poll(house38, { timeout: 30_000 }).toBe('hatched');
});
