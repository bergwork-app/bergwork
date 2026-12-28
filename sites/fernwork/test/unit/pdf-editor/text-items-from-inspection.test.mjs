// U1b: the page's clickable texts from the PDFium inspection's line list
// (packages/pdf-editor/src/pdf-editor/model/text-items-from-inspection.js), behind `textSource=pdfium`.
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { rangeOnSpacedText,
  lineCharacterStyles, lineSpacingAround, rememberPageLines, textItemsFromInspection,
  textLineIdentityProblem,
  textLinesAfterObjectChange,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-items-from-inspection.js';

const PAGE = { id: 'page-a', rotation: 0, width: 600, height: 800 };
const INSPECTION_BOX = { left: 0, bottom: 0, right: 600, top: 800 };

// Stand-ins for the shell's closestFontKey / fontTraits (the module only passes their answers on).
const helpers = {
  closestFontKey: style => (style.fontFamily === 'serif' ? (style.bold ? 'timesBold' : 'times') : style.bold ? 'helveticaBold' : 'helvetica'),
  fontTraits: style => ({ fontWeight: style.bold ? '700' : '400', fontStyle: style.italic ? 'italic' : 'normal' }),
  fontFamilyForKey: key => `family:${key}`,
};

function line(stableId, text, { left = 72, bottom = 700, width = 100, size = 12, members = null, status = 'bound',
  angle = 0, font = { name: 'ABCDEF+LiberationSans', family: 'Liberation Sans', bold: false, italic: false, serif: false } } = {}) {
  const top = bottom + size;
  return {
    kind: 'text',
    stableId,
    carrierObjectId: `p0:o${stableId?.length || 0}`,
    bindingStatus: status,
    members: members || [{ stableId, locator: { objectId: 'p0:o1', objectIndex: 1 } }],
    text,
    pageQuad: [
      { x: left, y: bottom }, { x: left + width, y: bottom }, { x: left + width, y: top }, { x: left, y: top },
    ],
    pageBounds: { left, bottom, right: left + width, top },
    baseline: { x: left, y: bottom + size * 0.2 },
    angle,
    fontSize: size,
    font,
    renderMode: 0,
  };
}

test('a sub-point line keeps its real size (no 1 pt floor): font size, frame height and box stay below one point', () => {
  const [item] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX,
    textLines: [line('pdf-object-tiny', 'PRECISION TEXT', { width: 4, size: 0.5 })] }, { helpers });
  assert.equal(item.fontSize, 0.5);
  assert.equal(item.primitives.fontSize, 0.5);
  assert.ok(item.blockSize > 0 && item.blockSize < 0.75, `blockSize ${item.blockSize}`);
  assert.ok(item.h > 0 && item.h < 0.75, `h ${item.h}`);
  assert.ok(item.sourceH > 0 && item.sourceH < 0.75, `sourceH ${item.sourceH}`);
});

test('a degenerate line (no size, zero-height quad) still gets a 1 pt box to hit', () => {
  const flat = line('pdf-object-flat', 'x', { width: 0, size: 0 });
  flat.fontSize = null;
  flat.baseline = null;
  const [item] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [flat] }, { helpers });
  assert.equal(item.fontSize, 1);
  assert.equal(item.w, 1);
  assert.equal(item.h, 1);
});

test('how far the lines around a line stand apart: below first, else above, only its own column and size', () => {
  const spacings = lines => { rememberPageLines(PAGE.id, lines); return Object.fromEntries(lines.map(item => [item.text, lineSpacingAround(PAGE.id, item.stableId)])); };
  assert.deepEqual(spacings([line('a', 'first', { bottom: 700 }), line('b', 'second', { bottom: 682 }), line('c', 'last', { bottom: 661 }),
    line('d', 'column', { left: 300, bottom: 690 }), line('e', 'heading', { bottom: 720, size: 24 })]),
  { first: 1.5, second: 1.75, last: 1.75, column: undefined, heading: undefined });
  assert.equal(lineSpacingAround('another page', 'a'), undefined);
});

test('the bold words of a line on a text that is newer than the list: typed letters go with the letter before them', () => {
  const at = (text, styles, now) => { rememberPageLines(PAGE.id, [{ ...line('a', text), characterStyles: styles }]); return lineCharacterStyles(PAGE.id, 'a', now).map(({ start, end }) => now.slice(start, end)); };
  const whole = [{ start: 0, end: 7, bold: true, italic: false }];
  assert.deepEqual(at('Hinweis', whole, 'Hinweis QQ'), ['Hinweis QQ']);
  assert.deepEqual(at('Hinweis', whole, 'XHinweis'), ['XHinweis']);
  assert.deepEqual(at('Hinweis', whole, 'Hinweis'), ['Hinweis']);
  const middle = [{ start: 4, end: 8, bold: true, italic: false }];
  assert.deepEqual(at('Der gute Rat', middle, 'Der gutes Rat'), ['gutes']);
  assert.deepEqual(at('Der gute Rat', middle, 'Derb gute Rat'), ['gute']);
  assert.deepEqual(at('Der gute Rat', middle, 'Der gute Rats'), ['gute']);
  assert.deepEqual(at('Der gute Rat', middle, 'Der gu Rat'), ['gu']);
  assert.deepEqual(at('Der gute Rat', middle, 'Der  Rat'), []);
});

test('a line list brought up to date after typing moves the places of its bold words along', () => {
  const [typed] = textLinesAfterObjectChange([{ ...line('a', 'Hinweis'), characterStyles: [{ start: 0, end: 7, bold: true, italic: false }] }], 'a',
    { stableId: 'a', text: 'Hinweis' }, { stableId: 'a', text: 'Hinweis QQ' });
  assert.equal(typed.text, 'Hinweis QQ');
  assert.deepEqual(typed.characterStyles, [{ start: 0, end: 10, bold: true, italic: false }]);
});

test('a moved or removed neighbour leaves the item of a line alone, so the line is not drawn anew', () => {
  const cache = new WeakMap(); const [a, b] = [line('a', 'first', { bottom: 700 }), line('b', 'second', { bottom: 682 })];
  const first = lines => textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: lines }, { helpers, itemCache: cache })[0];
  const together = first([a, b]);
  assert.equal(first([a, line('b', 'second', { bottom: 640 })]), together);
  assert.equal(first([a]), together);
});

test('no line list (hit inspection, progressive batch): null, the page keeps its PDF.js rows', () => {
  assert.equal(textItemsFromInspection(PAGE, { objects: [] }), null);
  assert.equal(textItemsFromInspection(PAGE, null), null);
});

test('each line becomes one item keyed native:<stableId> with the line geometry in the shell\'s source space', () => {
  const items = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [line('pdf-object-1', 'Hallo Welt')] },
    { helpers });
  assert.equal(items.length, 1);
  const [item] = items;
  assert.equal(item.id, 'native:pdf-object-1');
  assert.equal(`${PAGE.id}:txt:${item.id}`, 'page-a:txt:native:pdf-object-1');
  assert.equal(item.stableId, 'pdf-object-1');
  assert.equal(item.liveStableId, 'pdf-object-1');
  assert.equal(item.nativeLayerTarget, true);
  assert.equal(item.textSource, 'pdfium');
  assert.equal(item.str, 'Hallo Welt');
  assert.equal(item.textLineMemberStableIds, null);
  // Top-left source space; the box is PDF.js's run box: from the baseline origin, 0.74 · size above, 0.16 below.
  const near = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} ≈ ${expected}`);
  assert.equal(item.sourceBaselineY, 800 - 702.4);
  near(item.sourceX, 72); near(item.sourceY, 97.6 - 8.88); near(item.sourceW, 100); near(item.sourceH, 10.8);
  near(item.x, 72); near(item.y, 88.72); near(item.w, 100); near(item.h, 10.8);
  near(item.inlineSize, 100); near(item.blockSize, 10.8);
  assert.equal(item.angle, 0);
  assert.equal(item.fontSize, 12);
  assert.equal(item.fontKey, 'helvetica');
  assert.equal(item.fontFamily, 'family:helvetica');
  assert.equal(item.sourceFontName, 'ABCDEF+LiberationSans');
});

test('upright source lines keep the ink outline separate from their baseline box', () => {
  const source = line('ink', 'Lowercase');
  source.baseline.x -= 2;
  const [upright] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [source] }, { helpers });
  assert.equal(upright.lineGlyphBox, undefined, 'source ink must not replace the drag rectangle');
  const ink = upright.sourceInkBox;
  assert.ok(ink);
  assert.equal(ink.forW, upright.w);
  assert.equal(ink.forH, upright.h);
  assert.equal(upright.x, 70);
  assert.equal(upright.x + ink.x, 72);
  assert.equal(upright.y + ink.y, 88);
  assert.equal(ink.w, 100);
  assert.equal(ink.h, 12);
  const [turned] = textItemsFromInspection({ ...PAGE, rotation: 90 }, {
    pageBox: INSPECTION_BOX, textLines: [source],
  }, { helpers });
  assert.equal(turned.sourceInkBox, undefined);
});

test('the colour is the carrier object\'s fill', () => {
  const [item] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [line('c', 'blau')],
    objects: [{ stableId: 'c', typeName: 'text', fillColor: { r: 31, g: 95, b: 191, a: 255 } }] },
  { helpers: { ...helpers, pdfiumColorToHex: color => `#${[color.r, color.g, color.b].map(v => v.toString(16).padStart(2, '0')).join('')}` } });
  assert.equal(item.color, '#1f5fbf');
});

test('font fields come from descriptor.font through the shell helpers (serif, bold, italic)', () => {
  const [item] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [line('s', 'Kopf', {
    font: { name: 'LiberationSerif-BoldItalic', family: 'Liberation Serif', bold: true, italic: true, serif: true },
  })] }, { helpers });
  assert.equal(item.fontKey, 'timesBold');
  assert.equal(item.fontWeight, '700');
  assert.equal(item.fontStyle, 'italic');
});

test('a line of several objects carries the member ids for the worker group (no text search)', () => {
  const members = [
    { stableId: 'carrier', locator: { objectId: 'p0:o4', objectIndex: 4 } },
    { stableId: 'second', locator: { objectId: 'p0:o5', objectIndex: 5 } },
  ];
  const [item] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [line('carrier', 'Seite 1', { members })] },
    { helpers });
  assert.deepEqual(item.textLineMemberStableIds, ['carrier', 'second']);
  assert.equal(item.logicalObjectCount, 2);
  assert.equal(item.objectIndex, 4);
});

test('an uncertain line stays visible but locked with a reason, and names no live object', () => {
  const items = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [
    line(null, 'Zwilling', { status: 'ambiguous', members: [{ stableId: null, locator: { objectId: 'p0:o2' } }] }),
    line('ok', 'Teil', { members: [
      { stableId: 'ok', locator: { objectId: 'p0:o3' } }, { stableId: null, locator: { objectId: 'p0:o9' } },
    ] }),
    line('twin', 'Doppel', { status: 'ambiguous' }),
  ] }, { helpers });
  assert.equal(items.length, 3);
  for (const item of items) {
    assert.equal(item.identityLocked, true);
    assert.equal(item.liveStableId, null);
    assert.equal(item.nativeLayerTarget, false);
    assert.equal(item.textLineMemberStableIds, null);
    assert.match(item.identityLockedReason, /locked|cannot be edited/u);
  }
  assert.ok(items[0].id.startsWith('native:unbound:'));
  assert.equal(new Set(items.map(item => item.id)).size, 3);
});

test('frames and objects owned elsewhere (annotations, duplicates) are left to the shell', () => {
  const items = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [
    { ...line('frame', 'Rahmen'), kind: 'frame' },
    line('annotation', 'Notiz'),
    line('plain', 'Text'),
  ] }, { helpers, excludedStableIds: new Set(['annotation']) });
  assert.deepEqual(items.map(item => item.stableId), ['plain']);
});

test('U1d4: an old key (pdf.js index) is not read: the object gets its own key, the old entry is not taken over', () => {
  const textEdits = {
    'page-a:txt:12': { pageId: 'page-a', liveStableId: 'pdf-object-1', x: 80, currentText: 'Hallo Welt' },
  };
  const items = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [
    line('pdf-object-1', 'Hallo Welt'), line('fresh', 'Neu', { bottom: 600 }),
  ] }, { helpers, textEdits });
  assert.deepEqual(items.map(item => `${PAGE.id}:txt:${item.id}`), ['page-a:txt:native:pdf-object-1', 'page-a:txt:native:fresh']);
});

test('slanted line: angle from PDFium (counter-clockwise) becomes the shell\'s clockwise source angle', () => {
  const [item] = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [line('s', 'schräg', { angle: 30 })] },
    { helpers });
  assert.ok(Math.abs(item.sourceAngle + Math.PI / 6) < 1e-9);
  assert.ok(Math.abs(item.angle + Math.PI / 6) < 1e-9);
});

test('a rotated page adds its rotation to the display angle and uses the shell\'s display rect', () => {
  const rotated = { ...PAGE, rotation: 90 };
  const [item] = textItemsFromInspection(rotated, { pageBox: INSPECTION_BOX, textLines: [line('r', 'quer')] }, {
    helpers: { ...helpers, displayRectForSourceRect: rect => ({ x: 800 - rect.y - rect.h, y: rect.x, w: rect.h, h: rect.w }) },
  });
  assert.ok(Math.abs(item.angle - Math.PI / 2) < 1e-9);
  assert.equal(item.sourceAngle, 0);
  assert.deepEqual([item.x, item.y, item.w, item.h].map(value => Math.round(value * 1000) / 1000), [700.48, 72, 10.8, 100]);
});

test('identity problems', () => {
  assert.equal(textLineIdentityProblem(line('a', 'x')), null);
  assert.ok(textLineIdentityProblem({ ...line('a', 'x'), stableId: null }));
  assert.ok(textLineIdentityProblem({ ...line('a', 'x'), bindingStatus: 'ambiguous' }));
});

// U1c part 2: a label over two table cells (one object or several, one line) is clicked on its ink, not on the run
// between: the worker's ink spans become pieces of the item's box.
test('a line with the worker\'s ink spans carries its ink pieces; without spans none', () => {
  const apart = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX,
    textLines: [{ ...line('a', 'CAD plan 1:250', { width: 258 }), inkSpans: [{ left: 72, right: 122 }, { left: 300, right: 330 }] }] },
  { helpers })[0];
  assert.equal(apart.inkPieces.length, 2);
  const [first, second] = apart.inkPieces;
  assert.ok(first.x <= 0.01 && first.x + first.w >= 50 && first.x + first.w < 60, JSON.stringify(first));
  assert.ok(second.x < 228 && second.x > 220 && second.x + second.w >= 258 - 0.01, JSON.stringify(second));
  const whole = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX, textLines: [line('a', 'Seite 1', { width: 64 })] },
    { helpers })[0];
  assert.equal(whole.inkPieces, undefined);
  const turned = textItemsFromInspection(PAGE, { pageBox: INSPECTION_BOX,
    textLines: [{ ...line('a', 'Schraege', { angle: 30 }), inkSpans: [{ left: 72, right: 90 }, { left: 140, right: 170 }] }] },
  { helpers })[0];
  assert.equal(turned.inkPieces, undefined, 'a turned line keeps its box');
});

// U1c part 2: the line list follows a commit at once (inspectionAfterCommittedEffects), not only after the next
// whole-page inspection.
test('the line list after a commit: moved, retyped, member deleted, line gone; untouched lines stay the same objects', () => {
  const matrix = (e, f, a = 1) => ({ a, b: 0, c: 0, d: a, e, f });
  const two = line('a', 'Seite 1', { members: [{ stableId: 'a' }, { stableId: 'b' }] });
  const other = line('c', 'Andere Zeile', { bottom: 600 });
  const lines = [two, other];
  const moved = textLinesAfterObjectChange(lines, 'a', { pageMatrix: matrix(72, 702) }, { pageMatrix: matrix(102, 682) });
  assert.equal(moved[1], other);
  assert.deepEqual(moved[0].pageQuad[0], { x: 102, y: 680 });
  assert.deepEqual(moved[0].baseline, { x: 102, y: 682.4 });
  assert.equal(moved[0].pageBounds.left, 102);
  assert.equal(moved[0].text, 'Seite 1', 'a line of two objects keeps its text');
  const spanned = textLinesAfterObjectChange([{ ...other, inkSpans: [{ left: 72, right: 90 }, { left: 140, right: 170 }] }], 'c',
    { pageMatrix: matrix(72, 602) }, { pageMatrix: matrix(82, 602) });
  assert.deepEqual(spanned[0].inkSpans, [{ left: 82, right: 100 }, { left: 150, right: 180 }], 'the ink spans move along');
  const retyped = textLinesAfterObjectChange(lines, 'c', { pageMatrix: matrix(72, 602), text: 'Andere Zeile' },
    { pageMatrix: matrix(72, 602), text: 'Andere Zeile neu' });
  assert.equal(retyped[1].text, 'Andere Zeile neu');
  assert.deepEqual(retyped[1].pageQuad, other.pageQuad);
  const scaled = textLinesAfterObjectChange(lines, 'c', { pageMatrix: matrix(72, 602) },
    { pageMatrix: matrix(72, 602, 2), pageQuad: [{ x: 72, y: 600 }, { x: 272, y: 600 }, { x: 272, y: 624 }, { x: 72, y: 624 }] });
  assert.equal(scaled[1].pageQuad[1].x, 272);
  const memberGone = textLinesAfterObjectChange(lines, 'a', { pageMatrix: matrix(72, 702) }, null);
  assert.deepEqual(memberGone[0].members, [{ stableId: 'b' }]);
  assert.equal(memberGone[0].stableId, 'b');
  const lineGone = textLinesAfterObjectChange(lines, 'c', { pageMatrix: matrix(72, 602) }, null);
  assert.deepEqual(lineGone, [two]);
  assert.equal(textLinesAfterObjectChange(lines, 'zz', null, null), lines, 'nothing changed: the same list');
});

test('bold given to letters of a line is known with the commit, before the page is read again', () => {
  const matrix = (e, f) => ({ a: 1, b: 0, c: 0, d: 1, e, f });
  const words = { ...line('a', 'Ort und Zeit'), font: { bold: false, italic: false } };
  const styled = (from, style) => textLinesAfterObjectChange([from], 'a', { pageMatrix: matrix(72, 702) }, { pageMatrix: matrix(72, 702) }, null, style)[0];
  const bold = styled(words, { start: 0, end: 12, bold: true });
  assert.deepEqual(bold.characterStyles, [{ start: 0, end: 12, bold: true, italic: false }]);
  const word = styled(bold, { start: 4, end: 7, italic: true });
  assert.deepEqual(word.characterStyles, [{ start: 0, end: 4, bold: true, italic: false }, { start: 4, end: 7, bold: true, italic: true }, { start: 7, end: 12, bold: true, italic: false }]);
  assert.deepEqual(styled(bold, { start: 0, end: 12, bold: false }).characterStyles, [], 'off again');
  const own = styled({ ...words, font: { bold: true, italic: false } }, { start: 0, end: 3, bold: false });
  assert.deepEqual(own.characterStyles, [{ start: 0, end: 3, bold: false, italic: false }, { start: 3, end: 12, bold: true, italic: false }], 'a bold line, one word plain');
  const made = { ...bold, font: { bold: true, italic: false } };
  assert.deepEqual(styled(styled(made, { start: 0, end: 12, italic: true }), { start: 0, end: 12, italic: false }).characterStyles, bold.characterStyles, 'made bold as a whole, italic on and off');
  assert.deepEqual(styled({ ...words, text: '😀 Ort' }, { start: 2, end: 5, bold: true }).characterStyles, [{ start: 3, end: 6, bold: true, italic: false }], 'the command counts characters');
  assert.deepEqual(styled(words, { start: 5, end: 8, bold: true, text: ' Ort und Zeit' }).characterStyles, [{ start: 4, end: 7, bold: true, italic: false }],
    'the object begins with a space the line list does not show');
  assert.equal(styled(words, null).characterStyles, undefined);
});

// govdocs1 464166: the line begins with a space in the file, the field shows it without; Ctrl+B made " paramete" bold instead of "parameter".
test('marked letters keep their place when the text they are put on has a space around it', () => {
  const marked = { start: 4, end: 7, text: 'Ort und Zeit' };
  assert.deepEqual(rangeOnSpacedText(marked, '  Ort und Zeit '), { start: 6, end: 9, text: '  Ort und Zeit ' });
  assert.deepEqual(rangeOnSpacedText({ start: 5, end: 8, text: ' Ort und Zeit' }, 'Ort und Zeit'), { start: 4, end: 7, text: 'Ort und Zeit' });
  assert.equal(rangeOnSpacedText(marked, 'Ort und Zeit'), marked);
  assert.equal(rangeOnSpacedText(marked, 'Ort oder Zeit'), marked, 'another text: nothing is guessed');
});
