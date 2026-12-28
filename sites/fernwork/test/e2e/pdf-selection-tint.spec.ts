// selection-frame-tight-line-reads-as-underline (Rückmeldung 2026-11-30): a selected line closer than 9 pt to the text
// above or below shows a light tint with its left and right edges and the corner handles, not a full frame (a top or
// bottom edge in the 2-3 px gap read as an underline). Lines with room keep the full frame. Decided in points, so
// zooming never switches it. Writer export, shipped defaults, a real mouse.
import { test, expect, Page } from '@playwright/test';
import { openEveryday, pointOn, mouseClick, find } from './support/everyday';
import { nativeObjects } from './support/office-drag';
import { zoomTo } from './support/editor';

test.use({ storageState: { cookies: [], origins: [] } });

const TIGHT = 'Ergänzungen';      // middle line of the italic paragraph: 2.05 pt to its neighbours
const AIRY = 'Hinweis';           // the blue note line standing alone: room above and below

const frameStyle = (page: Page) => page.evaluate(() => {
  const node = [...document.querySelectorAll('.oo-pdf-viewport .oo-pdf-textbox.is-selected')].find(n => n.getBoundingClientRect().width > 0)!;
  const own = getComputedStyle(node);
  const before = getComputedStyle(node, '::before');
  const handles = [...node.querySelectorAll(':scope > .oo-pdf-resize')].filter(n => n.getBoundingClientRect().width > 0).length;
  const completeBorder = before.content !== 'none' && ['Top', 'Bottom', 'Left', 'Right'].every(side =>
    before.getPropertyValue('border-' + side.toLowerCase() + '-style') === 'solid' &&
    parseFloat(before.getPropertyValue('border-' + side.toLowerCase() + '-width')) > 0);
  return { tint: node.classList.contains('is-tint-frame'), outline: completeBorder ? 'solid' : own.outlineStyle,
    before: before.content === 'none' ? null : { top: before.borderTopWidth, bottom: before.borderBottomWidth, left: before.borderLeftWidth,
      right: before.borderRightWidth, bg: before.backgroundColor }, handles };
});

async function select(page: Page, text: string) {
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), text), 0.3), { wait: 900 });
  await page.mouse.move(20, 880, { steps: 2 });
  await page.waitForTimeout(400);
}

/** The 3 px rows right above and below `box` (between its side edges, clear of the corner handles), in two pictures of
 *  the whole window: how many pixels there differ by more than 12 in a channel. */
const edgeBand = (page: Page, before: Buffer, after: Buffer, box: { x: number; y: number; width: number; height: number }) =>
  page.evaluate(async ([a64, b64, r]) => {
    const load = async (data: string) => createImageBitmap(await (await fetch(`data:image/png;base64,${data}`)).blob());
    const [a, b] = await Promise.all([load(a64), load(b64)]);
    const read = (bitmap: ImageBitmap) => {
      const canvas = new OffscreenCanvas(a.width, a.height);
      const context = canvas.getContext('2d')!;
      context.drawImage(bitmap, 0, 0);
      return context.getImageData(0, 0, a.width, a.height).data;
    };
    const [pa, pb] = [read(a), read(b)];
    const top = Math.floor(r.y); const bottom = Math.ceil(r.y + r.height);
    const rows = [top - 3, top - 2, top - 1, bottom, bottom + 1, bottom + 2];
    let pixels = 0; let changed = 0; let darkest = 255; const where: string[] = [];
    for (const y of rows) for (let x = Math.ceil(r.x + 8); x <= Math.floor(r.x + r.width - 8); x += 1) {
      const i = (y * a.width + x) * 4;
      pixels += 1;
      const delta = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]));
      if (delta > 12) {
        changed += 1; darkest = Math.min(darkest, pb[i], pb[i + 1], pb[i + 2]);
        if (where.length < 40) where.push(`${x - Math.round(r.x)},${y - top}:${pa[i]}>${pb[i]}`);
      }
    }
    return { pixels, changed, darkest, where };
  }, [before.toString('base64'), after.toString('base64'), box] as const);

function expectTint(style: Awaited<ReturnType<typeof frameStyle>>, when: string) {
  const text = `${when}: ${JSON.stringify(style)}`;
  expect(style.tint, `tinted (${text})`).toBe(true);
  expect(style.outline, `no full outline (${text})`).toBe('none');
  expect(style.before, `a tint layer (${text})`).not.toBeNull();
  expect([style.before!.top, style.before!.bottom], `no top or bottom edge (${text})`).toEqual(['0px', '0px']);
  expect(parseFloat(style.before!.left), `a left edge (${text})`).toBeGreaterThan(0);
  expect(parseFloat(style.before!.right), `a right edge (${text})`).toBeGreaterThan(0);
  expect(style.before!.bg, `a see-through tint (${text})`).not.toMatch(/^rgba\(0, 0, 0, 0\)$|transparent/);
}

test.describe('selection of a line in a tight paragraph', () => {
  test('a tight line is tinted with side edges and handles; a line with room keeps the full frame', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
    await select(page, TIGHT);
    const tight = await frameStyle(page);
    expectTint(tight, 'tight line');
    expect(tight.handles, 'the corner handles stay').toBeGreaterThanOrEqual(4);
    await select(page, AIRY);
    const airy = await frameStyle(page);
    expect(airy.tint, `line with room: ${JSON.stringify(airy)}`).toBe(false);
    expect(airy.outline, `line with room keeps the frame: ${JSON.stringify(airy)}`).toBe('solid');
  });

  test('zooming from 50 % to 300 % never switches the tight line to a frame', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
    await select(page, TIGHT);
    for (const zoom of [0.5, 1, 2, 3]) {
      await zoomTo(page, zoom);
      await page.waitForTimeout(400);
      expectTint(await frameStyle(page), `zoom ${zoom}`);
    }
  });

  // Editing, the line keeps only its side edges: a tint there coloured the paper beside the marked text and weakened
  // the mark (pdf-text-selection-visible "editing … marks it visibly").
  // edit-frame-tight-line-cuts-next-line (Rückmeldung 2026-12-01): the editor's focus ring (the site's `textarea:focus`,
  // 3 px of the accent) drew a grey top and bottom edge around the edited line, through the ascenders of the next line.
  // Measured in the picture: the 3 px above and below the line, between its side edges, look as before the line was
  // selected.
  test('while the tight line is edited it keeps its side edges, without top and bottom edge and without tint', async ({ page }) => {
    await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
    await page.mouse.move(20, 880, { steps: 2 });
    await page.waitForTimeout(400);
    const untouched = await page.screenshot();
    await select(page, TIGHT);
    const p = await pointOn(page, find(await nativeObjects(page), TIGHT), 0.3);
    await page.mouse.dblclick(p.x, p.y);
    await page.waitForTimeout(1200);
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
    const style = await frameStyle(page);
    const text = JSON.stringify(style);
    expect(style.tint, `editing: ${text}`).toBe(true);
    expect(style.outline, `editing, no full outline: ${text}`).toBe('none');
    expect([style.before!.top, style.before!.bottom], `editing, no top or bottom edge: ${text}`).toEqual(['0px', '0px']);
    expect(parseFloat(style.before!.left), `editing, a left edge: ${text}`).toBeGreaterThan(0);
    expect(parseFloat(style.before!.right), `editing, a right edge: ${text}`).toBeGreaterThan(0);
    expect(style.before!.bg, `editing, no tint over the paper: ${text}`).toMatch(/^rgba\(0, 0, 0, 0\)$|transparent/);
    expect(style.handles, `editing, the corner handles stay: ${text}`).toBeGreaterThanOrEqual(4);
    expect.soft(await page.locator('.oo-pdf-textbox.is-selected textarea').evaluate(node => getComputedStyle(node).boxShadow),
      'editing, no focus ring around the line').toBe('none');
    const box = (await page.locator('.oo-pdf-viewport .oo-pdf-textbox.is-selected').boundingBox())!;
    // The double click marked a word; its blue mark reaches the font's ascent, 1 px above the glyph box. Only the
    // frame is measured here, so the mark is dropped (caret to the end of the line, nothing typed).
    await page.keyboard.press('End');
    await page.mouse.move(20, 880, { steps: 2 });
    await page.waitForTimeout(300);
    const edited = await page.screenshot();
    const band = await edgeBand(page, untouched, edited, box);
    const clip = { x: box.x - 40, y: box.y - 40, width: box.width + 80, height: box.height + 80 };
    await page.screenshot({ path: test.info().outputPath('editing.png'), clip });
    test.info().annotations.push({ type: 'edge band', description: JSON.stringify(band) });
    expect(band.pixels, 'pixels in the 3 px above and below the line').toBeGreaterThan(200);
    expect(band.changed, `editing, no top or bottom edge in the picture: ${JSON.stringify(band)}`).toBeLessThanOrEqual(band.pixels * 0.02);
  });
});
