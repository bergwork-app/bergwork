import { expect, it } from 'vitest';
import { cropDocument, resizeCanvas } from '../../src/core/canvasOps';
import type { CanvasDocument, Layer } from '../../src/core/document';
import { maskTransform } from '../../src/core/document';
import { Raster } from '../../src/core/raster';
import { beginPixelMove, beginSelectionTransform, finishPixelMove, movePixels } from '../../src/core/selectionCommands';
import { EditorSession } from '../../src/core/session';

/** A picture with a guide on its left and its upper edge and an artboard exactly around it. */
function picture(): EditorSession {
  const session = new EditorSession();
  session.createNewProject(100, 80);
  session.insertRaster(Raster.fromPixels(40, 20, 4, new Uint8Array(3200).fill(255)), 'Picture', { x: 40, y: 45 });
  session.replaceDocument({ ...session.document!, layers: session.document!.layers.filter((layer) => layer.name === 'Picture'),
    guides: [{ id: 'v', orientation: 'vertical', position: 20 }, { id: 'h', orientation: 'horizontal', position: 35 }],
    artboards: [{ id: 'board', name: 'Board', rect: { x: 20, y: 35, width: 40, height: 20 }, background: { red: 1, green: 1, blue: 1, alpha: 1 }, colorLabel: 'none' }] });
  return session;
}
const flipped = (horizontally: boolean) => (doc: CanvasDocument) => {
  const session = new EditorSession();
  session.installProject(doc, doc.layers[0]!.id, 'Flip');
  session.flipCanvas(horizontally);
  return session.document!;
};
it.each<[string, (doc: CanvasDocument) => CanvasDocument, 'left' | 'right', 'top' | 'bottom']>([
  ['crop from the top and the left', (doc) => cropDocument(doc, { x: 13, y: 25, width: 60, height: 50 }), 'left', 'top'],
  ['larger canvas', (doc) => resizeCanvas(doc, 161, 120, 8), 'left', 'top'],
  ['smaller canvas', (doc) => resizeCanvas(doc, 70, 60, 4), 'left', 'top'],
  ['flip horizontally', flipped(true), 'right', 'top'],
  ['flip vertically', flipped(false), 'left', 'bottom'],
])('guides and artboards stay on the picture: %s', (_name, change, side, edge) => {
  const before = picture().document!, after = change(before);
  const { origin, size } = after.layers.find((layer) => layer.name === 'Picture')!.transform;
  expect(origin).not.toEqual(before.layers[0]!.transform.origin);
  expect(after.guides).toEqual([{ id: 'v', orientation: 'vertical', position: origin.x + (side === 'right' ? size.width : 0) },
    { id: 'h', orientation: 'horizontal', position: origin.y + (edge === 'bottom' ? size.height : 0) }]);
  expect(after.artboards![0]!.rect).toEqual({ ...origin, ...size });
  expect(before.guides!.map((guide) => guide.position)).toEqual([20, 35]);
});

it.each(['drag', 'transform'] as const)('masks stay where they were when moved pixels make the layer larger: %s', (way) => {
  const session = new EditorSession();
  session.createNewProject(100, 80);
  const id = session.insertRaster(Raster.fromPixels(40, 40, 4, new Uint8Array(6400).fill(255)), 'Small', { x: 30, y: 40 });
  // Hides the left half of the layer, 10 to 30 in the document.
  const mask = { raster: Raster.fromPixels(40, 40, 1, Uint8Array.from({ length: 1600 }, (_, i) => i % 40 < 20 ? 0 : 255)), enabled: true, placement: null, linked: true };
  session.replaceDocument({ ...session.document!, selection: { mask: Raster.fromPixels(10, 10, 1, new Uint8Array(100).fill(255)), x: 40, y: 30, antialiased: false },
    layers: session.document!.layers.map((layer) => layer.id === id ? { ...layer, mask, filterMask: mask } as Layer : layer) });
  session.selectLayer(id);
  session.tool = 'move';
  if (way === 'drag') {
    expect(beginPixelMove(session)).toBe(true);
    movePixels(session, 35, 0);
    expect(finishPixelMove(session)).toBe(true);
  } else {
    expect(beginSelectionTransform(session)).toBe(true);
    const { draft } = session.transformEdit!;
    session.previewTransform({ ...draft, origin: { x: draft.origin.x + 35, y: draft.origin.y } });
    session.commitTransform();
  }
  const layer = session.layer(id)!, { origin, size } = maskTransform(layer);
  expect(size.width).toBe(75);
  for (const { raster } of [layer.mask!, layer.filterMask!]) {
    const at = (x: number) => raster.pixel(Math.floor((x - origin.x) * raster.width / size.width), Math.floor((25 - origin.y) * raster.height / size.height))[0];
    expect([at(12), at(28), at(32), at(48), at(70)]).toEqual([0, 0, 255, 255, 255]);
  }
});
