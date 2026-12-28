// F06 (mobile rounds 1 and 2, interne Notiz phone-back-key-leaves-editor): Back closed a menu (Chrome's own
// close of a dialog), the next Back left the tab without a word, also with unsaved changes. Now each Back closes one
// layer (search, a tool, the selection), and with unsaved changes and nothing open it asks "Save / Don't save / Keep
// editing"; without changes it leaves. page.goBack() pops the history entry like the Back key does.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { selectPdfTool } from './util';

test.use({ viewport: { width: 412, height: 786 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

async function textPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  const page = pdf.addPage([595, 842]);
  page.drawText('Zurueck-Test', { x: 50, y: 760, size: 20, font });
  writeFileSync(path, await pdf.save());
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    } catch {}
  });
  // An earlier entry in the tab, as when the editor was opened from another page.
  await page.goto('/');
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
}

// The Back key: the history pop the browser does for it. Waits for the editor's reaction, not for time.
const back = (page: Page) => page.evaluate(() => new Promise<void>(resolve => {
  window.addEventListener('popstate', () => setTimeout(resolve, 0), { once: true });
  history.back();
}));
const tapPage = async (page: Page) => {
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(box.x + box.width * 0.9, box.y + box.height * 0.95);
};
const onEditor = (page: Page) => expect(page).toHaveURL(/pdf-tools/);

test('Back closes a tool, then the search, then leaves an unchanged PDF without asking', async ({ page }, info) => {
  const file = info.outputPath('back.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Rect');
  await back(page);
  await onEditor(page);
  await expect(page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Pan', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: 'More document actions', exact: true }).tap();
  await page.getByRole('button', { name: 'Find in PDF', exact: true }).tap();
  await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toBeVisible();
  await back(page);
  await onEditor(page);
  await expect(page.getByRole('searchbox', { name: 'Find in PDF' })).toHaveCount(0);
  await tapPage(page);
  await page.goBack();
  await expect(page).not.toHaveURL(/pdf-tools/);
});

test('Back with unsaved changes asks first: Keep editing stays, Don\'t save leaves', async ({ page }, info) => {
  const file = info.outputPath('back.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Rect');
  const box = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.mouse.move(box.x + 80, box.y + 120);
  await page.mouse.down();
  await page.mouse.move(box.x + 200, box.y + 220, { steps: 6 });
  await page.mouse.up();
  await expect(page.locator('.oo-pdf-object.type-rect')).toHaveCount(1, { timeout: 15_000 });
  // Back: the selection, then the tool, then the question.
  for (let i = 0; i < 2 && await page.getByRole('dialog', { name: 'Unsaved changes' }).count() === 0; i += 1) {
    await tapPage(page);
    await back(page);
    await onEditor(page);
  }
  await tapPage(page);
  await back(page);
  const dialog = page.getByRole('dialog', { name: 'Unsaved changes' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Keep editing', exact: true }).tap();
  await expect(dialog).toHaveCount(0);
  await onEditor(page);
  await back(page);
  await expect(dialog).toBeVisible();
  await dialog.getByRole('button', { name: 'Don\'t save', exact: true }).tap();
  await expect(page).not.toHaveURL(/pdf-tools/);
});
