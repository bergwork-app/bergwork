// Every letter of a line deleted and let go: the old text must not come back until the page is painted (2026-12-23: 0.1 s on a
// letter, 3 s on a dense map). The painting of the page is held back here, so what stands on the screen until then is seen.
import { expect, test } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

test('an emptied line stays empty on the screen from the last key until the page is painted', async ({ page }, testInfo) => {
  test.setTimeout(120_000);
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const sheet = pdf.addPage([595, 842]);
  sheet.drawText('This line goes', { x: 60, y: 740, size: 20, font });
  sheet.drawText('This line stays', { x: 60, y: 640, size: 20, font });
  const fixture = testInfo.outputPath('two.pdf');
  writeFileSync(fixture, await pdf.save());
  await page.addInitScript(() => {
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    const w = window as any;
    const held: (() => void)[] = [];
    w.__held = () => held.length;
    w.__release = () => { w.__hold = false; held.splice(0).forEach(send => send()); };
    const Native = window.Worker;
    window.Worker = class extends Native {
      postMessage(message: any, ...rest: any[]) {
        const send = () => (super.postMessage as any)(message, ...rest);
        if (w.__hold && message?.type === 'render') { held.push(send); return undefined; }
        return send();
      }
    };
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const line = page.locator('.oo-pdf-textbox[data-source-text="This line goes"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  const box = (await line.boundingBox())!;
  const clip = { x: box.x + 4, y: box.y + 4, width: box.width - 8, height: box.height - 8 };
  const ink = async (name: string) => {
    const png = (await page.screenshot({ clip, caret: 'hide', path: testInfo.outputPath(`${name}.png`) })).toString('base64');
    return page.evaluate(async data => {
      const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
      const context = new OffscreenCanvas(bitmap.width, bitmap.height).getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      const { data: pixels } = context.getImageData(0, 0, bitmap.width, bitmap.height);
      let dark = 0;
      for (let at = 0; at < pixels.length; at += 4) if (pixels[at] + pixels[at + 1] + pixels[at + 2] < 300) dark += 1;
      return dark;
    }, png);
  };
  expect(await ink('before')).toBeGreaterThan(50);
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('Control+a');
  await page.keyboard.press('Delete');
  await expect.poll(() => ink('typed'), { message: 'empty while it is typed' }).toBe(0);
  await page.evaluate(() => { (window as any).__hold = true; });
  await page.keyboard.press('Control+Enter');
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0), { timeout: 30_000 }).toBeGreaterThan(0);
  await expect.poll(() => page.evaluate(() => (window as any).__held()), { timeout: 30_000, message: 'the page is about to be painted' }).toBeGreaterThan(0);
  for (let look = 0; look < 6; look += 1) {
    expect(await ink(`waiting-${look}`), 'the old text is not on the screen').toBe(0);
    await page.waitForTimeout(120);
  }
  await page.evaluate(() => (window as any).__release());
  await expect(page.locator('[data-text-edit-renderer="pdfium-left"]'), 'the picture goes once the page is painted').toHaveCount(0, { timeout: 30_000 });
  expect(await ink('painted')).toBe(0);

  await page.keyboard.press('Control+z');
  await expect.poll(() => ink('undone'), { timeout: 30_000, message: 'Undo brings the text back' }).toBeGreaterThan(50);
});
