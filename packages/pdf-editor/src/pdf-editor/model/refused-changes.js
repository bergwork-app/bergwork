// @ts-check
// A change PDFium did not take never goes missing unnoticed (2026-12-23: a letter typed and let go at once was refused,
// Save then wrote the file without it and said nothing). Two rules, for every command:
// - typed text is kept with the notice "Try again" / "Discard", and no file is written until one of them is chosen;
// - any other refused change is rolled back and named by its own message, and the next file written without it says so.
import { t as tr } from '../i18n.js';
import { userFacingError } from './user-facing-error.js';

/**
 * @typedef {object} RefusedText
 * @property {string} key  the line or text box, unique in its document
 * @property {string} documentId
 * @property {string} draftText  what the user typed
 * @property {string} [reason]  why it was refused, in the user's words
 * @property {string} [pageId]
 * @property {string} [before]  the words of the line before
 * @property {boolean} [reopened]  the PDF was opened again since
 * @property {boolean} [placeUnsure]  only shown and copied, never written
 * @property {any} retry  what the shell needs to send the change again
 */

const NO_REASON = 'The text could not be applied.';

/** Why a text was refused, as the notice says it: a missing letter, a font that did not load. '' when there is only a technical one. */
export function refusalReason(error) {
  const said = userFacingError(error, NO_REASON);
  return said === NO_REASON ? '' : said;
}

/** The newest text of a line replaces the one kept before; other lines keep their place. */
export function keepRefusedText(/** @type {RefusedText[]} */ list, /** @type {RefusedText} */ entry) {
  const at = list.findIndex(item => item.documentId === entry.documentId && item.key === entry.key);
  return at < 0 ? [...list, entry] : list.map((item, index) => index === at ? entry : item);
}

export function dropRefusedText(/** @type {RefusedText[]} */ list, documentId, key) {
  return list.some(item => item.documentId === documentId && item.key === key)
    ? list.filter(item => item.documentId !== documentId || item.key !== key) : list;
}

export function refusedTextOf(/** @type {RefusedText[]} */ list, documentId, key) {
  return list.find(item => item.documentId === documentId && item.key === key) || null;
}

/**
 * The kept texts of a document that was opened again: its pages and lines have new ids. Each remembers its page's place and
 * the words that stood in its line, and is written nowhere by itself: the user opens the line with it, or copies it.
 */
export function carryRefusedTexts(/** @type {RefusedText[]} */ list, oldDoc, newDoc) {
  return list.map(entry => {
    if (entry.documentId !== oldDoc.id) return entry;
    const pageIndex = oldDoc.pages.findIndex(page => page.id === entry.pageId);
    return { ...entry, documentId: newDoc.id, pageId: newDoc.pages[pageIndex]?.id || '', reopened: true, reason: '',
      placeUnsure: pageIndex < 0 || !newDoc.pages[pageIndex] || Boolean(entry.retry.annotation && !entry.retry.inserts) };
  });
}

/** The only line of the page with the words the text replaced; two or none: the place is not sure. */
export function lineOfRefusedText(entry, items) {
  const before = String(entry.before || '').trim();
  const found = before ? (items || []).filter(item => String(item.str ?? item.text ?? '').trim() === before) : [];
  return found.length === 1 ? found[0] : null;
}

/** The text a change writes: of a line or text box, or inside a drawn shape. */
export const textOfChange = asked => (typeof asked?.text === 'string' ? asked.text : asked?.shapeText?.text);

/** Whether a refused change carries text the user typed: `asked` is the patch, `previous` the state before it. */
export function carriesTypedText(asked, previous) {
  const text = textOfChange(asked);
  return typeof text === 'string' && text !== '' && text !== (previous?.currentText ?? previous?.text ?? previous?.shapeText?.text);
}

export const REFUSED_TEXT_STOPS_FILE = 'Nothing was saved, because a text change was not applied. Choose "Try again" or "Discard" in the notice, then save again.';

/** @type {Map<string, Set<any>>} */
const failedByDocument = new Map();

export function noteFailedChange(documentId, error) {
  // Nothing was asked of the file: a command without effect, a cancelled run.
  if (!documentId || !error || error.noNativeChange === true || error.name === 'AbortError') return;
  let failed = failedByDocument.get(documentId);
  if (!failed) failedByDocument.set(documentId, failed = new Set());
  failed.add(error);
}

/** The failure is dealt with elsewhere: its text is kept, it was a copy, the export writes the value itself. */
export function forgetFailedChange(documentId, error) {
  failedByDocument.get(documentId)?.delete(error);
}

/** The refused changes no written file has named yet; a file that names them takes them. */
export function takeFailedChanges(documentId) {
  const failed = [...(failedByDocument.get(documentId) || [])];
  failedByDocument.delete(documentId);
  return failed;
}

/** @param {string} done e.g. "PDF saved" */
export function savedWithoutNotice(done, failed, describe) {
  if (!failed.length) return '';
  return tr.plural(
    '{done}, but one change is not in it, because it could not be applied: {reason}',
    '{done}, but {n} changes are not in it, because they could not be applied: {reason}',
    failed.length, { done, reason: describe(failed.at(-1)) });
}

/** Whether the recorded changes, read back from the browser's storage, reach the revision on screen. */
export function journalReaches(record, revision) {
  if (!record || !(revision > 0)) return false;
  const recorded = (record.entries || []).filter(entry => entry.status === 'committed').map(entry => Number(entry.committedRevision) || 0);
  return Math.max(Number(record.checkpointRevision) || 0, ...recorded) === revision;
}
