/**
 * Keyboard shortcuts of the Office editors: parsing the engines' shortcut text, display text, and matching a
 * KeyboardEvent to a command id.
 *
 * Text format of the metadata: "Mod+Shift+B / F12" (alternatives joined by " / "). `Mod` is Ctrl, or Cmd on a Mac.
 * Keys: letters, digits, F1..F12, punctuation as typed ("-", "=", ".", ",", "[", "]", "<", ">"), and the names
 * Enter, Tab, Space, Backspace, Delete, Insert, Escape, Home, End, PageUp, PageDown, Left, Right, Up, Down.
 *
 * Conflicts (what the editor does NOT bind, and why). The list is part of the contract and is tested
 * (test/keymap.test.mjs); the report to Florian quotes it.
 *
 *  1. Ctrl/Cmd+K opens the Fernwork command palette on every page of the site. Word's "Insert Hyperlink" (Mod+K) therefore
 *     has no shortcut here; the link stays in the Insert tab and in the palette.
 *  2. The browser keeps these before any page sees them, so they cannot be bound (the commands stay in the ribbon and
 *     the palette): Ctrl+N (New, file.new), Ctrl+W / Ctrl+F4 (Close), Ctrl+T, Ctrl+Shift+T, Ctrl+Shift+N (Normal style, para.normal),
 *     Ctrl+Shift+W, Ctrl+Tab and Ctrl+Shift+Tab (Tab Character, text.insertTab), Ctrl+PageUp / Ctrl+PageDown (Find
 *     Previous / Next: F3 and Ctrl+G stay), Ctrl+1 … Ctrl+9 (tab switching: line spacing Ctrl+1/2/5), Alt+F4,
 *     F5 and Ctrl+F5 (reload: Go To keeps Ctrl+G), and on a Mac Cmd+Q, Cmd+N, Cmd+T, Cmd+W.
 *  3. Alt+letter chords of the Word keytip system do not exist here, and Alt+Shift+… chords are bound as listed.
 *  4. AltGr (Ctrl+Alt on Windows keyboards) types characters (@ { } ² ³ …): a Ctrl+Alt+… shortcut never fires while the
 *     event reports AltGraph.
 *  5. Plain editing keys (Enter, Backspace, arrows, Home, End, Tab …) are in the keymap but flagged `editing`: the hook
 *     only offers them to the editor surface, never to a text field in the ribbon or a dialog.
 */

const MAC = /Mac|iPhone|iPad/u;

/** 'mac' | 'other' for a navigator-like object or a platform string. */
export function detectPlatform(source) {
  const text = typeof source === 'string' ? source : (source?.userAgentData?.platform || source?.platform || '');
  return MAC.test(text) ? 'mac' : 'other';
}

const KEY_NAMES = {
  enter: 'Enter', return: 'Enter', tab: 'Tab', space: 'Space', backspace: 'Backspace', delete: 'Delete', del: 'Delete', insert: 'Insert',
  escape: 'Escape', esc: 'Escape', home: 'Home', end: 'End', pageup: 'PageUp', pagedown: 'PageDown',
  left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown',
};
// Punctuation: the character, and the physical key (event.code) it sits on. '>' and '<' are the shifted forms of '.' and ','.
const PUNCTUATION = {
  '-': { code: 'Minus' }, '=': { code: 'Equal' }, '.': { code: 'Period' }, ',': { code: 'Comma' }, '[': { code: 'BracketLeft' },
  ']': { code: 'BracketRight' }, '>': { code: 'Period', shift: true }, '<': { code: 'Comma', shift: true }, '/': { code: 'Slash' },
  ';': { code: 'Semicolon' }, "'": { code: 'Quote' }, '\\': { code: 'Backslash' }, '`': { code: 'Backquote' },
};
const NAMED_DISPLAY = { ArrowLeft: 'Left', ArrowRight: 'Right', ArrowUp: 'Up', ArrowDown: 'Down' };
const EDITING_KEYS = new Set(['Enter', 'Tab', 'Space', 'Backspace', 'Delete', 'Insert', 'Escape', 'Home', 'End', 'PageUp', 'PageDown',
  'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']);

/**
 * "Mod+Shift+B" → { key, code, ctrl, meta, alt, shift, mod } or null. `key` is the normalized key name (a lowercase
 * letter, a digit, 'F12', 'ArrowLeft', or a punctuation character).
 */
export function parseShortcut(text, platform = 'other') {
  const parts = String(text ?? '').trim().split('+').map(part => part.trim());
  // A "+" key at the end ("Mod++") shows up as an empty last part.
  if (parts.length >= 2 && parts.at(-1) === '' && parts.at(-2) === '') { parts.pop(); parts[parts.length - 1] = '+'; }
  if (!parts.length || parts.some(part => part === '')) return null;
  const binding = { key: '', code: '', ctrl: false, meta: false, alt: false, shift: false, mod: false, text: String(text).trim() };
  for (const part of parts.slice(0, -1)) {
    const name = part.toLowerCase();
    if (name === 'mod') binding.mod = true;
    else if (name === 'ctrl' || name === 'control') binding.ctrl = true;
    else if (name === 'cmd' || name === 'meta') binding.meta = true;
    else if (name === 'alt' || name === 'option') binding.alt = true;
    else if (name === 'shift') binding.shift = true;
    else return null;
  }
  if (binding.mod) { if (platform === 'mac') binding.meta = true; else binding.ctrl = true; }
  const last = parts.at(-1);
  const lower = last.toLowerCase();
  if (KEY_NAMES[lower]) binding.key = KEY_NAMES[lower];
  else if (/^f([1-9]|1[0-9]|2[0-4])$/u.test(lower)) binding.key = lower.toUpperCase();
  else if (/^[a-z]$/u.test(lower)) { binding.key = lower; binding.code = `Key${lower.toUpperCase()}`; }
  else if (/^[0-9]$/u.test(lower)) { binding.key = lower; binding.code = `Digit${lower}`; }
  else if (PUNCTUATION[last]) { binding.key = last; binding.code = PUNCTUATION[last].code; if (PUNCTUATION[last].shift) binding.shift = true; }
  else return null;
  if (!binding.code) binding.code = binding.key === 'Space' ? 'Space' : binding.key;
  binding.editing = EDITING_KEYS.has(binding.key) && !binding.mod && !binding.ctrl && !binding.meta;
  return binding;
}

/** All alternatives of a metadata shortcut ("A / B"); unparseable ones are dropped. */
export function parseShortcuts(text, platform = 'other') {
  return String(text ?? '').split(' / ').map(part => parseShortcut(part, platform)).filter(Boolean);
}

/** Normal form "Ctrl+Shift+B": the same binding always gives the same string (used to find clashes). */
export function bindingSignature(binding) {
  return [binding.ctrl && 'ctrl', binding.meta && 'meta', binding.alt && 'alt', binding.shift && 'shift', binding.key].filter(Boolean).join('+');
}

/** Display text: "Ctrl+Shift+B", on a Mac "⇧⌘B". */
export function formatShortcut(text, platform = 'other') {
  return String(text ?? '').split(' / ').map(part => {
    const binding = parseShortcut(part, platform);
    if (!binding) return part.trim();
    const key = binding.key.length === 1 ? binding.key.toUpperCase() : (NAMED_DISPLAY[binding.key] || binding.key);
    if (platform === 'mac') {
      const symbol = key === 'Backspace' ? '⌫' : key === 'Delete' ? '⌦' : key === 'Enter' ? '↩' : key;
      return `${binding.ctrl ? '⌃' : ''}${binding.alt ? '⌥' : ''}${binding.shift ? '⇧' : ''}${binding.meta ? '⌘' : ''}${symbol}`;
    }
    return [binding.ctrl && 'Ctrl', binding.alt && 'Alt', binding.shift && 'Shift', binding.meta && 'Meta', key].filter(Boolean).join('+');
  }).join(' / ');
}

/** The shortcut of the site's command palette, which wins over any command (conflict 1). */
export const PALETTE_SHORTCUT = 'Mod+K';

// Conflict 2. Written as metadata shortcuts (Mod = Ctrl or Cmd); `mac` lists the ones only reserved on a Mac.
const RESERVED = ['Mod+N', 'Mod+W', 'Mod+T', 'Mod+Shift+T', 'Mod+Shift+N', 'Mod+Shift+W', 'Mod+Tab', 'Mod+Shift+Tab', 'Mod+PageUp', 'Mod+PageDown',
  'Mod+F4', 'Alt+F4', 'F5', 'Mod+F5', 'Mod+Shift+F5', 'Mod+1', 'Mod+2', 'Mod+3', 'Mod+4', 'Mod+5', 'Mod+6', 'Mod+7', 'Mod+8', 'Mod+9'];
const RESERVED_MAC = ['Mod+Q', 'Mod+M', 'Mod+H', 'Mod+Space'];
// On a Mac the tab shortcuts are Cmd+digit as well; Ctrl+Tab and Ctrl+PageUp/Down stay Ctrl there.
const RESERVED_CTRL_ON_MAC = new Set(['Mod+Tab', 'Mod+Shift+Tab', 'Mod+PageUp', 'Mod+PageDown']);

/** Browser-reserved binding signatures for a platform. */
export function reservedSignatures(platform = 'other') {
  const list = platform === 'mac' ? [...RESERVED, ...RESERVED_MAC] : RESERVED;
  return new Set(list.map(text => {
    const binding = parseShortcut(text, platform);
    if (platform === 'mac' && RESERVED_CTRL_ON_MAC.has(text)) { binding.meta = false; binding.ctrl = true; }
    return bindingSignature(binding);
  }));
}

/**
 * Builds the keymap from model entries ({ id, shortcut, needsParams, … }) for a platform.
 * Returns { bindings: [{ id, signature, binding, params? }], bySignature: Map, conflicts: [{ id, shortcut, reason, with? }] }.
 * `conflicts` lists every shortcut the engine publishes that is NOT bound, so the documentation is generated, not hand-kept.
 */
export function buildKeymap(entries, platform = 'other', { paletteShortcut = PALETTE_SHORTCUT, extraReserved = [] } = {}) {
  const reserved = reservedSignatures(platform);
  for (const text of extraReserved) { const binding = parseShortcut(text, platform); if (binding) reserved.add(bindingSignature(binding)); }
  const palette = parseShortcut(paletteShortcut, platform);
  const paletteSignature = palette ? bindingSignature(palette) : null;
  const bindings = [];
  const bySignature = new Map();
  const conflicts = [];
  for (const entry of entries) {
    const text = platform === 'mac' && entry.shortcutMac ? entry.shortcutMac : entry.shortcut;
    for (const binding of parseShortcuts(text, platform)) {
      const signature = bindingSignature(binding);
      if (signature === paletteSignature) { conflicts.push({ id: entry.id, shortcut: binding.text, reason: 'palette' }); continue; }
      if (reserved.has(signature)) { conflicts.push({ id: entry.id, shortcut: binding.text, reason: 'browser' }); continue; }
      const taken = bySignature.get(signature);
      if (taken) { conflicts.push({ id: entry.id, shortcut: binding.text, reason: 'duplicate', with: taken.id }); continue; }
      const bound = { id: entry.id, signature, binding };
      bindings.push(bound);
      bySignature.set(signature, bound);
    }
  }
  return { platform, bindings, bySignature, conflicts, palette: palette ? { binding: palette, signature: paletteSignature } : null };
}

function eventKey(event) {
  const key = event.key;
  if (typeof key === 'string' && key.length === 1 && /[a-z]/iu.test(key)) return key.toLowerCase();
  // A Mac turns Option+letter into another character: fall back to the physical key.
  const code = event.code || '';
  const letter = /^Key([A-Z])$/u.exec(code);
  if (letter && !(typeof key === 'string' && key.length === 1 && /[a-z]/iu.test(key))) return letter[1].toLowerCase();
  const digit = /^Digit([0-9])$/u.exec(code);
  if (digit) return digit[1];
  if (key === ' ' || key === 'Spacebar') return 'Space';
  return key;
}

function keyMatches(binding, event) {
  const key = eventKey(event);
  if (binding.key === key) return true;
  if (PUNCTUATION[binding.key]) return event.code === binding.code || event.key === binding.key;
  if (binding.key === 'Space') return key === 'Space';
  return false;
}

/** True when the event is the palette shortcut (Mod+K, no other modifier). */
export function isPaletteShortcut(keymap, event) {
  const binding = keymap.palette?.binding;
  return Boolean(binding) && modifiersMatch(binding, event) && keyMatches(binding, event);
}

function modifiersMatch(binding, event) {
  return Boolean(event.ctrlKey) === binding.ctrl && Boolean(event.metaKey) === binding.meta
    && Boolean(event.altKey) === binding.alt && Boolean(event.shiftKey) === binding.shift;
}

/**
 * The command a KeyboardEvent stands for: { id, params, binding } or null. Palette and reserved shortcuts never match.
 * `editing: false` (default) skips the plain editing keys; the editor surface passes `editing: true`.
 */
export function matchShortcut(keymap, event, { editing = false } = {}) {
  if (!event || event.isComposing || event.key === 'Dead' || event.key === 'Process') return null;
  if (event.getModifierState?.('AltGraph')) return null;
  for (const entry of keymap.bindings) {
    const { binding } = entry;
    if (binding.editing && !editing) continue;
    if (modifiersMatch(binding, event) && keyMatches(binding, event)) return { id: entry.id, params: entry.params ?? {}, binding };
  }
  return null;
}
