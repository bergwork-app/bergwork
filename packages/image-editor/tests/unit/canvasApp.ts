import { expect, vi } from 'vitest';
import type { HostAdapter } from '../../contracts';
import { Raster } from '../../src/core/raster';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';
import { GpuCompositor } from '../../src/render/gpuCompositor';
import { EditorController } from '../../src/ui/controller';
import { CanvasView } from '../../src/ui/canvas/CanvasView';

/** The real canvas view with its software renderer. `shown` is what a person sees: null is the empty workspace. */
export async function open(options: { budget?: number; features?: readonly ((editor: EditorController) => void)[];
  size?: { width: number; height: number } } = {}) {
  let shown: Uint8ClampedArray | null = null;
  const rect = { left: 0, top: 0, ...(options.size ?? { width: 260, height: 200 }) };
  const context = new Proxy({} as Record<string, unknown>, {
    get: (target, name) => name in target ? target[name as string] : (...args: unknown[]) => {
      if (name === 'createImageData') return { data: new Uint8ClampedArray(Number(args[0]) * Number(args[1]) * 4) };
      // Every presented frame starts by filling the whole surface with the workspace colour.
      if (name === 'fillRect' && args[0] === 0 && args[1] === 0 && args[2] === rect.width && args[3] === rect.height) shown = null;
      if (name === 'putImageData') shown = (args[0] as { data: Uint8ClampedArray }).data;
      if (name === 'getImageData') return { data: new Uint8ClampedArray(4) };
      return undefined;
    },
    set: (target, name, value) => { target[name as string] = value; return true; },
  });
  vi.stubGlobal('navigator', { userAgent: 'test' });
  vi.stubGlobal('Path2D', class { moveTo() {} lineTo() {} closePath() {} rect() {} addPath() {} });
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} });
  vi.stubGlobal('document', { createElement: () => ({
    style: {}, dataset: {}, setAttribute() {}, append() {}, remove() {}, replaceWith() {}, focus() {}, setPointerCapture() {},
    addEventListener() {}, getBoundingClientRect: () => rect, getContext: () => context,
  }) });
  vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  const frames = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => { frames.set(++sequence, run); return sequence; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => frames.delete(id));
  vi.spyOn(GpuCompositor, 'create').mockRejectedValue(new Error('no WebGL'));

  const reportError = vi.fn(), scratchHost = new MemoryScratchHost();
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError, scratchHost,
    ...(options.budget === undefined ? {} : { tileBudgetBytes: options.budget }) } as HostAdapter, 'en', 'dark');
  for (const install of options.features ?? []) install(editor);
  const view = new CanvasView(editor);
  editor.canvasView = view;
  for (const setup of editor.canvasSetups) setup(view);
  await view.start();
  editor.attachCanvas(view);
  let drawn = 0;
  /** One display frame. */
  const frame = () => {
    const batch = [...frames.values()];
    frames.clear();
    for (const run of batch) run(0);
    if (batch.length) drawn++;
  };
  /** Runs frames until nothing moves any more; returns how many were needed. */
  const settle = async (limit = 400) => {
    const before = drawn;
    for (let round = 0, quiet = 0; round < limit && quiet < 12; round++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      if (frames.size) { frame(); quiet = 0; } else quiet = editor.isFullyResolved ? quiet + 1 : 0;
    }
    expect(frames.size, 'the canvas never stops drawing').toBe(0);
    return drawn - before;
  };
  return { editor, view, reportError, frame, settle,
    get shown() { return shown && Array.from(shown); },
    forget: () => { shown = null; } };
}

/** An uneven picture: transparent border, soft edge and different colours, so every style and filter leaves a trace. */
export function picture(width = 64, height = 48, seed = 0): Raster {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const edge = Math.min(x, y, width - 1 - x, height - 1 - y), at = (y * width + x) * 4;
    if (edge < 6) continue;
    pixels.set([(x * 5 + seed) & 255, (y * 7) & 255, (x * y + seed) & 255, Math.min(255, (edge - 5) * 60)], at);
  }
  return Raster.fromPixels(width, height, 4, pixels);
}

export function maskPixels(width: number, height: number, reach = 0.6): Raster {
  return Raster.fromPixels(width, height, 1, Uint8Array.from({ length: width * height },
    (_, index) => Math.max(0, Math.min(255, 255 * (1 - (index % width) / width / reach) * 2))));
}

export type CanvasApp = Awaited<ReturnType<typeof open>>;

/** Saves the shown project and opens it in a fresh editor, as after a restart. */
export async function reopen(app: CanvasApp, budget?: number, options: Parameters<typeof open>[0] = {}): Promise<CanvasApp> {
  const archive = await app.editor.archive();
  app.view.destroy(); app.editor.destroy();
  const next = await open({ ...options, budget });
  await next.editor.openArchive(archive, 'Style.fwimg');
  return next;
}
export const close = (app: CanvasApp) => { app.view.destroy(); app.editor.destroy(); };

