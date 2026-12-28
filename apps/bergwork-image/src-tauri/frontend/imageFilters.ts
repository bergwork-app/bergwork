import { browserDecode } from '../../../../packages/image-editor/src/io/imageImport';
import type { CodecHost } from '../../../../packages/image-editor/src/platform/hosts';
import type { FileDialogText } from '../../../../packages/image-editor/src/platform/fileDialogText';

// Small synthetic files exercise the same ImageBitmap and canvas readback path as
// import. MIME registration alone does not imply a usable decoder in WebKitGTK.
const samples = {
  gif: 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==',
  // 2 × 2 neutral YUV420 frame encoded by avifenc.
  avif: 'AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAA' +
    'AAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAIAAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFD' +
    'b2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAgAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJu' +
    'Y2x4AAEADQAGAAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAKG1kYXQSAAoIGAA2iAhoMCAyEheHh4YhhJJJJkEAAJA+tbGC2g==',
  // The two-color heic-quadrants.heic fixture from the editor tests.
  heic: 'AAAAHGZ0eXBoZWljAAAAAG1pZjFoZWljbWlhZgAAAVZtZXRhAAAAAAAAACFoZGxyAAAAAAAAAABwaWN0AAAAAAAAAAAAAAAAAAAAAA5w' +
    'aXRtAAAAAAABAAAAImlsb2MAAAAAREAAAQABAAAAAAF6AAEAAAAAAAAALwAAACNpaW5mAAAAAAABAAAAFWluZmUCAAAAAAEAAGh2YzEA' +
    'AAAA1mlwcnAAAAC3aXBjbwAAAHhodmNDAQNwAAAAAAAAAAAAHvAA/P34+AAADwMgAAEAGEABDAH//wNwAAADAJAAAAMAAAMAHroCQCEA' +
    'AQArQgEBA3AAAAMAkAAAAwAAAwAeoCCBBZbqSSmubgIaDAgAAAMACAAAAwAIQCIAAQAHRAHBcrAiQAAAABRpc3BlAAAAAAAAAEAAAABA' +
    'AAAAE2NvbHJuY2x4AAEADQAGgAAAABBwaXhpAAAAAAMICAgAAAAXaXBtYQAAAAAAAAABAAEEgQIDBAAAADdtZGF0AAAAKygBrwa4Y7Dc' +
    '/9VyP///AWj6H+9g6NYbfr6h3/9/ZX//7MR5/+wMFX+vMvA=',
};

async function readable(type: keyof typeof samples): Promise<boolean> {
  try {
    const bytes = Uint8Array.from(atob(samples[type]), c => c.charCodeAt(0));
    const { width, height, data } = await browserDecode(bytes, 'image/' + type);
    return width > 0 && height > 0 && data.length === width * height * 4;
  } catch { return false; }
}

export const cameraExtensions = ['3fr', 'arw', 'cr2', 'cr3', 'erf', 'kdc', 'mos', 'mrw', 'nef', 'nrw', 'orf', 'pef', 'raf', 'raw', 'rw2', 'rwl', 'srw'];

export function imageFilters(codecs: CodecHost, text: (value: FileDialogText) => string) {
  let supported: Promise<boolean[]> | undefined;
  return async (kind: 'images' | 'batch' | 'content') => {
    supported ??= Promise.all([readable('gif'), readable('avif'), readable('heic')]);
    const [gif, avif, heic] = await supported;
    const extensions = ['png', 'jpg', 'jpeg', 'webp', 'tif', 'tiff'];
    if (gif) extensions.push('gif');
    if (avif) extensions.push('avif');
    if (heic) extensions.push('heic', 'heif');
    // No PDF placement host is installed in this app.
    if (kind === 'content') return { name: text('Placeable content'), extensions: [...extensions, 'svg', 'fwimg'] };
    extensions.push('psd', 'psb');
    if (kind === 'batch') return { name: text('Images and projects'), extensions: [...extensions, 'fwimg'] };
    extensions.push('dng');
    // The preference may change while this editor is running.
    if (codecs.systemRawEnabled?.() && await window.__TAURI__.core.invoke<boolean>('raw_codec_available').catch(() => false)) {
      extensions.push(...cameraExtensions);
    }
    return { name: text('Images'), extensions };
  };
}
