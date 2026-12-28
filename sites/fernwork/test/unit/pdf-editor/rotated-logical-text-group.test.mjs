import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { PDFDocument, PDFName, StandardFonts } from 'pdf-lib';
import { build } from '../../../../../packages/pdf-editor/node_modules/esbuild/lib/main.js';

// Chrome/Skia writes one text object per glyph; the editor treats such a line
// as one logical text group. These tests cover the group after rotation.
const LINE = 'Hinweis zum Gebrauch';
// The same words directly below: once the first line is tilted into it, only
// the baseline direction tells the two lines apart.
const NEIGHBOUR = LINE;
const FONT_SIZE = 18;
const PAGE_HEIGHT = 400;

let cached = null;
async function runtime(t) {
  if (!cached) {
    const workerUrl = new URL('../../../../../packages/pdf-editor/src/pdfium-worker.js', import.meta.url);
    const filename = fileURLToPath(workerUrl);
    const source = await readFile(workerUrl, 'utf8');
    const bundle = await build({
      stdin: { contents: `${source}\nexport { init, openEngineSession, closeEngineSession, applySessionTransaction, inspectSessionPage, saveDocument, orientedQuadAroundQuads, textObjectsShareLine, textObjectsAreAdjacent, fidelityBaselineYieldChannel };`,
        resolveDir: dirname(filename), sourcefile: filename },
      bundle: true, write: false, platform: 'node', format: 'cjs',
      define: { 'import.meta.url': JSON.stringify(workerUrl.href) }, external: ['harfbuzzjs'],
    });
    const instance = { exports: {} };
    new Function('self', 'require', 'module', 'exports', '__filename', '__dirname', bundle.outputFiles[0].text)(
      { addEventListener() {}, postMessage() {} }, createRequire(workerUrl), instance, instance.exports,
      filename, dirname(filename),
    );
    cached = { api: instance.exports, pdfium: null };
  }
  t.after(() => {
    cached?.api.fidelityBaselineYieldChannel?.port1.close();
    cached?.api.fidelityBaselineYieldChannel?.port2.close();
  });
  return cached.api;
}

const rotate = (point, center, radians) => ({
  x: center.x + (point.x - center.x) * Math.cos(radians) - (point.y - center.y) * Math.sin(radians),
  y: center.y + (point.x - center.x) * Math.sin(radians) + (point.y - center.y) * Math.cos(radians),
});

function rotatedGlyphLine(texts, radians, { origin = { x: 100, y: 300 }, advance = 10, height = 12 } = {}) {
  const center = { x: origin.x + (texts.length * advance) / 2, y: origin.y };
  return texts.map((text, index) => {
    const x = origin.x + index * advance;
    const corners = [
      { x: x + 0.5, y: origin.y - 0.2 }, { x: x + advance - 0.5, y: origin.y - 0.2 },
      { x: x + advance - 0.5, y: origin.y + height }, { x: x + 0.5, y: origin.y + height },
    ].map(point => rotate(point, center, radians));
    const baseline = rotate({ x, y: origin.y }, center, radians);
    const xs = corners.map(point => point.x);
    const ys = corners.map(point => point.y);
    return {
      objectIndex: index, objectHandle: 1000 + index, text, nested: false,
      bounds: { left: Math.min(...xs), right: Math.max(...xs), bottom: Math.min(...ys), top: Math.max(...ys) },
      pageQuad: corners,
      matrix: { a: Math.cos(radians), b: Math.sin(radians), c: -Math.sin(radians), d: Math.cos(radians),
        e: baseline.x, f: baseline.y },
    };
  });
}

test('a logical group quad follows the carrier baseline and spans every member', async t => {
  const api = await runtime(t);
  for (const degrees of [8, -20, 90]) {
    const radians = degrees * Math.PI / 180;
    const glyphs = rotatedGlyphLine([...'Hinweis'], radians);
    const quad = api.orientedQuadAroundQuads(glyphs.map(glyph => glyph.pageQuad), glyphs[0].matrix);
    const inline = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
    const block = Math.hypot(quad[3].x - quad[0].x, quad[3].y - quad[0].y);
    assert.ok(Math.abs(inline - 69) < 1e-6, `${degrees}°: inline length ${inline}`);
    assert.ok(Math.abs(block - 12.2) < 1e-6, `${degrees}°: block size ${block}`);
    assert.ok(Math.abs(Math.atan2(quad[1].y - quad[0].y, quad[1].x - quad[0].x) - radians) < 1e-9);
  }
  // Upright runs keep the exact axis-aligned union of their members.
  const upright = rotatedGlyphLine([...'Hinweis'], 0);
  assert.deepEqual(
    api.orientedQuadAroundQuads(upright.map(glyph => glyph.pageQuad), upright[0].matrix)
      .map(point => ({ x: point.x, y: point.y })),
    [{ x: 100.5, y: 299.8 }, { x: 169.5, y: 299.8 }, { x: 169.5, y: 312 }, { x: 100.5, y: 312 }],
  );
});

test('rotated glyphs share a line along their baseline, not along page axes', async t => {
  const api = await runtime(t);
  const glyphs = rotatedGlyphLine([...'Vierzigfüßige Treppe'.replace(/ /gu, '')], -20 * Math.PI / 180);
  for (const glyph of glyphs) assert.equal(api.textObjectsShareLine(glyphs[0], glyph), true, glyph.text);
  for (let index = 1; index < glyphs.length; index += 1) {
    assert.equal(api.textObjectsAreAdjacent(glyphs[index - 1], glyphs[index]), true, `${index}`);
  }
  // An upright neighbour whose box overlaps the rotated run is another line.
  const upright = rotatedGlyphLine(['N'], 0, { origin: { x: 180, y: 300 } })[0];
  assert.ok(glyphs.some(glyph => glyph.bounds.bottom < upright.bounds.top && glyph.bounds.top > upright.bounds.bottom));
  assert.equal(glyphs.some(glyph => api.textObjectsShareLine(glyph, upright)), false);
  // Upright text keeps the historical bounds heuristics.
  const plain = rotatedGlyphLine([...'abc'], 0);
  assert.equal(api.textObjectsAreAdjacent(plain[0], plain[1]), true);
});

async function perGlyphFixture() {
  const document = await PDFDocument.create();
  const page = document.addPage([500, PAGE_HEIGHT]);
  const font = await document.embedFont(StandardFonts.HelveticaBold);
  page.node.set(PDFName.of('Resources'), document.context.obj({ Font: { F1: font.ref } }));
  const run = (text, x, y) => {
    const ops = [];
    let previous = null;
    for (const character of text) {
      if (character === ' ') {
        previous = { width: (previous?.width || 0) + font.widthOfTextAtSize(' ', FONT_SIZE) };
        continue;
      }
      ops.push(`${previous ? previous.width.toFixed(3) : x} ${previous ? 0 : y} Td <${font.encodeText(character).toString().replace(/[<>]/gu, '')}> Tj`);
      previous = { width: font.widthOfTextAtSize(character, FONT_SIZE) };
    }
    return `BT /F1 ${FONT_SIZE} Tf ${ops.join(' ')} ET`;
  };
  const content = document.context.flateStream(`${run(LINE, 180, 300)}\n${run(NEIGHBOUR, 180, 282)}`);
  page.node.set(PDFName.of('Contents'), document.context.register(content));
  return new Uint8Array(await document.save({ useObjectStreams: false }));
}

const multiply = (left, right) => ({
  a: left.a * right.a + left.c * right.b, b: left.b * right.a + left.d * right.b,
  c: left.a * right.c + left.c * right.d, d: left.b * right.c + left.d * right.d,
  e: left.a * right.e + left.c * right.f + left.e, f: left.b * right.e + left.d * right.f + left.f,
});

function transformCommand(id, carrier, matrix) {
  const box = carrier.pageBounds;
  return {
    commandId: id, type: 'object.transform', targetId: carrier.stableId,
    payload: {
      matrix: [matrix.a, matrix.b, matrix.c, matrix.d, matrix.e, matrix.f],
      semanticSourceId: 'fixture:txt:0', semanticText: true, sourceText: LINE,
      sourceX: box.left, sourceY: PAGE_HEIGHT - box.top, sourceW: box.right - box.left, sourceH: box.top - box.bottom,
    },
  };
}

for (const degrees of [-8, -20]) test(`a per-glyph line rotated by ${degrees}° publishes whole-line geometry and moves as one line`, async t => {
  const api = await runtime(t);
  const pdfium = await api.init({
    wasmBinary: await readFile(new URL('../../../tools/vendor/pdf-tools/pdfium.wasm', import.meta.url)),
  });
  pdfium.PDFiumExt_Init();
  const session = api.openEngineSession(pdfium, { payload: {
    bytes: await perGlyphFixture(), requestedSessionId: `rotated-group-${degrees}`, warmFidelityBaseline: false,
  } });
  try {
    const glyphsOf = () => api.inspectSessionPage(pdfium, session, { pageIndex: 0 }).objects
      .filter(object => object.typeName === 'text');
    const initial = glyphsOf();
    const lineGlyphs = initial.filter(object => object.bounds.bottom > 295);
    const neighbour = initial.filter(object => object.bounds.bottom < 295);
    assert.equal(lineGlyphs.length, LINE.replace(/ /gu, '').length);
    const firstCarrier = lineGlyphs.find(object => object.text === 'H');
    const union = lineGlyphs.reduce((out, glyph) => ({
      left: Math.min(out.left, glyph.bounds.left), right: Math.max(out.right, glyph.bounds.right),
      bottom: Math.min(out.bottom, glyph.bounds.bottom), top: Math.max(out.top, glyph.bounds.top),
    }), { left: Infinity, right: -Infinity, bottom: Infinity, top: -Infinity });
    const lineLength = union.right - union.left;
    const radians = degrees * Math.PI / 180;
    const center = { x: (union.left + union.right) / 2, y: (union.bottom + union.top) / 2 };
    const rotation = {
      a: Math.cos(radians), b: Math.sin(radians), c: -Math.sin(radians), d: Math.cos(radians),
      e: center.x - center.x * Math.cos(radians) + center.y * Math.sin(radians),
      f: center.y - center.x * Math.sin(radians) - center.y * Math.cos(radians),
    };
    await api.applySessionTransaction(pdfium, session, { transactionId: 'rotate', revision: 0, payload: {
      commands: [transformCommand('rotate', { ...firstCarrier, pageBounds: union },
        multiply(rotation, firstCarrier.matrix))],
    } });

    const rotated = glyphsOf().find(object => object.stableId === firstCarrier.stableId);
    assert.equal(rotated.logicalObjectCount, lineGlyphs.length);
    assert.equal(rotated.text, LINE);
    const quad = rotated.pageQuad;
    const inline = Math.hypot(quad[1].x - quad[0].x, quad[1].y - quad[0].y);
    assert.ok(Math.abs(inline - lineLength) / lineLength < 0.1,
      `rotated group quad spans ${inline} of a ${lineLength} line`);
    assert.ok(Math.abs(Math.atan2(quad[1].y - quad[0].y, quad[1].x - quad[0].x) - radians) < 1e-4);
    assert.deepEqual(rotated.pageBounds, {
      left: Math.min(...quad.map(point => point.x)), bottom: Math.min(...quad.map(point => point.y)),
      right: Math.max(...quad.map(point => point.x)), top: Math.max(...quad.map(point => point.y)),
    });

    // A follow-up move addresses the rotated line through its published
    // geometry. Every glyph must move together; the upright neighbour line
    // (whose boxes overlap the rotated line's page box) must not.
    const before = new Map(glyphsOf().map(object => [object.objectIndex, object.matrix]));
    await api.applySessionTransaction(pdfium, session, { transactionId: 'move', revision: 1, payload: {
      commands: [transformCommand('move', rotated, { ...rotated.matrix, e: rotated.matrix.e + 30 })],
    } });
    const after = glyphsOf();
    const moved = after.filter(object => Math.abs(object.matrix.e - before.get(object.objectIndex)?.e - 30) < 1e-3);
    assert.equal(moved.length, lineGlyphs.length, 'every glyph of the rotated line moved by 30 pt');
    for (const original of neighbour) {
      const current = after.find(object => object.objectIndex === original.objectIndex);
      assert.deepEqual(current?.matrix, original.matrix, `neighbour ${original.text} stays`);
    }
    // All glyph origins remain on one straight baseline.
    const origins = after.filter(object => moved.includes(object)).map(object => object.matrix);
    const direction = { x: Math.cos(radians), y: Math.sin(radians) };
    const offsets = origins.map(point => -point.e * direction.y + point.f * direction.x);
    assert.ok(Math.max(...offsets) - Math.min(...offsets) < 0.01, 'glyph origins stay collinear');
  } finally {
    api.closeEngineSession(pdfium, session);
  }
});
