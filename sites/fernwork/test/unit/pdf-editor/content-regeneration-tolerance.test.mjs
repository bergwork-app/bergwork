import test from 'node:test';
import assert from 'node:assert/strict';
import {
  CONTENT_REGENERATION_TOLERANCE,
  newProbeDiag,
  accumulateProbeWordDiff,
  probeDivergenceBudget,
  probeDivergenceIsWithinTolerance,
} from '../../../../../packages/pdf-editor/src/pdf-editor/engine/content-regeneration-tolerance.js';

const WHITE = 0xffffffff >>> 0;
// One BGRA channel shifted by `delta` from opaque white.
function pixel(delta) {
  const v = Math.max(0, 255 - delta) & 0xff;
  return ((0xff << 24) | (0xff << 16) | (0xff << 8) | v) >>> 0;
}

test('identical pages are always within tolerance', () => {
  const diag = newProbeDiag();
  assert.equal(probeDivergenceIsWithinTolerance(diag, 8_000_000), true);
  assert.equal(diag.diffPixels, 0);
});

test('a small localized blend seam is tolerated (the survey-plan false positive)', () => {
  const diag = newProbeDiag();
  // The measured real case: ~540 significant differing pixels on an 8.05M page.
  for (let i = 0; i < 540; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(200), i);
  // Plus some pure anti-aliasing noise that must not count as significant.
  for (let i = 0; i < 400; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(3), 1000 + i);
  assert.equal(diag.significantPixels, 540);
  assert.equal(probeDivergenceIsWithinTolerance(diag, 8_053_738), true);
});

test('gross divergence (dropped/relocated content) is rejected', () => {
  const diag = newProbeDiag();
  // 1% of the page changing strongly is far above any re-serialization noise.
  const comparedPixels = 8_053_738;
  const gross = Math.floor(comparedPixels * 0.01);
  for (let i = 0; i < gross; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(200), i);
  assert.equal(probeDivergenceIsWithinTolerance(diag, comparedPixels), false);
});

test('a global sub-threshold re-composite (unbounded shading) is rejected by area', () => {
  const diag = newProbeDiag();
  // The measured unbounded-axial-shading case: ~38.7% of the page differs, but
  // every pixel only by delta <= 2 (zero significant pixels). The area rule
  // must still reject it as a globally lossy re-serialization.
  const comparedPixels = 145_600;
  const diffPixels = Math.floor(comparedPixels * 0.387);
  for (let i = 0; i < diffPixels; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(2), i);
  assert.equal(diag.significantPixels, 0);
  assert.equal(probeDivergenceIsWithinTolerance(diag, comparedPixels), false);
});

test('a moderate sub-threshold area (localized translucent edit) is tolerated', () => {
  const diag = newProbeDiag();
  // 10% of the page differs by pure noise: under the global-area ceiling and
  // with zero significant pixels, so a localized translucent edit is allowed.
  const comparedPixels = 1_000_000;
  for (let i = 0; i < 100_000; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(2), i);
  assert.equal(probeDivergenceIsWithinTolerance(diag, comparedPixels), true);
});

test('sub-threshold per-channel noise never counts as significant', () => {
  const diag = newProbeDiag();
  const noisy = CONTENT_REGENERATION_TOLERANCE.channelDelta; // exactly at the threshold
  for (let i = 0; i < 100_000; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(noisy), i);
  assert.equal(diag.diffPixels, 100_000);
  assert.equal(diag.significantPixels, 0);
  assert.equal(probeDivergenceIsWithinTolerance(diag, 1_000_000), true);
});

test('budget respects the floor, the page fraction, and the small-page cap', () => {
  // Mid-size page where the floor dominates the 0.1% fraction but stays under
  // the 25% cap: 3M px -> fraction 3000, floor 5000, cap 750k -> floor wins.
  assert.equal(probeDivergenceBudget(3_000_000), CONTENT_REGENERATION_TOLERANCE.minDivergentFloor);
  // Tiny page: the 25% cap holds the floor down so a small page cannot be
  // mostly rewritten and still pass.
  assert.equal(
    probeDivergenceBudget(1000),
    Math.floor(1000 * CONTENT_REGENERATION_TOLERANCE.maxToleratedFraction),
  );
  // Large page: the 0.1% fraction dominates.
  const big = 50_000_000;
  assert.equal(
    probeDivergenceBudget(big),
    Math.floor(big * CONTENT_REGENERATION_TOLERANCE.maxDivergentFraction),
  );
});

test('divergence just over the floor on a small page is rejected', () => {
  const diag = newProbeDiag();
  const comparedPixels = 500_000; // fraction budget (500) < floor (5000)
  const over = CONTENT_REGENERATION_TOLERANCE.minDivergentFloor + 1;
  for (let i = 0; i < over; i += 1) accumulateProbeWordDiff(diag, WHITE, pixel(200), i);
  assert.equal(probeDivergenceIsWithinTolerance(diag, comparedPixels), false);
});
