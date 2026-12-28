// What a redaction leaves behind besides the page itself (interne Notiz redacted-content-left-in-the-file). PDFium cannot edit
// these places, so the redaction export (engine/redaction-export.js) only names the pages and the content it touched:
// [{ pageIndex, markedContent: [ids], texts, pictures: [keys], forms }].
import { deleteUnreachableObjects } from './redacted-form-fields.js';
import { pagesDrawing, pagesWithListsOfTheirOwn, removeUnusedResourceNames } from './unused-resources.js';

// The tag tree says again what a page shows: /ActualText and /Alt for screen readers and copying, /E for an abbreviation, /T as a name.
const TAG_TEXTS = ['ActualText', 'Alt', 'E', 'T'];
// Pictures and private data other programs keep of a page as it was.
const PAGE_COPIES = ['Thumb', 'PieceInfo', 'Metadata'];

/** Takes them out. Returns null when `pdf` was not changed, else { pictures }: the pages that still show a redacted picture. */
export async function removeRedactedRemainsFromPdf(PDFLib, pdf, redacted) {
  const { PDFArray, PDFDict, PDFNumber } = PDFLib;
  const pages = pdf.getPages(), touchedPages = new Map((redacted || []).filter(entry => pages[entry.pageIndex])
    .map(entry => [pages[entry.pageIndex].node, new Set(entry.markedContent)]));
  if (!touchedPages.size) return null;
  const name = key => PDFLib.PDFName.of(key), lookup = value => pdf.context.lookup(value);
  for (const page of touchedPages.keys()) for (const key of PAGE_COPIES) page.delete(name(key));
  pdf.catalog.delete(name('PieceInfo'));

  const shown = new Set();
  for (const { node } of pages) {
    const annotations = lookup(node.get(name('Annots')));
    if (annotations instanceof PDFArray) for (const entry of annotations.asArray()) shown.add(lookup(entry));
  }
  const touched = new Set(), seen = new Set();
  // Of one entry of a tag: false when it goes, because the comment or field it stood for is on no page any more.
  const keep = (entry, step) => {
    const kid = lookup(entry);
    if (kid instanceof PDFNumber) { if (touchedPages.get(step.page)?.has(kid.asNumber())) touched.add(step.tag); return true; }
    if (!(kid instanceof PDFDict)) return true;
    const type = String(lookup(kid.get(name('Type')))), page = lookup(kid.get(name('Pg'))) || step.page;
    if (type === '/MCR') {
      const id = lookup(kid.get(name('MCID')));
      if (id instanceof PDFNumber && touchedPages.get(page)?.has(id.asNumber())) touched.add(step.tag);
    } else if (type === '/OBJR') {
      const target = lookup(kid.get(name('Obj')));
      // Without a page anywhere above it, a tag of a removed comment is told by the comment being on no page.
      if ((page && !touchedPages.has(page)) || shown.has(target) || (target && !(target instanceof PDFDict && target.has(name('Subtype')) && target.has(name('Rect'))))) return true;
      if (target) for (const [key] of [...target.entries()]) target.delete(key);
      touched.add(step.tag);
      return false;
    } else step.kids.push(kid);
    return true;
  };
  const root = lookup(pdf.catalog.get(name('StructTreeRoot')));
  // Deep trees: no recursion. A tag is looked at again after everything in it.
  const stack = root instanceof PDFDict ? [{ tag: root, page: null, parent: null }] : [];
  while (stack.length) {
    const step = stack.pop();
    if (step.kids) {
      if (!touched.has(step.tag)) continue;
      if (step.parent) touched.add(step.parent);
      for (const key of TAG_TEXTS) step.tag.delete(name(key));
      continue;
    }
    if (seen.has(step.tag)) continue;
    seen.add(step.tag);
    step.kids = [];
    step.page = lookup(step.tag.get(name('Pg'))) || step.page;
    stack.push(step);
    const kids = lookup(step.tag.get(name('K')));
    if (kids instanceof PDFArray) {
      for (let index = kids.size() - 1; index >= 0; index -= 1) if (!keep(kids.get(index), step)) kids.remove(index);
    } else if (kids && !keep(kids, step)) step.tag.delete(name('K'));
    for (const tag of step.kids) stack.push({ tag, page: step.page, parent: step.tag });
  }
  const pictures = redacted.flatMap(entry => entry.pictures || []);
  pagesWithListsOfTheirOwn(PDFLib, pdf);
  await removeUnusedResourceNames(PDFLib, pdf, { pictures, forms: redacted.some(entry => entry.forms) });
  deleteUnreachableObjects(PDFLib, pdf);
  return { pictures: pagesDrawing(PDFLib, pdf, pictures) };
}

const plain = text => String(text || '').normalize('NFKC').toLocaleLowerCase().replace(/\s+/gu, ' ').trim();
const LETTER = /[\p{L}\p{N}]/u;

/**
 * The parts of `title` that say what was redacted, longest first. A whole redacted line counts, and so does each name or number of a short
 * one ("Hans Müller"), as a word of its own. A piece under four characters counts only as a word of its own too.
 */
export function redactedPartsOf(title, texts) {
  const shown = plain(title), parts = new Set();
  const asWord = part => {
    for (let at = shown.indexOf(part); at >= 0; at = shown.indexOf(part, at + 1)) {
      if (!LETTER.test(shown[at - 1] || ' ') && !LETTER.test(shown[at + part.length] || ' ')) return true;
    }
    return false;
  };
  for (const text of texts || []) {
    const covered = plain(text);
    if (!LETTER.test(covered) || !shown) continue;
    if (covered.length < 4 ? asWord(covered) : shown.includes(covered)) { parts.add(covered); continue; }
    if (shown.length >= 4 && covered.includes(shown)) { parts.add(shown); continue; }
    const words = String(text).normalize('NFKC').split(/[^\p{L}\p{N}]+/u).filter(Boolean);
    if (words.length > 6) continue;
    for (const word of words) if (word.length >= 4 && /^\p{Lu}|\p{N}/u.test(word) && asWord(plain(word))) parts.add(plain(word));
  }
  return [...parts].sort((a, b) => b.length - a.length);
}

/** `title` without them. */
export function titleWithoutRedacted(title, texts, left = 'Redacted') {
  const escape = part => part.split(' ').map(word => word.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')).join('\\s+');
  const rest = redactedPartsOf(title, texts).reduce((value, part) => value.replace(new RegExp(escape(part), 'giu'), ' '), String(title || '').normalize('NFKC'));
  const kept = rest.replace(/\s+/gu, ' ').trim();
  return LETTER.test(kept) ? kept : left;
}
