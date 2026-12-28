import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { isLegacyTextAutofitFrame, legacyTextAutofitPropertyPatch, legacyTextAutofitRichInspectorCommit, materializeLegacyTextAutofitForResize } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-autofit-materialization.js';

const resource = { resourceId:'a'.repeat(64), kind:'embedded', family:'Exact', weight:'400', style:'normal' };
const rich = {
  version:1, text:'AB', fontResources:[resource],
  defaultCharacterStyle:{ ...resource, fontSize:18, color:'#112233ff' },
  defaultParagraphStyle:{ alignment:'start', lineHeight:1.2, spaceBefore:0, spaceAfter:0,
    indentStart:0, indentEnd:0, firstLineIndent:0, list:null },
  runs:[
    { start:0, end:1, style:{ ...resource, fontSize:18, color:'#ff0000ff' } },
    { start:1, end:2, style:{ ...resource, fontSize:9, color:'#000000ff' } },
  ],
  paragraphs:[{ start:0, end:2, style:{ alignment:'start', lineHeight:1.2, spaceBefore:0,
    spaceAfter:0, indentStart:0, indentEnd:0, firstLineIndent:0, list:null } }],
};

test('materializes embedded rich AutoFit by one proven global physical scale', () => {
  const native = { textFrame:true, complexText:true, nativeTypeName:'form', text:'AB', richTextDocument:rich,
    block:{ width:80, height:20, fontSize:9, minFontSize:4, overflow:'shrink' } };
  const result = materializeLegacyTextAutofitForResize(native, {
    sourceFontSize:18, primitives:{ fontSize:18, horizontalScale:0.9 }, block:{ width:40, height:20 },
  });
  assert.equal(result.textOverflow, 'visible');
  assert.equal(result.fontSize, 9);
  assert.deepEqual(result.richTextDocument.runs.map(run => run.style.fontSize), [9, 4.5]);
  assert.equal(result.richTextDocument.defaultCharacterStyle.fontSize, 9);
  assert.equal(result.sourceFontSize, 9);
  assert.deepEqual(result.primitives, { fontSize:9, horizontalScale:0.9 });
  assert.equal(result.richTextDocument.runs[0].style.color, '#ff0000ff');
  assert.equal(result.block.width, 40);
  assert.equal(result.block.minFontSize, 4);
  assert.equal(native.richTextDocument.runs[0].style.fontSize, 18);
});

test('first Rich Inspector commit keeps the user size instead of restoring the AutoFit seed', () => {
  const native = { textFrame:true, complexText:true, nativeTypeName:'form', text:'AB', richTextDocument:rich,
    block:{ width:80, height:20, fontSize:9, minFontSize:4, overflow:'shrink' } };
  const materialized = materializeLegacyTextAutofitForResize(native, native);
  const edited = createEditedSize(materialized.richTextDocument, 12);
  const commit = legacyTextAutofitRichInspectorCommit(materialized, edited);
  assert.equal(materialized.richTextDocument.runs[0].style.fontSize, 9);
  assert.equal(commit.richTextDocument.runs[0].style.fontSize, 12);
  assert.equal(commit.richTextDocument.runs[1].style.fontSize, 4.5);
  assert.equal(commit.block.overflow, 'visible');
  assert.equal(native.block.overflow, 'shrink');
  assert.equal(native.richTextDocument.runs[0].style.fontSize, 18);
});

function createEditedSize(document, fontSize) {
  return { ...document, runs:document.runs.map((run, index) => index
    ? run : { ...run, style:{ ...run.style, fontSize } }) };
}

test('layout and opacity boundary materializes once while the requested physical RichDoc wins', () => {
  const native = { textFrame:true, complexText:true, nativeTypeName:'form', text:'AB', richTextDocument:rich,
    primitives:{fontSize:18}, block:{width:80,height:20,fontSize:9,minFontSize:4,overflow:'shrink'} };
  const physical = materializeLegacyTextAutofitForResize(native, native).richTextDocument;
  const opacityDocument = { ...physical, runs:physical.runs.map(run => ({...run,
    style:{...run.style,color:`${run.style.color.slice(0,7)}80`}})) };
  const opacity = legacyTextAutofitPropertyPatch(native, native, {richTextDocument:opacityDocument});
  assert.equal(opacity.textOverflow, 'visible');
  assert.deepEqual(opacity.richTextDocument.runs.map(run => run.style.fontSize), [9,4.5]);
  assert.equal(opacity.richTextDocument.runs[0].style.color, '#ff000080');
  const layout = legacyTextAutofitPropertyPatch(native, native, {lineHeight:1.5});
  assert.equal(layout.lineHeight, 1.5);
  assert.equal(layout.block.overflow, 'visible');
  assert.equal(native.block.overflow, 'shrink');
  assert.deepEqual(legacyTextAutofitPropertyPatch({}, {}, {textAlign:'center'}), {textAlign:'center'});
  assert.equal(legacyTextAutofitPropertyPatch({...native,complexText:false}, native, {lineHeight:2}), null);
});

test('standard frame uses current effective native size and does not restore a stale source size', () => {
  const result = materializeLegacyTextAutofitForResize({ textFrame:true, nativeTypeName:'form', fontSize:18, richTextDocument:null,
    block:{ width:50, height:12, fontSize:9, minFontSize:12, overflow:'shrink' } }, { sourceFontSize:18 });
  assert.equal(result.fontSize, 9);
  assert.equal(result.sourceFontSize, 9);
  assert.equal(result.block.minFontSize, 9);
  assert.equal(result.textOverflow, 'visible');
});

test('verified Base14 keeps actually painted nominal run sizes', () => {
  const base14Resource = { resourceId:'base14:Helvetica', kind:'base14', family:'Helvetica', weight:'400', style:'normal' };
  const base14Doc = { ...rich, fontResources:[base14Resource],
    defaultCharacterStyle:{ ...rich.defaultCharacterStyle, ...base14Resource },
    runs:rich.runs.map(run => ({ ...run, style:{ ...run.style, ...base14Resource } })) };
  const result = materializeLegacyTextAutofitForResize({ textFrame:true, complexText:true, base14Rich:true,
    richTextCapability:'verified-base14-rich-v1', nativeTypeName:'form', text:'AB', richTextDocument:base14Doc,
    block:{ width:50, height:12, fontSize:9, minFontSize:4, overflow:'shrink' } });
  assert.deepEqual(result.richTextDocument.runs.map(run => run.style.fontSize), [18, 9]);
  assert.equal(result.block.fontSize, 18);
  assert.equal(result.textOverflow, 'visible');
});

test('fails closed for unverified, malformed, expanding, or non-shrink frames', () => {
  assert.equal(materializeLegacyTextAutofitForResize({}), null);
  assert.equal(materializeLegacyTextAutofitForResize({ textFrame:true, nativeTypeName:'form',
    block:{ fontSize:9, overflow:'visible' } }), null);
  assert.equal(materializeLegacyTextAutofitForResize({ textFrame:true, complexText:true, nativeTypeName:'form', text:'AB',
    richTextDocument:rich, block:{ fontSize:36, overflow:'shrink' } }), null);
  assert.equal(materializeLegacyTextAutofitForResize({ textFrame:true, complexText:true, base14Rich:true,
    nativeTypeName:'form', text:'AB', richTextDocument:rich, block:{ fontSize:9, overflow:'shrink' } }), null);
  assert.equal(materializeLegacyTextAutofitForResize({ textFrame:true, nativeTypeName:'form', text:'AB',
    richTextDocument:rich, block:{ fontSize:9, overflow:'shrink' } }), null);
  assert.equal(isLegacyTextAutofitFrame({ textFrame:true, block:{ overflow:'shrink' } }), true);
});

test('Shell materializes only explicit pointer or numeric resize and does not offer new AutoFit', () => {
  const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/interaction/text-item-drag.js', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-frame-geometry.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
  // The native item stays the fifth argument; the page bounds that stop a frame at the page edge follow it.
  assert.match(shell, /textEditResizePatch\(drag\.edit, drag\.handle, dx, dy, item, pageDimensions\(page\)\)/u);
  assert.match(shell, /materializeLegacyTextAutofitForResize\(nativeFrame, edit\)/u);
  assert.match(shell, /isLegacyTextAutofitFrame\(nativeFrame\).*return null/u);
  assert.match(shell, /fontSize:\s*firstFinite\(nextEdit\.primitives\?\.fontSize,\s*nextEdit\.fontSize,\s*nextEdit\.sourceFontSize/u);
  assert.match(shell, /materializeLegacyTextAutofitForResize\(layerItem, current\)/u);
  assert.match(shell, /Legacy AutoFit \(fixed on resize\)/u);
  assert.match(shell, /legacyTextAutofitRichInspectorCommit\(legacyAutofitMaterialization, nextDocument\)/u);
  assert.match(shell, /legacyTextAutofitPropertyPatch\(propertyItem, propertyItem, patch\)/u);
  assert.doesNotMatch(shell, /const baseline = previousForCommit\.richTextDocument \|\| richTextDocument/u);
  assert.match(shell, /legacyAutofitInvalid.*exact native text sizes are verified/su);
  assert.doesNotMatch(shell, /<option value="shrink">AutoFit: shrink text<\/option>/u);
  const offers = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/text-controls.js', import.meta.url), 'utf8');
  assert.match(offers, /\{ value: 'visible', label: 'Show overflow' \}/u);
  assert.match(offers, /\{ value: 'clip', label: 'Clip frame \(keep text\)' \}/u);
  assert.match(shell, /TEXT_OVERFLOW_OFFERS\[0\][\s\S]*?TEXT_OVERFLOW_OFFERS\[1\]/u);
});
