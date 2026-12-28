/** Project archives: `.fwimg`, and `.zip` as written by earlier builds. Shared by every drop target. */
const PROJECT_FILE = /\.(fwimg|zip|comp)$/i;

export function isProjectFile(name: string): boolean {
  return PROJECT_FILE.test(name);
}

export const RAW_FILE = /\.(?:dng|3fr|arw|cr2|cr3|erf|kdc|mos|mrw|nef|nrw|orf|pef|raf|raw|rw2|rwl|srw)$/i;
export const RASTER_FILE = /\.(?:png|apng|jpe?g|gif|webp|avif|heic|heif|hif|tiff?|bmp)$/i;

function animatedPng(bytes: Uint8Array): boolean {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = 8; at + 12 <= bytes.byteLength; at += 12 + view.getUint32(at)) {
    const type = view.getUint32(at + 4);
    if (type === 0x6163544c) return true; // acTL precedes the first IDAT.
    if (type === 0x49444154) break;
  }
  return false;
}

/** WebP: the extended header says so in one bit. */
function animatedWebp(bytes: Uint8Array): boolean {
  return ascii(bytes, 0, 4) === 'RIFF' && ascii(bytes, 8, 8) === 'WEBPVP8X' && !!(bytes[20]! & 0x02);
}

/** GIF: a second picture among its blocks. */
function animatedGif(bytes: Uint8Array): boolean {
  if (!ascii(bytes, 0, 6).startsWith('GIF8')) return false;
  const table = (flags: number): number => flags & 0x80 ? 3 * 2 ** ((flags & 7) + 1) : 0;
  let at = 13 + table(bytes[10]!), pictures = 0;
  const skipBlocks = (): void => { while (at < bytes.length && bytes[at]) at += bytes[at]! + 1; at++; };
  while (at < bytes.length) {
    const kind = bytes[at];
    if (kind === 0x21) { at += 2; skipBlocks(); }
    else if (kind === 0x2c) {
      if (++pictures > 1) return true;
      at += 10 + table(bytes[at + 9]!) + 1;
      skipBlocks();
    } else break;
  }
  return false;
}

/** AVIF: a sequence names the brand `avis` in its first box. */
function animatedAvif(bytes: Uint8Array): boolean {
  if (ascii(bytes, 4, 4) !== 'ftyp') return false;
  const end = Math.min(bytes.length, new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0));
  for (let at = 8; at + 4 <= end; at += 4) if (at !== 12 && ascii(bytes, at, 4) === 'avis') return true;
  return false;
}

function ascii(bytes: Uint8Array, at: number, length: number): string {
  return String.fromCharCode(...bytes.subarray(at, at + length));
}

/** File types that may hold several pictures; their bytes tell whether this one does. */
export const MAY_BE_ANIMATED = /\.(?:webp|gif|avif|a?png)$/i;
const ANIMATED: Record<string, (bytes: Uint8Array) => boolean> = { webp: animatedWebp, gif: animatedGif, avif: animatedAvif, png: animatedPng };

/** Why this image can only be saved as a copy. Without `bytes` a type that can be animated counts as animated, except PNG. */
export function imageCopyReason(name: string, bytes?: Uint8Array): string | undefined {
  if (RAW_FILE.test(name)) return 'The original camera data cannot be written back to a RAW file.';
  if (/\.(?:tiff?|heic|heif|hif)$/i.test(name)) return 'The editor cannot preserve all pages, channels and metadata of this image.';
  const type = MAY_BE_ANIMATED.test(name) ? name.split('.').at(-1)!.toLowerCase() : null;
  if (type === 'apng' || type && (bytes ? ANIMATED[type]!(bytes) : type !== 'png')) {
    return 'The editor saves a single image and cannot preserve animation or additional frames.';
  }
}
