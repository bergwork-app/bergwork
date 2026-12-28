import { expect, it } from 'vitest';
import { cropDocument, resizeCanvas, resizeImage } from '../../src/core/canvasOps';
import { newLayer, renderedPlacement, type CanvasDocument, type TextLayer } from '../../src/core/document';
import { apply, makeTransform, pixelToDocument, roundedDrag, type LayerTransform } from '../../src/core/geometry';
import { duplicateSelectedLayers } from '../../src/core/layerClipboard';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { readArchive, writeArchive } from '../../src/io/project';
import { readPsdDocument } from '../../src/io/psd/reader';
import { writePsdDocument } from '../../src/io/psd/writer';
import { DEFAULT_HOOKS } from '../../src/render/hooks';

// Text of a Photoshop file shows a ready-made picture until it is edited. The picture is not where the frame is.
const FRAME = makeTransform({ x: 40, y: 50 }, { width: 80, height: 24 }), PICTURE = makeTransform({ x: 43, y: 58 }, { width: 70, height: 12 });
const picture = Raster.fromPixels(70, 12, 4, new Uint8Array(70 * 12 * 4).fill(255));
const text = () => newLayer({ id: 'text', name: 'Samstag', kind: 'text', text: 'Samstag', raster: picture, transform: FRAME, renderedTransform: PICTURE });
/** A plain picture lying exactly under the letters: whatever happens to the whole canvas has to happen to both alike. */
const twin = () => newLayer({ id: 'twin', name: 'Twin', raster: picture, transform: PICTURE });
const document = (): CanvasDocument => ({ id: 'd', width: 200, height: 160, resolution: 72, layers: [text(), twin()], selection: null });
/** Where the four corners of the picture lie, so that a turned mirror image counts as what it looks like. */
const round = (t: LayerTransform | null) => t && [[0, 0], [70, 0], [70, 12], [0, 12]].map(([x, y]) => apply(pixelToDocument(t, 70, 12), { x: x!, y: y! }))
  .map((point) => [point.x, point.y].map((value) => Math.round(value * 1e6) / 1e6 + 0));
/** The picture of the start with its corner at (x, y). */
const at = (x: number, y: number, more: Partial<LayerTransform> = {}) => round({ ...PICTURE, origin: { x, y }, ...more });
const letters = (doc: CanvasDocument) => round(DEFAULT_HOOKS.transform(doc.layers.find((layer) => layer.kind === 'text')!));
const start = round(PICTURE);
function open(layers = [text()]): EditorSession {
  const session = new EditorSession({ flatten: async () => picture, bakeLiveMask: async () => null } as never);
  session.installProject({ ...document(), layers }, 'text', 'Plakat');
  return session;
}
function inSession(doc: CanvasDocument, change: (session: EditorSession) => void): CanvasDocument {
  const session = open(doc.layers as never);
  change(session);
  return session.document!;
}
/** The canvas (session) and the exports (hooks) have to agree. */
function shown(session: EditorSession) {
  const layer = session.document!.layers.find((candidate) => candidate.kind === 'text')!;
  expect(round(session.displayedTransform(layer))).toEqual(letters(session.document!));
  return letters(session.document!);
}

it.each<[string, (doc: CanvasDocument) => CanvasDocument]>([
  ['crop', (doc) => cropDocument(doc, { x: 10, y: 20, width: 120, height: 90 })],
  ['canvas size', (doc) => resizeCanvas(doc, 260, 200, 8)],
  ['flipping the canvas', (doc) => inSession(doc, (session) => session.flipCanvas(true))],
  ['flipping the canvas upside down', (doc) => inSession(doc, (session) => session.flipCanvas(false))],
  ['turning the canvas', (doc) => inSession(doc, (session) => session.rotateCanvas(true))],
])('imported text keeps its place in the picture: %s', (_name, change) => {
  const changed = change(document());
  expect(letters(changed)).toEqual(round(changed.layers.find((layer) => layer.id === 'twin')!.transform));
  expect(letters(changed)).not.toEqual(start);
});

it('moves with the mouse, the arrow keys and the fields, already while dragging, and back', () => {
  const session = open();
  session.beginTransform();
  session.previewTransform({ ...session.transformEdit!.draft, origin: { x: 60, y: 45 } });
  expect(round(session.displayedTransform(session.activeLayer!))).toEqual(at(63, 53));
  session.commitTransform();
  expect(shown(session)).toEqual(at(63, 53));
  session.nudgeLayer(-10, 3);
  expect(shown(session)).toEqual(at(53, 56));
  session.undo(); session.undo();
  expect(shown(session)).toEqual(start);
  session.redo();
  expect(shown(session)).toEqual(at(63, 53));
});

it('turns and flips about the middle of its frame', () => {
  const session = open();
  session.flipLayers(true);
  expect(shown(session)).toEqual(at(47, 58, { flipX: true }));
  session.undo();
  session.beginTransform();
  session.previewTransform({ ...session.transformEdit!.draft, rotation: 180 });
  session.commitTransform();
  expect(shown(session)).toEqual(at(47, 54, { rotation: 180 }));
});

it('moves and flips inside a folder', () => {
  const session = open([newLayer({ id: 'folder', name: 'Folder', kind: 'group', transform: makeTransform({ x: 0, y: 0 }, { width: 200, height: 160 }) }),
    { ...text(), parentId: 'folder' }, { ...twin(), parentId: 'folder' }]);
  const same = () => { const { layers } = session.document!; expect(shown(session)).toEqual(round(layers.find((layer) => layer.id === 'twin')!.transform)); };
  session.selectLayer('folder');
  session.nudgeLayer(7, -4);
  expect(shown(session)).toEqual(at(50, 54));
  same();
  session.flipLayers(true);
  expect(shown(session)).not.toEqual(at(50, 54));
  same();
});

it('is saved where it was moved to, and a duplicate lies exactly on it', async () => {
  const session = open();
  session.nudgeLayer(20, -5);
  const moved = at(63, 53);
  const { blob } = writeArchive(session.document!, 'Plakat', 'text', session.history.exportState());
  const loaded = await readArchive(blob, async () => { throw new Error('no other codec'); });
  expect(letters(loaded.document)).toEqual(moved);
  const again = open(loaded.document.layers as never);
  again.nudgeLayer(1, 1);
  expect(shown(again)).toEqual(at(64, 54));
  duplicateSelectedLayers(again);
  const places = again.document!.layers.map((layer) => round(again.displayedTransform(layer)));
  expect(places).toEqual([at(64, 54), at(64, 54)]);
});

it('goes to a Photoshop file where it was moved to, letters and frame, and comes back the same', () => {
  const session = open();
  session.nudgeLayer(20, -5);
  const first = readPsdDocument(writePsdDocument(session.document!).bytes).document.layers[0] as TextLayer;
  expect(round(renderedPlacement(first))).toEqual(at(63, 53));
  // The frame of point text hangs on the first baseline; it used to climb by one line with every export.
  expect(first.transform.origin.x).toBeCloseTo(60, 3);
  expect(first.transform.origin.y).toBeCloseTo(45, 3);
});

it('deletes cropped pixels of imported text where the letters are', () => {
  const cropped = cropDocument(document(), { x: 80, y: 0, width: 120, height: 160 }, { deletePixels: true });
  const [letter, plain] = ['text', 'twin'].map((id) => cropped.layers.find((layer) => layer.id === id)!.raster!.toPixelsNative());
  expect([...letter!]).toEqual([...plain!]);
});

it('image size draws the text anew at its new size, as before', () => {
  const layer = resizeImage(document(), 400, 320, 72).layers.find((candidate) => candidate.kind === 'text') as TextLayer;
  expect(layer.raster).toBeNull();
  expect(renderedPlacement(layer)).toBeNull();
});

it.each([['move', { origin: { x: 13, y: 21 } }], ['rotate', { rotation: 34 }],
  ['resize', { origin: { x: 13, y: 21 }, size: { width: 117, height: 47 }, rotation: 34 }]] as const)('a drag rounds only what it changes: %s', (kind, change) => {
  const uneven = makeTransform({ x: 12.6, y: 21.2 }, { width: 117, height: 46.8 }, { rotation: 33.7 });
  expect(roundedDrag(kind, uneven)).toEqual({ ...uneven, ...change });
});
