/**
 * Fernwork — old Viewers hashes.
 *
 * Documents (#docx) and PowerPoint (#pptx) were removed on 2026-11-13 together with the Office editors (#sheets,
 * #word, #slides came from tools/office). Old links, bookmarks and installed-app file handlers still carry them:
 * spreadsheets go to Tables / Sheets, the rest to the Viewers page with a note where Word and PowerPoint files go now.
 */
const NOTE = 'Word and PowerPoint files no longer open in Viewers. Convert Word, ODT and RTF documents to PDF or text in Convert › Documents.';

const LEGACY = {
  sheets: { hash: '#table' },
  docx: { hash: '', note: NOTE },
  docs: { hash: '', note: NOTE },
  documents: { hash: '', note: NOTE },
  word: { hash: '', note: NOTE },
  pptx: { hash: '', note: NOTE },
  slides: { hash: '', note: NOTE },
};

/** { hash, note? } for a removed hash ('#docx' → { hash: '', note }), null for every other hash. */
export function legacyViewerHash(hash) {
  const id = String(hash || '').replace(/^#/, '').toLowerCase();
  return Object.hasOwn(LEGACY, id) ? LEGACY[id] : null;
}
