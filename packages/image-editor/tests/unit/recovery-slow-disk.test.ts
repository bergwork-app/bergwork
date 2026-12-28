import { afterEach, expect, it, vi } from 'vitest';
import type { HostAdapter } from '../../contracts';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { RasterResidency, TileCache } from '../../src/core/storage';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';
import { RecoveryStore } from '../../src/platform/recovery';
import { EditorController } from '../../src/ui/controller';

/** As scratch.rs does it: `publish` stores the quick index, a flush does too and then waits for the disk, one after the other. */
class SlowDisk extends MemoryScratchHost {
  found = new Map<string, Uint8Array>();
  waiting = 0;
  mostWaiting = 0;
  private turn: Promise<void> = Promise.resolve();
  constructor(public confirmed: Promise<void>) { super(); Object.defineProperty(this, 'kind', { value: 'tauri' }); }
  async publish(): Promise<void> {
    this.found = new Map(await Promise.all((await this.list()).map(async (key) => [key, (await this.read(key))!] as const)));
  }
  override flush(): Promise<void> {
    this.flushCount++;
    this.mostWaiting = Math.max(this.mostWaiting, ++this.waiting);
    const work = this.turn.then(async () => { await this.publish(); await this.confirmed; }).finally(() => { this.waiting--; });
    this.turn = work.catch(() => undefined);
    return work;
  }
  /** What the next start offers after an abrupt end now. */
  async restart() {
    const next = new MemoryScratchHost();
    for (const [key, bytes] of this.found) await next.write(key, bytes);
    return new RecoveryStore(next).previous();
  }
}
const never = new Promise<void>(() => undefined);
const color = (value: number) => Raster.fromPixels(20, 20, 4, new Uint8Array(1600).fill(value));
function editorOn(scratchHost: SlowDisk) {
  const reportError = vi.fn();
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {},
    reportError, scratchHost } as HostAdapter, 'en', 'dark');
  return { editor, reportError };
}

it('a second copy can be found although the disk has not confirmed the first', async () => {
  let confirm!: () => void;
  const host = new SlowDisk(new Promise((resolve) => { confirm = resolve; })), store = new RecoveryStore(host);
  const residency = new RasterResidency(new TileCache(host)), session = new EditorSession();
  session.createNewProject(20, 20, 'Work');
  const copies: Promise<boolean>[] = [];
  for (const savedAt of [1, 2]) {
    session.insertRaster(Raster.fromPixels(20, 20, 4, new Uint8Array(1600).fill(savedAt)), `Stroke ${savedAt}`);
    copies.push(store.putState({ id: 'tab', name: 'Work', savedAt, document: session.document!, activeLayerId: null, history: session.history.exportState() }, residency));
  }
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect((await host.restart()).map((record) => record.savedAt)).toEqual([2]);
  confirm(); await Promise.all(copies);
});

afterEach(() => { vi.unstubAllGlobals(); });

it('does not wait for the database of the web view, which waits for the disk with every entry', async () => {
  // What WebKitGTK does while the disk is busy: the database opens, some day.
  const open = vi.fn(() => ({}));
  vi.stubGlobal('indexedDB', { open });
  const host = new SlowDisk(never), { editor } = editorOn(host);
  await editor.startRecovery();
  editor.session.createNewProject(20, 20, 'Work');
  for (let step = 1; step <= 3; step++) {
    editor.session.insertRaster(color(step), `Stroke ${step}`);
    await vi.waitFor(async () => {
      const [record] = await host.restart();
      expect(await record!.archive.text()).toContain(`Stroke ${step}`);
    }, { timeout: 3000 });
  }
  expect(open).not.toHaveBeenCalled();
  editor.destroy();
}, 20_000);

it('keeps finding new copies of two windows while the disk answers nobody, with one confirmation running for each', async () => {
  const host = new SlowDisk(never), windows = [new RecoveryStore(host), new RecoveryStore(host)] as const;
  for (let round = 1; round <= 12; round++) {
    for (const [index, store] of windows.entries()) {
      const session = new EditorSession();
      session.createNewProject(20, 20, 'Work');
      session.insertRaster(color(round * 10 + index), 'Stroke');
      const written = store.putState({ id: `tab${index}`, name: 'Work', savedAt: round, document: session.document!, activeLayerId: null,
        history: session.history.exportState() }, new RasterResidency(new TileCache(host)));
      expect(await written).toBe(true);
      const found = await host.restart();
      expect(found.find((record) => record.id === `tab${index}`)).toMatchObject({ savedAt: round });
      expect(found.some((record) => record.damaged)).toBe(false);
    }
  }
  expect(host.mostWaiting).toBeLessThanOrEqual(windows.length);
});

it('loses at most the last moment of painting that never pauses, and closing does not wait for the disk', async () => {
  const host = new SlowDisk(Promise.resolve()), { editor } = editorOn(host);
  await editor.startRecovery();
  host.confirmed = never;
  editor.session.createNewProject(20, 20, 'Busy');
  let stroke = 0;
  const offered: number[] = [];
  for (; stroke < 40; stroke++) {
    editor.session.insertRaster(color(stroke), `Stroke ${stroke}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
    if (stroke % 10 === 9) {
      const [record] = await host.restart();
      offered.push(JSON.parse(await record!.archive.text()).history.past.length);
    }
  }
  // 750 ms until a copy begins, so ten strokes at 100 ms each always bring a newer one.
  expect(new Set(offered).size).toBe(offered.length);
  expect(offered.at(-1)).toBeGreaterThan(stroke - 15);
  vi.spyOn(editor, 'confirm').mockResolvedValue('discard');
  expect(await editor.handle(() => undefined).requestClose!()).toBe(true);
  expect(await host.restart()).toEqual([]);
  editor.destroy();
}, 20_000);

it('says at once that the disk refused to confirm, pauses the copies and starts again after a save', async () => {
  const host = new SlowDisk(Promise.resolve()), { editor, reportError } = editorOn(host);
  await editor.startRecovery();
  editor.session.createNewProject(20, 20, 'Full');
  const full = Promise.reject(new Error('No space left on device (os error 28)'));
  full.catch(() => undefined);
  host.confirmed = full;
  editor.session.insertRaster(color(1), 'Only stroke');
  await vi.waitFor(() => expect(editor.ui.getState().dialog).toMatchObject({ kind: 'alert', message: expect.stringContaining('The disk is full') }), { timeout: 5000 });
  const write = vi.spyOn(host, 'write');
  editor.session.insertRaster(color(2), 'While paused');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(write).not.toHaveBeenCalled();
  host.confirmed = Promise.resolve();
  await editor.save();
  editor.session.insertRaster(color(3), 'Later');
  await vi.waitFor(async () => expect(await host.restart()).toHaveLength(1), { timeout: 5000 });
  // Any other failure is reported as before.
  const broken = Promise.reject(new Error('Input/output error (os error 5)'));
  broken.catch(() => undefined);
  host.confirmed = broken;
  editor.session.insertRaster(color(4), 'Broken');
  await vi.waitFor(() => expect(reportError).toHaveBeenCalledWith(expect.objectContaining({ code: 'recovery-write-failed' })), { timeout: 5000 });
  editor.destroy();
}, 20_000);

it('keeps the journal a tab was restored from until the disk has confirmed its successor', async () => {
  let confirm!: () => void;
  const host = new SlowDisk(Promise.resolve()), old = new RecoveryStore(host), session = new EditorSession();
  session.createNewProject(20, 20, 'Work');
  session.insertRaster(color(9), 'Old');
  await old.putState({ id: 'old', name: 'Work', savedAt: 1, document: session.document!, activeLayerId: null, history: session.history.exportState() },
    new RasterResidency(new TileCache(host)));
  const { editor } = editorOn(host);
  vi.spyOn(editor, 'confirm').mockResolvedValue('recover');
  await editor.startRecovery();
  await new Promise((resolve) => setTimeout(resolve, 50));
  host.confirmed = new Promise((resolve) => { confirm = resolve; });
  editor.session.insertRaster(color(10), 'New');
  await vi.waitFor(async () => expect(await host.restart()).toHaveLength(2), { timeout: 5000 });
  editor.session.insertRaster(color(11), 'Newer');
  await new Promise((resolve) => setTimeout(resolve, 1200));
  expect((await host.restart()).map(({ id }) => id)).toContain('old');
  confirm();
  await vi.waitFor(async () => expect((await host.restart()).map(({ id }) => id)).not.toContain('old'), { timeout: 5000 });
  expect(await host.restart()).toHaveLength(1);
  editor.destroy();
}, 20_000);

it('says that the disk is full also when it refused from the start, before there was anything to lose', async () => {
  // The words of Rust's io::Error, as the desktop app passes them on: a plain text.
  const full = Promise.reject('No space left on device (os error 28)');
  full.catch(() => undefined);
  const host = new SlowDisk(full), { editor } = editorOn(host);
  await host.write(`tiles/rgba8-${'a'.repeat(64)}.bin`, Uint8Array.of(1));
  await editor.startRecovery();
  editor.newCanvasTab(20, 20);
  await vi.waitFor(() => expect(host.flushCount).toBeGreaterThan(0), { timeout: 5000 });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(editor.ui.getState().dialog).toBeNull();
  editor.session.insertRaster(color(1), 'Only stroke');
  await vi.waitFor(() => expect(editor.ui.getState().dialog).toMatchObject({ kind: 'alert', message: expect.stringMatching(/^The disk is full/) }), { timeout: 5000 });
  editor.destroy();
}, 20_000);

it('waits for the recovery copy to reach disk before local AI can start', async () => {
  let confirm!: () => void;
  const host = new SlowDisk(new Promise((resolve) => { confirm = resolve; })), { editor } = editorOn(host);
  await editor.startRecovery();
  editor.session.createNewProject(20, 20, 'Work');
  editor.session.insertRaster(color(44), 'Before AI');
  const start = vi.fn();
  try {
    const ready = editor.prepareLocalAi(editor.session, 400).then(start);
    await vi.waitFor(() => expect(host.waiting).toBeGreaterThan(0));
    expect(start).not.toHaveBeenCalled();
    confirm();
    await ready;
    expect(start).toHaveBeenCalledOnce();
    const [record] = await host.restart();
    expect(await record!.archive.text()).toContain('Before AI');
  } finally { confirm(); editor.destroy(); }
});

it('stops local AI if the recovery copy cannot be confirmed', async () => {
  const host = new SlowDisk(Promise.resolve()), { editor } = editorOn(host);
  await editor.startRecovery();
  editor.session.createNewProject(20, 20, 'Work');
  editor.session.insertRaster(color(44), 'Before AI');
  vi.spyOn(host, 'flush').mockRejectedValue(new Error('disk error'));
  try {
    await expect(editor.prepareLocalAi(editor.session, 400)).rejects.toThrow(/recovery copy/i);
  } finally { editor.destroy(); }
});

it('stops local AI before allocating a worker when the host reports too little memory', async () => {
  const { editor } = editorOn(new SlowDisk(Promise.resolve()));
  await editor.startRecovery();
  Object.assign(editor.capabilities, { models: { availableMemoryBytes: async () => 512 * 1024 ** 2 } });
  try {
    await expect(editor.prepareLocalAi(editor.session, 1600 * 1067)).rejects.toThrow(/memory.*2 GB.*output size/);
    await expect(editor.prepareLocalAi(editor.session, 4032 * 3024)).rejects.toThrow(/3 GB/);
    // The full-size output fits here, but the enlarged one still would not.
    Object.assign(editor.capabilities, { models: { availableMemoryBytes: async () => 3_100_000_000 } });
    await expect(editor.prepareLocalAi(editor.session, 4032 * 3024)).resolves.toBeUndefined();
    await expect(editor.prepareLocalAi(editor.session, 1600 * 1067 * 16)).rejects.toThrow(/4 GB.*output size/);
  } finally { editor.destroy(); }
});

it('allows a 12 MP object selection on Windows with 2.8 GB free and reports the measured threshold to one decimal', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/133.0' });
  const { editor } = editorOn(new SlowDisk(Promise.resolve()));
  let free: number | null = 2_800_000_000;
  Object.assign(editor.capabilities, { models: { availableMemoryBytes: async () => free } });
  try {
    await expect(editor.checkModelMemory('selection', 4032 * 3024)).resolves.toBeUndefined();
    free = 2_499_999_999;
    await expect(editor.checkModelMemory('selection', 4032 * 3024)).rejects.toThrow(/2\.5 GB.*Close other applications/);
    free = 2_500_000_000;
    await expect(editor.checkModelMemory('selection', 4032 * 3024)).resolves.toBeUndefined();
    await expect(editor.checkModelMemory('selection', 8000 * 6000)).rejects.toThrow(/memory/);
    free = null;
    await expect(editor.checkModelMemory('selection', 4032 * 3024)).resolves.toBeUndefined();
  } finally { editor.destroy(); }
});

it('checks Best quality against measured headroom without rounding up to the next whole GB', async () => {
  vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/133.0' });
  const { editor } = editorOn(new SlowDisk(Promise.resolve()));
  let free = 2_800_000_000;
  Object.assign(editor.capabilities, { models: { availableMemoryBytes: async () => free } });
  try {
    await expect(editor.checkModelMemory('best', 1600 * 1067)).resolves.toBeUndefined();
    free -= 1;
    await expect(editor.checkModelMemory('best', 1600 * 1067)).rejects.toThrow(/2\.8 GB.*Fast/);
  } finally { editor.destroy(); }
});
