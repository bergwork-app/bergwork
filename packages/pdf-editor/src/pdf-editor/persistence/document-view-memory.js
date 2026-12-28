// PDF-A14: each document comes back with the page, zoom and part of the page the user last looked at, as in
// PDF-XChange and Acrobat: after a reload, in a new desktop window (a hidden tab moved there, BW-DESK-15), and when the
// same file is opened again. Switching tabs within a window keeps the view in memory (the shell's docViewStatesRef);
// this module keeps it past the window.
//
// Keys: the editor's document id (a reload and a window move keep it) and the PDF's own identifier from PDF.js
// (`fingerprints[0]`: the trailer /ID, otherwise a digest of the file's first bytes), so the same file opened again
// finds its view. Never a file name, path or page content. The store is bounded: at most MAX_DOCUMENT_VIEWS
// documents (two keys each, ~150 bytes per key), the ones viewed least recently go first; a view a year old is not
// "where I left off" any more, so entries older than MAX_AGE_MS are dropped as well.
export const DOCUMENT_VIEW_STORAGE_KEY = 'oo-pdf-document-views-v1';
export const MAX_DOCUMENT_VIEWS = 50;
export const MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;
const WRITE_DELAY_MS = 250;

const finite = value => typeof value === 'number' && Number.isFinite(value);

export function documentViewKeys(doc) {
  const keys = [];
  if (typeof doc?.id === 'string' && doc.id) keys.push(`id:${doc.id}`);
  // Without a trailer /ID, PDF.js digests the first 1024 bytes, which two files of one generator can share; the
  // source's page count keeps those apart in most cases (a wrong match only costs a page, clamped to the document).
  const fingerprint = doc?.pdf?.fingerprints?.[0];
  const pages = doc?.pdf?.numPages;
  if (typeof fingerprint === 'string' && /^[0-9a-f]{16,64}$/iu.test(fingerprint) && Number.isInteger(pages)) {
    keys.push(`pdf:${fingerprint.toLowerCase()}:${pages}`);
  }
  return keys;
}

/** Only numbers, so nothing but the view is ever stored. */
export function cleanDocumentView(view) {
  if (!view || !Number.isInteger(view.page) || view.page < 0 || !finite(view.zoom) || view.zoom <= 0) return null;
  const anchor = view.anchor;
  const cleanAnchor = anchor && Number.isInteger(anchor.pageIndex) && anchor.pageIndex >= 0
    && ['pageX', 'pageY', 'x', 'y'].every(field => finite(anchor[field]))
    ? { kind: 'page', pageIndex: anchor.pageIndex, pageX: anchor.pageX, pageY: anchor.pageY, x: anchor.x, y: anchor.y }
    : null;
  return { page: view.page, zoom: view.zoom, ...(cleanAnchor ? { anchor: cleanAnchor } : {}) };
}

function defaultStorage() {
  try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; }
}

function readEntries(storage) {
  try {
    const parsed = JSON.parse(storage?.getItem(DOCUMENT_VIEW_STORAGE_KEY) || '{}');
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
  } catch { return {}; }
}

/** The newest MAX_DOCUMENT_VIEWS × 2 keys that are not older than MAX_AGE_MS. */
export function pruneDocumentViews(entries, now = Date.now()) {
  const kept = Object.entries(entries)
    .filter(([, entry]) => finite(entry?.at) && now - entry.at <= MAX_AGE_MS && cleanDocumentView(entry))
    .sort((left, right) => right[1].at - left[1].at)
    .slice(0, MAX_DOCUMENT_VIEWS * 2);
  return Object.fromEntries(kept);
}

/**
 * `remember` is cheap enough for every scroll frame: views wait in memory and are written WRITE_DELAY_MS later (or
 * at `flush`, page hide and a hidden tab). Each write reads the store again first, so two windows do not drop each
 * other's views.
 */
export function createDocumentViewMemory({ storage = defaultStorage(), now = () => Date.now(),
  setTimer = (callback, ms) => setTimeout(callback, ms), clearTimer = id => clearTimeout(id) } = {}) {
  const pending = new Map();
  let timer = null;
  const flush = () => {
    if (timer != null) { clearTimer(timer); timer = null; }
    if (!pending.size || !storage) { pending.clear(); return; }
    const entries = readEntries(storage);
    for (const [key, entry] of pending) entries[key] = entry;
    pending.clear();
    try { storage.setItem(DOCUMENT_VIEW_STORAGE_KEY, JSON.stringify(pruneDocumentViews(entries, now()))); } catch {}
  };
  return {
    remember(doc, view) {
      const clean = cleanDocumentView(view);
      const keys = documentViewKeys(doc);
      if (!clean || !keys.length || !storage) return;
      const entry = { ...clean, at: now() };
      for (const key of keys) pending.set(key, entry);
      if (timer == null) timer = setTimer(flush, WRITE_DELAY_MS);
    },
    recall(doc) {
      const keys = documentViewKeys(doc);
      if (!keys.length || !storage) return null;
      for (const key of keys) {
        const entry = pending.get(key) || readEntries(storage)[key];
        if (entry && finite(entry.at) && now() - entry.at <= MAX_AGE_MS) {
          const clean = cleanDocumentView(entry);
          // Known by the file alone: opened again (or a copy of it), not reloaded.
          if (clean) return key.startsWith('pdf:') ? { ...clean, opened: true } : clean;
        }
      }
      return null;
    },
    flush,
  };
}

let shared = null;
/** The window's memory; written out when the page goes away or into the background. */
export function documentViewMemory() {
  if (shared) return shared;
  shared = createDocumentViewMemory();
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => shared.flush());
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') shared.flush(); });
  }
  return shared;
}
