import { test, expect, type Page, type TestInfo } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { PDFDocument, rgb } from 'pdf-lib';
import { openPdfTools, uploadPdf } from './util';

// Re-check 3e (Leitstand, 14.12.): under keyboard focus a check box or radio button showed the browser's own black ✓ / ●
// on the field tint instead of the PDF's mark (red cross, star, red dot). Counted: pixels inside the box that differ
// from the picture before the focus, 4 px inside its edge (the 2 px focus ring covers the PDF's border; a radio
// button's ring is round, so there only the inscribed disc counts).

const PAGE = { width: 320, height: 240 };
const BOXES = {
  cross: { x: 40, y: 150, w: 24, h: 24 },
  dotA: { x: 40, y: 100, w: 22, h: 22 },
  dotB: { x: 90, y: 100, w: 22, h: 22 },
} as const;
type Box = keyof typeof BOXES;

async function togglePdf() {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE.width, PAGE.height]);
  const form = pdf.getForm();
  form.createTextField('before').addToPage(page, { x: 40, y: 195, width: 160, height: 22 });
  const look = { textColor: rgb(0.85, 0, 0), backgroundColor: rgb(1, 1, 0.6), borderColor: rgb(0, 0, 0.7), borderWidth: 1 };
  const cross = form.createCheckBox('cross');
  cross.addToPage(page, { x: BOXES.cross.x, y: BOXES.cross.y, width: BOXES.cross.w, height: BOXES.cross.h, ...look });
  cross.check();
  const pick = form.createRadioGroup('pick');
  pick.addOptionToPage('A', page, { x: BOXES.dotA.x, y: BOXES.dotA.y, width: BOXES.dotA.w, height: BOXES.dotA.h, ...look });
  pick.addOptionToPage('B', page, { x: BOXES.dotB.x, y: BOXES.dotB.y, width: BOXES.dotB.w, height: BOXES.dotB.h, ...look });
  pick.select('A');
  return pdf.save();
}

async function settled(page: Page) {
  let last = '';
  let stableSince = Date.now();
  await expect.poll(async () => {
    const state = await page.evaluate(() => {
      const element = document.querySelector('.oo-pdf-sheet .oo-pdf-page-surface') as HTMLElement | null;
      return { shown: element?.dataset.shownRevision ?? null, revision: Number((window as any).__fernworkPdfSession?.revision ?? -1) };
    });
    const key = JSON.stringify(state);
    if (key !== last) { last = key; stableSince = Date.now(); }
    return state.shown !== null && Number(state.shown) >= state.revision && Date.now() - stableSince > 800;
  }, { timeout: 30_000, intervals: [100] }).toBe(true);
}

async function clipOf(page: Page, name: Box) {
  const sheet = (await page.locator('.oo-pdf-sheet .oo-pdf-page-surface').first().boundingBox())!;
  const zoom = sheet.width / PAGE.width;
  const box = BOXES[name];
  return { x: sheet.x + box.x * zoom, y: sheet.y + (PAGE.height - box.y - box.h) * zoom, width: box.w * zoom, height: box.h * zoom };
}

// Pixels differing by more than 64 in a channel, 4 px inside the box edge (inside the disc for a radio button).
async function differing(page: Page, a: Buffer, b: Buffer, round = false) {
  return page.evaluate(async ([a64, b64, disc]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [first, second] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(first.width, first.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, first.width, first.height).data;
    };
    const [pa, pb] = [read(first), read(second)];
    let count = 0;
    const inset = 4;
    const radius = Math.min(first.width, first.height) / 2 - inset;
    for (let y = inset; y < first.height - inset; y += 1) for (let x = inset; x < first.width - inset; x += 1) {
      if (disc && (x + 0.5 - first.width / 2) ** 2 + (y + 0.5 - first.height / 2) ** 2 > radius ** 2) continue;
      const i = (y * first.width + x) * 4;
      if (Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2])) > 64) count += 1;
    }
    return count;
  }, [a.toString('base64'), b.toString('base64'), round] as const);
}

async function openToggles(page: Page, info: TestInfo, percent: number) {
  await page.addInitScript(() => { try { localStorage.clear(); sessionStorage.clear(); localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {} });
  await page.setViewportSize({ width: 1280, height: 1000 });
  const file = info.outputPath('toggles.pdf');
  writeFileSync(file, await togglePdf());
  await openPdfTools(page, 'document');
  await uploadPdf(page, file);
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 30_000 });
  await page.locator('.oo-pdf-zoom-level').first().click();
  await page.getByRole('button', { name: `Set zoom to ${percent}%`, exact: true }).click();
  await page.keyboard.press('Escape').catch(() => {});
  await expect(page.locator('.oo-pdf-zoom-level').first()).toHaveText(`${percent}%`);
  await expect(page.locator('.oo-pdf-form-layer .oo-pdf-form-toggle.is-drawn')).toHaveCount(3, { timeout: 30_000 });
  // All three boxes lie within 80 pt: centred on the check box they are on screen at 200 % too.
  await page.locator('.oo-pdf-form-layer [data-field-name="cross"]').evaluate(node => node.scrollIntoView({ block: 'center', inline: 'center' }));
  await page.mouse.move(8, 900);
  await settled(page);
}

for (const percent of [100, 200]) {
  test(`keyboard focus keeps the PDF's own check box and radio mark (${percent} %)`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await openToggles(page, info, percent);
    const before: Record<string, Buffer> = {};
    for (const name of Object.keys(BOXES) as Box[]) before[name] = await page.screenshot({ clip: await clipOf(page, name) });
    const counts: Record<string, number> = {};

    await page.locator('.oo-pdf-form-layer input[data-field-name="before"]').focus();
    await page.keyboard.press('Tab');
    const cross = page.locator('.oo-pdf-form-layer [role="checkbox"][data-field-name="cross"]');
    await expect(cross).toBeFocused();
    await expect(cross).toHaveAttribute('aria-checked', 'true');
    await page.waitForTimeout(300);
    let shot = await page.screenshot({ clip: await clipOf(page, 'cross') });
    writeFileSync(info.outputPath('cross-focused.png'), shot);
    counts.crossFocused = await differing(page, before.cross, shot);

    await page.keyboard.press('Tab');
    const radios = page.locator('.oo-pdf-form-layer [role="radio"][data-field-name="pick"]');
    await expect(radios.nth(0)).toBeFocused();
    await expect(radios.nth(0)).toHaveAttribute('aria-checked', 'true');
    await page.waitForTimeout(300);
    shot = await page.screenshot({ clip: await clipOf(page, 'dotA') });
    writeFileSync(info.outputPath('dotA-focused.png'), shot);
    counts.dotAFocused = await differing(page, before.dotA, shot, true);

    await page.keyboard.press('Tab');
    await expect(radios.nth(1)).toBeFocused();
    await page.waitForTimeout(300);
    shot = await page.screenshot({ clip: await clipOf(page, 'dotB') });
    counts.dotBFocused = await differing(page, before.dotB, shot, true);
    info.annotations.push({ type: 'focus-differences', description: JSON.stringify(counts) });
    expect(counts).toEqual({ crossFocused: 0, dotAFocused: 0, dotBFocused: 0 });

    // Space on the focused check box: the PDF's picture follows (the mark goes), still without the browser's glyph.
    await page.keyboard.press('Shift+Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(cross).toBeFocused();
    await page.keyboard.press('Space');
    await expect(cross).toHaveAttribute('aria-checked', 'false');
    await settled(page);
    await expect.poll(async () => differing(page, before.cross, await page.screenshot({ clip: await clipOf(page, 'cross') })),
      { timeout: 10_000 }).toBeGreaterThan(10);
    const unchecked = await page.screenshot({ clip: await clipOf(page, 'cross') });
    await page.locator('.oo-pdf-form-layer input[data-field-name="before"]').focus();
    await expect(cross).not.toBeFocused();
    await page.mouse.move(8, 900);
    await page.waitForTimeout(400);
    expect(await differing(page, unchecked, await page.screenshot({ clip: await clipOf(page, 'cross') }))).toBe(0);
  });
}
