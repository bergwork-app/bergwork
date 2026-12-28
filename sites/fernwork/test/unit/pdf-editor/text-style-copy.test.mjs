import test from 'node:test';
import assert from 'node:assert/strict';
import { copiedLookFields, copiedTextLook, withCopiedTextLook } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-style-copy.js';
import { createRichTextDocument } from '../../../../../packages/pdf-editor/src/pdf-editor/model/rich-text-document.js';

const face = (id, family, weight = '400', kind = 'embedded') => ({ resourceId: id, kind, family, weight, style: 'normal' });
const own = face('a'.repeat(64), 'Montserrat', '700'), other = face('b'.repeat(64), 'Lora'), plain = face('base14:Helvetica', 'Helvetica', '400', 'base14');
const look = (resource, fontSize, color) => ({ resourceId: resource.resourceId, family: resource.family, weight: resource.weight, style: resource.style, fontSize, color });
const box = (text, runs, resources) => createRichTextDocument({ text, fontResources: resources, defaultCharacterStyle: runs[0].style, runs });

test('the look of the first letter covers the whole other text and leaves one font in it', () => {
  const source = box('Entwurf eins', [{ start: 0, end: 8, style: look(own, 24, '#aa0000ff') }, { start: 8, end: 12, style: look(other, 12, '#000000ff') }], [own, other]);
  const target = box('Andere', [{ start: 0, end: 6, style: look(plain, 18, '#111111ff') }], [plain]);
  const next = withCopiedTextLook(target, copiedTextLook(source));
  assert.equal(next.text, 'Andere');
  assert.deepEqual(next.fontResources.map(item => item.family), ['Montserrat']);
  assert.equal(next.runs.length, 1);
  const { family, weight, fontSize, color } = next.runs[0].style;
  assert.deepEqual({ family, weight, fontSize, color }, { family: 'Montserrat', weight: '700', fontSize: 24, color: '#aa0000ff' });
  assert.equal(next.defaultCharacterStyle.family, 'Montserrat');
  // And back again: a standard face takes the place of the own one.
  const back = withCopiedTextLook(source, copiedTextLook(target));
  assert.deepEqual(back.fontResources.map(item => item.family), ['Helvetica']);
  assert.deepEqual(back.runs.map(run => run.style.family), ['Helvetica']);
});

test('the plain fields name the same font; an empty box takes the look too', () => {
  const source = copiedTextLook(box('A', [{ start: 0, end: 1, style: look(own, 24, '#aa0000ff') }], [own]));
  const fields = copiedLookFields(source, () => assert.fail('no standard face here'));
  assert.deepEqual([fields.fontResourceHash, fields.embeddedFontFamily, fields.fontWeight, fields.fontSize, fields.color, fields.textAlign],
    [own.resourceId, 'Montserrat', '700', 24, '#aa0000', 'left']);
  const empty = withCopiedTextLook(createRichTextDocument({ text: '', fontResources: [plain], defaultCharacterStyle: look(plain, 18, '#111111ff') }), source);
  assert.equal(empty.defaultCharacterStyle.family, 'Montserrat');
  assert.equal(copiedTextLook(null), null);
});
