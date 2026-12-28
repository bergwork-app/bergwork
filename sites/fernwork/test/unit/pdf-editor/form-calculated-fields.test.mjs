import assert from 'node:assert/strict';
import test from 'node:test';

import { pdfHasCalculatedFields } from '../../../../../packages/pdf-editor/src/pdf-editor/model/form-fields.js';

const pdf = ({ order = null, fields = null, failing = false } = {}) => ({
  getCalculationOrderIds: async () => { if (failing) throw new Error('broken'); return order; },
  getFieldObjects: async () => { if (failing) throw new Error('broken'); return fields; },
});

test('a calculation order or a Calculate action means calculated fields', async () => {
  assert.equal(await pdfHasCalculatedFields(pdf({ order: ['12R'] })), true);
  assert.equal(await pdfHasCalculatedFields(pdf({ fields: { summe: [{ actions: { Calculate: ['AFSimple_Calculate("SUM", ["a"])'] } }] } })), true);
});

test('fields without Calculate, no fields, no document or a failing reader mean none', async () => {
  assert.equal(await pdfHasCalculatedFields(pdf({ order: [], fields: { zahl: [{ actions: { Format: ['AFNumber_Format(2)'] } }] } })), false);
  assert.equal(await pdfHasCalculatedFields(pdf()), false);
  assert.equal(await pdfHasCalculatedFields(null), false);
  assert.equal(await pdfHasCalculatedFields(pdf({ failing: true })), false);
  assert.equal(await pdfHasCalculatedFields({}), false);
});
