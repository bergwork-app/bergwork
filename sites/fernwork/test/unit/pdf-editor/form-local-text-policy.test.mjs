import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shellSource = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8').replace(/^export /gmu, '') + '\n' + readFileSync(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/live-source-committer.js', import.meta.url), 'utf8').replace(/^export /gmu, '');
const workerSource = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url), 'utf8');

test('Form-local text uses the normal stable-ID resolver and editor', () => {
  assert.doesNotMatch(shellSource, /formLocalTextOwner|formLocalTextMessage|blockFormLocalTextEdit/);
  assert.doesNotMatch(shellSource, /This text is part of a Form object/);
  // The commit's native text (textCommitSourceTexts, called for text commits from commitLiveSourceEdit).
  assert.match(shellSource, /const nativePreviousText = canonicalSemanticSourceText\(currentObject, currentIsRichFrame,/);
  assert.match(shellSource, /\? textCommitSourceTexts\(\{ previous, nextEdit, currentObject, semanticNextText \}\)/);
  assert.match(shellSource, /resolveLiveStableId\(pdfiumRuntime, layer\.item\.sourceId, mergedPropertyItem, 'text'\)/);
});

test('Form-local text commits through the native Form writer with exact snapshot history', () => {
  assert.match(shellSource, /inverse-nested-snapshot/);
  assert.match(workerSource, /assertSafeNestedSemanticTextMutation/);
  assert.match(workerSource, /nested-form-logical-text-run-ambiguous/);
  assert.match(workerSource, /EPDFFormObj_InsertObjectAtIndex/);
  assert.match(workerSource, /EPDFFormObj_MoveObjectToIndex/);
  // generateFormContent wraps EPDFFormObj_GenerateContent and keeps the Form's /Matrix out of its children.
  assert.match(workerSource, /generateFormContent\(pdfium, holder\.handle\)/);
  assert.match(workerSource, /EPDFFormObj_GenerateContent\(formHandle, 0\)/);
  assert.doesNotMatch(workerSource, /nested-form-logical-text-run-unsupported/);
  assert.doesNotMatch(workerSource, /nested-form-content-read-only/);
});
