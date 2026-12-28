import assert from 'node:assert/strict';
import test from 'node:test';
import word from '../src/commands/curation/word.js';
import sheets from '../src/commands/curation/sheets.js';
import slides from '../src/commands/curation/slides.js';
import { formParams, initialValues } from '../src/commands/form.js';
import { buildCommandModel, normalizeCommands, ribbonIds } from '../src/commands/model.js';
import { icon } from '../../web-kit/src/icons.js';
import { wordFixtures } from './helpers.mjs';

const build = (platform = 'other') => {
  const { commands, catalog } = wordFixtures();
  return buildCommandModel({ app: 'word', commands, catalog, curation: word, platform });
};

test('Word: the curation names only commands the engine has, and every item that needs input has a form', () => {
  assert.deepEqual(build().problems, []);
});

// The groups follow WordCraft's own ribbon (crates/ui-egui/src/ribbon/*.rs), which follows Word's (2026-11-06).
test('Word: the ribbon has the six tabs of the target picture', () => {
  const model = build();
  assert.deepEqual(model.tabs.map(tab => tab.label), ['Home', 'Insert', 'Layout', 'References', 'Review', 'View']);
  const groups = Object.fromEntries(model.tabs.map(tab => [tab.label, tab.groups.map(group => group.label)]));
  assert.deepEqual(groups.Home, ['Clipboard', 'Font', 'Paragraph', 'Styles', 'Editing', 'Editor']);
  for (const label of ['Tables', 'Illustrations', 'Links', 'Header & Footer', 'Symbols', 'Pages']) assert.ok(groups.Insert.includes(label), label);
  for (const label of ['Page Setup', 'Paragraph']) assert.ok(groups.Layout.includes(label), label);
  assert.deepEqual(groups.References, ['Table of Contents', 'Footnotes', 'Captions']);
  for (const label of ['Comments', 'Tracking', 'Proofing']) assert.ok(groups.Review.includes(label), label);
  for (const label of ['Views', 'Zoom']) assert.ok(groups.View.includes(label), label);
});

// The font size is a field to type into (13, 10.5), as in Word, not a list (found 2026-11-11: the flag got lost).
test('Word: the font size is a number field, groups carry their icon and Home its fold order', () => {
  const model = build();
  const home = model.tabs.find(tab => tab.id === 'home');
  const items = [];
  const visit = item => { if (item.kind === 'stack') item.rows.flat().forEach(visit); else items.push(item); };
  home.groups.forEach(group => group.items.forEach(visit));
  assert.equal(items.find(item => item.id === 'format.size')?.numeric, true);
  assert.equal(items.find(item => item.id === 'format.font')?.numeric, false);
  for (const group of home.groups) assert.ok(icon(group.icon), `${group.id} has an icon`);
  assert.deepEqual(home.fold.filter(step => step.endsWith(':2')), ['editing:2', 'styles:2', 'editor:2', 'paragraph:2', 'font:2']);
});

test('Word: toggles read the keys format.state really has', () => {
  const { formatState } = wordFixtures();
  const keys = [];
  const visit = item => {
    if (item === 'separator') return;
    if (item.kind === 'stack') item.rows.flat().forEach(visit);
    else if (item.stateKey) keys.push([item.id, item.stateKey]);
  };
  for (const tab of build().tabs) for (const group of tab.groups) group.items.forEach(visit);
  const fromFormatState = new Set(['format.bold', 'format.italic', 'format.underline', 'format.strikethrough', 'format.subscript', 'format.superscript', 'format.font', 'format.size', 'format.color', 'para.style']);
  for (const [id, key] of keys.filter(([id]) => fromFormatState.has(id))) assert.ok(key in formatState, `${id} → ${key}`);
  assert.ok(keys.length >= 10);
});

test('Word: every engine command is in the palette, or hidden with a reason that holds', () => {
  const { commands } = wordFixtures();
  const model = build();
  const inPalette = new Set(model.palette.map(item => item.id));
  const hidden = new Map(model.hidden.map(row => [row.id, row.reason]));
  const lost = commands.filter(command => !inPalette.has(command.id) && !hidden.has(command.id)).map(command => command.id);
  assert.deepEqual(lost, []);
  for (const id of inPalette) assert.ok(!hidden.has(id) || model.palette.some(item => item.id === id && item.preset), `${id} is both listed and hidden`);
  assert.equal(inPalette.size + hidden.size, commands.length);
  for (const [id, reason] of hidden) {
    assert.ok(['needs-params', 'keystroke', 'internal'].includes(reason), `${id}: ${reason}`);
    if (reason === 'needs-params') assert.ok(model.byId[id].needsParams && !model.forms[id], `${id} needs input and has no form`);
    // A keystroke command is on the keyboard, not lost.
    if (reason === 'keystroke') assert.ok(model.keymap.bindings.some(bound => bound.id === id), `${id} has a key`);
  }
  // A command that needs input is offered only with a form (or as a preset with fixed parameters).
  for (const item of model.palette) if (item.needsParams) assert.ok(item.form || item.params, `${item.key} needs input`);
  // The size of the hidden group is a decision: engine-internal, pointer and object-specific commands. Growing it needs a form or a reason.
  assert.ok(model.hidden.length <= 135, `hidden commands: ${model.hidden.length}`);
});

test('Word: everyday commands are in the palette with their shortcut, taken ones without', () => {
  const model = build();
  const find = id => model.palette.find(item => item.id === id);
  assert.equal(find('format.bold').shortcut, 'Ctrl+B');
  assert.equal(find('insert.link').shortcut, '');
  assert.equal(find('insert.table').form.fields.length, 2);
  assert.equal(build('mac').palette.find(item => item.id === 'format.bold').shortcut, '⌘B');
  assert.ok(model.palette.some(item => item.key === 'layout.orientation#Orientation: Landscape' && item.params.value === 'landscape'));
});

test('Word: ribbon labels come from the engine unless the curation shortens them', () => {
  const model = build();
  const home = model.tabs[0];
  const clip = home.groups[0].items[0];
  assert.equal(clip.kind, 'split');
  assert.equal(clip.items.find(item => item.id === 'edit.pasteText').label, 'Keep text only');
  assert.equal(clip.items.find(item => item.id === 'edit.pasteText').title, 'Paste: Keep Text Only');
  assert.equal(model.byId['edit.cut'].label, 'Cut');
});

test('Word: every icon the curation uses exists in the shared icon set', () => {
  const missing = new Set();
  const visit = item => {
    if (!item || item === 'separator') return;
    if (item.kind === 'stack') item.rows.flat().forEach(visit);
    if (item.icon && !icon(item.icon)) missing.add(item.icon);
    item.items?.forEach(visit);
  };
  for (const tab of build().tabs) for (const group of tab.groups) group.items.forEach(visit);
  assert.deepEqual([...missing], []);
});

test('Word: the ribbon is reachable from the palette (every ribbon command is also a palette entry)', () => {
  const model = build();
  const inPalette = new Set(model.palette.map(item => item.id));
  const missing = [...ribbonIds(model)].filter(id => !inPalette.has(id));
  assert.deepEqual(missing, []);
});

test('an unknown id in the curation is reported and left out, not thrown', () => {
  const { commands, catalog } = wordFixtures();
  const curation = { ...word, tabs: [{ id: 'x', label: 'X', groups: [{ id: 'g', label: 'G', items: [{ id: 'nope.nothing' }, { id: 'format.bold', kind: 'toggle', stateKey: 'bold' }] }] }], hide: ['also.missing'] };
  const model = buildCommandModel({ app: 'word', commands, catalog, curation, platform: 'other' });
  assert.equal(model.tabs[0].groups[0].items.length, 1);
  assert.ok(model.problems.some(problem => problem.includes('nope.nothing')));
  assert.ok(model.problems.some(problem => problem.includes('also.missing')));
});

test('an item whose command needs input but has no form is reported', () => {
  const { commands, catalog } = wordFixtures();
  const curation = { tabs: [{ id: 'x', label: 'X', groups: [{ id: 'g', label: 'G', items: [{ id: 'insert.table' }] }] }], forms: {} };
  const model = buildCommandModel({ app: 'word', commands, catalog, curation, platform: 'other' });
  assert.ok(model.problems.some(problem => problem.includes('insert.table') && problem.includes('form')));
  assert.ok(model.hidden.some(row => row.id === 'insert.table' && row.reason === 'needs-params'));
});

// Sheets and Slides publish another shape; both normalize to the same entries.
const SHEETS = [
  { id: 'format.bold', label: 'Bold', menu: ['Home', 'Font'], shortcut: 'Ctrl+B', shortcut_mac: 'Cmd+B', params: '{}', enabled: true },
  { id: 'cells.merge', label: 'Merge Cells', menu: ['Home', 'Alignment'], shortcut: '', params: '{"range"?: string}', enabled: false },
  { id: 'sheet.rename', label: 'Rename Sheet', menu: ['Sheet'], shortcut: 'Alt+Shift+R', params: '{"name": string}', enabled: true },
  { id: 'edit.undo', label: 'Undo', menu: ['Home'], shortcut: 'Ctrl+Z', params: '{}', enabled: true },
];

test('Sheets and Slides metadata (menu, shortcut_mac, enabled) is normalized like Word', () => {
  const entries = normalizeCommands(SHEETS, [{ tab: 'Home', group: 'Font', label: 'Bold', id: 'format.bold' }]);
  assert.deepEqual(entries.map(entry => entry.location), ['Home › Font', 'Home › Alignment', 'Sheet', 'Home']);
  assert.equal(entries[0].shortcut, 'Ctrl+B');
  assert.equal(entries[0].shortcutMac, 'Cmd+B');
  assert.equal(entries[3].shortcut, 'Mod+Z', 'Ctrl without a Mac text means Cmd on a Mac');
  assert.equal(entries[1].enabled, false);
  assert.deepEqual(entries[2].required, ['name']);
  assert.deepEqual(entries[0].places, ['Home › Font']);
  assert.deepEqual(entries[0].aliases, ['Bold']);
});

test('Sheets: an empty curation still gives a palette, a keymap and honest hidden entries', () => {
  for (const [app, curation] of [['sheets', sheets]]) {
    const win = buildCommandModel({ app, commands: SHEETS, curation, platform: 'other' });
    const mac = buildCommandModel({ app, commands: SHEETS, curation, platform: 'mac' });
    assert.deepEqual(win.tabs, []);
    assert.deepEqual(win.problems, []);
    assert.deepEqual(win.palette.map(item => item.id).sort(), ['cells.merge', 'edit.undo', 'format.bold']);
    assert.deepEqual(win.hidden, [{ id: 'sheet.rename', reason: 'needs-params' }]);
    assert.equal(win.palette.find(item => item.id === 'format.bold').shortcut, 'Ctrl+B');
    assert.equal(mac.palette.find(item => item.id === 'format.bold').shortcut, '⌘B');
    assert.equal(mac.palette.find(item => item.id === 'edit.undo').shortcut, '⌘Z');
    assert.equal(win.palette.find(item => item.id === 'cells.merge').enabled, false);
  }
});

test('the real Sheets fixtures normalize and every command is in the palette or hidden with a reason', async () => {
  const { fixture } = await import('./helpers.mjs');
  const commands = fixture('sheets-commands.json');
  const catalog = fixture('sheets-catalog.json');
  for (const platform of ['other', 'mac']) {
    const model = buildCommandModel({ app: 'sheets', commands, catalog, curation: sheets, platform });
    assert.deepEqual(model.problems, []);
    assert.equal(model.palette.length + model.hidden.length, commands.length);
    assert.ok(model.palette.some(item => item.shortcut), 'some command shows a shortcut');
    assert.ok(model.keymap.bindings.length > 20);
    if (platform === 'other') assert.ok(!model.palette.some(item => /[⌘⌥⇧]/u.test(item.shortcut)));
  }
});

test('Slides: the first curation has the six tabs, names only real commands and loses no command', async () => {
  const { fixture } = await import('./helpers.mjs');
  const commands = fixture('slides-commands.json');
  const catalog = fixture('slides-catalog.json');
  for (const platform of ['other', 'mac']) {
    const model = buildCommandModel({ app: 'slides', commands, catalog, curation: slides, platform });
    assert.deepEqual(model.problems, []);
    assert.deepEqual(model.tabs.map(tab => tab.label), ['Home', 'Insert', 'Design', 'Transitions', 'Slide Show', 'View']);
    assert.equal(model.palette.filter(item => !item.preset).length + model.hidden.length, commands.length);
    const inPalette = new Set(model.palette.map(item => item.id));
    assert.deepEqual([...ribbonIds(model)].filter(id => !inPalette.has(id)), []);
    for (const row of model.hidden) assert.ok(['needs-params', 'keystroke', 'internal'].includes(row.reason));
    // The shortcuts the engine writes with Cmd work as Ctrl on Windows and Linux.
    assert.equal(model.palette.find(item => item.id === 'format.bold').shortcut, platform === 'mac' ? '⌘B' : 'Ctrl+B');
    // Insert Link is the palette's Ctrl+K.
    assert.equal(model.palette.find(item => item.id === 'insert.hyperlink').shortcut, '');
  }
});

test('form values become engine params: numbers stay numbers, true/false choices become booleans, empty optional fields are left out', () => {
  const form = { fields: [{ name: 'rows', type: 'number', required: true, default: 3 }, { name: 'text', type: 'text' }, { name: 'vertical', type: 'select', required: true },
    { name: 'matchCase', type: 'bool' }, { name: 'name', type: 'text', required: true }] };
  assert.deepEqual(initialValues(form), { rows: 3 });
  const missing = formParams(form, { rows: 3, vertical: 'true', text: '', matchCase: false });
  assert.deepEqual(missing.missing, ['name']);
  assert.deepEqual(missing.params, { rows: 3, vertical: true });
  assert.deepEqual(formParams(form, { rows: 2, vertical: 'false', text: 'x', matchCase: true, name: 'n' }),
    { params: { rows: 2, vertical: false, text: 'x', matchCase: true, name: 'n' }, missing: [] });
});
