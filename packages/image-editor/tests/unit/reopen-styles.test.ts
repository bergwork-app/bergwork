import { afterEach, describe, expect, it, vi } from 'vitest';
import { defaultEffect, KINDS } from '../../src/app/layerStylesFeature';
import { defaultAdjustment } from '../../src/core/adjustments';
import { ALL_ADJUSTMENT_KINDS, newLayer, type Layer } from '../../src/core/document';
import { defaultLiveFilter, type LiveFilterKind } from '../../src/core/filters/live';
import { Raster } from '../../src/core/raster';
import { close, maskPixels, open, picture, reopen, type CanvasApp } from './canvasApp';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const FILTERS: readonly LiveFilterKind[] = ['gaussianBlur', 'motionBlur', 'noise', 'lensCorrection', 'unsharpMask', 'smartSharpen',
  'highPass', 'denoise', 'vignette', 'bloom', 'tonalContrast', 'progressiveBlur', 'rgbSplit'];
const WIDTH = 96, HEIGHT = 72;

type App = CanvasApp;
const layerWith = (change: (layer: Layer, app: App) => Partial<Layer>) => (app: App) => {
  const session = app.editor.session;
  session.createNewProject(WIDTH, HEIGHT, 'Style');
  const id = session.insertRaster(picture(), 'Picture');
  const layer = session.layer(id)!;
  const changes = change(layer, app);
  session.edit('Style', () => session.replaceDocument({ ...session.document!,
    layers: session.document!.layers.map((item) => item.id === id ? { ...item, ...changes } as Layer : item) }));
};
const mask = (raster: Raster) => ({ raster, enabled: true, linked: true, placement: null });

const cases: Record<string, (app: App) => void> = {};
for (const kind of KINDS) cases[`style ${kind}`] = layerWith((_, app) => ({ effects: [defaultEffect(kind, app.editor.session)] }));
for (const kind of FILTERS) cases[`filter ${kind}`] = layerWith(() => {
  const filter = defaultLiveFilter(kind);
  return { filters: [filter.kind === 'lensCorrection' ? { ...filter, distortion: 30 } : filter] };
});
for (const kind of ALL_ADJUSTMENT_KINDS) cases[`adjustment ${kind}`] = (app) => {
  layerWith((_, value) => ({ effects: [defaultEffect('dropShadow', value.editor.session)] }))(app);
  const session = app.editor.session;
  session.edit('Adjust', () => session.replaceDocument({ ...session.document!, layers: [...session.document!.layers,
    newLayer({ id: 'adjustment', name: kind, kind: 'adjustment', transform: session.document!.layers[0]!.transform,
      adjustment: defaultAdjustment(kind, session.foregroundColor, session.backgroundColor) })] }));
};
cases['shadow with a layer mask'] = layerWith((_, app) => ({
  effects: [defaultEffect('dropShadow', app.editor.session)], mask: mask(maskPixels(64, 48)) }));
cases['filter with a filter mask'] = layerWith(() => ({
  filters: [defaultLiveFilter('gaussianBlur')], filterMask: mask(maskPixels(64, 48)) }));
cases['style on a filtered layer'] = layerWith((_, app) => ({
  filters: [defaultLiveFilter('bloom')], effects: [defaultEffect('stroke', app.editor.session)], filterMask: mask(maskPixels(64, 48)) }));
cases['group with mask, shadow and multiply'] = (app) => {
  const session = app.editor.session;
  session.createNewProject(WIDTH, HEIGHT, 'Group');
  const first = session.insertRaster(picture(), 'One'), second = session.insertRaster(picture(40, 30, 90), 'Two');
  const transform = { ...session.layer(first)!.transform };
  const group = newLayer({ id: 'group', name: 'Group', kind: 'group', transform, blendMode: 'multiply',
    effects: [defaultEffect('dropShadow', session)],
    mask: { ...mask(maskPixels(WIDTH, HEIGHT)), placement: { ...transform, origin: { x: 0, y: 0 }, size: { width: WIDTH, height: HEIGHT } } } });
  session.edit('Group', () => session.replaceDocument({ ...session.document!, layers: [
    ...session.document!.layers.map((item) => item.id === first || item.id === second ? { ...item, parentId: group.id } as Layer : item), group] }));
};

describe.each([['normal memory', undefined], ['almost no memory', 1]] as const)('reopened projects with %s', (_, budget) => {
  it.each(Object.keys(cases))('shows and exports %s as before', async (name) => {
    let app = await open();
    cases[name]!(app);
    await app.settle();
    const before = app.shown;
    const exported = Array.from((await app.editor.exportFiles(app.editor.exportRequest('png')))[0]!.bytes);
    expect(before).not.toBeNull();
    app = await reopen(app, budget);
    expect(app.editor.session.document!.layers.some((layer) => layer.raster?.hasSwappedTiles)).toBe(budget !== undefined);
    await app.settle();
    expect(app.shown).toEqual(before);
    // The next frames must not lose the style again, whatever memory does in between.
    for (let round = 0; round < 3; round++) {
      app.forget(); app.view.redraw(); app.frame();
      expect(app.shown).not.toBeNull();
      await app.settle();
      expect(app.shown).toEqual(before);
    }
    expect(Array.from((await app.editor.exportFiles(app.editor.exportRequest('png')))[0]!.bytes)).toEqual(exported);
    expect(app.reportError).not.toHaveBeenCalled();
    close(app);
  });
});
