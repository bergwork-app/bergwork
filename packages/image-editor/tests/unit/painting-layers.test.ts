import { afterEach, expect, it, vi } from 'vitest';
import { newLayer, type Layer } from '../../src/core/document';
import { makeTransform } from '../../src/core/geometry';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { maskTransform, PRO_DOCUMENT_LIMITS } from '../../src/core/document';
import { beginBrushStroke, finishBrushStroke } from '../../src/core/brush/commands';
import { BrushRasterWorker } from '../../src/core/brush/workerClient';
import { beginSpotHealing, cancelSpotHealing, finishSpotHealing } from '../../src/core/heal';
import { beginRetouch, commitRetouch, updateRetouch, WarpStroke } from '../../src/core/retouch';
import { createMainThreadKernelClient } from '../../src/workers/kernelClient';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const gray = (width: number, height: number) => Raster.fromPixels(width, height, 4, new Uint8Array(width * height * 4).fill(255));
const settings = { diameter: 10, hardness: 0.5, strength: 1 };

/** A 40 × 40 layer left of the middle of a 100 × 80 canvas. Its attached mask, and the mask of its smart filters, hide the left half. */
function smallMaskedLayer() {
  const session = new EditorSession();
  session.createNewProject(100, 80);
  const id = session.insertRaster(gray(40, 40), 'Small', { x: 30, y: 40 });
  const pixels = Uint8Array.from({ length: 1600 }, (_, i) => i % 40 < 20 ? 0 : 255);
  const mask = { raster: Raster.fromPixels(40, 40, 1, pixels), enabled: true, placement: null, linked: true };
  session.replaceDocument({ ...session.document!, layers: session.document!.layers.map((layer) =>
    layer.id === id ? { ...layer, mask, filterMask: mask } as Layer : layer) });
  /** The value of an attached mask at a point of the document. */
  const at = (name: 'mask' | 'filterMask', x: number, y: number) => {
    const layer = session.layer(id)!, { raster } = layer[name]!, { origin, size } = maskTransform(layer);
    return raster.pixel(Math.floor((x - origin.x) * raster.width / size.width), Math.floor((y - origin.y) * raster.height / size.height))[0];
  };
  return { session, id, at };
}

it.each(['smudge', 'blur', 'liquify', 'brush', 'spotHealing'] as const)('%s leaves the masks of a small layer where they were', async (tool) => {
  const { session, id, at } = smallMaskedLayer();
  session.tool = tool === 'brush' || tool === 'spotHealing' ? tool : 'smear' as never;
  if (tool === 'brush') { beginBrushStroke(session, { x: 5, y: 40 }); finishBrushStroke(session); }
  else if (tool === 'spotHealing') {
    beginSpotHealing(session, { x: 7, y: 40 }, { diameter: 12, hardness: 1, kernels: createMainThreadKernelClient() });
    await finishSpotHealing(session);
  } else {
    beginRetouch(session, { x: 25, y: 40 }, tool, settings);
    updateRetouch(session, [{ x: 40, y: 40 }]);
    commitRetouch(session);
  }
  expect(session.layer(id)!.raster!.width).toBeGreaterThan(40);
  for (const name of ['mask', 'filterMask'] as const) {
    expect([at(name, 12, 25), at(name, 28, 55), at(name, 32, 25), at(name, 48, 55)]).toEqual([0, 0, 255, 255]);
  }
});

it.each(['text', 'vector', 'embedded', 'fill'] as const)('says that a %s layer cannot be painted instead of dropping the stroke', (kind) => {
  const session = new EditorSession();
  session.createNewProject(100, 80);
  const layer = newLayer({ id: 'own', name: 'Own', kind, transform: makeTransform({ x: 10, y: 10 }, { width: 40, height: 20 }),
    ...(kind === 'fill' ? {} : { raster: gray(40, 20) }) } as never) as Layer;
  session.replaceDocument({ ...session.document!, layers: [...session.document!.layers, layer] });
  session.selectLayer('own');
  for (const start of [
    () => { session.tool = 'brush'; return beginBrushStroke(session, { x: 20, y: 20 }); },
    () => { session.tool = 'spotHealing'; return beginSpotHealing(session, { x: 20, y: 20 }); },
    () => { session.tool = 'smear' as never; return beginRetouch(session, { x: 20, y: 20 }, 'blur', settings).length || null; },
  ]) {
    session.lastEditBlocker = null;
    expect(start()).toBeNull();
    expect(session.lastEditBlocker).toMatchObject({ code: 'layer-not-pixels', layerId: 'own' });
    expect(session.layer('own')).toBe(layer);
  }
});

it('smudges a layer shown at half its size without stripes from the neighbouring rows', () => {
  // The picture depends on the row only, so a horizontal stroke must not change anything.
  const size = 200, pixels = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i++) pixels.set([Math.floor(i / size), 255 - Math.floor(i / size), Math.floor(i / size) % 2 * 200, 255], i * 4);
  const raster = Raster.fromPixels(size, size, 4, pixels);
  const stroke = new WarpStroke(raster, makeTransform({ x: 0, y: 0 }, { width: 100, height: 100 }), 'smudge', { diameter: 40, hardness: 0.9, strength: 1 });
  stroke.addPoints([{ x: 40, y: 50 }, { x: 60, y: 50 }]);
  const result = stroke.finish().toPixels();
  let worst = 0;
  for (let i = 0; i < result.length; i++) worst = Math.max(worst, Math.abs(result[i]! - pixels[i]!));
  expect(worst).toBeLessThanOrEqual(1);
});

class FakeWorker {
  static all: FakeWorker[] = [];
  readonly messages: { type: string }[] = [];
  onmessage: unknown = null;
  onerror: unknown = null;
  constructor() { FakeWorker.all.push(this); }
  postMessage(message: { type: string }): void { this.messages.push(message); }
  addEventListener(): void { /* no answers */ }
  terminate(): void { /* nothing runs */ }
}

it('sends nothing of a cancelled stroke to the workers of the next one', () => {
  vi.stubGlobal('Worker', FakeWorker);
  vi.useFakeTimers();
  FakeWorker.all = [];
  const layer = newLayer({ id: 'a', name: 'a', kind: 'pixel', raster: null, transform: makeTransform({ x: 0, y: 0 }, { width: 50, height: 50 }) }) as Layer;
  const stroke = BrushRasterWorker.create({ layer, canvas: { width: 50, height: 50 },
    settings: { diameter: 10, hardness: 1, opacity: 1, red: 0, green: 0, blue: 0, mode: 'paint' } } as never,
  { width: 50, height: 50, sourceRect: { x: 0, y: 0, width: 50, height: 50 }, source: null, mapping: { a: 1, b: 0, c: 0, d: 1, tx: 0, ty: 0 } } as never)!;
  stroke.addSettled([{ x0: 1, y0: 1, x1: 9, y1: 9 } as never]);
  stroke.cancel();
  vi.advanceTimersByTime(500);
  expect(FakeWorker.all.flatMap((worker) => worker.messages.map((message) => message.type))).toEqual(['init', 'cancel']);
});

it('heals with one worker, however many strokes there are', () => {
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.all = [];
  const session = new EditorSession();
  session.createNewProject(60, 60);
  session.insertRaster(gray(60, 60), 'Photo');
  session.tool = 'spotHealing';
  for (let n = 0; n < 5; n++) {
    expect(beginSpotHealing(session, { x: 30, y: 30 }, { diameter: 8, hardness: 1 })).not.toBeNull();
    cancelSpotHealing(session);
  }
  expect(FakeWorker.all).toHaveLength(1);
});

it('paints and heals an image of more than 100 megapixels and 30,000 pixels in width', async () => {
  const session = new EditorSession({ flatten: async () => Raster.blank(1, 1, 4), bakeLiveMask: async () => null, limits: PRO_DOCUMENT_LIMITS });
  const width = 32_000, height = 4_000;
  session.createDocument(width, height);
  session.insertRaster(Raster.blank(width, height, 4).withRegion(0, 0, 256, 256, new Uint8Array(256 * 256 * 4).fill(200)), 'Wide');
  session.tool = 'brush';
  expect(beginBrushStroke(session, { x: 40, y: 40 })).not.toBeNull();
  expect(finishBrushStroke(session)).not.toBeNull();
  session.tool = 'spotHealing';
  beginSpotHealing(session, { x: 128, y: 128 }, { diameter: 10, hardness: 1, seed: 1, kernels: createMainThreadKernelClient() });
  await finishSpotHealing(session);
  expect(session.errorMessage).toBeNull();
  expect(session.history.undoName).toBe('Spot Healing');
}, 30_000);

it('expands a retouch target to a wide Pro canvas', () => {
  const session = new EditorSession({ limits: PRO_DOCUMENT_LIMITS, bakeLiveMask: async () => null, flatten: async () => gray(1, 1) });
  session.createDocument(32_000, 10);
  session.insertRaster(gray(10, 10), 'Small');
  session.tool = 'blur';
  beginRetouch(session, { x: 16_000, y: 5 }, 'blur', settings);
  expect(updateRetouch(session, [{ x: 16_005, y: 5 }]).length).toBeGreaterThan(0);
  commitRetouch(session);
});

it('does not read swapped hidden layers or disabled masks for an All Layers stamp', async () => {
  const { cloneSample } = await import('../../src/core/brush/clone');
  const { finishCloneInWorker } = await import('../../src/core/brush/cloneWorkerClient');
  const { getBrushSettings } = await import('../../src/core/brush/commands');
  const { session } = smallMaskedLayer();
  const layer = session.activeLayer!;
  const active = { ...layer, mask: { ...layer.mask!, enabled: false }, filterMask: null } as Layer;
  const hidden = { ...layer, id: 'hidden', raster: gray(40, 40), visible: false } as Layer;
  const document = { ...session.document!, layers: [hidden, active] };
  const mask = vi.spyOn(active.mask!.raster, 'tiles', 'get');
  const pixels = vi.spyOn(hidden.raster!, 'tiles', 'get');
  vi.stubGlobal('Worker', FakeWorker);
  FakeWorker.all = [];
  const clone = cloneSample(document, active, { width: 1, height: 1 }, true);
  finishCloneInWorker({ layer: active, canvas: document, settings: getBrushSettings(session), clone }, []);
  expect.soft(pixels).not.toHaveBeenCalled();
  expect.soft(mask).not.toHaveBeenCalled();
  expect(FakeWorker.all[0]!.messages[0]).toMatchObject({ document: { layers: [{ id: active.id }] } });
});
