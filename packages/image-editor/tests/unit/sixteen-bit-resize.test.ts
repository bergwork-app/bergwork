// A 16-bit picture turned plain white at Image Size (Smooth, Nearest, or a turned layer) and at Distort, and quietly became 8-bit: the
// kernels took 255 for the brightest value everywhere (code review 2026-12-26). Every way through them keeps the depth and the tones now.
import { describe, expect, it } from 'vitest';
import { resizeImage } from '../../src/core/canvasOps';
import { distortLayer, warpRasterTrimmed } from '../../src/core/distort';
import { newLayer, type CanvasDocument } from '../../src/core/document';
import { LAYER_SAMPLINGS, makeTransform } from '../../src/core/geometry';
import { Raster } from '../../src/core/raster';

const W = 300, H = 40; // more than one tile wide
const tone = (x: number, y: number) => [4_000 + x * 180, 60_000 - x * 150, 20_000 + y * 700, 65_535 - y * 500] as const;
const sixteen = () => {
  const data = new Uint16Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(tone(x, y), (y * W + x) * 4);
  return Raster.fromPixels(W, H, 4, data, { format: 'rgba16' });
};
const eight = () => {
  const data = new Uint8Array(W * H * 4);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) data.set(tone(x, y).map((value) => Math.round(value / 257)), (y * W + x) * 4);
  return Raster.fromPixels(W, H, 4, data);
};
const place = makeTransform({ x: 20, y: 30 }, { width: W, height: H });
const document = (raster: Raster, change = {}): CanvasDocument => ({ id: 'doc', width: 340, height: 100, resolution: 72, selection: null,
  layers: [newLayer({ id: 'photo', name: 'Photo', raster, transform: { ...place, ...change } })] });

/** The 16-bit result has its depth, and its tones are those of the same picture in 8 bits. */
function sameTones(deep: Raster, plain: Raster) {
  expect(deep.format).toBe('rgba16');
  expect([deep.width, deep.height]).toEqual([plain.width, plain.height]);
  const a = deep.toPixels16(), b = plain.toPixels();
  let worst = 0, fine = 0;
  for (let at = 0; at < b.length; at++) {
    if (b[at - at % 4 + 3]! < 40) continue; // hardly anything there: the 8-bit tone is a guess
    worst = Math.max(worst, Math.abs(a[at]! / 257 - b[at]!));
    if (a[at]! % 257) fine++;
  }
  expect(worst, 'against the picture in 8 bits').toBeLessThan(3.5);
  expect(fine, 'tones between the 256 steps').toBeGreaterThan(b.length / 4);
}

describe('a 16-bit picture keeps its tones and its depth', () => {
  for (const sampling of LAYER_SAMPLINGS) for (const [state, change] of [['', {}], [', turned', { rotation: 12 }], [', mirrored', { flipX: true }]] as const) {
    it.each([510, 170])(`Image Size to %i px, ${sampling}${state}`, (width) => {
      const size = (raster: Raster) => resizeImage(document(raster, change), width, width / 3.4, 72, sampling).layers[0]!.raster!;
      sameTones(size(sixteen()), size(eight()));
    });
  }

  it('Distort, on the layer and in the worker\'s kernel', () => {
    const corners = [{ x: 20, y: 30 }, { x: 330, y: 20 }, { x: 300, y: 80 }, { x: 40, y: 75 }];
    const layer = (raster: Raster) => distortLayer(document(raster).layers[0]!, place, corners).raster!;
    sameTones(layer(sixteen()), layer(eight()));
    sameTones(warpRasterTrimmed(sixteen(), place, corners).raster, warpRasterTrimmed(eight(), place, corners).raster);
  });
});
