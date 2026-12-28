/** "Remove" with its result on a new layer works on the visible picture, not only on the active layer. */
import { describe, expect, it } from 'vitest';
import { applyContentAwareFill, beginContentAwareFill, cancelContentAwareFill, contentFillState, previewContentAwareFill } from '../../src/core/contentFill';
import { createMainThreadKernelClient } from '../../src/workers/kernelClient';
import type { CanvasDocument, Layer } from '../../src/core/document';
import { newLayer } from '../../src/core/document';
import { AI_MAX_PIXELS } from '../../src/core/genai/models';
import { Raster } from '../../src/core/raster';
import { apply, pixelToDocument } from '../../src/core/geometry';
import { rectangleSelection } from '../../src/core/selectionOps';
import { EditorSession } from '../../src/core/session';
import { documentWithPreviewLayer, pictureUpTo, resultAnchor, type VisiblePictureReader } from '../../src/core/visiblePicture';
import { cpuCompositeRegion, cpuCompositeView } from '../../src/render/cpuRender';

const SIZE = 48, BLUE = [40, 90, 200, 255], RED = [220, 30, 20, 255];
const readVisible: VisiblePictureReader = (document, width, height, view) => cpuCompositeView(document, width, height, view);
type Box = readonly [x: number, y: number, side: number];

function photo(objects: readonly Box[], color = BLUE): Raster {
  const pixels = new Uint8Array(SIZE * SIZE * 4);
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    const hit = objects.some(([ox, oy, side]) => x >= ox && y >= oy && x < ox + side && y < oy + side);
    pixels.set(hit ? RED : color, (y * SIZE + x) * 4);
  }
  return Raster.fromPixels(SIZE, SIZE, 4, pixels);
}

function open(objects: readonly Box[]): EditorSession {
  const session = new EditorSession(); session.createDocument(SIZE, SIZE);
  session.insertRaster(photo(objects), 'Photo', { x: SIZE / 2, y: SIZE / 2 });
  return session;
}

/** Stands in for the fill kernel: the selection takes the colour next to it, as it was handed over. */
const inputs: Uint8Array[] = [];
const kernels = createMainThreadKernelClient();
kernels.contentFill = (rgba, _stride, mask, _maskStride, width, height) => {
  inputs.push(rgba.slice());
  const result = rgba.slice();
  let from = -1;
  for (let y = 1; y < height - 1 && from < 0; y++) for (let x = 1; x < width - 1; x++) {
    const i = y * width + x;
    if (!mask[i] && mask[i + 1] && rgba[i * 4 + 3] === 255) { from = i; break; }
  }
  for (let i = 0; i < mask.length; i++) if (mask[i]) result.set(rgba.subarray(from * 4, from * 4 + 4), i * 4);
  return Object.assign(Promise.resolve(result), { id: 1 });
};

async function remove(session: EditorSession, [x, y, side]: Box): Promise<boolean> {
  session.replaceDocument({ ...session.document!, selection: rectangleSelection({ x: x - 2, y: y - 2, width: side + 4, height: side + 4 }, session.document!, false) });
  if (!beginContentAwareFill(session, { kernels, readVisible })) return false;
  return applyContentAwareFill(session, { newLayer: true });
}

const picture = (document: CanvasDocument) => cpuCompositeRegion(document, { x: 0, y: 0, width: SIZE, height: SIZE });
function at(document: CanvasDocument, x: number, y: number): number[] {
  const i = (y * SIZE + x) * 4; return Array.from(picture(document).slice(i, i + 4));
}
function patchLayer(session: EditorSession, index: number, change: Partial<Layer>): void {
  const layers = session.document!.layers.slice(); layers[index] = { ...layers[index]!, ...change } as Layer;
  session.replaceDocument({ ...session.document!, layers });
}

describe('Remove works on the visible picture', () => {
  it('removes a second object while the first result is the active layer, one undo step each', async () => {
    const first: Box = [8, 8, 6], second: Box = [30, 28, 6], session = open([first, second]);
    const undo = session.history.undoCount;
    expect(await remove(session, first)).toBe(true);
    expect(session.activeLayer!.name).toBe('Removed');
    expect(at(session.document!, 11, 11)).toEqual(BLUE);
    expect(at(session.document!, 33, 31)).toEqual(RED);
    expect(await remove(session, second)).toBe(true);
    expect(at(session.document!, 33, 31)).toEqual(BLUE);
    expect(at(session.document!, 11, 11)).toEqual(BLUE);
    expect(session.document!.layers).toHaveLength(3);
    expect(session.history.undoCount).toBe(undo + 2);
    session.undo();
    expect(at(session.document!, 33, 31)).toEqual(RED);
    expect(at(session.document!, 11, 11)).toEqual(BLUE);
  });

  it('works on the first result when the same place is removed again', async () => {
    const box: Box = [16, 16, 8], session = open([box]);
    await remove(session, box);
    inputs.length = 0;
    await remove(session, box);
    expect(Array.from(inputs[0]!.slice((20 * SIZE + 20) * 4, (20 * SIZE + 20) * 4 + 4))).toEqual(BLUE);
    expect(at(session.document!, 20, 20)).toEqual(BLUE);
  });

  it.each([
    ['rotated', { origin: { x: 0, y: 0 }, size: { width: SIZE, height: SIZE }, rotation: 90, flipX: false, flipY: false }],
    ['turned by 30° and enlarged', { origin: { x: -24, y: -24 }, size: { width: SIZE * 2, height: SIZE * 2 }, rotation: 30, flipX: false, flipY: false }],
    ['reduced and mirrored', { origin: { x: 6, y: 6 }, size: { width: 36, height: 36 }, rotation: 0, flipX: true, flipY: false }],
  ])('puts both results in place on a %s photo', async (_name, place) => {
    const objects: Box[] = [[16, 18, 5], [28, 26, 5]], session = open(objects);
    const transform = { ...session.activeLayer!.transform, ...place }, toDocument = pixelToDocument(transform, SIZE, SIZE);
    patchLayer(session, 0, { transform });
    const scale = place.size.width / SIZE, side = Math.ceil(5 * scale * 1.5);
    const centers = objects.map(([x, y, s]) => apply(toDocument, { x: x + s / 2, y: y + s / 2 })).map((p) => [Math.floor(p.x), Math.floor(p.y)] as const);
    for (const [x, y] of centers) expect(at(session.document!, x, y)).toEqual(RED);
    for (const [x, y] of centers) expect(await remove(session, [x - Math.floor(side / 2), y - Math.floor(side / 2), side])).toBe(true);
    const pixels = picture(session.document!);
    let red = 0;
    for (let i = 0; i < pixels.length; i += 4) if (pixels[i + 3]! > 0 && pixels[i]! > 100) red++;
    expect(red).toBe(0);
    for (const [x, y] of centers) expect(at(session.document!, x, y)).toEqual(BLUE);
    expect(session.document!.layers).toHaveLength(3);
  });

  it.each([
    ['opacity', { opacity: 0.5 }],
    ['blend mode', { blendMode: 'multiply' as const }],
    ['opacity and fill', { opacity: 0.8, fillOpacity: 0.6 }],
    ['mask', { mask: { raster: Raster.fromPixels(1, 1, 1, Uint8Array.of(128)), enabled: true } as never }],
  ])('does not apply the %s of the photo twice', async (_name, change) => {
    const box: Box = [20, 20, 6], session = open([]);
    patchLayer(session, 0, { raster: photo([], [230, 200, 90, 255]) } as Partial<Layer>);
    session.insertRaster(photo([box]), 'Top', { x: SIZE / 2, y: SIZE / 2 });
    patchLayer(session, 1, change as Partial<Layer>);
    const around = at(session.document!, 5, 5);
    expect(at(session.document!, 23, 23)).not.toEqual(around);
    await remove(session, box);
    expect(at(session.document!, 23, 23)).toEqual(around);
    expect(at(session.document!, 5, 5)).toEqual(around);
  });

  it('puts the result above a folder that has its own opacity', async () => {
    const box: Box = [20, 20, 6], session = open([]);
    patchLayer(session, 0, { raster: photo([], [230, 200, 90, 255]) } as Partial<Layer>);
    session.insertRaster(photo([box]), 'Top', { x: SIZE / 2, y: SIZE / 2 });
    const folder = newLayer({ id: 'folder', name: 'Folder', kind: 'group', opacity: 0.5, transform: session.activeLayer!.transform });
    const [below, top] = session.document!.layers as [Layer, Layer];
    session.replaceDocument({ ...session.document!, layers: [below, folder, { ...top, parentId: 'folder' } as Layer] });
    const around = at(session.document!, 5, 5);
    await remove(session, box);
    expect(at(session.document!, 23, 23)).toEqual(around);
    expect(session.activeLayer!.parentId).toBeNull();
  });

  it('leaves out layers above the active one and keeps a clipping stack together', () => {
    const session = open([]);
    session.insertRaster(photo([]), 'Clipped', { x: 24, y: 24 });
    session.insertRaster(photo([]), 'Above', { x: 24, y: 24 });
    const [base, clipped, above] = session.document!.layers as [Layer, Layer, Layer];
    patchLayer(session, 1, { maskSourceId: base.id });
    const document = session.document!;
    expect(resultAnchor(document.layers, base).id).toBe(clipped.id);
    expect(resultAnchor(document.layers, above).id).toBe(above.id);
    expect(pictureUpTo(document, document.layers[1]!).layers.map((layer) => layer.name)).toEqual(['Photo', 'Clipped']);
  });

  it('shows the result on the canvas only until it is applied or cancelled', async () => {
    const box: Box = [16, 16, 8], session = open([box]);
    session.replaceDocument({ ...session.document!, selection: rectangleSelection({ x: 14, y: 14, width: 12, height: 12 }, session.document!, false) });
    beginContentAwareFill(session, { kernels, readVisible });
    await previewContentAwareFill(session);
    expect(contentFillState(session)!.phase).toBe('ready');
    expect(at(documentWithPreviewLayer(session, session.document!), 20, 20)).toEqual(BLUE);
    expect(at(session.document!, 20, 20)).toEqual(RED);
    cancelContentAwareFill(session);
    expect(documentWithPreviewLayer(session, session.document!)).toBe(session.document);
    expect(session.document!.layers).toHaveLength(1);
  });

  it('still fills only the active layer without a new layer', async () => {
    const box: Box = [16, 16, 8], session = open([box]);
    await remove(session, box);
    session.replaceDocument({ ...session.document!, selection: rectangleSelection({ x: 2, y: 2, width: 6, height: 6 }, session.document!, false) });
    inputs.length = 0;
    beginContentAwareFill(session, { kernels });
    await applyContentAwareFill(session);
    expect(inputs[0]!.slice(0, 4)).toEqual(new Uint8Array(4)); // the clear part of the "Removed" layer, not the photo
    expect(session.document!.layers).toHaveLength(2);
  });
});

it('takes phone photos with 12 megapixels', () => {
  expect(4032 * 3024).toBeLessThanOrEqual(AI_MAX_PIXELS);
  expect(4080 * 3072).toBeLessThanOrEqual(AI_MAX_PIXELS);
});
