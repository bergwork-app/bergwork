import { afterEach, expect, it, vi } from 'vitest';
import { defaultEffect } from '../../src/app/layerStylesFeature';
import { newLayer, type Layer } from '../../src/core/document';
import { defaultLiveFilter } from '../../src/core/filters/live';
import { installPainting } from '../../src/app/paintingFeature';
import { EditorSession } from '../../src/core/session';
import { TileCache } from '../../src/core/storage';
import { RasterResidency } from '../../src/core/storage/rasterTiles';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';
import { RecoveryStore } from '../../src/platform/recovery';
import { SoftwareCompositor } from '../../src/render/softwareCompositor';
import { documentFromTransfer, documentToTransfer } from '../../src/core/transfer';
import { Raster } from '../../src/core/raster';
import { close, maskPixels, open, picture, reopen, type CanvasApp } from './canvasApp';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function shadowed(app: CanvasApp, width: number, height: number, name = 'Shadow'): void {
  const session = app.editor.session;
  session.createNewProject(width + 40, height + 40, name);
  const id = session.insertRaster(picture(width, height), 'Picture');
  session.edit('Style', () => session.replaceDocument({ ...session.document!, layers: session.document!.layers.map((layer) => layer.id === id
    ? { ...layer, effects: [defaultEffect('dropShadow', session)],
      mask: { raster: maskPixels(width, height), enabled: true, linked: true, placement: null } } as Layer : layer) }));
}
const paint = (app: CanvasApp) => {
  const event = { pointerId: 1, button: 0, pointerType: 'mouse', clientX: 130, clientY: 100, altKey: false, shiftKey: false, ctrlKey: false,
    metaKey: false, preventDefault() {}, getCoalescedEvents: () => [] } as unknown as PointerEvent;
  const input = app.view as unknown as Record<'onPointerDown' | 'onPointerUp', (event: PointerEvent) => void>;
  input.onPointerDown(event); input.onPointerUp(event);
};
const pixels = (app: CanvasApp) => app.editor.session.document!.layers.map((layer) => layer.raster?.id);

it('shows a large photo with a shadow and a mask when only a part of it fits into memory', async () => {
  let app = await open();
  shadowed(app, 1500, 1100);
  await app.settle();
  const before = app.shown;
  app = await reopen(app, 512 * 1024);
  expect(app.editor.session.document!.layers.some((layer) => layer.raster?.hasSwappedTiles)).toBe(true);
  await app.settle();
  expect(app.shown).toEqual(before);
  expect(app.reportError).not.toHaveBeenCalled();
  close(app);
});

it('never leaves the picture of another project on the canvas, not even for one frame', async () => {
  let app = await open();
  shadowed(app, 64, 48);
  await app.settle();
  app = await reopen(app, 1);
  await app.settle();
  const styled = app.shown, tab = app.editor.workspace.current;
  app.editor.newCanvasTab(200, 20);
  app.editor.session.insertRaster(picture(200, 20, 120), 'Other');
  await app.settle();
  const other = app.shown;
  expect(other).not.toEqual(styled);
  app.editor.workspace.select(tab.id);
  app.frame();
  expect(app.shown).not.toEqual(other);
  await app.settle();
  expect(app.shown).toEqual(styled);
  close(app);
});

it('stops after three attempts, says so once and shows no foreign picture when drawing keeps failing', async () => {
  const app = await open({ features: [installPainting] });
  shadowed(app, 64, 48);
  app.editor.newCanvasTab(200, 20);
  app.editor.session.insertRaster(picture(200, 20, 120), 'Other');
  await app.settle();
  const other = app.shown, composite = vi.spyOn(SoftwareCompositor.prototype, 'composite').mockImplementation(() => { throw new Error('broken'); });
  app.editor.workspace.select(app.editor.workspace.tabs[0]!.id);
  await app.settle();
  expect(composite.mock.calls.length).toBeLessThanOrEqual(6);
  expect(app.shown).toBeNull();
  expect(app.shown).not.toEqual(other);
  expect(app.reportError).toHaveBeenCalledOnce();
  expect(app.editor.ui.getState().dialog).toMatchObject({ kind: 'alert' });
  // Nobody can paint on a canvas that shows nothing.
  app.editor.ui.setState({ dialog: null });
  app.editor.session.selectTool('brush');
  const layers = pixels(app);
  paint(app);
  await app.settle();
  expect(pixels(app)).toEqual(layers);
  expect(app.reportError).toHaveBeenCalledOnce();
  // The next frame that works brings everything back.
  composite.mockRestore();
  app.view.redraw();
  await app.settle();
  expect(app.shown).not.toBeNull();
  paint(app);
  await app.settle();
  expect(pixels(app)).not.toEqual(layers);
  close(app);
});

it('draws the other layers and reports once when stored pixels cannot be read', async () => {
  let app = await open();
  shadowed(app, 64, 48);
  app = await reopen(app, 1);
  vi.spyOn(RasterResidency.prototype, 'ensureResidentRegions').mockRejectedValue(new Error('scratch is gone'));
  await app.settle();
  expect(app.shown).not.toBeNull();
  const reported = app.reportError.mock.calls.length;
  expect(reported).toBeGreaterThan(0);
  for (let round = 0; round < 3; round++) { app.view.redraw(); await app.settle(); }
  expect(app.reportError).toHaveBeenCalledTimes(reported);
  close(app);
});

it('says so when a project without any pixels cannot be drawn', async () => {
  const app = await open();
  app.editor.session.createNewProject(40, 30, 'Empty');
  vi.spyOn(SoftwareCompositor.prototype, 'composite').mockImplementation(() => { throw new Error('broken'); });
  await app.settle();
  app.view.redraw();
  await app.settle();
  expect(app.reportError).toHaveBeenCalledOnce();
  expect(app.editor.ui.getState().dialog).toMatchObject({ kind: 'alert' });
  close(app);
});

it('keeps filter masks when an operation runs in the worker', async () => {
  const app = await open(), session = app.editor.session;
  shadowed(app, 64, 48);
  const raster = maskPixels(64, 48);
  const document = { ...session.document!, layers: session.document!.layers.map((layer) =>
    ({ ...layer, filterMask: { raster, enabled: true, linked: true, placement: null } }) as Layer) };
  const back = documentFromTransfer(structuredClone(documentToTransfer(document)));
  expect(back.layers[0]!.filterMask!.raster).toBeInstanceOf(Raster);
  expect(back.layers[0]!.filterMask!.raster.toPixels()).toEqual(raster.toPixels());
  close(app);
});

it.each(['filter mask', 'group mask'] as const)('exports a %s in full detail before the canvas ever drew it', async (kind) => {
  const prepare = (app: CanvasApp) => {
    shadowed(app, 160, 120);
    const session = app.editor.session, fine = { raster: Raster.fromPixels(160, 120, 1, Uint8Array.from({ length: 160 * 120 },
      (_, index) => (index % 160 >> 1) % 2 ? 255 : 0)), enabled: true, linked: true, placement: null };
    session.edit('Mask', () => session.replaceDocument({ ...session.document!, layers: session.document!.layers.flatMap((layer) =>
      !layer.raster ? [layer] : kind === 'filter mask'
        ? [{ ...layer, effects: [], mask: null, filters: [defaultLiveFilter('gaussianBlur')], filterMask: fine } as Layer]
        : [{ ...layer, effects: [], mask: null, parentId: 'group' } as Layer,
          newLayer({ id: 'group', name: 'Group', kind: 'group', transform: layer.transform, mask: { ...fine, placement: layer.transform } })]) }));
  };
  const picture = async (app: CanvasApp) => Array.from((await app.editor.exportFiles(app.editor.exportRequest('png')))[0]!.bytes);
  let app = await open();
  prepare(app);
  const before = await picture(app);
  // No frame runs in between: drawing would bring the pixels into memory and hide a missing load.
  app = await reopen(app, 1);
  expect(await picture(app)).toEqual(before);
  close(app);
});

it('lets the tools work when the computer has no renderer at all', async () => {
  const app = await open({ features: [installPainting] });
  shadowed(app, 64, 48);
  app.view.gpu = null;
  await app.settle();
  app.editor.session.selectTool('brush');
  const layers = pixels(app);
  paint(app);
  await app.settle();
  expect(pixels(app)).not.toEqual(layers);
  close(app);
});

it('keeps the overview of every layer in memory while the recovery copy is written, and recovers filter masks', async () => {
  const scratchHost = new MemoryScratchHost(), residency = new RasterResidency(new TileCache(scratchHost, 1));
  const session = new EditorSession(), raster = maskPixels(300, 40);
  session.createNewProject(300, 40, 'Recovery');
  session.insertRaster(picture(300, 40), 'Picture');
  session.replaceDocument({ ...session.document!, layers: session.document!.layers.map((layer) => (layer.raster
    ? { ...layer, filters: [defaultLiveFilter('gaussianBlur')], filterMask: { raster, enabled: true, linked: true, placement: null } } : layer) as Layer) });
  const store = new RecoveryStore(scratchHost);
  await store.putState({ id: 'one', name: 'Recovery', savedAt: 1, document: session.document!, activeLayerId: null,
    history: session.history.exportState() }, residency);
  const layer = session.document!.layers.find((item) => item.raster)!;
  for (const stored of [layer.raster!, layer.filterMask!.raster]) {
    expect(stored.hasSwappedTiles).toBe(true);
    expect(stored.reducedCopy!.hasSwappedTiles).toBe(false);
  }
  const [record] = await new RecoveryStore(scratchHost).previous();
  const recovered = (await store.recover(record!, residency)).document.layers.find((item) => item.raster)!.filterMask!;
  const lease = await residency.ensureResident([recovered.raster]);
  expect(recovered.raster.toPixels()).toEqual(maskPixels(300, 40).toPixels());
  lease.release();
});

it('never shows an empty tile while a raster is still being stored', async () => {
  const scratchHost = new MemoryScratchHost(), write = scratchHost.write.bind(scratchHost), seen: string[] = [];
  const raster = picture(600, 40, 7), changed = new Uint8Array(256 * 40 * 4).fill(9);
  const watched = [raster, raster.withTileUpdates([{ index: 1, tile: changed }])];
  vi.spyOn(scratchHost, 'write').mockImplementation(async (key, bytes, options) => {
    for (const item of watched) for (let index = 0; index < 3; index++) seen.push(item.tileResidency(index));
    // A tile still in memory must be its own, not the one it replaces.
    if (watched[1]!.tileResidency(1) === 'resident') expect(watched[1]!.tiles[1]![0]).toBe(9);
    await write(key, bytes, options);
  });
  const residency = new RasterResidency(new TileCache(scratchHost, 1));
  await residency.manage(watched[1]!);
  expect(seen.length).toBeGreaterThan(0);
  expect(seen).not.toContain('zero');
});
