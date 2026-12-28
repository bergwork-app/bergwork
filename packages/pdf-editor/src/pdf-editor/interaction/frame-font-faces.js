// A saved file holds only the faces its letters use. Opened again, a text frame we wrote had no bold or italic face at hand, and
// both buttons were off. The other faces of a bundled family are fetched once the frame is selected, as they are when a line is
// first made a frame.
import { BUNDLED_FONT_LIBRARY } from './bundled-font-library.js';
import { matchingFontFace } from './rich-text-inspector-state.js';

/** Selecting line after line fetches nothing: a frame has to stay selected this long. */
export const FAMILY_FETCH_DELAY_MS = 400;

const started = new Set();
const failed = new Set();
export const familyFetchStarted = id => { started.add(id); failed.delete(id); };
export const familyFetchFailed = id => failed.add(id);

/**
 * Ids of the bundled families among `styles` of which `resources` lacks a face, as one string (a stable effect key). A family of
 * which the user brought a file (`catalogued`: the families of the document's font list) is theirs: only the faces they bring count.
 */
export function familiesToComplete(resources, styles, catalogued = []) {
  return BUNDLED_FONT_LIBRARY.filter(entry => styles.some(style => style?.family === entry.family) &&
    (started.has(entry.id) || !catalogued.includes(entry.family)) &&
    entry.faces.some(face => !matchingFontFace(resources, { family: entry.family, weight: face.weight, style: face.style }, {})))
    .map(entry => entry.id).join(' ');
}

/** Why Bold or Italic is off: its face is on its way, could not be fetched, or (`fallback`) is not one of ours. */
export function missingFaceHint(resources, styles, fallback, catalogued = []) {
  const ids = familiesToComplete(resources, styles, catalogued).split(' ').filter(Boolean);
  if (!ids.length) return fallback;
  return ids.some(id => !failed.has(id)) ? 'Loading font…'
    : 'The bold and italic letters of this font could not be loaded (are you offline?). Select the text again to retry.';
}
