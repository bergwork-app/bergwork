// Node-side PNG comparison for PDF drag previews and independent P0/P1/P2 references.
// Zones are PDF-space rectangles (origin bottom-left). A zone check covers both
// vacated source and moved target, so a ghost or a flat fill cannot be hidden by
// the large unchanged page area.
import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';

export type Rect = { x: number; y: number; width: number; height: number };
export type PixelInput = string | Uint8Array;
export type DecodedPng = { width: number; height: number; rgba: Uint8Array };
export type PixelRegion = { name: string; bounds: Rect; maxBadPixelRatio?: number };
export type PixelComparisonOptions = {
  actual: PixelInput;
  expected: PixelInput;
  page: { width: number; height: number };
  regions: PixelRegion[];
  actualPageRect?: Rect; // pixel-space crop, origin top-left
  expectedPageRect?: Rect;
  channelTolerance?: number;
  neighborhoodRadius?: number; // expected-image pixels, for AA/render-grid differences
  maxPageBadPixelRatio?: number;
  maxRegionBadPixelRatio?: number;
  maxTileBadPixelRatio?: number;
  tileSizePdf?: number;
};
export type PixelRegionResult = {
  name: string;
  pixels: number;
  badPixels: number;
  badPixelRatio: number;
  meanChannelError: number;
  maxBadPixelRatio: number;
  maxTileBadPixelRatio: number;
  tileBadPixelRatioLimit: number;
  pass: boolean;
};
export type PixelComparisonResult = {
  pass: boolean;
  page: PixelRegionResult;
  regions: PixelRegionResult[];
  actualSize: { width: number; height: number };
  expectedSize: { width: number; height: number };
};

export type ScaleAwareResult = {
  pass: boolean;
  interiorBadRatio: number;
  interiorMaxError: number;
  strongOutsideEdge: number;
  lowPassBadRatio: number;
  edgePixels: number;
  comparedPixels: number;
};
export type RegistrationResult = {
  pass: boolean;
  target: { dx: number; dy: number; distance: number; residual: number; inkPixels: number };
  backdrop: { dx: number; dy: number; distance: number; residual: number; samplePixels: number };
  maxTargetDisplacement: number;
  /** Additional target boxes measured against the same decoded native rasters. */
  extraTargets?: Array<{ dx: number; dy: number; distance: number; residual: number; inkPixels: number }>;
};

export type PhaseRegistrationGeometry = {
  /** Pixels in the supplied PNGs per CSS pixel, usually 1 for scale:'css'. */
  screenshotPixelsPerCss: { x: number; y: number };
  previewBackingPixelsPerCss: { x: number; y: number };
  pageBackingPixelsPerCss: { x: number; y: number };
};
export type PhaseTargetRegistration = {
  bounds: Rect;
  imagePixels: { x: number; y: number; distance: number };
  cssPixels: { x: number; y: number; distance: number };
  backingPixels: { x: number; y: number; distance: number };
  residual: number;
  inkPixels: number;
  limitBackingPixels: number;
  pass: boolean;
};
export type PhaseRegistrationResult = {
  pass: boolean;
  phase: 'fractional' | 'integer';
  fullForm: PhaseTargetRegistration;
  lines: PhaseTargetRegistration[];
  nonText: PhaseTargetRegistration[];
  backdrop: { cssPixels: { x: number; y: number; distance: number };
    imagePixels: { x: number; y: number; distance: number };
    residual: number; samplePixels: number; pass: boolean };
  rigidComponent: { fail: boolean; direction: { x: number; y: number };
    minimumProjectionBackingPixels: number };
  limitsBackingPixels: { line: number; nonText: number };
  uncoveredTargetPixelCells: number;
};

const PNG_SIGNATURE = [137, 80, 78, 71, 13, 10, 26, 10];
function bytes(input: PixelInput): Uint8Array {
  return typeof input === 'string' ? readFileSync(input) : input;
}
function readU32(data: Uint8Array, offset: number): number {
  return ((data[offset] << 24) | (data[offset + 1] << 16) | (data[offset + 2] << 8) | data[offset + 3]) >>> 0;
}
function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const da = Math.abs(p - a), db = Math.abs(p - b), dc = Math.abs(p - c);
  return da <= db && da <= dc ? a : db <= dc ? b : c;
}

/** Decode ordinary 8-bit, non-interlaced PNGs without relying on a transitive package. */
export function decodePng(input: PixelInput): DecodedPng {
  const data = bytes(input);
  if (PNG_SIGNATURE.some((value, i) => data[i] !== value)) throw new Error('Not a PNG');
  let offset = 8, width = 0, height = 0, colorType = -1, depth = -1, interlace = -1;
  const idat: Uint8Array[] = [];
  while (offset + 12 <= data.length) {
    const length = readU32(data, offset);
    const type = String.fromCharCode(...data.subarray(offset + 4, offset + 8));
    const body = data.subarray(offset + 8, offset + 8 + length);
    if (body.length !== length) throw new Error('Truncated PNG chunk');
    if (type === 'IHDR') {
      width = readU32(body, 0); height = readU32(body, 4);
      depth = body[8]; colorType = body[9]; interlace = body[12];
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!width || !height || depth !== 8 || interlace !== 0 || ![0, 2, 6].includes(colorType)) {
    throw new Error(`Unsupported PNG: ${width}x${height}, depth ${depth}, color ${colorType}, interlace ${interlace}`);
  }
  const channels = colorType === 0 ? 1 : colorType === 2 ? 3 : 4;
  const stride = width * channels;
  const raw = inflateSync(Buffer.concat(idat));
  if (raw.length !== height * (stride + 1)) throw new Error('Unexpected PNG scanline size');
  const rgba = new Uint8Array(width * height * 4);
  let previous = new Uint8Array(stride), scan = new Uint8Array(stride);
  for (let y = 0; y < height; y++) {
    const row = y * (stride + 1), filter = raw[row];
    if (filter > 4) throw new Error(`Unsupported PNG filter ${filter}`);
    for (let i = 0; i < stride; i++) {
      const left = i >= channels ? scan[i - channels] : 0;
      const up = previous[i], upperLeft = i >= channels ? previous[i - channels] : 0;
      const predictor = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up
        : filter === 3 ? Math.floor((left + up) / 2) : paeth(left, up, upperLeft);
      scan[i] = (raw[row + 1 + i] + predictor) & 255;
    }
    for (let x = 0; x < width; x++) {
      const source = x * channels, target = (y * width + x) * 4;
      rgba[target] = scan[source];
      rgba[target + 1] = channels === 1 ? scan[source] : scan[source + 1];
      rgba[target + 2] = channels === 1 ? scan[source] : scan[source + 2];
      rgba[target + 3] = channels === 4 ? scan[source + 3] : 255;
    }
    [scan, previous] = [previous, scan];
  }
  return { width, height, rgba };
}

function opaqueColor(image: DecodedPng, x: number, y: number): [number, number, number] {
  const ix = Math.max(0, Math.min(image.width - 1, Math.round(x)));
  const iy = Math.max(0, Math.min(image.height - 1, Math.round(y)));
  const index = (iy * image.width + ix) * 4;
  const alpha = image.rgba[index + 3] / 255;
  return [0, 1, 2].map((channel) => Math.round(image.rgba[index + channel] * alpha + 255 * (1 - alpha))) as [number, number, number];
}
function colorError(a: readonly number[], b: readonly number[]): number {
  return Math.max(Math.abs(a[0] - b[0]), Math.abs(a[1] - b[1]), Math.abs(a[2] - b[2]));
}
function validateRect(rect: Rect, image: DecodedPng): void {
  if (![rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
      || rect.width <= 0 || rect.height <= 0 || rect.x < 0 || rect.y < 0
      || rect.x + rect.width > image.width + 0.01 || rect.y + rect.height > image.height + 0.01) {
    throw new Error(`Invalid image page rectangle ${JSON.stringify(rect)} for ${image.width}x${image.height}`);
  }
}

/** Compare full page and each critical PDF-space region at the actual screenshot's resolution. */
export function compareCompositionPng(options: PixelComparisonOptions): PixelComparisonResult {
  const actual = decodePng(options.actual), expected = decodePng(options.expected);
  const aRect = options.actualPageRect ?? { x: 0, y: 0, width: actual.width, height: actual.height };
  const eRect = options.expectedPageRect ?? { x: 0, y: 0, width: expected.width, height: expected.height };
  validateRect(aRect, actual); validateRect(eRect, expected);
  if (![options.page.width, options.page.height].every(Number.isFinite)
      || options.page.width <= 0 || options.page.height <= 0) throw new Error('Invalid PDF page size');
  if (!options.regions.length) throw new Error('Supply source and target regions');
  const names = new Set(options.regions.map((region) => region.name));
  if (!names.has('source') || !names.has('target')) throw new Error('Both source and target regions are required');
  const tolerance = options.channelTolerance ?? 42;
  const radius = options.neighborhoodRadius ?? 1;
  const tileSizePdf = options.tileSizePdf ?? 12;
  const tileLimit = options.maxTileBadPixelRatio ?? 0.18;
  if (!Number.isInteger(radius) || radius < 0 || radius > 2) throw new Error('neighborhoodRadius must be an integer from 0 to 2');
  if (!Number.isFinite(tolerance) || tolerance < 0 || tolerance > 80) throw new Error('channelTolerance must be between 0 and 80');
  if (!Number.isFinite(tileSizePdf) || tileSizePdf < 4 || tileSizePdf > 30) throw new Error('tileSizePdf must be between 4 and 30');
  for (const [name, value] of [['maxPageBadPixelRatio', options.maxPageBadPixelRatio ?? 0.02],
      ['maxRegionBadPixelRatio', options.maxRegionBadPixelRatio ?? 0.04],
      ['maxTileBadPixelRatio', tileLimit]] as const) {
    if (!Number.isFinite(value) || value < 0 || value > 0.25) throw new Error(`${name} must be between 0 and 0.25`);
  }
  const score = (name: string, bounds: Rect, maxBadPixelRatio: number): PixelRegionResult => {
    if (![bounds.x, bounds.y, bounds.width, bounds.height, maxBadPixelRatio].every(Number.isFinite)
      || bounds.x < 0 || bounds.y < 0 || bounds.width <= 0 || bounds.height <= 0
      || bounds.x + bounds.width > options.page.width + 0.01
      || bounds.y + bounds.height > options.page.height + 0.01
      || maxBadPixelRatio < 0 || maxBadPixelRatio > 0.25) {
      throw new Error(`Invalid PDF comparison region ${name}: ${JSON.stringify(bounds)}`);
    }
    const left = Math.max(0, Math.floor(aRect.x + bounds.x / options.page.width * aRect.width));
    const right = Math.min(actual.width, Math.ceil(aRect.x + (bounds.x + bounds.width) / options.page.width * aRect.width));
    const top = Math.max(0, Math.floor(aRect.y + (options.page.height - bounds.y - bounds.height) / options.page.height * aRect.height));
    const bottom = Math.min(actual.height, Math.ceil(aRect.y + (options.page.height - bounds.y) / options.page.height * aRect.height));
    const tileWidth = Math.max(1, tileSizePdf / options.page.width * aRect.width);
    const tileHeight = Math.max(1, tileSizePdf / options.page.height * aRect.height);
    const tileColumns = Math.ceil((right - left) / tileWidth);
    const tileCounts = new Uint32Array(tileColumns * Math.ceil((bottom - top) / tileHeight));
    const tileBad = new Uint32Array(tileCounts.length);
    let pixels = 0, badPixels = 0, sumError = 0;
    for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
      const u = (x + 0.5 - aRect.x) / aRect.width;
      const v = (y + 0.5 - aRect.y) / aRect.height;
      if (u < 0 || u > 1 || v < 0 || v > 1) continue;
      const actualColor = opaqueColor(actual, x, y);
      const ex = eRect.x + u * eRect.width - 0.5, ey = eRect.y + v * eRect.height - 0.5;
      let error = 255;
      for (let dy = -radius; dy <= radius; dy++) for (let dx = -radius; dx <= radius; dx++) {
        error = Math.min(error, colorError(actualColor, opaqueColor(expected, ex + dx, ey + dy)));
      }
      const tile = Math.floor((y - top) / tileHeight) * tileColumns + Math.floor((x - left) / tileWidth);
      pixels++; sumError += error; tileCounts[tile]++;
      if (error > tolerance) { badPixels++; tileBad[tile]++; }
    }
    if (!pixels) throw new Error(`Empty comparison zone: ${name}`);
    const badPixelRatio = badPixels / pixels;
    let maxTileBadPixelRatio = 0;
    const minimumTilePixels = Math.max(16, Math.floor(tileWidth * tileHeight * 0.4));
    for (let i = 0; i < tileCounts.length; i++) {
      if (tileCounts[i] >= minimumTilePixels) maxTileBadPixelRatio = Math.max(maxTileBadPixelRatio, tileBad[i] / tileCounts[i]);
    }
    return { name, pixels, badPixels, badPixelRatio, meanChannelError: sumError / pixels,
      maxBadPixelRatio, maxTileBadPixelRatio, tileBadPixelRatioLimit: tileLimit,
      pass: badPixelRatio <= maxBadPixelRatio && maxTileBadPixelRatio <= tileLimit };
  };
  const page = score('page', { x: 0, y: 0, ...options.page }, options.maxPageBadPixelRatio ?? 0.02);
  const regions = options.regions.map((region) => score(region.name, region.bounds,
    region.maxBadPixelRatio ?? options.maxRegionBadPixelRatio ?? 0.04));
  return { pass: page.pass && regions.every((region) => region.pass), page, regions,
    actualSize: { width: actual.width, height: actual.height },
    expectedSize: { width: expected.width, height: expected.height } };
}

export function assertCompositionPngMatches(options: PixelComparisonOptions): PixelComparisonResult {
  const result = compareCompositionPng(options);
  if (!result.pass) {
    const failures = [result.page, ...result.regions].filter((region) => !region.pass)
      .map((region) => `${region.name}: ${(region.badPixelRatio * 100).toFixed(2)}% bad (limit ${(region.maxBadPixelRatio * 100).toFixed(2)}%), hottest tile ${(region.maxTileBadPixelRatio * 100).toFixed(2)}% (limit ${(region.tileBadPixelRatioLimit * 100).toFixed(2)}%)`);
    throw new Error(`Drag composition pixels differ: ${failures.join('; ')}`);
  }
  return result;
}

/** Bounded allowance for one-device-pixel resampling seams, never for missing interior paint. */
export function compareScaleAwareCompositionPng(actualInput: PixelInput, expectedInput: PixelInput): ScaleAwareResult {
  const actual = decodePng(actualInput), expected = decodePng(expectedInput);
  if (actual.width !== expected.width || actual.height !== expected.height) {
    throw new Error('Scale-aware comparison requires equal CSS pixel dimensions');
  }
  const { width, height } = expected, count = width * height;
  const gradient = new Uint8Array(count), edge = new Uint8Array(count);
  const color = (image: DecodedPng, x: number, y: number) => opaqueColor(image, x, y);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const here = color(expected, x, y);
    if (colorError(here, color(expected, x - 1, y)) > 48
      || colorError(here, color(expected, x + 1, y)) > 48
      || colorError(here, color(expected, x, y - 1)) > 48
      || colorError(here, color(expected, x, y + 1)) > 48) gradient[y * width + x] = 1;
  }
  // One device pixel on either side of each genuine reference edge.
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    if (!gradient[y * width + x]) continue;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
      const xx = x + dx, yy = y + dy;
      if (xx >= 0 && xx < width && yy >= 0 && yy < height) edge[yy * width + xx] = 1;
    }
  }
  let interior = 0, interiorBad = 0, interiorMaxError = 0, strongOutsideEdge = 0, edgePixels = 0;
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const index = y * width + x, error = colorError(color(actual, x, y), color(expected, x, y));
    if (edge[index]) { edgePixels++; continue; }
    interior++;
    interiorMaxError = Math.max(interiorMaxError, error);
    if (error > 42) { interiorBad++; strongOutsideEdge++; }
  }
  let lowPassCount = 0, lowPassBad = 0;
  for (let y = 0; y + 1 < height; y += 2) for (let x = 0; x + 1 < width; x += 2) {
    const average = (image: DecodedPng) => {
      const pixels = [color(image, x, y), color(image, x + 1, y),
        color(image, x, y + 1), color(image, x + 1, y + 1)];
      return [0, 1, 2].map(channel => Math.round(pixels.reduce((sum, pixel) => sum + pixel[channel], 0) / 4));
    };
    lowPassCount++;
    if (colorError(average(actual), average(expected)) > 42) lowPassBad++;
  }
  const interiorBadRatio = interior ? interiorBad / interior : 1;
  const lowPassBadRatio = lowPassCount ? lowPassBad / lowPassCount : 1;
  return { pass: interiorBadRatio <= 0.001 && interiorMaxError <= 96 && lowPassBadRatio <= 0.01,
    interiorBadRatio, interiorMaxError, strongOutsideEdge, lowPassBadRatio, edgePixels,
    comparedPixels: count };
}

/** Separate ink registration from AA: a 1px glyph shift can live entirely inside an edge mask. */
export function compareCompositionRegistration(options: {
  actual: PixelInput; expected: PixelInput; expectedWithoutTarget: PixelInput;
  targetPixelBounds: Rect; coarserRasterScale: number; extraTargetPixelBounds?: Rect[];
  targetChannelMode?: 'luma' | 'rgb'; extraTargetChannelModes?: Array<'luma' | 'rgb'>;
}): RegistrationResult {
  const actual = decodePng(options.actual), expected = decodePng(options.expected);
  const without = decodePng(options.expectedWithoutTarget);
  if (actual.width !== expected.width || actual.height !== expected.height
      || without.width !== expected.width || without.height !== expected.height) {
    throw new Error('Registration inputs must have identical CSS pixel dimensions');
  }
  const { width, height } = expected, count = width * height;
  const bounds = options.targetPixelBounds;
  const validBounds = (rect: Rect) => [rect.x, rect.y, rect.width, rect.height].every(Number.isFinite)
    && rect.width > 0 && rect.height > 0 && rect.x >= 0 && rect.y >= 0
    && rect.x + rect.width <= width && rect.y + rect.height <= height;
  if (!validBounds(bounds) || !Number.isFinite(options.coarserRasterScale)
      || options.coarserRasterScale <= 0
      || !(options.extraTargetPixelBounds ?? []).every(validBounds)) {
    throw new Error('Invalid target registration bounds or raster scale');
  }
  if ((options.extraTargetChannelModes
      && options.extraTargetChannelModes.length !== (options.extraTargetPixelBounds?.length ?? 0))
      || [options.targetChannelMode ?? 'luma', ...(options.extraTargetChannelModes ?? [])]
        .some(mode => mode !== 'luma' && mode !== 'rgb')) {
    throw new Error('Each target region needs a supported luminance or RGB channel mode');
  }
  const luma = (image: DecodedPng) => {
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const alpha = image.rgba[i * 4 + 3] / 255;
      values[i] = (0.2126 * image.rgba[i * 4] + 0.7152 * image.rgba[i * 4 + 1]
        + 0.0722 * image.rgba[i * 4 + 2]) * alpha + 255 * (1 - alpha);
    }
    return values;
  };
  const blur = (values: Float32Array) => {
    const output = new Float32Array(count);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const right = Math.min(width - 1, x + 1), bottom = Math.min(height - 1, y + 1);
      output[y * width + x] = (values[y * width + x] + values[y * width + right]
        + values[bottom * width + x] + values[bottom * width + right]) / 4;
    }
    return output;
  };
  const originalExpected = luma(expected), originalWithout = luma(without);
  const ref = blur(originalExpected), held = blur(luma(actual));
  // Luminance is appropriate for glyph ink, but colored checker edges can be
  // almost isoluminant. G4 must register the backdrop in RGB space as well.
  const rgbChannel = (image: DecodedPng, channel: number) => {
    const values = new Float32Array(count);
    for (let i = 0; i < count; i++) {
      const alpha = image.rgba[i * 4 + 3] / 255;
      values[i] = image.rgba[i * 4 + channel] * alpha + 255 * (1 - alpha);
    }
    return blur(values);
  };
  const backdropRef = [0, 1, 2].map(channel => rgbChannel(expected, channel));
  const backdropHeld = [0, 1, 2].map(channel => rgbChannel(actual, channel));
  const targetMode = options.targetChannelMode ?? 'luma';
  const needsRgbTarget = targetMode === 'rgb'
    || (options.extraTargetChannelModes ?? []).includes('rgb');
  const withoutRgb = needsRgbTarget ? [0, 1, 2].map(channel => rgbChannel(without, channel)) : [];
  const ink = new Uint8Array(count);
  const targetSamplesFor = (rect: Rect, markInk: boolean, mode: 'luma' | 'rgb') => {
    const samples: Array<{ x: number; y: number; weight: number }> = [];
    const left = Math.floor(rect.x), right = Math.ceil(rect.x + rect.width);
    const top = Math.floor(rect.y), bottom = Math.ceil(rect.y + rect.height);
    for (let y = Math.max(2, top); y < Math.min(height - 2, bottom); y++) {
      for (let x = Math.max(2, left); x < Math.min(width - 2, right); x++) {
        const index = y * width + x;
        const difference = mode === 'rgb'
          ? Math.max(Math.abs(backdropRef[0][index] - withoutRgb[0][index]),
            Math.abs(backdropRef[1][index] - withoutRgb[1][index]),
            Math.abs(backdropRef[2][index] - withoutRgb[2][index]))
          : Math.abs(originalExpected[index] - originalWithout[index]);
        if (difference < 24) continue;
        if (markInk) ink[index] = 1;
        samples.push({ x, y, weight: Math.min(1, difference / 96) });
      }
    }
    return samples;
  };
  const targetSamples = targetSamplesFor(bounds, true, targetMode);
  const backdropSamples: Array<{ x: number; y: number; weight: number }> = [];
  for (let y = 4; y < height - 4; y++) for (let x = 4; x < width - 4; x++) {
    let nearInk = false;
    for (let dy = -3; dy <= 3 && !nearInk; dy++) for (let dx = -3; dx <= 3; dx++) {
      if (ink[(y + dy) * width + x + dx]) { nearInk = true; break; }
    }
    if (nearInk) continue;
    const index = y * width + x;
    let gradient = 0;
    for (const channel of backdropRef) {
      gradient = Math.max(gradient, Math.abs(channel[index] - channel[index - 1]),
        Math.abs(channel[index] - channel[index + 1]),
        Math.abs(channel[index] - channel[index - width]),
        Math.abs(channel[index] - channel[index + width]));
    }
    if (gradient >= 18) backdropSamples.push({ x, y, weight: Math.min(1, gradient / 64) });
  }
  const estimate = (samples: Array<{ x: number; y: number; weight: number }>,
    referenceChannels: Float32Array[], observedChannels: Float32Array[]) => {
    // Deterministic stride bounds each 0.05px search without biasing a small target.
    const step = Math.max(1, Math.floor(samples.length / 5000));
    const selected = samples.filter((_, i) => i % step === 0);
    const size = selected.length, channels = referenceChannels.length;
    const xs = Int32Array.from(selected, sample => sample.x), ys = Int32Array.from(selected, sample => sample.y);
    const weights = Float64Array.from(selected, sample => sample.weight);
    let weightSum = 0;
    for (const weight of weights) weightSum += weight;
    // Every contribution is >= 0, so once the partial residual passes `ceiling` the shift cannot win any more: it
    // returns Infinity early. Without a ceiling the exact residual comes back.
    const objective = (dx: number, dy: number, ceiling = Infinity) => {
      if (!weightSum) return Infinity;
      const limit = ceiling * weightSum;
      let error = 0;
      for (let i = 0; i < size; i++) {
        const xx = xs[i] + dx, yy = ys[i] + dy, weight = weights[i];
        const x0 = Math.floor(xx), y0 = Math.floor(yy), fx = xx - x0, fy = yy - y0;
        const at = y0 * width + x0, below = at + width, source = ys[i] * width + xs[i];
        for (let channel = 0; channel < channels; channel++) {
          const raster = observedChannels[channel];
          const observed = (raster[at] * (1 - fx) + raster[at + 1] * fx) * (1 - fy)
            + (raster[below] * (1 - fx) + raster[below + 1] * fx) * fy;
          const delta = observed - referenceChannels[channel][source];
          error += weight * delta * delta;
        }
        // The margin keeps rounding in `limit` from cutting off a tie.
        if ((i & 31) === 31 && error > limit * (1 + 1e-9) + 1e-9) return Infinity;
      }
      return error / weightSum;
    };
    // A coarse pass only finds a low ceiling; the full pass below still visits every step in the same order.
    let ceiling = Infinity;
    for (let iy = -40; iy <= 40; iy += 8) for (let ix = -40; ix <= 40; ix += 8) {
      ceiling = Math.min(ceiling, objective(ix * 0.05, iy * 0.05, ceiling));
    }
    let best = { dx: 0, dy: 0, residual: Infinity };
    for (let iy = -40; iy <= 40; iy++) for (let ix = -40; ix <= 40; ix++) {
      const dx = ix * 0.05, dy = iy * 0.05, residual = objective(dx, dy, Math.min(ceiling, best.residual));
      if (residual < best.residual) best = { dx, dy, residual };
    }
    const refine = (axis: 'dx' | 'dy') => {
      const middle = best.residual;
      const minus = objective(best.dx - (axis === 'dx' ? 0.05 : 0), best.dy - (axis === 'dy' ? 0.05 : 0));
      const plus = objective(best.dx + (axis === 'dx' ? 0.05 : 0), best.dy + (axis === 'dy' ? 0.05 : 0));
      const denominator = minus - 2 * middle + plus;
      return denominator > 0 ? Math.max(-0.05, Math.min(0.05,
        0.025 * (minus - plus) / denominator)) : 0;
    };
    const dx = best.dx + refine('dx'), dy = best.dy + refine('dy');
    return { dx, dy, distance: Math.hypot(dx, dy), residual: objective(dx, dy) };
  };
  const channelsFor = (mode: 'luma' | 'rgb') => mode === 'rgb'
    ? [backdropRef, backdropHeld] : [[ref], [held]];
  const [targetReference, targetObserved] = channelsFor(targetMode);
  const target = { ...estimate(targetSamples, targetReference, targetObserved), inkPixels: targetSamples.length };
  const extraTargets = options.extraTargetPixelBounds?.map((rect, index) => {
    const mode = options.extraTargetChannelModes?.[index] ?? 'luma';
    const samples = targetSamplesFor(rect, false, mode);
    const [referenceChannels, observedChannels] = channelsFor(mode);
    return { ...estimate(samples, referenceChannels, observedChannels), inkPixels: samples.length };
  });
  const backdrop = { ...estimate(backdropSamples, backdropRef, backdropHeld),
    samplePixels: backdropSamples.length };
  const maxTargetDisplacement = 0.35 / options.coarserRasterScale;
  return { pass: target.inkPixels >= 200 && backdrop.samplePixels >= 200
      && target.distance <= maxTargetDisplacement && backdrop.distance <= 0.2,
    target, backdrop, maxTargetDisplacement, ...(extraTargets ? { extraTargets } : {}) };
}

/**
 * Register every line of a native Form, or non-text target region, against a
 * fresh committed PDFium render with the target hidden. A fractional backing
 * phase permits independent glyph-grid rounding by at most one backing pixel;
 * the integer-phase control retains a 0.1-backing-pixel registration gate.
 * G5 (native committed bounds versus preview transform) remains a separate,
 * stricter geometric assertion in the browser test.
 */
export function comparePhaseAwareCompositionRegistration(options: {
  actual: PixelInput; expected: PixelInput; expectedWithoutTarget: PixelInput;
  targetPixelBounds: Rect; linePixelBounds: Rect[]; nonTextPixelBounds?: Rect[];
  pixelGeometry: PhaseRegistrationGeometry; phase: 'fractional' | 'integer';
}): PhaseRegistrationResult {
  const lines = options.linePixelBounds;
  const nonText = options.nonTextPixelBounds ?? [];
  if (!Array.isArray(lines) || !Array.isArray(nonText) || (!lines.length && !nonText.length)
      || (lines.length === 1 && !nonText.length)) {
    throw new Error('Supply every native Form line (at least two) or non-text target ink regions');
  }
  if (options.phase !== 'fractional' && options.phase !== 'integer') {
    throw new Error('phase must be fractional or integer');
  }
  const geometry = options.pixelGeometry;
  const components = [geometry?.screenshotPixelsPerCss, geometry?.previewBackingPixelsPerCss,
    geometry?.pageBackingPixelsPerCss];
  if (components.some(component => !component || !Number.isFinite(component.x)
      || !Number.isFinite(component.y) || component.x <= 0 || component.y <= 0)) {
    throw new Error('Explicit positive screenshot and backing pixel scales are required on both axes');
  }
  const screenshot = geometry.screenshotPixelsPerCss;
  const backing = { x: Math.min(geometry.previewBackingPixelsPerCss.x,
      geometry.pageBackingPixelsPerCss.x),
    y: Math.min(geometry.previewBackingPixelsPerCss.y,
      geometry.pageBackingPixelsPerCss.y) };
  // Reuse one decoded native triplet and one RGB backdrop estimate for all
  // regions. The old strict comparator and its calibrated callers are intact.
  const measured = compareCompositionRegistration({ actual: options.actual,
    expected: options.expected, expectedWithoutTarget: options.expectedWithoutTarget,
    targetPixelBounds: options.targetPixelBounds,
    extraTargetPixelBounds: [...lines, ...nonText],
    targetChannelMode: lines.length ? 'luma' : 'rgb',
    extraTargetChannelModes: [...lines.map(() => 'luma' as const),
      ...nonText.map(() => 'rgb' as const)],
    coarserRasterScale: Math.min(backing.x, backing.y) });
  const raw = [measured.target, ...(measured.extraTargets ?? [])];
  const lineLimit = options.phase === 'integer' ? 0.1 : 1.1;
  const nonTextLimit = options.phase === 'integer' ? 0.1 : 0.5;
  const convert = (value: typeof measured.target, bounds: Rect, limitBackingPixels: number): PhaseTargetRegistration => {
    const cssX = value.dx / screenshot.x, cssY = value.dy / screenshot.y;
    const backingX = cssX * backing.x, backingY = cssY * backing.y;
    const distanceBacking = Math.hypot(backingX, backingY);
    return { bounds,
      imagePixels: { x: value.dx, y: value.dy, distance: value.distance },
      cssPixels: { x: cssX, y: cssY, distance: Math.hypot(cssX, cssY) },
      backingPixels: { x: backingX, y: backingY, distance: distanceBacking },
      residual: value.residual, inkPixels: value.inkPixels,
      limitBackingPixels,
      pass: value.inkPixels >= 200 && distanceBacking <= limitBackingPixels };
  };
  const fullForm = convert(raw[0], options.targetPixelBounds,
    lines.length ? lineLimit : nonTextLimit);
  const lineResults = lines.map((bounds, index) => convert(raw[index + 1], bounds, lineLimit));
  const nonTextResults = nonText.map((bounds, index) =>
    convert(raw[lines.length + index + 1], bounds, nonTextLimit));
  const cssBackdropX = measured.backdrop.dx / screenshot.x;
  const cssBackdropY = measured.backdrop.dy / screenshot.y;
  const backdropDistance = Math.hypot(cssBackdropX, cssBackdropY);
  const backdrop = { cssPixels: { x: cssBackdropX, y: cssBackdropY,
      distance: backdropDistance },
    imagePixels: { x: measured.backdrop.dx, y: measured.backdrop.dy,
      distance: measured.backdrop.distance },
    residual: measured.backdrop.residual, samplePixels: measured.backdrop.samplePixels,
    pass: measured.backdrop.samplePixels >= 1000 && backdropDistance <= 0.2 };
  const average = lineResults.reduce((sum, line) => ({
    x: sum.x + line.backingPixels.x, y: sum.y + line.backingPixels.y }), { x: 0, y: 0 });
  const magnitude = Math.hypot(average.x, average.y);
  const direction = magnitude > 0 ? { x: average.x / magnitude, y: average.y / magnitude }
    : { x: 0, y: 0 };
  const minimumProjectionBackingPixels = lineResults.length >= 2
    ? Math.min(...lineResults.map(line => line.backingPixels.x * direction.x
      + line.backingPixels.y * direction.y)) : 0;
  const rigidComponent = { fail: lineResults.length >= 2 && minimumProjectionBackingPixels > 0.5,
    direction, minimumProjectionBackingPixels };
  // Child regions must cover the whole native target box. Otherwise a caller
  // could omit a displaced line and still report that every supplied line is
  // well registered. Pixel centers avoid false gaps from fractional bounds.
  const covers = [...lines, ...nonText];
  let uncoveredTargetPixelCells = 0;
  const whole = options.targetPixelBounds;
  for (let y = Math.ceil(whole.y - 0.5); y + 0.5 < whole.y + whole.height; y++) {
    for (let x = Math.ceil(whole.x - 0.5); x + 0.5 < whole.x + whole.width; x++) {
      if (!covers.some(rect => x + 0.5 >= rect.x && x + 0.5 < rect.x + rect.width
          && y + 0.5 >= rect.y && y + 0.5 < rect.y + rect.height)) uncoveredTargetPixelCells++;
    }
  }
  return { pass: fullForm.pass && lineResults.every(line => line.pass)
      && nonTextResults.every(region => region.pass) && backdrop.pass
      && !rigidComponent.fail && uncoveredTargetPixelCells === 0,
    phase: options.phase, fullForm, lines: lineResults, nonText: nonTextResults,
    backdrop, rigidComponent,
    limitsBackingPixels: { line: lineLimit, nonText: nonTextLimit },
    uncoveredTargetPixelCells };
}
