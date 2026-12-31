// Selection follows the shape (PDF-A16) and objects stacked at one point (PDF-A17), pure parts: the turned frame of a
// path whose points are turned, the frame from a turned matrix, the angle chip text, the one hit rule (text, then
// strokes, then areas, the smallest area first, page-sized objects never a click target), Alt+click cycling, and the
// stack blocks' contracts (StackSwitcher only for two or more objects, ↑/↓ never wrap; ContextCard needs a label).
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

import {
  convexHull, formatTurn, matrixFrameQuad, minimumAreaRectangle, orientedPathFrame, pointsFromSvgPath, polygonArea,
  quadTopEdgeAngle,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/selection-shape.js';
import {
  stackCandidate,
  clickTarget, clickTargetWithoutPaint, cycleIndex, describePathGeometry, onShapeInk, pathOutlineIsLine, polylineMetrics, rankStackCandidates, stableStackKeys,
  svgPathPolylines,
} from '../../../../../packages/pdf-editor/src/pdf-editor/interaction/selection-stack.js';

const near = (a, b, tolerance = 1e-6) => Math.abs(a - b) <= tolerance;
const rotate = (point, angle) => {
  const r = angle * Math.PI / 180;
  return { x: point.x * Math.cos(r) - point.y * Math.sin(r), y: point.x * Math.sin(r) + point.y * Math.cos(r) };
};

test('the smallest turned rectangle of a turned band is the band itself, top edge up and left to right', () => {
  const band = [{ x: -130, y: -13 }, { x: 130, y: -13 }, { x: 130, y: 13 }, { x: -130, y: 13 }]
    .map(point => rotate(point, 32)).map(point => ({ x: point.x + 300, y: point.y + 200 }));
  const rect = minimumAreaRectangle(band);
  assert.ok(near(rect.area, 260 * 26, 1e-3), `area ${rect.area}`);
  assert.ok(near(rect.angle, 32, 1e-6), `angle ${rect.angle}`);
  const [bl, br, tr, tl] = rect.corners;
  assert.ok(tl.x < tr.x && bl.x < br.x, 'top edge runs left to right');
  assert.ok((tl.y + tr.y) / 2 < (bl.y + br.y) / 2, 'top edge is above the bottom edge');
  assert.ok(near(quadTopEdgeAngle(rect.corners), 32, 1e-6));
});

test('a turned path gets a turned frame; an upright or nearly box-filling path keeps its upright box', () => {
  const band = [{ x: -130, y: -13 }, { x: 130, y: -13 }, { x: 130, y: 13 }, { x: -130, y: 13 }]
    .map(point => rotate(point, -32));
  const xs = band.map(point => point.x); const ys = band.map(point => point.y);
  const box = { w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
  const local = band.map(point => ({ x: point.x - Math.min(...xs), y: point.y - Math.min(...ys) }));
  const frame = orientedPathFrame(local, box);
  assert.ok(frame, 'turned band gets a frame');
  assert.equal(frame.quad.length, 4);
  assert.ok(polygonArea(frame.quad) < box.w * box.h * 0.4);
  // Upright rectangle: no turned frame.
  assert.equal(orientedPathFrame([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 50 }, { x: 0, y: 50 }], { w: 100, h: 50 }), null);
  // A ring of points filling its box: the box is good enough.
  const circle = Array.from({ length: 36 }, (_, i) => ({ x: 50 + 50 * Math.cos(i * Math.PI / 18), y: 50 + 50 * Math.sin(i * Math.PI / 18) }));
  assert.equal(orientedPathFrame(circle, { w: 100, h: 100 }), null);
});

test('SVG path points include every anchor and control point', () => {
  assert.deepEqual(pointsFromSvgPath('M 0 0 L 10 5 C 1 2 3 4 5 6 Z'), [
    { x: 0, y: 0 }, { x: 10, y: 5 }, { x: 1, y: 2 }, { x: 3, y: 4 }, { x: 5, y: 6 },
  ]);
  assert.equal(convexHull([{ x: 0, y: 0 }, { x: 1, y: 1 }, { x: 2, y: 2 }]).length, 2, 'collinear points have no area');
});

test('a turned matrix gives the turned frame of its object inside the upright box', () => {
  // A 100 × 50 rectangle turned by 40° (PDF y up).
  const r = 40 * Math.PI / 180;
  const m = { a: Math.cos(r), b: Math.sin(r), c: -Math.sin(r), d: Math.cos(r) };
  const w = 100 * Math.cos(r) + 50 * Math.sin(r);
  const h = 100 * Math.sin(r) + 50 * Math.cos(r);
  const quad = matrixFrameQuad(m, { w, h });
  assert.ok(quad);
  const side = (a, b) => Math.hypot(b.x - a.x, b.y - a.y);
  assert.ok(near(side(quad[0], quad[1]), 100, 1e-6) && near(side(quad[1], quad[2]), 50, 1e-6));
  for (const point of quad) assert.ok(point.x > -1e-6 && point.x < w + 1e-6 && point.y > -1e-6 && point.y < h + 1e-6);
  assert.equal(matrixFrameQuad({ a: 1, b: 0, c: 0, d: 1 }, { w: 10, h: 10 }), null, 'upright');
  assert.equal(matrixFrameQuad({ a: 1, b: 0.5, c: 0, d: 1 }, { w: 10, h: 10 }), null, 'skewed');
});

test('the angle chip reads -180 < a ≤ 180 with one decimal', () => {
  assert.equal(formatTurn(28), '28.0°');
  assert.equal(formatTurn(-45), '-45.0°');
  assert.equal(formatTurn(190), '-170.0°');
  assert.equal(formatTurn(-0.01), '0.0°');
  assert.equal(formatTurn(180), '180.0°');
});

test('the hit rule: text under the pointer, a line near it (nearest), then the smallest area, page-sized objects last', () => {
  const ranked = rankStackCandidates([
    { key: 'scan', paint: 5, background: true, stroke: false, area: 1e6 },
    { key: 'area-big', paint: 0, stroke: false, area: 9000 },
    { key: 'area-mid', paint: 1, stroke: false, area: 300 },
    { key: 'line-far', paint: 2, stroke: true, distance: 5 },
    { key: 'line-near', paint: 3, stroke: true, distance: 1.5 },
    { key: 'area-small', paint: 4, stroke: false, area: 200 },
  ]);
  assert.deepEqual(ranked.map(candidate => candidate.key), ['line-near', 'line-far', 'area-small', 'area-mid', 'area-big', 'scan']);
  assert.equal(clickTarget(ranked).key, 'line-near');
  // A label on a pipe (dense plan A: "DA 200 PVC" over 28 strokes within 2 px): the label takes the click.
  const label = rankStackCandidates([
    { key: 'pipe', paint: 1, stroke: true, distance: 1 },
    { key: 'label', paint: 0, text: true, stroke: false, area: 331 },
  ]);
  assert.equal(clickTarget(label).key, 'label');
  assert.equal(clickTarget([{ key: 'scan', background: true }]), null, 'a page-sized object is never a click target');
  // Ties keep the paint order (topmost first).
  assert.deepEqual(rankStackCandidates([{ key: 'b', paint: 1, area: 10 }, { key: 'a', paint: 0, area: 10 }]).map(c => c.key), ['a', 'b']);
});

test('a Comment marker over a line takes the click before the text under it', () => {
  const ranked = rankStackCandidates([
    { key: 'line', paint: 0, text: true, stroke: false, area: 4000 },
    { key: 'comment', paint: 1, marker: true, stroke: false, area: 400 },
    { key: 'fill', paint: 2, stroke: false, area: 300 },
  ]);
  assert.deepEqual(ranked.map(candidate => candidate.key), ['comment', 'line', 'fill']);
  assert.equal(clickTarget(ranked).key, 'comment');
});

test('text before the areas: a click on a long label takes the label, not the small fill behind it', () => {
  // A one-line label (260 × 24 px) over a 62 × 75 px cell of a photograph-like checkerboard (drag fixture, PDF-T1).
  const ranked = rankStackCandidates([
    { key: 'label', paint: 0, text: true, stroke: false, area: 6240 },
    { key: 'cell', paint: 1, stroke: false, area: 4354 },
    { key: 'line', paint: 2, stroke: true, distance: 3 },
  ]);
  assert.deepEqual(ranked.map(candidate => candidate.key), ['label', 'line', 'cell']);
});

test('areas of one size go by paint order: a created image over its own page copy, 80 × 80 against 80 × 79.98 px', () => {
  const ranked = rankStackCandidates([
    { key: 'page-copy', paint: 1, stroke: false, area: 6399 },
    { key: 'annotation', paint: 0, stroke: false, area: 6400 },
    { key: 'photo', paint: 2, stroke: false, area: 96960 },
  ]);
  assert.deepEqual(ranked.map(candidate => candidate.key), ['annotation', 'page-copy', 'photo']);
  // Clearly smaller still wins below a larger topmost area.
  assert.deepEqual(rankStackCandidates([{ key: 'zone', paint: 0, area: 15400 }, { key: 'manhole', paint: 1, area: 256 }])
    .map(candidate => candidate.key), ['manhole', 'zone']);
});

// XC-6: before a dense page is inspected only the objects under a click are on it, in another paint order than the
// whole page paints them; their target counts only where no tie of the hit rule is broken by paint.
test('a click target decided without paint: a smaller area, the nearest line or text; not two areas of one size', () => {
  const ranked = candidates => rankStackCandidates(candidates);
  assert.equal(clickTargetWithoutPaint(ranked([])), true, 'nothing under the click');
  assert.equal(clickTargetWithoutPaint(ranked([{ key: 'page', paint: 0, area: 1e6, background: true }])), true);
  assert.equal(clickTargetWithoutPaint(ranked([{ key: 'big', paint: 0, area: 400 }, { key: 'small', paint: 1, area: 100 }])), true);
  assert.equal(clickTargetWithoutPaint(ranked([{ key: 'a', paint: 0, area: 100 }, { key: 'b', paint: 1, area: 103 }])), false,
    'two areas within the same-size ratio go by paint order');
  assert.equal(clickTargetWithoutPaint(ranked([
    { key: 'near', paint: 1, stroke: true, distance: 1, area: 0 }, { key: 'far', paint: 0, stroke: true, distance: 4, area: 0 },
    { key: 'fill', paint: 2, area: 50 },
  ])), true);
  assert.equal(clickTargetWithoutPaint(ranked([
    { key: 'a', paint: 1, stroke: true, distance: 2, area: 0 }, { key: 'b', paint: 0, stroke: true, distance: 2, area: 0 },
  ])), false, 'two lines at the same distance go by paint order');
  assert.equal(clickTargetWithoutPaint(ranked([
    { key: 'label', paint: 3, text: true, area: 300 }, { key: 'a', paint: 0, area: 100 }, { key: 'b', paint: 1, area: 100 },
  ])), true, 'text wins over areas whatever their order');
});

test('the edge of a filled area is no line; a stroke, an open path or a filled sliver is', () => {
  const cell = polylineMetrics(svgPathPolylines('M 0 0 L 62 0 L 62 75 L 0 75 Z'), { x: 57, y: 30 });
  assert.ok(near(cell.distance, 5) && near(cell.perimeter, 274));
  assert.equal(pathOutlineIsLine({ filled: true }, cell), false, 'inside a fill, 5 px from its edge');
  assert.equal(pathOutlineIsLine({ filled: true, stroked: true }, cell), true, 'the same area with a border');
  assert.equal(pathOutlineIsLine({}, cell), true, 'an unfilled outline');
  // A road edge exported as a 3 px wide filled polygon, turned: it is drawn linework.
  const sliver = polylineMetrics(svgPathPolylines('M 0 0 L 200 200 L 202 198 L 2 -2 Z'), { x: 100, y: 99 });
  assert.equal(pathOutlineIsLine({ filled: true }, sliver), true);
});

test('distance to a path and its enclosed area come from its subpaths', () => {
  const lines = svgPathPolylines('M 0 0 L 100 0 L 100 50 L 0 50 Z M 200 0 C 210 0 220 0 230 0');
  assert.equal(lines.length, 2);
  assert.equal(lines[0].closed, true);
  assert.deepEqual(lines[1].points, [{ x: 200, y: 0 }, { x: 230, y: 0 }]);
  const inside = polylineMetrics(lines, { x: 50, y: 25 });
  assert.ok(near(inside.distance, 25) && near(inside.area, 5000));
  assert.ok(near(polylineMetrics(lines, { x: 50, y: 48 }).distance, 2), 'near the closing edge');
});

test('Alt+click cycles down and wraps, Shift goes up; a re-read keeps the order of the same objects', () => {
  assert.equal(cycleIndex(3, 0, 1), 1);
  assert.equal(cycleIndex(3, 2, 1), 0);
  assert.equal(cycleIndex(3, 0, -1), 2);
  assert.equal(cycleIndex(3, -1, 1), 0);
  assert.equal(cycleIndex(0, 0, 1), -1);
  assert.deepEqual(stableStackKeys(['b', 'a', 'c'], ['a', 'b', 'c']), ['a', 'b', 'c']);
  assert.deepEqual(stableStackKeys(['b', 'd'], ['a', 'b']), ['b', 'd']);
});

test('a path is named from its geometry (never just "Shape") with its size or length in paper millimetres', () => {
  assert.deepEqual(describePathGeometry('M 0 0 L 72 0'), { name: 'Line', detail: '25.4 mm' });
  assert.equal(describePathGeometry('M 0 0 L 10 10 L 20 0').name, 'Polyline');
  assert.equal(describePathGeometry('M 0 0 C 10 10 20 10 30 0').name, 'Curve');
  assert.deepEqual(describePathGeometry('M 0 80 L 0 0 L 120 0 L 120 80 Z', { filled: true }), { name: 'Rectangle', detail: '42.3 × 28.2 mm' });
  // A turned rectangle is still a rectangle.
  assert.equal(describePathGeometry('M 0 0 L 100 50 L 75 100 L -25 50 Z').name, 'Rectangle');
  assert.equal(describePathGeometry('M 0 0 L 100 0 L 50 50 Z', { filled: true }).name, 'Area');
  assert.equal(describePathGeometry('M 0 0 L 100 0 L 50 50 Z').name, 'Polygon');
  assert.equal(describePathGeometry('M 0 0 C 0 10 10 10 10 0 C 10 -10 0 -10 0 0 Z').name, 'Round shape');
  assert.equal(describePathGeometry('M 0 0 L 10 0 M 0 5 L 10 5').name, '2 lines');
});

/** The blocks bundled for Node with React from the editor package, rendered with react-dom/server. */
async function loadBlocks() {
  const editor = fileURLToPath(new URL('../../../../../packages/pdf-editor/', import.meta.url));
  const { build } = createRequire(path.join(editor, 'package.json'))('esbuild');
  const entry = `
    export * from ${JSON.stringify(path.join(editor, 'src/pdf-editor/ui/index.js'))};
    export { createElement as h } from 'react';
    export { renderToStaticMarkup } from 'react-dom/server';
  `;
  const result = await build({ stdin: { contents: entry, resolveDir: editor, loader: 'js' }, bundle: true, write: false,
    platform: 'node', format: 'esm', jsx: 'automatic', loader: { '.js': 'jsx' }, logLevel: 'silent',
    banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" } });
  const dir = mkdtempSync(path.join(os.tmpdir(), 'pdf-ui-stack-'));
  const file = path.join(dir, 'blocks.mjs');
  writeFileSync(file, result.outputFiles[0].text);
  try { return await import(pathToFileURL(file).href); } finally { rmSync(dir, { recursive: true, force: true }); }
}

const blocks = loadBlocks();
const ITEMS = [{ key: 'a', label: '“GA”', type: 'Text' }, { key: 'b', label: 'Garage', type: 'Shape' }, { key: 'c', label: 'Area', type: 'Shape' }];

test('StackSwitcher: only for two or more objects; ↑ off on the top object, ↓ off on the bottom one; no "click" on touch', async () => {
  const { StackSwitcher, StackList, h, renderToStaticMarkup } = await blocks;
  assert.equal(renderToStaticMarkup(h(StackSwitcher, { items: ITEMS.slice(0, 1), index: 0, onPick() {} })), '');
  const top = renderToStaticMarkup(h(StackSwitcher, { items: ITEMS, index: 0, onPick() {} }));
  assert.match(top, /aria-label="Object above"[^>]*disabled/);
  assert.doesNotMatch(top, /aria-label="Object below"[^>]*disabled/);
  assert.match(top, /1 \/ 3/);
  const bottom = renderToStaticMarkup(h(StackSwitcher, { items: ITEMS, index: 2, onPick() {} }));
  assert.match(bottom, /aria-label="Object below"[^>]*disabled/);
  const touch = renderToStaticMarkup(h(StackSwitcher, { items: ITEMS, index: 1, onPick() {}, compact: true, shortcuts: false }));
  assert.doesNotMatch(touch, /click/i, 'touch texts never say click');
  const list = renderToStaticMarkup(h(StackList, { items: ITEMS, index: 1, title: 'At this point (3)', onPick() {} }));
  assert.equal((list.match(/role="menuitemradio"/g) || []).length, 3);
  assert.match(list, /aria-checked="true"[^>]*>.*Garage/s);
});

test('ContextCard needs a label and shows its head, stack and tool row', async () => {
  const { ContextCard, h, renderToStaticMarkup } = await blocks;
  const html = renderToStaticMarkup(h(ContextCard, { inline: true, label: 'Selection', title: 'Garage', stack: h('span', null, 'STACK'), row: h('span', null, 'TOOLS') }));
  assert.match(html, /aria-label="Selection"/);
  assert.match(html, /Garage/);
  assert.match(html, /STACK/);
  assert.match(html, /TOOLS/);
  assert.match(html, /aria-label="Show properties"/);
  const drilled = renderToStaticMarkup(h(ContextCard, { inline: true, label: 'Selection', title: 'Garage', drill: { id: 'opacity', title: 'Opacity', onBack() {} } }));
  assert.match(drilled, /data-drill="opacity"/);
  assert.match(drilled, /aria-label="Back"/);
});

test('the typing bar keeps Save and Done outside the tools that scroll', async () => {
  const { ContextCard, h, renderToStaticMarkup } = await blocks;
  const card = props => renderToStaticMarkup(h(ContextCard, { inline: true, label: 'Selection', lead: h('i', null, 'SAVE'), row: h('i', null, 'TOOLS'), ...props }));
  assert.match(card({ onDone() {} }), /oo-ui-card-lead"><i>SAVE<\/i><\/span><div class="oo-ui-card-tools"><i>TOOLS<\/i><\/div><button[^>]*oo-ui-card-done/);
  assert.doesNotMatch(card({}), /SAVE/, 'only while writing');
});


test('a drawn shape wins on its own ink over the text below it, beside it the text does', () => {
  const rect = { type: 'rect', x: 100, y: 100, w: 80, h: 40, strokeWidth: 2, fillEnabled: false };
  assert.equal(onShapeInk(rect, { x: 140, y: 103 }, 3), true);
  assert.equal(onShapeInk(rect, { x: 140, y: 120 }, 3), false); // inside an unfilled one
  assert.equal(onShapeInk({ ...rect, fillEnabled: true }, { x: 140, y: 120 }, 3), true);
  assert.equal(onShapeInk({ ...rect, strokeEnabled: false }, { x: 140, y: 100 }, 3), false);
  // Turned by 90° about its centre: the ink turns with it.
  assert.equal(onShapeInk({ ...rect, angle: Math.PI / 2 }, { x: 140, y: 80 }, 3), true);
  assert.equal(onShapeInk({ ...rect, angle: Math.PI / 2 }, { x: 100, y: 120 }, 3), false);
  // An ellipse has no ink in its box's corner; an arrow only along its line.
  assert.equal(onShapeInk({ ...rect, type: 'ellipse', fillEnabled: true }, { x: 102, y: 102 }, 1), false);
  assert.equal(onShapeInk({ ...rect, type: 'arrow', x1: 0, y1: 0, x2: 80, y2: 40 }, { x: 140, y: 120 }, 3), true);
  assert.equal(onShapeInk({ type: 'highlight', x: 0, y: 0, w: 10, h: 10, fillEnabled: true }, { x: 5, y: 5 }, 3), false);
  const text = { key: 'line', text: true, area: 100, paint: 0 };
  assert.equal(clickTarget(rankStackCandidates([text, { key: 'shape', ink: true, area: 900, paint: 1 }])).key, 'shape');
  assert.equal(clickTarget(rankStackCandidates([text, { key: 'shape', ink: false, area: 900, paint: 1 }])).key, 'line');
});

test('a redaction mark takes the click before the line it lies on, whoever set it; a text box painted over it goes first', () => {
  const node = (key, classes, layer) => ({ pdfPaintLayer: layer, classList: { contains: name => classes.split(' ').includes(name) }, getAttribute: name => (name === 'data-selection-key' ? key : null),
    querySelector: () => null, getBoundingClientRect: () => ({ width: 40, height: 10 }) });
  const hit = (...nodes) => clickTarget(rankStackCandidates(nodes.map((item, paint) => stackCandidate(item, { x: 5, y: 5 }, paint)))).key;
  const line = node('line', 'oo-pdf-textbox'), mark = node('mark', 'oo-pdf-object type-redact', 20);
  assert.equal(hit(mark, line), 'mark');
  assert.equal(hit(line, mark), 'mark');
  assert.equal(hit(node('box', 'oo-pdf-object type-text', 21), mark, line), 'box');
  assert.equal(hit(node('highlight', 'oo-pdf-object type-highlight', 20), line), 'line');
});

test('a text box painted over a drawn shape takes the click on its fill; one painted under it does not', () => {
  // `layer`: the paint order of the page's annotations (a selected object is raised on screen, `paint` says that).
  const box = { key: 'box', text: true, area: 4000, layer: 2, paint: 1 };
  const shape = { key: 'shape', ink: true, area: 90_000, layer: 1, paint: 0 };
  const pageText = { key: 'line', text: true, area: 300, paint: 2 };
  assert.deepEqual(rankStackCandidates([shape, box, pageText]).map(candidate => candidate.key), ['box', 'shape', 'line']);
  assert.deepEqual(rankStackCandidates([shape, { ...box, layer: 0.5 }]).map(candidate => candidate.key), ['shape', 'box']);
  // Between two shapes: under the upper one, over the lower one.
  const upper = { key: 'upper', ink: true, area: 900, layer: 3, paint: -1 };
  assert.deepEqual(rankStackCandidates([shape, box, upper]).map(candidate => candidate.key), ['upper', 'box', 'shape']);
});

test('invisible text under a scan comes after every text that is seen, whatever its size', () => {
  const box = { key: 'annotation:box', paint: 0, text: true, area: 2400 };
  const small = { key: 'text:scan', paint: 1, text: true, invisible: true, area: 300 };
  assert.deepEqual(rankStackCandidates([small, box]).map(candidate => candidate.key), ['annotation:box', 'text:scan']);
  assert.equal(clickTarget(rankStackCandidates([small])).key, 'text:scan', 'alone it stays a click away');
  assert.equal(clickTargetWithoutPaint(rankStackCandidates([small, box])), true);
  assert.equal(rankStackCandidates([{ ...small, invisible: false }, box])[0].key, 'text:scan', 'among seen texts the smallest still wins');
});

test('a text box of ours lies over the page: it takes the press before a smaller text of the page, and the topmost box before the smaller one', () => {
  const small = { key: 'page text', text: true, area: 300, layer: 0, paint: 1 }, tiny = { key: 'smaller page text', text: true, area: 200, layer: 0, paint: 3 };
  const box = { key: 'box', text: true, own: true, area: 9000, layer: 2, paint: 0 }, under = { key: 'box under it', text: true, own: true, area: 4000, layer: 1, paint: 2 };
  // One written into the page itself has no layer: it lies over the page's text, under the boxes above the page.
  const inPage = { key: 'box in the page', text: true, own: true, area: 5000, layer: 0, paint: 4 };
  assert.deepEqual(rankStackCandidates([small, tiny, inPage, under, box]).map(candidate => candidate.key), ['box', 'box under it', 'box in the page', 'smaller page text', 'page text']);
  // A selected object is raised on screen; what lies on top stays what it was.
  assert.equal(rankStackCandidates([{ ...under, paint: -5 }, box])[0].key, 'box');
  // An outline or a drawn shape on its ink keeps its own rule.
  assert.equal(rankStackCandidates([box, { key: 'shape', ink: true, area: 90_000, layer: 3, paint: 9 }])[0].key, 'shape');
});
