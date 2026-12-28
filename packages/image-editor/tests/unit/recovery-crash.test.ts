import { expect, it, vi } from 'vitest';
import type { HostAdapter } from '../../contracts';
import type { CanvasDocument, Layer } from '../../src/core/document';
import { newLayer } from '../../src/core/document';
import { makeTransform } from '../../src/core/geometry';
import { Raster } from '../../src/core/raster';
import { EditorSession } from '../../src/core/session';
import { RasterResidency, TileCache } from '../../src/core/storage';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';
import { CrashJournal } from '../../src/platform/journal';
import { RecoveryStore } from '../../src/platform/recovery';
import { EditorController } from '../../src/ui/controller';

const color = (value: number, width = 300) => Raster.fromPixels(width, 20, 4, new Uint8Array(width * 80).fill(value));
function project(...colors: number[]): { document: CanvasDocument; history: ReturnType<EditorSession['history']['exportState']> } {
  const session = new EditorSession();
  session.createNewProject(300, 20, 'Work');
  for (const value of colors) session.insertRaster(color(value), `Layer ${value}`);
  return { document: session.document!, history: session.history.exportState() };
}
/** What a new start of the program finds: every write that had happened, nothing after it. */
class DiskHost extends MemoryScratchHost {
  readonly states: Map<string, Uint8Array>[] = [];
  constructor(readonly disk = new Map<string, Uint8Array>()) { super(); for (const [key, bytes] of disk) void super.write(key, bytes); }
  override async write(key: string, bytes: Uint8Array, options?: { append?: boolean }): Promise<void> {
    await super.write(key, bytes, options);
    this.states.push(await this.copy());
  }
  async copy(): Promise<Map<string, Uint8Array>> {
    return new Map(await Promise.all((await this.list()).map(async (key) => [key, (await this.read(key))!.slice()] as const)));
  }
}
const put = (store: RecoveryStore, host: MemoryScratchHost, savedAt: number, work: ReturnType<typeof project>, id = 'tab') =>
  store.putState({ id, name: 'Work', savedAt, activeLayerId: null, ...work }, new RasterResidency(new TileCache(host)));
async function restart(disk: Map<string, Uint8Array>) {
  const host = new DiskHost(disk), store = new RecoveryStore(host), records = await store.previous();
  const residency = new RasterResidency(new TileCache(host));
  const layers = async (index = 0) => {
    const { document } = await store.recover(records[index]!, residency);
    const rasters = document.layers.flatMap((layer) => layer.raster ? [layer.raster] : []);
    const lease = await residency.ensureResident(rasters);
    try { return rasters.map((raster) => raster.pixel(299, 19)[0]); } finally { lease.release(); }
  };
  return { host, store, records, layers };
}

it('an end after any single write leaves the new copy or the one before, complete', async () => {
  const host = new DiskHost(), store = new RecoveryStore(host);
  await put(store, host, 1, project(10));
  const first = host.states.length;
  await put(store, host, 2, project(20, 30));
  const seen = new Set<string>();
  for (const [index, disk] of host.states.entries()) {
    const { records, layers } = await restart(disk);
    if (index < first - 1) { expect(records).toEqual([]); continue; }
    expect(records).toHaveLength(1);
    expect(records[0]!.damaged).toBeUndefined();
    seen.add((await layers()).join());
  }
  expect(seen).toEqual(new Set(['10', '20,30']));
});

it('takes the copy before when the newest is damaged, and says so when none is left', async () => {
  const host = new DiskHost(), store = new RecoveryStore(host);
  await put(store, host, 1, project(10));
  const old = new Set(await host.list('tiles/'));
  await put(store, host, 2, project(20));
  for (const damage of ['missing', 'changed'] as const) {
    const disk = await host.copy(), key = [...disk.keys()].find((name) => name.startsWith('tiles/') && !old.has(name))!;
    if (damage === 'missing') disk.delete(key); else disk.get(key)![5]! ^= 1;
    const { records, layers } = await restart(disk);
    expect(records).toMatchObject([{ savedAt: 1 }]);
    expect(await layers()).toEqual([10]);
  }
  const disk = await host.copy();
  for (const key of disk.keys()) if (key.startsWith('tiles/')) disk.delete(key);
  expect((await restart(disk)).records).toMatchObject([{ savedAt: 2, damaged: true }]);

  const reportError = vi.fn(), scratchHost = new DiskHost(disk);
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {},
    reportError, scratchHost } as HostAdapter, 'de', 'dark');
  vi.spyOn(editor, 'confirm').mockResolvedValue('recover');
  await editor.startRecovery();
  expect(editor.ui.getState().dialog).toMatchObject({ kind: 'alert', message: 'Die Wiederherstellungskopie von „Work“ ist beschädigt und lässt sich nicht öffnen.' });
  // Kept until the person discards it.
  expect((await scratchHost.list('recovery/')).length).toBe(1);
  editor.destroy();
});

it('waits for the disk once per copy in the desktop app, however many layers there are', async () => {
  const host = new DiskHost();
  Object.defineProperty(host, 'kind', { value: 'tauri' });
  await put(new RecoveryStore(host), host, 1, project(1, 2, 3, 4, 5));
  expect(host.flushCount).toBe(1);
});

it('two windows copy, finish and sweep at the same time without losing a tile', async () => {
  const host = new DiskHost(), windows = [new RecoveryStore(host), new RecoveryStore(host)] as const;
  await Promise.all([
    put(windows[0], host, 1, project(10, 11), 'a'), put(windows[1], host, 2, project(20, 21), 'b'),
    windows[0].collectGarbage(), windows[1].remove('c'),
    put(windows[0], host, 3, project(12), 'a'), windows[1].collectGarbage(),
  ]);
  const { records, layers } = await restart(await host.copy());
  expect(records.map(({ id, damaged }) => [id, damaged])).toEqual([['b', undefined], ['a', undefined]]);
  expect(await layers(0)).toEqual([20, 21]);
  expect(await layers(1)).toEqual([12]);
});

it('copies a change that was made while the program was still starting', async () => {
  const scratchHost = new DiskHost();
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {},
    reportError: vi.fn(), scratchHost } as HostAdapter, 'en', 'dark');
  const starting = editor.startRecovery();
  editor.session.createNewProject(300, 20, 'Early');
  editor.session.insertRaster(color(77), 'Drawn at once');
  await starting;
  await vi.waitFor(async () => expect(await new RecoveryStore(scratchHost).previous()).toHaveLength(1), { timeout: 5000 });
  editor.destroy();
});

it('finishes a copy on a slow disk although painting never pauses, and drops it once the project is saved', async () => {
  const scratchHost = new DiskHost(), saved = vi.fn(async () => {});
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: saved,
    reportError: vi.fn(), scratchHost } as HostAdapter, 'en', 'dark');
  await editor.startRecovery();
  editor.session.createNewProject(300, 20, 'Busy');
  const write = scratchHost.write.bind(scratchHost);
  vi.spyOn(scratchHost, 'write').mockImplementation(async (key, bytes, options) => {
    await new Promise((resolve) => setTimeout(resolve, 20));
    await write(key, bytes, options);
  });
  let copies: Awaited<ReturnType<RecoveryStore['previous']>> = [];
  for (let step = 1; step <= 160 && !copies.length; step++) {
    editor.session.insertRaster(color(step), `Stroke ${step}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
    copies = await new RecoveryStore(scratchHost).previous();
  }
  expect(copies).toHaveLength(1);
  expect(copies[0]!.damaged).toBeUndefined();
  // Saved while the next copy is being written: nothing is left to offer.
  await editor.save();
  expect(saved).toHaveBeenCalled();
  await vi.waitFor(async () => expect(await new RecoveryStore(scratchHost).previous()).toEqual([]), { timeout: 8000 });
  await new Promise((resolve) => setTimeout(resolve, 1000));
  expect(await new RecoveryStore(scratchHost).previous()).toEqual([]);
  editor.destroy();
}, 20_000);

it('reads old copies one at a time and stops at the first good one', async () => {
  const host = new DiskHost(), journal = new CrashJournal(host, 'recovery/long-day.fwj');
  for (let time = 1; time <= 40; time++) await journal.appendState(new TextEncoder().encode(`{"n":${time}}`), { name: 'Day', time, instance: 'old' });
  const parse = vi.spyOn(JSON, 'parse');
  for await (const copy of journal.copies()) { expect(copy.commit.time).toBe(40); break; }
  expect(parse).toHaveBeenCalledTimes(1);
  parse.mockRestore();
});

it('writes a damaged color table or pattern of an earlier session again', async () => {
  const work = project(10), bytes = Uint8Array.of(1, 2, 3, 4);
  const document = { ...work.document, resources: [{ id: 'p', role: 'pattern' as const, mime: 'x/y', bytes }] };
  const host = new DiskHost();
  await put(new RecoveryStore(host), host, 1, { ...work, document });
  const disk = await host.copy(), key = [...disk.keys()].find((name) => name.startsWith('assets/'))!;
  disk.set(key, new Uint8Array(4));
  const next = new DiskHost(disk);
  await put(new RecoveryStore(next), next, 2, { ...work, document });
  const { records } = await restart(await next.copy());
  expect(records).toMatchObject([{ savedAt: 2 }]);
  expect(records[0]!.damaged).toBeUndefined();
});

it.each(['en', 'de'] as const)('says first that the disk is full, and copies again after a save (%s)', async (locale) => {
  const scratchHost = new DiskHost(), reportError = vi.fn();
  Object.defineProperty(scratchHost, 'kind', { value: 'tauri' });
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null, saveFile: async () => {},
    reportError, scratchHost } as HostAdapter, locale, 'dark');
  await editor.startRecovery();
  const write = vi.spyOn(scratchHost, 'write').mockRejectedValue('No space left on device (os error 28)');
  editor.session.createNewProject(300, 20, 'Full');
  editor.session.insertRaster(color(5), 'Layer');
  await vi.waitFor(() => expect(editor.ui.getState().dialog).toMatchObject({ kind: 'alert', message: expect.stringMatching(/^(The disk is full|Die Platte ist voll)\. [^\n]+$/) }), { timeout: 5000 });
  write.mockRestore();
  await editor.save();
  editor.session.insertRaster(color(6), 'Later');
  await vi.waitFor(async () => expect(await new RecoveryStore(scratchHost).previous()).toHaveLength(1), { timeout: 5000 });
  editor.destroy();
});

it('keeps the color tables of gray and CMYK Photoshop files, also from copies of earlier versions', async () => {
  const gray = Float32Array.from({ length: 256 }, (_, i) => i / 300), inverse = Uint8Array.from({ length: 81 }, (_, i) => i * 3),
    forward = Uint8Array.from({ length: 108 }, (_, i) => i * 2);
  const psd = { psdColorMode: 4, psdGrayTransfer: gray, psdCmykTransfer: { inverseSize: 3, inverse, forwardSize: 3, forward } };
  const transform = makeTransform({ x: 0, y: 0 }, { width: 300, height: 20 });
  const work = project(10);
  const document = { ...work.document, ...psd, layers: [...work.document.layers, newLayer({ id: 'levels', name: 'Levels', kind: 'adjustment', transform,
    adjustment: { kind: 'Invert', schemaVersion: 1, parameters: {}, ...psd } as never }) as Layer] } as CanvasDocument;
  const check = async (disk: Map<string, Uint8Array>) => {
    const { host, store, records } = await restart(disk);
    expect(records).toHaveLength(1);
    const back = (await store.recover(records[0]!, new RasterResidency(new TileCache(host)))).document as CanvasDocument & typeof psd;
    for (const value of [back, back.layers.at(-1)!.adjustment as unknown as typeof psd]) {
      expect(value.psdGrayTransfer).toEqual(gray);
      expect(value.psdCmykTransfer).toEqual(psd.psdCmykTransfer);
    }
  };
  const host = new DiskHost();
  await put(new RecoveryStore(host), host, 1, { ...work, document });
  await check(await host.copy());
  // As 0.1.3 wrote it: plain numbers in the JSON.
  const plain = JSON.parse(JSON.stringify(psd)) as typeof psd, legacy = new DiskHost();
  await put(new RecoveryStore(legacy), legacy, 1, { ...work, document: { ...document, ...plain,
    layers: [...work.document.layers, { ...document.layers.at(-1)!, adjustment: { kind: 'Invert', schemaVersion: 1, parameters: {}, ...plain } } as never] } as CanvasDocument });
  await check(await legacy.copy());
});
