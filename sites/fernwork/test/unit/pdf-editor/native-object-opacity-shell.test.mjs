import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const shell = await readFile(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url), 'utf8') + '\n' + (await readFile(
  new URL('../../../../../packages/pdf-editor/src/pdf-editor/model/source-edit-commands.js', import.meta.url), 'utf8')).replace(/^export /gmu, '');

test('Shell builds text opacity inverse from the authoritative native descriptor channels', () => {
  assert.match(shell, /nativeTextOpacityPropertyChange\(\{[\s\S]*?previousDescriptor:\s*currentObject,[\s\S]*?gestureReason:\s*options\.gestureReason,[\s\S]*?opacityChange\.inversePayload/u);
  assert.doesNotMatch(shell, /previousTextOpacity[\s\S]*?nativeTextOpacityPropertyChange/u);
});

test('generic native object opacity compares both channels and emits a channel-pair inverse', () => {
  assert.match(shell, /options\.gestureReason === 'native-object-opacity'[\s\S]*?nativeObjectOpacityInversePayload\(currentObject\)/u);
  assert.match(shell, /requested\.fill !== currentObject\?\.fillOpacity[\s\S]*?requested\.stroke !== currentObject\?\.strokeOpacity/u);
  assert.match(shell, /nativeObjectOpacityInversePayload\(currentObject\)\.opacityChannels/u);
  assert.match(shell, /inversePropertyPayload\.opacityChannels = inversePropertyPayload\.opacity;[\s\S]*?delete inversePropertyPayload\.opacity/u);
});

test('new image opacity uses explicit-gesture native pairs and descriptor-derived inverses', () => {
  assert.match(shell, /kind === 'image' \? nativeImageOpacityPropertyChange\(\{[\s\S]*?descriptor: currentObject,[\s\S]*?gestureReason: options\.gestureReason/u);
  assert.match(shell, /imageOpacityChange\.payload,[\s\S]*?imageOpacityChange\.inversePayload/u);
  assert.doesNotMatch(shell, /previousImageOpacity/u);
});
