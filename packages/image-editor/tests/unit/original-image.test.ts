import { describe, expect, it, vi } from 'vitest';
import { imageCopyReason } from '../../src/ui/projectFiles';
import { EditorController } from '../../src/ui/controller';
import { encodeWebp } from '../../src/io/webp';
import { encodeTiff } from '../../src/io/tiffEncode';

describe('protect originals that the editor cannot write back', () => {
  it.each(['photo.NEF', 'photo.dng', 'photo.HEIC', 'photo.tiff', 'photo.heif', 'photo.gif', 'photo.webp', 'photo.avif'])(
    'explains the required copy for %s', (name) => expect(imageCopyReason(name)).toBeTruthy());

  it('distinguishes an animated PNG from a still image', () => {
    const header = new Uint8Array(53);
    header[11] = 13;
    header.set(new TextEncoder().encode('acTL'), 37);
    expect(imageCopyReason('sequence.png', header)).toMatch(/animation/);
    header.set(new TextEncoder().encode('IDAT'), 37);
    expect(imageCopyReason('still.png', header)).toBeUndefined();
  });

  const bytes = (...parts: (string | number[])[]) => Uint8Array.from(parts.flatMap((part) => typeof part === 'string'
    ? [...part].map((letter) => letter.charCodeAt(0)) : part));
  const frame = [0x2c, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 2, 0x44, 1, 0];
  const gif = (...frames: number[][]) => bytes('GIF89a', [1, 0, 1, 0, 0x80, 0, 0, 1, 2, 3, 4, 5, 6], ...frames, [0x3b]);
  it.each([
    ['still.webp', bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8 ', [0, 0, 0, 0, 2, 0, 0, 0]), false],
    ['transparent.webp', bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 0x10, 0, 0, 0]), false],
    ['moving.webp', bytes('RIFF', [0, 0, 0, 0], 'WEBPVP8X', [10, 0, 0, 0, 0x12, 0, 0, 0]), true],
    ['still.gif', gif([0x21, 0xf9, 4, 0, 0, 0, 0, 0], frame), false],
    ['moving.gif', gif(frame, [0x21, 0xf9, 4, 0, 0, 0, 0, 0], frame), true],
    ['still.avif', bytes([0, 0, 0, 24], 'ftypavif', [0, 0, 0, 0], 'avifmif1'), false],
    ['moving.avif', bytes([0, 0, 0, 24], 'ftypavis', [0, 0, 0, 0], 'avifavis'), true],
  ] as const)('warns about a lost animation only when there is one: %s', (name, data, animated) => {
    expect(!!imageCopyReason(name, data)).toBe(animated);
  });

  it('opens and saves a still WebP without the warning', async () => {
    const pixels = new Uint8Array(4 * 4 * 4).fill(200), webp = await encodeWebp(pixels, 4, 4, { lossless: true });
    const target = { name: 'photo.fwimg' }, writeFile = vi.fn();
    const files = { version: 1 as const, chooseSaveTarget: vi.fn(async () => target), writeFile, readFile: async () => new Blob([]),
      chooseFiles: async () => [], recentFiles: async () => [], recordRecentFile: async () => {}, onOpenFiles: () => () => {} };
    const host = { capabilities: { files }, chooseImages: async () => [], chooseProject: async () => null,
      saveFile: vi.fn(), reportError: vi.fn() };
    const editor = new EditorController(host, 'en', 'dark');
    await editor.importFiles([new File([webp as BlobPart], 'photo.webp', { type: 'image/webp' })]);
    const confirm = vi.spyOn(editor, 'confirm');
    await editor.save();
    expect(confirm).not.toHaveBeenCalled();
  });

  it('a TIFF opened as an image never receives a project archive', async () => {
    const source = { name: 'pages.tif', id: '/pages.tif' };
    const tiff = encodeTiff(Uint8Array.of(17, 81, 23, 255), 1, 1, { alpha: true });
    const files = {
      version: 1 as const, saveTargetFor: () => source, chooseSaveTarget: vi.fn(async () => source),
      writeFile: vi.fn(), readFile: async () => new Blob([tiff as BlobPart], { type: 'image/tiff' }),
      chooseFiles: async () => [], recentFiles: async () => [], recordRecentFile: async () => {}, onOpenFiles: () => () => {},
    };
    const host = { capabilities: { files }, chooseImages: async () => [], chooseProject: async () => null,
      saveFile: vi.fn(), reportError: vi.fn() };
    const editor = new EditorController(host, 'en', 'dark');
    await editor.openHostFiles([source]);
    expect(editor.session.document?.layers).toHaveLength(1);
    const confirm = vi.spyOn(editor, 'confirm').mockResolvedValue('copy');
    editor.session.addBlankLayer();
    await editor.save();
    expect(confirm.mock.calls[0]?.[1]).toMatch(/pages/);
    expect(files.chooseSaveTarget).toHaveBeenCalledOnce();
    expect(files.writeFile).not.toHaveBeenCalled();
    expect(editor.session.isModified).toBe(true);
  });
});
