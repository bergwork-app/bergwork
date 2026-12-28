// A row turned into a frame by Enter must still select where its letters are drawn.
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { decodePng } from '../helpers/drag-composition-pixels';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';
import { H, settle, W } from './support/text-box';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });

for (const angle of [0, 90, 270]) test(`Pan selects both rows of an edited paragraph and its neighbours at ${angle} degrees`, async ({ page }, info) => {
  const doc = await PDFDocument.create(), font = await doc.embedFont(StandardFonts.Helvetica);
  const sheet = doc.addPage([W, H]);
  for (const [text, y] of [['Opening', 290], ['Second paragraph', 240], ['Closing', 175]] as const) {
    sheet.drawText(text, { x: 60, y, size: 14, font });
  }
  sheet.setRotation(degrees(angle));
  const path = info.outputPath('paragraph.pdf');
  writeFileSync(path, await doc.save());
  await gotoEditor(page);
  await openPdf(page, path);
  await selectPdfTool(page, 'Select');
  const box = (await page.locator('.oo-pdf-page-surface').boundingBox())!;
  const scale = box.width / (angle ? H : W);
  const point = (x: number, y: number) => {
    const [u, v] = angle === 90 ? [H - y, x] : angle === 270 ? [y, W - x] : [x, y];
    return [box.x + u * scale, box.y + v * scale] as const;
  };
  await page.mouse.dblclick(...point(80, 155), { delay: 25 });
  await expect(page.locator('textarea:focus')).toHaveCount(1);
  await page.keyboard.press('End');
  await page.keyboard.press('Enter');
  await page.keyboard.type('goes on here', { delay: 25 });
  await page.keyboard.press('Escape');
  await settle(page);
  await page.keyboard.press('Escape');
  await selectPdfTool(page, 'Pan');
  await expect(page.locator('.oo-pdf-reading-layer')).toContainText('goes on here');
  // Both lines must also accept the mouse themselves, without entering from another text box.
  await page.mouse.move(...point(61, 155));
  await page.mouse.down();
  await page.mouse.move(...point(140, 172), { steps: 10 });
  await page.mouse.up();
  expect(await page.evaluate(() => String(getSelection()))).toContain('Second paragraph\ngoes on her');
  await page.mouse.click(...point(350, 310));
  await page.mouse.move(...point(61, 105));
  await page.mouse.down();
  await page.mouse.move(...point(105, 220), { steps: 15 });
  await page.mouse.up();
  // Sample across the ink of each line, independently of the invisible text layer.
  // The baselines are 110, 160, 176.8 and 225 points from the top of the unturned page.
  const { rgba, width } = decodePng(await page.screenshot({ scale: 'css' }));
  for (const y of [105, 155, 172, 220]) {
    let blue = 0;
    for (let x = 64; x < 100; x++) {
      const [u, v] = point(x, y);
      const i = 4 * (Math.floor(v) * width + Math.floor(u));
      if (rgba[i + 2] - rgba[i] > 60) blue++;
    }
    expect(blue, `blue selection over the row at ${y}`).toBeGreaterThan(10);
  }
  await page.getByRole('toolbar', { name: 'Selected text' }).getByRole('button', { name: 'Highlight' }).click();
  const marks = page.locator('.oo-pdf-text-markup rect');
  await expect(marks).toHaveCount(4);
  for (const y of [105, 155, 172, 220]) {
    const [x0, y0] = point(80, y);
    expect(await marks.evaluateAll((nodes, [x, y]) => nodes.some(node => {
      const b = node.getBoundingClientRect();
      return b.left <= x && b.right >= x && b.top <= y && b.bottom >= y;
    }), [x0, y0])).toBe(true);
  }
});
