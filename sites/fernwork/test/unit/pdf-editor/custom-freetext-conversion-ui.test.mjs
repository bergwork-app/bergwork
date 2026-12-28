import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const shell = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8');

test('custom appearance replacement is explicit and carries consent as an option, not persistent annotation state', () => {
  assert.match(shell, /function CustomFreeTextConversion/);
  assert.match(shell, /Custom artwork and lettering may change/);
  assert.match(shell, /Replacement font/);
  assert.match(shell, /Replace appearance and make editable/);
  assert.match(shell, /gestureReason: 'annotation-explicit-appearance-replacement',[\s\S]{0,150}replaceCustomAppearance: true/);
  assert.match(shell, /const commitIsNoop = !insertingDraft && options\.replaceCustomAppearance !== true/);
  assert.match(shell, /replacementFontName: \(\{ helvetica: 'Helvetica', times: 'Times-Roman', courier: 'Courier' \}\)\[annotation.fontKey\]/);
});

test('conversion uses an exact original snapshot inverse and finalizes capability only from native proof', () => {
  const start = shell.indexOf('async function commitLiveAnnotation(');
  const body = shell.slice(start, shell.indexOf('\nasync function ', start + 1));
  assert.match(body, /options\.replaceCustomAppearance === true[\s\S]*checkpointToPdfSnapshotResource\(runtime.engine(?:, \{ retain: true \})?\)/);
  assert.match(body, /inverseCommands\.splice\(0, inverseCommands.length, createPdfCommand\([\s\S]*DOCUMENT_RESTORE_SNAPSHOT/);
  assert.match(body, /finalizeUiTransition:[\s\S]*effect\.appearanceReconstructible === true && effect\.replacementFontName/);
  assert.match(body, /if \(!proof\) throw new Error/);
  assert.match(body, /typeof annotationEffect\.appearanceReconstructible === 'boolean'/);
});
