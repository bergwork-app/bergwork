import { expect, it } from 'vitest';
import { cropDocument, resizeCanvas, resizeImage } from '../../src/core/canvasOps';
import { newLayer, type CanvasDocument, type Layer } from '../../src/core/document';
import { corners, makeTransform, type LayerTransform } from '../../src/core/geometry';
import { rotateCanvasDocument } from '../../src/core/imageCommands';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { straightenDocument } from '../../src/core/straighten';

const coverage = Raster.fromPixels(4, 2, 1, Uint8Array.of(255, 255, 0, 0, 255, 0, 0, 0));
/** Both masks of the layer have the same pixels at the same place, so they must stay together whatever moves the layer. */
function document(placement: LayerTransform | null, transform = makeTransform({ x: 10, y: 20 }, { width: 40, height: 30 })): CanvasDocument {
  const mask = { raster: coverage, enabled: true, linked: true, placement };
  return { id: 'doc', width: 100, height: 80, resolution: 72, selection: null,
    layers: [newLayer({ id: 'layer', name: 'Layer', transform, mask, filterMask: mask, raster: Raster.fromPixels(4, 3, 4, new Uint8Array(48).fill(255)) })] };
}
const inSession = (change: (session: EditorSession) => void) => (doc: CanvasDocument): CanvasDocument => {
  const session = new EditorSession();
  session.installProject(doc, 'layer', 'Masks');
  change(session);
  return session.document!;
};
const operations: Record<string, (doc: CanvasDocument) => CanvasDocument> = {
  'image size': (doc) => resizeImage(doc, 50, 120, 72),
  'canvas size': (doc) => resizeCanvas(doc, 160, 120, 4),
  crop: (doc) => cropDocument(doc, { x: 15, y: 25, width: 50, height: 40 }),
  'crop that deletes pixels': (doc) => cropDocument(doc, { x: 15, y: 25, width: 20, height: 10 }, { deletePixels: true }),
  'rotate canvas': (doc) => rotateCanvasDocument(doc, true),
  straighten: (doc) => straightenDocument(doc, 7),
  'flip canvas': inSession((session) => session.flipCanvas(true)),
  'flip layer': inSession((session) => session.flipLayers(false)),
  'move, turn and scale the layer': inSession((session) => {
    session.beginTransform();
    session.previewTransform({ ...session.transformEdit!.draft, origin: { x: 30, y: 5 }, size: { width: 60, height: 20 }, rotation: 30 });
    session.commitTransform();
  }),
};
const place = (layer: Layer, kind: 'mask' | 'filterMask') => corners(layer[kind]!.placement ?? layer.transform)
  .flatMap((point) => [Math.round(point.x * 1000) / 1000, Math.round(point.y * 1000) / 1000]);

it.each(Object.keys(operations))('a placed smart-filter mask goes along with its layer: %s', (name) => {
  const doc = document(makeTransform({ x: 20, y: 25 }, { width: 24, height: 12 }));
  const layer = operations[name]!(doc).layers[0]!;
  expect(layer.filterMask!.raster).toBe(coverage);
  expect(place(layer, 'filterMask')).toEqual(place(layer, 'mask'));
  expect(place(layer, 'filterMask')).not.toEqual(place(doc.layers[0]!, 'filterMask'));
});

it.each(Object.keys(operations))('a smart-filter mask over the whole layer keeps covering it: %s', (name) => {
  const layer = operations[name]!(document(null)).layers[0]!;
  expect(layer.filterMask!.placement).toBeNull();
});

it('image size bakes the turn of a layer into its pixels but not into the filter mask', () => {
  const doc = document(null, makeTransform({ x: 30, y: 25 }, { width: 40, height: 30 }, { rotation: 90 }));
  const before = place(doc.layers[0]!, 'filterMask'), layer = resizeImage(doc, 200, 160, 72).layers[0]!;
  expect(layer.transform.rotation).toBe(0);
  expect(place(layer, 'filterMask')).toEqual(before.map((value) => value * 2));
});
