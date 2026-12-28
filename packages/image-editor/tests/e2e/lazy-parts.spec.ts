import { expect, test, type Page } from '@playwright/test';
import { mountForTest } from './helpers';

/** A zoom that never stops, with updates closer together than a dialog takes to render on the throttled CPU. */
async function busyEditor(page: Page): Promise<void> {
  await page.getByTestId('createCanvas').click();
  await page.evaluate(() => (window as any).__editorForTests.loadAllFeatures());
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
  await page.evaluate(() => {
    const { session } = (window as any).__editorForTests;
    let larger = false;
    // The zoom value redraws the context bar: with React's `lazy` the export dialog did not appear within 5 s beside this.
    setInterval(() => { larger = !larger; session.zoomTo(session.viewport.zoom * (larger ? 1.01 : 1 / 1.01)); }, 16);
  });
}

test('parts loaded on first use appear while the view keeps zooming', async ({ page }) => {
  await mountForTest(page);
  await busyEditor(page);
  const show = (call: string) => page.evaluate((name) => {
    const controller = (window as any).__editorForTests;
    controller.showDialog(null); // windows open one after the other
    if (name === 'text') controller.session.selectTool('text'); else controller.showDialog({ kind: name });
  }, call);
  await show('export');
  await expect(page.getByTestId('export-dialog')).toBeVisible();
  await show('commandPalette');
  await expect(page.getByTestId('command-palette')).toBeVisible();
  await show('about');
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByText('Loading licences…')).toHaveCount(0);
  await show('text');
  await expect(page.getByTestId('text-bar')).toBeVisible();
});

test('a part that does not load says so only when it is opened', async ({ page }) => {
  await page.route('**/src/ui/ExportDialog.tsx*', (route) => route.abort('failed'));
  const preload = page.waitForEvent('console', (message) => message.text().startsWith('[lazy-part] export:'));
  await mountForTest(page, { locale: 'de' });
  await preload;
  const errors = () => page.evaluate(() => (window as any).__errors.filter((error: { code?: string }) => error.code === 'part-load-failed'));
  expect(await errors()).toEqual([]);
  await expect(page.getByRole('alertdialog')).toHaveCount(0);
  await page.evaluate(() => (window as any).__editorForTests.showDialog({ kind: 'export' }));
  await expect(page.getByRole('alertdialog')).toContainText('konnte nicht geladen werden');
  expect(await errors()).toEqual([{ code: 'part-load-failed', message: expect.stringMatching(/^export: /) }]);
  // Nothing invisible stays open: the next window appears.
  await page.keyboard.press('Escape');
  await page.evaluate(() => (window as any).__editorForTests.showDialog({ kind: 'commandPalette' }));
  await expect(page.getByTestId('command-palette')).toBeVisible();
});
