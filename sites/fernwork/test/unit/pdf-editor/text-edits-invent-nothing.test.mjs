// Umbau U2a (docs/pdf/UMBAU-2026-11.md, "U2"): a text edit never carries a value nobody chose. Unknown stays unknown
// ('' or absent) and is not written; a fallback colour or face is only for the place that draws. The Inspector sends
// only the changed fields; updateTextEdit is the one place where they meet the object.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';
import { textColorWithOpacity } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-opacity.js';

// Umbau U5a4: updateTextEdit's core lives in model/text-edit-commit.js, read after the shell.
const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') +
  '\n' + readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-edit-commit.js', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/ui/text-item.jsx', import.meta.url), 'utf8').replace(/^export /gmu, '');

function between(start, end) {
  const from = shell.indexOf(start);
  assert.notEqual(from, -1, `missing ${start}`);
  const to = shell.indexOf(end, from + start.length);
  assert.notEqual(to, -1, `missing ${end} after ${start}`);
  return shell.slice(from, to);
}

test('a rich seed for Underline needs a known colour and never invents black', () => {
  const definition = between('function legacyTextRichDocument(', '// Styles one range of a freshly converted rich document');
  const legacyTextRichDocument = new Function('createRichTextDocument', 'textColorWithOpacity',
    `${definition}; return legacyTextRichDocument;`)(createRichTextDocument, textColorWithOpacity);
  const resource = { resourceId: 'a'.repeat(64), kind: 'embedded', family: 'Liberation Sans', weight: '400', style: 'normal' };
  const unknown = legacyTextRichDocument({ text: 'Rückfrage', fontSize: 11 }, resource, { underline: true });
  assert.equal(unknown, null, 'an unknown colour refuses the seed instead of writing #111111');
  const blue = legacyTextRichDocument({ text: 'Rückfrage', fontSize: 11, color: '#1f5fbf' }, resource, { underline: true });
  assert.equal(blue.defaultCharacterStyle.color, '#1f5fbfff');
  assert.deepEqual(blue.runs.map(run => run.style.color), ['#1f5fbfff']);
});

test('moving several texts takes no colour or face from the pixel probe or a default', () => {
  const move = between('const textEditForSelectionMove = useScopeFreeCallback(', 'const next = { ...base, x: base.x + dx, y: base.y + dy };');
  assert.doesNotMatch(move, /'#111111'/u);
  assert.match(move, /color: edit\.color \|\| '',/u);
  assert.doesNotMatch(move, /color: [^\n]*appearance\.color/u, 'the pixel probe is for the display only');
  assert.doesNotMatch(move, /'helvetica'|'400'|'normal'/u);
});

test('an untouched line in TextItem invents no font face, and textEditBase writes no probed colour', () => {
  const current = between('const current = edit || {', 'const richTextFrameDocument = richTextDocumentForVerifiedFrame(current);');
  assert.match(current, /fontKey: item\.fontKey \|\| '',/u);
  assert.match(current, /fontWeight: item\.fontWeight \|\| '',/u);
  assert.match(current, /fontStyle: item\.fontStyle \|\| '',/u);
  const base = between('const textEditBase = (patch = {}, options = {}) => {', 'const sourceCoverNode =');
  assert.match(base, /color: current\.color \|\| '',/u);
  assert.doesNotMatch(base, /\|\| '(?:400|normal|#111111)'/u);
  // The display keeps its fallback where it draws.
  assert.match(shell, /const currentColor = current\.color \|\| sampledAppearance\.color \|\| '#111111';/u);
});

test('the Inspector sends only the changed fields and rolls back to the confirmed state', () => {
  const update = between('const updateTextLayer = (layer, patch, options = {}) => {', 'const commitAnnotationProperty =');
  assert.doesNotMatch(update, /\.\.\.layer\.item, \.\.\.patch/u);
  // Umbau U2b: the seed is the row with the read view's look (textViewBase), still only for an object without an edit.
  assert.match(update, /onUpdateText\(layer\.item\.sourceId, \{ \.\.\.patch \}, \{ \.\.\.options, textSeed: textViewBase\(layer\) \}\)/u);
  // U3a review 3 S-5: an old autofit frame's own fields may replace the base's (its Undo base as in the frame editor).
  assert.match(update, /previousForCommit: \{ \.\.\.clonePlain\(confirmedTextBase\(layer\), \{\}\), \.\.\.\(baseFields \? clonePlain\(baseFields, \{\}\) : \{\}\) \}/u);
  const merge = between('  return function updateTextEdit(sourceId, edit, options = {}) {', 'const nextForCommit =');
  assert.match(merge, /options\.textSeed && !activeDoc\.textEdits\?\.\[sourceId\]/u, 'the seed only fills an object without an edit');
});

test('the Inspector writes no invented colour: frame opacity, live frame colour, rich seed', () => {
  assert.doesNotMatch(shell, /textColorWithOpacity\(propertyItem\.color \|\| '#111111'/u);
  assert.match(shell, /const frameOpacityColor = opacity => \(\/\^#\[0-9a-f\]\{6\}/u);
  assert.doesNotMatch(shell, /pdfiumColorToHex\(liveItem\.fillColor, layer\.item\?\.color \|\| '#111111'\)/u);
  assert.doesNotMatch(shell, /pdfiumColorToHex\(nativeTextFrameDescriptor\.fillColor, propertyItem\.color \|\| '#111111'\)/u);
  assert.doesNotMatch(shell, /pdfiumColorToHex\(object\.fillColor, metadata\.color \|\| '#111111'\)/u);
  assert.doesNotMatch(shell, /currentObject\?\.fillColor,\s*previous\.color \|\| '#111111'/u);
  const upload = between('const uploadTextFont = useCallback(', 'const textPatch = typeof extra.text');
  assert.match(upload, /movedEdit\.colorOverride !== true && sourceSeed\?\.color/u,
    'a colour nobody chose yields to the PDFium object colour of the seed');
});
