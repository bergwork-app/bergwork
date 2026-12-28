// No key waits for a font. Letters the line's font has show at once; a missing one shows in a face of the same kind until its
// own has loaded, then in that. On a slow line the editor loaded five fallback fonts one after the other (Arabic, Hebrew …) and
// then the one the line needs, and every key waited for all of them: the old text stood there for four to seven seconds
// (the user's file, 2026-12-23).
import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { openPdfTools, uploadPdf } from './util';

// A subset of Source Serif with the letters of "Beratung für Bau" and no others.
const FIXTURE = fileURLToPath(new URL('../fixtures/text-edit/no-space-glyph.pdf', import.meta.url));
const FONT_MS = 1_500;

test('every key shows at once, a missing letter in a stand-in until its own face has loaded', async ({ page }) => {
  test.setTimeout(120_000);
  await openPdfTools(page, 'document');
  await uploadPdf(page, FIXTURE);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Beratung"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  // No font arrives before the letters are on screen: what waits for one never shows. No time is measured.
  let release = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  let asked = 0;
  await page.route(/\/fallback-fonts\//u, async route => {
    asked += 1;
    await released;
    await route.continue();
  });
  await line.dblclick();
  const editor = page.locator('textarea[data-text-edit-renderer="pdfium"]');
  await expect(editor).toBeFocused({ timeout: 15_000 });
  /** The pictures of a text that reached the screen: true for one with a stand-in. */
  const pictures = (text: string) => page.evaluate(wanted => ((window as any).__fernworkTextEditPreviewLog || [])
    .filter((entry: any) => entry.supported && entry.paintedAt && entry.text === wanted).map((entry: any) => !!entry.standIn), text);
  await page.keyboard.press('End');
  let text = await editor.inputValue();
  for (const [letter, standIn] of [['t', false], ['u', false], ['n', false], ['g', false], ['Ü', true]] as const) {
    await page.keyboard.type(letter);
    text += letter;
    await expect.poll(() => pictures(text), { timeout: 15_000, message: `"${text}" shows while every font is held back` }).toEqual([standIn]);
  }
  expect(asked, 'the face for the missing letter was asked for').toBeGreaterThan(0);
  // The stand-in is only a moment: the same text is drawn again with the face the commit writes.
  release();
  await expect.poll(() => pictures(text), { timeout: 30_000 }).toEqual([true, false]);
});

// A machine too slow for PDFium's picture gets the browser's. While its commit waited for a face and the line was no longer
// selected, the cover over the old letters lay on top of the new ones: only scraps of the line were left.
test('the browser-drawn line stays readable when it is let go while its face still loads', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/tools/pdf-tools?textEditRenderer=dom#document');
  await uploadPdf(page, FIXTURE);
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  const line = page.locator('.oo-pdf-textbox[data-source-text^="Beratung"]').first();
  await expect(line).toBeVisible({ timeout: 30_000 });
  await page.route(/\/fallback-fonts\//u, async route => {
    await new Promise(resolve => setTimeout(resolve, FONT_MS));
    await route.continue();
  });
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 15_000 });
  await page.keyboard.press('End');
  await page.keyboard.type('Ü');
  await page.evaluate(() => {
    const w = window as any;
    w.__layers = [];
    const look = () => {
      const cover = document.querySelector<HTMLElement>('.oo-pdf-text-cover');
      const box = document.querySelector<HTMLElement>(`.oo-pdf-textbox[data-source-id="${CSS.escape(cover?.dataset.sourceId || '')}"]`);
      if (cover && box) w.__layers.push([Number(getComputedStyle(cover).zIndex), Number(getComputedStyle(box).zIndex), box.classList.contains('is-selected')]);
      requestAnimationFrame(look);
    };
    look();
  });
  await page.keyboard.press('Control+Enter');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  const letGo = () => page.evaluate(() => (window as any).__layers.filter(([, , selected]: [number, number, boolean]) => !selected) as [number, number, boolean][]);
  await expect.poll(async () => (await letGo()).length, { timeout: 15_000, message: 'the draft was seen without its selection' }).toBeGreaterThan(5);
  expect((await letGo()).filter(([cover, box]) => cover > box), 'the cover never lies over the draft').toEqual([]);
});
