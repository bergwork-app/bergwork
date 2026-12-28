// The update window of the desktop app with a long list of changes. Until 0.1.3 the whole window scrolled: with 32 lines on 1366 × 768 "Later" and
// "Restart now" were to be seen only at the very end. Now only the list scrolls. The app's own window, state and styles, over a pretend native side.
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { build } from '../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

const root = path.resolve('../..'), app = path.join(root, 'apps/bergwork-pdf/web/src'), ui = path.join(root, 'packages/ui-bergwork');
const css = (file: string): string => readFileSync(file, 'utf8').replace(/@import\s+(?:url\()?['"](\.[^'"]+)['"]\)?[^;]*;/gu,
  (_, next) => css(path.resolve(path.dirname(file), next))).replace(/url\([^)]*\)/gu, 'none');
let script = '', style = '';

test.beforeAll(async () => {
  // One React for the app and the shared window, as the app's own build does it.
  const from = createRequire(path.join(app, 'main.tsx')), one = (name: string) => path.dirname(from.resolve(name + '/package.json'));
  const made = await build({
    stdin: { resolveDir: app, loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { UpdateDialog } from './updateDialog';
      import { openUpdateDialog, startUpdates } from './updates';
      createRoot(document.getElementById('root')!).render(<UpdateDialog />);
      void startUpdates().then(() => openUpdateDialog((window as any).__dialog));` },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', loader: { '.css': 'empty', '.svg': 'dataurl', '.woff2': 'empty' },
    alias: { react: one('react'), 'react-dom': one('react-dom') }, nodePaths: [path.join(root, 'node_modules')], define: { 'process.env.NODE_ENV': '"production"', 'import.meta.env': '{}' }, logLevel: 'error',
  });
  script = made.outputFiles[0].text;
  style = [ui + '/src/css/index.css', ui + '/schliff/look.css', ui + '/schliff/tinte.css', app + '/bergwork-pdf.css'].map(css).join('\n');
});

async function show(page: Page, lines: number, dialog: 'ready' | 'notice' = 'ready') {
  await page.addInitScript(([count, dialog]) => {
    const text = Array.from({ length: Number(count) }, (_, i) => `- Change ${i + 1}: something people notice when they work with their documents every day, in a line that wraps.`).join('\n');
    const notes = { de: text, en: text }, w = window as any;
    w.__dialog = dialog;
    w.__calls = [];
    w.__TAURI__ = { event: { listen: async () => () => {} }, core: { invoke: async (command: string) => {
      w.__calls.push(command);
      return command === 'update_status' ? { supported: true, channel: 'stable', currentVersion: '0.1.3', ready: { version: '0.1.4', currentVersion: '0.1.3', notes },
        justUpdated: { from: '0.1.3', to: '0.1.4', notes } } : null;
    } } };
  }, [lines, dialog] as const);
  await page.route('**/update-window-test', route => route.fulfill({ contentType: 'text/html', body:
    `<!doctype html><html lang="en" data-look="schliff" data-theme="light" class="hc-theme-light"><head><meta charset="utf-8">
     <meta name="viewport" content="width=device-width, initial-scale=1"><style>${style}</style></head>
     <body><div id="root"></div><script>${script.replaceAll('</script', '<\\/script')}</script></body></html>` }));
  await page.goto('/update-window-test');
}
const calls = (page: Page) => page.evaluate(() => (window as any).__calls as string[]);

for (const [width, height, name] of [[1366, 768, 'laptop'], [390, 844, 'phone'], [844, 390, 'phone on its side']] as const) {
  test(`60 changes: only the list scrolls, title and buttons stay in sight: ${name}`, async ({ page }, info) => {
    await page.setViewportSize({ width, height });
    await show(page, 60);
    const dialog = page.getByRole('dialog', { name: 'berg:work PDF 0.1.4 is ready' });
    const later = dialog.getByRole('button', { name: 'Later' }), restart = dialog.getByRole('button', { name: 'Restart now' });
    const inSight = async () => {
      for (const part of [dialog.getByRole('heading'), later, restart]) await expect(part).toBeInViewport({ ratio: 1 });
      const box = (await dialog.boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(height);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
    };
    await inSight();
    const first = dialog.getByText('Change 1:'), last = dialog.getByText('Change 60:');
    await expect(first).toBeInViewport({ ratio: 1 });
    await expect(last).not.toBeInViewport();
    await page.screenshot({ path: info.outputPath('open.png') });
    await first.hover();
    await page.mouse.wheel(0, 20_000);
    await expect(last).toBeInViewport({ ratio: 1 });
    await expect(first).not.toBeInViewport();
    await inSight();
    await page.screenshot({ path: info.outputPath('end.png') });
    // By keyboard, too: the list takes the focus and its keys.
    await dialog.getByRole('group').focus();
    await page.keyboard.press('Home');
    await expect(first).toBeInViewport({ ratio: 1 });
    await inSight();
    await restart.click();
    await expect.poll(() => calls(page)).toContain('update_install');
  });
}

test('a short list leaves no empty space, Escape closes, and nothing is installed', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await show(page, 2);
  const dialog = page.getByRole('dialog');
  await expect(dialog.getByRole('button', { name: 'Later' })).toBeFocused();
  expect((await dialog.boundingBox())!.height).toBeLessThan(300);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  expect(await calls(page)).not.toContain('update_install');
});

test('what changed after an update: the same window, its one button in sight', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await show(page, 60, 'notice');
  const dialog = page.getByRole('dialog', { name: 'Updated to 0.1.4' });
  await expect(dialog.getByRole('button', { name: 'Close' })).toBeInViewport({ ratio: 1 });
  await dialog.getByRole('button', { name: 'Close' }).click();
  await expect(dialog).toHaveCount(0);
});
