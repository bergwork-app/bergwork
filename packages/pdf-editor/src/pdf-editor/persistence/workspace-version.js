// @ts-check
import { t as tr } from '../i18n.js';

// The version of a document's entry in the workspace record (IndexedDB `oo-pdf-workbench`, the local recovery of
// unsaved changes). Umbau U1d4 (20.11.2026): text keys are the PDFium line's (`<page>:txt:native:<stableId>`); a
// workspace written before carries PDF.js index keys the editor no longer reads or converts. An entry without this
// version is refused when the workspace opens, with a notice, and removed with its journal; it is never half-restored.
// An entry of a newer version (review U1d4 finding 7: a rolled-back deploy, or a tab still open on an older version)
// is neither opened nor removed: it stays in the record, carried byte for byte, with a notice of its own.
//
// The stamp sits on each document's entry, not on the record: a document moves between the records of desktop windows
// (persistence/desktop-windows.js) and is carried byte for byte by the per-document save.
//
// Raise the number when the saved shape changes in a way older entries cannot be read with.

export const WORKSPACE_DOC_VERSION = 1;

// Entries without a usable identity cannot be claimed, closed, compacted or indexed.
export const hasWorkspaceDocId = entry => typeof entry?.id === 'string' && entry.id.length > 0;

/** The entry as stored: `entry` with this version. */
export function stampWorkspaceDoc(entry) {
  return entry ? { ...entry, workspaceVersion: WORKSPACE_DOC_VERSION } : entry;
}

/** The entry without its version field, as the editor works with it. */
export function unstampWorkspaceDoc(entry) {
  if (!entry || typeof entry !== 'object') return entry;
  const { workspaceVersion, ...rest } = entry;
  return rest;
}

/**
 * Splits the record's entries: `accepted` (this version), `refused` (missing or an older version: removed) and `newer`
 * (a version above this one: kept as stored, not opened).
 */
export function splitWorkspaceDocsByVersion(entries = []) {
  const accepted = [];
  const refused = [];
  const newer = [];
  for (const entry of Array.isArray(entries) ? entries : []) {
    if (!hasWorkspaceDocId(entry)) continue;
    const version = entry.workspaceVersion;
    if (version === WORKSPACE_DOC_VERSION) accepted.push(entry);
    else if (Number.isInteger(version) && version > WORKSPACE_DOC_VERSION) newer.push(entry);
    else refused.push(entry);
  }
  return { accepted, refused, newer };
}

/** The entries a record is written with: the window's own `docs`, then the held newer entries it does not write itself. */
export function withHeldWorkspaceDocs(docs = [], held = []) {
  if (!held?.length) return docs;
  const own = new Set(docs.map(entry => entry?.id));
  const carried = held.filter(entry => !own.has(entry?.id));
  return carried.length ? [...docs, ...carried] : docs;
}

function whatWasNot(entries, verb) {
  const names = entries.map(entry => String(entry?.name || '').trim()).filter(Boolean);
  return entries.length === 1
    ? (names[0] ? tr("“{v1}” was not {verb}", { v1: names[0], verb }) : tr("A PDF was not {verb}", { verb }))
    : tr("{v1} PDFs were not {verb}{v3}", { v1: entries.length, verb, v3: names.length ? ` (${names.map(name => `“${name}”`).join(', ')})` : '' });
}

/** The notice for refused entries: what happened, and what the user can do. */
export function refusedWorkspaceNotice(refused = []) {
  if (!refused.length) return '';
  return tr("{v1}: {v2} unsaved changes come from an older ", { v1: whatWasNot(refused, tr('reopened')), v2: refused.length === 1 ? tr('its') : tr('their') }) +
    tr("version of the PDF editor and cannot be taken over. Open the PDF again to keep working on it.");
}

/** The notice for entries of a newer version: not opened here, and kept. */
export function newerWorkspaceNotice(newer = []) {
  if (!newer.length) return '';
  return tr("{v1}: {v2} unsaved changes come from a newer ", { v1: whatWasNot(newer, tr("opened here")), v2: newer.length === 1 ? tr('its') : tr('their') }) +
    tr("version of the PDF editor. They stay saved and open again in that version.");
}

/** The notice for documents of the last visit that could not be read (all of them without a list): not opened, and kept. */
export function unreadableWorkspaceNotice(unreadable = []) {
  if (!unreadable.length) return tr("The PDFs of your last visit could not be read. They stay saved and are tried again the next time the editor opens.");
  return tr("{v1}: {v2} could not be read. ", { v1: whatWasNot(unreadable, tr('reopened')), v2: unreadable.length === 1 ? tr('it') : tr('they') }) +
    tr("{v1} tried again the next time the editor opens.", { v1: unreadable.length === 1 ? tr("It stays saved and is") : tr("They stay saved and are") });
}
