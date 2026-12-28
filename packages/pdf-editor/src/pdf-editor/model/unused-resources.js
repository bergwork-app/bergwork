// A page names its pictures in a list (/Resources), drawn or not. Some scanners give all pages one list with every picture: a picture
// redacted on page 1 is replaced there, but page 2 still names the old one, and the whole scan stays in the file. Nothing shows it, any tool
// that lists objects takes it out. After a redaction, names that nothing draws go from every list (interne Notiz redacted-content-left-in-the-file).

import { pictureKey } from '../engine/redaction-export.js';

const KINDS = ['XObject', 'Pattern'];
const NAME = /\/([^\s()<>[\]{}/%]+)/gu;

/**
 * A list in the page tree serves every page below it that has none of its own. The redaction export gives the pages it writes a list of
 * their own; the inherited one then draws nothing any more and still holds the old forms and pictures. After this each page has its own.
 */
export function pagesWithListsOfTheirOwn(PDFLib, pdf) {
  const { PDFArray, PDFDict } = PDFLib, name = key => PDFLib.PDFName.of(key), lookup = value => pdf.context.lookup(value);
  const seen = new Set(), stack = [{ node: lookup(pdf.catalog.get(name('Pages'))), inherited: null }];
  let changed = false;
  while (stack.length) {
    const { node, inherited } = stack.pop();
    if (!(node instanceof PDFDict) || seen.has(node)) continue;
    seen.add(node);
    const own = node.get(name('Resources')), kids = lookup(node.get(name('Kids')));
    if (!(kids instanceof PDFArray)) {
      if (!own && inherited) node.set(name('Resources'), inherited);
      continue;
    }
    if (own) changed = true;
    node.delete(name('Resources'));
    for (const kid of kids.asArray()) stack.push({ node: lookup(kid), inherited: own || inherited });
  }
  return changed;
}

/** The pages that still draw (or, when their content cannot be read, name) one of `pictures` (keys of engine/redaction-export.js), after the unused names went: [pageIndex]. */
export function pagesDrawing(PDFLib, pdf, pictures) {
  const wanted = new Set(pictures), sizes = new Set([...wanted].map(key => Number(key.split(':')[0])));
  if (!wanted.size) return [];
  const { PDFDict, PDFRawStream, PDFStream } = PDFLib, name = key => PDFLib.PDFName.of(key), lookup = value => pdf.context.lookup(value);
  const same = new Map();
  const holds = (list, seen) => {
    const entries = list instanceof PDFDict ? lookup(list.get(name('XObject'))) : null;
    if (!(entries instanceof PDFDict)) return false;
    return entries.values().map(lookup).some(object => {
      if (!(object instanceof PDFStream) || seen.has(object)) return false;
      seen.add(object);
      if (String(lookup(object.dict.get(name('Subtype')))) !== '/Image') return holds(lookup(object.dict.get(name('Resources'))), seen);
      if (!(object instanceof PDFRawStream) || !sizes.has(object.contents.length)) return false;
      if (!same.has(object)) same.set(object, wanted.has(pictureKey(object.contents)));
      return same.get(object);
    });
  };
  return pdf.getPages().flatMap((page, index) => (holds(page.node.Resources(), new Set()) ? [index] : []));
}

/**
 * Returns how many names went. The caller takes out what nothing refers to any more. Only lists that name something redacted are looked at: one of
 * `pictures`, or any form or pattern when `forms`. A list whose content cannot be read stays as it is; pagesDrawing then tells its page.
 */
export async function removeUnusedResourceNames(PDFLib, pdf, { pictures = [], forms = false, allPictures = false, requireReadable = allPictures } = {}) {
  const { PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream } = PDFLib;
  // A plan or a book unpacks a lot of content: the window stays alive in between.
  let since = performance.now();
  const breathe = async () => { if (performance.now() - since < 40) return; await new Promise(resolve => setTimeout(resolve, 0)); since = performance.now(); };
  const wanted = new Set(pictures), sizes = new Set(pictures.map(key => Number(key.split(':')[0]))), matters = new Map();
  const redacted = object => {
    if (!(object instanceof PDFStream)) return false;
    if (!matters.has(object)) {
      const image = String(pdf.context.lookup(object.dict.get(PDFName.of('Subtype')))) === '/Image';
      matters.set(object, image ? allPictures ||
        object instanceof PDFRawStream && sizes.has(object.contents.length) && wanted.has(pictureKey(object.contents)) : forms);
    }
    return matters.get(object);
  };
  const name = key => PDFName.of(key), lookup = value => pdf.context.lookup(value);
  const latin1 = new TextDecoder('latin1');
  /** The names in a content stream; null when it cannot be read. A name inside a text counts too: rather one too many. */
  const namesIn = streams => {
    const found = new Set();
    try {
      for (const stream of streams) {
        if (!(stream instanceof PDFStream)) throw new Error('Unreadable content stream.');
        const bytes = stream instanceof PDFRawStream ? PDFLib.decodePDFRawStream(stream).decode() : stream.getContents();
        // PDFName reads #xx the same way here and in the list.
        for (const [, word] of latin1.decode(bytes).matchAll(NAME)) found.add(PDFName.of(word));
      }
    } catch {
      // Redaction checks remaining references in a separate pass. Explicitly deleting the margins
      // of one picture allows legitimate second uses, so we must be able to read the resource users.
      if (requireReadable) throw new Error('The editor could not verify removal of cropped pixels. This PDF contains unreadable page content.');
      return null;
    }
    return found;
  };
  // Whatever draws with a list of its own: pages, forms (comments too), tiling patterns, letters of a Type 3 font.
  const users = [], withoutList = [];
  const add = (dict, streams) => (lookup(dict.get(name('Resources'))) instanceof PDFDict ? users : withoutList).push({ dict, streams });
  for (const [, object] of pdf.context.enumerateIndirectObjects()) {
    const dict = object instanceof PDFStream ? object.dict : object;
    if (!(dict instanceof PDFDict)) continue;
    if (object instanceof PDFStream) {
      if (String(lookup(dict.get(name('Subtype')))) === '/Form' || String(lookup(dict.get(name('PatternType')))) === '1') add(dict, [object]);
    } else if (String(lookup(dict.get(name('Subtype')))) === '/Type3') {
      const letters = lookup(dict.get(name('CharProcs')));
      if (letters instanceof PDFDict) add(dict, letters.values().map(lookup));
    }
  }
  for (const { node } of pdf.getPages()) {
    const entry = node.get(name('Contents')), contents = lookup(entry);
    users.push({ dict: node, streams: contents instanceof PDFArray ? contents.asArray().map(lookup) : entry ? [contents] : [] });
  }
  const kindsOf = list => (list instanceof PDFDict ? KINDS.map(kind => [kind, lookup(list.get(name(kind)))]).filter(([, entries]) => entries instanceof PDFDict &&
    entries.values().some(value => redacted(lookup(value)))) : []);
  const concerned = users.map(user => ({ ...user, list: lookup(user.dict.get(name('Resources'))) })).map(user => ({ ...user, kinds: kindsOf(user.list) })).filter(user => user.kinds.length);
  if (!concerned.length) return 0;
  // A form without a list draws with that of the page it is on: its names count everywhere.
  const shared = new Set();
  let unreadable = false;
  for (const { streams } of withoutList) {
    await breathe();
    const names = namesIn(streams);
    if (names) for (const item of names) shared.add(item); else unreadable = true;
  }
  if (unreadable) return 0;
  let removed = 0;
  for (const { dict, list, kinds, streams } of concerned) {
    await breathe();
    const names = namesIn(streams);
    if (!names) continue;
    let own = null;
    for (const [kind, entries] of kinds) {
      const unused = entries.keys().filter(key => !names.has(key) && !shared.has(key));
      if (!unused.length) continue;
      // The list may belong to other pages as well: this one gets its own.
      own ||= list.clone(pdf.context);
      const kept = entries.clone(pdf.context);
      for (const key of unused) kept.delete(key);
      own.set(name(kind), kept);
      removed += unused.length;
    }
    if (own) dict.set(name('Resources'), own);
  }
  return removed;
}
