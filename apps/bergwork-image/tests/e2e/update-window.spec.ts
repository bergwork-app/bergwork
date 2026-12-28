import { fileURLToPath } from 'node:url';
import { expect, test, type Page, mountForTest } from '../../../../packages/image-editor/tests/e2e/helpers';

/** The desktop app's updater (apps/bergwork-image/src-tauri/frontend) over the running editor, with a pretend native side. */
const updates = `/@fs${fileURLToPath(new URL('../../src-tauri/frontend/updates.ts', import.meta.url))}`;

async function start(page: Page, lines: number, unsaved: boolean | 'late' = false): Promise<void> {
  await mountForTest(page, { profile: 'pro' });
  await page.getByTestId('createCanvas').click();
  await page.evaluate(async ({ updates, lines, unsaved }) => {
    await import(/* @vite-ignore */ '/@id/@bergwork/ui/styles.css' as string).catch(() => undefined);
    const calls: string[] = (window as any).calls = [];
    const notes = Array.from({ length: lines }, (_, i) => `- Change ${i + 1}: something that people notice when they work with their pictures every day, in a line that wraps.`).join('\n');
    const invoke = async (command: string) => { calls.push(command);
      return command === 'update_status' ? { supported: true, channel: 'stable', ready: { version: '0.1.6', notes: { de: notes, en: notes } } }
        : command === 'update_install' ? new Promise(() => {}) : null; };
    let checks = 0;
    await (await import(/* @vite-ignore */ updates)).startUpdates({ core: { invoke }, dialog: { message: async () => 'Ok' } }, () => unsaved === 'late' ? ++checks > 1 : unsaved);
  }, { updates, lines, unsaved });
}
const calls = (page: Page) => page.evaluate(() => (window as any).calls as string[]);

for (const [width, height] of [[1366, 768], [1280, 640]] as const) {
  test(`60 changes: only the list scrolls and both buttons stay in sight at ${width} × ${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await start(page, 60);
    const notice = page.getByRole('button', { name: 'Update ready – restart' });
    // The notice covers neither the hint in the status bar nor a panel.
    const at = (await notice.boundingBox())!;
    for (const id of ['status-bar', 'layers-panel', 'tool-zoom']) {
      const other = (await page.getByTestId(id).boundingBox())!;
      expect(at.x + at.width <= other.x || other.x + other.width <= at.x || at.y + at.height <= other.y || other.y + other.height <= at.y, id).toBe(true);
    }
    await notice.click();
    const dialog = page.getByRole('dialog', { name: 'berg:work Image 0.1.6 is ready' });
    const later = dialog.getByRole('button', { name: 'Later' }), restart = dialog.getByRole('button', { name: 'Restart now' });
    const inSight = async () => {
      for (const part of [dialog.getByRole('heading'), dialog.getByText('berg:work Image then starts in the new version.'), later, restart]) await expect(part).toBeInViewport({ ratio: 1 });
      const box = (await dialog.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0); expect(box.y + box.height).toBeLessThanOrEqual(height);
    };
    await inSight();
    const last = dialog.getByText('Change 60:');
    await expect(last).not.toBeInViewport();
    await dialog.getByText('Change 2:').hover();
    await page.mouse.wheel(0, 10_000);
    await expect(last).toBeInViewport();
    await inSight();
    await page.screenshot({ path: test.info().outputPath('update-window.png') });

    // The keyboard belongs to the window: Escape closes it and the editor does not take the keys behind it.
    const layers = await page.getByTestId('layer-row').count();
    await page.keyboard.press('Control+z'); await page.keyboard.press('Delete');
    await expect(page.getByTestId('layer-row')).toHaveCount(layers);
    // Closed again, by key or by button, the shortcuts belong to the editor without a click on the canvas.
    for (const close of [() => page.keyboard.press('Escape'), () => later.click()]) {
      if (!await dialog.count()) await notice.click();
      await close();
      await expect(dialog).toHaveCount(0);
      await page.keyboard.press('Control+f');
      await expect(page.getByRole('combobox', { name: 'Search commands and tools' })).toBeVisible();
      await page.keyboard.press('Escape');
    }
    expect(await calls(page)).not.toContain('update_install');
    await notice.click();
    await restart.click();
    await expect.poll(() => calls(page)).toContain('update_install');
    await expect(dialog).toHaveCount(0);
  });
}

test('with unsaved work the window says so and has no way to restart; a short list has no empty space', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await start(page, 2, true);
  await page.getByRole('button', { name: 'Update ready – restart' }).click();
  const dialog = page.getByRole('dialog', { name: 'berg:work Image 0.1.6 is ready' });
  await expect(dialog).toContainText('save your changes in all windows before restarting');
  await expect(dialog.getByRole('button')).toHaveText(['Close']);
  expect((await dialog.boundingBox())!.height).toBeLessThan(300);
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).not.toContain('update_install');
});

test('Tab stays in the update window and Escape still closes it', async ({ page }) => {
  await start(page, 60);
  await page.getByRole('button', { name: 'Update ready – restart' }).click();
  const dialog = page.getByRole('dialog', { name: 'berg:work Image 0.1.6 is ready' });
  await expect(dialog.getByRole('button', { name: 'Later' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('button', { name: 'Restart now' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(dialog.getByRole('group')).toBeFocused({ timeout: 1500 });
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', { name: 'Restart now' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).not.toContain('update_install');
});

test('Escape dismisses the save warning when work changed during the restart question', async ({ page }) => {
  await start(page, 2, 'late');
  await page.getByRole('button', { name: 'Update ready – restart' }).click();
  await page.getByRole('button', { name: 'Restart now' }).click();
  const dialog = page.getByRole('dialog', { name: 'berg:work Image 0.1.6 is ready' });
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0, { timeout: 1500 });
  expect(await calls(page)).not.toContain('update_install');
  await page.keyboard.press('Control+f');
  await expect(page.getByRole('combobox', { name: 'Search commands and tools' })).toBeVisible();
});
