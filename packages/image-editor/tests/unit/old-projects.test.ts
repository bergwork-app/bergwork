import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { close, open, reopen } from './canvasApp';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// JPEG needs the browser's decoder: tests/e2e/reopen-project.spec.ts opens all three.
// Read from the image inside each file with Pillow, so the editor's own decoders do not judge themselves.
const POINTS = [[0, 0], [320, 210], [100, 400], [639, 419]] as const;
const files = [
  ['0.1.3-png-opaque', [[127, 0, 254, 255], [0, 0, 254, 255], [253, 0, 0, 255], [0, 255, 255, 255]]],
  ['0.1.3-png-transparent', [[127, 0, 254, 0], [0, 0, 254, 255], [253, 0, 0, 0], [0, 255, 255, 255]]],
] as const;

it.each(files.flatMap(([name, colors]) => [undefined, 1].map((budget) => [name, budget, colors] as const)))(
  'opens, shows, exports and saves %s (memory %s)', async (name, budget, colors) => {
    let app = await open({ budget });
    await app.editor.openArchive(new Blob([readFileSync(new URL(`../fixtures/projects/${name}.fwimg`, import.meta.url))]), `${name}.fwimg`);
    for (const round of ['opened', 'saved and opened again']) {
      await app.settle();
      expect(app.shown, round).not.toBeNull();
      const layers = app.editor.session.document!.layers;
      expect(layers.map((layer) => [layer.visible, layer.raster?.width, layer.raster?.height]), round).toEqual([[true, 640, 420]]);
      await app.editor.session.runHydrated('document', () => POINTS.forEach(([x, y], index) => {
        const pixel = layers[0]!.raster!.pixel(x, y), expected = colors[index]!;
        expect(pixel, `${round} ${x},${y}`).toEqual(expected);
      }));
      expect((await app.editor.exportFiles(app.editor.exportRequest('png')))[0]!.bytes.length).toBeGreaterThan(0);
      expect(app.reportError).not.toHaveBeenCalled();
      expect(app.editor.ui.getState().dialog).toBeNull();
      if (round === 'opened') app = await reopen(app, budget);
    }
    close(app);
  });
