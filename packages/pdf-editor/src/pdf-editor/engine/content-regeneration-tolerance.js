// Fidelity tolerance for the transparent-page content-regeneration probe.
//
// The probe re-applies a prepared edit and its exact inverse on a private
// clone, re-saves, and compares the rendered page against the committed
// baseline. Because forward+inverse is a geometric no-op, any residual pixel
// difference is PDFium re-serialization fidelity of otherwise-identical
// content, never the edit's visible effect. On transparent pages PDFium
// re-composites a translucent region slightly differently on every save, so a
// byte-exact comparison rejects legitimate edits.
//
// We instead reject only when the divergence is *substantial* — a large enough
// share of the page to signal dropped or relocated content rather than a
// localized blend-seam shimmer. Measured baseline: a legitimate text rotate on
// a translucent survey plan diverges by ~540 significant pixels out of 8.05M
// (0.0067%); genuine corruption changes orders of magnitude more.
export const CONTENT_REGENERATION_TOLERANCE = Object.freeze({
  // Per-channel difference at or below this counts as re-encode/anti-aliasing
  // noise and is not tallied as a "significant" pixel.
  channelDelta: 12,
  // Reject once significant pixels exceed this fraction of the compared page.
  maxDivergentFraction: 0.001,
  // ...but always tolerate at least this many significant pixels, so a small
  // localized blend seam on a small page is never blocked.
  minDivergentFloor: 5000,
  // ...yet never tolerate a large *share* of the page. A forward+inverse
  // no-op that re-composites this much of the page is corruption, not a seam,
  // so this caps the absolute floor for small pages.
  maxToleratedFraction: 0.25,
  // A second, independent unsafe signal: if this share of the page differs at
  // all after the no-op round-trip — even by sub-threshold amounts — the
  // re-serialization is globally lossy (e.g. an unbounded axial shading that
  // re-composites the whole page), not a localized seam. Localized edits, even
  // large ones, touch far less than this.
  maxDiffAreaFraction: 0.2,
});

export function newProbeDiag() {
  return {
    diffPixels: 0,
    significantPixels: 0,
    maxChannelDelta: 0,
    deltaLE4: 0,
    deltaLE16: 0,
    deltaLE48: 0,
    deltaGT48: 0,
    firstIndex: -1,
  };
}

// baselineWord / regeneratedWord are packed 32-bit BGRA pixels.
export function accumulateProbeWordDiff(diag, baselineWord, regeneratedWord, index) {
  const b0 = baselineWord & 0xff;
  const b1 = (baselineWord >>> 8) & 0xff;
  const b2 = (baselineWord >>> 16) & 0xff;
  const b3 = (baselineWord >>> 24) & 0xff;
  const r0 = regeneratedWord & 0xff;
  const r1 = (regeneratedWord >>> 8) & 0xff;
  const r2 = (regeneratedWord >>> 16) & 0xff;
  const r3 = (regeneratedWord >>> 24) & 0xff;
  const delta = Math.max(
    Math.abs(b0 - r0),
    Math.abs(b1 - r1),
    Math.abs(b2 - r2),
    Math.abs(b3 - r3),
  );
  diag.diffPixels += 1;
  if (delta > CONTENT_REGENERATION_TOLERANCE.channelDelta) diag.significantPixels += 1;
  if (delta > diag.maxChannelDelta) diag.maxChannelDelta = delta;
  if (delta <= 4) diag.deltaLE4 += 1;
  else if (delta <= 16) diag.deltaLE16 += 1;
  else if (delta <= 48) diag.deltaLE48 += 1;
  else diag.deltaGT48 += 1;
  if (diag.firstIndex < 0) diag.firstIndex = index;
  return diag;
}

export function probeDivergenceBudget(comparedPixels) {
  const pixels = comparedPixels || 0;
  const budget = Math.max(
    CONTENT_REGENERATION_TOLERANCE.minDivergentFloor,
    Math.floor(pixels * CONTENT_REGENERATION_TOLERANCE.maxDivergentFraction),
  );
  // Never let the absolute floor tolerate a large share of a small page.
  return Math.min(budget, Math.floor(pixels * CONTENT_REGENERATION_TOLERANCE.maxToleratedFraction));
}

export function probeDivergenceIsWithinTolerance(diag, comparedPixels) {
  if (!diag || diag.diffPixels === 0) return true;
  const pixels = comparedPixels || 0;
  const budget = probeDivergenceBudget(pixels);
  diag.budget = budget;
  diag.comparedPixels = comparedPixels;
  // Global re-composite: too much of the page changed at all.
  if (pixels > 0 && diag.diffPixels > pixels * CONTENT_REGENERATION_TOLERANCE.maxDiffAreaFraction) {
    return false;
  }
  // Localized corruption: too many strongly-changed pixels.
  return diag.significantPixels <= budget;
}
