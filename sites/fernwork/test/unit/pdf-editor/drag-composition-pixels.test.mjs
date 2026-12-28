import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { createDragCompositionFixtures } from '../../helpers/create-drag-composition-fixture.mjs';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
const source = readFileSync(path.join(repo, 'test/helpers/drag-composition-pixels.ts'), 'utf8');
const transpiled = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
}).outputText;
const { compareCompositionPng, compareScaleAwareCompositionPng, compareCompositionRegistration,
  comparePhaseAwareCompositionRegistration, decodePng } =
  await import(`data:text/javascript;base64,${Buffer.from(transpiled).toString('base64')}`);

function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(name, data) {
  const kind = Buffer.from(name), length = Buffer.alloc(4), checksum = Buffer.alloc(4);
  length.writeUInt32BE(data.length);
  checksum.writeUInt32BE(crc32(Buffer.concat([kind, data])));
  return Buffer.concat([length, kind, data, checksum]);
}
function encodePng(image, rgba) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(image.width); header.writeUInt32BE(image.height, 4);
  header[8] = 8; header[9] = 6;
  const raw = Buffer.alloc(image.height * (image.width * 4 + 1));
  for (let y = 0; y < image.height; y++) {
    raw.set(rgba.subarray(y * image.width * 4, (y + 1) * image.width * 4), y * (image.width * 4 + 1) + 1);
  }
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', header), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
function toPixels(rect, page, image) {
  return {
    left: Math.floor(rect.x / page.width * image.width),
    right: Math.ceil((rect.x + rect.width) / page.width * image.width),
    top: Math.floor((page.height - rect.y - rect.height) / page.height * image.height),
    bottom: Math.ceil((page.height - rect.y) / page.height * image.height),
  };
}
function mutatePng(reference, page, rect, colorAt) {
  const image = decodePng(reference), data = new Uint8Array(image.rgba);
  const { left, right, top, bottom } = toPixels(rect, page, image);
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const index = (y * image.width + x) * 4;
    data.set(colorAt(index), index);
  }
  return encodePng(image, data);
}
function shiftTargetInk(referencePng, withoutPng, bounds, dx, dy) {
  const reference = decodePng(referencePng), without = decodePng(withoutPng);
  assert.equal(reference.width, without.width);
  assert.equal(reference.height, without.height);
  const output = new Uint8Array(reference.rgba);
  const color = (image, x, y, channel) => image.rgba[(y * image.width + x) * 4 + channel];
  const sample = (image, x, y, channel) => {
    const x0 = Math.max(0, Math.min(image.width - 2, Math.floor(x)));
    const y0 = Math.max(0, Math.min(image.height - 2, Math.floor(y)));
    const fx = Math.max(0, Math.min(1, x - x0));
    const fy = Math.max(0, Math.min(1, y - y0));
    return (color(image, x0, y0, channel) * (1 - fx) + color(image, x0 + 1, y0, channel) * fx) * (1 - fy)
      + (color(image, x0, y0 + 1, channel) * (1 - fx) + color(image, x0 + 1, y0 + 1, channel) * fx) * fy;
  };
  for (let y = bounds.top; y < bounds.bottom; y++) {
    for (let x = bounds.left; x < bounds.right; x++) {
      const index = (y * reference.width + x) * 4;
      for (let channel = 0; channel < 3; channel++) {
        const ink = sample(reference, x - dx, y - dy, channel)
          - sample(without, x - dx, y - dy, channel);
        output[index + channel] = Math.round(Math.max(0,
          Math.min(255, color(without, x, y, channel) + ink)));
      }
      output[index + 3] = 255;
    }
  }
  return encodePng(reference, output);
}
function shiftWholeImage(png, dx, dy) {
  const image = decodePng(png), output = new Uint8Array(image.rgba);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const srcX = Math.max(0, Math.min(image.width - 1, x - dx));
    const srcY = Math.max(0, Math.min(image.height - 1, y - dy));
    output.set(image.rgba.subarray((srcY * image.width + srcX) * 4,
      (srcY * image.width + srcX) * 4 + 4), (y * image.width + x) * 4);
  }
  return encodePng(image, output);
}
function render(executable, args) {
  const result = spawnSync(executable, args, { encoding: 'utf8', maxBuffer: 1 << 20 });
  if (result.error || result.status !== 0) {
    throw new Error(`${executable} failed: ${result.error?.message ?? result.stderr}`);
  }
}
function regions(zones) {
  return [{ name: 'source', bounds: zones.source }, { name: 'target', bounds: zones.target }];
}

test('drag composition pixel comparison catches source, target, glyph and occlusion mistakes', async (t) => {
  const artifactRoot = path.join(repo, 'test/artifacts');
  await mkdir(artifactRoot, { recursive: true });
  const directory = await mkdtemp(path.join(artifactRoot, 'drag-pixels-'));
  try {
    const fixture = await createDragCompositionFixtures(directory,
      ['text-over-raster', 'text-under-raster', 'path-under-translucent']);
    const over = fixture.cases['text-over-raster'];
    const under = fixture.cases['text-under-raster'];
    for (const [name, config] of [['text-over-raster', over], ['text-under-raster', under]]) {
      for (const phase of ['p0', 'p2']) {
        render('pdftoppm', ['-f', '1', '-singlefile', '-r', '100', '-png', config.references[phase],
          path.join(directory, `${name}-${phase}`)]);
      }
    }
    const overP0 = readFileSync(path.join(directory, 'text-over-raster-p0.png'));
    const overP2 = readFileSync(path.join(directory, 'text-over-raster-p2.png'));
    const underP2 = readFileSync(path.join(directory, 'text-under-raster-p2.png'));
    const p0Pixels = decodePng(overP0);
    const compareOver = (actual) => compareCompositionPng({ actual, expected: overP2,
      page: fixture.page, regions: regions(over.zones.p2) });
    const compareUnder = (actual) => compareCompositionPng({ actual, expected: underP2,
      page: fixture.page, regions: regions(under.zones.p2) });
    assert.equal(compareOver(overP2).pass, true, 'identical render must pass');
    assert.equal(compareOver(overP0).pass, false, 'unchanged P0 must not pass as P2');

    const fromP0 = (index) => p0Pixels.rgba.subarray(index, index + 4);
    const source = over.zones.p2.source, target = over.zones.p2.target;
    const flatCover = mutatePng(overP2, fixture.page, source, () => [70, 116, 82, 255]);
    const missingTarget = mutatePng(overP2, fixture.page, target, fromP0);
    const duplicateGhost = mutatePng(overP2, fixture.page, source, fromP0);
    // A single final 'T' occupies only ~1.25% of the broad target zone.
    const missingGlyph = mutatePng(overP2, fixture.page,
      { x: 350, y: 106, width: 29, height: 39 }, fromP0);
    for (const [name, mutant] of [['flat source cover', flatCover], ['missing target', missingTarget],
      ['duplicate ghost', duplicateGhost], ['missing final glyph', missingGlyph]]) {
      assert.equal(compareOver(mutant).pass, false, `${name} must fail`);
      const result = compareScaleAwareCompositionPng(mutant, overP2);
      assert.equal(result.pass, false, `${name} must fail the scale-aware interior/edge gate`);
      assert.ok(result.strongOutsideEdge > 0, `${name} must change non-edge paint`);
    }
    assert.equal(compareScaleAwareCompositionPng(overP2, overP2).pass, true,
      'identical same-scale pixels pass the scale-aware gate');
    const shifted = new Uint8Array(decodePng(overP2).rgba);
    const p2Pixels = decodePng(overP2), targetPixels = toPixels(target, fixture.page, p2Pixels);
    for (let y = targetPixels.top; y < targetPixels.bottom; y++) {
      const row = y * p2Pixels.width * 4;
      for (let x = targetPixels.right - 1; x >= targetPixels.left; x--) {
        const index = row + x * 4;
        shifted.set(x === targetPixels.left ? p0Pixels.rgba.subarray(index, index + 4)
          : p2Pixels.rgba.subarray(index - 4, index), index);
      }
    }
    const shiftedGlyph = encodePng(p2Pixels, shifted);
    const shiftResult = compareScaleAwareCompositionPng(shiftedGlyph, overP2);
    assert.equal(shiftResult.pass, true,
      'a one-device-pixel shift can fit entirely inside an edge mask; registration must detect it');
    const registrationOptions = { expected: overP2, expectedWithoutTarget: overP0,
      targetPixelBounds: { x: targetPixels.left, y: targetPixels.top,
        width: targetPixels.right - targetPixels.left,
        height: targetPixels.bottom - targetPixels.top }, coarserRasterScale: 1 };
    const alignedRegistration = compareCompositionRegistration({ ...registrationOptions, actual: overP2 });
    assert.equal(alignedRegistration.pass, true, 'aligned target and backdrop must register');
    const shiftedRegistration = compareCompositionRegistration({ ...registrationOptions, actual: shiftedGlyph });
    assert.equal(shiftedRegistration.pass, false, 'one-device-pixel target displacement must fail registration');
    assert.ok(shiftedRegistration.target.distance > alignedRegistration.maxTargetDisplacement);
    const twoPixelShift = shiftTargetInk(overP2, overP0, targetPixels, 2, 0);
    const twoPixelRegistration = compareCompositionRegistration({ ...registrationOptions,
      actual: twoPixelShift });
    t.diagnostic(`two-pixel registration ${JSON.stringify(twoPixelRegistration)}`);
    assert.equal(twoPixelRegistration.pass, false, 'two-pixel target displacement must fail registration');
    const twoPixelContent = compareScaleAwareCompositionPng(twoPixelShift, overP2);
    t.diagnostic(`two-pixel content ${JSON.stringify(twoPixelContent)}`);
    const threeQuarterShift = shiftTargetInk(overP2, overP0, targetPixels, 0.75, 0);
    const threeQuarterRegistration = compareCompositionRegistration({ ...registrationOptions,
      actual: threeQuarterShift });
    assert.equal(threeQuarterRegistration.pass, false,
      'a 0.75-device-pixel target displacement must fail registration');
    const quarterRegistration = compareCompositionRegistration({ ...registrationOptions,
      actual: shiftTargetInk(overP2, overP0, targetPixels, 0.25, 0) });
    const halfRegistration = compareCompositionRegistration({ ...registrationOptions,
      actual: shiftTargetInk(overP2, overP0, targetPixels, 0.5, 0) });
    t.diagnostic(`target registration sweep: 0=${alignedRegistration.target.dx.toFixed(3)}, `
      + `0.25=${quarterRegistration.target.dx.toFixed(3)}, `
      + `0.5=${halfRegistration.target.dx.toFixed(3)}, `
      + `0.75=${threeQuarterRegistration.target.dx.toFixed(3)}, `
      + `1=${shiftedRegistration.target.dx.toFixed(3)}, `
      + `2=${twoPixelRegistration.target.dx.toFixed(3)}`);
    const wholeShiftRegistration = compareCompositionRegistration({ ...registrationOptions,
      actual: shiftWholeImage(overP2, 1, 0) });
    assert.equal(wholeShiftRegistration.pass, false,
      'whole-image shift must fail backdrop registration');
    assert.ok(wholeShiftRegistration.backdrop.distance > 0.2,
      'backdrop-only gradient estimator must detect global misregistration');

    const wrongPdf = await PDFDocument.load(readFileSync(under.references.p2));
    const font = await wrongPdf.embedFont(StandardFonts.HelveticaBold);
    wrongPdf.getPages()[0].drawText('MOVE TEXT', {
      x: 235, y: 117, size: 24, font, color: rgb(0.98, 0.93, 0.26),
    });
    const wrongPdfPath = path.join(directory, 'wrong-occlusion.pdf');
    writeFileSync(wrongPdfPath, await wrongPdf.save());
    render('pdftoppm', ['-f', '1', '-singlefile', '-r', '100', '-png', wrongPdfPath,
      path.join(directory, 'wrong-occlusion')]);
    assert.equal(compareUnder(readFileSync(path.join(directory, 'wrong-occlusion.png'))).pass,
      false, 'target painted above the upper image must fail');
    const reversedPaint = compareScaleAwareCompositionPng(
      readFileSync(path.join(directory, 'wrong-occlusion.png')), underP2);
    assert.equal(reversedPaint.pass, false, 'reversed upper/sprite order must fail the scale-aware gate');
    assert.ok(reversedPaint.strongOutsideEdge > 0);

    const pathCase = fixture.cases['path-under-translucent'];
    const pathReference = path.join(directory, 'path-p1.png');
    render('pdftoppm', ['-f', '1', '-singlefile', '-r', '100', '-png', pathCase.references.p1,
      path.join(directory, 'path-p1')]);
    const pathReferencePng = readFileSync(pathReference);
    const doubleUpperPdf = await PDFDocument.load(readFileSync(pathCase.references.p1));
    doubleUpperPdf.getPage(0).drawRectangle({ x: 143, y: 105, width: 218, height: 108,
      color: rgb(0.08, 0.19, 0.92), opacity: 0.42 });
    const doubleUpperPath = path.join(directory, 'double-upper.pdf');
    writeFileSync(doubleUpperPath, await doubleUpperPdf.save({ useObjectStreams: false }));
    render('pdftoppm', ['-f', '1', '-singlefile', '-r', '100', '-png', doubleUpperPath,
      path.join(directory, 'double-upper')]);
    const pathOptions = { expected: pathReferencePng, page: fixture.page,
      regions: regions(pathCase.zones.p1) };
    assert.equal(compareCompositionPng({ ...pathOptions,
      actual: readFileSync(path.join(directory, 'double-upper.png')),
      channelTolerance: 50, neighborhoodRadius: 1 }).pass,
    false, 'a duplicated translucent upper layer must fail even at the path cross-render tolerance');
    const duplicatedAlpha = compareScaleAwareCompositionPng(
      readFileSync(path.join(directory, 'double-upper.png')), pathReferencePng);
    assert.equal(duplicatedAlpha.pass, false, 'double upper alpha must fail the scale-aware gate');
    assert.ok(duplicatedAlpha.strongOutsideEdge > 0);
    assert.equal(compareCompositionPng({ ...pathOptions,
      actual: pathReferencePng, channelTolerance: 8, neighborhoodRadius: 0 }).pass,
    true, 'same-render path reference supports a strict comparison');

    const localMutool = path.resolve(repo, '../test-tools/mupdf-1.28.0-windows/mutool.exe');
    const mutool = process.env.MUTOOL || (existsSync(localMutool) ? localMutool : 'mutool');
    const mutoolUnavailable = spawnSync(mutool, ['-v'], { encoding: 'utf8' }).error?.code === 'ENOENT';
    await t.test('correct P2 cross-render comparison', { skip: mutoolUnavailable }, () => {
      const other = path.join(directory, 'text-over-raster-mutool.png');
      render(mutool, ['draw', '-F', 'png', '-r', '100', '-o', other, over.references.p2]);
      assert.equal(compareOver(readFileSync(other)).pass, true, 'MuPDF must match Poppler with bounded raster differences');
      const pathOther = path.join(directory, 'path-p1-mutool.png');
      render(mutool, ['draw', '-F', 'png', '-r', '100', '-o', pathOther, pathCase.references.p1]);
      assert.equal(compareCompositionPng({ ...pathOptions, actual: readFileSync(pathOther),
        channelTolerance: 50, neighborhoodRadius: 1 }).pass, true,
      'cross-render path appearance must pass the bounded path tolerance');
    });
    assert.throws(() => compareCompositionPng({ actual: overP2, expected: overP2,
      page: { width: Infinity, height: 330 }, regions: regions(over.zones.p2) }), /Invalid PDF page size/);
    assert.throws(() => compareCompositionPng({ actual: overP2, expected: overP2,
      page: fixture.page, regions: regions(over.zones.p2), neighborhoodRadius: -1 }), /neighborhoodRadius/);
  } finally {
    if (directory.startsWith(artifactRoot + path.sep)) await rm(directory, { recursive: true, force: true });
  }
});

test('phase-aware whole-Form registration distinguishes glyph-grid phase from rigid movement', (t) => {
  const image = { width: 320, height: 200 };
  const withoutRgba = new Uint8Array(image.width * image.height * 4);
  for (let y = 0; y < image.height; y++) for (let x = 0; x < image.width; x++) {
    const color = (Math.floor(x / 16) + Math.floor(y / 16)) % 2
      ? [236, 126, 42] : [72, 175, 111];
    withoutRgba.set([...color, 255], (y * image.width + x) * 4);
  }
  const expectedRgba = new Uint8Array(withoutRgba);
  const lineBounds = [
    { x: 40, y: 24, width: 240, height: 44 },
    { x: 40, y: 68, width: 240, height: 44 },
    { x: 40, y: 112, width: 240, height: 42 },
  ];
  for (const lineTop of [37, 81, 125]) {
    for (let glyph = 0; glyph < 23; glyph++) {
      const left = 46 + glyph * 10;
      for (let y = lineTop; y < lineTop + 17; y++) for (let x = left; x < left + 7; x++) {
        expectedRgba.set([23, 28, 31, 255], (y * image.width + x) * 4);
      }
    }
  }
  const without = encodePng(image, withoutRgba), expected = encodePng(image, expectedRgba);
  const targetPixelBounds = { x: 40, y: 24, width: 240, height: 130 };
  const pixelGeometry = {
    screenshotPixelsPerCss: { x: 1, y: 1 },
    previewBackingPixelsPerCss: { x: 1.375, y: 1.375 },
    pageBackingPixelsPerCss: { x: 1.375, y: 1.375 },
  };
  const compare = (actual, phase, extra = {}) => comparePhaseAwareCompositionRegistration({
    actual, expected, expectedWithoutTarget: without, targetPixelBounds,
    linePixelBounds: lineBounds, pixelGeometry, phase, ...extra,
  });
  const integer = compare(expected, 'integer');
  assert.equal(integer.pass, true, 'integer-backed control must register whole Form and every line');
  assert.ok(integer.lines.every(line => line.inkPixels >= 200 && line.backingPixels.distance <= 0.1));
  assert.ok(integer.fullForm.backingPixels.distance <= 0.1);
  assert.ok(integer.backdrop.samplePixels >= 1000 && integer.backdrop.cssPixels.distance <= 0.2);
  assert.equal(integer.uncoveredTargetPixelCells, 0);
  assert.equal(compareScaleAwareCompositionPng(expected, expected).pass, true,
    'integer phase retains the original strict pixel control');

  // Each line has a different rounding phase, as in the real native Form.
  // The estimates remain below 1.1 backing pixels but cannot form one rigid
  // displacement vector above 0.5 backing pixels in the same direction.
  let fractional = expected;
  for (const [index, backingDy] of [-0.65, 0.18, -0.8].entries()) {
    fractional = shiftTargetInk(fractional, without, {
      left: lineBounds[index].x, top: lineBounds[index].y,
      right: lineBounds[index].x + lineBounds[index].width,
      bottom: lineBounds[index].y + lineBounds[index].height,
    }, 0, backingDy / 1.375);
  }
  const fraction = compare(fractional, 'fractional');
  t.diagnostic(`fractional phase: ${JSON.stringify({
    lines: fraction.lines.map(line => line.backingPixels),
    fullForm: fraction.fullForm.backingPixels, rigid: fraction.rigidComponent,
    backdrop: fraction.backdrop.cssPixels, pass: fraction.pass })}`);
  assert.equal(fraction.pass, true, 'mixed glyph phases within one backing pixel are allowed');
  assert.equal(fraction.rigidComponent.fail, false);
  assert.ok(fraction.lines.every(line => line.inkPixels >= 200));

  const full = { left: 40, top: 24, right: 280, bottom: 154 };
  const sweep = [];
  for (const shift of [0.25, 0.5, 0.75, 1, 2]) {
    const fractionalMutant = compare(shiftTargetInk(fractional, without, full, shift, 0), 'fractional');
    const integerMutant = compare(shiftTargetInk(expected, without, full, shift, 0), 'integer');
    sweep.push({ shiftImagePixels: shift,
      fractional: { pass: fractionalMutant.pass,
        lineBacking: fractionalMutant.lines.map(line => line.backingPixels.distance),
        rigidFail: fractionalMutant.rigidComponent.fail },
      integer: { pass: integerMutant.pass,
        lineBacking: integerMutant.lines.map(line => line.backingPixels.distance) } });
    if (shift === 1) assert.equal(integerMutant.pass, false,
      'a one-image-pixel rigid target shift must fail the integer control');
    if (shift === 2) {
      assert.equal(fractionalMutant.pass, false,
        'a two-pixel target shift must fail fractional per-line or rigid registration');
      assert.equal(fractionalMutant.rigidComponent.fail, true,
        'a two-pixel target shift must fail the rigid-component control');
    }
  }
  t.diagnostic(`phase sweep (fractional 1px is reported, not promised detectable): ${JSON.stringify(sweep)}`);
  const rigidSubpixel = compare(shiftTargetInk(expected, without, full, 0.6, 0), 'fractional');
  assert.ok(rigidSubpixel.lines.every(line => line.backingPixels.distance <= 1.1));
  assert.equal(rigidSubpixel.rigidComponent.fail, true,
    'same-direction movement above 0.5 backing pixels fails even under the per-line cap');
  const diagonalRigid = compare(shiftTargetInk(expected, without, full, 0.36, 0.36), 'fractional');
  t.diagnostic(`diagonal rigid ${JSON.stringify({ lines: diagonalRigid.lines.map(line => line.backingPixels),
    rigid: diagonalRigid.rigidComponent })}`);
  assert.ok(diagonalRigid.lines.every(line => Math.abs(line.backingPixels.x) < 0.5
    && Math.abs(line.backingPixels.y) < 0.5));
  assert.equal(diagonalRigid.rigidComponent.fail, true,
    'diagonal rigid movement must fail by common-direction projection, even when each axis is below 0.5');
  const missingLine = compare(expected, 'fractional', { linePixelBounds: lineBounds.slice(0, 2) });
  assert.equal(missingLine.pass, false, 'omitting a native Form line cannot pass whole-target coverage');
  assert.ok(missingLine.uncoveredTargetPixelCells > 0);
  const equalLumaRgba = new Uint8Array(withoutRgba);
  for (const lineTop of [37, 81, 125]) for (let glyph = 0; glyph < 23; glyph++) {
    const left = 46 + glyph * 10;
    for (let y = lineTop; y < lineTop + 17; y++) for (let x = left; x < left + 7; x++) {
      // Colored ink contrasts strongly in RGB yet almost matches the
      // luminance of both background checker colors.
      equalLumaRgba.set([90, 155, 175, 255], (y * image.width + x) * 4);
    }
  }
  const equalLumaExpected = encodePng(image, equalLumaRgba);
  const nonText = comparePhaseAwareCompositionRegistration({ actual: equalLumaExpected,
    expected: equalLumaExpected, expectedWithoutTarget: without,
    targetPixelBounds, linePixelBounds: [],
    nonTextPixelBounds: [targetPixelBounds], pixelGeometry, phase: 'fractional' });
  assert.equal(nonText.pass, true, 'non-text ink has a separate 0.5-backing-pixel gate');
  assert.ok(nonText.nonText[0].inkPixels >= 200,
    'RGB selector must see colored non-text ink even when luminance is nearly unchanged');
  const shiftedNonText = comparePhaseAwareCompositionRegistration({
    actual: shiftTargetInk(equalLumaExpected, without, full, 0.75, 0),
    expected: equalLumaExpected,
    expectedWithoutTarget: without, targetPixelBounds, linePixelBounds: [],
    nonTextPixelBounds: [targetPixelBounds], pixelGeometry, phase: 'fractional' });
  assert.equal(shiftedNonText.pass, false, 'non-text target movement must exceed its tighter cap');
  const globalShift = compare(shiftWholeImage(expected, 1, 0), 'fractional');
  assert.equal(globalShift.backdrop.pass, false, 'a whole-page shift must fail RGB G4');
});
