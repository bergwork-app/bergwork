/**
 * Keyboard to engine command for the Word view. Command ids and their params come from the engine's metadata
 * (`commands()`: caret.* take {extend}, format.* take {value}). The command UI (src/commands/, matchShortcut) will own
 * this table later; until then these are the keys a text editor cannot live without.
 */
const NAV = {
  ArrowLeft: ['caret.left', 'caret.wordLeft'],
  ArrowRight: ['caret.right', 'caret.wordRight'],
  ArrowUp: ['caret.up', 'caret.paraUp'],
  ArrowDown: ['caret.down', 'caret.paraDown'],
  Home: ['caret.home', 'caret.docStart'],
  End: ['caret.end', 'caret.docEnd'],
  PageUp: ['caret.pageUp', 'caret.pageUp'],
  PageDown: ['caret.pageDown', 'caret.pageDown'],
};

/** Commands that only move the caret or the selection: no re-render of the page is needed after them. */
export const isNavigation = (id) => id.startsWith('caret.') || id.startsWith('select.');

/**
 * @returns {{id: string, params: object, reveal?: boolean} | null} null when the key is not a command (typing goes
 * through the text field's input event).
 */
export function commandForKey(event, { mac = false } = {}) {
  const mod = mac ? event.metaKey : event.ctrlKey;
  const alt = event.altKey;
  const shift = event.shiftKey;
  const key = event.key;
  if (event.isComposing || key === 'Process') return null;
  if (NAV[key]) {
    const word = mac ? alt : mod;
    const id = NAV[key][(mod || word) && !(mac && key === 'Home') ? 1 : 0];
    return { id, params: shift ? { extend: true } : {}, reveal: true };
  }
  const word = mac ? alt : mod;
  if (key === 'Backspace') return { id: word ? 'text.deleteWordBack' : 'text.backspace', params: {}, reveal: true };
  if (key === 'Delete') return { id: word ? 'text.deleteWordForward' : 'text.delete', params: {}, reveal: true };
  if (mod && !alt) {
    switch (key.toLowerCase()) {
      case 'b': return { id: 'format.bold', params: {} };
      case 'i': return { id: 'format.italic', params: {} };
      case 'u': return { id: 'format.underline', params: {} };
      case 'z': return { id: shift ? 'edit.redo' : 'edit.undo', params: {}, reveal: true };
      case 'y': return { id: 'edit.redo', params: {}, reveal: true };
      case 'a': return { id: 'select.all', params: {} };
      default: return null;
    }
  }
  if (mod || alt) return null;
  switch (key) {
    case 'Enter': return { id: shift ? 'text.lineBreak' : 'text.newParagraph', params: {}, reveal: true };
    case 'Tab': return { id: shift ? 'text.backTab' : 'text.tab', params: {}, reveal: true };
    default: return null;
  }
}
