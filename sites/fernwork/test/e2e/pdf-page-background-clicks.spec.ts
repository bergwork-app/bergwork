// page-background-catches-clicks (release blocker, group block): a page-sized background object – a filled
// rectangle or an image under the whole page, common in plans and exported slides – must not take the click or tap
// meant for the page or for the object under the pointer. A click on free space selects nothing (and a drag there
// draws the marquee), a click on text or on a small shape takes that object, with a mouse and on touch; the
// background stays reachable by Ctrl+A (an image also by Alt+click and, on touch, a long press). Shipped defaults, pdf-lib files.
import { expect, test, type Page } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { shippedDefaults } from './support/editor';
import { PAGE_H, PAGE_W, deselect, mouseClick, mouseDrag, openEveryday, settle, snap, toScreen } from './support/everyday';
import { openRealPdf } from './real-pdf-util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

type Background = 'rectangle' | 'image';
const TEXT = 'Text on the page';
// Page points (bottom left origin): all in the upper part of the page, so a phone shows them without scrolling.
const TEXT_AT = { x: 80, y: 760 };
const SHAPE = { x: 300, y: 630, width: 60, height: 40 };
const FREE = { x: 470, y: 720 };
const MARQUEE = { from: { x: 50, y: 800 }, to: { x: 400, y: 610 } };

async function writeFixture(file: string, background: Background) {
  const pdf = await PDFDocument.create();
  const sheet = pdf.addPage([PAGE_W, PAGE_H]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  if (background === 'rectangle') {
    sheet.drawRectangle({ x: 0, y: 0, width: PAGE_W, height: PAGE_H, color: rgb(0.96, 0.93, 0.84) });
  } else {
    const image = await pdf.embedPng(readFileSync(resolve('test/fixtures/images/img-green.png')));
    sheet.drawImage(image, { x: 0, y: 0, width: PAGE_W, height: PAGE_H, opacity: 0.35 });
  }
  sheet.drawRectangle({ ...SHAPE, color: rgb(0.15, 0.3, 0.75) });
  sheet.drawText(TEXT, { x: TEXT_AT.x, y: TEXT_AT.y, size: 16, font });
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
}

const textPoint = (page: Page) => toScreen(page, TEXT_AT.x + 30, TEXT_AT.y + 5);
const shapePoint = (page: Page) => toScreen(page, SHAPE.x + SHAPE.width / 2, SHAPE.y + SHAPE.height / 2);
const freePoint = (page: Page) => toScreen(page, FREE.x, FREE.y);

/** What is selected: the kinds of the selected nodes on the page and the editor's selection (type, count). */
function selection(page: Page) {
  return page.evaluate(() => {
    const kinds = [...document.querySelectorAll('.oo-pdf-sheet [data-selection-key].is-selected')].map(node =>
      node.classList.contains('is-full-page-object') ? 'background'
        : node.classList.contains('oo-pdf-textbox') ? 'text' : 'shape');
    const snap = (globalThis as any).__fernworkDebugLog?.snapshot?.()?.pdf?.selection || null;
    return { kinds: kinds.sort().join(','), type: snap?.type ?? '', count: snap ? (snap.count ?? 1) : 0 };
  });
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

function backgroundBox(page: Page) {
  return page.locator('.oo-pdf-sheet').first().locator('.is-full-page-object').first().boundingBox();
}

async function waitForObjects(page: Page) {
  const sheet = page.locator('.oo-pdf-sheet').first();
  await expect(sheet.locator('.is-full-page-object'), 'the background is marked page-sized').toHaveCount(1, { timeout: 30_000 });
  // The text is painted by the page; its box carries the text only in its label.
  await expect(sheet.locator(`.oo-pdf-textbox[aria-label^="PDF text: ${TEXT}"]`).first()).toBeAttached({ timeout: 30_000 });
  await settle(page);
}

for (const background of ['rectangle', 'image'] as Background[]) {
  test(`mouse: a page-sized background ${background} takes no click meant for the page, the text or a shape`, async ({ page }, info) => {
    const file = info.outputPath(`background-${background}.pdf`);
    await writeFixture(file, background);
    await openEveryday(page, file);
    await waitForObjects(page);
    await snap(page, `mouse-${background}-opened`);
    const seen: Record<string, unknown> = {};

    const clickAt = async (name: string, point: { x: number; y: number }) => {
      await deselect(page);
      await mouseClick(page, point, { wait: 700 });
      await settle(page);
      seen[name] = await selection(page);
      await snap(page, `mouse-${background}-${name}`);
    };
    await clickAt('free', await freePoint(page));
    await clickAt('text', await textPoint(page));
    await clickAt('shape', await shapePoint(page));

    // Marquee from free space around the text and the shape: the background neither moves nor joins the selection.
    await deselect(page);
    const boxBefore = await backgroundBox(page);
    const revisionBefore = await revision(page);
    await mouseDrag(page, await toScreen(page, MARQUEE.from.x, MARQUEE.from.y), await toScreen(page, MARQUEE.to.x, MARQUEE.to.y), { wait: 900 });
    await settle(page);
    const boxAfter = await backgroundBox(page);
    seen.marquee = { ...(await selection(page)), backgroundMoved: Math.abs((boxAfter?.x ?? 0) - (boxBefore?.x ?? 0)) > 0.5 ||
      Math.abs((boxAfter?.y ?? 0) - (boxBefore?.y ?? 0)) > 0.5, revisionChanged: (await revision(page)) !== revisionBefore };
    await snap(page, `mouse-${background}-marquee`);

    // Still reachable: Alt+click on free space and Ctrl+A.
    await deselect(page);
    const free = await freePoint(page);
    await page.mouse.move(free.x, free.y, { steps: 4 });
    await page.keyboard.down('Alt');
    await page.mouse.click(free.x, free.y);
    await page.keyboard.up('Alt');
    await page.waitForTimeout(600);
    seen.altClick = await selection(page);
    await deselect(page);
    await page.keyboard.press('ControlOrMeta+a');
    await page.waitForTimeout(800);
    seen.selectAll = await selection(page);
    info.annotations.push({ type: 'seen', description: JSON.stringify(seen) });
    console.log(`[background ${background} mouse] ${JSON.stringify(seen)}`);

    const report = JSON.stringify(seen);
    expect(seen.free, `a click on free space selects nothing ${report}`).toMatchObject({ kinds: '', count: 0 });
    expect(seen.text, `a click on the text selects the text ${report}`).toMatchObject({ kinds: 'text', count: 1 });
    expect(seen.shape, `a click on the small shape selects it ${report}`).toMatchObject({ kinds: 'shape', count: 1 });
    expect(seen.marquee, `a drag on free space draws the marquee around text and shape ${report}`)
      .toMatchObject({ type: 'multi', count: 2, backgroundMoved: false, revisionChanged: false });
    expect((seen.marquee as any).kinds, `the marquee leaves the background out ${report}`).not.toContain('background');
    // A page-sized filled rectangle is a path: Alt+click does not reach it yet (page-background-rectangle-alt-click-long-press,
    // release: after); Ctrl+A and the Layers list do.
    if (background === 'image') {
      expect(seen.altClick, `Alt+click on free space reaches the background ${report}`).toMatchObject({ kinds: 'background', count: 1 });
    }
    expect(seen.selectAll, `Ctrl+A takes the background too ${report}`).toMatchObject({ type: 'multi', count: 3 });
  });
}

test.describe('touch', () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const background of ['rectangle', 'image'] as Background[]) {
    test(`touch: a tap never grabs a page-sized background ${background}; text and shape take their taps`, async ({ page }, info) => {
      const file = info.outputPath(`background-${background}-touch.pdf`);
      await writeFixture(file, background);
      await openRealPdf(page, file);
      await waitForObjects(page);
      const cdp = await page.context().newCDPSession(page);
      const touch = async (point: { x: number; y: number }, holdMs: number) => {
        const touchPoints = [{ x: Math.round(point.x), y: Math.round(point.y) }];
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints });
        await page.waitForTimeout(holdMs);
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        await page.waitForTimeout(700);
        await settle(page);
      };
      const clear = async () => {
        await page.keyboard.press('Escape');
        await page.keyboard.press('Escape');
        await settle(page);
      };
      const seen: Record<string, unknown> = {};
      for (const [name, at] of [['free', freePoint], ['text', textPoint], ['shape', shapePoint]] as const) {
        await clear();
        await touch(await at(page), 60);
        seen[name] = await selection(page);
        await snap(page, `touch-${background}-${name}`);
      }
      await clear();
      await touch(await freePoint(page), 900);
      seen.longPress = await selection(page);
      info.annotations.push({ type: 'seen', description: JSON.stringify(seen) });
      console.log(`[background ${background} touch] ${JSON.stringify(seen)}`);

      const report = JSON.stringify(seen);
      expect((seen.free as any).kinds, `a tap on free space never grabs the background ${report}`).not.toContain('background');
      expect(seen.text, `a tap on the text selects the text ${report}`).toMatchObject({ kinds: 'text', count: 1 });
      expect(seen.shape, `a tap on the small shape selects it ${report}`).toMatchObject({ kinds: 'shape', count: 1 });
      if (background === 'image') {
        expect(seen.longPress, `a long press on free space reaches the background ${report}`).toMatchObject({ kinds: 'background', count: 1 });
      }
    });
  }
});
