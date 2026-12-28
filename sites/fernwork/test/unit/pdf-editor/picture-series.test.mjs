import assert from 'node:assert/strict';
import test from 'node:test';

import { differing, judgeSeries, seriesTable } from '../../support/picture-series.mjs';

const frame = (from, off, moved, quiet = true) => ({ from, to: from + 50, off, moved, quiet });

test('a wrong picture while the editor says it is done is counted, an old or an announced one is not', () => {
  const seen = judgeSeries([frame(0, 900, 0), frame(100, 500, 700, false), frame(200, 500, 700), frame(300, 400, 600), frame(400, 0, 900), frame(500, 3, 900)]);
  assert.deepEqual(seen.kinds, ['alt', 'falsch', 'falsch', 'falsch', 'richtig', 'richtig']);
  assert.equal(seen.richtig_ab, 400);
  assert.equal(seen.falsch_ms, 300);
  assert.equal(seen.alt_ms, 100);
  assert.equal(seen.fertig_aber_falsch, 2);
  assert.deepEqual(seen.fertig_aber_falsch_von_bis, [200, 350]);
});

test('right from the first picture on, right only for a moment, never right', () => {
  assert.equal(judgeSeries([frame(0, 0, 900), frame(100, 0, 900)]).richtig_ab, 0);
  assert.equal(judgeSeries([frame(0, 0, 900), frame(100, 500, 700), frame(200, 0, 900)]).richtig_ab, 200);
  assert.equal(judgeSeries([frame(0, 500, 700), frame(100, 500, 700)]).richtig_ab, null);
});

test('pictures of another size are different, small steps of grey are not', () => {
  assert.equal(differing({ w: 2, h: 1, g: [0, 200] }, { w: 1, h: 2, g: [0, 200] }), Infinity);
  assert.equal(differing({ w: 2, h: 1, g: [0, 200] }, { w: 2, h: 1, g: [30, 100] }), 1);
});

test('the table shows every run of both states and says what was not measured', () => {
  const run = { line: 'marathon', op: 'space', ...judgeSeries([frame(0, 500, 700), frame(1000, 0, 900)]), wie_gespeichert: true, beendet: true };
  const table = seriesTable([[run, { ...run, richtig_ab: 6000 }], [{ line: 'marathon', op: 'space', fehlt: 'failed' }]]);
  assert.match(table, /vorher .*nach 1\.0 \/ 6\.0 s.*falsch: 0\.0–0\.1 s/);
  assert.match(table, /nachher {2}nicht gemessen \(failed\)/);
});
