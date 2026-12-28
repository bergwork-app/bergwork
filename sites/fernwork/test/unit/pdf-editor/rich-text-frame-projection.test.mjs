import assert from 'node:assert/strict';
import test from 'node:test';
import { richTextDocumentForVerifiedFrame, richTextInspectorPropertyItem, verifiedTextFrameLayoutProperties } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-frame-projection.js';
import { applyCharacterFormatting } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const regular = { resourceId: 'a'.repeat(64), kind: 'embedded', family: 'Real Font', weight: '400', style: 'normal' };
const italic = { resourceId: 'b'.repeat(64), kind: 'embedded', family: 'Real Font', weight: '400', style: 'italic' };
const frame = { textFrame: true, complexText: true, uniformTextAppearance: true, text: 'A\r\nB', fontSize: 0.5,
  color: '#123456', requestedFontResourceHash: italic.resourceId, richTextFontResources: [regular, italic] };

test('fresh native frame layout feeds flat controls and outranks stale edit defaults', () => {
  const block = { align: 'right', verticalAlign: 'middle', overflow: 'clip',
    lineHeight: 1.8, minFontSize: 6, maxLines: 2 };
  const fields = verifiedTextFrameLayoutProperties({ textFrame: true, block });
  assert.deepEqual(fields, { textAlign: 'right', verticalAlign: 'middle',
    textOverflow: 'clip', lineHeight: 1.8, minFontSize: 6, maxLines: 2 });
  assert.deepEqual(verifiedTextFrameLayoutProperties({ textFrame: false, block }), {});
  assert.deepEqual(verifiedTextFrameLayoutProperties({ textFrame: true }), {});
  const projected = richTextInspectorPropertyItem({ ...frame, block, ...fields }, {
    textAlign: 'left', verticalAlign: 'top', textOverflow: 'visible', lineHeight: 1.2,
    minFontSize: 4, maxLines: undefined,
  });
  for (const key of Object.keys(fields)) assert.equal(projected[key], fields[key]);
  assert.equal(verifiedTextFrameLayoutProperties({ textFrame: true, block: {} }).maxLines, undefined);
});

test('character editor seeds only exact verified frame resources, not appearance labels', () => {
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, textFrame: false }), null);
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, richTextFontResources: null, fontFamily: 'Real Font' }), null);
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, color: '' }), null);
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, uniformTextAppearance: false }), null);
  const document = richTextDocumentForVerifiedFrame(frame);
  assert.equal(document.version, 1);
  assert.equal(document.text, 'A\nB');
  assert.equal(document.defaultCharacterStyle.resourceId, italic.resourceId);
  assert.equal(document.defaultCharacterStyle.fontSize, 0.5);
  assert.equal(document.defaultCharacterStyle.color, '#123456ff');
  assert.equal(document.defaultCharacterStyle.style, 'italic');
});

test('verified existing styles survive projection while stale plaintext is not substituted', () => {
  const document = applyCharacterFormatting(richTextDocumentForVerifiedFrame(frame), { start: 0, end: 1 }, { color: '#ff0000ff' });
  const projected = richTextDocumentForVerifiedFrame({ ...frame, richTextDocument: { version: 1, ...document } });
  assert.deepEqual(projected.runs, document.runs);
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, text: 'different', richTextDocument: document }), null);
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, richTextDocument: { version: 99, ...document } }), null);
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, richTextDocument: { version: 1, text: 'A\nB' } }), null);
});

test('Base14 character editing requires the exact native capability and canonical Base14-only resources', () => {
  const helvetica = { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' };
  const bold = { resourceId: 'base14:Helvetica-Bold', kind: 'base14', family: 'Helvetica', weight: '700', style: 'normal' };
  const document = {
    version: 1, text: 'Base14', fontResources: [helvetica, bold], paragraphs: [], runs: [],
    defaultCharacterStyle: { resourceId: helvetica.resourceId, family: 'Helvetica', weight: '400', style: 'normal', fontSize: 12, color: '#000000ff' },
  };
  const verified = {
    textFrame: true, complexText: true, nativeTypeName: 'form', text: 'Base14', base14Rich: true,
    richTextCapability: 'verified-base14-rich-v1', richTextDocument: document,
  };
  assert.equal(richTextDocumentForVerifiedFrame(verified)?.fontResources.length, 2);
  assert.equal(richTextDocumentForVerifiedFrame({
    ...verified, textFrame: false, complexText: false, nativeTypeName: 'text', base14Rich: false,
  })?.fontResources.length, 2, 'The proven original text enters Rich editing without fabricating a frame.');
  for (const rejected of [
    { ...verified, richTextCapability: '' },
    { ...verified, richTextCapability: 'unverified' },
    { ...verified, textFrame: false, complexText: false, nativeTypeName: 'form' },
    { ...verified, textFrame: true, complexText: true, nativeTypeName: 'text' },
    { ...verified, richTextDocument: { ...document, fontResources: [regular] } },
  ]) assert.equal(richTextDocumentForVerifiedFrame(rejected), null);
});

test('verified native provenance and appearance outrank stale edit defaults', () => {
  const native = {
    textFrame: true, textBlock: true, complexText: true, nativeTypeName: 'form',
    richTextFontResources: [{ resourceId: 'a'.repeat(64), kind: 'embedded', family: 'Real', weight: '400', style: 'normal' }],
    fontResourceHashes: ['a'.repeat(64)], frameResourceId: 'frame-current',
    fontSize: 18, color: '#000000', text: 'Native', pageId: 'p1',
  };
  const stale = { pageId: 'p1', richTextFontResources: [], fontResourceHashes: [], frameResourceId: '', fontSize: 12, color: '#111111' };
  const merged = richTextInspectorPropertyItem(native, stale);
  assert.equal(merged.color, '#000000');
  assert.equal(merged.fontSize, 18);
  assert.equal(merged.frameResourceId, 'frame-current');
  assert.deepEqual(merged.richTextFontResources, native.richTextFontResources);

  const optimistic = { ...stale, richTextDocument: { version: 1, text: 'Changed' } };
  assert.equal(richTextInspectorPropertyItem(native, optimistic).richTextDocument, optimistic.richTextDocument);
  const base14Original = {
    textFrame: false, complexText: false, nativeTypeName: 'text',
    richTextCapability: 'verified-base14-rich-v1', richTextFontResources: [
      { resourceId: 'base14:Helvetica', kind: 'base14', family: 'Helvetica', weight: '400', style: 'normal' },
    ], richTextAvailableFontResources: [
      { resourceId: 'base14:Helvetica-Bold', kind: 'base14', family: 'Helvetica', weight: '700', style: 'normal' },
    ], text: 'Original', color: '#000000', fontSize: 12,
  };
  const staleBase14Edit = {
    richTextCapability: '', richTextFontResources: [regular], color: '#ff0000', fontSize: 99,
    richTextAvailableFontResources: [regular],
    richTextDocument: { version: 1, text: 'Changed' },
  };
  const authoritativeOriginal = richTextInspectorPropertyItem(base14Original, staleBase14Edit);
  assert.equal(authoritativeOriginal.richTextCapability, 'verified-base14-rich-v1');
  assert.deepEqual(authoritativeOriginal.richTextFontResources, base14Original.richTextFontResources);
  assert.deepEqual(authoritativeOriginal.richTextAvailableFontResources, base14Original.richTextAvailableFontResources);
  assert.equal(authoritativeOriginal.color, '#000000');
  assert.equal(authoritativeOriginal.fontSize, 12);
  assert.equal(authoritativeOriginal.richTextDocument, staleBase14Edit.richTextDocument,
    'Only the local canonical draft may outrank native Base14 provenance.');
  assert.deepEqual(richTextInspectorPropertyItem({ textFrame: false, color: '#000000' }, stale), { textFrame: false, color: '#111111', ...stale });
});

// font-change-fails-after-bold-underline: after B and U the frame is in an embedded face; Times from Properties keeps
// that face in the UI's document catalog. The worker writes a Base-14 frame without it; Properties must show Times,
// not fall back to the replaced embedded face.
test('a Base14 frame whose UI document still lists the replaced embedded face shows the painted standard face', () => {
  const times = { resourceId: 'base14:Times-Bold', kind: 'base14', family: 'Times', weight: '700', style: 'normal' };
  const style = { resourceId: times.resourceId, family: 'Times', weight: '700', style: 'normal', fontSize: 11, color: '#1f5fbfff',
    decoration: { underline: true, strike: false } };
  const document = { version: 1, text: 'Times', fontResources: [regular, times], paragraphs: [],
    runs: [{ start: 0, end: 5, style }], defaultCharacterStyle: style };
  const frame = { textFrame: true, complexText: true, nativeTypeName: 'form', text: 'Times', base14Rich: true,
    richTextCapability: 'verified-base14-rich-v1', richTextDocument: document };
  const shown = richTextDocumentForVerifiedFrame(frame);
  assert.deepEqual(shown?.fontResources.map(resource => resource.resourceId), [times.resourceId]);
  assert.deepEqual(shown.runs.map(run => [run.style.resourceId, run.style.decoration.underline]), [[times.resourceId, true]]);
  // An embedded face that still paints a run keeps the document out of Base14 editing.
  const painted = { ...document, runs: [{ start: 0, end: 2, style: { ...style, resourceId: regular.resourceId, family: 'Real Font', weight: '400' } },
    { start: 2, end: 5, style }] };
  assert.equal(richTextDocumentForVerifiedFrame({ ...frame, richTextDocument: painted }), null);
});
