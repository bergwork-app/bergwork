// Click test 2026-12-26: after Image Size the frame of a star grew, the star itself stayed small in its top left corner. Whatever the
// document goes through (size, canvas, crop, turn, mirror), a shape is drawn where the picture around it has it: every pixel
// of the result is compared with the point of the original it came from.
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { cropDocument, resizeCanvas, resizeImage } from '../../src/core/canvasOps';
import { compositeRegion } from '../../src/core/composite';
import { newLayer, type CanvasDocument, type Layer } from '../../src/core/document';
import { makeTransform, type LayerTransform, type Point } from '../../src/core/geometry';
import { rotateCanvasDocument } from '../../src/core/imageCommands';
import type { LayerShape, VectorPath, VectorStyle } from '../../src/core/model';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { primitivePaths, VectorRasterCache } from '../../src/core/vector';
import { vectorCompositeHooks } from '../../src/render/vectorRasterCache';
import { loadTextEngine, type TextEngine } from '../../src/text';

const WIDTH = 240, HEIGHT = 160;
const black = { red: 0, green: 0, blue: 0 };
const filled: VectorStyle = { schemaVersion: 1, fill: { kind: 'solid', schemaVersion: 1, color: black }, stroke: null };
const stroked: VectorStyle = { schemaVersion: 1, fill: null, stroke: { color: black, width: 12, alignment: 'center', cap: 'butt', join: 'miter' } };
const corner = (x: number, y: number) => ({ anchor: { x, y }, in: { x, y }, out: { x, y }, kind: 'corner' as const });
const freePath: VectorPath = { schemaVersion: 1, closed: true, fillRule: 'nonzero', points: [corner(0, 0), corner(90, 20), corner(60, 70), corner(20, 50)] };

const SHAPES: Record<string, { shape: LayerShape | null; style: VectorStyle }> = {
  rectangle: { shape: { schemaVersion: 1, kind: 'Rectangle', ...black, cornerRadius: 0, cornerRadii: [4, 22, 4, 22] }, style: filled },
  ellipse: { shape: { schemaVersion: 1, kind: 'Ellipse', ...black, cornerRadius: 0 }, style: filled },
  star: { shape: { schemaVersion: 1, kind: 'Star', ...black, cornerRadius: 0, sides: 5, innerRatio: 0.45 }, style: filled },
  line: { shape: { schemaVersion: 1, kind: 'Line', ...black, cornerRadius: 0, lineWidth: 12 }, style: stroked },
  path: { shape: null, style: filled },
};
const FRAME: Partial<Record<string, { width: number; height: number }>> = { line: { width: 90, height: 24 } };

function shaped(name: string, change: Partial<LayerTransform> = {}): CanvasDocument {
  const { shape, style } = SHAPES[name]!, size = FRAME[name] ?? { width: 90, height: 70 };
  const layer = newLayer({ id: name, name, kind: 'vector', raster: null, sourceShape: shape, style,
    paths: shape ? primitivePaths(shape, size.width, size.height) : [freePath],
    transform: { ...makeTransform({ x: 60, y: 40 }, size), ...change } });
  return { id: 'doc', width: WIDTH, height: HEIGHT, resolution: 72, layers: [layer], selection: null };
}

describe('a shape stays in its frame through a change of the whole image', () => {
  let engine: TextEngine;
  beforeAll(async () => { engine = await loadTextEngine({ wasmUrl: path.resolve('node_modules/canvaskit-wasm/bin/canvaskit.wasm') }); });
  afterAll(() => engine.dispose());

  function drawn(document: CanvasDocument): (point: Point) => boolean {
    const cache = new VectorRasterCache(engine); cache.prepare(document.layers, 1);
    const hooks = vectorCompositeHooks(cache);
    const { rgba } = compositeRegion(document, { x: 0, y: 0, width: document.width, height: document.height }, {
      transform: hooks.transform, maskPlacement: hooks.maskPlacement, blendMode: hooks.blendMode, raster: hooks.raster, maskRaster: hooks.maskRaster });
    return ({ x, y }) => x >= 0 && y >= 0 && x < document.width && y < document.height
      && rgba[(Math.floor(y) * document.width + Math.floor(x)) * 4 + 3]! > 127;
  }
  /** How much of the drawing lies where the original has it (1 = all): the area of both over the area of either. */
  function agreement(before: CanvasDocument, after: CanvasDocument, origin: (point: Point) => Point): number {
    const was = drawn(before), is = drawn(after);
    let both = 0, either = 0;
    for (let y = 0; y < after.height; y++) for (let x = 0; x < after.width; x++) {
      const now = is({ x, y }), then = was(origin({ x: x + 0.5, y: y + 0.5 }));
      if (now && then) both++;
      if (now || then) either++;
    }
    expect(either).toBeGreaterThan(100);
    return both / either;
  }

  const sizes = [['larger', 360, 240], ['smaller', 120, 80], ['wider only', 360, 160]] as const;
  const operations: Array<[string, (document: CanvasDocument) => CanvasDocument, (point: Point) => Point]> = [
    ...sizes.map(([name, width, height]): typeof operations[number] => [`Image Size ${name}`, (doc) => resizeImage(doc, width, height, 72),
      ({ x, y }) => ({ x: x * WIDTH / width, y: y * HEIGHT / height })]),
    ['Canvas Size', (doc) => resizeCanvas(doc, 300, 200, 4), ({ x, y }) => ({ x: x - 30, y: y - 20 })],
    ['Crop', (doc) => cropDocument(doc, { x: 80, y: 30, width: 120, height: 90 }), ({ x, y }) => ({ x: x + 80, y: y + 30 })],
    ['a quarter turn', (doc) => rotateCanvasDocument(doc, true), ({ x, y }) => ({ x: y, y: HEIGHT - x })],
    ['a mirrored canvas', (doc) => {
      const session = new EditorSession(); session.replaceDocument(doc); session.flipCanvas(true); return session.document!;
    }, ({ x, y }) => ({ x: WIDTH - x, y })],
  ];
  for (const name of Object.keys(SHAPES)) for (const [operation, run, origin] of operations) {
    for (const [state, change] of [['', {}], [', turned by 30°', { rotation: 30 }], [', mirrored', { flipX: true }]] as const) {
      it(`${operation}: ${name}${state}`, () => {
        const before = shaped(name, change);
        // One stroke width cannot follow a stretch in one direction: it takes the mean of both.
        expect(agreement(before, run(before), origin)).toBeGreaterThan(name === 'line' && operation.endsWith('wider only') ? 0.8 : 0.93);
      });
    }
  }

  it.each([['photo', false], ['photo with a cut-out', true]] as const)('a distorted %s goes along too', (_name, cut) => {
    const data = new Uint8Array(40 * 40 * 4).fill(255);
    const layer = newLayer({ id: 'photo', name: 'Photo', raster: Raster.fromPixels(40, 40, 4, data),
      transform: makeTransform({ x: 60, y: 40 }, { width: 90, height: 70 }),
      ...(cut ? { vectorMask: { schemaVersion: 1 as const, enabled: true, inverted: false, density: 1, feather: 0, paths: [freePath] } }
        : { warp: { kind: 'quad' as const, schemaVersion: 1 as const,
          corners: [{ x: 60, y: 40 }, { x: 170, y: 55 }, { x: 150, y: 120 }, { x: 50, y: 100 }] as [Point, Point, Point, Point] } }) });
    const before: CanvasDocument = { id: 'doc', width: WIDTH, height: HEIGHT, resolution: 72, layers: [layer], selection: null };
    const results = operations.map(([name, run, origin]) => [name, agreement(before, run(before), origin) > 0.93]);
    expect(results.filter(([, good]) => !good).map(([name]) => name)).toEqual([]);
  });

  // The left half of the frame is masked out; the mask has no place of its own, so it lies in the frame, turned with it.
  const half = () => {
    const bytes = new Uint8Array(90 * 70);
    for (let y = 0; y < 70; y++) bytes.fill(255, y * 90 + 45, (y + 1) * 90);
    return { raster: Raster.fromPixels(90, 70, 1, bytes), enabled: true, linked: true, placement: null };
  };
  const placedHalf = () => ({ ...half(), placement: { ...makeTransform({ x: 60, y: 40 }, { width: 90, height: 70 }), rotation: 30 } });
  for (const [where, mask] of [['in its frame', half], ['with its own place', placedHalf]] as const) {
    it.each(operations)(`%s: the mask of a turned shape, ${where}, hides the same half`, (_name, run, origin) => {
      const doc = shaped('rectangle', { rotation: 30 });
      const before = { ...doc, layers: [{ ...doc.layers[0]!, mask: mask() } as Layer] };
      expect(agreement(before, run(before), origin)).toBeGreaterThan(0.93);
    });

    it.each(operations)(`%s: the filter mask of a turned shape, ${where}, covers the same half`, (_name, run, origin) => {
      const doc = shaped('rectangle', { rotation: 30 });
      const covered = (document: CanvasDocument, name: 'mask' | 'filterMask') => ({ ...document,
        layers: [{ ...document.layers[0]!, mask: document.layers[0]![name], filterMask: null } as Layer] });
      const before = { ...doc, layers: [{ ...doc.layers[0]!, filterMask: mask() } as Layer] };
      // Drawn as the layer's mask, so its place can be seen without a filter.
      expect(agreement(covered(before, 'filterMask'), covered(run(before), 'filterMask'), origin)).toBeGreaterThan(0.93);
    });
  }

  it.each(['', 'turned', 'mirrored'] as const)('a picture cropped to a selection keeps its cut-out %s', (state) => {
    const raster = Raster.fromPixels(45, 35, 4, new Uint8Array(45 * 35 * 4).fill(255));
    const transform = { ...makeTransform({ x: 60, y: 40 }, { width: 90, height: 70 }), rotation: state === 'turned' ? 30 : 0, flipX: state === 'mirrored' };
    const layer = newLayer({ id: 'photo', name: 'Photo', raster, transform, crop: { rect: { x: 5, y: 5, width: 20, height: 22 }, feather: 0 } });
    const before: CanvasDocument = { id: 'doc', width: WIDTH, height: HEIGHT, resolution: 72, layers: [layer], selection: null };
    const results = operations.map(([name, run, origin]) => [name, agreement(before, run(before), origin)] as const);
    expect(results.filter(([, share]) => share < 0.93)).toEqual([]);
  });

  it('an upright shape stands on whole pixels, also one turned by a quarter', () => {
    for (const rotation of [0, 90]) {
      const { origin, size } = resizeImage(shaped('rectangle', { rotation }), 347, 231, 72).layers[0]!.transform;
      const [width, height] = rotation ? [size.height, size.width] : [size.width, size.height];
      const left = origin.x + (size.width - width) / 2, top = origin.y + (size.height - height) / 2;
      for (const edge of [left, top, width, height]) expect(edge).toBeCloseTo(Math.round(edge), 6);
    }
  });

  it('a text takes the new size in its type size, its box and its frame', () => {
    const style = { schemaVersion: 1 as const, fontFamily: 'Inter', fontStyle: 'normal' as const, fontWeight: 400, fontSize: 20,
      color: black, tracking: 0, kerning: 'metric' as const, leading: 24, baselineShift: 0, features: {}, axes: {} };
    const text = newLayer({ id: 'text', name: 'Text', kind: 'text', text: 'Hello', runs: [{ from: 0, to: 5, style }], paragraphs: [],
      box: { width: 100, height: 40 }, raster: Raster.fromPixels(100, 40, 4, new Uint8Array(100 * 40 * 4)),
      transform: { ...makeTransform({ x: 30, y: 50 }, { width: 100, height: 40 }), rotation: 30 } });
    const doc: CanvasDocument = { id: 'doc', width: WIDTH, height: HEIGHT, resolution: 72, layers: [text], selection: null };
    const next = resizeImage(doc, 480, 320, 72).layers[0]!;
    if (next.kind !== 'text') throw new Error('no text');
    expect(next.runs[0]!.style).toMatchObject({ fontSize: 40, leading: 48 });
    expect(next.box!.width).toBeCloseTo(200);
    expect(next.box!.height).toBeCloseTo(80);
    expect(next.transform.rotation).toBeCloseTo(30);
    expect(next.transform.size.width).toBeCloseTo(200);
    expect(next.transform.origin.x).toBeCloseTo(60);
    // A type size is in points: twice the resolution, with twice the pixels or with the same, keeps the text as the picture has it.
    for (const [width, points] of [[480, 20], [240, 10]] as const) {
      const print = resizeImage(doc, width, width / 1.5, 144, width === 240 ? false : 'High quality').layers[0]!;
      expect(print.kind === 'text' && print.runs[0]!.style).toMatchObject({ fontSize: points, leading: points * 1.2 });
    }
  });
});
