import { test, expect } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { gotoEditor, openPdf, shippedDefaults } from './support/editor';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!) as any), viewport: { width: 1280, height: 900 } });

test('300 pages, 500 separate lines, progress and an interactive dialog during Replace all', async ({ page }, info) => {
  test.setTimeout(240_000);
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let i = 0; i < 300; i++) {
    const sheet = pdf.addPage([420, 400]);
    sheet.drawText('Room ' + (i + 1), { font, x: 30, y: 310, size: 15 });
    if (i < 200) sheet.drawText('Room ' + (i + 301), { font, x: 30, y: 172, size: 15 });
  }
  writeFileSync(info.outputPath('venue.pdf'), await pdf.save());
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await gotoEditor(page);
  await openPdf(page, info.outputPath('venue.pdf'));
  await page.keyboard.press('Control+h');
  const dialog = page.getByRole('dialog', { name: 'Find and replace' });
  // The empty status is hidden until the first query. Attach the observer before typing.
  const status = dialog.getByRole('status', { includeHidden: true });
  await dialog.getByLabel('Replace with').fill('Studio');
  // Time the input and click up to the displayed results, without Playwright's polling interval.
  await status.evaluate(node => {
    const panel = node.closest('[role=dialog]')!;
    const now = () => performance.now();
    const marks = (window as any).replaceMarks = { start: 0, found: 0, one: 0, next: 0, all: 0, finished: 0 };
    const active = () => document.querySelector('.oo-pdf-search-hit.is-active')?.getAttribute('data-search-hit-id');
    let first: string | null | undefined;
    panel.addEventListener('input', () => { marks.start = now(); }, { once: true, capture: true });
    panel.addEventListener('click', event => {
      const label = (event.target as Element).closest('button')?.textContent?.trim();
      if (label === 'Replace' && !marks.one) { first = active(); marks.one = now(); }
      if (label === 'Replace all') marks.all = now();
    }, true);
    // The status is drawn anew with every hit: ask the panel for the one of now.
    const says = (text: string) => panel.querySelector('[role=status]')?.textContent?.includes(text);
    const observer = new MutationObserver(() => {
      if (!marks.found && says('1 of 500')) marks.found = now();
      if (!marks.next && marks.one && says('1 of 499') && active() && active() !== first) marks.next = now();
      if (says('500 replaced.')) {
        marks.finished = now();
        observer.disconnect();
      }
    });
    observer.observe(panel, { childList: true, subtree: true, characterData: true });
    observer.observe(document.querySelector('.oo-pdf-viewport')!, { childList: true, subtree: true, attributes: true, attributeFilter: ['class'] });
  });
  await dialog.getByLabel('Find', { exact: true }).fill('Room');
  await expect(status).toContainText('1 of 500', { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-search-hit.is-active')).toBeInViewport();
  await dialog.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(status).toContainText('1 of 499', { timeout: 60_000 });
  await expect(page.locator('.oo-pdf-search-hit.is-active')).toBeInViewport();
  await page.waitForFunction(() => (window as any).replaceMarks.next > 0, null, { timeout: 5_000 });
  // The hit shown now is the one the next Replace changes: the other line of page one.
  const lines = () => page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime.engine;
    const words: string[] = [];
    for (const pageIndex of [0, 199, 200, 299]) {
      const row = await engine.inspectPage({ pageIndex });
      words.push(...row.textLines.map((line: any) => line.text));
    }
    return words;
  });
  expect((await lines()).slice(0, 2)).toEqual(['Studio 1', 'Room 301']);
  await dialog.getByRole('button', { name: 'Replace', exact: true }).click();
  await expect(status).toContainText('1 of 498', { timeout: 60_000 });
  expect((await lines()).slice(0, 2)).toEqual(['Studio 1', 'Studio 301']);
  // Undo both, so the bulk run starts with all 500 original occurrences.
  await page.keyboard.press('Control+z');
  await expect(status).toContainText('1 of 499', { timeout: 60_000 });
  await page.keyboard.press('Control+z');
  await expect(status).toContainText('1 of 500', { timeout: 60_000 });
  const header = (await dialog.locator('.oo-ui-dialog-head').boundingBox())!;
  await dialog.getByRole('button', { name: 'Replace all' }).click();
  await expect(status).toContainText(/Preparing|Replacing/);
  await page.mouse.move(header.x + 42, header.y + 12);
  await page.mouse.down();
  await page.mouse.move(header.x - 58, header.y + 12, { steps: 4 });
  await page.mouse.up();
  await expect.poll(async () => (await dialog.boundingBox())!.x).toBeLessThan(header.x - 72);
  await expect(status).toContainText('500 replaced.', { timeout: 150_000 });
  const { start, found, one, next, all, finished } = await page.evaluate(() => (window as any).replaceMarks);
  expect(0 < start && start < found && found <= one && one < next && next < all && all < finished).toBe(true);
  const measured = { search: Math.round(found - start), single: Math.round(next - one), replaceAll: Math.round(finished - all) };
  console.log('Replace volume (ms)', JSON.stringify(measured));
  writeFileSync(info.outputPath('timing.json'), JSON.stringify(measured));
  const originals = ['Room 1', 'Room 301', 'Room 200', 'Room 500', 'Room 201', 'Room 300'];
  expect(await lines()).toEqual(originals.map(name => name.replace('Room', 'Studio')));
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await expect.poll(lines, { timeout: 30_000 }).toEqual(originals);
});
