// A dragged measurement is drawn by the browser from the operators its commit writes (model/appearance-svg.js), so it
// must understand every operator the writers use and keep the value readable.
import assert from 'node:assert/strict';
import test from 'node:test';
import { appearanceParts } from '../../../../../packages/pdf-editor/src/pdf-editor/model/appearance-svg.js';
import { measurementAppearance } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { shapeAppearance } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';

const KNOWN = new Set(['q', 'Q', 'cm', 'RG', 'rg', 'w', 'J', 'j', 'gs', 'm', 'l', 'c', 'h', 're', 'S', 'f', 'BT', 'ET', 'Tf', 'Tm', 'Tj']);
const points = [{ x: 100, y: 100 }, { x: 200, y: 120 }, { x: 260, y: 180 }];
const APPEARANCES = {
  ...Object.fromEntries(['bar', 'slash', 'arrow', 'dot', 'none'].map(ends => [`distance ${ends}`,
    measurementAppearance('distance', points.slice(0, 2), '4,50 m²', { ends, offset: 20, font: 'times' }, { rotation: 90 })])),
  chain: measurementAppearance('chain', points, ['1,00 m', '2,00 m'], { ends: 'dot' }),
  perimeter: measurementAppearance('perimeter', points, '12 m', {}),
  area: measurementAppearance('area', points, '3,2 m²', {}),
  polyline: shapeAppearance('polyline', points), polygon: shapeAppearance('polygon', points), cloud: shapeAppearance('cloud', points),
};

for (const [name, { content }] of Object.entries(APPEARANCES)) {
  test(`${name}: every operator is known and every painted path becomes a part`, () => {
    const operators = content.replace(/<[0-9a-f]*>/giu, ' ').split(/\s+/u).filter(token => /^[A-Za-z]+$/u.test(token));
    assert.deepEqual([...new Set(operators)].filter(operator => !KNOWN.has(operator)), []);
    const parts = appearanceParts(content);
    assert.equal(parts.filter(part => part.d).length, operators.filter(operator => operator === 'S' || operator === 'f').length);
    assert.equal(parts.filter(part => part.text != null).length, operators.filter(operator => operator === 'Tj').length);
    for (const part of parts) assert.doesNotMatch(JSON.stringify(part), /NaN|undefined/u);
  });
}

test('the value, its colour, the white casing and the fill opacity come along', () => {
  const parts = appearanceParts(APPEARANCES['distance bar'].content);
  assert.equal(parts.at(-1).text, '4,50 m²');
  assert.equal(parts.at(-1).font, 'TiRo');
  assert.equal(parts.at(-1).fill, 'rgb(224 49 49)');
  assert.equal(parts[0].stroke, 'rgb(255 255 255)');
  assert.equal(parts[0].width, 3);
  assert.equal(parts.find(part => part.fill === 'rgb(255 255 255)').fillOpacity, 0.92);
  assert.equal(appearanceParts(APPEARANCES.area.content)[0].fillOpacity, 0.14);
});
