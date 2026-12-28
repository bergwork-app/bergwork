// How far PDFium paints line endings and cloud edges, and that no frame Fernwork writes cuts them off (seen 2026-12-23 in the
// pictures of saved files: a cloud without its outer arcs, a reversed arrow cut in half; every entry was right).
import assert from 'node:assert/strict';
import test from 'node:test';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { paintedReach } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/foreign-appearance.js';
import { shapeWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { pageMarkupDataFromNative } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-page-markup.js';

const SIZE = 400, WIDE = { left: 2, bottom: 2, right: SIZE - 2, top: SIZE - 2 };

/** The box of everything painted on the page after `change`, in PDF points. */
async function painted(worker, entry, change) {
  const document = await PDFLib.PDFDocument.create(), page = document.addPage([SIZE, SIZE]), { context } = document;
  const look = context.register(context.flateStream('1 0 0 RG 0 0 m 9 9 l S', { Type: 'XObject', Subtype: 'Form', BBox: [0, 0, 10, 10], Resources: {} }));
  const ref = context.register(context.obj({ Type: 'Annot', F: 4, C: [1, 0, 0], IC: [0, 0.6, 0], Rect: [150, 150, 250, 250], AP: { N: look }, ...entry }));
  page.node.set(PDFLib.PDFName.of('Annots'), context.obj([ref]));
  const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), `frame-${ref.objectNumber}-${Math.random()}`);
  const payload = await change(session, ref.objectNumber);
  await worker.apply(session, [{ targetId: 'a', payload: { pageIndex: 0, annotationObjectNumber: ref.objectNumber, ...payload } }]);
  const picture = await worker.runtime.renderCommittedTextPicture(worker.pdfium, session, { revision: session.revision, pageIndex: 0, scale: 2, displayRects: true, rects: [{ x: 0, y: 0, w: SIZE, h: SIZE }] });
  worker.runtime.closeEngineSession(worker.pdfium, session);
  const [piece] = picture.pieces;
  let [left, top, right, bottom] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < piece.height; y += 1) for (let x = 0; x < piece.width; x += 1) {
    const at = y * piece.stride + x * 4;
    if (piece.pixels[at] > 245 && piece.pixels[at + 1] > 245 && piece.pixels[at + 2] > 245) continue;
    left = Math.min(left, x + piece.x); right = Math.max(right, x + piece.x + 1); top = Math.min(top, y + piece.y); bottom = Math.max(bottom, y + piece.y + 1);
  }
  return { left: left / 2, bottom: SIZE - bottom / 2, right: right / 2, top: SIZE - top / 2 };
}
const beyond = (box, points) => {
  const xs = points.map(point => point[0]), ys = points.map(point => point[1]);
  return Math.max(Math.min(...xs) - box.left, box.right - Math.max(...xs), Math.min(...ys) - box.bottom, box.top - Math.max(...ys));
};

test('no ending and no cloud edge is painted further than the frame allows for', async t => {
  const worker = await nativeAnnotationWorker(t);
  const lines = [0, 15, 30, 45, 60, 75, 90].map(angle => { const [x, y] = [Math.cos(angle * Math.PI / 180) * 50, Math.sin(angle * Math.PI / 180) * 50]; return [[200 - x, 200 - y], [200 + x, 200 + y]]; });
  for (const name of ['None', 'Square', 'Circle', 'Diamond', 'OpenArrow', 'ClosedArrow', 'Butt', 'ROpenArrow', 'RClosedArrow', 'Slash']) for (const width of [1, 6]) for (const points of lines) {
    const box = await painted(worker, { Subtype: 'Line', L: points.flat(), LE: [name, name], BS: { W: width } }, () => ({ subtypeName: 'line', bounds: WIDE, line: points.flat() }));
    assert.ok(beyond(box, points) <= paintedReach({ width, look: { ends: [name, name] } }), `${name}, ${width} pt, ${points}: ${beyond(box, points)}`);
  }
  const corners = [[150, 150], [250, 160], [200, 250]];
  for (const step of [0.5, 1, 2, 3]) for (const width of [1, 6]) {
    const box = await painted(worker, { Subtype: 'Polygon', BE: { S: 'C', I: step }, Vertices: corners.flat(), BS: { W: width } },
      () => ({ subtypeName: 'polygon', bounds: WIDE, entries: { Vertices: `[${corners.flat().join(' ')}]` } }));
    assert.ok(beyond(box, corners) <= paintedReach({ width, look: { cloud: step } }), `cloud ${step}, ${width} pt: ${beyond(box, corners)}`);
  }
});

test('a foreign polygon or polyline with a new corner is painted whole, however tight its own frame was', async t => {
  const worker = await nativeAnnotationWorker(t);
  const points = [[150, 150], [250, 160], [200, 250]];
  for (const [name, entry] of Object.entries({
    'a cloud': { Subtype: 'Polygon', IT: 'PolygonCloud', BE: { S: 'C', I: 2 } }, 'a reversed arrow': { Subtype: 'PolyLine', LE: ['Square', 'RClosedArrow'] }, 'a thick outline': { Subtype: 'Polygon', width: 9 },
  })) {
    const { width = 3, ...entries } = entry;
    const full = { ...entries, Vertices: points.flat(), BS: { W: width } };
    let write;
    const reshape = wide => async (session, objectNumber) => {
      const read = (await worker.runtime.readSessionAnnotations(worker.pdfium, session, { pageIndexes: [0] })).pages[0];
      const item = pageMarkupDataFromNative({ pages: [read] }).markups.find(one => one.objectNumber === objectNumber);
      write = shapeWrite({ kind: item.kind, points: [{ x: 150, y: 150 }, { x: 270, y: 165 }, { x: 200, y: 260 }], existing: item, style: { color: item.color, width: item.width } }).payload;
      return wide ? { ...write, bounds: WIDE } : write;
    };
    const whole = await painted(worker, full, reshape(true)), framed = await painted(worker, full, reshape(false));
    for (const side of ['left', 'bottom', 'right', 'top']) assert.ok(Math.abs(whole[side] - framed[side]) <= 0.5, `${name}, ${side}: ${framed[side]} instead of ${whole[side]}`);
  }
});
