import { readFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { encodePng } from '../../src/io/png';
import { importThroughMenu, mountForTest } from './helpers';

const WIDTH = 700, HEIGHT = 420; // three by two tiles
function photo(): Buffer {
  const data = new Uint8Array(WIDTH * HEIGHT * 4);
  for (let y = 0; y < HEIGHT; y++) for (let x = 0; x < WIDTH; x++) {
    const inside = x > 40 && y > 40 && x < WIDTH - 40 && y < HEIGHT - 40, spot = Math.hypot(x - 350, y - 210) < 6;
    data.set(!inside ? [0, 0, 0, 0] : spot ? [250, 30, 30, 255] : [60 + (x >> 3), 90 + (y >> 3), 160, 255], (y * WIDTH + x) * 4);
  }
  return Buffer.from(encodePng(data, WIDTH, HEIGHT, 4));
}

/** Saves the shown project to bytes and opens them as a new tab, like closing and opening the file. */
const reopen = (page: Page) => page.evaluate(async () => {
  const editor = (window as any).__editorForTests;
  await editor.openArchive(await editor.archive(), 'Again.fwimg');
});
const problems = (page: Page) => page.evaluate(() => {
  const editor = (window as any).__editorForTests, dialog = editor.ui.getState().dialog;
  return [...(window as any).__errors, ...(dialog?.kind === 'alert' ? [dialog.message] : []), ...(editor.session.errorMessage ? [editor.session.errorMessage] : [])];
});
/** The emergency path for frames that throw must stay unused: every known reader waits for its pixels. */
const watchFrames = (page: Page) => page.evaluate(() => {
  const editor = (window as any).__editorForTests, failed = editor.canvasFrameFailed.bind(editor);
  editor.canvasFrameFailed = (error: Error) => { (window as any).__errors.push(`frame: ${error.stack}`); failed(error); };
});
const idle = async (page: Page) => {
  await page.evaluate(() => (window as any).__editorForTests.whenFullyResolved());
  await expect.poll(() => page.evaluate(() => (window as any).__editorForTests.session.isProjectBusy)).toBe(false);
};
/** What a person sees in the middle of the canvas, without asking the editor to draw. */
async function middle(page: Page): Promise<string> {
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const clip = { x: pane.x + pane.width / 2 - 170, y: pane.y + pane.height / 2 - 110, width: 340, height: 220 };
  return (await page.screenshot({ clip, animations: 'disabled' })).toString('base64');
}
const raster = (page: Page) => page.evaluate(() => (window as any).__editorForTests.session.activeLayer.raster.id);
/** View coordinates of a document point. */
async function at(page: Page, x: number, y: number): Promise<{ x: number; y: number }> {
  const pane = (await page.getByTestId('canvas-pane').boundingBox())!;
  const point = await page.evaluate(({ x, y }) => { const { session } = (window as any).__editorForTests;
    return session.viewport.viewPoint({ x, y }, session.document); }, { x, y });
  return { x: pane.x + point.x, y: pane.y + point.y };
}

for (const [memory, tileBudgetBytes] of [['normal memory', undefined], ['almost no memory', 1]] as const) {
  test(`a styled, masked and grouped picture looks the same after saving and opening (${memory})`, async ({ page }) => {
    await mountForTest(page, { tileBudgetBytes });
    await watchFrames(page);
    await importThroughMenu(page, [{ name: 'photo.png', mimeType: 'image/png', buffer: photo() }]);
    await expect(page.getByTestId('layer-row')).toHaveCount(1);
    await page.evaluate(async () => {
      const load = (path: string): Promise<any> => import(/* @vite-ignore */ path);
      const { session } = (window as any).__editorForTests;
      const [{ defaultEffect }, { Raster }, { defaultLiveFilter }, { newLayer }] = await Promise.all([load('/src/app/layerStylesFeature.tsx'),
        load('/src/core/raster.ts'), load('/src/core/filters/live.ts'), load('/src/core/document.ts')]);
      const picture = session.activeLayer, { width, height } = picture.raster;
      const coverage = Raster.fromPixels(width, height, 1, Uint8Array.from({ length: width * height }, (_, i) => i % width < width * 0.7 ? 255 : 60));
      const mask = { raster: coverage, enabled: true, linked: true, placement: null };
      const group = newLayer({ id: 'group', name: 'Group', kind: 'group', transform: picture.transform, blendMode: 'multiply',
        effects: [defaultEffect('stroke', session)], mask });
      session.edit('Style', () => session.replaceDocument({ ...session.document, layers: [{ ...picture, parentId: group.id, mask, filterMask: mask,
        filters: [defaultLiveFilter('bloom')], effects: [defaultEffect('dropShadow', session), defaultEffect('bevelEmboss', session)] }, group] }));
    });
    await idle(page);
    await expect(async () => { const one = await middle(page); await page.waitForTimeout(150); expect(await middle(page)).toBe(one); }).toPass();
    const before = await middle(page);

    await reopen(page);
    // A stale opening overlay can cover a fully loaded document and intercept the next stroke.
    await expect(page.getByTestId('project-opening')).toHaveCount(0);
    await expect.poll(() => middle(page), { timeout: 20_000 }).toBe(before);
    // Another project in between, then back.
    await page.getByTestId('new-canvas').click();
    await page.getByTestId('createCanvas').click();
    await expect.poll(() => middle(page)).not.toBe(before);
    await page.locator('[data-tab-id] [role=tab]').nth(1).click();
    await expect.poll(() => middle(page), { timeout: 20_000 }).toBe(before);
    expect(await problems(page)).toEqual([]);
  });

  test(`the painting tools work on a project that was saved and opened, also a second time (${memory})`, async ({ page }) => {
    test.slow();
    await mountForTest(page, { tileBudgetBytes });
    await watchFrames(page);
    await importThroughMenu(page, [{ name: 'photo.png', mimeType: 'image/png', buffer: photo() }]);
    await expect(page.getByTestId('layer-row')).toHaveCount(1);
    for (const round of [1, 2]) {
      await idle(page);
      await reopen(page);
      for (const tool of ['spotHealing', 'cloneStamp', 'blur', 'brush']) {
        await page.getByTestId(`tool-${tool}`).click();
        await idle(page);
        const before = await raster(page), from = await at(page, 350, 210), source = await at(page, 200, 150), to = await at(page, 372, 222);
        if (tool === 'cloneStamp') { await page.keyboard.down('Alt'); await page.mouse.click(source.x, source.y); await page.keyboard.up('Alt'); }
        await page.mouse.move(from.x, from.y);
        await page.mouse.down();
        await page.mouse.move(to.x, to.y, { steps: 4 });
        await page.mouse.up();
        await expect.poll(async () => ({ changed: await raster(page) !== before, problems: await problems(page) }),
          { message: `${tool}, round ${round}`, timeout: 20_000 }).toEqual({ changed: true, problems: [] });
        await idle(page);
      }
    }
  });
}

// Saved with the published 0.1.3 (tests/fixtures/projects/SOURCES.md); the colors were read with Pillow.
for (const [name, colors] of [
  ['0.1.3-png-opaque', [[127, 0, 254, 255], [0, 0, 254, 255], [253, 0, 0, 255], [0, 255, 255, 255]]],
  ['0.1.3-png-transparent', [[127, 0, 254, 0], [0, 0, 254, 255], [253, 0, 0, 0], [0, 255, 255, 255]]],
  ['0.1.3-jpeg', [[122, 0, 253, 255], [0, 0, 254, 255], [253, 1, 0, 255], [0, 255, 255, 255]]],
] as const) test(`opens and saves a project of the published 0.1.3 (${name})`, async ({ page }) => {
  await mountForTest(page);
  const file = readFileSync(new URL(`../fixtures/projects/${name}.fwimg`, import.meta.url)).toString('base64');
  await page.evaluate(async (file) => {
    await (window as any).__editorForTests.openArchive(new Blob([Uint8Array.from(atob(file), (c) => c.charCodeAt(0))]), 'Old.fwimg');
  }, file);
  for (const round of ['opened', 'saved and opened again']) {
    await idle(page);
    const pixels = await page.evaluate(() => { const { session } = (window as any).__editorForTests;
      return session.runHydrated('document', () => [[0, 0], [320, 210], [100, 400], [639, 419]].map(([x, y]) => session.document.layers[0].raster.pixel(x, y))); });
    pixels.forEach((pixel: number[], index: number) => {
      const expected = colors[index]!;
      expect(pixel[3], `${round} ${index}`).toBe(expected[3]);
      // Two JPEG decoders may round differently.
      if (expected[3]) pixel.forEach((value, channel) => expect(Math.abs(value - expected[channel]!), `${round} ${index}: ${pixel}`).toBeLessThanOrEqual(name.endsWith('jpeg') ? 3 : 0));
    });
    expect(await problems(page), round).toEqual([]);
    if (round === 'opened') await reopen(page);
  }
});
