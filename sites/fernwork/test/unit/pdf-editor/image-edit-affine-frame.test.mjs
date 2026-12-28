import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const source = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-shell.jsx', import.meta.url),
  'utf8').replace(/\r\n/gu, '\n');

function functionSource(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} exists`);
  const end = source.indexOf('\n}\n', start);
  assert.ok(end > start, `${name} has a complete body`);
  return source.slice(start, end + 2);
}

const compute = new Function('indices',
  `const QUAD_CORNER_INDICES = indices;\n` +
  `${functionSource('imageAffineFrame')}\n` +
  `${functionSource('imageFrameIsIdentity')}\n` +
  `${functionSource('affineImageStyle')}\n` +
  'return { imageAffineFrame, imageFrameIsIdentity, affineImageStyle };')
  ({ tl: 3, tr: 2, bl: 0 });

test('edited native image converts a rotated quad to an affine frame before CSS painting', () => {
  const component = source.slice(source.indexOf('function ImageEditObject('),
    source.indexOf('\nfunction ', source.indexOf('function ImageEditObject(') + 1));
  assert.match(component, /imageAffineFrame\(imageLocalQuad, imageQuadCornerIndices\(current\)\)/u);
  assert.equal((component.match(/style=\{imageAffine\}/gu) || []).length, 1);
  assert.match(component, /style=\{\{ \.\.\.imageAffine, opacity:/u);
  assert.doesNotMatch(component, /affineImageStyle\(imageLocalQuad/u);

  // PDFium's corner order is BL, BR, TR, TL. This quarter-turn must become
  // a 2D basis and translation, not pass the four-point array to CSS.
  const localQuad = [
    { x: 0, y: 0 }, { x: 0, y: 100 },
    { x: 60, y: 100 }, { x: 60, y: 0 },
  ];
  const frame = compute.imageAffineFrame(localQuad);
  assert.deepEqual(frame, {
    origin: { x: 60, y: 0 },
    inline: { x: 0, y: 100 },
    block: { x: -60, y: 0 },
  });
  assert.equal(compute.imageFrameIsIdentity(frame, 60, 100), false);
  assert.equal(compute.affineImageStyle(frame, 2).transform,
    'matrix(0, 200, -120, 0, 120, 0)');
  assert.equal(compute.affineImageStyle(frame, 2).left,
    'calc(-1 * var(--pdf-imagebox-border-width, 1px))');
  const theme = readFileSync(new URL('../../../../../packages/pdf-editor/src/pdf-tools-theme.css', import.meta.url), 'utf8');
  assert.match(theme, /\.oo-pdf-imagebox \{\s*--pdf-imagebox-border-width: 1px/u);
  assert.match(theme, /\.oo-pdf-imagebox\.is-selected \{\s*--pdf-imagebox-border-width: 2px/u);
});

test('quarter-turn image previews refresh their affine frame during and after resize', () => {
  for (const componentName of ['ImageRegion', 'ImageEditObject']) {
    const start = source.indexOf(`function ${componentName}(`);
    const end = source.indexOf('\nfunction ', start + 1);
    const component = source.slice(start, end);
    assert.match(component, /if \(hasQuadHit \|\| \(needsImageAffine && drag\.handle\)\) setDraftEdit\(nextEdit\)/u,
      `${componentName} must publish its mid-resize bitmap dimensions`);
    const committedLine = component.split('\n').find(line =>
      line.includes('setDraftEdit(committedPatch)'));
    assert.match(committedLine || '', /hasQuadHit \|\| \(needsImageAffine && drag\.handle\)/u,
      `${componentName} must retain the resized bitmap through its pending commit`);
  }
  const resizedQuarterTurn = [
    { x: 0, y: 0 }, { x: 0, y: 124 },
    { x: 80, y: 124 }, { x: 80, y: 0 },
  ];
  const frame = compute.imageAffineFrame(resizedQuarterTurn);
  assert.equal(Math.hypot(frame.inline.x, frame.inline.y), 124);
  assert.equal(Math.hypot(frame.block.x, frame.block.y), 80);
});
