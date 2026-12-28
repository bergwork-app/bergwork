import { describe, expect, it } from 'vitest';
import { InMemoryPixelClipboard, copyMergedSelection, copySelection, paste } from '../../src/core/clipboard';
import { flattenDocument, trimToAlpha } from '../../src/core/composite';
import { newLayer, type CanvasDocument } from '../../src/core/document';
import { makeTransform } from '../../src/core/geometry';
import { defaultGradientSettings, rasterizeGradient } from '../../src/core/gradient';
import { Raster } from '../../src/core/raster';
import { applyRefineEdgeResult } from '../../src/core/refine/commands';
import { rectangleSelection } from '../../src/core/selectionOps';
import { EditorSession } from '../../src/core/session';
import { DEFAULT_WAND_SETTINGS, magicWand } from '../../src/core/wand';
import { createMainThreadKernelClient } from '../../src/workers/kernelClient';

const LEFT = [51_234, 12_345, 6_789, 65_535], RIGHT = [1_003, 40_009, 30_011, 65_535];

/** 16-bit layer, the left half in one colour, the right half in another. */
function halves(width: number, height: number): Raster {
  const pixels = new Uint16Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) pixels.set(x < width / 2 ? LEFT : RIGHT, (y * width + x) * 4);
  return Raster.fromPixels(width, height, 4, pixels, { format: 'rgba16' });
}

function session(raster: Raster, canvas = { width: raster.width, height: raster.height }, origin = { x: 0, y: 0 }): EditorSession {
  const result = new EditorSession(), layer = newLayer({ id: 'deep', name: 'Deep', raster, transform: makeTransform(origin, raster) });
  const document: CanvasDocument = { id: 'document', ...canvas, resolution: 72, layers: [layer], selection: null };
  result.installProject(document, layer.id, null);
  return result;
}

describe('tools on a 16-bit layer', () => {
  it('a gradient has more than 256 steps and leaves what is not selected exact, also on tiles it does not touch', () => {
    const base = halves(700, 4), selection = rectangleSelection({ x: 0, y: 0, width: 200, height: 4 }, base)!;
    const result = rasterizeGradient({ base, transform: makeTransform({ x: 0, y: 0 }, base), start: { x: 0, y: 2 }, end: { x: 700, y: 2 },
      settings: { ...defaultGradientSettings(), style: 'Foreground to Background' }, selection });
    expect(result.format).toBe('rgba16');
    expect(result.pixel(300, 1)).toEqual(LEFT);
    expect(result.pixel(600, 1)).toEqual(RIGHT);
    for (const x of [10, 100, 190]) expect(result.pixel(x, 1)[0]).toBe(Math.round((x + 0.5) / 700 * 65_535));
    const whole = rasterizeGradient({ base, transform: makeTransform({ x: 0, y: 0 }, base), start: { x: 0, y: 2 }, end: { x: 700, y: 2 },
      settings: { ...defaultGradientSettings(), style: 'Foreground to Background' } });
    expect(new Set(Array.from({ length: 700 }, (_, x) => whole.pixel(x, 1)[0])).size).toBe(700);
  });

  it('copy and paste keep the colours exact', async () => {
    const editor = session(halves(20, 4)), clipboard = new InMemoryPixelClipboard();
    editor.document = { ...editor.document!, selection: rectangleSelection({ x: 5, y: 0, width: 10, height: 4 }, editor.document!) };
    expect(copySelection(editor, clipboard)).toBe(true);
    await paste(editor, clipboard);
    const pasted = editor.activeLayer!.raster!;
    expect(pasted.format).toBe('rgba16');
    expect([pasted.pixel(0, 0), pasted.pixel(9, 3)]).toEqual([LEFT, RIGHT]);
  });

  it.each(['Nearest', 'High quality'] as const)('the magic wand finds the colour clicked on a moved layer (%s)', async (sampling) => {
    // Neighbours a hair apart, as in any 16-bit photo: 40 of 65535, the same colour in 8 bits.
    const pixels = halves(20, 4).toPixels16().map((value, index) => (index >> 2) % 2 && index % 4 !== 3 ? value + 40 : value);
    const editor = session(Raster.fromPixels(20, 4, 4, pixels, { format: 'rgba16' }), { width: 30, height: 4 }, { x: 5, y: 0 }), kernels = createMainThreadKernelClient();
    const layer = editor.document!.layers[0]!;
    editor.document = { ...editor.document!, layers: [{ ...layer, transform: { ...layer.transform, sampling } }] };
    const selection = await magicWand(editor, { x: 7.5, y: 1.5 }, 'New', { ...DEFAULT_WAND_SETTINGS, tolerance: 4 }, kernels);
    kernels.destroy();
    const at = (x: number) => selection!.mask.pixel(x - selection!.x, 1 - selection!.y)[0];
    expect([4, 5, 14, 15, 24, 25].map(at)).toEqual([0, 255, 255, 0, 0, 0]);
  });

  it('Refine Edge to a new layer keeps the colours exact', () => {
    const raster = halves(8, 2), editor = session(raster);
    const mask = new Uint8Array(16).fill(255); mask[0] = 0;
    expect(applyRefineEdgeResult(editor, { mask, width: 8, height: 2, decontaminatedRgba: null }, 'newLayer')).toBe(true);
    const result = editor.activeLayer!.raster!;
    expect(result.format).toBe('rgba16');
    expect([result.pixel(0, 0)[3], result.pixel(1, 0), result.pixel(7, 1)]).toEqual([0, LEFT, RIGHT]);
  });
});

describe('an 8-bit result of 16-bit layers is said once per document', () => {
  const merging = (raster: Raster): EditorSession => {
    const editor = session(raster), layer = editor.document!.layers[0]!;
    editor.services = { flatten: async (document) => flattenDocument(document), bakeLiveMask: async () => null };
    editor.document = { ...editor.document!, layers: [layer, { ...layer, id: 'second', name: 'Second' }] };
    editor.setActiveLayer('second');
    return editor;
  };

  it('after Merge Down and Copy Merged, not a second time', async () => {
    const editor = merging(halves(8, 2));
    await copyMergedSelection(editor, new InMemoryPixelClipboard());
    const first = editor.eightBitNotice;
    expect(first?.documentId).toBe('document');
    await editor.mergeLayers(trimToAlpha);
    expect(editor.document!.layers).toHaveLength(1);
    expect(editor.eightBitNotice).toBe(first);
    const other = merging(halves(8, 2));
    await other.mergeLayers(trimToAlpha);
    expect(other.eightBitNotice?.documentId).toBe('document');
  });

  it('not for 8-bit layers', async () => {
    const editor = merging(Raster.fromPixels(8, 2, 4, halves(8, 2).toPixels()));
    await copyMergedSelection(editor, new InMemoryPixelClipboard());
    await editor.mergeLayers(trimToAlpha);
    expect(editor.eightBitNotice).toBeNull();
  });
});
