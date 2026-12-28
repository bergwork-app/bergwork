import { expect, test } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { writeFileSync } from 'node:fs';
import { clickAndDownload, extractPdfText, openPdfJsNodeDocument, openPdfTools, uploadPdf, selectAllObjects } from './util';

const phrase = 'Complete fragmented line';
test.afterEach(async ({ page }, info) => {
  if (info.status === info.expectedStatus) return;
  console.log('FRAGMENT_COPY_FAILURE', JSON.stringify(await page.evaluate(() => ({
    request: (window as any).__fragmentPasteRequest,
    transaction: (window as any).__fernworkLastLivePdfTransaction,
    error: (window as any).__fernworkLastLivePdfError,
    boxes: [...document.querySelectorAll('.oo-pdf-textbox')].map(node => ({
      source: node.getAttribute('data-source-text'), current: node.getAttribute('data-current-text'),
    })),
  }))));
});
for (const moved of [false, true]) test(`clipboard preserves every native text fragment ${moved ? 'after' : 'before'} a move`, async ({ page }, info) => {
  test.setTimeout(120_000);
  const document = await PDFDocument.create();
  const font = await document.embedFont(StandardFonts.Helvetica);
  const sheet = document.addPage([600, 480]);
  let x = 70;
  for (const fragment of ['Complete ', 'fragmented ', 'line']) {
    sheet.drawText(fragment, { x, y: 360, size: 24, font });
    x += font.widthOfTextAtSize(fragment, 24);
  }
  const fixture = info.outputPath('fragmented-source.pdf');
  writeFileSync(fixture, await document.save());
  await page.addInitScript(() => localStorage.setItem('oo-cookie-dismissed-v1', '1'));
  await page.addInitScript(() => {
    const post = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function(message: any, transfer: any = []) {
      if (message?.type === 'applyTransaction' && message.payload?.commands?.some((command: any) => command.type === 'object.paste')) {
        (window as any).__fragmentPasteRequest = structuredClone(message);
      }
      return post.call(this, message, transfer);
    };
  });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await selectAllObjects(page);
  const revision = () => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));
  const ready = () => expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/);
  const original = page.locator(`.oo-pdf-textbox[data-source-text="${phrase}"]`);
  await expect(original).toBeVisible();
  const exportText = async (name: string) => {
    const download = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), name);
    return { download, text: (await extractPdfText(download.bytes)).replace(/\s+/gu, ' ') };
  };
  if (moved) {
    const box = await original.boundingBox();
    const before = await revision();
    await page.mouse.move(box!.x + 15, box!.y + box!.height / 2);
    await page.mouse.down();
    await page.mouse.move(box!.x + 35, box!.y + box!.height / 2 + 45, { steps: 6 });
    await page.mouse.up();
    await expect.poll(revision).toBe(before + 1);
    await ready();
  }
  await original.focus();
  await page.keyboard.press('ControlOrMeta+c');
  await ready();
  const beforePaste = await revision();
  await page.keyboard.press('ControlOrMeta+v');
  await expect.poll(revision).toBe(beforePaste + 1);
  await ready();
  const copied = await exportText('fragmented-copied');
  expect(copied.text.split(phrase).length - 1).toBe(2);
  const pdf = await openPdfJsNodeDocument(new Uint8Array(copied.download.bytes));
  try {
    const textItems = (await (await pdf.getPage(1)).getTextContent()).items.filter((item: any) => item.str?.trim()) as any[];
    for (const item of textItems) expect(Math.hypot(item.transform[0], item.transform[1])).toBeCloseTo(24, 3);
  } finally { await pdf.destroy(); }
  const pasted = page.locator(`.oo-pdf-textbox[data-current-text="${phrase}"]`).last();
  await pasted.dblclick();
  await pasted.locator('textarea').fill('COPIED FOLLOWUP');
  await pasted.locator('textarea').press('Tab');
  await expect.poll(revision).toBe(beforePaste + 2);
  await ready();
  const edited = await exportText('fragmented-followup');
  expect(edited.text.split(phrase).length - 1).toBe(1);
  expect(edited.text.split('COPIED FOLLOWUP').length - 1).toBe(1);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(revision).toBe(beforePaste + 3);
  await ready();
  expect((await exportText('fragmented-edit-undone')).text.split(phrase).length - 1).toBe(2);
  await page.getByRole('button', { name: 'Undo', exact: true }).click();
  await expect.poll(revision).toBe(beforePaste + 4);
  await ready();
  expect((await exportText('fragmented-paste-undone')).text.split(phrase).length - 1).toBe(1);
  await page.getByRole('button', { name: 'Redo', exact: true }).click();
  await expect.poll(revision).toBe(beforePaste + 5);
  await ready();
  expect((await exportText('fragmented-paste-redone')).text.split(phrase).length - 1).toBe(2);
});
