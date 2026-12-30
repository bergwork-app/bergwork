import { afterEach, expect, it, vi } from 'vitest';
import { installSelection } from '../../src/app/selectionFeature';
import { pixelClipboard } from '../../src/core/clipboard';
import { Raster } from '../../src/core/raster';
import { decodePngRGBA, encodePng } from '../../src/io/png';
import type { CapabilityHost } from '../../src/platform/hosts';
import { EditorController } from '../../src/ui/controller';

afterEach(() => { vi.unstubAllGlobals(); pixelClipboard.clear(); });

it.each(['event', 'menu'])('returns a re-encoded PNG to its original position and centres a changed image via %s', async via => {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  installSelection(editor);
  editor.session.createNewProject(480, 320, 'Source');
  const origin = { x: 87, y: 60 };
  const rgba = new Uint8Array(215 * 197 * 4).fill(255);
  const raster = Raster.fromPixels(215, 197, 4, rgba.slice());
  pixelClipboard.store({ raster, origin });
  await editor.clipboardHooks.toPngBlobData!(raster);
  vi.spyOn(editor, 'decodeImage').mockImplementation(async bytes => {
    const png = decodePngRGBA(bytes);
    return Raster.fromPixels(png.width, png.height, 4, png.data);
  });
  const paste = async () => {
    const file = new File([encodePng(rgba, 215, 197, 4, { dpi: 120, level: 0 }) as BlobPart],
      'image.png', { type: 'image/png' });
    const before = editor.session.document!.layers.length;
    if (via === 'event') {
      expect(editor.pasteEvent!({ clipboardData: { files: [file] } } as unknown as ClipboardEvent)).toBe(true);
    } else {
      vi.stubGlobal('navigator', { clipboard: { read: async () => [{ types: [file.type], getType: async () => file }] } });
      editor.features.paste!.run();
      await editor.whenFullyResolved();
    }
    await vi.waitFor(() => expect(editor.session.document!.layers.length).toBe(before + 1));
    return editor.session.activeLayer!.transform.origin;
  };
  try {
    expect(await paste()).toEqual(origin);
    expect(pixelClipboard.entry?.raster).toBe(raster);
    rgba[rgba.length - 4] = 0;
    expect(await paste()).toEqual({ x: 132, y: 61 });
    expect(pixelClipboard.entry).toBeNull();
  } finally { editor.destroy(); }
});

it('uses the desktop PNG only for a trusted paste without files or text and ignores late replies', async () => {
  const picture = new File([encodePng(new Uint8Array(16).fill(255), 2, 2, 4) as BlobPart], 'image.png', { type: 'image/png' });
  const readImage = vi.fn(async (): Promise<File | null> => picture);
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    capabilities: { clipboard: { version: 1, changeCount: async () => 1, readImage } },
    saveFile: async () => {}, reportError: vi.fn() } as CapabilityHost, 'en', 'dark');
  installSelection(editor);
  const event = (trusted: boolean, text = '') => ({ isTrusted: trusted,
    clipboardData: { files: [], getData: () => text } } as unknown as ClipboardEvent);
  const imported = vi.spyOn(editor, 'importFiles').mockResolvedValue([]);
  try {
    editor.pasteEvent!(event(false));
    editor.pasteEvent!(event(true, 'Text'));
    expect(readImage).not.toHaveBeenCalled();
    editor.pasteEvent!(event(true));
    await vi.waitFor(() => expect(imported).toHaveBeenCalledOnce());
    expect(imported.mock.calls[0]![0]).toEqual([picture]);
    readImage.mockResolvedValueOnce(null);
    editor.pasteEvent!(event(true));
    await new Promise(resolve => setTimeout(resolve, 0));
    editor.pasteEvent!(event(true));
    editor.newCanvasTab(40, 40);
    await new Promise(resolve => setTimeout(resolve, 0));
    expect(readImage).toHaveBeenCalledTimes(3);
    expect(imported).toHaveBeenCalledOnce();
  } finally { editor.destroy(); }
});

it('uses only the native reader for desktop Paste, even when the clipboard is busy', async () => {
  const read = vi.fn(async () => []);
  const readImage = vi.fn(async () => null);
  vi.stubGlobal('navigator', { clipboard: { read } });
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    capabilities: { clipboard: { version: 1, changeCount: async () => 1, readImage } },
    saveFile: async () => {}, reportError: vi.fn() } as CapabilityHost, 'en', 'dark');
  installSelection(editor);
  try {
    editor.session.createNewProject(40, 40, 'Paste');
    expect(readImage).not.toHaveBeenCalled();
    await editor.features.paste!.run();
    await editor.whenFullyResolved();
    expect(readImage).toHaveBeenCalledOnce();
    expect(read).not.toHaveBeenCalled();
  } finally { editor.destroy(); }
});

it('accepts an external image before the selection tools have loaded', async () => {
  const editor = new EditorController({ chooseImages: async () => [], chooseProject: async () => null,
    saveFile: async () => {}, reportError: vi.fn() }, 'en', 'dark');
  try {
    editor.session.createNewProject(100, 80);
    const file = new File([new Uint8Array([1])], 'image.png', { type: 'image/png' });
    vi.spyOn(editor, 'decodeImage').mockResolvedValue(Raster.blank(10, 20, 4));
    expect(editor.pasteEvent?.({ clipboardData: { files: [file] } } as unknown as ClipboardEvent)).toBe(true);
    await vi.waitFor(() => expect(editor.session.document!.layers).toHaveLength(2));
    expect(editor.session.activeLayer!.transform.origin).toEqual({ x: 45, y: 30 });
  } finally { editor.destroy(); }
});
