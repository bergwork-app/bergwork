import { afterEach, describe, expect, it, vi } from 'vitest';
import { installAdjustments } from '../../src/app/adjustmentsFeature';
import { installArtboards } from '../../src/app/artboardFeature';
import { installCanvasOps } from '../../src/app/canvasOpsFeature';
import { installObjectSelection } from '../../src/app/objsel/install';
import { installPainting, paintState } from '../../src/app/paintingFeature';
import { installRetouch } from '../../src/app/retouchFeature';
import { installSelection } from '../../src/app/selectionFeature';
import { installWarp } from '../../src/app/warpFeature';
import { levelsEditState, updateLevelsEdit } from '../../src/core/adjust/editing';
import { defaultLevels } from '../../src/core/adjustments';
import { applyContentAwareFill } from '../../src/core/contentFill';
import type { Layer } from '../../src/core/document';
import { filterEditState } from '../../src/core/filters/editing';
import { defaultLiveFilter } from '../../src/core/filters/live';
import { commitGradient } from '../../src/core/gradient';
import { Raster } from '../../src/core/raster';
import { encodePng } from '../../src/io/png';
import { sha256Hex } from '../../src/io/sha256';
import { rectangleSelection } from '../../src/core/selectionOps';
import type { Tool } from '../../src/core/session';
import { close, maskPixels, open, picture, reopen, type CanvasApp } from './canvasApp';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const FEATURES = [installCanvasOps, installSelection, installPainting, installRetouch, installAdjustments, installWarp,
  installArtboards, installObjectSelection];
const OPTIONS = { features: FEATURES, size: { width: 130, height: 90 } };
const WIDTH = 300, HEIGHT = 120; // two tiles, so a tool can miss some of them

const layerPicture = (index: number) => picture(WIDTH - index * 4, HEIGHT - index * 4, index * 40);
/** As after File > Open: the project keeps the original file of a layer that was never changed. */
function imported(index: number): Raster {
  const raster = layerPicture(index), bytes = encodePng(raster.toPixels(), raster.width, raster.height, 4);
  return Raster.fromPixels(raster.width, raster.height, 4, raster.toPixels(), { source: { bytes, mime: 'image/png', sha256: sha256Hex(bytes) } });
}

/** Four layers: hidden, masked with a live filter, clipped, and the picture on top that the tools change. */
async function project(untouched: boolean): Promise<CanvasApp> {
  const app = await open(OPTIONS), session = app.editor.session;
  session.createNewProject(WIDTH, HEIGHT, 'Tools');
  const ids = ['Hidden', 'Masked', 'Clipped', 'Top'].map((name, index) =>
    session.insertRaster(untouched ? imported(index) : layerPicture(index), name));
  const mask = (seed: number) => ({ raster: maskPixels(WIDTH - 4, HEIGHT - 4, seed), enabled: true, linked: true, placement: null });
  session.edit('Prepare', () => session.replaceDocument({ ...session.document!, layers: session.document!.layers.map((layer) =>
    layer.id === ids[0] ? { ...layer, visible: false } as Layer
      : layer.id === ids[1] ? { ...layer, mask: mask(0.6), filterMask: { ...mask(0.4), placement: { ...layer.transform, origin: { x: 20, y: 10 }, size: { width: 200, height: 90 } } }, filters: [defaultLiveFilter('gaussianBlur')] } as Layer
        : layer.id === ids[2] ? { ...layer, maskSourceId: ids[1]! } as Layer : layer) }));
  session.selectLayer(ids[3]!);
  await app.settle();
  return app;
}

type Pointer = { alt?: boolean };
/** A drag on the canvas from one document point to another, one frame per event as in the app. */
async function drag(app: CanvasApp, tool: Tool, from: [number, number], to: [number, number], { alt = false }: Pointer = {}): Promise<void> {
  const { editor, view } = app, session = editor.session;
  if (session.tool !== tool) session.selectTool(tool);
  await app.settle();
  const event = (x: number, y: number) => {
    const point = session.viewport.viewPoint({ x, y }, session.document!);
    return { pointerId: 1, button: 0, pointerType: 'mouse', clientX: point.x, clientY: point.y, altKey: alt, shiftKey: false,
      ctrlKey: false, metaKey: false, pressure: 0.5, preventDefault() {}, getCoalescedEvents: () => [] } as unknown as PointerEvent;
  };
  const input = view as unknown as Record<'onPointerDown' | 'onPointerMove' | 'onPointerUp', (event: PointerEvent) => void>;
  input.onPointerDown(event(...from)); app.frame();
  for (const part of [0.3, 0.7, 1]) {
    input.onPointerMove(event(from[0] + (to[0] - from[0]) * part, from[1] + (to[1] - from[1]) * part)); app.frame();
  }
  input.onPointerUp(event(...to));
  await app.settle();
}
const run = async (app: CanvasApp, command: string) => {
  const feature = app.editor.features[command];
  expect(feature?.enabled(), `${command} is available`).toBe(true);
  feature!.run();
  await app.settle();
};
const select = (app: CanvasApp) => app.editor.session.edit('Select', () => app.editor.session.replaceDocument({
  ...app.editor.session.document!, selection: rectangleSelection({ x: 120, y: 30, width: 150, height: 60 }, { width: WIDTH, height: HEIGHT }) }));
const only = (app: CanvasApp, name: string) => app.editor.session.selectLayer(
  app.editor.session.document!.layers.find((layer) => layer.name === name)!.id);

const actions: Record<string, (app: CanvasApp) => Promise<unknown>> = {
  'move tool': (app) => drag(app, 'move', [200, 60], [240, 80]),
  'magic wand': (app) => drag(app, 'wand', [270, 60], [270, 60]),
  'marquee': (app) => drag(app, 'marquee', [20, 20], [280, 100]),
  'crop': async (app) => { app.editor.session.selectTool('crop'); app.editor.session.cropDeletePixels = true;
    await drag(app, 'crop', [30, 20], [280, 100]); return pressEnter(app); },
  'brush': (app) => drag(app, 'brush', [60, 30], [280, 90]),
  'spot healing': (app) => drag(app, 'spotHealing', [245, 60], [265, 66]),
  'clone stamp': async (app) => { await drag(app, 'cloneStamp', [60, 50], [60, 50], { alt: true }); await drag(app, 'cloneStamp', [235, 50], [275, 70]); },
  'blur tool': (app) => drag(app, 'blur', [235, 50], [275, 80]),
  'gradient': async (app) => { await drag(app, 'gradient', [20, 20], [280, 100]); commitGradient(app.editor.session); },
  'eyedropper': (app) => drag(app, 'eyedropper', [270, 60], [270, 60]),
  'smudge': async (app) => { paintState(app.editor.session).smearMode = 'smudge'; await drag(app, 'blur', [235, 50], [275, 80]); },
  'warp': (app) => drag(app, 'warp', [2, 2], [60, 60]),
  'rotate canvas': (app) => run(app, 'rotateCanvasClockwise'),
  'flip canvas': async (app) => { app.editor.session.flipCanvas(true); },
  'load layer selection': (app) => run(app, 'loadLayerSelection'),
  'load mask selection': (app) => { only(app, 'Masked'); return run(app, 'loadMaskSelection'); },
  'fill': (app) => run(app, 'fillForeground'),
  'clear': (app) => run(app, 'clearSelection'),
  'invert': (app) => run(app, 'invert'),
  'cut and paste': async (app) => { await run(app, 'cut'); await run(app, 'paste'); },
  'copy merged and paste': async (app) => { await run(app, 'copyMerged'); await run(app, 'paste'); },
  'layer via copy': (app) => run(app, 'layerViaCopy'),
  'expand selection': (app) => run(app, 'expandSelection'),
  'levels': async (app) => { await run(app, 'levels');
    const levels = defaultLevels();
    await updateLevelsEdit(app.editor.session, { ...levels, ranges: levels.ranges.map((range) => ({ ...range, gamma: 1.6 })) });
    await pressEnter(app); },
  'gaussian blur': async (app) => { await run(app, 'gaussianBlur'); await pressEnter(app); },
  'content-aware fill': async (app) => { app.editor.session.replaceDocument({ ...app.editor.session.document!,
    selection: rectangleSelection({ x: 246, y: 40, width: 20, height: 20 }, { width: WIDTH, height: HEIGHT }) });
  await run(app, 'contentAwareFill'); await applyContentAwareFill(app.editor.session); },
  'merge down': (app) => app.editor.mergeLayers(),
  'bake live filters': (app) => { only(app, 'Masked'); return app.editor.session.applyLayerLiveFilters(); },
};
const SELECTED = new Set(['fill', 'clear', 'cut and paste', 'copy merged and paste', 'layer via copy', 'expand selection']);
const pressEnter = async (app: CanvasApp) => {
  const event = { key: 'Enter' } as KeyboardEvent;
  app.editor.keyHandlers.some((handler) => handler(event));
  await vi.waitFor(() => expect(filterEditState(app.editor.session) ?? levelsEditState(app.editor.session)).toBeNull(), { timeout: 10_000 });
};

/** Everything a person would notice: names, places and pixels of layers, masks and the selection, and the color. */
async function outcome(app: CanvasApp) {
  await app.settle();
  const session = app.editor.session, pixels = (raster: Raster | null | undefined) => raster && sum(raster.toPixels());
  return session.runHydrated('document', () => ({
    color: session.foregroundColor,
    selection: session.selection && [session.selection.x, session.selection.y, pixels(session.selection.mask)],
    layers: session.document!.layers.map((layer) => ({ name: layer.name, transform: layer.transform, warp: layer.warp, filters: layer.filters,
      raster: pixels(layer.raster), mask: pixels(layer.mask?.raster), filterMask: pixels(layer.filterMask?.raster),
      filterMaskPlacement: layer.filterMask?.placement })) }));
}
function sum(bytes: Uint8Array): string {
  let a = 1, b = 0;
  for (const byte of bytes) { a = (a + byte) % 65521; b = (b + a) % 65521; }
  return `${bytes.length}:${a}:${b}`;
}

describe('tools and commands on a project that was just opened', () => {
  // The original file of an untouched layer takes another way through saving and opening than changed pixels.
  it.each(Object.keys(actions))('%s', async (name) => {
    vi.spyOn(Math, 'random').mockReturnValue(0.25);
    let expected: Awaited<ReturnType<typeof outcome>> | null = null;
    for (const [state, budget] of [['never closed', undefined], ['changed', undefined], ['changed', 1], ['untouched', 1]] as const) {
      const way = `${state}, ${budget ? 'almost no memory' : 'normal memory'}`;
      let app = await project(state === 'untouched');
      if (state !== 'never closed') {
        app = await reopen(app, budget, OPTIONS);
        only(app, 'Top');
      }
      if (SELECTED.has(name)) select(app);
      const before = await outcome(app);
      await actions[name]!(app);
      const after = await outcome(app);
      expect(app.reportError.mock.calls, way).toEqual([]);
      expect(app.editor.session.errorMessage, way).toBeNull();
      expect(app.editor.ui.getState().dialog?.kind, way).not.toBe('alert');
      if (expected) expect(after, way).toEqual(expected);
      else expect(after, 'the action changes something').not.toEqual(before);
      expected ??= after;
      close(app);
    }
  });
});

it('loads the full worker input for an expanded brush layer or a selection', async () => {
  const app = await project(false);
  try {
    const { editor, view } = app, session = editor.session;
    session.selectTool('brush');
    const dab = () => view.tools.brush!.hydrationBounds?.({ session, pixel: { x: 20, y: 25 } } as import('../../src/ui/canvas/tools').ToolContext);
    expect.soft(dab()).toBeUndefined(); // the top picture is smaller than the canvas
    session.insertRaster(picture(WIDTH, HEIGHT), 'Full');
    expect(dab()).toBeDefined(); // ordinary brush strokes stay local
    select(app);
    expect(dab()).toBeUndefined(); // selection.mask crosses the tile boundary
  } finally { close(app); }
});

it('keeps already visible brush tiles until the delayed stroke finishes', async () => {
  const app = await open({ ...OPTIONS, budget: 1 });
  try {
    const { editor, view } = app, { session, residency } = editor;
    session.createNewProject(700, 420);
    const source = picture(700, 420);
    session.insertRaster(source, 'Photo');
    session.selectTool('brush');
    await editor.whenFullyResolved();
    const pixel = { x: 350, y: 210 };
    const visible = await residency!.ensureResident([source], { ...pixel, width: 1, height: 1 });
    const sample = { session, pixel, modifiers: {}, pressure: null } as import('../../src/ui/canvas/tools').ToolContext;
    const brush = view.tools.brush!;
    brush.down(sample);
    await editor.whenFullyResolved();
    // The frame gives up its own lease before the worker requests its first batch.
    visible.release();
    await residency!.cache.trim();
    expect(source.tileResidency(1)).toBe('resident');
    expect(source.tileResidency(0)).toBe('swapped');
    brush.up(sample);
    await editor.whenFullyResolved();
    expect(app.reportError).not.toHaveBeenCalled();
    expect(session.activeLayer!.raster).not.toBe(source);
    await residency!.cache.trim();
    expect(source.tileResidency(1)).toBe('swapped');
  } finally { close(app); }
});
