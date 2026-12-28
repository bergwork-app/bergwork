const FALLBACK_UNDERLINE_POSITION_EM = -0.1;
const FALLBACK_THICKNESS_EM = 0.05;
const STRIKE_POSITION_EM = 0.3;

const finitePositive = value => Number.isFinite(value) && value > 0 && Number.isFinite(Math.fround(value));

function sfntOffset(bytes) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength < 12) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (String.fromCharCode(...bytes.subarray(0, 4)) !== 'ttcf') return 0;
  if (bytes.byteLength < 16 || view.getUint32(8) < 1) return null;
  const offset = view.getUint32(12);
  return offset + 12 <= bytes.byteLength ? offset : null;
}
function sfntTables(bytes) {
  const offset = sfntOffset(bytes);
  if (offset == null) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const count = view.getUint16(offset + 4);
  if (count < 1 || count > 4096 || offset + 12 + count * 16 > bytes.byteLength) return null;
  const tables = new Map();
  for (let index = 0; index < count; index += 1) {
    const record = offset + 12 + index * 16;
    const tag = String.fromCharCode(...bytes.subarray(record, record + 4));
    const tableOffset = view.getUint32(record + 8);
    const length = view.getUint32(record + 12);
    if (tableOffset + length > bytes.byteLength) return null;
    tables.set(tag, { offset: tableOffset, length });
  }
  return { view, tables };
}

/** Returns PDF-point decoration metrics. Invalid or unavailable font tables use
 * stable em fallbacks rather than making an otherwise verified text edit fail. */
export function textDecorationMetrics(fontBytes, fontSize) {
  const size = Number(fontSize);
  if (!finitePositive(size)) throw new TypeError('Text decoration requires a positive native font size.');
  let underlinePositionEm = FALLBACK_UNDERLINE_POSITION_EM;
  let thicknessEm = FALLBACK_THICKNESS_EM;
  try {
    const sfnt = sfntTables(fontBytes);
    const head = sfnt?.tables.get('head');
    const post = sfnt?.tables.get('post');
    if (head?.length >= 20 && post?.length >= 12) {
      const unitsPerEm = sfnt.view.getUint16(head.offset + 18);
      const underlinePosition = sfnt.view.getInt16(post.offset + 8);
      const underlineThickness = sfnt.view.getInt16(post.offset + 10);
      if (unitsPerEm > 0 && underlineThickness > 0) {
        underlinePositionEm = underlinePosition / unitsPerEm;
        thicknessEm = underlineThickness / unitsPerEm;
      }
    }
  } catch {
    // A font already passed the writer's own provenance checks. Decoration
    // metrics are optional appearance hints, so malformed optional tables fall
    // back without weakening font verification.
  }
  const thickness = Math.max(size / 1000, size * thicknessEm);
  return Object.freeze({
    underlinePosition: size * underlinePositionEm,
    strikePosition: size * STRIKE_POSITION_EM,
    thickness,
  });
}

/** Projects already positioned visual runs into filled PDF rectangles. Runs are
 * in Form-local PDF coordinates; the enclosing Form matrix supplies rotation. */
export function textDecorationSegments(runs = [], fontResources = []) {
  const result = [];
  for (const run of runs) {
    const decoration = run?.decoration || run?.style?.decoration || {};
    if (decoration.underline !== true && decoration.strike !== true) continue;
    const x = Number(run.x);
    const baselineY = Number(run.baselineY);
    const width = Number(run.advance ?? run.width);
    const fontSize = Number(run.fontSize ?? run.style?.fontSize);
    const color = String(run.color || run.style?.color || '').toLowerCase();
    if (![x, baselineY, width, fontSize].every(Number.isFinite) || width <= 0 || fontSize <= 0 ||
        !/^#[0-9a-f]{8}$/u.test(color)) throw new TypeError('Text decoration run geometry is invalid.');
    const resource = Number.isSafeInteger(run.fontIndex) ? fontResources[run.fontIndex] : null;
    const metrics = textDecorationMetrics(resource?.bytes, fontSize);
    // A font's underlinePosition is the TOP of the line (OpenType `post`). Centring on it put the line of Liberation
    // Sans Bold (position -2/2048) on the baseline, through the letters. Strike-through is centred on its height.
    const add = (kind, position) => {
      const segment = {
        kind,
        x,
        y: baselineY + position - (kind === 'underline' ? metrics.thickness : metrics.thickness / 2),
        width,
        height: metrics.thickness,
        color,
        lineIndex: Number.isSafeInteger(run.lineIndex) ? run.lineIndex : 0,
      };
      const previous = result.at(-1);
      if (previous && previous.kind === segment.kind && previous.color === segment.color &&
          previous.lineIndex === segment.lineIndex && Math.abs(previous.y - segment.y) <= 1e-6 &&
          Math.abs(previous.height - segment.height) <= 1e-6 &&
          Math.abs(previous.x + previous.width - segment.x) <= 1e-6) previous.width += segment.width;
      else result.push(segment);
    };
    if (decoration.underline === true) add('underline', metrics.underlinePosition);
    if (decoration.strike === true) add('strike', metrics.strikePosition);
  }
  return Object.freeze(result.map(segment => Object.freeze(segment)));
}
