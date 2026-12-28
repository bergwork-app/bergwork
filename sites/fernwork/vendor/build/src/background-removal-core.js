/**
 * Background removal: small helpers without DOM, worker or model code, so they
 * run in Node (test/unit/background-removal-core.test.mjs). The models and
 * their pre/post-processing come from the image editor
 * (background-removal-models.js); the browser glue lives in
 * background-removal.js (main thread) and background-removal-worker.js
 * (ONNX Runtime inference).
 */

export function formatMegabytes(bytes) {
  return `${Math.round((Number(bytes) || 0) / 1e6)} MB`;
}

/**
 * Alpha matte to RGBA pixels usable as a `destination-in` mask. Colour is
 * irrelevant for that composite, only alpha is kept.
 */
export function alphaToMaskRgba(alpha) {
  const rgba = new Uint8ClampedArray(alpha.length * 4);
  for (let i = 0, p = 3; i < alpha.length; i += 1, p += 4) rgba[p] = alpha[i];
  return rgba;
}

/**
 * Map a worker/main-thread phase to the label and bar value shown in the
 * Background panel. Labels follow the previous implementation's wording.
 */
export function backgroundProgress(phase, fraction = 0, detail = {}) {
  const f = Math.min(1, Math.max(0, Number(fraction) || 0));
  const pct = Math.round(f * 100);
  switch (phase) {
    case 'engine':
      return { label: 'Loading background engine...', value: 0.08 };
    case 'model': {
      const size = detail.total ? ` of ${formatMegabytes(detail.total)}` : '';
      return { label: `Downloading background model ${pct}%${size}`, value: 0.15 + f * 0.6 };
    }
    case 'model-cached':
      return { label: 'Using cached background model', value: 0.75 };
    case 'session':
      return { label: 'Preparing background model...', value: 0.78 };
    case 'inference':
      return { label: 'Removing background...', value: 0.82 };
    case 'compose':
      return { label: 'Preparing transparent PNG...', value: 0.92 };
    default:
      return { label: 'Loading background removal module...', value: 0.03 };
  }
}
