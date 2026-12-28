import { appearanceFragmentPdf } from './pdf-syntax.js';
import { pictureMatrix, wholePicture } from '../model/picture-frame.js';

// Read each rectangle in the image's own coordinates. A rotated or reflected picture has a rotated
// or reflected clip. Its axis-aligned page bounds are not enough to recover the four crop margins.
export function readPictureClip(pdfium, handle, inverse) {
  const clip = pdfium.FPDFPageObj_GetClipPath(handle);
  const count = clip ? pdfium.FPDFClipPath_CountPaths(clip) : 0;
  if (!count) return wholePicture;
  if (!inverse || count < 0 || count > 32) return null;
  let left = 0, right = 1, top = 0, bottom = 1;
  const point = pdfium.pdfium.wasmExports.malloc(8);
  try {
    for (let path = 0; path < count; path++) {
      const n = pdfium.FPDFClipPath_CountPathSegments(clip, path);
      if (n !== 4 && n !== 5) return null;
      const points = [];
      for (let i = 0; i < n; i++) {
        const segment = pdfium.FPDFClipPath_GetPathSegment(clip, path, i);
        if (!segment || pdfium.FPDFPathSegment_GetType(segment) !== (i ? 0 : 2) ||
            !pdfium.FPDFPathSegment_GetPoint(segment, point, point + 4)) return null;
        const x = pdfium.pdfium.HEAPF32[point >> 2], y = pdfium.pdfium.HEAPF32[(point + 4) >> 2];
        points.push({ x: x * inverse.a + y * inverse.c + inverse.e, y: 1 - (x * inverse.b + y * inverse.d + inverse.f) });
      }
      const close = (x, y) => Math.abs(x - y) < 0.00002;
      if (n === 5 && (!close(points[0].x, points[4].x) || !close(points[0].y, points[4].y))) return null;
      for (let i = 0; i < 4; i++) {
        const a = points[i], b = points[(i + 1) % 4], c = points[(i + 2) % 4];
        if (close(a.x, b.x) === close(a.y, b.y) || close(a.x, c.x) || close(a.y, c.y)) return null;
      }
      const xs = points.map(p => p.x), ys = points.map(p => p.y);
      left = Math.max(left, Math.min(...xs));
      top = Math.max(top, Math.min(...ys));
      right = Math.min(right, Math.max(...xs));
      bottom = Math.min(bottom, Math.max(...ys));
    }
  } finally { pdfium.pdfium.wasmExports.free(point); }
  if (!(right > left && bottom > top)) return null;
  if (left < 1e-6 && top < 1e-6 && right > 1 - 1e-6 && bottom > 1 - 1e-6) return wholePicture;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

// No public setter exists for an individual object's clip. Parse one resource-free, unit-square
// clip using PDFium itself, then copy just the paint (never content marks, a path or a resource
// reference) and place the clip with the same transform as the picture. The scratch path extends
// past the clip on purpose: PDFium elides clips that contain their whole object.
const clipTemplate = appearanceFragmentPdf({ rect: [-2, -2, 3, 3], content: '0 0 1 1 re W n -1 -1 3 3 re f' });
export function writePictureClip(pdfium, handle, matrix, crop, { open, close, transform, opacity, setAlpha }) {
  const alpha = opacity(pdfium, handle);
  if (!alpha) throw new Error('The picture opacity cannot be preserved.');
  const reset = crop.x === 0 && crop.y === 0 && crop.w === 1 && crop.h === 1;
  let doc, page, donor;
  try {
    if (reset) {
      donor = pdfium.FPDFPageObj_CreateNewRect(0, 0, 1, 1);
    } else {
      doc = open(pdfium, clipTemplate);
      page = pdfium.FPDF_LoadPage(doc.documentHandle, 0);
      donor = page && pdfium.FPDFPage_GetObject(page, 0);
    }
    if (!donor || !pdfium.PDFiumExt_CopyObjectPaintState(handle, donor) ||
        (!reset && !transform(pdfium, handle, pictureMatrix(matrix, crop)))) {
      throw new Error('The picture clip could not be written.');
    }
    setAlpha(pdfium, handle, alpha);
  } finally {
    if (page) pdfium.FPDF_ClosePage(page);
    if (doc) close(pdfium, doc);
    if (reset && donor) pdfium.FPDFPageObj_Destroy(donor);
  }
}

// A paint-level mask or blend is independent of the image's own SMask. The latter stays intact
// when changing the clip. Refuse the former rather than losing it while installing a new clip.
export function pictureHasSpecialPaint(pdfium, handle) {
  if (!pdfium.FPDFPageObj_HasTransparency(handle)) return false;
  const sample = pdfium.FPDFPageObj_CreateNewRect(0, 0, 1, 1);
  try {
    return !sample || !pdfium.PDFiumExt_CopyObjectPaintState(sample, handle) ||
      !pdfium.PDFiumExt_SetObjectAlphaChannels(sample, 1, 1) || !!pdfium.FPDFPageObj_HasTransparency(sample);
  } finally {
    if (sample) pdfium.FPDFPageObj_Destroy(sample);
  }
}
