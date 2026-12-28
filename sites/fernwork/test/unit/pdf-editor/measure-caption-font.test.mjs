// "12,3 m²" and "4,5 m³" of a measurement: the caption is written as it always was, only its font is embedded, so ² is as light as the
// letters around it and every version of the editor reads the caption back. Files of the version before (Helvetica, not embedded) stay as they are.
import assert from 'node:assert/strict';
import test from 'node:test';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as PDFLib from 'pdf-lib';
import { nativeAnnotationWorker } from '../../helpers/native-annotation-worker.mjs';
import { serveBundledFontsToWorker } from '../../helpers/bundled-font-fetch.mjs';
import { readMeasureData, turnOwnMeasurementCaptions } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/measure-annotations.js';
import { measurementWrite } from '../../../../../packages/pdf-editor/src/pdf-editor/engine/native-annotation-writes.js';
import { scaleFromRatio } from '../../../../../packages/pdf-editor/src/pdf-editor/model/pdf-measure.js';

const skip = !['pdftotext', 'pdffonts', 'qpdf'].every(tool => !spawnSync(tool, ['--version']).error) && 'poppler or qpdf missing';
const work = mkdtempSync(join(tmpdir(), 'caption-'));
test.after(() => rmSync(work, { recursive: true, force: true }));
const square = (side = 200, x = 50) => [{ x, y: 50 }, { x: x + side, y: 50 }, { x: x + side, y: 50 + side }, { x, y: 50 + side }];
const scale = (ratio = 100) => scaleFromRatio(ratio);
const write = (more = {}) => measurementWrite({ kind: 'area', points: square(), scale: scale(), style: { color: '#c00000' }, locale: 'de-DE', ...more });
const command = (written, more = {}) => ({ targetId: 'a', payload: { pageIndex: 0, ...written.payload, ...more } });
const blank = async () => { const document = await PDFLib.PDFDocument.create(); document.addPage([400, 400]); return new Uint8Array(await document.save({ useObjectStreams: false })); };
function read(bytes) {
  const file = join(work, 'saved.pdf'), flat = join(work, 'flat.pdf');
  writeFileSync(file, bytes);
  execFileSync('qpdf', ['--check', file], { stdio: 'ignore' });
  execFileSync('qpdf', ['--flatten-annotations=all', file, flat]);
  const run = (tool, ...args) => execFileSync(tool, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
  return { text: run('pdftotext', '-layout', flat, '-').replace(/\s+/gu, ' ').trim(),
    fonts: run('pdffonts', flat).split('\n').slice(2).filter(Boolean).map(line => line.split(/\s{2,}/u)[0].replace(/^[A-Z]{6}\+/u, '')) };
}
const item = async bytes => (await readMeasureData(PDFLib, bytes)).pages[0].items[0];
const objectNumber = async bytes => (await PDFLib.PDFDocument.load(bytes)).getPages()[0].node.Annots().get(0).objectNumber;
async function offline(t, work_) {
  const online = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('offline'); };
  try { return await work_(); } finally { globalThis.fetch = online; }
}

test('an area is captioned in an embedded font of a few KB and read back; a distance stays as it was', { skip }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t), session = worker.open(await blank(), 'new');
  await worker.apply(session, [command(write())]);
  const saved = await worker.save(session), shown = read(saved);
  assert.match(shown.text, /^\d+,\d+ m²$/u);
  assert.deepEqual(shown.fonts, ['LiberationSans']);
  assert.ok(saved.byteLength < 9000, `${saved.byteLength} bytes with one area`);
  const back = await item(saved);
  assert.equal(back.kind, 'area');
  assert.ok(back.own);
  assert.ok(Math.abs(back.value / write().item.value - 1) < 1e-6, `${back.value} / ${write().item.value}`);
  const plain = worker.open(await blank(), 'distance');
  await worker.apply(plain, [command(measurementWrite({ kind: 'distance', points: square().slice(0, 2), scale: scale(), locale: 'de-DE' }))]);
  assert.deepEqual(read(await worker.save(plain)).fonts, ['Helvetica']);
});

test('a file of the version before keeps its look until the measurement changes; both are read, turned, moved and rescaled alike', { skip }, async t => {
  serveBundledFontsToWorker(t);
  const worker = await nativeAnnotationWorker(t);
  const files = {};
  for (const version of ['before', 'now']) {
    const session = worker.open(await blank(), version);
    const { captionLetters, ...appearance } = write().payload.appearance;
    assert.match(captionLetters, /m²/u);
    await worker.apply(session, [command(write(), version === 'before' ? { appearance } : {})]);
    files[version] = await worker.save(session);
  }
  assert.deepEqual([read(files.before).fonts, read(files.now).fonts], [['Helvetica'], ['LiberationSans']]);
  assert.equal(read(files.before).text, read(files.now).text);
  const [before, now] = [await item(files.before), await item(files.now)];
  for (const key of ['kind', 'value', 'contents', 'points', 'own', 'unitLabel']) assert.deepEqual(before[key], now[key], key);

  for (const [version, bytes] of Object.entries(files)) {
    // Turned with its page: the caption, its size and its font stay.
    const document = await PDFLib.PDFDocument.load(bytes);
    assert.equal(turnOwnMeasurementCaptions(PDFLib, document, document.getPages()[0], 90, { locale: 'de-DE' }), 1);
    const turned = read(new Uint8Array(await document.save({ useObjectStreams: false })));
    assert.deepEqual(turned, { ...read(bytes), text: turned.text }, version);
    assert.equal(turned.text.replace(/\s/gu, ''), read(bytes).text.replace(/\s/gu, ''), version);
    // Moved, then set to another scale: written anew, evenly.
    const session = worker.open(bytes, `change-${version}`), annotationObjectNumber = await objectNumber(bytes);
    const existing = await item(bytes);
    await worker.apply(session, [command(write({ existing, points: square(200, 90), style: {} }), { annotationObjectNumber })]);
    const moved = await worker.save(session);
    assert.deepEqual(read(moved), { text: read(bytes).text, fonts: ['LiberationSans'] }, version);
    await worker.apply(session, [command(write({ existing: await item(moved), points: square(200, 90), scale: scale(200), style: {} }), { annotationObjectNumber })]);
    const rescaled = await worker.save(session);
    assert.ok(Math.abs((await item(rescaled)).value / existing.value - 4) < 1e-6, version);
    assert.deepEqual(read(rescaled).fonts, ['LiberationSans']);
  }
});

test('offline the caption is written as before', { skip }, async t => {
  const worker = await nativeAnnotationWorker(t), session = worker.open(await blank(), 'offline');
  await offline(t, () => worker.apply(session, [command(write())]));
  const shown = read(await worker.save(session));
  assert.match(shown.text, /^\d+,\d+ m²$/u);
  assert.deepEqual(shown.fonts, ['Helvetica']);
});
