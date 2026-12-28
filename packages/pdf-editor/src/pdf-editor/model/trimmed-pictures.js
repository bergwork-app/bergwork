import { deleteUnreachableObjects } from './redacted-form-fields.js';
import { pagesWithListsOfTheirOwn, removeUnusedResourceNames } from './unused-resources.js';

// SetBitmap detaches a single use. A second page can still name the old stream in an inherited or
// shared /Resources, even without drawing it. Treat thumbnails as copies, too. Never discard an
// image that is actually painted by another use or a soft mask referenced by a retained stream.
export async function removeTrimmedPictureRemains(PDFLib, pdf, pageIndexes) {
  const name = key => PDFLib.PDFName.of(key);
  const pages = pdf.getPages();
  for (const index of pageIndexes) {
    const page = pages[index]?.node;
    page?.delete(name('Thumb'));
    page?.delete(name('PieceInfo'));
  }
  pdf.catalog.delete(name('PieceInfo'));
  await removeUnusedPictures(PDFLib, pdf, { requireReadable: true });
}

// Ordinary deletion and replacement can leave unused names in an unreadable list.
// Only explicit pixel removal must refuse that export. Keep thumbnails and metadata for ordinary edits.
export async function removeUnusedPictures(PDFLib, pdf, { requireReadable = false } = {}) {
  const inherited = pagesWithListsOfTheirOwn(PDFLib, pdf);
  const removed = await removeUnusedResourceNames(PDFLib, pdf, { allPictures: true, forms: true, requireReadable });
  if (!inherited && !removed && !requireReadable) return false;
  await pdf.flush();
  deleteUnreachableObjects(PDFLib, pdf);
  // pdf-lib keeps the old trailer /Size when the highest-numbered object was discarded.
  pdf.context.largestObjectNumber = pdf.context.enumerateIndirectObjects().at(-1)?.[0].objectNumber ?? 0;
  return true;
}

export function picturesRemoved(doc, commands = []) {
  // The live committer clears dataUrl after PDFium takes the pixels. The replacement flag survives in Undo.
  if (Object.values(doc?.imageEdits || {}).some(edit => edit?.deleted || edit?.pictureReplaced || edit?.dataUrl)) return true;
  if (Object.values(doc?.objectEdits || {}).some(edit => edit?.deleted && ['image', 'form'].includes(edit.typeName))) return true;
  const placed = (doc?.annotations || []).filter(item => item.type === 'image');
  if (placed.some(item => item.pictureReplaced)) return true;
  // Deleting an inserted picture removes its annotation entirely. The journal remembers
  // the insert even after Undo, so check the current document before cleaning up.
  const present = new Set(placed.map(item => item.id));
  return commands.some(({ type, payload }) => type === 'object.insert' && payload?.kind === 'image' &&
    payload.semanticSourceId && !present.has(payload.semanticSourceId));
}

export function trimmedPicturePages(doc) {
  const ids = new Set();
  for (const collection of [doc?.annotations || [], Object.values(doc?.imageEdits || {})]) {
    for (const item of collection) if (item?.croppedAreasDeleted) ids.add(item.pageId);
  }
  return ids.size ? doc.pages.flatMap((page, index) => ids.has(page.id) ? [index] : []) : [];
}
