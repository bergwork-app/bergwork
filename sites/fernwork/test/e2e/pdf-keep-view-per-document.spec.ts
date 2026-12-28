// PDF-A14 (berg:work BW-DESK-15): every document comes back with the page, zoom and part of the page the user last
// looked at, as in PDF-XChange and Acrobat: after switching documents, after a reload (also the documents in the
// background), in a new window (a background document moved there) and when the same file is opened again.
import { writeFileSync } from 'node:fs';
import { expect, test, type BrowserContext, type Page } from '@playwright/test';
import { degrees, PDFDocument, StandardFonts } from 'pdf-lib';
import { clickDocTab, clickInDocumentMenu, openPdfTools, uploadPdf } from './util';

test.use({ viewport: { width: 1440, height: 900 } });

async function makePdf(path: string, label: string, pages: number, size: [number, number]) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 1; index <= pages; index += 1) {
    const sheet = pdf.addPage(size);
    for (let row = 0; row < 12; row += 1) {
      sheet.drawText(`${label} page ${index} row ${row + 1}`, { x: 40, y: size[1] - 60 - row * 60, size: 18, font });
    }
  }
  writeFileSync(path, await pdf.save());
}

type View = { zoom: string; page: string; scrollTop: number; scrollLeft: number };

async function readView(page: Page): Promise<View> {
  return page.evaluate(() => {
    const viewport = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    return {
      zoom: document.querySelector('.oo-pdf-zoom-level')?.textContent?.trim() || '',
      page: document.querySelector<HTMLInputElement>('.oo-pdf-page-pill input')?.value || '',
      scrollTop: Math.round(viewport.scrollTop),
      scrollLeft: Math.round(viewport.scrollLeft),
    };
  });
}

async function settled(page: Page) {
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

/** Zooms with the keyboard and scrolls into `pageIndex` (a part of it, off its top and left edge). */
async function placeView(page: Page, zoomSteps: number, pageIndex: number, intoPage: number): Promise<View> {
  await settled(page);
  const viewport = page.locator('.oo-pdf-viewport');
  await viewport.hover();
  for (let step = 0; step < Math.abs(zoomSteps); step += 1) {
    await page.keyboard.press(zoomSteps > 0 ? 'Control+=' : 'Control+-');
    await page.waitForTimeout(60);
  }
  await expect.poll(async () => (await readView(page)).zoom).not.toBe('');
  await page.waitForTimeout(300);
  await page.evaluate(({ index, into }) => {
    const element = document.querySelector<HTMLElement>('.oo-pdf-viewport')!;
    const sheet = document.querySelector<HTMLElement>(`.oo-pdf-sheet[data-page-index="${index}"]`)!;
    const top = sheet.getBoundingClientRect().top - element.getBoundingClientRect().top + element.scrollTop;
    element.scrollTop = Math.round(top + sheet.getBoundingClientRect().height * into);
    element.scrollLeft = Math.round((element.scrollWidth - element.clientWidth) * 0.3);
  }, { index: pageIndex, into: intoPage });
  await page.waitForTimeout(600);
  return readView(page);
}

async function expectView(page: Page, expected: View, label: string) {
  await settled(page);
  await expect.poll(async () => {
    const view = await readView(page);
    return view.zoom === expected.zoom && view.page === expected.page &&
      Math.abs(view.scrollTop - expected.scrollTop) <= 3 && Math.abs(view.scrollLeft - expected.scrollLeft) <= 3
      ? 'same' : JSON.stringify(view);
  }, { message: `${label}: expected ${JSON.stringify(expected)}`, timeout: 10_000 }).toBe('same');
}

async function workspaceRecord(page: Page) {
  return page.evaluate(() => new Promise<any>((resolve, reject) => {
    const open = indexedDB.open('oo-pdf-workbench', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const request = open.result.transaction('workspaces', 'readonly').objectStore('workspaces').get('default');
      request.onsuccess = () => resolve(request.result || null);
      request.onerror = () => reject(request.error);
    };
  }));
}

async function editor(context: BrowserContext) {
  const page = await context.newPage();
  await openPdfTools(page, 'document');
  return page;
}

async function twoDocuments(context: BrowserContext, testInfo: import('@playwright/test').TestInfo) {
  const first = testInfo.outputPath('keep-view-first.pdf');
  const second = testInfo.outputPath('keep-view-second.pdf');
  await makePdf(first, 'FIRST', 6, [612, 792]);
  await makePdf(second, 'SECOND', 4, [700, 500]);
  const page = await editor(context);
  await uploadPdf(page, first, second);
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
  return { page, first, second };
}

test.beforeEach(async ({ context }) => {
  await context.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
});

test('switching documents keeps each one\'s page, zoom and part of the page', async ({ context }, testInfo) => {
  const { page } = await twoDocuments(context, testInfo);
  const firstView = await placeView(page, 6, 3, 0.4);
  expect(firstView.page).toBe('4');
  await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(1));
  const secondView = await placeView(page, -2, 2, 0.2);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(0));
  await expectView(page, firstView, 'first document after switching back');
  await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(1));
  await expectView(page, secondView, 'second document after switching back');
});

test('after a reload the shown and the background document come back as they were', async ({ context }, testInfo) => {
  const { page } = await twoDocuments(context, testInfo);
  const firstView = await placeView(page, 6, 3, 0.4);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(1));
  const secondView = await placeView(page, -2, 2, 0.2);
  await expect.poll(async () => (await workspaceRecord(page))?.docs?.length).toBe(2);
  await page.reload();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2, { timeout: 30_000 });
  await expectView(page, secondView, 'shown document after the reload');
  await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(0));
  await expectView(page, firstView, 'background document after the reload');
});

test('a background document opened in a new window starts where it was, not on page 1', async ({ context }, testInfo) => {
  const { page } = await twoDocuments(context, testInfo);
  const firstView = await placeView(page, 6, 3, 0.4);
  await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(1));
  await placeView(page, -2, 2, 0.2);
  await expect.poll(async () => {
    const record = await workspaceRecord(page);
    return record?.docs?.length === 2 && record.activeDocId === record.docs[1].id;
  }).toBe(true);
  await page.waitForTimeout(500);
  const record = await workspaceRecord(page);
  await page.close();
  // The new window's start, as the desktop app's "Open in new window" leaves it (persistence/desktop-windows.js): a
  // workspace with only the moved document, written before this change with page 1 and the old window's zoom.
  const blank = await context.newPage();
  await blank.route('**/__keep-view-blank', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
  await blank.goto('/__keep-view-blank');
  await blank.evaluate(moved => new Promise<void>((resolve, reject) => {
    const open = indexedDB.open('oo-pdf-workbench', 1);
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const transaction = open.result.transaction('workspaces', 'readwrite');
      transaction.objectStore('workspaces').put({ ...moved, docs: [moved.docs[0]], activeDocId: moved.docs[0].id, activePage: 0 });
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(transaction.error);
    };
  }), record);
  await blank.close();
  const windowPage = await editor(context);
  await expect(windowPage.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expectView(windowPage, firstView, 'moved background document in its new window');
});

/** Where the page lies in the page area: its middle sideways from the area's middle, its upper edge, how much of the area's width it covers. */
async function lies(page: Page, index = 0) {
  await settled(page);
  await page.waitForTimeout(600);
  return page.evaluate(index => {
    const area = document.querySelector<HTMLElement>('.oo-pdf-viewport')!, rect = area.getBoundingClientRect();
    const box = document.querySelector<HTMLElement>(`.oo-pdf-sheet[data-page-index="${index}"]`)!.getBoundingClientRect();
    return { off: Math.abs(box.left + box.width / 2 - rect.left - area.clientWidth / 2), top: box.top - rect.top, bottom: box.bottom - rect.top, width: box.width,
      seen: (Math.min(box.right, rect.left + area.clientWidth) - Math.max(box.left, rect.left)) / area.clientWidth };
  }, index);
}
const push = (page: Page, x: number, y: number) => page.evaluate(([x, y]) => { document.querySelector('.oo-pdf-viewport')!.scrollBy(x, y); }, [x, y]);

test('the same file opened again comes back at its page, zoom and height, in the middle', async ({ context }, testInfo) => {
  const file = testInfo.outputPath('keep-view-again.pdf');
  await makePdf(file, 'AGAIN', 6, [612, 792]);
  const page = await editor(context);
  await uploadPdf(page, file);
  const view = await placeView(page, 4, 4, 0.3);
  await clickInDocumentMenu(page.getByRole('button', { name: 'Close keep-view-again.pdf' }));
  await expect(page.locator('.oo-pdf-empty')).toBeVisible();
  await uploadPdf(page, file);
  expect((await lies(page, 4)).off).toBeLessThan(2);
  await expectView(page, { ...view, scrollLeft: (await readView(page)).scrollLeft }, 'reopened file');
});

// Click test 2026-12-26: a copy, or the file just saved, opened far beside the middle, with a large empty area above it.
for (const [name, before, after] of [['the same window', 1440, 1440], ['a narrower window', 1440, 900], ['a wider window', 900, 1440]] as const) {
  test(`a file pushed aside and opened again lies as on the first visit: ${name}`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('pushed.pdf');
    await makePdf(file, 'PUSHED', 1, [595, 842]);
    const page = await editor(context);
    await page.setViewportSize({ width: before, height: 900 });
    await uploadPdf(page, file);
    const first = await lies(page);
    expect(first.off).toBeLessThan(2);
    await push(page, 260, -200);
    expect((await lies(page)).off, 'pushed aside').toBeGreaterThan(200);
    await page.setViewportSize({ width: after, height: 900 });
    await page.waitForTimeout(400);
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    const again = await lies(page);
    expect(again.off).toBeLessThan(2);
    expect(Math.abs(again.top - first.top)).toBeLessThan(3);
    // The document still open keeps the place it was pushed to.
    await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(0));
    if (before === after) expect((await lies(page)).off).toBeGreaterThan(200);
  });
}

// Click test 2026-12-27: a click on the page and End, and nothing but the background was in sight; Home the same.
for (const [name, pages, size, larger] of [['one page', 1, [595, 842], 0], ['25 pages', 25, [595, 842], 0], ['a large plan', 1, [2400, 1600], 0],
  ['zoomed in', 3, [595, 842], 3]] as const) {
  test(`End shows the end of the last page and Home the start of the first: ${name}`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('keys.pdf'), other = testInfo.outputPath('other.pdf');
    await makePdf(file, 'KEYS', pages, [...size]);
    await makePdf(other, 'OTHER', 1, [595, 842]);
    const page = await editor(context);
    await uploadPdf(page, file);
    await settled(page);
    const area = (await page.locator('.oo-pdf-viewport').boundingBox())!, pill = page.locator('.oo-pdf-page-pill input').first();
    await page.mouse.click(area.x + area.width * 0.55, area.y + 420);
    for (let step = 0; step < larger; step += 1) { await page.keyboard.press('Control+='); await page.waitForTimeout(60); }
    await page.waitForTimeout(larger ? 400 : 0); // the zoom comes to rest first, as in placeView
    await page.keyboard.press('Home');
    const start = await lies(page);
    expect(start.top, 'the start of the first page is in sight').toBeGreaterThan(0);
    expect(start.top).toBeLessThan(area.height / 3);
    const atEnd = async (when: string) => {
      const last = await lies(page, pages - 1);
      expect(last.bottom, when).toBeGreaterThan(area.height - 160);
      expect(last.bottom, when).toBeLessThan(area.height);
      await expect(pill, when).toHaveValue(String(pages));
      return last.bottom;
    };
    for (const [end, home] of [['End', 'Home'], ['Control+End', 'Control+Home']]) {
      await page.keyboard.press(end);
      await atEnd(end);
      await page.keyboard.press(home);
      expect(Math.abs((await lies(page)).top - start.top), home).toBeLessThan(3);
      await expect(pill).toHaveValue('1');
    }
    // In a field the keys are for its text.
    await pill.focus();
    const before = await readView(page);
    for (const key of ['End', 'Home']) await page.keyboard.press(key);
    expect(await readView(page)).toEqual(before);
    await page.keyboard.press('Escape'); // leaves the field: a click on the page does not
    await page.keyboard.press('End');
    const bottom = await atEnd('End again');
    await uploadPdf(page, other);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    await settled(page);
    await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(0));
    expect(Math.abs(await atEnd('after the other document') - bottom)).toBeLessThan(3);
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(3);
    await atEnd('opened again');
  });
}

// The same click test: Page Down twice on one page, and nothing but the background was in sight.
for (const [name, pages, larger] of [['one page', 1, 0], ['25 pages', 25, 0], ['zoomed in', 3, 3]] as const) {
  test(`Page Down stops at the end of the last page and Page Up at the start of the first: ${name}`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('paging.pdf');
    await makePdf(file, 'PAGING', pages, [595, 842]);
    const page = await editor(context);
    await uploadPdf(page, file);
    await settled(page);
    const area = (await page.locator('.oo-pdf-viewport').boundingBox())!;
    await page.mouse.click(area.x + area.width * 0.55, area.y + 420);
    for (let step = 0; step < larger; step += 1) { await page.keyboard.press('Control+='); await page.waitForTimeout(60); }
    await page.waitForTimeout(larger ? 400 : 0);
    const at = async () => { await page.waitForTimeout(500); return (await readView(page)).scrollTop; };
    const near = (value: number, wanted: number) => { expect(value).toBeGreaterThan(wanted - 2); expect(value).toBeLessThan(wanted + 2); };
    await page.keyboard.press('Home');
    const start = await at();
    await page.keyboard.press('End');
    const end = await at();
    await page.keyboard.press('Home');
    near(await at(), start);
    await page.keyboard.press('PageDown');
    const step = await at() - start;
    // As far as the browser itself went in this window (measured on 81318d510), or what is left of the pages.
    const BROWSER_STEP = 612;
    near(step, Math.min(end - start, BROWSER_STEP));
    // Without a pause between them, past the end.
    for (let more = 0; more < Math.min(4, pages + 1); more += 1) await page.keyboard.press('PageDown');
    // Half a pixel of rounding in each step.
    if (pages === 25) { expect(Math.abs(await at() - start - BROWSER_STEP * 5)).toBeLessThan(5); await push(page, 0, end - start - step * 5 - 300); await page.keyboard.press('PageDown'); }
    else for (let more = 0; more < 6; more += 1) await page.keyboard.press('PageDown');
    near(await at(), end);
    expect((await lies(page, pages - 1)).bottom).toBeLessThan(area.height);
    // Left further down with the wheel: the key does not jump back up.
    await push(page, 0, 200);
    near(await at(), end + 200);
    await page.keyboard.press('PageDown');
    near(await at(), end + 200);
    await page.keyboard.press('PageUp');
    near(await at(), Math.max(start, end + 200 - BROWSER_STEP));
    await page.keyboard.press('Home');
    await push(page, 0, 300);
    for (let more = 0; more < 3; more += 1) await page.keyboard.press('PageUp');
    near(await at(), start);
    expect((await lies(page)).top).toBeGreaterThan(0);
  });
}

// Click test 2026-12-27: turned down past the last page and opened again, nothing of the file was in sight.
for (const pages of [1, 3]) {
  test(`a file left below its last page shows a part of that page when it is opened again: ${pages} page${pages === 1 ? '' : 's'}`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('below.pdf');
    await makePdf(file, 'BELOW', pages, [595, 842]);
    const page = await editor(context);
    await uploadPdf(page, file);
    await settled(page);
    // In steps: the pages further down are laid out on the way.
    for (let step = 0; step < 12; step += 1) { await push(page, 0, 500); await page.waitForTimeout(80); }
    const left = await lies(page, pages - 1);
    expect(left.bottom, 'out of sight').toBeLessThan(0);
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    const again = await lies(page, pages - 1);
    const bar = await page.locator('.oo-pdf-topbar').first().evaluate(node => node.getBoundingClientRect().bottom - document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect().top);
    expect(again.bottom - bar, 'in sight below the top bar').toBeGreaterThan(100);
    expect(again.off).toBeLessThan(2);
    // The document still open keeps the place it was left at.
    await clickDocTab(page.locator('.oo-pdf-doc-tab').nth(0));
    expect((await lies(page, pages - 1)).bottom).toBeLessThan(0);
  });
}

// Click test 2026-12-27, second half: a reload keeps the place, but never shows only the background.
for (const [name, pages, x, y] of [['below the only page', 1, 0, 6000], ['below the last of three pages', 3, 0, 6000], ['beside the page', 1, 6000, 0]] as const) {
  test(`after a reload a part of the page is in sight, left ${name}`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('left-out-of-sight.pdf');
    await makePdf(file, 'LEFT', pages, [595, 842]);
    const page = await editor(context);
    await uploadPdf(page, file);
    await settled(page);
    for (let step = 0; step < 12; step += 1) { await push(page, x / 12, y / 12); await page.waitForTimeout(80); }
    const left = await lies(page, pages - 1);
    if (y) expect(left.bottom, 'out of sight').toBeLessThan(0);
    else expect(left.seen, 'out of sight').toBeLessThan(0);
    await expect.poll(async () => (await workspaceRecord(page))?.docs?.length).toBe(1);
    await page.reload();
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
    const again = await lies(page, pages - 1);
    const bar = await page.locator('.oo-pdf-topbar').first().evaluate(node => node.getBoundingClientRect().bottom - document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect().top);
    expect(again.bottom - bar, 'in sight below the top bar').toBeGreaterThan(100);
    expect(again.seen, 'in sight sideways').toBeGreaterThan(0.3);
  });
}

test('after a reload a page of which a strip was in sight lies exactly where it was', async ({ context }, testInfo) => {
  const file = testInfo.outputPath('strip.pdf');
  await makePdf(file, 'STRIP', 1, [595, 842]);
  const page = await editor(context);
  await uploadPdf(page, file);
  const bar = await page.locator('.oo-pdf-topbar').first().evaluate(node => node.getBoundingClientRect().bottom - document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect().top);
  await push(page, 90, (await lies(page)).bottom - bar - 40);
  const left = await lies(page);
  expect(left.bottom - bar, 'a strip in sight').toBeGreaterThan(20);
  expect(left.bottom - bar, 'a strip in sight').toBeLessThan(60);
  const view = await readView(page);
  await expect.poll(async () => (await workspaceRecord(page))?.docs?.length).toBe(1);
  await page.reload();
  await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(1, { timeout: 30_000 });
  await expectView(page, view, 'after the reload');
});

for (const aside of [-5000, 5000]) {
  test(`a page wider than the window fills it when it is opened again, pushed ${aside < 0 ? 'right' : 'left'} before`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('wide.pdf');
    await makePdf(file, 'WIDE', 1, [2400, 1600]);
    const page = await editor(context);
    await uploadPdf(page, file);
    await settled(page);
    await push(page, aside, 0);
    expect((await lies(page)).seen, 'pushed aside').toBeLessThan(0.7);
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    const again = await lies(page);
    expect(again.width).toBeGreaterThan(1440);
    expect(again.seen).toBeGreaterThan(0.998);
  });
}

test('a page that fitted the wide window and was pushed aside fills a phone window', async ({ context }, testInfo) => {
  const file = testInfo.outputPath('phone.pdf');
  await makePdf(file, 'PHONE', 1, [595, 842]);
  const page = await editor(context);
  await uploadPdf(page, file);
  await settled(page);
  await push(page, 260, -200);
  await page.waitForTimeout(400);
  await page.setViewportSize({ width: 390, height: 780 });
  await page.waitForTimeout(600);
  await uploadPdf(page, file);
  const again = await lies(page);
  if (again.width > 390) expect(again.seen).toBeGreaterThan(0.998); else expect(again.off).toBeLessThan(2);
});

/** Where the page lies in every frame from the opening on, equal neighbours once. */
const watchPage = (page: Page, index: number) => page.evaluate(index => {
  const seen: number[][] = (window as any).__lies = [], tabs = document.querySelectorAll('.oo-pdf-doc-tab').length;
  const look = () => {
    const box = document.querySelectorAll('.oo-pdf-doc-tab').length > tabs && document.querySelector(`.oo-pdf-sheet[data-page-index="${index}"]`)?.getBoundingClientRect();
    if (box) { const now = [Math.round(box.left), Math.round(box.top)], last = seen[seen.length - 1]; if (!last || last.some((value, i) => Math.abs(value - now[i]) > 1)) seen.push(now); }
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}, index);

for (const [name, index] of [['a wide plan after an upright page', 1], ['the upright page before a wide plan', 0], ['a turned page', 0]] as const) {
  test(`opened again without a jump to and fro: ${name}`, async ({ context }, testInfo) => {
    const file = testInfo.outputPath('mixed.pdf'), pdf = await PDFDocument.create();
    pdf.addPage([595, 842]);
    if (name === 'a turned page') pdf.getPage(0).setRotation(degrees(90)); else pdf.addPage([2400, 1600]);
    writeFileSync(file, await pdf.save());
    const page = await editor(context);
    await uploadPdf(page, file);
    await settled(page);
    if (index) await page.locator('.oo-pdf-sheet').nth(index).evaluate(sheet => {
      const area = document.querySelector('.oo-pdf-viewport')!;
      area.scrollTop += sheet.getBoundingClientRect().top - area.getBoundingClientRect().top + 300;
    });
    await push(page, 260, index ? 0 : -200);
    const pushed = await lies(page, index);
    await watchPage(page, index);
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-doc-tab')).toHaveCount(2);
    const again = await lies(page, index);
    if (again.width > 1440) expect(again.seen).toBeGreaterThan(0.998); else expect(again.off).toBeLessThan(2);
    if (index) expect(Math.abs(again.top - pushed.top)).toBeLessThan(3);
    // From the first place shown it goes to its place once and stays there.
    const places = await page.evaluate(() => (window as any).__lies as number[][]);
    testInfo.annotations.push({ type: 'places', description: JSON.stringify(places) });
    expect(places.length, JSON.stringify(places)).toBeLessThanOrEqual(2);
  });
}

test('a match in sight does not push the page sideways', async ({ context }, testInfo) => {
  const file = testInfo.outputPath('find.pdf');
  await makePdf(file, 'FIND', 3, [595, 842]);
  const page = await editor(context);
  await uploadPdf(page, file);
  expect((await lies(page)).off).toBeLessThan(2);
  await page.keyboard.press('Control+f');
  await page.keyboard.type('page 2 row 9');
  await expect(page.locator('[data-search-hit-id]').first()).toBeInViewport({ timeout: 10_000 });
  expect((await lies(page, 1)).off).toBeLessThan(2);
});
