// What an opaque picture or an opaque filled area hides at a point: a click takes what is seen there, so the hit rule
// (selection-stack.js) puts the hidden objects behind the visible ones. Alt+click and the stack list still reach them.
// Only what is certain counts as covering: the worker gives such an object its `cover` (pdfium-worker.js
// `pageObjectCover`: no transparency, no pattern, an upright clip). A picture's own clear parts are read from a small
// raster of it, asked for once per picture while the page is idle; no click waits for it.

/** Long edge of the raster that tells the clear parts of a picture. */
export const PICTURE_ALPHA_EDGE = 96;
const SOLID = 200;
const JPEG = new Set(['DCTDecode', 'DCT', 'JPXDecode']);

const inside = (box, point) => Boolean(box) && point.x >= box.left && point.x <= box.right && point.y >= box.bottom && point.y <= box.top;

/** The paint order of a page object: later is above. A nested object has the place of its top-level Form, which it never hides. */
export function paintRank(object) {
  const top = object?.nested === true ? object.parentObjectIndex : object?.objectIndex;
  const rank = top == null || top === '' ? NaN : Number(top);
  return Number.isFinite(rank) ? rank : null;
}

const alphas = new WeakMap();

/** Keeps what the raster of a picture says: `alpha` per pixel, or null where it could not be read. */
export function keepPictureAlpha(object, raster) {
  const { width = 0, height = 0, pixels = null } = raster || {};
  if (!(width > 0 && height > 0) || pixels?.byteLength !== width * height * 4) { alphas.set(object, null); return; }
  const bytes = ArrayBuffer.isView(pixels) ? new Uint8Array(pixels.buffer, pixels.byteOffset, pixels.byteLength) : new Uint8Array(pixels);
  const alpha = new Uint8Array(width * height);
  for (let at = 0; at < alpha.length; at += 1) alpha[at] = bytes[at * 4 + 3];
  alphas.set(object, { width, height, alpha });
}

export const pictureAlphaAsked = object => alphas.has(object);
export const forgetPictureAlpha = object => alphas.delete(object);
export const markPictureAlphaAsked = object => { if (!alphas.has(object)) alphas.set(object, undefined); };

/** Whether the picture hides what lies under it at a point (PDF page space). */
export function pictureCovers(object, point) {
  if (!inside(object?.cover, point)) return false;
  const known = alphas.get(object);
  // Asked and not answered yet: a picture is far more often opaque than not.
  if (known === undefined && alphas.has(object)) return true;
  if (!known) return (object.image?.filters || []).some(filter => JPEG.has(filter));
  const matrix = object.pageMatrix || object.matrix;
  const det = matrix ? matrix.a * matrix.d - matrix.b * matrix.c : 0;
  if (!det) return false;
  const dx = point.x - matrix.e, dy = point.y - matrix.f;
  const u = (dx * matrix.d - dy * matrix.c) / det, v = (dy * matrix.a - dx * matrix.b) / det;
  if (u < 0 || u > 1 || v < 0 || v > 1) return false;
  const column = Math.min(known.width - 1, Math.floor(u * known.width));
  const row = Math.min(known.height - 1, Math.floor((1 - v) * known.height));
  return known.alpha[row * known.width + column] >= SOLID;
}

/** The pictures whose clear parts matter: something other than text lies under them. */
export function picturesOverObjects(pictures, objects, limit = 12) {
  const asked = [];
  for (const picture of pictures) {
    if (asked.length >= limit) break;
    if (!picture.cover || pictureAlphaAsked(picture)) continue;
    const rank = paintRank(picture), box = picture.cover;
    if (objects.some(object => object !== picture && object.typeName !== 'text' && !(paintRank(object) >= rank) && object.pageBounds &&
      object.pageBounds.left < box.right && object.pageBounds.right > box.left && object.pageBounds.bottom < box.top && object.pageBounds.top > box.bottom)) {
      asked.push(picture);
    }
  }
  return asked;
}

/**
 * The candidates hidden at the point: painted before the topmost covering object. Text is never hidden (the words of a
 * scan lie under its picture and are what a click there means). `rankOf(candidate)`: its paint order, null: not a page object.
 */
export function hiddenCandidates(candidates, coverRanks, rankOf) {
  const top = Math.max(-Infinity, ...coverRanks);
  if (top === -Infinity) return [];
  return candidates.filter(candidate => {
    if (candidate.text || candidate.background) return false;
    const rank = rankOf(candidate);
    return rank !== null && rank < top;
  });
}

/** Whether a nested picture is one of the tiles of a page-wide scan (a scanned map): its Form's pictures fill half the page. */
export function isScanTile(picture, objects, pageArea) {
  const area = box => (box ? Math.max(0, box.right - box.left) * Math.max(0, box.top - box.bottom) : 0);
  return objects.reduce((sum, object) => sum + (object.nested === true && object.typeName === 'image' &&
    object.parentObjectIndex === picture.parentObjectIndex ? area(object.pageBounds) : 0), 0) >= pageArea / 2;
}

/** Whether a point (PDF page space) is in the box an object covers. */
export const coverHolds = inside;
