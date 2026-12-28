import assert from 'node:assert/strict';
import test from 'node:test';
import { textItemsWithPastPageText, textRunTouchesPage } from '../../../../../packages/pdf-editor/src/pdf-editor/model/text-past-page.js';

const page = { width: 600, height: 400 };
const tools = {
  displayRect: rect => rect,
  itemFromObject: object => ({ id: `native:${object.stableId}`, str: object.text, sourceX: object.bbox.x }),
  ownedElsewhere: () => false,
};
const run = (str, x, w, y = 100, h = 20, extra = {}) => ({ id: str, str, sourceX: x, sourceY: y, sourceW: w, sourceH: h,
  sourceAngle: 0, sourceBaselineX: x, inlineSize: w, sourceInlineSize: w, x, y, w, h, ...extra });
const object = (text, x, w, y = 100, h = 20, extra = {}) => ({ typeName: 'text', stableId: text, text, bbox: { x, y, w, h }, ...extra });
const apply = (runs, objects) => textItemsWithPastPageText(runs, objects, page, tools);

test('a page without text past its edge keeps the same array', () => {
  const runs = [run('Hello', 100, 50)];
  assert.equal(apply(runs, [object('Hello', 100, 50)]), runs);
});

test('a line cut at the right edge gets its whole text and width', () => {
  const [line] = apply([run('LARGE HEA', 350, 255)], [object('LARGE HEADLINE', 350, 370)]);
  assert.equal(line.str, 'LARGE HEADLINE');
  assert.equal(line.sourceW, 370);
  assert.equal(line.inlineSize, 370);
  assert.deepEqual([line.x, line.y, line.w, line.h], [350, 100, 370, 20]);
  assert.equal(line.id, 'LARGE HEA', 'the item keeps its identity');
});

test('a line cut at the left edge also moves its start', () => {
  const [line] = apply([run('HEADLINE', 2, 200)], [object('LARGE HEADLINE', -150, 352)]);
  assert.equal(line.str, 'LARGE HEADLINE');
  assert.equal(line.sourceX, -150);
  assert.equal(line.sourceBaselineX, -150);
});

test('words past the edge in objects of their own join the line', () => {
  const [line] = apply([run('There should', 480, 118)], [
    object('There', 480, 50), object(' ', 530, 5), object('should', 535, 63),
    object(' ', 598, 5), object('be', 603, 20), object(' ', 623, 5), object('one', 628, 30),
  ]);
  assert.equal(line.str, 'There should be one');
  assert.equal(line.sourceW, 178);
});

test('a neighbour on the same line stays out of a run that does not reach the edge', () => {
  const runs = [run('Left cell', 40, 80), run('Right', 560, 40)];
  const next = apply(runs, [object('Left cell', 40, 80), object('Right cell text', 560, 120)]);
  assert.equal(next[0], runs[0]);
  assert.equal(next[1].str, 'Right cell text');
});

test('other text on the line is not swallowed when the run is not part of it', () => {
  const runs = [run('Alpha', 550, 45)];
  assert.equal(apply(runs, [object('Beta gamma', 550, 100)]), runs);
});

test('a line PDF.js dropped because its baseline is off the page comes back', () => {
  const next = apply([run('Kept', 100, 50)], [object('Kept', 100, 50), object('Below', 100, 80, 390, 20)]);
  assert.equal(next.length, 2);
  assert.equal(next[1].id, 'native:Below');
});

test('text wholly off the page stays out, and invisible text too', () => {
  const runs = [run('Kept', 100, 50)];
  assert.equal(apply(runs, [object('Kept', 100, 50), object('Printer mark', 700, 80)]), runs);
  assert.equal(apply(runs, [object('Kept', 100, 50), object('OCR', 590, 80, 200, 20, { renderMode: 3 })]), runs);
});

test('the side still on the page keeps its text origin', () => {
  const [line] = apply([run('LARGE HEA', 353, 252)], [object('LARGE HEADLINE', 350, 370)]);
  assert.equal(line.sourceX, 353);
  assert.equal(line.sourceW, 367);
});

test('a dropped line an edit already shows gets no second box', () => {
  const runs = [run('Kept', 100, 50)];
  const objects = [object('Kept', 100, 50), object('Moved line', 590, 80, 200)];
  assert.equal(textItemsWithPastPageText(runs, objects, page, { ...tools, ownedElsewhere: item => item.text === 'Moved line' }), runs);
});

test('a whole line stays as it is', () => {
  const runs = [run('LARGE HEADLINE', 350, 370)];
  assert.equal(apply(runs, [object('LARGE HEADLINE', 350, 370)]), runs);
});

test('a complete slanted run crossing the page has only one box', () => {
  const runs = [run('Slanted', 500, 140, 180, 90, { sourceAngle: 0.5 })];
  assert.equal(apply(runs, [object('Slanted', 501, 136, 182, 85)]), runs);
});

test('a rotated printer mark can miss a corner even though its bounding box overlaps the sheet', () => {
  const box = { x: 570, y: -70, w: 80, h: 80, angle: Math.PI / 4,
    quad: [{ x: 580, y: -70 }, { x: 650, y: 0 }, { x: 640, y: 10 }, { x: 570, y: -60 }] };
  assert.equal(textRunTouchesPage(box, page), false);
  assert.equal(textRunTouchesPage({ ...box, x: box.x - 60, quad: box.quad.map(p => ({ ...p, x: p.x - 60 })) }, page), true);
  assert.equal(textRunTouchesPage({ ...box, x: 620 }, page), false);
});
