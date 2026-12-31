import { test, expect, Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, PDFName, PDFString, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf, selectAllObjects } from './util';

async function linkFixture(path: string, externalUrl: string) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const pages = [0, 1, 2].map(() => doc.addPage([420, 560]));
  pages.forEach((page, index) => page.drawText(`Page ${index + 1}`, { x: 40, y: 500, size: 18, font, color: rgb(0, 0, 0) }));
  pages[0].drawText('Open the website', { x: 40, y: 420, size: 14, font, color: rgb(0, 0, 0.8) });
  pages[0].drawText('Jump to chapter three', { x: 40, y: 360, size: 14, font, color: rgb(0, 0, 0.8) });
  pages[0].drawText('Script link', { x: 40, y: 300, size: 14, font, color: rgb(0, 0, 0.8) });
  const annotation = (rect: number[], extra: Record<string, unknown>) => doc.context.register(doc.context.obj({
    Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], ...extra,
  }));
  const uri = (value: string) => doc.context.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(value) });
  pages[0].node.set(PDFName.of('Annots'), doc.context.obj([
    annotation([38, 414, 170, 434], { A: uri(externalUrl) }),
    annotation([38, 354, 200, 374], { Dest: [pages[2].ref, PDFName.of('XYZ'), 0, 560, null] }),
    annotation([38, 294, 120, 314], { A: uri('javascript:alert(1)') }),
  ]));
  writeFileSync(path, await doc.save({ useObjectStreams: false }));
}

const pagePill = (page: Page) => page.locator('.oo-pdf-page-pill').filter({ hasText: '/' }).first();

test('links follow with Pan, need Ctrl with Select, and outlines are only a view option', { tag: '@critical' }, async ({ page, context, baseURL }, testInfo) => {
  test.setTimeout(120_000);
  const externalUrl = new URL('/robots.txt', baseURL || 'http://127.0.0.1:8765').href;
  const fixture = testInfo.outputPath('links.pdf');
  await linkFixture(fixture, externalUrl);
  await page.setViewportSize({ width: 1400, height: 900 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });

  const links = page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-link');
  // The javascript: link is never offered.
  await expect(links).toHaveCount(2, { timeout: 30_000 });
  const internal = page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-link.is-internal').first();
  const externalLink = page.locator('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-link.is-external').first();

  // Outlines: off by default, a pure view option.
  await expect(internal).toHaveCSS('box-shadow', 'none');
  await page.getByRole('button', { name: 'Show link outlines' }).click();
  await expect(internal).not.toHaveCSS('box-shadow', 'none');
  await page.getByRole('button', { name: 'Hide link outlines' }).click();

  // Select: a plain click belongs to the text underneath, not to the link.
  await selectAllObjects(page);
  const box = (await internal.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await expect(page.locator('.oo-pdf-textbox.is-selected')).toHaveCount(1);
  await expect(pagePill(page)).toContainText('1 / 3');

  // Select + Ctrl: follows the internal link to page three.
  await page.keyboard.down('Control');
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
  await page.keyboard.up('Control');
  await expect(pagePill(page)).toContainText('3 / 3', { timeout: 15_000 });

  // Pan: a plain click follows; an external link opens in a new tab.
  await page.locator('.oo-pdf-sheet[data-page-index="0"]').scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: /^Pan$/ }).click();
  const externalBox = (await externalLink.boundingBox())!;
  const popupPromise = context.waitForEvent('page', { timeout: 15_000 });
  await page.mouse.click(externalBox.x + externalBox.width / 2, externalBox.y + externalBox.height / 2);
  const popup = await popupPromise;
  expect(popup.url()).toBe(externalUrl);
  await popup.close();

  // Pan: dragging across a link pans, it does not follow.
  const internalBox = (await internal.boundingBox())!;
  await page.mouse.move(internalBox.x + 10, internalBox.y + internalBox.height / 2);
  await page.mouse.down();
  await page.mouse.move(internalBox.x + 10, internalBox.y - 60, { steps: 5 });
  await page.mouse.up();
  await page.waitForTimeout(500);
  await expect(pagePill(page)).not.toContainText('3 / 3');
});

test('a plain-text web address without a link annotation is clickable too', async ({ page }) => {
  test.setTimeout(60_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, 'with-links.pdf');
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const links = page.locator('.oo-pdf-link.is-external');
  await expect(links).toHaveCount(2, { timeout: 30_000 });
  await expect(links.first()).toHaveAttribute('href', 'https://example.com/');
  await expect(links.nth(1)).toHaveAttribute('href', 'https://fernwork.example/');
  // The click target sits on the address, not on the words before it.
  const word = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  const first = (await links.first().boundingBox())!;
  expect(first.x).toBeGreaterThan(word.x + 80);
  expect(first.width).toBeGreaterThan(80);
  expect(first.width).toBeLessThan(220);
});

// The apps open a link through their host: the web view's window.open did nothing on Linux, without a word. A refused link
// was silent on the desktop too.
test('an app opens a link through its host once per click, never through the web view, and says when it refuses one', async ({ page, context }, testInfo) => {
  test.setTimeout(120_000);
  const allowed = 'https://example.org/offer?id=7#terms';
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([420, 560]);
  const uri = (value: string) => pdf.context.obj({ Type: 'Action', S: 'URI', URI: PDFString.of(value) });
  sheet.node.set(PDFName.of('Annots'), pdf.context.obj([['ftp://example.org/list', 414], [allowed, 354]].map(([url, y]) =>
    pdf.context.register(pdf.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [38, Number(y), 200, Number(y) + 20], Border: [0, 0, 0], A: uri(String(url)) })))));
  const fixture = testInfo.outputPath('links-app.pdf');
  writeFileSync(fixture, await pdf.save({ useObjectStreams: false }));
  await page.addInitScript(() => {
    const w = window as any;
    w.__webView = []; w.__host = [];
    window.open = (...args: any[]) => { w.__webView.push(String(args[0])); return null; };
    w.__appHost = { capabilities: { shell: { version: 1, product: 'bergwork', openExternal: async (url: string) => { w.__host.push(url); } } } };
  });
  await page.route(/\/tools\/js\/pdf-tools-shell\.js/u, async route => {
    const answer = await route.fetch(), source = await answer.text();
    expect(source).toContain('bundle.mount(host, {');
    await route.fulfill({ response: answer, body: source.replace('bundle.mount(host, {', 'bundle.mount(host, { host: window.__appHost,') });
  });
  await page.setViewportSize({ width: 1280, height: 800 });
  await openPdfTools(page, 'document');
  await uploadPdf(page, fixture);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  const [address, pages] = [page.url(), context.pages().length];
  // What the host was asked for since the last look; a second call for the same click would come within this time.
  const asked = async () => {
    await expect.poll(() => page.evaluate(() => (window as any).__host.length)).toBeGreaterThan(0);
    await page.waitForTimeout(600);
    return page.evaluate(() => (window as any).__host.splice(0));
  };
  await page.getByRole('button', { name: /^Pan$/ }).click();
  const link = page.locator('.oo-pdf-link.is-external');
  await expect(link).toHaveCount(1, { timeout: 30_000 });
  const middle = async () => { const box = (await link.boundingBox())!; return [box.x + box.width / 2, box.y + box.height / 2] as const; };
  await page.mouse.click(...await middle());
  expect(await asked(), 'click with Pan').toEqual([allowed]);
  await page.mouse.click(...await middle(), { button: 'middle' });
  expect(await asked(), 'middle button').toEqual([allowed]);
  // The middle button still moves the page; a drag that starts on the link is no click.
  const [x, y] = await middle();
  await page.mouse.move(x, y);
  await page.mouse.down({ button: 'middle' });
  await page.mouse.move(x, y - 40, { steps: 4 });
  await page.mouse.up({ button: 'middle' });

  const refused = page.getByRole('button', { name: 'This link type is not opened for safety reasons.' });
  expect(await refused.evaluate(node => node.outerHTML), 'the refused address is nowhere on the link').not.toContain('ftp:');
  await refused.click();
  await expect(page.getByText('This link type is not opened for safety reasons.')).toBeVisible();
  expect(await page.evaluate(() => (window as any).__host), 'neither the drag nor the refused link').toEqual([]);

  await selectAllObjects(page);
  await page.keyboard.down('Control');
  await page.mouse.click(...await middle());
  await page.keyboard.up('Control');
  expect(await asked(), 'Ctrl+click with Edit PDF').toEqual([allowed]);
  expect(await page.evaluate(() => (window as any).__webView), 'nothing through the web view').toEqual([]);
  expect(context.pages()).toHaveLength(pages);
  expect(page.url()).toBe(address);
});
