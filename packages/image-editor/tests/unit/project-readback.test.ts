import { describe, expect, it, vi } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { Raster } from '../../src/core/raster';
import { encodeCmykJpeg } from '../../src/io/jpegCmykEncode';
import { encodeWebp } from '../../src/io/webp';
import { encodeTiff } from '../../src/io/tiffEncode';
import { MemoryScratchHost } from '../../src/platform/memoryScratchHost';
import { RecoveryStore } from '../../src/platform/recovery';
import { EditorController } from '../../src/ui/controller';
import { checkProjectSource } from './projectSource';

function sample() {
  const reportError = vi.fn(), chooseSaveTarget = vi.fn(async (): Promise<{ name: string; id: string } | null> => null);
  const target = { name: 'drawing.fwimg', id: '/drawing.fwimg' };
  let saved: Blob;
  const files = {
    version: 1 as const, readFile: async () => saved, saveTargetFor: () => target,
    readSaveTarget: async () => saved, chooseSaveTarget, writeFile: vi.fn(async (_: unknown, blob: Blob) => { saved = blob; }),
    chooseFiles: async () => [], recentFiles: async () => [], recordRecentFile: async () => {}, onOpenFiles: () => () => {},
  };
  const host = { scratchHost: new MemoryScratchHost(), capabilities: { files }, chooseImages: async () => [], chooseProject: async () => null,
    saveFile: vi.fn(), reportError };
  const editor = new EditorController(host, 'en', 'dark');
  const session = editor.session;
  for (const [name, red] of [['Good', 100], ['Bad', 200]] as const) {
    session.insertRaster(Raster.fromPixels(1, 1, 4, Uint8Array.of(red, 42, 3, 255)), name);
  }
  return { editor, host, target, files, setSaved: (blob: Blob) => { saved = blob; } };
}

describe('project readback', () => {
  for (const [width, height] of [[8, 8], [12_000, 8]] as const) {
    it(`round-trips JPEG, WebP and TIFF at ${width} × ${height}`, async () => {
      const data = new Uint8Array(width * height * 4).fill(123);
      await checkProjectSource(encodeCmykJpeg(data, width, height, 0.92));
      await checkProjectSource(await encodeWebp(data, width, height, { lossless: true }));
      await checkProjectSource(encodeTiff(data, width, height, { alpha: true }));
    });
  }

  it('saves a project that will not open whole, and says so once with the layer', async () => {
    const { editor, target, files, host } = sample();
    const session = editor.session, document = session.document!;
    // Nothing in the program makes this; it stands for whatever we do not know of.
    const layers = document.layers.map((layer, index) => (index ? layer : { ...layer, name: 'Broken', opacity: 2 }));
    session.installProject({ ...document, layers }, layers[0]!.id, 'Drawing');
    session.history.markUnsaved();
    files.chooseSaveTarget.mockResolvedValue(target);
    await editor.save();
    expect(files.writeFile).toHaveBeenCalledOnce();
    expect(session.isModified).toBe(false);
    expect(editor.ui.getState().dialog).toBeNull();
    await vi.waitFor(() => expect(session.saveNotice).toMatchObject({ layers: ['Broken'], photoshop: false }));
    expect(host.reportError).toHaveBeenCalledWith(expect.objectContaining({ code: 'save-reopen-check', message: expect.stringContaining('Broken') }));
    // Once per project, however often it is saved.
    session.saveNotice = null;
    session.history.markUnsaved();
    await editor.save();
    expect(files.writeFile).toHaveBeenCalledTimes(2);
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(session.saveNotice).toBeNull();
    editor.destroy();
  });

  it('says nothing about a project that opens whole', async () => {
    const { editor, target, files, host } = sample();
    files.chooseSaveTarget.mockResolvedValue(target);
    editor.session.addAdjustment('Colour Lookup'); // No table chosen yet.
    await editor.save();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(editor.session.saveNotice).toBeNull();
    expect(host.reportError).not.toHaveBeenCalled();
    editor.destroy();
  });

  it('only detaches broken parent and clipping links on a partial open', async () => {
    const { editor, host } = sample();
    const entries = unzipSync(new Uint8Array(await (await editor.archive()).arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
    const [paint, ink] = manifest.layers;
    const group = { ...paint, kind: 'group', id: 'group', assetId: undefined };
    manifest.layers = [group, { ...paint, parentId: group.id }, { ...ink, parentId: group.id, clippedTo: paint.id },
      { ...group, id: 'broken', parentId: 'missing' }, { ...paint, id: 'child', parentId: 'broken', clippedTo: 'missing' },
      { ...group, id: 'loop', parentId: 'loop' }, { ...ink, id: 'clip', clippedTo: 'clip' }];
    entries['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest));
    const other = new EditorController(host, 'en', 'dark');
    await other.openArchive(new Blob([zipSync(entries) as BlobPart]));
    expect(other.session.isModified).toBe(true);
    expect(other.session.document!.layers.map((layer) => [layer.parentId, layer.maskSourceId])).toEqual([
      [null, null], ['group', null], ['group', paint.id], [null, null], ['broken', null], [null, null], [null, null],
    ]);
    other.destroy();
    editor.destroy();
  });

  it('detects an altered retained JPEG header even if the signature still matches', async () => {
    const { editor, target, files, host } = sample();
    const jpeg = encodeCmykJpeg(new Uint8Array(8 * 8 * 4).fill(201), 8, 8, 0.9);
    await editor.importFiles([new File([jpeg as BlobPart], 'photo.jpg')]);
    files.chooseSaveTarget.mockResolvedValue(target);
    let at = -1;
    files.readSaveTarget = async () => {
      const data = new Uint8Array(await (await files.readFile()).arrayBuffer());
      at = Buffer.from(data).indexOf(jpeg);
      data[at + 4] = 255;
      data[at + 5] = 255;
      return new Blob([data]);
    };
    await editor.save();
    expect(at).toBeGreaterThan(0);
    expect(files.writeFile).toHaveBeenCalledOnce();
    expect(editor.session.isModified).toBe(true);
    expect(host.reportError).toHaveBeenCalledOnce();
  });

  it('keeps unsaved changes and reports a saved archive with a bad image header', async () => {
    const { editor, target, files, host } = sample();
    const store = new RecoveryStore(host.scratchHost);
    await editor.startRecovery();
    editor.session.addBlankLayer();
    await vi.waitFor(async () => expect(await store.previous()).toHaveLength(1), { timeout: 5000 });
    files.chooseSaveTarget.mockResolvedValue(target);
    let at = -1;
    files.readSaveTarget = async () => {
      const data = new Uint8Array(await (await files.readFile()).arrayBuffer());
      at = Buffer.from(data).indexOf(Buffer.from([137, 80, 78, 71]));
      data[at] = 0;
      return new Blob([data]);
    };
    await editor.save();
    expect(at).toBeGreaterThan(0);
    expect(files.writeFile).toHaveBeenCalledOnce();
    expect(editor.session.isModified).toBe(true);
    expect(host.reportError).toHaveBeenCalledOnce();
    expect(await store.previous()).toHaveLength(1);
    files.readSaveTarget = files.readFile;
    await editor.save();
    expect(editor.session.isModified).toBe(false);
    await vi.waitFor(async () => expect(await store.previous()).toHaveLength(0));
    editor.destroy();
  });

  it('keeps the document when only a history snapshot is unreadable', async () => {
    const { editor, host } = sample();
    const entries = unzipSync(new Uint8Array(await (await editor.archive()).arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
    delete entries[manifest.history.snapshots[0].path];
    const other = new EditorController(host, 'en', 'dark');
    await other.openArchive(new Blob([zipSync(entries) as BlobPart]));
    expect(other.session.document?.layers).toHaveLength(2);
    expect(other.session.isModified).toBe(true);
    expect(other.session.history.undoCount).toBe(0);
    expect(other.ui.getState().dialog).toMatchObject({ kind: 'alert' });
  });

  it.each(['content', 'record', 'header'])('opens readable layers and protects a project with a broken %s', async (damage) => {
    const { editor, host, files, target, setSaved } = sample();
    const entries = unzipSync(new Uint8Array(await (await editor.archive()).arrayBuffer()));
    const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
    if (damage === 'content') entries[manifest.assets[1].path] = Uint8Array.of(137, 80, 78, 71);
    if (damage === 'record') {
      manifest.assets[1].width = -1;
      entries['manifest.json'] = new TextEncoder().encode(JSON.stringify(manifest));
    }
    const archive = zipSync(entries);
    if (damage === 'header') {
      const offset = Buffer.from(archive).indexOf(manifest.assets[1].path);
      expect(offset).toBeGreaterThanOrEqual(30);
      archive[offset - 30] = 0;
    }
    setSaved(new Blob([archive as BlobPart]));
    const other = new EditorController(host, 'en', 'dark');
    await other.openHostFiles([target]);
    expect(other.session.document?.layers.map((layer) => layer.name)).toContain('Good');
    expect(other.session.document?.layers[0]?.raster?.pixel(0, 0)).toEqual([100, 42, 3, 255]);
    expect(other.ui.getState().dialog).toMatchObject({ kind: 'alert' });
    expect(other.session.isModified).toBe(true);
    other.showDialog(null);
    await other.save();
    expect(files.chooseSaveTarget).toHaveBeenCalledOnce();
    expect(files.writeFile).not.toHaveBeenCalled();
  });
});

it('salvages readable layers on Open but never accepts a damaged journal as restored', async () => {
  const { editor, host } = sample();
  const entries = unzipSync(new Uint8Array(await (await editor.archive()).arrayBuffer()));
  const manifest = JSON.parse(new TextDecoder().decode(entries['manifest.json']));
  entries[manifest.assets[1].path] = Uint8Array.of(137, 80, 78, 71);
  const archive = new Blob([zipSync(entries) as BlobPart]);
  const opened = new EditorController(host, 'en', 'dark');
  await opened.openArchive(archive);
  expect(opened.session.document?.layers.map((layer) => layer.name)).toContain('Good');
  expect(opened.session.isModified).toBe(true);
  const store = new RecoveryStore(host.scratchHost);
  await store.put({ id: 'old', name: 'recovery', savedAt: 1, archive, size: archive.size });
  const recovering = new EditorController(host, 'en', 'dark');
  vi.spyOn(recovering, 'confirm').mockResolvedValue('recover');
  await recovering.startRecovery();
  expect(recovering.session.document).toBeNull();
  expect(host.reportError).toHaveBeenCalledWith(expect.objectContaining({ code: 'recovery-failed' }));
  expect(await new RecoveryStore(host.scratchHost).previous()).toMatchObject([{ id: 'old' }]);
  recovering.destroy();
});
