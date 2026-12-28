/**
 * The command model: what the ribbon, the menus, the palette and the keyboard are generated from.
 *
 *   buildCommandModel({ app, commands, catalog, curation, platform })
 *     → { app, platform, tabs, palette, hidden, keymap, byId, forms, problems }
 *
 * Inputs
 *  - `commands`: the engine's command metadata. Word: { id, label, location: "Home › Font", shortcut: "Mod+B / F12",
 *    params, mutates }. Sheets and Slides: { id, label, menu: ["Home", "Font"], shortcut, shortcut_mac?, params, enabled }.
 *    Both are normalized to one entry shape (`normalizeCommands`).
 *  - `catalog`: the engine's own ribbon [{ tab, group, label, id }] in ribbon order. It is only used for search keywords
 *    (the engine's ribbon place of a command) and to answer "where is it"; what the ribbon shows is the curation.
 *  - `curation`: src/commands/curation/<app>.js: the tabs, groups and items the ribbon shows, forms for commands with
 *    required parameters, palette presets and hidden ids.
 *
 * Contract (tested in test/model.test.mjs): every id the curation names exists in the metadata (else it is listed in
 * `problems` and left out); every engine id is either in `palette` or in `hidden` with a reason, so nothing is lost.
 */
import { buildKeymap, formatShortcut, PALETTE_SHORTCUT } from './keymap.js';
import { parseParams } from './params.js';

const SEPARATOR = /\s*[›>]\s*/u;

/** Engine metadata of any app → entries { id, label, path, location, shortcut, shortcutMac, params, required, needsParams, mutates, enabled }. */
export function normalizeCommands(commands, catalog = []) {
  const places = new Map();
  const aliases = new Map();
  for (const row of catalog) {
    const list = places.get(row.id) || [];
    list.push(`${row.tab} › ${row.group}`);
    places.set(row.id, list);
    // The engine's ribbon sometimes names a command better than its command label ("Insert Table" for "Table").
    if (row.label) aliases.set(row.id, [...new Set([...(aliases.get(row.id) || []), row.label])]);
  }
  return (commands || []).map(command => {
    const path = Array.isArray(command.menu) ? command.menu.map(String)
      : String(command.location || '').split(SEPARATOR).map(part => part.trim()).filter(Boolean);
    const shortcutMac = command.shortcut_mac ?? command.shortcutMac ?? '';
    const parsed = parseParams(command.params);
    // Sheets and Slides write "Cmd+B" or "Ctrl+B" (null for none); with no Mac text of their own, either means Mod.
    const shortcut = shortcutMac ? String(command.shortcut ?? '') : String(command.shortcut ?? '').replace(/\b(Ctrl|Cmd)\b/gu, 'Mod');
    return {
      id: command.id,
      label: command.label || command.id,
      path,
      location: path.join(' › '),
      places: places.get(command.id) || [],
      aliases: aliases.get(command.id) || [],
      shortcut,
      shortcutMac: String(shortcutMac || ''),
      params: command.params || '',
      required: parsed.required,
      needsParams: parsed.needsParams,
      mutates: command.mutates !== false,
      enabled: command.enabled !== false,
    };
  });
}

/** A keystroke command ("Backspace", "Left", "Enter"): every shortcut is a plain editing key; it belongs on the keyboard, not in a list. */
function isKeystroke(entry, keymap) {
  const own = keymap.bindings.filter(bound => bound.id === entry.id);
  return own.length > 0 && own.every(bound => bound.binding.editing)
    && /^(Editing|Navigation|Outlining|Reading)\b/u.test(entry.location || 'Editing');
}

/** The shortcuts that really work (bound in the keymap), as display text; a taken one (Ctrl+K, Ctrl+W …) is not shown. */
function displayShortcut(entry, keymap, platform) {
  const own = keymap.bindings.filter(bound => bound.id === entry.id).map(bound => bound.binding.text);
  return own.length ? formatShortcut(own.join(' / '), platform) : '';
}

/** Words the palette also searches: the engine's ribbon places, and the curation's extra keywords. */
function keywordsOf(entry, curation) {
  return [...entry.places, ...entry.aliases, curation.keywords?.[entry.id] || ''].join(' ').trim();
}

export function buildCommandModel({ app = 'word', commands, catalog = [], curation = {}, platform = 'other' }) {
  const entries = normalizeCommands(commands, catalog);
  const byId = Object.fromEntries(entries.map(entry => [entry.id, entry]));
  const problems = [];
  const forms = curation.forms || {};
  const keymap = buildKeymap(entries, platform, { paletteShortcut: curation.paletteShortcut || PALETTE_SHORTCUT });
  const shortcutOf = id => (byId[id] ? displayShortcut(byId[id], keymap, platform) : '');

  const command = (id, where) => {
    const entry = byId[id];
    if (!entry) problems.push(`${where}: unknown command id "${id}"`);
    return entry;
  };
  /** A command reference of an item: { id, params?, label? } → resolved. Null (and a problem) when the id is unknown. */
  const reference = (ref, where, { needsForm = true } = {}) => {
    const entry = command(ref.id, where);
    if (!entry) return null;
    const form = forms[ref.id] || null;
    if (needsForm && entry.needsParams && !ref.params && !form) problems.push(`${where}: "${ref.id}" needs parameters but has neither fixed params nor a form`);
    return {
      id: ref.id,
      label: ref.label || curation.labels?.[ref.id] || entry.label,
      title: entry.label,
      params: ref.params || null,
      form: ref.params ? null : form,
      shortcut: shortcutOf(ref.id),
      enabled: entry.enabled,
    };
  };

  const resolveItem = (item, where) => {
    const kind = item.kind || (item.stateKey ? 'toggle' : 'button');
    const here = `${where}/${item.id || item.label || kind}`;
    if (kind === 'stack') {
      const rows = (item.rows || []).map((row, index) => (row.map(child => resolveItem(child, `${here}[${index}]`)).filter(Boolean)));
      return { kind, id: item.id || `stack-${where}`, rows: rows.filter(row => row.length) };
    }
    if (kind === 'menu') {
      const children = (item.items || []).map(child => (child === 'separator' ? 'separator' : reference(child, here))).filter(Boolean);
      return { kind, id: item.id || `menu-${item.label}`, label: item.label, icon: item.icon, size: item.size || 'small', iconOnly: Boolean(item.iconOnly), items: children };
    }
    const base = reference(item, here, { needsForm: kind !== 'select' && kind !== 'color' && kind !== 'gallery' });
    if (!base) return null;
    const out = { ...base, kind, size: item.size || 'small', icon: item.icon, stateKey: item.stateKey, iconOnly: Boolean(item.iconOnly), keepOpen: false };
    if (kind === 'toggle') out.pressedWhen = item.pressedWhen ?? null;
    if (kind === 'split') {
      out.items = (item.items || []).map(child => (child === 'separator' ? 'separator' : reference(child, here))).filter(Boolean);
      out.menuLabel = item.menuLabel;
    }
    if (kind === 'select') Object.assign(out, { param: item.param, options: item.options || [], optionsFrom: item.optionsFrom, width: item.width || 'md', placeholder: item.placeholder, hideLabel: true, numeric: Boolean(item.numeric) });
    if (kind === 'color') Object.assign(out, { param: item.param || 'color', colors: item.colors || null, autoLabel: item.autoLabel === null ? null : (item.autoLabel || 'Automatic'), prefix: item.prefix || '',
      autoValue: 'autoValue' in item ? item.autoValue : 'auto' });
    // A gallery: preset tiles (Word's Styles gallery) plus a list of everything (optionsFrom, e.g. the document's styles).
    if (kind === 'gallery') Object.assign(out, { param: item.param, tiles: item.tiles || [], options: item.options || [], optionsFrom: item.optionsFrom });
    return out;
  };

  const quick = (curation.quick || []).map(item => {
    const base = reference(item, 'quick', { needsForm: false });
    return base && { ...base, icon: item.icon };
  }).filter(Boolean);
  const tabs = (curation.tabs || []).map(tab => ({
    id: tab.id,
    label: tab.label,
    ...(tab.fold ? { fold: tab.fold } : {}),
    groups: (tab.groups || []).map(group => ({
      id: group.id,
      label: group.label,
      icon: group.icon,
      foldOrder: group.foldOrder,
      dialog: group.dialog ? reference({ id: group.dialog }, `${tab.id}/${group.id}/dialog`) : null,
      items: (group.items || []).map(item => resolveItem(item, `${tab.id}/${group.id}`)).filter(Boolean),
    })),
  }));

  // Palette: every command that can run from one step (no input, a curated form, or a curated preset).
  const hiddenIds = new Set(curation.hide || []);
  const palette = [];
  const hidden = [];
  for (const entry of entries) {
    const form = forms[entry.id] || null;
    if (hiddenIds.has(entry.id)) { hidden.push({ id: entry.id, reason: 'internal' }); continue; }
    if (isKeystroke(entry, keymap)) { hidden.push({ id: entry.id, reason: 'keystroke' }); continue; }
    if (entry.needsParams && !form) { hidden.push({ id: entry.id, reason: 'needs-params' }); continue; }
    palette.push({
      id: entry.id, key: entry.id, label: entry.label, location: entry.location,
      shortcut: shortcutOf(entry.id), form, params: null, needsParams: entry.needsParams, enabled: entry.enabled,
      aliases: entry.aliases, keywords: keywordsOf(entry, curation), mutates: entry.mutates,
    });
  }
  for (const preset of curation.presets || []) {
    const entry = command(preset.id, `presets/${preset.label}`);
    if (!entry) continue;
    palette.push({
      id: preset.id, key: `${preset.id}#${preset.label}`, label: preset.label, location: entry.location, shortcut: '', form: null,
      params: preset.params, needsParams: false, enabled: entry.enabled, aliases: [], keywords: `${entry.label} ${preset.keywords || ''}`.trim(), mutates: entry.mutates, preset: true,
    });
  }
  for (const [id, form] of Object.entries(forms)) {
    if (!byId[id]) problems.push(`forms/${id}: unknown command id`);
    else if (!form.fields?.length) problems.push(`forms/${id}: a form needs fields`);
  }
  for (const id of hiddenIds) if (!byId[id]) problems.push(`hide/${id}: unknown command id`);
  palette.sort((a, b) => a.label.localeCompare(b.label, 'en') || a.key.localeCompare(b.key));

  return { app, platform, tabs, quick, palette, hidden, keymap, byId, forms, problems, entries };
}

/** Every command id the ribbon of a model shows (for tests and "where is it" hints). */
export function ribbonIds(model) {
  const ids = new Set();
  const visit = item => {
    if (item === 'separator') return;
    if (item.kind === 'stack') { item.rows.forEach(row => row.forEach(visit)); return; }
    if (item.id && model.byId[item.id]) ids.add(item.id);
    item.items?.forEach(visit);
  };
  for (const tab of model.tabs) for (const group of tab.groups) { group.items.forEach(visit); if (group.dialog) ids.add(group.dialog.id); }
  return ids;
}
