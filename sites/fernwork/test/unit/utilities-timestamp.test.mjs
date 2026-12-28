import assert from 'node:assert/strict';
import test from 'node:test';

import {
  dayOfYearFromParts,
  isoWeekFromParts,
  zonedDateTimeCandidates,
} from '../../tools/js/utilities-core.js';

test('calculates ISO week years at known boundaries', () => {
  assert.equal(isoWeekFromParts(1970, 1, 1), '1970-W01');
  assert.equal(isoWeekFromParts(2021, 1, 1), '2020-W53');
  assert.equal(isoWeekFromParts(2024, 12, 31), '2025-W01');
  assert.equal(isoWeekFromParts(2026, 3, 29), '2026-W13');
  assert.equal(dayOfYearFromParts(2024, 12, 31), 366);
});

test('detects DST gaps and both occurrences of repeated local times', () => {
  assert.deepEqual(zonedDateTimeCandidates('2026-03-29T02:30:00', 'Europe/Berlin'), []);
  const repeated = zonedDateTimeCandidates('2026-10-25T02:30:00', 'Europe/Berlin');
  assert.equal(repeated.length, 2);
  assert.equal(repeated[0].toISOString(), '2026-10-25T00:30:00.000Z');
  assert.equal(repeated[1].toISOString(), '2026-10-25T01:30:00.000Z');
});
