import { describe, expect, it, vi } from 'vitest';
import type { HostAdapter } from '../../contracts';
import type { CanvasDocument } from '../../src/core/document';
import { uuid } from '../../src/core/ids';
import { writeCompZip } from '../../src/io/compPackage';
import { writeArchive } from '../../src/io/project';
import { EditorController } from '../../src/ui/controller';

const host: HostAdapter = {
  chooseImages: async () => [], chooseProject: async () => null,
  saveFile: async () => undefined, reportError: () => undefined,
};

function archive(name: string): Blob {
  return writeArchive(document(name), name, null).blob;
}

function document(name: string): CanvasDocument {
  return {
    id: name, width: 7, height: 5, resolution: 72, layers: [], artboards: [], selection: null,
  };
}

async function deferredComp(name: string): Promise<{ blob: Blob; release: () => void }> {
  const bytes = await writeCompZip({ ...document(name), id: uuid() }, { name });
  let resolve!: (bytes: ArrayBuffer) => void;
  const pending = new Promise<ArrayBuffer>((done) => { resolve = done; });
  return {
    blob: { arrayBuffer: () => pending } as Blob,
    release: () => resolve(bytes.slice().buffer as ArrayBuffer),
  };
}

describe('project-open transaction', () => {
  it('selects a blank loading tab before asynchronous archive decoding can expose stale project state', async () => {
    const controller = new EditorController(host, 'en', 'dark');
    controller.session.createNewProject(30, 20);
    controller.session.addBlankLayer();
    controller.session.addBlankLayer();
    const previous = controller.workspace.current;
    expect(previous.session.document?.layers).toHaveLength(3);

    const opening = controller.openArchive(archive('dropped'), 'dropped.fwimg');
    const reserved = controller.workspace.current;
    expect(reserved).not.toBe(previous);
    expect(reserved.title).toBe('dropped');
    expect(reserved.session.isProjectBusy).toBe(true);
    expect(reserved.session.document).toBeNull();

    await opening;
    expect(controller.workspace.current).toBe(reserved);
    expect(reserved.session.isProjectBusy).toBe(false);
    expect(reserved.session.document).toMatchObject({ id: 'dropped', width: 7, height: 5, layers: [] });
  });

  it('keeps the last of concurrent drops selected regardless of decode completion order', async () => {
    const controller = new EditorController(host, 'en', 'dark');
    controller.session.createNewProject(10, 10);
    const firstArchive = await deferredComp('first');
    const secondArchive = await deferredComp('second');
    const first = controller.openArchive(firstArchive.blob, 'first.comp');
    const firstTab = controller.workspace.current;
    const second = controller.openArchive(secondArchive.blob, 'second.comp');
    const secondTab = controller.workspace.current;

    expect(secondTab).not.toBe(firstTab);
    secondArchive.release();
    await second;
    expect(controller.workspace.current).toBe(secondTab);
    firstArchive.release();
    await first;
    expect(controller.workspace.current).toBe(secondTab);
    expect(controller.workspace.tabs.map((tab) => tab.title)).toEqual(['Untitled', 'first', 'second']);
  });
});

it('shows only the saved composite while the original is still loading', async () => {
  const { Raster } = await import('../../src/core/raster');
  const { decodePng } = await import('../../src/io/png');
  const editor = new EditorController(host, 'en', 'dark');
  editor.session.createNewProject(2000, 2000, 'Poster');
  editor.session.insertRaster(Raster.fromPixels(2000, 2000, 4, new Uint8Array(16_000_000).fill(255)), 'White');
  const archive = await editor.archive();
  const other = new EditorController(host, 'en', 'dark');
  const opening = other.openArchive(archive, 'poster.fwimg');
  const loading = other.session;
  let preview: Blob | null = null;
  loading.subscribe(() => {
    if (!loading.projectPreview) return;
    expect(loading.document).toBeNull();
    expect(loading.isProjectBusy).toBe(true);
    preview = loading.projectPreview;
  });
  await opening;
  expect(preview).toBeTruthy();
  const small = decodePng(new Uint8Array(await preview!.arrayBuffer()));
  expect(small.width).toBe(256);
  expect([...small.data.slice(0, 4)]).toEqual([255, 255, 255, 255]);
  expect(loading.projectPreview).toBeNull();
  expect(loading.document?.width).toBe(2000);
  expect(loading.isModified).toBe(false);
  editor.destroy();
  other.destroy();
});

it('omits the thumbnail when a shape or vector mask could conceal pixels', async () => {
  const { writeArchiveStreaming } = await import('../../src/io/project');
  const { rectanglePath } = await import('../../src/core/vector');
  const { newLayer } = await import('../../src/core/document');
  const { makeTransform } = await import('../../src/core/geometry');
  const { Raster } = await import('../../src/core/raster');
  const transform = makeTransform({ x: 0, y: 0 }, { width: 2048, height: 2048 });
  const image = newLayer({ id: 'image', name: 'Image', transform,
    raster: Raster.fromPixels(1, 1, 4, Uint8Array.of(255, 0, 0, 255)) });
  const mask = newLayer({ ...image, vectorMask: { schemaVersion: 1, enabled: true, inverted: false,
    density: 1, feather: 0, paths: [rectanglePath(1024, 2048)] } });
  const cover = newLayer({ id: 'shape', kind: 'vector', name: 'Cover', transform, paths: [rectanglePath(2048, 2048)] });
  for (const layers of [[mask], [image, cover]]) {
    const doc = { ...document('Drawing'), width: 2048, height: 2048, layers };
    const archive = await writeArchiveStreaming(doc, 'Drawing', image.id);
    expect(archive.sourceHeaders.has('preview.png')).toBe(false);
  }
});

it('keeps the WebKitGTK thumbnail within the preview limit without compressing it before the layers', async () => {
  const { unzipSync } = await import('fflate');
  const editor = new EditorController(host, 'en', 'dark');
  const { decodePng } = await import('../../src/io/png');
  vi.stubGlobal('navigator', { userAgent: 'Linux AppleWebKit/605.1.15' });
  try {
    editor.session.createNewProject(2000, 2000, 'Poster');
    const archive = await editor.archive();
    const preview = unzipSync(new Uint8Array(await archive.arrayBuffer()))['preview.png']!;
    // Even a blank preview uses stored DEFLATE blocks and fits the bounded reader.
    expect(preview.length).toBeGreaterThan(256 * 256 * 4);
    expect(preview.length).toBeLessThan(300_000);
    const decoded = decodePng(preview);
    expect([decoded.width, decoded.height, decoded.data[3]]).toEqual([256, 256, 0]);
  } finally { vi.unstubAllGlobals(); editor.destroy(); }
});
