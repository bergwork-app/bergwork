/** Small builders for curation files (see word.js for what the item kinds mean). */
export const opt = (value, label = value) => ({ value, label });
export const tab = (id, label, groups) => ({ id, label, groups });
export const group = (id, label, items, dialog) => ({ id, label, items, dialog });
export const large = (id, icon, extra = {}) => ({ id, icon, size: 'large', ...extra });
export const small = (id, icon, extra = {}) => ({ id, icon, size: 'small', ...extra });
export const toggle = (id, icon, stateKey, extra = {}) => ({ id, icon, stateKey, kind: 'toggle', size: 'small', iconOnly: true, ...extra });
export const stack = (...rows) => ({ kind: 'stack', rows });
/** A menu of presets of one command: items [value, label] → { id, params: { [param]: value }, label }. */
export const presetMenu = (label, icon, id, param, entries, extra = {}) => ({ kind: 'menu', label, icon, size: 'large', ...extra,
  items: entries.map(([value, text]) => ({ id, params: { [param]: value }, label: text })) });
export const title = value => value.replace(/([A-Z])/gu, ' $1').replace(/^./u, char => char.toUpperCase());
