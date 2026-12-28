import { expect, test } from '@playwright/test';
import { REPO_ROOT } from './util';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

test.describe('Canvas offline runtime', () => {
  test('Draw, Mind Map and Mermaid start without runtime CDNs', async ({ page }) => {
    expect(existsSync(resolve(REPO_ROOT, 'tools/vendor/markmap/markmap.esm.js'))).toBe(true);
    expect(existsSync(resolve(REPO_ROOT, 'tools/vendor/mermaid/mermaid.esm.js'))).toBe(true);

    const runtimeCdnRequests: string[] = [];
    page.on('request', (request) => {
      if (/cdn\.jsdelivr\.net|esm\.sh|esm\.run/.test(request.url())) {
        runtimeCdnRequests.push(request.url());
      }
    });
    await page.route(/^https:\/\//, (route) => route.abort());

    await page.goto('/tools/canvas#mindmap');
    await expect(page.locator('#mindmap-render-meta')).toContainText('rendered', { timeout: 15_000 });

    await page.goto('/tools/canvas#mermaid');
    await expect(page.locator('#mermaid-preview svg')).toBeVisible({ timeout: 15_000 });

    await page.goto('/tools/canvas#draw');
    await expect(page.locator('#draw-host .excalidraw')).toBeVisible({ timeout: 15_000 });
    expect(runtimeCdnRequests).toEqual([]);
  });
});
