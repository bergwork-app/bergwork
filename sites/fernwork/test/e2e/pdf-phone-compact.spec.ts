// Mobile concept groups A, C, E (interne Notiz phone-compact-layout): a phone held sideways (866×308) got the
// desktop islands and fernwork.net's app bar, the page kept 8–27 % of the screen (F02, F21, F22); turning the phone left
// only checkerboard in view (F03); writing showed the full selection card over the keyboard without a Done (F25, F26).
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { selectPdfTool } from './util';

test.use({ isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
test.setTimeout(120_000);

async function textPdf(path: string) {
  const pdf = await PDFDocument.create();
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let p = 1; p <= 3; p += 1) {
    const page = pdf.addPage([595, 842]);
    page.drawText(`Kapitel ${p}`, { x: 50, y: 780, size: 22, font });
    let y = 740;
    for (let i = 0; i < 36; i += 1) { page.drawText(`Zeile ${i + 1} auf Seite ${p}`, { x: 50, y, size: 12, font }); y -= 18; }
  }
  writeFileSync(path, await pdf.save());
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
  await expect(page.locator('.oo-pdf-page-surface').first()).toBeVisible();
}

// Share of the window where the page is on top (a 6 px grid, like the Android walk). It costs thousands of hit tests:
// poll it with pauses, or the page's own zoom never gets the time to settle.
const pageShare = (page: Page) => page.evaluate(() => {
  let hits = 0, all = 0;
  for (let y = 0; y < innerHeight; y += 6) for (let x = 0; x < innerWidth; x += 6) {
    all += 1;
    if (document.elementFromPoint(x, y)?.closest('.oo-pdf-page-surface')) hits += 1;
  }
  return hits / all;
});

test('a phone held sideways edits in the compact layout, and the site\'s app bar folds while a PDF is open', async ({ page }, info) => {
  await page.setViewportSize({ width: 866, height: 308 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await page.addInitScript(() => { try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await page.goto('/tools/pdf-tools#document');
  // Without a document the app bar stays (it is the site's navigation).
  await expect(page.locator('.fw-appbar')).toBeVisible();
  await open(page, file);
  await expect(page.locator('.oo-pdf-shell')).toHaveClass(/is-phone-layout/);
  await expect(page.locator('.fw-appbar')).toBeHidden();
  expect(await pageShare(page), 'page share sideways').toBeGreaterThan(0.45);
  // The site's menu is in the editor's "…".
  await page.getByRole('button', { name: 'More document actions', exact: true }).tap();
  await page.getByRole('button', { name: 'Fernwork menu', exact: true }).tap();
  await expect(page.locator('.fw-appbar')).toBeVisible();
});

test('turning the phone keeps the page in view and back', async ({ page }, info) => {
  await page.setViewportSize({ width: 412, height: 786 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  const viewport = page.locator('.oo-pdf-viewport');
  // Somewhere on page 2.
  await viewport.evaluate(node => { node.scrollTop = node.scrollHeight * 0.45; });
  const centreLine = () => page.evaluate(() => {
    const view = document.querySelector('.oo-pdf-viewport')!.getBoundingClientRect();
    const x = view.left + view.width / 2, y = view.top + view.height * 0.45;
    // The page nearest to the middle of the view (the middle may fall into the gap between two pages).
    let best = -1, distance = Infinity;
    for (const node of document.querySelectorAll('.oo-pdf-sheet')) {
      const r = node.getBoundingClientRect();
      if (r.right < view.left || r.left > view.right) continue;
      const d = y < r.top ? r.top - y : y > r.bottom ? y - r.bottom : 0;
      if (d < distance) { distance = d; best = Number(node.getAttribute('data-page-index')); }
    }
    return distance < view.height / 4 ? best : -1;
  });
  await expect.poll(centreLine).toBeGreaterThanOrEqual(0);
  const before = await centreLine();
  await page.setViewportSize({ width: 866, height: 308 });
  await expect.poll(centreLine, { timeout: 10_000 }).toBe(before);
  await expect.poll(() => pageShare(page), { message: 'page share after turning', timeout: 15_000, intervals: [1_000] }).toBeGreaterThan(0.4);
  await page.setViewportSize({ width: 412, height: 786 });
  await expect.poll(centreLine, { timeout: 10_000 }).toBe(before);
  await expect.poll(() => pageShare(page), { message: 'page share after turning back', timeout: 15_000, intervals: [1_000] }).toBeGreaterThan(0.4);
});

// phone-turn-back-loses-page: sideways → upright → sideways again showed only checkerboard on the device. The refit to
// the new width took the geometry the last scroll had cached for the other orientation.
test('turning the phone sideways, upright and sideways again keeps the page in view', async ({ page }, info) => {
  await page.setViewportSize({ width: 866, height: 308 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  const viewport = page.locator('.oo-pdf-viewport');
  // A scroll caches the geometry the zoom reuses (the bug needed one in each orientation).
  await viewport.evaluate(node => { node.scrollTop += 240; });
  await expect.poll(() => pageShare(page), { timeout: 15_000, intervals: [1_000] }).toBeGreaterThan(0.4);
  await page.setViewportSize({ width: 412, height: 786 });
  await expect.poll(() => pageShare(page), { message: 'upright', timeout: 15_000, intervals: [1_000] }).toBeGreaterThan(0.4);
  await viewport.evaluate(node => { node.scrollTop += 120; });
  await page.setViewportSize({ width: 866, height: 308 });
  await expect.poll(() => pageShare(page), { message: 'sideways again', timeout: 15_000, intervals: [1_000] }).toBeGreaterThan(0.4);
  // The page sits in the middle of the width, not pushed aside.
  const sheet = (await page.locator('.oo-pdf-sheet').first().boundingBox())!;
  expect(Math.abs(sheet.x + sheet.width / 2 - 433), 'page centred').toBeLessThan(40);
});

// phone-turn-sometimes-keeps-old-zoom: a change of the document that lands after the page area has its new size and before
// the browser reports the resize (the page being read right after it opened) made the editor forget that the page was
// fitted: it kept the old zoom, at the left edge. Both happen in one task here, so the order is always this one.
for (const [name, changes] of [['the document changes at that moment', true], ['nothing else happens', false]] as const) {
  test(`a page area that grows fits the page again: ${name}`, async ({ page }, info) => {
    await page.setViewportSize({ width: 700, height: 786 });
    const file = info.outputPath('repaired.pdf');
    await textPdf(file);
    // Cut before its cross-reference table: the editor repairs it and says so. Dismissing that changes the document.
    const bytes = await (await PDFDocument.load(readFileSync(file))).save({ useObjectStreams: false });
    writeFileSync(file, Buffer.from(bytes).subarray(0, Buffer.from(bytes).lastIndexOf('xref\n0 ')));
    await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
      const style = document.createElement('style');
      style.id = 'upright';
      style.textContent = '.oo-pdf-viewport { max-width: 412px !important; max-height: 420px !important; }';
      document.head.append(style);
    }));
    await open(page, file);
    const dismiss = page.locator('.oo-pdf-session-notice').getByRole('button', { name: 'Dismiss', exact: true });
    await expect(dismiss).toBeVisible();
    const sheet = page.locator('.oo-pdf-sheet').first();
    const width = async () => (await sheet.boundingBox())!.width;
    await expect.poll(width, { message: 'fitted to the narrow page area' }).toBeLessThan(412);
    expect(await width()).toBeGreaterThan(330);
    const area = await page.evaluate(change => {
      document.getElementById('upright')!.remove();
      const now = document.querySelector('.oo-pdf-viewport')!.clientWidth;
      if (change) (document.querySelector('.oo-pdf-session-notice button') as HTMLButtonElement).click();
      return now;
    }, changes);
    expect(area, 'the page area has its new width').toBeGreaterThan(650);
    if (changes) await expect(dismiss).toHaveCount(0);
    await expect.poll(width, { message: 'fitted to the new width', timeout: 15_000 }).toBeGreaterThan(area * 0.85);
    const box = (await sheet.boundingBox())!;
    expect(Math.abs(box.x + box.width / 2 - 350), 'in the middle').toBeLessThan(20);
  });
}

// phone-turn-sometimes-keeps-old-zoom: a real phone turns in steps (Android 16, measured frame by frame): the new width at once,
// up to 2.6 s later the new height and the margins around the pages, 0.2 s after that the new size of the pages.
// setViewportSize does it all at once, so the page kept the upright zoom, and slid aside, only on the device.
for (const state of ['nothing chosen', 'a shape chosen', 'zoomed by hand'] as const) {
  test(`a phone that turns in steps, width first: ${state}`, async ({ page }, info) => {
    let now = { width: 412, height: 786 };
    const upright = now, sideways = { width: 866, height: 308 };
    await page.setViewportSize(now);
    const file = info.outputPath('text.pdf');
    await textPdf(file);
    await open(page, file);
    const sheet = page.locator('.oo-pdf-sheet').first();
    const width = async () => (await sheet.boundingBox())!.width;
    await expect.poll(width, { message: 'fitted upright' }).toBeGreaterThan(330);
    const touch = await page.context().newCDPSession(page);
    const send = (type: string, touchPoints: { x: number, y: number }[]) => touch.send('Input.dispatchTouchEvent', { type: type as 'touchStart', touchPoints });
    if (state === 'a shape chosen') {
      await selectPdfTool(page, 'Rect');
      const box = (await sheet.boundingBox())!;
      const at = (x: number, y: number) => [{ x: box.x + x * box.width / 595, y: box.y + y * box.width / 595 }];
      await send('touchStart', at(60, 150));
      for (let i = 1; i <= 8; i += 1) await send('touchMove', at(60 + 20 * i, 150 + 5 * i));
      await send('touchEnd', []);
      await expect(page.locator('.oo-pdf-sheet .is-selected').first()).toBeVisible();
    }
    if (state === 'zoomed by hand') {
      const middle = { x: 206, y: 380 };
      const fingers = (d: number) => [{ x: middle.x - d, y: middle.y }, { x: middle.x + d, y: middle.y }];
      await send('touchStart', fingers(40));
      for (let d = 45; d <= 80; d += 5) await send('touchMove', fingers(d));
      // The pages take their new size a moment after the zoom has landed, as on the device.
      const size = await sheet.evaluate(node => [(node as HTMLElement).offsetWidth, (node as HTMLElement).offsetHeight]);
      const hold = await page.addStyleTag({ content: `.oo-pdf-sheet { width: ${size[0]}px !important; height: ${size[1]}px !important; }` });
      await send('touchEnd', []);
      await page.waitForTimeout(700);
      await hold.evaluate(node => (node as HTMLStyleElement).remove());
      await expect.poll(width, { message: 'zoomed in' }).toBeGreaterThan(450);
    }
    await page.waitForTimeout(800);
    const start = await width();
    // Where the page lies: its margins beside it, the empty canvas above it, and whether the same place is in sight.
    const lies = () => page.evaluate(() => {
      const view = document.querySelector('.oo-pdf-viewport')!;
      const area = view.getBoundingClientRect(), box = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
      const chosen = document.querySelector('.oo-pdf-sheet .is-selected')?.getBoundingClientRect();
      return { left: box.left - area.left, right: area.left + view.clientWidth - box.right, above: box.top - area.top,
        middle: (area.top + area.height * 0.45 - box.top) / box.height,
        // Between the bars, not under them.
        chosen: !chosen || (chosen.left >= area.left && chosen.right <= area.right && [...document.querySelectorAll('.oo-pdf-topbar, .oo-pdf-toolbar, .oo-pdf-phone-card')]
          .map(bar => bar.getBoundingClientRect()).filter(bar => bar.height > 0).every(bar => chosen.bottom <= bar.top || chosen.top >= bar.bottom)) };
    });
    const before = await lies();
    for (const [name, next] of [['sideways', sideways], ['upright', upright], ['sideways again', sideways], ['upright again', upright]] as const) {
      const old = await page.evaluate(() => {
        const box = (document.querySelector('.oo-pdf-sheet') as HTMLElement);
        return { width: box.offsetWidth, height: box.offsetHeight };
      });
      const hold = (content: string) => page.addStyleTag({ content });
      const margins = await hold(`.oo-pdf-page-stack { margin: ${now.height}px ${now.width}px !important; }`);
      const pages = await hold(`.oo-pdf-sheet { width: ${old.width}px !important; height: ${old.height}px !important; }`);
      const release = (style: typeof margins) => style.evaluate(node => (node as HTMLStyleElement).remove());
      await page.setViewportSize({ width: next.width, height: now.height });
      await page.waitForTimeout(2_600);
      await page.setViewportSize(next);
      await release(margins);
      await page.waitForTimeout(200);
      await release(pages);
      now = next;
      if (state === 'zoomed by hand') {
        await page.waitForTimeout(800);
        expect(Math.abs(await width() - start), `${name}: the zoom stays`).toBeLessThan(4);
        expect(Math.abs((await lies()).middle - before.middle), `${name}: the same place`).toBeLessThan(0.12);
        await expect.poll(() => pageShare(page), { message: `${name}: page in view`, timeout: 15_000, intervals: [1_000] }).toBeGreaterThan(0.4);
        continue;
      }
      await expect.poll(width, { message: `${name}: fitted`, timeout: 10_000 }).toBeGreaterThan(next.width * 0.8);
      await page.waitForTimeout(800);
      const place = await lies();
      expect(place.left, `${name}: left edge in view`).toBeGreaterThanOrEqual(0);
      expect(place.right, `${name}: right edge in view`).toBeGreaterThanOrEqual(0);
      expect(Math.abs(place.left - place.right), `${name}: in the middle`).toBeLessThan(6);
      expect(place.above, `${name}: no empty canvas above the page`).toBeLessThan(before.above + 40);
      expect(place.chosen, `${name}: the chosen shape is in sight`).toBe(true);
      if (state === 'nothing chosen') expect(Math.abs(place.middle - before.middle), `${name}: the same place`).toBeLessThan(0.12);
      await expect.poll(() => pageShare(page), { message: `${name}: page in view`, timeout: 15_000, intervals: [1_000] })
        .toBeGreaterThan(state === 'a shape chosen' ? 0.2 : 0.4);
    }
  });
}

// phone-turn-sometimes-keeps-old-zoom, "Opening": on the device the margins around the pages (100vh 100vw) took their size only
// after the first centring; the page stood at the left edge, or 250 px too low.
test('a page opened on a phone stays in the middle when the margins around it follow late', async ({ page }, info) => {
  await page.setViewportSize({ width: 412, height: 786 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await page.addInitScript(() => document.addEventListener('DOMContentLoaded', () => {
    const style = document.createElement('style');
    style.id = 'late';
    style.textContent = '.oo-pdf-page-stack { margin: 535px 380px !important; }';
    document.head.append(style);
  }));
  await open(page, file);
  const place = () => page.evaluate(() => {
    const view = document.querySelector('.oo-pdf-viewport')!;
    const area = view.getBoundingClientRect(), box = document.querySelector('.oo-pdf-sheet')!.getBoundingClientRect();
    return { aside: Math.round(box.left - area.left - (area.left + view.clientWidth - box.right)), above: Math.round(box.top - area.top) };
  });
  await expect.poll(async () => Math.abs((await place()).aside), { message: 'in the middle at first' }).toBeLessThan(6);
  const before = await place();
  await page.evaluate(() => document.getElementById('late')!.remove());
  await page.waitForTimeout(300);
  const after = await place();
  expect(Math.abs(after.aside), 'still in the middle').toBeLessThan(6);
  expect(Math.abs(after.above - before.above), 'still at its height').toBeLessThan(6);
  // The user's own scroll stays: no frame puts the page back.
  await page.locator('.oo-pdf-viewport').dispatchEvent('pointerdown');
  await page.locator('.oo-pdf-viewport').evaluate(node => { node.scrollLeft += 60; });
  await page.waitForTimeout(300);
  expect(Math.abs(Math.abs((await place()).aside) - 120), 'pushed aside by the user').toBeLessThan(6);
});

// phone-compact-rest (concept sketch "quer"): on the small phone sideways the selection card sat above the dock and the
// page kept 13–18 % of the screen. The one-row card takes the dock's place; its ✕ ends the selection and brings the
// dock back.
test('a small phone held sideways shows the selection card in place of the dock', async ({ page }, info) => {
  await page.setViewportSize({ width: 606, height: 256 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  const dock = page.getByRole('toolbar', { name: 'PDF canvas tools' });
  await dock.getByRole('button', { name: 'Edit PDF', exact: true }).tap();
  const line = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox[data-source-text^="Zeile 3 "]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await line.scrollIntoViewIfNeeded();
  const box = (await line.boundingBox())!;
  await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
  const card = page.locator('.oo-pdf-phone-card');
  await expect(card).toHaveClass(/is-one-row/);
  await expect(dock).toBeHidden();
  // The card sits where the dock was, and the chosen line stays above it.
  await expect.poll(async () => Math.round(256 - (await card.boundingBox())!.y - (await card.boundingBox())!.height), { timeout: 5_000 })
    .toBeLessThan(16);
  await expect.poll(async () => {
    const [cardBox, lineBox] = [await card.boundingBox(), await line.boundingBox()];
    return lineBox!.y > 0 && lineBox!.y + lineBox!.height <= cardBox!.y;
  }, { message: 'line above the card', timeout: 5_000 }).toBe(true);
  expect(await pageShare(page), 'page share with the card').toBeGreaterThan(0.45);
  await card.getByRole('button', { name: 'Deselect', exact: true }).tap();
  await expect(card).toHaveCount(0);
  await expect(dock).toBeVisible();
});

test('writing shows one typing bar with Done, and Done ends the edit', async ({ page }, info) => {
  await page.setViewportSize({ width: 412, height: 786 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await page.getByRole('toolbar', { name: 'PDF canvas tools' }).getByRole('button', { name: 'Edit PDF', exact: true }).tap();
  const line = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox[data-source-text^="Kapitel 1"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  const box = (await line.boundingBox())!;
  await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
  await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
  const field = page.locator('.oo-pdf-textbox textarea');
  if (!await field.isVisible()) await line.dblclick();
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type(' neu');
  const card = page.locator('.oo-pdf-phone-card');
  await expect(card).toHaveClass(/is-typing/);
  const done = card.getByRole('button', { name: 'Done', exact: true });
  await expect(done).toBeVisible();
  // One row: the card is no taller than a bar.
  expect((await card.boundingBox())!.height).toBeLessThan(80);
  await done.tap();
  await expect(field).toHaveCount(0, { timeout: 15_000 });
  await expect(page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});

test('a new text placed with the Text tool shows the typing bar with Done while it is written', async ({ page }, info) => {
  await page.setViewportSize({ width: 412, height: 786 });
  const file = info.outputPath('text.pdf');
  await textPdf(file);
  await open(page, file);
  await selectPdfTool(page, 'Text');
  const sheet = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!;
  await page.touchscreen.tap(sheet.x + sheet.width * 0.5, sheet.y + sheet.height * 0.6);
  const field = page.locator('.oo-pdf-object textarea, .oo-pdf-textbox textarea').first();
  await expect(field).toBeFocused({ timeout: 15_000 });
  await page.keyboard.type('Neuer Absatz');
  const done = page.locator('.oo-pdf-phone-card.is-typing').getByRole('button', { name: 'Done', exact: true });
  await expect(done).toBeVisible();
  await done.tap();
  await expect(field).toHaveCount(0, { timeout: 15_000 });
});

// phone-done-loses-view: after writing, Done zoomed back around the line where the typing had put it (the top of a
// 41 px window); with the bars back the page lay below them (0.2–8.6 % page on the device). Done brings back the
// view from before the writing.
for (const size of [{ name: 'small sideways', width: 606, height: 256, keyboard: 41 },
  { name: 'sideways', width: 866, height: 308, keyboard: 71 }]) {
  test(`Done after writing on a phone (${size.name}) brings back the view from before`, async ({ page }, info) => {
    await page.setViewportSize({ width: size.width, height: size.height });
    const file = info.outputPath('text.pdf');
    await textPdf(file);
    await open(page, file);
    const dock = page.getByRole('toolbar', { name: 'PDF canvas tools' });
    await dock.getByRole('button', { name: 'Edit PDF', exact: true }).tap();
    const line = page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox[data-source-text^="Kapitel 1"]').first();
    await expect(line).toBeVisible({ timeout: 30_000 });
    await line.scrollIntoViewIfNeeded();
    let box = (await line.boundingBox())!;
    await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
    await expect(page.locator('.oo-pdf-phone-card')).toBeVisible();
    await page.waitForTimeout(800);
    const zoomBefore = await page.locator('.oo-pdf-viewport').evaluate(node => getComputedStyle(node).getPropertyValue('--pdf-zoom') || '');
    const before = await pageShare(page);
    box = (await line.boundingBox())!;
    await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
    await page.touchscreen.tap(box.x + 10, box.y + box.height / 2);
    const field = page.locator('.oo-pdf-textbox textarea');
    if (!await field.isVisible()) await line.dblclick();
    await expect(field).toBeFocused({ timeout: 15_000 });
    await page.setViewportSize({ width: size.width, height: size.keyboard });
    await page.keyboard.press('End');
    await page.keyboard.type(' neu');
    await page.waitForTimeout(1_000);
    await page.setViewportSize({ width: size.width, height: size.height });
    await page.waitForTimeout(500);
    await page.locator('.oo-pdf-phone-card.is-typing').getByRole('button', { name: 'Done', exact: true }).tap();
    await expect(field).toHaveCount(0, { timeout: 15_000 });
    await expect(page.locator('.oo-pdf-shell')).not.toHaveClass(/is-live-committing/, { timeout: 30_000 });
    await page.waitForTimeout(1_500);
    const after = await pageShare(page);
    info.annotations.push({ type: 'page share', description: `before ${before.toFixed(3)}, after Done ${after.toFixed(3)} (zoom before ${zoomBefore})` });
    expect(after, `page share after Done (before writing ${before.toFixed(3)})`).toBeGreaterThanOrEqual(before - 0.05);
    // The line just written is in view.
    const written = (await page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-textbox').first().boundingBox())!;
    expect(written.y + written.height > 0 && written.y < size.height, 'the written line in view').toBe(true);
  });
}
