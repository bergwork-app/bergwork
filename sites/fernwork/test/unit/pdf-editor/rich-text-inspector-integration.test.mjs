import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js', import.meta.url), 'utf8').replace(/^export /gmu, '');

test('verified rich frames use canonical character editing and canonical whole-frame opacity', () => {
  assert.match(shell, /richTextDocumentForVerifiedFrame\(propertyItem\)/u);
  assert.match(shell, /const renderRichTextEditor = [\s\S]*?<RichTextInspectorEditor/u);
  assert.match(shell, /richTextDocument: \{ version: 1, \.\.\.nextDocument \},[\s\S]*text: nextDocument\.text,[\s\S]*previousForCommit:[\s\S]*layer\.item\.richTextDocument[\s\S]*version: 1, \.\.\.baselineDocument/u);
  // farbrest: the plain line's Font section (with its colour field) stays while that field is dragged.
  assert.match(shell, /const richEditorShown = Boolean\(richTextDocument\) && colourDragKey !== layer\.key && !heldAsLine;/u);
  assert.match(shell, /!richEditorShown && <PropSection sectionKey="font" title=\{tr\("Font"\)\}[\s\S]*?<FontSelect/u);
  assert.match(shell, /availableFontResources=\{\[[\s\S]*?\.\.\.base14RichResources\(\)[\s\S]*?\.\.\.\(propertyItem\.richTextAvailableFontResources \|\| \[\]\)[\s\S]*?\.\.\.richFontResourcesFromCatalog\(doc\.fontCatalog \|\| \[\]\)[\s\S]*?\]\}/u);
  assert.match(shell, /onUploadFont=\{file => onUploadTextFont/u);
  assert.match(shell, /onRequestFontFamily=\{async entry =>[\s\S]*entry\.faces[\s\S]*fetchLibraryFontFile[\s\S]*richTextUploadOnly: true/u,
    'rich range controls must lazily register every shipped family face');
  assert.match(shell, /const richFontFacts = layer\.type === 'text' && richTextDocument && !base14RichEditor \? <>[\s\S]*Actual rendered font:[\s\S]*Import embedded frame font for reuse/u);
  assert.match(shell, /<TextBlockReflowToggle label=\{tr\("Wrap text in a box"\)\}[\s\S]*checked=\{layer\.item\.textBlock === true\}[\s\S]*disabled=\{layer\.item\.textFrame === true \|\| legacyAutofitInvalid\}/u);
  assert.match(shell, /onUploadFont=\{file => onUploadTextFont\?\.\(layer\.item\.sourceId, file,[\s\S]*richTextUploadOnly: true/u,
    'the canonical font picker must register an exact uploaded face for the rich editor');
  assert.match(shell, /document\.activeElement\?\.blur\?\.\(\);[\s\S]*requestAnimationFrame[\s\S]*waitForLiveRuntimeCommits\(runtime, \{ rejectOnFailure: true \}\)/u);
  assert.match(shell, /fontSize: firstFinite\(liveItem\.richTextDocument\?\.defaultCharacterStyle\?\.fontSize, liveItem\.fontSize, layer\.item\?\.fontSize\)/u);
  assert.match(shell, /color: String\(liveItem\.richTextDocument\?\.defaultCharacterStyle\?\.color[\s\S]*pdfiumColorToHex\(liveItem\.fillColor, layer\.item\?\.color/u);
  assert.match(shell, /const richOpacity = richTextDocument \? richTextOpacityState\(richTextDocument\) : null/u);
  const opacitySection = shell.slice(shell.indexOf('<PercentRange mixed={Boolean(richOpacity?.mixed)}'),
    shell.indexOf('{!richTextDocument && propertyItem.textFrame === true && <PercentRange'));
  assert.match(opacitySection, /richTextDocumentWithOpacity\(richTextDocument, opacity\)[\s\S]*gestureReason: 'rich-text-opacity'/u);
  assert.match(opacitySection, /legacyPropertyPatch\(/u);
  assert.doesNotMatch(opacitySection, /richTextDocumentWithOpacity\(previousForCommit\.richTextDocument/u,
    'the unmaterialized legacy undo document must not become the new opacity style baseline');
  assert.match(shell, /richTextDocument: nextEdit\.richTextDocument/u,
    'a rich-only opacity change must participate in the gesture digest');
  assert.match(shell, /!richTextDocument && propertyItem\.textFrame !== true/u,
    'rich opacity must not also multiply the native outer Form opacity');
  // Umbau U2a: the colour is the known one (PDFium's or chosen); with it unknown only the opacity goes out.
  assert.match(shell, /const frameOpacityColor = opacity => [^\n]*\n\s*\? \{ color: textColorWithOpacity\(knownTextColor, opacity\), colorOverride: true \}/u,
    'a simple verified TextFrame must reconstruct its child color alpha rather than multiply its outer Form');
  assert.match(shell, /!richTextDocument && propertyItem\.textFrame === true[\s\S]*text-frame-opacity[\s\S]*\{ opacity, \.\.\.frameOpacityColor\(opacity\) \}/u,
    'the text-frame opacity slider writes the colour alpha');
  assert.match(shell, /nextEdit\.opacity == null \|\| currentObject\?\.textFrame === true[\s\S]*nativeTextOpacityPropertyChange/u);
  assert.match(shell, /color: propertyItem\.textFrame === true[\s\S]*textColorWithOpacity\((?:event\.target\.)?value, firstFinite\(propertyItem\.opacity, 1\)\)[\s\S]*colorOverride: true/u,
    'an RGB-only edit on a simple TextFrame must retain its authoritative child alpha');
});

test('rich font upload parses actual sfnt identity and performs one durable kernel registration', () => {
  assert.match(shell, /async function registerTextFontFile[\s\S]*let face = null;[\s\S]*face = fontProgramIdentity\(bytes\)[\s\S]*await runtime\.kernel\.registerResource\(resource\)/u);
  assert.doesNotMatch(shell, /runtime\.engine\.putResource\(resource\)/u);
  assert.match(shell, /const \{ hash, extension, declaredFamily, face, traits \} = registered/u);
  assert.match(shell, /richTextFace: \{ family: face\.family, weight: String\(face\.weight\), style: String\(face\.style\) \}/u);
  assert.match(shell, /richTextUploadOnly === true[\s\S]*resourceId: hash, kind: 'embedded', family: face\.family/u);
  assert.match(shell, /richTextCapability === 'verified-base14-rich-v1'[\s\S]*replaceRichTextDocumentWholeFont\(sourceSeed\.richTextDocument, replacementResource\)/u,
    'whole-object upload must replace the Base14 canonical resources instead of forwarding them beside the embedded face');
});

test('an existing uploaded face replaces the complete Base14 rich document atomically', () => {
  assert.match(shell, /function uploadedRichWholeFontPatch\([\s\S]*font\?\.richTextFace[\s\S]*replaceRichTextDocumentWholeFont\(richTextDocument,[\s\S]*resourceId: hash[\s\S]*richTextFontResources: document\.fontResources[\s\S]*base14Rich: false/u);
});
