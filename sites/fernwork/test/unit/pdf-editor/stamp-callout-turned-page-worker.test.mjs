// A stamp, a callout and a signature read upright on a page with /Rotate, and so they stay after a change of their text. They were drawn as if the page stood
// upright: sideways at 90 and 270 degrees, upside down at 180 (code review 2026-12-26). Compared with an upright page, in Poppler's picture.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { calloutWrite, stampWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { stampImageFragment } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/markup-annotations.js';

const poppler = !spawnSync('pdftoppm', ['-v']).error, SIZE = 400;
const work = mkdtempSync(join(tmpdir(), 'turned-'));
test.after(() => rmSync(work, { recursive: true, force: true }));
/** The point of user space that a page turned by `turn` shows at (x, y) from its top left corner. */
const userPoint = (turn, x, y) => ({ 0: { x, y: SIZE - y }, 90: { x: y, y: x }, 180: { x: SIZE - x, y }, 270: { x: SIZE - y, y: SIZE - x } })[turn];
/** The page as Poppler shows it: which of its points are inked, 2 px a point. */
function picture(bytes) {
  const file = join(work, 'page.pdf');
  writeFileSync(file, bytes);
  const data = execFileSync('pdftoppm', ['-r', '144', '-gray', file], { maxBuffer: 1 << 26 });
  const start = data.length - (2 * SIZE) ** 2;
  return data.subarray(start).map(value => (value < 170 ? 1 : 0));
}
/** The share of ink the two pictures have in common, a point of slack around each. */
function alike(a, b) {
  const wide = 2 * SIZE, near = (image, index) => [0, 1, -1, wide, -wide, wide + 1, wide - 1, -wide + 1, -wide - 1].some(step => image[index + step]);
  let ink = 0, met = 0;
  for (const [one, other] of [[a, b], [b, a]]) one.forEach((value, index) => { if (value) { ink += 1; if (near(other, index)) met += 1; } });
  assert.ok(ink > 1000, 'something is drawn');
  return met / ink;
}
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAgAAAAGCAIAAABxZ0isAAAAFElEQVR4nGP4z8CAFTEMRgmGoSYBAKNzR7k/3XtSAAAAAElFTkSuQmCC';
const callout = (value, tip, anchor) => turn => ({ ...calloutWrite({ tip: userPoint(turn, ...tip), anchor: userPoint(turn, ...anchor), value, rotation: turn }).payload });
/** A signature as commitLiveAnnotation writes it: its box as shown on the page, in user space. */
const signature = turn => {
  const [one, other] = [userPoint(turn, 90, 160), userPoint(turn, 310, 213)];
  return { subtypeName: 'freetext', bounds: { left: Math.min(one.x, other.x), right: Math.max(one.x, other.x), bottom: Math.min(one.y, other.y), top: Math.max(one.y, other.y) },
    contents: 'A. Muster', fontColor: '#111111', fontSize: 34, fontFamily: 11, backgroundColor: 'transparent', borderColor: 'transparent', borderWidth: 0, opacity: 1,
    ...(turn ? { entries: { FWTurn: String(turn) } } : {}) };
};
const WAYS = {
  'a stamp with date and name': turn => stampWrite({ center: userPoint(turn, 200, 150), detail: '26.12.2026 Flo', rotation: turn }).payload,
  'a stamp whose name Helvetica cannot write': turn => stampWrite({ center: userPoint(turn, 200, 150), detail: 'Łukasz Dvořák', rotation: turn }).payload,
  'a callout to the right of its tip': callout('Door 90 cm\nto the hall', [90, 260], [180, 140]),
  'a callout to the left of its tip': callout('Door 90 cm\nto the hall', [320, 300], [230, 120]),
  'a signature': signature,
  'a callout whose text Helvetica cannot write': callout('Łódź Dvořák', [90, 260], [180, 140]),
};

test('stamps, callouts and signatures look on a turned page as on an upright one, also after a new text', { skip: !poppler && 'poppler missing' }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  for (const [name, payload] of Object.entries(WAYS)) {
    const upright = {};
    for (const turn of [0, 90, 180, 270]) {
      const document = await PDFLib.PDFDocument.create();
      document.addPage([SIZE, SIZE]).setRotation(PDFLib.degrees(turn));
      const session = worker.open(new Uint8Array(await document.save({ useObjectStreams: false })), `${name}${turn}`.replace(/\W/gu, ''));
      const set = change => worker.apply(session, [{ targetId: 'a', payload: { pageIndex: 0, ...change } }]);
      const compare = async step => {
        const shown = picture(await worker.save(session));
        if (!turn) { upright[step] = shown; return; }
        const share = alike(shown, upright[step]);
        assert.ok(share > 0.97, `${name}, ${step}, at ${turn}°: ${Math.round(share * 100)} % of the ink agrees`);
      };
      await set(payload(turn));
      await compare('written');
      if (/^a (?:callout|signature)/u.test(name)) {
        await set({ subtypeName: 'freetext', annotationIndex: 0, contents: 'Door 80 cm' });
        await compare('with a new text');
      }
      worker.runtime.closeEngineSession(worker.pdfium, session);
    }
  }
});

test('a picture stamp is upright in its box on a turned page', async () => {
  for (const turn of [0, 90, 180, 270]) {
    const { bytes, rect } = await stampImageFragment(PDFLib, { dataUrl: PNG, width: 8, height: 6, displayWidth: 120, center: { x: 200, y: 150 }, rotation: turn });
    const size = [rect[2] - rect[0], rect[3] - rect[1]].map(Math.round);
    assert.deepEqual(size, turn % 180 ? [90, 120] : [120, 90], `${turn}°`);
    assert.deepEqual([(rect[0] + rect[2]) / 2, (rect[1] + rect[3]) / 2].map(Math.round), [200, 150]);
    const page = (await PDFLib.PDFDocument.load(bytes)).getPage(0);
    const contents = page.node.Contents();
    const streams = contents instanceof PDFLib.PDFArray ? contents.asArray().map(ref => page.doc.context.lookup(ref)) : [contents];
    const content = streams.map(stream => Buffer.from(PDFLib.decodePDFRawStream(stream).decode()).toString()).join('\n');
    const turns = [...content.matchAll(/([-\d.e]+) ([-\d.e]+) ([-\d.e]+) ([-\d.e]+) 0 0 cm/gu)].map(match => Math.round(Math.atan2(Number(match[2]), Number(match[1])) * 180 / Math.PI));
    assert.ok(turns.includes(turn > 180 ? turn - 360 : turn) || (turn === 180 && turns.includes(-180)), `${turn}°: turned by ${turns}`);
  }
});
