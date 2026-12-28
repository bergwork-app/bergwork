import { afterEach, expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';
import { CanvasView } from '../../src/ui/canvas/CanvasView';
import { GpuCompositor } from '../../src/render/gpuCompositor';
import type { CanvasDocument } from '../../src/core/document';

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

async function canvas(userAgent = 'Linux AppleWebKit/605.1.15') {
  vi.stubGlobal('navigator', { userAgent });
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  const pending = new Map<number, FrameRequestCallback>();
  let sequence = 0;
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { pending.set(++sequence, cb); return sequence; });
  vi.stubGlobal('cancelAnimationFrame', (id: number) => pending.delete(id));
  const tick = () => { const batch = [...pending.values()]; pending.clear(); for (const cb of batch) cb(0); };
  let resize!: () => void;
  vi.stubGlobal('ResizeObserver', class {
    constructor(cb: () => void) { resize = cb; }
    observe() {} disconnect() {} unobserve() {}
  });
  const rect = { left: 0, top: 0, width: 800, height: 600 };
  vi.stubGlobal('document', { createElement: () => ({
    style: {}, dataset: {}, setAttribute() {}, append() {}, remove() {}, addEventListener() {},
    getBoundingClientRect: () => rect, getContext: () => null,
  }) });
  vi.stubGlobal('window', { devicePixelRatio: 1 });
  vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '' }));
  const present = vi.fn(), composite = vi.fn((document: CanvasDocument) => document);
  const gpu = Object.assign(Object.create(GpuCompositor.prototype), {
    present, composite, releaseTarget() {}, collectTextures() {}, destroy() {},
  });
  vi.spyOn(GpuCompositor, 'create').mockResolvedValue(gpu);
  const view = new CanvasView(editor);
  await view.start();
  editor.attachCanvas(view);
  tick();
  present.mockClear();
  return { editor, gpu, view, tick, pending, present, composite, resize: () => { rect.width++; resize(); } };
}

it('coalesces resize, layer and overlay requests into one complete draw of the active session', async () => {
  const { editor, view, tick, pending, present, composite, resize } = await canvas();
  expect(GpuCompositor.create).toHaveBeenCalledWith(expect.anything(), 1, 1, true);
  editor.session.createNewProject(6, 6, 'ALPHA');
  const alpha = editor.workspace.current;
  editor.newCanvasTab(2, 2);
  tick();
  expect(present.mock.calls.at(-1)?.[0]).toBe(editor.session.document);
  present.mockClear();
  composite.mockClear();
  editor.session.notify('overlay');
  editor.workspace.removeTab(editor.workspace.current.id);
  alpha.session.addBlankLayer();
  resize();
  alpha.session.notify('overlay');
  expect(pending.size).toBe(1);
  tick();
  expect(composite).toHaveBeenCalledOnce();
  expect(present).toHaveBeenCalledOnce();
  expect(present.mock.calls[0]![0]).toBe(alpha.session.document);
  expect(present.mock.calls[0]![1]).toBe(801);
  editor.workspace.removeTab(alpha.id);
  tick();
  expect(present.mock.calls.at(-1)?.[0]).toBeNull();
  view.destroy();
  editor.destroy();
});

it('retains the ready callback when attaching the host and redraws only the current tab on tile completion', async () => {
  const { editor, gpu, view, tick, pending, present } = await canvas();
  editor.session.createNewProject(6, 6, 'ALPHA');
  tick();
  editor.newCanvasTab(2, 2);
  tick();
  present.mockClear();
  expect(gpu.residentLodReady).toBeTypeOf('function');
  gpu.residentLodReady();
  gpu.residentLodReady();
  expect(pending.size).toBe(1);
  tick();
  expect(present).toHaveBeenCalledOnce();
  expect(present.mock.calls[0]![0]).toBe(editor.session.document);
  editor.session.notify('overlay');
  view.destroy();
  expect(pending.size).toBe(0);
  editor.destroy();
});

it('leaves discardable buffers enabled outside WebKitGTK', async () => {
  const { editor, view } = await canvas('Linux AppleWebKit/537.36 Chrome/130');
  expect(GpuCompositor.create).toHaveBeenCalledWith(expect.anything(), 1, 1, false);
  view.destroy();
  editor.destroy();
});
