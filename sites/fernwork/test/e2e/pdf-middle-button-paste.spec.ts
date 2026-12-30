// On Linux a middle click pastes the text marked last. The middle button moves the view of the PDF editor: moving it must not put that text on the page.
import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument } from 'pdf-lib';
import { gotoEditor } from './support/editor';

test.use({ viewport: { width: 1280, height: 900 }, permissions: ['clipboard-read', 'clipboard-write'] });

async function open(page: Page, path: string) {
  const pdf = await PDFDocument.create();
  for (let index = 0; index < 4; index += 1) pdf.addPage([420, 595]);
  writeFileSync(path, await pdf.save());
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    // Counts what the browser sends, before the editor sees it.
    (window as any).__pastes = 0;
    window.addEventListener('paste', () => { (window as any).__pastes += 1; }, true);
  });
  await gotoEditor(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
}
const undo = (page: Page) => page.getByRole('button', { name: 'Undo', exact: true });
const pastes = (page: Page) => page.evaluate(() => (window as any).__pastes as number);

/** Marks a word as a user does, which fills the Linux selection. */
async function markWord(page: Page) {
  await page.evaluate(() => {
    const note = document.createElement('p');
    note.id = 'marked-word';
    note.textContent = 'Marked';
    note.style.cssText = 'position:fixed;left:8px;top:300px;z-index:99999;margin:0;background:#fff;user-select:text;font:20px sans-serif';
    document.body.append(note);
  });
  await page.locator('#marked-word').dblclick();
  await expect.poll(() => page.evaluate(() => getSelection()?.toString().trim())).toBe('Marked');
  await page.evaluate(() => document.getElementById('marked-word')!.remove());
}

test('dragging the view with the middle button pastes nothing', async ({ page }, info) => {
  await open(page, info.outputPath('plain.pdf'));
  await markWord(page);
  const view = page.locator('.oo-pdf-viewport'), box = (await view.boundingBox())!;
  const top = await view.evaluate(node => node.scrollTop);
  const x = box.x + box.width / 2, y = box.y + box.height * 0.7;
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x, y - 200, { steps: 5 });
  await page.mouse.up({ button: 'middle' });
  await expect.poll(() => view.evaluate(node => node.scrollTop)).toBeGreaterThan(top + 100);
  await page.waitForTimeout(1_000);
  info.annotations.push({ type: 'pastes sent by the browser', description: String(await pastes(page)) });
  await expect(undo(page)).toBeDisabled();

  // The same event, sent by hand: the check holds where the browser itself pastes nothing on a middle click.
  const paste = () => page.evaluate(() => {
    const data = new DataTransfer();
    data.setData('text/plain', 'Marked');
    document.body.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await paste();
  await page.waitForTimeout(500);
  await expect(undo(page)).toBeDisabled();
  // A Paste by key afterwards is meant.
  await page.keyboard.press('Shift');
  await paste();
  await expect(undo(page)).toBeEnabled({ timeout: 20_000 });
});
