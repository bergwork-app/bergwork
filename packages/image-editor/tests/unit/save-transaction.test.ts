import { describe, expect, it, vi } from 'vitest';
import { Raster } from '../../src/core/raster';
import { EditorController } from '../../src/ui/controller';

function editor() {
  const chunks: BlobPart[] = [];
  const sink = {
    write: vi.fn(async (bytes: Uint8Array) => { chunks.push(bytes.slice()); }),
    close: vi.fn(async () => {}), abort: vi.fn(async () => {}),
  };
  const host = {
    chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {}, reportError: vi.fn(),
    chooseSaveTarget: async () => ({ name: 'new.fwimg' }), saveFileTo: async () => {},
    openFileSink: vi.fn(async () => { chunks.length = 0; return sink; }),
    readSaveTarget: vi.fn(async () => new Blob(chunks)),
  };
  const controller = new EditorController(host, 'de', 'dark');
  controller.session.createNewProject(3, 3, 'original');
  controller.session.addBlankLayer();
  return { controller, host, sink };
}

describe('project save transaction', () => {
  it.each(['write', 'close'] as const)('reports a %s failure and keeps the original title and unsaved state', async (step) => {
    const { controller, host, sink } = editor();
    sink[step].mockRejectedValueOnce('No space left on device').mockRejectedValue('Inactive stream');
    await controller.save();
    expect(sink.abort).toHaveBeenCalledOnce();
    expect(controller.session.isModified).toBe(true);
    expect(controller.session.projectName).toBe('original');
    expect(host.reportError).toHaveBeenCalledWith({ code: 'save-failed', message: 'No space left on device' });
    expect(controller.ui.getState().dialog).toMatchObject({ kind: 'alert', message: expect.stringMatching(/nicht gespeichert.*\n.*No space/s) });
  });

  it.each(['finishes', 'fails'])('says that it is saving once a save takes more than a second, until it %s', async (end) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { controller, sink } = editor(), { session } = controller;
      let settle!: () => void;
      sink.close.mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
        settle = end === 'fails' ? () => reject(new Error('No space left on device')) : resolve;
      }));
      const saving = controller.save();
      await vi.waitFor(() => expect(sink.close).toHaveBeenCalledOnce());
      vi.advanceTimersByTime(900);
      expect(session.isSaving).toBe(false);
      const told = vi.fn();
      session.subscribe(told);
      vi.advanceTimersByTime(200);
      expect(session.isSaving).toBe(true);
      expect(told).toHaveBeenCalledWith('ui');
      // Editing goes on meanwhile.
      expect(session.canEditLayers).toBe(true);
      settle();
      await saving;
      expect(session.isSaving).toBe(false);
      vi.advanceTimersByTime(5000);
      expect(session.isSaving).toBe(false);
    } finally { vi.useRealTimers(); }
  });

  it('says nothing about a quick save', async () => {
    const { controller } = editor(), seen: boolean[] = [];
    controller.session.subscribe(() => seen.push(controller.session.isSaving));
    await controller.save();
    expect(seen).not.toContain(true);
  });

  it('queues a second shortcut behind the first commit and saves the later edits', async () => {
    const { controller, sink, host } = editor();
    let release!: () => void;
    const pending = new Promise<void>((resolve) => { release = resolve; });
    sink.close.mockImplementationOnce(() => pending);
    const first = controller.save();
    await vi.waitFor(() => expect(sink.close).toHaveBeenCalledOnce());
    controller.session.addBlankLayer();
    const second = controller.save();
    await Promise.resolve();
    expect(host.openFileSink).toHaveBeenCalledOnce();
    expect(host.readSaveTarget).not.toHaveBeenCalled();
    release();
    await Promise.all([first, second]);
    expect(sink.close).toHaveBeenCalledTimes(2);
    expect(host.readSaveTarget).toHaveBeenCalledTimes(2);
    expect(host.reportError).not.toHaveBeenCalled();
    expect(controller.session.isModified).toBe(false);
  });

  it('keeps the previous save point if verification fails after closing the stream', async () => {
    const { controller, host, sink } = editor();
    host.readSaveTarget.mockResolvedValueOnce(new Blob(['truncated']));
    await controller.save();
    expect(sink.close).toHaveBeenCalledOnce();
    expect(sink.abort).not.toHaveBeenCalled();
    expect(host.reportError).toHaveBeenCalledWith(expect.objectContaining({ code: 'save-failed' }));
    expect(controller.session.isModified).toBe(true);
    expect(controller.session.projectName).toBe('original');
  });

  it.each(['truncated', 'unreadable', 'corrupt', 'pixels', 'valid'])('checks the %s staged file before any replacement', async (state) => {
    const { controller, host, sink } = editor();
    let destination = new Blob(['old project']);
    const original = destination;
    const staged = host.readSaveTarget.getMockImplementation()!;
    let changed = false;
    if (state === 'pixels') controller.session.insertRaster(Raster.fromPixels(1, 1, 4, Uint8Array.of(1, 2, 3, 255)), 'Ink');
    const readPending = vi.fn(async () => {
      expect(destination).toBe(original);
      if (state === 'unreadable') throw new Error('share disconnected');
      if (state === 'pixels') {
        const data = new Uint8Array(await (await staged()).arrayBuffer());
        const start = Buffer.from(data).indexOf('IDAT');
        changed = start > 0;
        data[start + 4] = data[start + 4]! ^ 1;
        return new Blob([data]);
      }
      if (state === 'corrupt') {
        const archive = await staged();
        return new Blob(['bad!', archive.slice(4)]);
      }
      return state === 'valid' ? staged() : new Blob(['bad zip']);
    });
    Object.assign(sink, { readPending });
    sink.close.mockImplementation(async () => { destination = await staged(); });
    await controller.save();
    expect(readPending).toHaveBeenCalledOnce();
    if (state === 'pixels') expect(changed).toBe(true);
    expect(host.readSaveTarget).not.toHaveBeenCalled();
    if (state === 'valid') {
      expect(sink.close).toHaveBeenCalledOnce();
      expect(sink.abort).not.toHaveBeenCalled();
      expect(controller.session.isModified).toBe(false);
      expect(destination.size).toBeGreaterThan(original.size);
    } else {
      expect(sink.close).not.toHaveBeenCalled();
      expect(sink.abort).toHaveBeenCalledOnce();
      expect(destination).toBe(original);
      expect(controller.session.isModified).toBe(true);
      expect(controller.ui.getState().dialog).toMatchObject({ kind: 'alert', message: expect.stringMatching(/prüf/) });
    }
  });

  it('does not publish an export cancelled while encoding', async () => {
    const { controller, host } = editor();
    const cancel = new AbortController();
    const write = vi.spyOn(controller.capabilities.files!, 'writeFile');
    vi.spyOn(controller, 'exportFiles').mockImplementation(async () => {
      cancel.abort();
      return [{ name: 'test.png', mime: 'image/png', bytes: new Uint8Array([1]), width: 3, height: 3, bitDepth: 8,
        item: controller.planExport(controller.exportRequest('png'))[0]!, warnings: [] }];
    });
    expect(await controller.exportWith(controller.exportRequest('png'), { signal: cancel.signal })).toBe(false);
    expect(write).not.toHaveBeenCalled();
    expect(host.reportError).not.toHaveBeenCalled();
    expect(controller.ui.getState().dialog).toMatchObject({ kind: 'alert', message: expect.stringContaining('abgebrochen') });
  });
});

it.each(['write', 'verify'])('cancels the %s and queued shortcuts before replacing the old project', async (phase) => {
  const { controller, host, sink } = editor();
  const staged = host.readSaveTarget.getMockImplementation()!;
  const stop = vi.fn(() => controller.session.saveProgress?.cancel?.());
  if (phase === 'write') sink.write.mockImplementationOnce(async () => { stop(); });
  else Object.assign(sink, { readPending: async () => { stop(); return staged(); } });
  const first = controller.save();
  await Promise.all([first, controller.save()]);
  expect(stop).toHaveBeenCalledOnce();
  expect(sink.abort).toHaveBeenCalledOnce();
  expect(sink.close).not.toHaveBeenCalled();
  expect(host.reportError).not.toHaveBeenCalled();
  expect(controller.session.isModified).toBe(true);
  expect(controller.session.projectName).toBe('original');
  expect(controller.session.saveProgress).toBeNull();
});

it('leaves a later transform untouched when a cancelled save finishes opening its stream', async () => {
  const { controller, host, sink } = editor();
  const session = controller.session;
  session.insertRaster(Raster.fromPixels(1, 1, 4, Uint8Array.of(255, 0, 0, 255)), 'Red');
  let resume!: () => void;
  host.openFileSink.mockImplementationOnce(() => new Promise(resolve => { resume = () => resolve(sink); }));
  const saving = controller.save();
  await vi.waitFor(() => expect(host.openFileSink).toHaveBeenCalledOnce());
  session.saveProgress!.cancel!();
  const steps = session.history.undoCount;
  session.beginTransform();
  session.previewTransform({ ...session.activeLayer!.transform, origin: { x: 2, y: 2 } });
  resume();
  await saving;
  expect(sink.abort).toHaveBeenCalledOnce();
  expect(sink.write).not.toHaveBeenCalled();
  expect(sink.close).not.toHaveBeenCalled();
  expect(session.transformEdit).toBeTruthy();
  expect(session.history.undoCount).toBe(steps);
  controller.destroy();
});

it('rejects same-size damage in an embedded resource before replacing the destination', async () => {
  const { controller, host, sink } = editor();
  const { newLayer } = await import('../../src/core/document');
  const session = controller.session, doc = session.document!;
  const svg = '<svg width="37" height="42"/>';
  const layer = newLayer({ id: 'embedded', kind: 'embedded', name: 'Logo',
    transform: session.activeLayer!.transform,
    content: { mode: 'embedded', mediaType: 'svg', assetId: 'logo', sourceName: 'logo.svg' } });
  session.edit('Place', () => session.replaceDocument({ ...doc, layers: [...doc.layers, layer],
    resources: [{ id: 'logo', role: 'embedded', mime: 'image/svg+xml', bytes: new TextEncoder().encode(svg) }] }));
  const staged = host.readSaveTarget.getMockImplementation()!;
  let changed = false;
  Object.assign(sink, { readPending: async () => {
    const bytes = new Uint8Array(await (await staged()).arrayBuffer());
    const offset = Buffer.from(bytes).indexOf(svg);
    if (offset >= 0) { bytes[offset + 12] = 52; changed = true; }
    return new Blob([bytes]);
  } });
  await controller.save();
  expect(changed).toBe(true);
  expect(sink.close).not.toHaveBeenCalled();
  expect(sink.abort).toHaveBeenCalledOnce();
  expect(session.isModified).toBe(true);
  controller.destroy();
});

it('reports verification without redrawing the document and still lets the user cancel', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  try {
    const { controller, sink } = editor(), { session } = controller;
    const write = sink.write.getMockImplementation()!;
    const redraw = vi.fn(), phases: string[] = [];
    sink.write.mockImplementationOnce(async bytes => {
      vi.advanceTimersByTime(1100);
      expect(session.isSaving).toBe(true);
      session.subscribe(redraw);
      session.subscribeSaveProgress(() => {
        if (session.saveProgress) phases.push(session.saveProgress.phase);
      });
      await write(bytes);
    });
    Object.assign(sink, { readPending: async () => {
      session.saveProgress?.cancel?.();
      return null;
    } });
    const saving = controller.save();
    await vi.runAllTimersAsync();
    await saving;
    expect(phases).toContain('Checking project…');
    expect(sink.abort).toHaveBeenCalledOnce();
    expect(sink.close).not.toHaveBeenCalled();
    // Only the final dismissal of the slow-save notice notifies the whole session.
    expect(redraw).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});
