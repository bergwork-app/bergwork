import { expect, Page, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { degrees, PDFDocument, rgb } from 'pdf-lib';
import { clickAndDownload, fixturePath, openPdfTools, uploadPdf, selectAllObjects, setSelectableType } from './util';

// Independent PDF-space model: screen-right/down translations on each /Rotate.
function pdfDelta(rotation: number, x: number, y: number) {
  return rotation === 90 ? [y, x] : rotation === 180 ? [-x, y]
    : rotation === 270 ? [-y, -x] : [x, -y];
}

async function fixture(rotation: number, imageMove = [0, 0], pathMove = [0, 0]) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([600, 480]);
  page.setRotation(degrees(rotation));
  const png = await pdf.embedPng(readFileSync(fixturePath('images/img-blue.png')));
  const [ix, iy] = pdfDelta(rotation, ...imageMove as [number, number]);
  const [px, py] = pdfDelta(rotation, ...pathMove as [number, number]);
  page.drawImage(png, { x: 100 + ix, y: 160 + iy, width: 120, height: 80 });
  page.drawRectangle({ x: 350 + px, y: 190 + py, width: 80, height: 75, color: rgb(0.1, 0.7, 0.3) });
  return pdf.save({ useObjectStreams: false });
}

async function commit(page: Page, action: () => Promise<unknown>) {
  const before = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
  await action();
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0))
    .toBeGreaterThan(before);
  await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
}

function pixels(file: string) {
  return execFileSync('mutool', ['draw', '-q', '-r', '72', '-F', 'pam', '-o', '-', file, '1'],
    { maxBuffer: 8 * 1024 * 1024 });
}

for (const rotation of [0, 90, 180, 270]) {
  test(`repeated image and path nudges match independent raster at rotation ${rotation}`, async ({ page }, info) => {
    const source = info.outputPath('source.pdf');
    writeFileSync(source, await fixture(rotation));
    await openPdfTools(page, 'document');
    await uploadPdf(page, source);
    await selectAllObjects(page);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
    if ((await page.locator('.oo-pdf-drawer').getAttribute('class'))?.includes('is-open')) {
      await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
    }
    await setSelectableType(page, 'Paths', true);

    for (const selector of ['.oo-pdf-imagebox', '.oo-pdf-native-object[data-object-type="path"]']) {
      const target = page.locator(selector).first();
      await target.focus();
      const before = await target.evaluate(el => ({
        x: parseFloat((el as HTMLElement).style.left), y: parseFloat((el as HTMLElement).style.top),
        width: (el as HTMLElement).style.width, height: (el as HTMLElement).style.height,
      }));
      for (const key of ['ArrowRight', 'ArrowRight', 'ArrowRight', 'ArrowDown']) {
        await commit(page, () => page.keyboard.press(key));
      }
      const after = await target.evaluate(el => ({
        x: parseFloat((el as HTMLElement).style.left), y: parseFloat((el as HTMLElement).style.top),
        width: (el as HTMLElement).style.width, height: (el as HTMLElement).style.height,
      }));
      expect(after.x - before.x).toBeCloseTo(3, 2);
      expect(after.y - before.y).toBeCloseTo(1, 2);
      expect([after.width, after.height]).toEqual([before.width, before.height]);
    }

    const verify = async (name: string, pathMove: number[]) => {
      const exported = await clickAndDownload(page,
        () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
      const expected = info.outputPath(`${name}-expected.pdf`);
      writeFileSync(expected, await fixture(rotation, [3, 1], pathMove));
      expect(pixels(exported.path).equals(pixels(expected)), 'MuPDF must render exactly the independently positioned objects').toBe(true);
    };
    await verify(`nudge-${rotation}`, [3, 1]);
    await commit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
    await verify(`nudge-undo-${rotation}`, [3, 0]);
    await commit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
    await verify(`nudge-redo-${rotation}`, [3, 1]);
  });
}

test('back-to-back drags and a nudge compose from predicted geometry into one exact transform', async ({ page }, info) => {
  test.setTimeout(90_000);
  await page.addInitScript(() => {
    const originalPost = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && (window as any).__delayNextPdfTransaction) {
        (window as any).__delayNextPdfTransaction = false;
        // Hold the first real transaction, without faking its response. The
        // accumulated gesture must remain responsive while its one native
        // transaction is delayed.
        const captured = structuredClone(message);
        setTimeout(() => originalPost.call(this, captured, transfer), 450);
        return;
      }
      originalPost.call(this, message, transfer);
    };
  });
  const rotation = 90;
  const source = info.outputPath('queued-source.pdf');
  writeFileSync(source, await fixture(rotation));
  await openPdfTools(page, 'document');
  await uploadPdf(page, source);
  await selectAllObjects(page);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  if ((await page.locator('.oo-pdf-drawer').getAttribute('class'))?.includes('is-open')) {
    await page.locator('.oo-pdf-drawer').getByRole('button', { name: 'Close', exact: true }).click();
  }
  await setSelectableType(page, 'Paths', true);

  const verify = async (name: string, imageMove: number[], pathMove: number[]) => {
    const exported = await clickAndDownload(page,
      () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
    const expected = info.outputPath(`${name}-expected.pdf`);
    writeFileSync(expected, await fixture(rotation, imageMove, pathMove));
    expect(pixels(exported.path).equals(pixels(expected)), 'queued edits must match the independent PDF raster').toBe(true);
  };
  for (const [index, selector] of ['.oo-pdf-imagebox', '.oo-pdf-native-object[data-object-type="path"]'].entries()) {
    const target = page.locator(selector).first();
    await target.focus();
    const before = await page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0);
    const box = await target.boundingBox();
    expect(box).toBeTruthy();
    const pointer = {
      pointerId: 81 + index, pointerType: 'mouse', isPrimary: true,
      clientX: box!.x + box!.width / 2, clientY: box!.y + box!.height / 2,
    };
    await page.evaluate(() => { (window as any).__delayNextPdfTransaction = true; });
    await target.evaluate((node, start) => {
      const gesture = (pointerId: number, clientX: number, clientY: number) => {
        const event = (type: string, x: number, y: number, buttons: number) => new PointerEvent(type, {
          bubbles: true, cancelable: true, pointerId, pointerType: start.pointerType, isPrimary: true,
          button: 0, buttons, clientX: x, clientY: y,
        });
        node.dispatchEvent(event('pointerdown', clientX, clientY, 1));
        node.dispatchEvent(event('pointermove', clientX + 23, clientY + 11, 1));
        node.dispatchEvent(event('pointerup', clientX + 23, clientY + 11, 0));
      };
      gesture(start.pointerId, start.clientX, start.clientY);
      gesture(start.pointerId + 100, start.clientX + 23, start.clientY + 11);
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
    }, pointer);
    await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.revision || 0))
      .toBe(before + 1);
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
    await verify(`queued-${index}`, [47, 22], index ? [47, 22] : [0, 0]);
  }
  await commit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
  await verify('queued-undo-path', [47, 22], [0, 0]);
  await commit(page, () => page.getByRole('button', { name: 'Undo', exact: true }).click());
  await verify('queued-undo-image', [0, 0], [0, 0]);
  await commit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
  await commit(page, () => page.getByRole('button', { name: 'Redo', exact: true }).click());
  await verify('queued-redo', [47, 22], [47, 22]);
});
