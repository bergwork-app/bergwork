import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { createTauriHost } from '../../src-tauri/frontend/host';
import { decodeImageFile } from '../../../../packages/image-editor/src/io/imageImport';
import linux from '../../src-tauri/tauri.linux.conf.json';
import base from '../../src-tauri/tauri.conf.json';

afterEach(() => vi.unstubAllGlobals());

function desktop(native: string[], optIn = false, raw = false, locale?: 'de' | 'en') {
  const titles: (string | undefined)[] = [];
  const dialogs: string[][] = [];
  const names: string[][] = [];
  const open = async ({ title, filters }: { title?: string; filters: { name: string; extensions: string[] }[] }) => {
    titles.push(title);
    dialogs.push(filters[0]?.extensions ?? []);
    names.push(filters.map((filter) => filter.name));
    return null;
  };
  vi.stubGlobal('localStorage', { getItem: () => optIn ? 'on' : 'off' });
  vi.stubGlobal('window', { __TAURI__: { core: { invoke: async (name: string) => name === 'raw_codec_available' && raw }, dialog: { open, save: open } } });
  vi.stubGlobal('createImageBitmap', vi.fn(async (blob: Blob) => {
    if (!native.includes(blob.type)) throw new Error('No codec');
    return { width: 1, height: 1, close() {} };
  }));
  vi.stubGlobal('OffscreenCanvas', class {
    getContext() { return { drawImage() {}, getImageData: () => ({ data: new Uint8ClampedArray(4) }) }; }
  });
  const host = createTauriHost({ locale });
  return { host, files: host.capabilities!.files!, dialogs, names, titles };
}

it('hides missing decoders in all desktop pickers, retaining the built-in formats', async () => {
  const { host, files, dialogs } = desktop(['image/gif']);
  for (const kind of ['images', 'batch', 'content'] as const) await files.chooseFiles(kind);
  await host.chooseImages();
  await host.chooseContent!();
  expect(dialogs).toHaveLength(5);
  for (const extensions of dialogs) {
    expect(extensions).toEqual(expect.arrayContaining(['jpg', 'png', 'webp', 'tif']));
    expect(extensions.filter(x => ['heic', 'heif', 'avif', 'pdf', 'nef'].includes(x))).toEqual([]);
  }
  expect(dialogs[0]).toEqual(expect.arrayContaining(['gif', 'dng', 'psd', 'psb']));
  expect(dialogs[2]).toContain('svg');
  expect(dialogs[0]).toEqual(dialogs[3]);
  expect(dialogs[2]).toEqual(dialogs[4]);
});

it('offers photos beside projects when opening, only with available decoders', async () => {
  const { host, files, dialogs, names } = desktop(['image/gif']);
  await files.chooseFiles('project');
  await host.chooseProject();
  expect(names[0]).toEqual(['Projects and images', 'berg:work Image project or PSD']);
  expect(dialogs[0]).toEqual(expect.arrayContaining(['fwimg', 'psd', 'jpg', 'jpeg', 'png', 'webp', 'tif', 'gif']));
  expect(dialogs[0]!.filter(x => ['heic', 'avif', 'nef'].includes(x))).toEqual([]);
  expect(new Set(dialogs[0]).size).toBe(dialogs[0]!.length);
  expect(dialogs[1]).toEqual(dialogs[0]);
});

it('names titles and file types in German when the app is German', async () => {
  const { host, files, names, titles } = desktop([], false, false, 'de');
  for (const kind of ['images', 'project', 'content', 'brushes', 'batch'] as const) await files.chooseFiles(kind);
  for (const kind of ['project', 'png', 'jpeg', 'webp', 'avif', 'tiff', 'zip', 'recipe'] as const) {
    await files.chooseSaveTarget('Bild', kind);
    await host.chooseSaveTarget!('Bild', kind);
  }
  await files.chooseFolder!();
  await host.chooseImages(); await host.chooseContent!(); await host.chooseProject();
  expect(new Set(titles)).toEqual(new Set(['Datei öffnen', 'Speichern unter', 'Ordner auswählen']));
  expect(new Set(names.flat())).toEqual(new Set(['Bilder', 'Projekte und Bilder', 'berg:work Image-Projekt oder PSD', 'Platzierbare Inhalte',
    'Photoshop-Pinsel', 'Bilder und Projekte', 'PNG-Bild', 'JPEG-Bild', 'WebP-Bild', 'AVIF-Bild', 'TIFF-Bild', 'Exportierte Bilder (ZIP)', 'berg:work-Rezept']));
});

it.each([[false, true], [true, false], [true, true]])('honors RAW opt-in %s and available codec %s', async (optIn, installed) => {
  const { files, dialogs } = desktop(['image/heic', 'image/avif'], optIn, installed);
  await files.chooseFiles('images');
  expect(dialogs[0]).toEqual(expect.arrayContaining(['heic', 'heif', 'avif']));
  expect(dialogs[0]).not.toContain('gif');
  expect(dialogs[0]?.includes('nef')).toBe(optIn && installed);
});

it('does not register unavailable HEIC or optional LibRaw extensions with the Linux file manager', () => {
  const config = { ...base.bundle, ...linux.bundle };
  const supported = config.fileAssociations.flatMap(item => item.ext);
  expect(supported).toEqual(expect.arrayContaining(['fwimg', 'psd', 'png', 'jpeg', 'dng']));
  expect(supported.filter(x => ['heic', 'heif', 'cr3'].includes(x))).toEqual([]);
});

it('gives a conversion hint when a second invocation passes HEIC to a desktop without a codec', async () => {
  const { host } = desktop([]);
  const bytes = new Uint8Array(readFileSync('../../packages/image-editor/tests/e2e/heic-quadrants.heic'));
  await expect(decodeImageFile(bytes, 100000, { host: host.capabilities!.codecs })).rejects.toMatchObject({
    code: 'unsupported', message: expect.stringMatching(/^((?!browser).)*HEIC.*JPEG.*PNG/i),
  });
});
