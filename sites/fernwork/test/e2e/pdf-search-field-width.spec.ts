// F36 (mobile round 2, interne Notiz search-field-squeezed-types-backwards): typed into Find, "Kapitel 7" became
// "7 letipaK" on a tablet and on a phone held sideways. The field sat in a crowded top row and had 0 px for its text;
// Chrome on Android then put every letter in front of the others (the Android emulator: a plain field of the same page
// typed correctly, the squeezed one did not, and a fixed width fixed it). The field keeps room for its text in every
// layout.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';

test.setTimeout(120_000);

async function pdf(path: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 2; p += 1) doc.addPage([595, 842]).drawText(`Kapitel ${p}`, { x: 50, y: 780, size: 22, font });
  writeFileSync(path, await doc.save());
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
}

for (const [name, size] of [['tablet', { width: 800, height: 1084 }], ['small laptop', { width: 1024, height: 700 }],
  ['phone', { width: 412, height: 786 }], ['phone sideways', { width: 866, height: 308 }]] as const) {
  test(`the Find field keeps room for its text: ${name}`, async ({ page }, info) => {
    await page.setViewportSize(size);
    const file = info.outputPath('find.pdf');
    await pdf(file);
    await open(page, file);
    await page.keyboard.press('Control+f');
    const field = page.getByRole('searchbox', { name: 'Find in PDF' });
    if (!await field.isVisible()) {
      await page.getByRole('button', { name: 'More document actions', exact: true }).click();
      await page.getByRole('button', { name: 'Find in PDF', exact: true }).click();
    }
    await expect(field).toBeFocused();
    await page.keyboard.type('Kapitel 2');
    await expect(field).toHaveValue('Kapitel 2');
    const room = await field.evaluate(node => node.clientWidth - parseFloat(getComputedStyle(node).paddingLeft) - parseFloat(getComputedStyle(node).paddingRight));
    expect(room, 'text room of the Find field').toBeGreaterThanOrEqual(60);
  });
}

test('six open documents leave all of Find reachable at laptop widths', async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.addInitScript(() => localStorage.setItem('oo-theme', 'dark'));
  const file = info.outputPath('Brief.pdf');
  await pdf(file);
  await open(page, file);
  const input = page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first();
  for (let n = 2; n <= 6; n++) {
    const next = info.outputPath('Brief' + n + '.pdf');
    await pdf(next);
    await input.setInputFiles(next);
    await expect(page.locator('.oo-pdf-doc-menu-button')).toContainText('Brief' + n);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open');
  }
  await page.keyboard.press('Control+f');
  const field = page.getByRole('searchbox', { name: 'Find in PDF' });
  await expect(field).toBeFocused();
  await page.keyboard.type('Kapitel 2');
  await expect(page.locator('.oo-pdf-search-count')).toContainText(/1\s*\/\s*1/);
  const close = page.getByRole('button', { name: 'Close search' });
  const replace = page.getByRole('search').getByRole('button', { name: 'Replace', exact: true });
  for (const width of [1280, 1241, 1366, 1000, 1920, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await page.mouse.move(2, 2);
    await page.screenshot({ path: info.outputPath('find-' + width + '.png') });
    for (const control of [field, replace, close]) {
      await expect.poll(() => control.evaluate(node => {
        const rect = node.getBoundingClientRect();
        return [rect.left + 4, rect.right - 4].every(x => node.contains(document.elementFromPoint(x, rect.top + rect.height / 2)));
      }), { message: 'Find visible at ' + width }).toBe(true);
    }
  }
  await close.click();
  await expect(field).toHaveCount(0);
});
