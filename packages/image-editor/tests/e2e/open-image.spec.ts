import { expect, test } from '@playwright/test';
import { mountForTest } from './helpers';

test('a large image from the system transfers its source to the worker and back without a second encoded file', async ({ page }) => {
  await mountForTest(page);
  const observed = await page.evaluate(async () => {
    const load = (path: string) => import(/* @vite-ignore */ path);
    const { encodePng } = await load('/src/io/png.ts');
    const { backgroundImageDecodeTimings } = await load('/src/workers/imageDecodeClient.ts');
    const width = 2048, height = 1024;
    const bytes = encodePng(new Uint8Array(width * height * 4).fill(127), width, height, 4);
    const length = bytes.byteLength;
    let reads = 0;
    const editor = (window as any).__editorForTests;
    editor.capabilities.files = {
      async readFile() { return { type: 'image/png', arrayBuffer() { reads++; return bytes.buffer; } }; },
      async recordRecentFile() {},
    };
    await editor.openHostFiles([{ id: 'one', name: 'Large.png' }]);
    const layer = editor.session.document.layers[0], timing = backgroundImageDecodeTimings().at(-1);
    return { reads, detached: bytes.byteLength === 0, restored: layer.raster.source.bytes.length === length,
      copied: timing?.copiedInputBytes, width: layer.raster.width, name: layer.name };
  });
  expect(observed).toEqual({ reads: 1, detached: true, restored: true, copied: 0, width: 2048, name: 'Large' });
});
