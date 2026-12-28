import assert from 'node:assert/strict';
import test from 'node:test';
import {
  FORM_CHECKED, FORM_UNCHECKED, formComboDisplayValue, formComboOptionIndex, formComboStoredValue,
  formFieldLabel, formValueFor, formValuesWithChange, formWidgetDisplayRotation, formWidgetFontSize,
  formValuesWithQueue, formWidgetFromAnnotation, hasFormValueChanges, nearbyLabelForWidget, nonFillableFormField,
  nonFillableFormFieldDescription, normalizeFormValueQueue, normalizeFormValues, normalizeQuarterTurn,
  queueFormValue, readableFieldName, sortWidgetsForTabOrder, formWidgetFillable, formRawRange,
} from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';

// PDF space (origin bottom left, 792 pt high) to page pixels (origin top left).
const toViewport = rect => [rect[0], 792 - rect[1], rect[2], 792 - rect[3]];
const widget = annotation => formWidgetFromAnnotation({ subtype: 'Widget', rect: [100, 700, 300, 716], ...annotation }, toViewport);

test('XFA paths become readable names, tooltips win', () => {
  assert.equal(readableFieldName('topmostSubform[0].Page1[0].f1_01[0]'), 'F1 01');
  assert.equal(readableFieldName('applicantFirstName'), 'Applicant First Name');
  assert.equal(formFieldLabel({ name: 'a.b', alternativeText: ' First   name ' }), 'First name');
  assert.equal(formFieldLabel({ name: 'a.b', nearbyLabel: 'Vorname' }), 'Vorname');
  assert.equal(formFieldLabel({ name: '' }), 'Form field');
});

test('a password flag always uses a masked input, even on a widget also marked multiline', () => {
  const text = { fieldType: 'Tx', fieldName: 'entry' };
  const secret = widget({ ...text, multiLine: true, fieldFlags: 0x3000 });
  assert.equal(secret.password, true);
  assert.equal(secret.multiLine, false);
  assert.equal(widget({ ...text, password: true }).password, true);
  assert.equal(widget({ ...text, fieldFlags: 0x1000 }).password, false);
});

test('text, choice, check box and radio widgets are mapped; everything else is skipped', () => {
  const text = widget({ fieldType: 'Tx', fieldName: 'name', fieldValue: 'Ada', maxLen: 9, comb: true, textAlignment: 2,
    defaultAppearanceData: { fontSize: 9 } });
  assert.deepEqual([text.kind, text.sourceValue, text.comb, text.maxLength, text.align, text.fontSize], ['text', 'Ada', true, 9, 'right', 9]);
  assert.deepEqual([text.x, text.y, text.w, text.h], [100, 76, 200, 16]);
  const box = widget({ fieldType: 'Btn', checkBox: true, fieldName: 'agree', fieldValue: 'Yes', exportValue: 'Yes' });
  assert.deepEqual([box.kind, box.sourceValue, box.onValue], ['checkbox', FORM_CHECKED, 'Yes']);
  assert.equal(widget({ fieldType: 'Btn', checkBox: true, fieldName: 'agree', fieldValue: 'Off', exportValue: 'Yes' }).sourceValue, FORM_UNCHECKED);
  const radio = widget({ fieldType: 'Btn', radioButton: true, fieldName: 'size', fieldValue: 'L', buttonValue: 'M' });
  assert.deepEqual([radio.kind, radio.sourceValue, radio.onValue], ['radio', 'L', 'M']);
  const choice = widget({ fieldType: 'Ch', combo: true, fieldName: 'land', fieldValue: ['DE'],
    options: [{ exportValue: 'DE', displayValue: 'Deutschland' }] });
  assert.deepEqual([choice.kind, choice.sourceValue, choice.listBox], ['choice', 'DE', false]);
  assert.deepEqual(choice.options, [{ value: 'DE', label: 'Deutschland' }]);
  assert.equal(widget({ fieldType: 'Sig', fieldName: 'signature' }), null);
  assert.equal(widget({ fieldType: 'Btn', pushButton: true, fieldName: 'print' }), null);
  // Read-only and hidden widgets are kept for the form designer (formular3), flagged as not fillable.
  assert.equal(widget({ fieldType: 'Tx', fieldName: 'locked', readOnly: true }).readOnly, true);
  assert.equal(formWidgetFillable(widget({ fieldType: 'Tx', fieldName: 'locked', readOnly: true })), false);
  assert.equal(formWidgetFillable(widget({ fieldType: 'Tx', fieldName: 'ghost', hidden: true })), false);
  assert.equal(formWidgetFillable(widget({ fieldType: 'Tx', fieldName: 'open' })), true);
  assert.equal(formWidgetFromAnnotation({ subtype: 'Link', rect: [0, 0, 9, 9] }, toViewport), null);
});

test('an automatic font size follows the field height within readable bounds', () => {
  assert.equal(formWidgetFontSize({ fontSize: 0, h: 14 }), 14 * 0.68);
  assert.equal(formWidgetFontSize({ fontSize: 0, h: 60 }), 12);
  assert.equal(formWidgetFontSize({ fontSize: 0, h: 60, multiLine: true }), 10);
  assert.equal(formWidgetFontSize({ fontSize: 11, h: 60 }), 11);
});

test('entering the source value again is not a change', () => {
  const field = { name: 'name', sourceValue: 'Ada' };
  let values = formValuesWithChange({}, field, 'Grace');
  assert.deepEqual(values, { name: 'Grace' });
  assert.equal(formValueFor(values, field), 'Grace');
  assert.equal(hasFormValueChanges({ formValues: values }), true);
  values = formValuesWithChange(values, field, 'Ada');
  assert.deepEqual(values, {});
  assert.equal(formValueFor(values, field), 'Ada');
  assert.equal(hasFormValueChanges({ formValues: values }), false);
  assert.deepEqual(normalizeFormValues({ a: 'x', b: 3, '': 'y' }), { a: 'x' });
  assert.deepEqual(normalizeFormValues(null), {});
});

test('captions are read off the page: right of a check box, left of or above a text field', () => {
  const boxes = [
    { x: 60, y: 60, w: 8, h: 8, text: '2' },
    { x: 76, y: 60, w: 210, h: 8, text: 'Business name, if different from above.' },
    { x: 40, y: 100, w: 30, h: 9, text: 'Name:' },
    { x: 124, y: 140, w: 60, h: 8, text: 'C corporation' },
    { x: 20, y: 72, w: 6, h: 6, text: '–' },
  ];
  assert.equal(nearbyLabelForWidget({ kind: 'text', x: 60, y: 70, w: 400, h: 14 }, boxes), '2 Business name, if different from above');
  assert.equal(nearbyLabelForWidget({ kind: 'text', x: 76, y: 98, w: 200, h: 14 }, boxes), 'Name');
  assert.equal(nearbyLabelForWidget({ kind: 'checkbox', x: 110, y: 139, w: 10, h: 10 }, boxes), 'C corporation');
  // Numbering or a dash alone is not a caption.
  assert.equal(nearbyLabelForWidget({ kind: 'text', x: 30, y: 70, w: 20, h: 10 }, [boxes[4]]), '');
});

test('Tab order reads rows top to bottom, then left to right', () => {
  const order = sortWidgetsForTabOrder([
    { key: 'c', x: 10, y: 100, h: 12 }, { key: 'b', x: 200, y: 51, h: 12 }, { key: 'a', x: 10, y: 50, h: 12 },
  ]).map(entry => entry.key);
  assert.deepEqual(order, ['a', 'b', 'c']);
});

test('fields the panel cannot fill are classified instead of silently dropped', () => {
  const reason = annotation => nonFillableFormField({ subtype: 'Widget', rect: [100, 700, 300, 716], ...annotation })?.reason;
  // The D&D sheet's "CHARACTER IMAGE" image field is a push button.
  assert.equal(reason({ fieldType: 'Btn', pushButton: true, fieldName: 'CHARACTER IMAGE' }), 'button');
  assert.equal(reason({ fieldType: 'Sig', fieldName: 'Signature1' }), 'signature');
  assert.equal(reason({ fieldType: 'Tx', fieldName: 'locked', readOnly: true }), 'read-only');
  assert.equal(reason({ fieldType: 'Tx', fieldName: 'secret', hidden: true }), 'hidden');
  assert.equal(nonFillableFormField({ subtype: 'Link', fieldName: 'x' }), null);
  assert.equal(nonFillableFormField({ subtype: 'Widget', fieldType: 'Btn', pushButton: true, fieldName: '' }), null);
  assert.equal(nonFillableFormFieldDescription('button'), 'Button \u2013 not fillable here');
  assert.equal(nonFillableFormFieldDescription('unknown'), 'Not fillable here');
  // Every widget the form layer does not fill gets a row.
  for (const annotation of [
    { fieldType: 'Btn', pushButton: true, fieldName: 'b' },
    { fieldType: 'Sig', fieldName: 's' },
    { fieldType: 'Tx', fieldName: 'r', readOnly: true },
    { fieldType: 'Tx', fieldName: 'h', hidden: true },
  ]) {
    assert.equal(formWidgetFillable(widget(annotation)), false);
    assert.ok(nonFillableFormField({ subtype: 'Widget', ...annotation }));
  }
});

test('values queued while the session opens keep entry order and the last value per field', () => {
  const name = { name: 'name', sourceValue: '' };
  const agree = { name: 'agree', sourceValue: FORM_UNCHECKED };
  const color = { name: 'color', sourceValue: 'Red' };
  let queue = queueFormValue(undefined, name, 'First try');
  queue = queueFormValue(queue, agree, FORM_CHECKED);
  queue = queueFormValue(queue, color, 'Blue');
  queue = queueFormValue(queue, name, 'Grace Hopper');
  assert.deepEqual(queue.map(entry => [entry.name, entry.value]),
    [['agree', FORM_CHECKED], ['color', 'Blue'], ['name', 'Grace Hopper']]);
  assert.deepEqual(formValuesWithQueue({ other: 'kept', color: 'Green' }, queue),
    { other: 'kept', color: 'Blue', agree: FORM_CHECKED, name: 'Grace Hopper' });
  // Setting a field back to its source value removes the entered value.
  queue = queueFormValue(queue, color, 'Red');
  assert.deepEqual(formValuesWithQueue({ color: 'Green' }, queue), { agree: FORM_CHECKED, name: 'Grace Hopper' });
  assert.deepEqual(normalizeFormValueQueue([null, { name: '', value: 'x' }, { name: 'a', value: 1 }, { name: 'b', value: 'ok' }]),
    [{ name: 'b', value: 'ok' }]);
  assert.deepEqual(formValuesWithQueue({ a: 'b' }, undefined), { a: 'b' });
});

test('a date caret follows its component, numeric grouping is absent from the raw value', () => {
  const raw = '2026-12-09';
  assert.deepEqual(formRawRange('09.12.2026', raw, 2, 2), [10, 10]);
  assert.deepEqual(formRawRange('09.12.2026', raw, 3, 5), [5, 7]);
  assert.deepEqual(formRawRange('12/09/2026', raw, 6, 10), [0, 4]);
  assert.deepEqual(formRawRange('09.12.2026', raw, 10, 10), [4, 4]);
  assert.deepEqual(formRawRange('1.234,50 EUR', '1234.5', 2, 5), [1, 4]);
  assert.deepEqual(formRawRange('1.234,50 EUR', '1234.5', 6, 7), [5, 6]);
});

test('only a Format action requests raw focus and the model retains no script', () => {
  const field = { fieldType: 'Tx', fieldName: 'day', fieldValue: '2026-12-09' };
  const formatted = widget({ ...field, actions: { Format: ['AFDate_FormatEx("dd.mm.yyyy")'] } });
  assert.equal(formatted.hasFormatAction, true);
  assert.equal(JSON.stringify(formatted).includes('AFDate_FormatEx'), false);
  assert.equal(widget({ ...field, actions: { Keystroke: ['validate()'] } }).hasFormatAction, false);
  assert.equal(widget(field).hasFormatAction, false);
  assert.deepEqual(formRawRange('12/09/2026', field.fieldValue, 10, 10), [4, 4]);
  assert.deepEqual(formRawRange('12/09/2026', field.fieldValue, 0, 10), [0, 10]);
});

test('editable combo flag is set only for Combo + Edit (/Ff bit 19) and maps display/export/free values', () => {
  const options = [
    { exportValue: 'DE', displayValue: 'Deutschland' },
    { exportValue: 'AT', displayValue: 'Oesterreich' },
  ];
  const editable = widget({ fieldType: 'Ch', combo: true, fieldFlags: 0x60000, fieldName: 'land', fieldValue: ['DE'], options });
  const fixed = widget({ fieldType: 'Ch', combo: true, fieldFlags: 0x20000, fieldName: 'fest', fieldValue: ['DE'], options });
  const list = widget({ fieldType: 'Ch', combo: false, fieldFlags: 0x40000, fieldName: 'liste', fieldValue: ['DE'], options });
  assert.equal(editable.editable, true);
  assert.equal(editable.listBox, false);
  assert.equal(fixed.editable, false);
  assert.equal(fixed.listBox, false);
  assert.equal(list.editable, false);
  assert.equal(list.listBox, true);

  assert.equal(formComboDisplayValue(editable.options, 'DE'), 'Deutschland');
  assert.equal(formComboDisplayValue(editable.options, 'Schweiz'), 'Schweiz');
  assert.equal(formComboStoredValue(editable.options, 'Oesterreich'), 'AT');
  assert.equal(formComboStoredValue(editable.options, 'DE'), 'DE');
  assert.equal(formComboStoredValue(editable.options, 'Freier\nText'), 'Freier Text');
  assert.equal(formComboStoredValue(editable.options, ''), '');
  assert.equal(formComboOptionIndex(editable.options, 'AT'), 1);
  assert.equal(formComboOptionIndex(editable.options, 'Schweiz'), -1);
});

test('widget display rotation combines clockwise page /Rotate and counterclockwise /MK /R', () => {
  assert.equal(normalizeQuarterTurn(-90), 270);
  assert.equal(normalizeQuarterTurn(450), 90);
  assert.equal(formWidgetDisplayRotation(0, 0), 0);
  assert.equal(formWidgetDisplayRotation(90, 0), 90);
  assert.equal(formWidgetDisplayRotation(180, 0), 180);
  assert.equal(formWidgetDisplayRotation(270, 0), 270);
  assert.equal(formWidgetDisplayRotation(90, 90), 0);
  assert.equal(formWidgetDisplayRotation(0, 90), 270);
  assert.equal(formWidgetDisplayRotation(90, 180), 270);
  assert.equal(formWidgetDisplayRotation(270, 90), 180);

  const rotated = formWidgetFromAnnotation(
    { subtype: 'Widget', rect: [100, 700, 300, 716], fieldType: 'Ch', combo: true, fieldFlags: 0x60000, fieldName: 'q', rotation: 0 },
    rect => [0, 0, 16, 200],
    '',
    90,
  );
  assert.equal(rotated.rotation, 90);
  assert.equal(formWidgetFontSize({ fontSize: 0, w: 14, h: 200, rotation: 90 }), 14 * 0.68);
  assert.equal(formWidgetFontSize({ fontSize: 0, w: 14, h: 200, rotation: 270 }), 14 * 0.68);
  assert.equal(formWidgetFontSize({ fontSize: 0, w: 200, h: 14, rotation: 180 }), 14 * 0.68);
});
