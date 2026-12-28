import { expect, test } from '@playwright/test';
import { mountForTest, solidPng } from './helpers';

test.use({ viewport: { width: 1440, height: 900 } });

test('reopened history keeps a new layer and brush stroke unsaved through Undo, Redo and Close', async ({ page, browser }) => {
  // Save with three commands, then start a fresh editor whose revision counter starts over.
  const source = await browser.newPage();
  await mountForTest(source);
  const bytes = await source.evaluate(async (png) => {
    const w = window as any;
    await w.__handle.importImage(new Blob([new Uint8Array(png)]), 'Map');
    w.__editorForTests.session.addBlankLayer();
    w.__editorForTests.session.addBlankLayer();
    return [...new Uint8Array(await (await w.__handle.saveProject()).arrayBuffer())];
  }, [...solidPng(480, 320, [255, 255, 255, 255])]);
  await source.close();
  await mountForTest(page);
  await page.evaluate((data) => (window as any).__handle.openProject(new Blob([new Uint8Array(data)])), bytes);
  const editor = page.getByTestId('compositor-editor'), mod = process.platform === 'darwin' ? 'Meta' : 'Control';
  const dirty = page.getByRole('tab', { selected: true }).getByLabel('Unsaved changes');
  await expect(page.getByTestId('layerCount')).toHaveText('3');
  await expect(dirty).toHaveCount(0);
  await page.getByTestId('addBlankLayer').click();
  await expect(dirty).toBeVisible();
  await expect.poll(() => page.evaluate(() => (window as any).__editorForTests.session.history.undoCount)).toBe(4);
  await page.getByTestId('tool-brush').click();
  await expect(page.getByTestId('brush-preset-button')).toBeVisible();
  const box = (await page.getByTestId('canvas-pane').boundingBox())!;
  const x = box.x + box.width / 2, y = box.y + box.height / 2;
  await page.mouse.move(x - 70, y);
  await page.mouse.down();
  await page.mouse.move(x + 70, y, { steps: 16 });
  await page.mouse.up();
  await page.evaluate(async () => {
    const path = '/src/core/brush/index.ts';
    const { waitForBrushStroke } = await import(/* @vite-ignore */ path);
    await waitForBrushStroke((window as any).__editorForTests.session);
  });
  await expect.poll(() => page.evaluate(() => (window as any).__editorForTests.session.history.undoCount)).toBe(5);
  await expect(dirty).toBeVisible();
  await editor.press(`${mod}+z`);
  await expect(dirty).toBeVisible();
  await editor.press(`${mod}+z`);
  await expect(dirty).toHaveCount(0);
  await editor.press(`${mod}+Shift+z`);
  await editor.press(`${mod}+Shift+z`);
  await expect(dirty).toBeVisible();
  await editor.press(`${mod}+Alt+w`);
  await expect(page.getByText(/Close “.+” without saving\?/)).toBeVisible();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await expect(page.getByTestId('layerCount')).toHaveText('4');
  await expect.poll(() => page.evaluate(async () => {
    const root = '/src/platform/';
    const { RecoveryStore } = await import(root + 'recovery.ts');
    const [copy] = await new RecoveryStore((window as any).__editorForTests.host.scratchHost).previous();
    return copy?.command;
  })).toMatch(/brush/i);
});
