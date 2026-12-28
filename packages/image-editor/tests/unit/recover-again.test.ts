import { describe, expect, it, vi } from 'vitest';
import { EditorController } from '../../src/ui/controller';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';
import { RecoveryStore } from '../../src/platform/recovery';
import { writeArchive } from '../../src/io/project';
import { encodePng } from '../../src/io/png';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { RasterResidency, TileCache } from '../../src/core/storage';

async function recover(kind: 'archive' | 'state') {
  const scratchHost = new MemoryScratchHost();
  const host = { scratchHost, chooseImages: async () => [], chooseProject: async () => null,
    saveFile: vi.fn(async () => {}), reportError: vi.fn() };
  const original = new EditorController(host, 'en', 'dark');
  original.session.createNewProject(4, 3, 'recovered');
  const previous = new RecoveryStore(scratchHost);
  const record = { id: 'old', name: 'recovered', savedAt: 1 };
  const { document, activeLayerId, history } = original.session;
  if (kind === 'archive') {
    const archive = writeArchive(document!, record.name, activeLayerId).blob;
    await previous.put({ ...record, archive, size: archive.size });
  } else {
    await previous.putState({ ...record, document: document!, activeLayerId, history: history.exportState() }, original.residency!);
  }
  const controller = new EditorController(host, 'en', 'dark');
  vi.spyOn(controller, 'confirm').mockResolvedValue('recover');
  const published: boolean[] = [];
  controller.handle(() => {}).subscribeDocument!((info) => { if (info.width === 4) published.push(info.modified); });
  await controller.startRecovery();
  expect(controller.session.isModified).toBe(true);
  expect(controller.session.document?.width).toBe(4);
  return { controller, scratchHost, host, published, restart: () => new RecoveryStore(scratchHost).previous() };
}

describe('crash immediately after recovery', () => {
  it.each(['archive', 'state'] as const)('keeps the only %s copy even if saving fails, then retires it after a successful save', async (kind) => {
    const { controller, restart, host } = await recover(kind);
    expect(await restart()).toMatchObject([{ id: 'old', kind }]);
    host.saveFile.mockRejectedValueOnce(new Error('disk full'));
    await controller.save();
    expect(await restart()).toMatchObject([{ id: 'old' }]);
    await controller.save();
    expect(controller.session.isModified).toBe(false);
    await vi.waitFor(async () => expect(await restart()).toEqual([]));
  });
});

it('keeps the previous journal through a failed write and retires it only after the new commit flushes', async () => {
  const { controller, scratchHost, host, restart } = await recover('state');
  const write = scratchHost.write.bind(scratchHost);
  let fail = true;
  vi.spyOn(scratchHost, 'write').mockImplementation(async (key, bytes, options) => {
    if (fail && key.startsWith('recovery/')) throw new Error('disk full');
    return write(key, bytes, options);
  });
  controller.session.addBlankLayer();
  await vi.waitFor(() => expect(host.reportError).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'recovery-write-failed' })), { timeout: 5000 });
  expect(await restart()).toMatchObject([{ id: 'old' }]);
  fail = false;
  const flush = scratchHost.flush.bind(scratchHost);
  let allow!: () => void;
  const blocked = new Promise<void>((resolve) => { allow = resolve; });
  let flushing = false;
  vi.spyOn(scratchHost, 'flush').mockImplementation(async () => { flushing = true; await blocked; await flush(); });
  controller.session.addBlankLayer();
  await vi.waitFor(() => expect(flushing).toBe(true), { timeout: 5000 });
  expect(await scratchHost.list('recovery/')).toContain('recovery/old.fwj');
  allow();
  await vi.waitFor(async () => expect(await restart()).toMatchObject([{ id: controller.workspace.current.id, kind: 'state' }]));
  const store = new RecoveryStore(scratchHost);
  const loaded = await store.recover((await store.previous())[0]!, controller.residency!);
  expect(loaded.document.layers).toHaveLength(3);
});

it('keeps the copy on cancelled close and removes it on explicit discard', async () => {
  const { controller, restart } = await recover('archive');
  vi.mocked(controller.confirm).mockResolvedValueOnce('cancel').mockResolvedValueOnce('discard');
  const id = controller.workspace.current.id;
  await controller.closeTab(id);
  expect(await restart()).toMatchObject([{ id: 'old' }]);
  await controller.closeTab(id);
  await vi.waitFor(async () => expect(await restart()).toEqual([]));
});

it.each(['state', 'archive'] as const)('publishes the %s tab with its modified indicator already set', async (kind) => {
  const { controller, published } = await recover(kind);
  expect(published).toEqual([true]);
  expect(controller.handle(() => {}).hasUnsavedChanges!()).toBe(true);
});

it('keeps the previous copy when a torn record hides the new commit', async () => {
  const { controller, scratchHost, host, restart } = await recover('state');
  // Simulate a prefix left by an interrupted first append. A later flush alone cannot repair it.
  await scratchHost.write(`recovery/${controller.workspace.current.id}.fwj`, Uint8Array.of(1, 2, 3));
  controller.session.addBlankLayer();
  await vi.waitFor(() => expect(host.reportError).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'recovery-write-failed' })), { timeout: 5000 });
  expect(await restart()).toMatchObject([{ id: 'old' }]);
});

it('saves the next edit of a restored tab on window close and retires the prior journal', async () => {
  const { controller, restart, host } = await recover('state');
  controller.session.addBlankLayer();
  const saved = vi.fn(async (_blob: Blob, _name: string) => {});
  Object.assign(host, { saveFile: saved });
  vi.mocked(controller.confirm).mockResolvedValueOnce('save');
  expect(await controller.handle(() => {}).requestClose!()).toBe(true);
  expect(await restart()).toEqual([]);
  const [blob] = saved.mock.calls[0]!;
  const reopened = await controller.openArchive(blob);
  expect(reopened.session.document?.layers).toHaveLength(2);
  expect(reopened.session.isModified).toBe(false);
});

function embeddedImage() {
  return { role: 'embedded' as const, id: 'logo', mime: 'image/png', bytes: encodePng(Uint8Array.of(17, 81, 23, 255), 1, 1, 4) };
}

it('keeps a freshly written asset when another tab requests cleanup before the commit', async () => {
  const { controller, scratchHost } = await recover('state');
  const store = new RecoveryStore(scratchHost), residency = controller.residency!;
  const session = controller.session, image = embeddedImage();
  const write = scratchHost.write.bind(scratchHost);
  let removed: number | undefined;
  vi.spyOn(scratchHost, 'write').mockImplementation(async (key, bytes, options) => {
    await write(key, bytes, options);
    if (key.startsWith('assets/')) removed = await store.collectGarbage(residency.referencedKeys(session.rastersForCommand('save')));
  });
  expect(await store.putState({ id: 'new', name: 'recovered', savedAt: 2, activeLayerId: session.activeLayerId,
    history: session.history.exportState(), document: { ...session.document!, resources: [image] } }, residency)).toBe(true);
  await store.verifyReplacement('new', 2);
  await store.remove('old');
  const next = new RecoveryStore(scratchHost), records = await next.previous();
  expect(records.map((record) => record.id)).toEqual(['new']);
  const loaded = await next.recover(records[0]!, new RasterResidency(new TileCache(scratchHost, 0)));
  expect(loaded.document.resources).toEqual([image]);
  expect(removed).toBe(0);
});

it.each(['asset', 'tile'] as const)('rejects a damaged %s on disk even when the editor has the pixels in memory', async (kind) => {
  const { controller, scratchHost } = await recover('state');
  const store = new RecoveryStore(scratchHost), session = controller.session;
  session.insertRaster(Raster.fromPixels(1, 1, 4, Uint8Array.of(55, 66, 77, 255)), 'pixels');
  await store.putState({ id: 'new', name: 'recovered', savedAt: 2, activeLayerId: session.activeLayerId,
    history: session.history.exportState(), document: { ...session.document!, resources: [embeddedImage()] } }, controller.residency!);
  await store.verifyReplacement('new', 2);
  const [key] = await scratchHost.list(kind + 's/');
  expect(key).toBeDefined();
  const bytes = (await scratchHost.read(key!))!;
  await scratchHost.write(key!, new Uint8Array(bytes.length));
  await expect(store.verifyReplacement('new', 2)).rejects.toThrow();
  await scratchHost.remove(key!);
  await expect(store.verifyReplacement('new', 2)).rejects.toThrow();
  controller.destroy();
});

it('orders cleanup of a saved tab after a restored tab has committed its embedded image', async () => {
  const { controller, scratchHost, restart } = await recover('state');
  const restored = controller.workspace.current, image = embeddedImage();
  const write = scratchHost.write.bind(scratchHost);
  const remove = vi.spyOn(scratchHost, 'remove');
  let resume!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  let asset = '';
  vi.spyOn(scratchHost, 'write').mockImplementation(async (key, bytes, options) => {
    await write(key, bytes, options);
    if (key.startsWith('assets/')) { asset = key; await paused; }
  });
  const session = restored.session;
  session.edit('Embed', () => session.replaceDocument({ ...session.document!, resources: [image] }));
  await vi.waitFor(() => expect(asset).toBeTruthy(), { timeout: 5000 });
  controller.newCanvasTab(3, 3);
  const saved = controller.workspace.current;
  saved.session.addBlankLayer();
  try {
    await controller.save();
    expect(saved.session.isModified).toBe(false);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(remove).not.toHaveBeenCalledWith(`recovery/${saved.id}.fwj`);
    expect(await scratchHost.read(asset)).toEqual(image.bytes);
    expect(await restart()).toMatchObject([{ id: 'old' }]);
  } finally { resume(); }
  await vi.waitFor(() => expect(remove).toHaveBeenCalledWith(`recovery/${saved.id}.fwj`));
  await vi.waitFor(async () => expect(await restart()).toMatchObject([{ id: restored.id }]));
  const next = new RecoveryStore(scratchHost);
  const loaded = await next.recover((await next.previous())[0]!, new RasterResidency(new TileCache(scratchHost, 0)));
  expect(loaded.document.resources).toEqual([image]);
  controller.destroy();
});

it('keeps the previous journal when the replacement loses a history-only image during flush', async () => {
  const { controller, scratchHost, host, restart } = await recover('state');
  const session = controller.session;
  const flush = scratchHost.flush.bind(scratchHost);
  vi.spyOn(scratchHost, 'flush').mockImplementation(async () => {
    await flush();
    for (const key of await scratchHost.list('assets/')) await scratchHost.remove(key);
  });
  session.edit('Embed', () => session.replaceDocument({ ...session.document!, resources: [embeddedImage()] }));
  session.edit('Remove', () => session.replaceDocument({ ...session.document!, resources: [] }));
  await vi.waitFor(() => expect(host.reportError).toHaveBeenCalledWith(
    expect.objectContaining({ code: 'recovery-write-failed' })), { timeout: 5000 });
  const old = (await restart()).find((record) => record.id === 'old');
  expect(old).toBeDefined();
  const loaded = await new RecoveryStore(scratchHost).recover(old!, new RasterResidency(new TileCache(scratchHost, 0)));
  expect(loaded.document.width).toBe(4);
  controller.destroy();
});

it('waits for cleanup already in progress before starting a writer on the same scratch host', async () => {
  // Start cold. Restoring a tab also enqueues removal of the empty startup tab's journal.
  const scratchHost = new MemoryScratchHost(), session = new EditorSession();
  const residency = new RasterResidency(new TileCache(scratchHost, 0));
  session.createNewProject(4, 3);
  const list = scratchHost.list.bind(scratchHost);
  let resume!: () => void, entered!: () => void;
  const paused = new Promise<void>((resolve) => { resume = resolve; });
  const started = new Promise<void>((resolve) => { entered = resolve; });
  vi.spyOn(scratchHost, 'list').mockImplementationOnce(async (prefix) => {
    const keys = await list(prefix);
    entered();
    await paused;
    return keys;
  });
  const cleanup = new RecoveryStore(scratchHost).collectGarbage();
  expect(await Promise.race([started.then(() => 'started'), cleanup.then(() => 'skipped')])).toBe('started');
  const store = new RecoveryStore(scratchHost);
  const writing = store.putState({ id: 'new', name: 'recovered', savedAt: 2, activeLayerId: session.activeLayerId,
    history: session.history.exportState(), document: { ...session.document!, resources: [embeddedImage()] } }, residency);
  try {
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(await list('assets/')).toEqual([]);
  } finally { resume(); }
  expect(await cleanup).toBe(0);
  expect(await writing).toBe(true);
  await store.verifyReplacement('new', 2);
});

it('skips startup cleanup while another window is using scratch storage, then sweeps at the next cold start', async () => {
  let open = 0;
  const locks = {
    async request(_name: string, options: { mode?: string; ifAvailable?: boolean }, run: (lock: object | null) => Promise<void>) {
      if (options.ifAvailable) return run(open ? null : {});
      expect(options.mode).toBe('shared');
      open++;
      try { await run({}); } finally { open--; }
    },
  };
  vi.stubGlobal('navigator', { locks });
  const scratch = new MemoryScratchHost();
  Object.assign(scratch, { kind: 'tauri' });
  const first = new RecoveryStore(scratch), second = new RecoveryStore(scratch), third = new RecoveryStore(scratch);
  try {
    await first.beginSession(true);
    const key = `assets/${'a'.repeat(64)}.bin`;
    await scratch.write(key, Uint8Array.of(42));
    await second.beginSession(true);
    expect(await scratch.read(key)).toEqual(Uint8Array.of(42));
    first.close();
    second.close();
    await vi.waitFor(() => expect(open).toBe(0));
    await third.beginSession(true);
    expect(await scratch.read(key)).toBeNull();
  } finally { first.close(); second.close(); third.close(); vi.unstubAllGlobals(); }
});

it('skips deletion if a journal in the listing cannot be read', async () => {
  const scratch = new MemoryScratchHost(), store = new RecoveryStore(scratch);
  const key = `assets/${'b'.repeat(64)}.bin`;
  await scratch.write(key, Uint8Array.of(42));
  await scratch.write('recovery/old.fwj', Uint8Array.of(1));
  vi.spyOn(scratch, 'read').mockResolvedValueOnce(null);
  expect(await store.collectGarbage()).toBe(0);
  expect(await scratch.read(key)).toEqual(Uint8Array.of(42));
});

it('says in the desktop app when it cannot look for unsaved work, and deletes nothing', async () => {
  for (const kind of ['tauri', 'memory'] as const) {
    const scratchHost = new MemoryScratchHost(), host = { scratchHost, chooseImages: async () => [], chooseProject: async () => null,
      saveFile: async () => {}, reportError: vi.fn() };
    await scratchHost.write('recovery/old.fwj', Uint8Array.of(1, 2, 3));
    Object.assign(scratchHost, { kind });
    const controller = new EditorController(host, 'en', 'dark');
    vi.spyOn(RecoveryStore.prototype, 'previous').mockRejectedValueOnce(new Error('os error 5'));
    await controller.startRecovery();
    expect(host.reportError).toHaveBeenCalledWith(expect.objectContaining({ code: 'recovery-unavailable' }));
    // A private browser window refuses storage by design; there it stays quiet.
    expect(controller.ui.getState().dialog?.kind).toBe(kind === 'tauri' ? 'alert' : undefined);
    expect(await scratchHost.read('recovery/old.fwj')).toEqual(Uint8Array.of(1, 2, 3));
    controller.destroy();
  }
});

it('offers the other copies when one journal holds foreign bytes', async () => {
  const { scratchHost, restart } = await recover('state');
  await scratchHost.write('recovery/foreign.fwj', new Uint8Array(400).map((_, i) => i * 37));
  expect((await restart()).map(({ id }) => id)).toEqual(['old']);
  expect(await scratchHost.read('recovery/foreign.fwj')).toHaveLength(400);
});
