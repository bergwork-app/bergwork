// The UI lock (scripts/check-ui-controls.mjs, `npm run check:ui`, pre-push): raw form controls outside
// pdf-editor/ui/, classes no CSS defines, grid properties without display: grid, block contracts at call sites, and a
// legacy list that may only shrink.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  classTokens, collectFindings, compareWithLegacy, contractProblems, countRawControls, gridWithoutDisplay, LEGACY_FILE, mergeMarkerLines,
  parseCss, selectorClasses, shrunkLegacy, usedClasses,
} from '../../../../../scripts/check-ui-controls.mjs';

const findings = collectFindings();

test('raw form controls are counted per tag; comments do not count', () => {
  const source = `
    // <button> in a line comment
    /* <input> in a block comment */
    const a = <div>{/* <select> in a JSX comment */}<button type="button">A</button><input value={x} /></div>;
    const b = <><select><option /></select><textarea /><button\n onClick={f}>B</button></>;
    const c = <Button>not raw</Button>;`;
  assert.deepEqual(countRawControls(source), { button: 2, input: 1, select: 1, textarea: 1 });
});

test('static classes come from className strings, braces, templates and cx()/clsx(); dynamic parts are skipped', () => {
  const source = `
    <button className="oo-pdf-primary-button">x</button>
    <div className={'oo-pdf-a oo-pdf-b'} />
    <div className={\`oo-pdf-c \${on ? 'is-on oo-pdf-d' : ''} oo-pdf-tool-\${kind}\`} />
    <div className={cx('oo-ui-e', open && 'oo-pdf-f')} />`;
  assert.deepEqual(usedClasses(source).map(entry => entry.name), ['oo-pdf-primary-button', 'oo-pdf-a', 'oo-pdf-b', 'oo-pdf-c', 'oo-pdf-d', 'oo-ui-e', 'oo-pdf-f']);
  assert.deepEqual(classTokens("`a-${on ? 'x' : ''}c d`"), ['x', 'd']);
  const defined = selectorClasses(parseCss('.oo-pdf-a, .x:is(.oo-pdf-b) > .oo-pdf-c[data-x=".oo-pdf-z"] { color: red }'));
  assert.ok(defined.has('oo-pdf-a') && defined.has('oo-pdf-b') && defined.has('oo-pdf-c'));
  assert.ok(!defined.has('oo-pdf-z'), 'attribute values are not selectors');
});

test('grid properties without display: grid are found, also in media queries; a general grid rule covers modifiers', () => {
  // The Guides & rulers panel rule as it was on main (PDF-F13): the checkboxes sat on their labels.
  const before = parseCss(`
    .oo-pdf-placement-panel { display: grid; gap: 10px; }
    .oo-pdf-placement-panel > label:not(.oo-pdf-placement-unit) {
      grid-template-columns: auto 1fr;
      align-items: center;
    }
    @media (max-width: 760px) { .oo-pdf-list .row { grid-template-rows: auto; } }
    .oo-pdf-shell { display: grid; grid-template-rows: 48px 1fr; }
    .oo-pdf-shell.is-wide { grid-template-rows: 40px 1fr; }
    .oo-pdf-card { grid-template-columns: 1fr; }
    .oo-pdf-card { display: inline-grid; }
    @keyframes spin { to { transform: rotate(1turn); } }`);
  assert.deepEqual(gridWithoutDisplay([{ file: 'theme.css', rules: before }]).map(entry => [entry.selector, entry.line]), [
    ['.oo-pdf-placement-panel > label:not(.oo-pdf-placement-unit)', 3],
    ['.oo-pdf-list .row', 7],
  ]);
});

test('block contracts are checked where the block from ui/ is used, not for old components of the same name', () => {
  const uses = `import { IconButton, ToggleButton, ToolOptionsBar, ProgressBanner } from '../ui/index.js';
    <ToolOptionsBar label="Distance">x</ToolOptionsBar>
    <ToolOptionsBar label="Area" onClose={close} />
    <ToolOptionsBar {...props} />
    <ProgressBanner label="Opening" value={0.5} />
    <ProgressBanner label="Opening" controller={job} />
    <IconButton icon="x" onClick={f} />
    <ToggleButton pressed={on} onPressedChange={setOn} sticky label="Pan" />
    <ToggleButton pressed={on} onPressedChange={setOn} sticky="Pan stays until another tool is chosen" label="Pan" />`;
  assert.deepEqual(contractProblems(uses).map(problem => problem.line), [2, 5, 7, 8]);
  assert.match(contractProblems(uses)[0].message, /<ToolOptionsBar> needs onClose/);
  // pdf-tools-shell.jsx has its own (old) function ToolOptionsBar; it is not the block.
  assert.deepEqual(contractProblems('function ToolOptionsBar() {}\n<ToolOptionsBar tool={tool} />'), []);
});

test('merge conflict markers in CSS are found at a line start only', () => {
  assert.deepEqual(mergeMarkerLines('.a { x: 1; }\n=======\n.b { y: 2; }\n<<<<<<< HEAD\n>>>>>>> main\n  =======\n/* ======== */\n'), [2, 4, 5]);
});

test('the legacy list may only shrink: new findings fail, fixed ones ask to shrink the list', () => {
  const now = { rawControls: { 'a.jsx': { button: 3 } }, missingClasses: { 'a.jsx': new Map([['oo-pdf-x', [4]]]) },
    gridWithoutDisplay: {}, contracts: [] };
  const legacy = { rawControls: { 'a.jsx': { button: 2 }, 'b.jsx': { input: 1 } }, missingClasses: { 'a.jsx': ['oo-pdf-old'] }, gridWithoutDisplay: { 't.css': ['.x'] } };
  const { errors, shrink } = compareWithLegacy(now, legacy);
  assert.deepEqual(errors, ['a.jsx: 3 raw <button> (listed 2). Use the building blocks in src/pdf-editor/ui/.',
    'a.jsx:4: class "oo-pdf-x" is used but no CSS selector of the editor defines it.']);
  assert.deepEqual(shrink, ['b.jsx: 0 raw <input>, listed 1.', 'a.jsx: class "oo-pdf-old" is fixed.', 't.css: selector ".x" is fixed.']);
  const smaller = shrunkLegacy(now, legacy);
  assert.deepEqual(smaller.rawControls, { 'a.jsx': { button: 2 } }, 'shrinking never raises a count');
  assert.deepEqual([smaller.missingClasses, smaller.gridWithoutDisplay], [{}, {}]);
});

test('today\'s editor: the known cases are found and the committed list matches exactly', async () => {
  const current = await findings;
  // The unstyled button of the calibration dialog (PDF-F12) is gone with the measure bar's move onto the blocks, the comment list's since 2026-12-26.
  for (const file of ['measure-layer', 'comment-list']) {
    assert.equal(current.missingClasses[`src/pdf-editor/interaction/${file}.jsx`]?.has('oo-pdf-primary-button') ?? false, false, file);
  }
  // The Guides & rulers panel is on the blocks now (PDF-F13); the old .oo-pdf-check rule still relies on its parent.
  assert.deepEqual([...(current.gridWithoutDisplay['src/pdf-tools-theme.css']?.keys() || [])], ['.oo-pdf-check']);
  assert.equal(current.rawControls['src/pdf-editor/interaction/placement-guides.jsx']?.select, undefined);
  assert.equal(Object.keys(current.rawControls).some(file => file.startsWith('src/pdf-editor/ui/')), false, 'ui/ itself may use raw controls');
  assert.deepEqual(current.contracts, []);
  const legacy = JSON.parse(readFileSync(LEGACY_FILE, 'utf8'));
  assert.deepEqual(compareWithLegacy(current, legacy), { errors: [], shrink: [] });
});

test('a number typed into a raw <input> is found: type="number", inputMode decimal or numeric; an exemption needs a reason (PDF-F25)', () => {
  const problems = source => contractProblems(source).map(problem => problem.message);
  assert.equal(problems('<input type="number" min="1" />').length, 1);
  assert.equal(problems('<input inputMode="decimal" value={a} />').length, 1);
  assert.equal(problems('<input inputmode="numeric" />').length, 1, 'either spelling');
  assert.equal(problems("<input inputMode='numeric' value={a} />").length, 1);
  assert.equal(problems('<input type="text" inputMode="numeric" data-ui-exempt="page number: has its own buttons" />').length, 0);
  assert.equal(problems('<input type="text" value={a} />').length, 0);
  assert.equal(contractProblems('<input type="number" />', { inUi: true }).length, 0, 'the blocks may use a native input');
});

test('the editor has no raw number input left outside the blocks', async () => {
  const { contracts } = await findings;
  assert.deepEqual(contracts.filter(problem => /for a number/u.test(problem.message)), []);
});
