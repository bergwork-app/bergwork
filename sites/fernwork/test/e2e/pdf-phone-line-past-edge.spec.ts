// F28 (mobile round 2): a line made longer on a phone ran past the page's right edge (601.6 > 595 pt) and the user
// saw nothing. Lines are edited one by one without paragraph reflow (docs/pdf/STATUS.md, known limit); the editor
// warns when a longer line runs into its neighbours or past the page edge and offers "Fit to original width" (or says
// it does not fit). On a phone that warning must be in view while writing.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

test.use({ viewport: { width: 412, height: 786 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

async function pdf(path: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([595, 842]);
  page.drawText('Kapitel 1: Testdokument', { x: 50, y: 780, size: 22, font });
  page.drawText('Fernwork verarbeitet Dokumente direkt im Browser. Kein Server sieht den Inhalt. Dieser A', { x: 50, y: 740, size: 11, font });
  writeFileSync(path, await doc.save());
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    } catch {}
  });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

test('a line typed past the page edge on a phone shows the warning in view', async ({ page }, info) => {
  const file = info.outputPath('line.pdf');
  await pdf(file);
  await open(page, file);
  await page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Edit PDF', exact: true }).tap();
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Fernwork verarbeitet"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.dblclick();
  const field = page.locator('.oo-pdf-textbox textarea');
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('Home');
  await page.keyboard.type('NEU NEU NEU NEU NEU ');
  const warning = page.locator('.oo-pdf-text-overflow-warning');
  await expect(warning).toBeVisible({ timeout: 15_000 });
  await expect(warning).toContainText('past the page edge');
  const box = (await warning.boundingBox())!;
  expect(box.y + box.height, 'the warning is inside the window').toBeLessThanOrEqual(786);
  expect(box.x, 'the warning is inside the window').toBeGreaterThanOrEqual(0);
  // Fit to original width where 85 % is enough, else the note that it does not fit; Keep either way.
  await expect(warning.getByRole('button', { name: 'Keep', exact: true })).toBeVisible();
});
