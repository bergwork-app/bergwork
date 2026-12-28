// The contracts of the PDF editor's building blocks (packages/pdf-editor/src/pdf-editor/ui/): a toggle switches off on
// the second click, a tool option bar and a progress banner cannot exist without Close/Cancel, a job is cancelled at
// most once (also when its owner unmounts), numbers take a decimal comma, a popover stays in the window and out of the
// islands. The browser side (clicks, unmount, real layout) is in test/e2e/pdf-ui-gallery.spec.ts.
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  checkProgressBannerProps, checkToggleProps, checkToolOptionsBarProps, clampToStep, createCancelOnce, createLiveValueGather, LIVE_VALUE_QUIET_MS, formatDecimal, nextToggleState,
  evaluateNumberInput, FONT_SIZE_PRESETS, parseDecimal, readNumberDraft, stepNumber, stepNumberText, stepPreset, toggleInSet,
} from '../../../../../packages/pdf-editor/src/pdf-editor/ui/contracts.js';
import { fontSizeShortcutDirection } from '../../../../../packages/pdf-editor/src/pdf-editor/ui/font-size-shortcut.js';
import { placePopover } from '../../../../../packages/pdf-editor/src/pdf-editor/ui/placement.js';

const editor = fileURLToPath(new URL('../../../../../packages/pdf-editor/', import.meta.url));
const ui = path.join(editor, 'src/pdf-editor/ui');

/** Runs `fn` and returns what it wrote to console.error. */
function consoleErrors(fn) {
  const original = console.error;
  const lines = [];
  console.error = (...args) => lines.push(args.join(' '));
  globalThis.__pdfUiContractViolations = [];
  try { fn(); } finally { console.error = original; }
  return lines;
}

/** The blocks bundled for Node with React from the editor package, rendered with react-dom/server. */
async function loadBlocks() {
  const { build } = createRequire(path.join(editor, 'package.json'))('esbuild');
  const entry = `
    export * from ${JSON.stringify(path.join(ui, 'index.js'))};
    export { createElement as h } from 'react';
    export { renderToStaticMarkup } from 'react-dom/server';
  `;
  const result = await build({ stdin: { contents: entry, resolveDir: editor, loader: 'js' }, bundle: true, write: false,
    platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.js': 'jsx' }, logLevel: 'silent',
    // react-dom/server requires Node built-ins; ESM output needs a require for them.
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" } });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-ui-blocks-'));
  const file = path.join(dir, 'blocks.mjs');
  writeFileSync(file, result.outputFiles[0].text);
  try { return await import(pathToFileURL(file).href); } finally { rmSync(dir, { recursive: true, force: true }); }
}
const blocks = loadBlocks();

test('a toggle switches off on the second click unless it is sticky for a stated reason (PDF-F8)', () => {
  assert.equal(nextToggleState(false, undefined), true);
  assert.equal(nextToggleState(true, undefined), false);
  assert.equal(nextToggleState(true, 'The tool stays until another tool is chosen'), true);
  assert.deepEqual(consoleErrors(() => checkToggleProps({ onPressedChange() {} })), []);
  assert.match(consoleErrors(() => checkToggleProps({ onPressedChange() {}, sticky: true })).join('\n'), /sticky must be a reason/);
  assert.match(consoleErrors(() => checkToggleProps({})).join('\n'), /needs onPressedChange/);
});

test('a tool option bar without onClose and a progress banner without cancel are contract errors (PDF-F10, F11)', () => {
  assert.match(consoleErrors(() => checkToolOptionsBarProps({ label: 'Distance' })).join('\n'), /ToolOptionsBar: needs onClose/);
  assert.deepEqual(consoleErrors(() => checkToolOptionsBarProps({ label: 'Distance', onClose() {} })), []);
  assert.match(consoleErrors(() => checkProgressBannerProps({})).join('\n'), /ProgressBanner: needs onCancel or an AbortController/);
  assert.deepEqual(consoleErrors(() => checkProgressBannerProps({ controller: new AbortController() })), []);
  // Violations are also collected for the browser checks.
  consoleErrors(() => { checkToolOptionsBarProps({ label: 'x' }); checkToolOptionsBarProps({ label: 'x' }); });
  assert.equal(globalThis.__pdfUiContractViolations.length, 1, 'one entry per distinct violation');
});

test('a job is cancelled at most once, by the user or by its owner going away, never after it finished', () => {
  const reasons = [];
  const controller = new AbortController();
  const job = createCancelOnce({ onCancel: reason => reasons.push(reason), controller });
  assert.equal(job.cancel('user'), true);
  assert.equal(job.cancel('unmount'), false);
  assert.deepEqual(reasons, ['user']);
  assert.equal(controller.signal.aborted, true);
  assert.equal(controller.signal.reason, 'user');

  const finished = createCancelOnce({ onCancel: reason => reasons.push(reason) });
  finished.finish();
  assert.equal(finished.cancel('unmount'), false);
  assert.deepEqual(reasons, ['user']);
});

test('numbers take a decimal comma or point and show without trailing zeros', () => {
  for (const [text, value] of [['1,5', 1.5], ['1.5', 1.5], ['-0,25', -0.25], ['1 234,5', 1234.5], ['1.234,5', 1234.5],
    ['1,234.5', 1234.5], ['499.50', 499.5], ['1,500', 1.5], ['1.234.567', 1234567], [' 12 ', 12], ['.5', 0.5], ['−2', -2]]) {
    assert.equal(parseDecimal(text), value, text);
  }
  for (const text of ['', 'abc', '1,2,3x', '--1', '1e']) assert.ok(Number.isNaN(parseDecimal(text)), text);
  assert.equal(formatDecimal(499.5), '499.5');
  assert.equal(formatDecimal(1.5, { separator: ',' }), '1,5');
  assert.equal(formatDecimal(0.0004, { decimals: 3 }), '0');
  assert.equal(formatDecimal(-0.0001), '0');
  assert.deepEqual(readNumberDraft('2,5', { min: 0, max: 10 }), { value: 2.5 });
  assert.match(readNumberDraft('12', { min: 0, max: 10 }).error, /from 0 to 10/);
  assert.match(readNumberDraft('x').error, /Enter a number/);
  assert.equal(stepNumber(0.1, 1, { step: 0.1 }), 0.2);
  assert.equal(stepNumber(9, 1, { step: 1, max: 10, big: true }), 10);
});

const viewport = { width: 1000, height: 700 };
const inside = (box, size) => box.left >= 8 - 1e-9 && box.top >= 8 - 1e-9
  && box.left + Math.min(size.width, box.maxWidth) <= viewport.width - 8 + 1e-9
  && box.top + Math.min(size.height, box.maxHeight) <= viewport.height - 8 + 1e-9;

test('a tall popover is limited to the free band between the chrome instead of running under it (PDF-F37)', () => {
  const header = { left: 0, top: 0, right: 1000, bottom: 56 };
  const bottomIsland = { left: 0, top: 640, right: 1000, bottom: 700 };
  const size = { width: 120, height: 570 };
  // The anchor sits low in the free band; 570 px fit neither above nor below it.
  const placed = placePopover({ anchor: { left: 500, top: 400, right: 520, bottom: 430 }, size, viewport, obstacles: [header, bottomIsland], side: 'top' });
  const height = Math.min(size.height, placed.maxHeight);
  assert.ok(placed.top >= header.bottom, `top ${placed.top} is below the header`);
  assert.ok(placed.top + height <= bottomIsland.top, `bottom ${placed.top + height} is above the bottom island`);
  assert.ok(height < size.height, 'its height is limited, the content scrolls');
  assert.ok(height >= 120, 'but not squeezed to nothing');
});

test('a popover stays in the window and out of the islands (PDF-F12)', () => {
  const size = { width: 300, height: 200 };
  // Anchored at the right edge: shifted left, still under the anchor.
  const right = placePopover({ anchor: { left: 980, top: 100, right: 995, bottom: 120 }, size, viewport });
  assert.ok(inside(right, size));
  assert.equal(right.side, 'bottom');
  // A point near the bottom flips above it.
  const low = placePopover({ anchor: { left: 500, top: 650, right: 500, bottom: 650 }, size, viewport });
  assert.equal(low.side, 'top');
  assert.ok(low.top + size.height <= 650);
  // Under a simulated island the popover moves below it instead of covering it.
  const island = { left: 0, top: 0, right: 1000, bottom: 60 };
  const covered = placePopover({ anchor: { left: 400, top: 20, right: 400, bottom: 20 }, size, viewport, obstacles: [island] });
  assert.ok(covered.top >= island.bottom, `top ${covered.top} is below the island`);
  assert.equal(covered.overlap, 0);
  // Islands at the top and bottom with the anchor between: placed between them.
  const bottomIsland = { left: 0, top: 640, right: 1000, bottom: 700 };
  const between = placePopover({ anchor: { left: 500, top: 600, right: 500, bottom: 600 }, size, viewport, obstacles: [island, bottomIsland] });
  assert.equal(between.overlap, 0);
  assert.ok(between.top >= 60 && between.top + size.height <= 640);
  // Larger than the window: limited to it, the content scrolls.
  const huge = placePopover({ anchor: { left: 10, top: 10, right: 10, bottom: 10 }, size: { width: 2000, height: 2000 }, viewport });
  assert.deepEqual([huge.left, huge.top, huge.maxWidth, huge.maxHeight], [8, 8, 984, 684]);
  // Anywhere the anchor goes (also off screen while zooming), the result is inside the window.
  let seed = 7;
  const random = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
  for (let run = 0; run < 500; run += 1) {
    const x = random() * 1600 - 300;
    const y = random() * 1300 - 300;
    const box = { width: 40 + random() * 500, height: 40 + random() * 500 };
    const placed = placePopover({ anchor: { left: x, top: y, right: x + random() * 60, bottom: y + random() * 30 }, size: box,
      viewport, obstacles: [island], side: ['bottom', 'top', 'left', 'right'][run % 4] });
    assert.ok(inside(placed, box), JSON.stringify({ x, y, box, placed }));
  }
});

test('rendered blocks carry their contracts: Close in every bar, Cancel in every banner, names on icon buttons', async () => {
  const { h, renderToStaticMarkup, ToolOptionsBar, ToolOptionsGroup, ProgressBanner, IconButton, ToggleButton, Checkbox,
    NumberField, Select, Button, UiLocale, Menu, MenuList } = await blocks;
  let html = '';
  const errors = consoleErrors(() => { html = renderToStaticMarkup(h(ToolOptionsBar, { label: 'Distance' }, h(ToolOptionsGroup, { label: 'Scale' }, 'x'))); });
  assert.match(errors.join('\n'), /ToolOptionsBar: needs onClose/);
  assert.match(html, /role="toolbar"[^>]*aria-label="Distance"/);
  assert.match(html, /aria-label="Close"/, 'the Close button is there even when the caller forgot onClose');

  const bar = renderToStaticMarkup(h(ToolOptionsBar, { label: 'Area', onClose() {}, onConfirm() {} },
    h(ToolOptionsGroup, { label: 'a' }, 'a'), null, h(ToolOptionsGroup, { label: 'b' }, 'b')));
  assert.equal(bar.match(/oo-ui-bar-divider/g).length, 1, 'one divider between two groups; empty children are skipped');
  assert.match(bar, />Done</);

  assert.match(consoleErrors(() => renderToStaticMarkup(h(ProgressBanner, { label: 'Opening' }))).join('\n'), /needs onCancel/);
  const banner = renderToStaticMarkup(h(ProgressBanner, { label: 'Opening plan.pdf', value: 3, max: 4, onCancel() {} }));
  assert.match(banner, />Cancel</);
  assert.match(banner, /aria-valuenow="75"/);
  // Done: a check mark in the spinner's place; Cancel keeps its room but is hidden and inert.
  const done = renderToStaticMarkup(h(ProgressBanner, { label: 'Done', done: true, onCancel() {} }));
  assert.match(done, /oo-ui-banner-icon"><span class="oo-ui-icon"/);
  assert.match(done, /aria-hidden="true" style="visibility:hidden"><button[^>]*disabled=""/);

  assert.match(consoleErrors(() => renderToStaticMarkup(h(IconButton, { icon: 'x' }))).join('\n'), /IconButton: needs a label/);
  const icon = renderToStaticMarkup(h(IconButton, { icon: 'ruler', label: 'Rulers', shortcut: 'R' }));
  assert.match(icon, /aria-label="Rulers"/);
  assert.match(icon, /title="Rulers \(R\)"/);

  const toggle = renderToStaticMarkup(h(ToggleButton, { pressed: true, onPressedChange() {}, label: 'Snap', icon: 'magnet' }));
  assert.match(toggle, /aria-pressed="true"/);
  assert.match(toggle, /is-pressed/);

  const check = renderToStaticMarkup(h(Checkbox, { checked: true, label: 'Show rulers', onChange() {} }));
  assert.match(check, /^<label class="oo-ui-check"><input type="checkbox" class="oo-ui-check-input" checked=""/);
  assert.match(check, /<span class="oo-ui-check-label">Show rulers<\/span><\/label>$/);

  // The separator comes from one place (UiLocale at the editor's root): a point unless a translation sets a comma.
  assert.match(renderToStaticMarkup(h(NumberField, { label: 'Scale', value: 1.5, onCommit() {} })), /value="1.5"/);
  const number = renderToStaticMarkup(h(UiLocale, { decimalSeparator: ',' }, h(NumberField, { label: 'Scale', value: 1.5, unit: 'mm', onCommit() {} })));
  assert.match(number, /value="1,5"/);
  assert.match(number, /inputMode="decimal"/i);
  assert.match(number, /class="oo-ui-input-unit"[^>]*>mm</);
  assert.match(renderToStaticMarkup(h(NumberField, { label: 'Width', value: null, mixed: true, onCommit() {} })), /placeholder="Mixed"/);

  const select = renderToStaticMarkup(h(Select, { label: 'Ruler units', value: 'mm', onChange() {},
    options: [{ value: 'pt', label: 'Points' }, { value: 'mm', label: 'Millimeters' }] }));
  assert.match(select, /<label class="oo-ui-field-label" for="([^"]+)">Ruler units<\/label>.*<select id="\1"/);
  assert.match(select, /class="oo-ui-select-value" aria-hidden="true">Millimeters<\/span>/, 'the chosen label is its own element (ends in …)');
  assert.match(select, /title="Millimeters"/);

  // Menu rows share one leading slot (check mark or icon), so every label starts on one line.
  const menu = renderToStaticMarkup(h(MenuList, { items: [{ id: 'a', label: 'A', checked: true }, { id: 'b', label: 'B', icon: 'download' }, { id: 'c', label: 'C' }] }));
  assert.equal(menu.match(/oo-ui-menu-lead/g).length, 3);
  assert.equal(menu.match(/oo-ui-menu-label/g).length, 3);
  assert.doesNotMatch(menu, /<\/span><span class="oo-ui-icon/, 'no second icon slot after the lead');
  void Menu;

  assert.match(renderToStaticMarkup(h(Button, { variant: 'primary', busy: true }, 'Save')), /disabled="".*aria-busy="true"|aria-busy="true".*disabled=""/);
  assert.match(renderToStaticMarkup(h(Button, { variant: 'nonsense' }, 'x')), /is-secondary/);
});

test('the blocks never fall back to the browser look: no monospace, no native appearance, grids declare display', () => {
  const css = readFileSync(path.join(ui, 'ui.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /monospace|font-family:\s*var\(--font-mono/);
  assert.match(css, /\.oo-ui-input-native \{[^}]*appearance: none !important/);
  assert.match(css, /--pdf-ui-control-h: 32px/);
  assert.match(css, /@media \(pointer: coarse\) \{\s*:root \{\s*--pdf-ui-control-h: 44px/);
  const build = readFileSync(path.join(editor, 'build.mjs'), 'utf8');
  assert.match(build, /'src\/pdf-tools-theme\.css', 'src\/pdf-editor\/ui\/ui\.css'/, 'the build ships the blocks\' CSS after the theme');
});

test('a toggle group adds and removes one choice and keeps the option order; a slider value is clamped to range and step', () => {
  assert.deepEqual(toggleInSet([], 'italic', ['bold', 'italic', 'underline']), ['italic']);
  assert.deepEqual(toggleInSet(['underline'], 'bold', ['bold', 'italic', 'underline']), ['bold', 'underline']);
  assert.deepEqual(toggleInSet(['bold', 'italic'], 'bold', ['bold', 'italic', 'underline']), ['italic']);
  assert.deepEqual(toggleInSet(undefined, 'bold'), ['bold']);
  assert.equal(clampToStep(130, { min: 0, max: 100, step: 1 }), 100);
  assert.equal(clampToStep(-4, { min: 0, max: 100, step: 5 }), 0);
  assert.equal(clampToStep(1.37, { min: 0.25, max: 8, step: 0.25 }), 1.25);
  assert.equal(clampToStep(Number.NaN, { min: 10, max: 20, step: 1 }), 10);
});

test('the new blocks render with their states: prefix, step, dismiss, open, panel foot, section, object header, skeleton', async () => {
  const { h, renderToStaticMarkup, NumberField, ToolOptionsStatus, Button, PopoverPanelSurface, PanelSection, ObjectHeader, Skeleton,
    ToggleGroup, Slider } = await blocks;
  const html = node => renderToStaticMarkup(node);
  assert.match(html(h(NumberField, { label: 'X', labelPosition: 'hidden', prefix: 'X', value: 12, onCommit() {} })), /oo-ui-input-prefix[^>]*>X</u);
  const chip = html(h(ToolOptionsStatus, { tone: 'info', step: 2, onDismiss() {}, dismissLabel: 'Cancel calibration' }, 'Measured 24.8 m'));
  assert.match(chip, /oo-ui-status-step[^>]*>2</u);
  assert.match(chip, /aria-label="Cancel calibration"/u);
  assert.match(html(h(Button, { open: true }, '1 : 500')), /is-open[^>]*aria-expanded="true"|aria-expanded="true"[^>]*is-open/u);
  assert.doesNotMatch(html(h(Button, {}, 'Plain')), /aria-expanded/u);
  const panel = html(h(PopoverPanelSurface, { title: 'Calibrate', onClose() {}, footer: h(Button, {}, 'Apply') }, 'Body'));
  assert.match(panel, /oo-ui-popover-head[\s\S]*oo-ui-popover-body[\s\S]*oo-ui-popover-foot/u);
  assert.match(html(h(PanelSection, { title: 'Position', collapsible: true, defaultOpen: false }, 'Hidden')), /aria-expanded="false"/u);
  assert.doesNotMatch(html(h(PanelSection, { title: 'Position', collapsible: true, defaultOpen: false }, 'Hidden')), /Hidden/u);
  assert.match(html(h(ObjectHeader, { icon: 'type', title: 'Text box', subtitle: 'Page 2' })), /oo-ui-object-title[^>]*>Text box</u);
  assert.match(html(h(Skeleton, { shape: 'circle' })), /is-circle/u);
  assert.match(html(h(ToggleGroup, { label: 'Style', value: ['bold'], options: [{ value: 'bold', label: 'Bold', iconOnly: true, icon: 'bold' }] })), /aria-pressed="true"/u);
  assert.match(html(h(Slider, { label: 'Opacity', value: 50, unit: '%' })), /oo-ui-slider-value[^>]*>50 %</u);
});

test('Input and TextArea keep their name, tag, unit and error on the field; a mixed style and a section summary render (PDF-A18)', async () => {
  const { h, renderToStaticMarkup, Input, TextArea, ToggleGroup, PanelSection } = await blocks;
  const html = node => renderToStaticMarkup(node);
  const field = html(h(Input, { label: 'Width', prefix: 'W', unit: 'pt', numeric: true, value: '12', onChange() {}, error: 'Enter a number of at least 1.' }));
  assert.match(field, /aria-label="Width"/u);
  assert.match(field, /oo-ui-input-prefix[^>]*>W</u);
  assert.match(field, /oo-ui-input-unit[^>]*>pt</u);
  assert.match(field, /aria-invalid="true"/u);
  assert.match(field, /oo-ui-field-error" role="alert">Enter a number of at least 1\./u);
  assert.match(html(h(Input, { label: 'Name', value: 'a', onChange() {} })), /type="text"/u);
  assert.doesNotMatch(html(h(Input, { label: 'Name', value: 'a', onChange() {} })), /aria-invalid/u);
  const area = html(h(TextArea, { label: 'Text', rows: 3, value: 'x', onChange() {}, disabled: true }));
  assert.match(area, /aria-label="Text"/u);
  assert.match(area, /disabled/u);
  const group = html(h(ToggleGroup, { label: 'Style', value: [], options: [{ value: 'bold', label: 'Bold', icon: 'bold', iconOnly: true, mixed: true, title: 'Needs the bold face' }] }));
  assert.match(group, /aria-pressed="mixed"/u);
  assert.match(group, /title="Needs the bold face"/u);
  const folded = html(h(PanelSection, { title: 'Font', summary: 'Arial · 16 pt', collapsible: true, defaultOpen: false }, 'Body'));
  assert.match(folded, /oo-ui-section-summary[^>]*>Arial · 16 pt</u);
  assert.match(folded, /aria-label="Font"/u);
  assert.doesNotMatch(html(h(PanelSection, { title: 'Font', summary: 'Arial · 16 pt', collapsible: true }, 'Body')), /oo-ui-section-summary/u);
});

test('number fields step like every text program: Shift ×10, Alt ×0.1, a sum in the field (PDF-F25)', () => {
  assert.equal(stepNumber(12, 1), 13);
  assert.equal(stepNumber(12, -1, { big: true }), 2);
  assert.equal(stepNumber(12, 1, { fine: true }), 12.1);
  assert.equal(stepNumber(0.25, 1, { step: 0.25, fine: true }), 0.275);
  assert.equal(stepNumber(12.5, 1), 13.5, 'a fractional value keeps its fraction');
  assert.equal(stepNumber(1, -1, { min: 0.5 }), 0.5, 'the range holds');
  assert.equal(stepNumber(Number.NaN, 1, { min: 3 }), 3);
  assert.equal(evaluateNumberInput('12+2'), 14);
  assert.equal(evaluateNumberInput('(10+5)*2'), 30);
  assert.ok(Number.isNaN(evaluateNumberInput('2**3')));
  assert.ok(Number.isNaN(evaluateNumberInput('alert(1)')));
  assert.deepEqual(readNumberDraft('12+2', { min: 0, max: 100 }), { value: 14 });
  assert.deepEqual(readNumberDraft('10*2'), { value: 20 });
  assert.match(readNumberDraft('12+', { min: 0 }).error, /Enter a number/);
});

test('a field that keeps its value as text steps the text and keeps its decimal separator', () => {
  assert.equal(stepNumberText('12', 1), '13');
  assert.equal(stepNumberText('1,5', 1), '2,5');
  assert.equal(stepNumberText('', 1, { fallback: 10 }), '11');
  assert.equal(stepNumberText('', -1, { min: 1, fallback: 1, integer: true }), '1');
  assert.equal(stepNumberText('3', 1, { fine: true, integer: true }), '4', 'an integer field has no tenths');
  assert.equal(stepNumberText('10', 1, { max: 10 }), '10');
});

test('the font size list is the one of Word and Google Docs; Ctrl+Shift+> and < walk it (PDF-F25)', () => {
  assert.deepEqual([...FONT_SIZE_PRESETS], [6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 60, 72]);
  assert.equal(stepPreset(11, 1), 12);
  assert.equal(stepPreset(12, 1), 14);
  assert.equal(stepPreset(12.5, 1), 14, 'between two sizes: the next one of the list');
  assert.equal(stepPreset(12.5, -1), 12);
  assert.equal(stepPreset(6, -1), 5, 'below the list: one point (at least)');
  assert.equal(stepPreset(72, 1), 79, 'above the list: ten percent');
  const key = (init) => ({ ctrlKey: true, shiftKey: true, altKey: false, ...init });
  assert.equal(fontSizeShortcutDirection(key({ key: '>' })), 1);
  assert.equal(fontSizeShortcutDirection(key({ key: '<' })), -1);
  assert.equal(fontSizeShortcutDirection(key({ key: '>', ctrlKey: false, metaKey: true })), 1, 'Cmd on a Mac');
  assert.equal(fontSizeShortcutDirection(key({ key: '>', ctrlKey: false })), 0, 'a plain > is typing');
  assert.equal(fontSizeShortcutDirection(key({ key: ']' })), 0, 'Ctrl+] stays "bring forward"');
});

test('every numeric Input needs onStep: no number field without arrows', () => {
  const source = readFileSync(path.join(ui, 'fields.jsx'), 'utf8');
  assert.match(source, /numeric && typeof onStep !== 'function'\) reportContract\('Input'/);
  assert.match(source, /<NumberStepper label=\{label\} onStep=\{stepBy\}/, 'NumberField draws the arrows');
  assert.match(source, /numeric && onStep && <NumberStepper/, 'Input draws the arrows');
});

test('fix farbzug: a drag in a colour picker hands one value, its last, at the change event or after the quiet time', () => {
  // A fake clock: timers run when `advance` passes their time.
  let now = 0;
  let timers = [];
  const setTimer = (fn, ms) => { const id = { fn, at: now + ms }; timers.push(id); return id; };
  const clearTimer = id => { timers = timers.filter(each => each !== id); };
  const advance = ms => {
    now += ms;
    for (const due of timers.filter(each => each.at <= now)) { clearTimer(due); due.fn(); }
  };
  const chosen = [];
  const gather = createLiveValueGather({ commit: value => chosen.push(value), setTimer, clearTimer });
  // A slow drag: an input event every 80 ms (the picker sends one per colour), then the change event.
  for (let i = 0; i < 15; i += 1) { gather.input(`#0000${String(i).padStart(2, '0')}`); advance(80); }
  assert.deepEqual(chosen, [], 'nothing is handed while the picker moves');
  assert.equal(gather.pending(), '#000014');
  assert.equal(gather.release(), true);
  assert.deepEqual(chosen, ['#000014']);
  assert.equal(gather.release(), false, 'a second change event hands nothing');
  // No change event: the quiet time hands the last value once; a later drag is a second value.
  gather.input('#aa0000'); advance(80); gather.input('#bb0000');
  advance(LIVE_VALUE_QUIET_MS - 1);
  assert.deepEqual(chosen, ['#000014']);
  advance(1);
  assert.deepEqual(chosen, ['#000014', '#bb0000']);
  assert.equal(gather.release(), false, 'the change event after the quiet time hands nothing again');
  gather.input('#cc0000'); gather.cancel(); advance(LIVE_VALUE_QUIET_MS * 2);
  assert.deepEqual(chosen, ['#000014', '#bb0000'], 'a cancelled value is not handed');
  assert.equal(gather.pending(), undefined);
});
