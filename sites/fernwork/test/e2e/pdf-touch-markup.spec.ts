// F20/F01 (mobile rounds 1 and 2, interne Notiz phone-markup-with-finger): marking text with a finger did nothing.
// With the Highlight tool a one-finger drag over text left no mark (touch was left to the browser's own selection and
// the tool's `touch-action: none` stopped the page as well); without a tool a long press started Chrome's selection,
// its bar and the search sheet, and Fernwork's menu never came (Chrome cancelled the finger). Two fingers with a
// marking tool zoomed only and did not move the page. Real touches through CDP (Input.dispatchTouchEvent).
import { expect, test, type CDPSession, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { selectPdfTool } from './util';

test.use({ viewport: { width: 412, height: 786 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

async function textPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 3; p += 1) {
    const page = pdf.addPage([595, 842]);
    let y = 760;
    for (let i = 0; i < 40; i += 1) { page.drawText(`Zeile ${i + 1} auf Seite ${p} mit etwas Testtext zum Markieren`, { x: 50, y, size: 12, font }); y -= 18; }
  }
  writeFileSync(path, await pdf.save());
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => {
    try {
      localStorage.clear(); sessionStorage.clear();
      localStorage.setItem('oo-cookie-dismissed-v1', '1');
      if (!document.cookie.includes('oo-test-editor-defaults=1')) { localStorage.setItem('oo-pdf-snap', 'off'); localStorage.setItem('oo-pdf-mini-toolbar', 'off'); }
    } catch {}
  });
  await page.goto('/tools/pdf-tools#document');
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-reading-text').first()).toBeAttached({ timeout: 30_000 });
}

// The centre of the visible reading line whose text starts with `prefix`.
async function lineAt(page: Page, prefix: string) {
  const box = await page.locator('.oo-pdf-reading-text', { hasText: prefix }).first().boundingBox();
  expect(box, `line "${prefix}"`).not.toBeNull();
  return box!;
}

async function touch(session: CDPSession, type: 'touchStart' | 'touchMove' | 'touchEnd', points: { x: number; y: number }[]) {
  await session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id })) });
}
async function oneFingerDrag(session: CDPSession, from: { x: number; y: number }, to: { x: number; y: number }) {
  await touch(session, 'touchStart', [from]);
  for (let i = 1; i <= 12; i += 1) await touch(session, 'touchMove', [{ x: from.x + (to.x - from.x) * i / 12, y: from.y + (to.y - from.y) * i / 12 }]);
  await touch(session, 'touchEnd', []);
}

const highlights = (page: Page) => page.locator('.oo-pdf-object.type-highlight');
const undo = (page: Page) => page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true });

test('with the Highlight tool one finger drawn over a line marks that text, and the tool stays', async ({ page }, info) => {
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Highlight');
  const session = await page.context().newCDPSession(page);
  const line = await lineAt(page, 'Zeile 3 ');
  await oneFingerDrag(session, { x: line.x + 4, y: line.y + line.height / 2 }, { x: line.x + line.width * 0.6, y: line.y + line.height / 2 });
  await expect(highlights(page)).toHaveCount(1, { timeout: 15_000 });
  await expect(undo(page)).toBeEnabled();
  // One line, a text mark (quads over the text), not an area.
  const box = (await highlights(page).first().boundingBox())!;
  expect(box.height).toBeLessThan(line.height * 2);
  // The tool is still chosen: a second drag marks again.
  const next = await lineAt(page, 'Zeile 6 ');
  await oneFingerDrag(session, { x: next.x + 4, y: next.y + next.height / 2 }, { x: next.x + next.width * 0.5, y: next.y + next.height / 2 });
  await expect(highlights(page)).toHaveCount(2, { timeout: 15_000 });
});

test('with the Highlight tool two fingers move the page and mark nothing', async ({ page }, info) => {
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Highlight');
  const session = await page.context().newCDPSession(page);
  const viewport = page.locator('.oo-pdf-viewport');
  const before = await viewport.evaluate(node => node.scrollTop);
  const line = await lineAt(page, 'Zeile 12 ');
  const a = { x: line.x + 30, y: line.y + 120 };
  const b = { x: line.x + 150, y: line.y + 120 };
  await touch(session, 'touchStart', [a]);
  await touch(session, 'touchStart', [a, b]);
  for (let i = 1; i <= 12; i += 1) await touch(session, 'touchMove', [{ x: a.x, y: a.y - i * 15 }, { x: b.x, y: b.y - i * 15 }]);
  await touch(session, 'touchEnd', []);
  await expect.poll(() => viewport.evaluate(node => node.scrollTop)).toBeGreaterThan(before + 100);
  await expect(highlights(page)).toHaveCount(0);
});

test('without a tool a long press selects the word and shows the editor\'s own menu', async ({ page }, info) => {
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  const session = await page.context().newCDPSession(page);
  const line = await lineAt(page, 'Zeile 4 ');
  const point = { x: line.x + line.width * 0.3, y: line.y + line.height / 2 };
  await touch(session, 'touchStart', [point]);
  // The finger stays down until the word is selected (the long press fires after 450 ms).
  await expect.poll(() => page.evaluate(() => String(getSelection() || '').trim()), { timeout: 5_000 }).toMatch(/^\S+$/u);
  await touch(session, 'touchEnd', []);
  const menu = page.getByRole('toolbar', { name: 'Selected text' });
  await expect(menu).toBeVisible();
  await menu.getByRole('button', { name: 'Highlight', exact: true }).tap();
  await expect(highlights(page)).toHaveCount(1, { timeout: 15_000 });
});
