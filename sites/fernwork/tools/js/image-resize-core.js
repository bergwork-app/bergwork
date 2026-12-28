// Shared size rules for resizing one or many images (Image Tools and the
// image converter use the same modes so a batch behaves the same in both).

export const RESIZE_MODES = [
  { id: 'long-edge', label: 'Longest side', unit: 'px', presets: [3840, 2560, 1920, 1280, 800] },
  { id: 'width', label: 'Width', unit: 'px', presets: [3840, 2560, 1920, 1280, 800] },
  { id: 'height', label: 'Height', unit: 'px', presets: [2160, 1440, 1080, 720, 600] },
  { id: 'percent', label: 'Percent', unit: '%', presets: [75, 50, 33, 25] },
  { id: 'fit', label: 'Fit in box', unit: 'px', presets: [] },
];

export const DEFAULT_RESIZE = Object.freeze({
  mode: 'long-edge',
  value: 1920,
  boxWidth: 1920,
  boxHeight: 1080,
  allowUpscale: false,
});

function positive(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : null;
}

// Returns the output size for an image of width x height. The aspect ratio is
// always kept. Without allowUpscale an image that is already small enough
// keeps its size, so a batch never blows small images up.
export function targetSize(width, height, options = DEFAULT_RESIZE) {
  const w = positive(width);
  const h = positive(height);
  if (!w || !h) throw new Error('Image size is unknown.');
  const { mode, value, boxWidth, boxHeight, allowUpscale = false } = { ...DEFAULT_RESIZE, ...options };
  let scale;
  if (mode === 'percent') {
    const percent = positive(value);
    if (!percent) throw new Error('Enter a percentage above 0.');
    scale = percent / 100;
  } else if (mode === 'fit') {
    const bw = positive(boxWidth);
    const bh = positive(boxHeight);
    if (!bw || !bh) throw new Error('Enter a box width and height.');
    scale = Math.min(bw / w, bh / h);
  } else {
    const pixels = positive(value);
    if (!pixels) throw new Error('Enter a size in pixels.');
    const reference = mode === 'width' ? w : mode === 'height' ? h : Math.max(w, h);
    scale = pixels / reference;
  }
  if (!allowUpscale && mode !== 'percent') scale = Math.min(scale, 1);
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale)),
  };
}

export function describeResize(options = DEFAULT_RESIZE) {
  const { mode, value, boxWidth, boxHeight } = { ...DEFAULT_RESIZE, ...options };
  if (mode === 'percent') return `${value}%`;
  if (mode === 'fit') return `fit ${boxWidth}×${boxHeight} px`;
  if (mode === 'width') return `${value} px wide`;
  if (mode === 'height') return `${value} px high`;
  return `longest side ${value} px`;
}

// "photo.jpg" + 1280x853 + "jpeg" -> "photo-1280x853.jpg"
export function resizedFileName(name, size, extension) {
  const base = String(name || 'image').replace(/\.[^./\\]+$/, '') || 'image';
  return `${base}-${size.width}x${size.height}.${extension}`;
}

// Binary search over encoder quality for the best result that fits in
// targetBytes. encode(quality) must return a Blob for a quality in 0..1.
export async function encodeForTarget(encode, targetBytes, iterations = 8) {
  const target = Math.max(1, Number(targetBytes) || 1);
  let low = 0.01;
  let high = 1;
  let best = { blob: await encode(low), quality: low };
  if (best.blob.size > target) return best;
  for (let index = 0; index < iterations; index += 1) {
    const quality = (low + high) / 2;
    const blob = await encode(quality);
    if (blob.size <= target) {
      best = { blob, quality };
      low = quality;
    } else {
      high = quality;
    }
  }
  return best;
}
