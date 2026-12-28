// @ts-check
import { lineEndingsReach } from '../model/arrow-tips.js';
import { measureBeyond, viewportForPoint } from '../model/pdf-measure.js';

// Another program's shape changed in Fernwork: what its entries say (line style, fill, opacity, ends, cloud edge, blend
// mode) PDFium draws anew. Where its picture shows more than that (a caption, leader lines, a hatch, an image), the
// picture stays and is stretched: a detail Fernwork does not know is never painted away.

const numbers = value => (Array.isArray(value) && value.every(Number.isFinite) ? value : null);
/**
 * Whether PDFium's drawing from the entries shows what this picture shows. `objects`: how many texts, images, shadings and
 * paths it draws, in its forms too; `program`: the content of /AP /N; `entries`: the annotation's plain values.
 * @param {{ subtype: string, objects?: Record<string, number>, program?: string, entries?: Record<string, any> }} input
 */
export function redrawsForeignLook({ subtype, objects = {}, program = '', entries = {} }) {
  if (objects.text || objects.image || objects.shading) return false;
  if (/\/\S+\s+scn(?=\s|$)/iu.test(program)) return false; // a pattern: a hatch
  if (subtype === 'line' && (entries.Cap === true || Number(entries.LL || 0) !== 0)) return false;
  // Rounded corners from /Border: PDFium draws a square corner.
  if (subtype === 'square' && numbers(entries.Border?.slice?.(0, 2))?.some(radius => radius > 0) && /\sc(?=\s|$)/u.test(program)) return false;
  if (entries.BE?.S === 'C') return true; // a cloud's arcs may be painted one by one
  const strokes = Array.isArray(entries.InkList) ? entries.InkList.length : 1;
  return (objects.path || 0) <= strokes + 3; // the shape, its fill and two ends
}

/**
 * How far PDFium paints a shape beyond its corners: half its stroke, its ends, the arcs of a cloud (4 pt per step).
 * @param {{ width?: number, look?: { ends?: (string | number)[], cloud?: number } }} shape
 */
export function paintedReach({ width = 1, look = {} }) {
  return Math.max(width, look.ends ? width * lineEndingsReach(look.ends) : 0, look.cloud ? 4 * look.cloud + width : 0) + 1;
}

const multiply = (left, right) => [
  left[0] * right[0] + left[1] * right[2], left[0] * right[1] + left[1] * right[3],
  left[2] * right[0] + left[3] * right[2], left[2] * right[1] + left[3] * right[3],
  left[4] * right[0] + left[5] * right[2] + right[4], left[4] * right[1] + left[5] * right[3] + right[5],
];

/** The box a rectangle fills after `matrix`. */
export function transformedBox(box, matrix) {
  const corners = [[box[0], box[1]], [box[2], box[1]], [box[2], box[3]], [box[0], box[3]]].map(([x, y]) =>
    [x * matrix[0] + y * matrix[2] + matrix[4], x * matrix[1] + y * matrix[3] + matrix[5]]);
  return [Math.min(...corners.map(p => p[0])), Math.min(...corners.map(p => p[1])), Math.max(...corners.map(p => p[0])), Math.max(...corners.map(p => p[1]))];
}

/**
 * The picture of a line taken along to its new ends: turned and stretched along the line only, so its strokes keep their
 * width. `line` and `next`: [x1 y1 x2 y2]; returns the picture's new matrix and /Rect, null for a line without length.
 */
export function pictureAlongLine({ line, next, rect, box, matrix = [1, 0, 0, 1, 0, 0] }) {
  const [dx, dy, nx, ny] = [line[2] - line[0], line[3] - line[1], next[2] - next[0], next[3] - next[1]];
  const before = Math.hypot(dx, dy), after = Math.hypot(nx, ny);
  if (!(before > 0.01) || !(after > 0.01)) return null;
  const shown = transformedBox(box, matrix);
  const [sx, sy] = [(rect[2] - rect[0]) / (shown[2] - shown[0] || 1), (rect[3] - rect[1]) / (shown[3] - shown[1] || 1)];
  const onPage = multiply(matrix, [sx, 0, 0, sy, rect[0] - shown[0] * sx, rect[1] - shown[1] * sy]);
  const upright = [dx / before, -dy / before, dy / before, dx / before, 0, 0];
  const turned = [nx / after, ny / after, -ny / after, nx / after, next[0], next[1]];
  const along = [[1, 0, 0, 1, -line[0], -line[1]], upright, [after / before, 0, 0, 1, 0, 0], turned].reduce(multiply);
  const whole = multiply(onPage, along);
  return { matrix: whole, rect: transformedBox(box, whole) };
}

const hex = values => (Array.isArray(values) && values.length === 3 && values.every(Number.isFinite)
  ? `#${values.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255).toString(16).padStart(2, '0')).join('')}` : '');

/**
 * What a shape of another program shows beside colour and width, from its plain entries: for the picture under the pointer,
 * and for a measurement's new appearance.
 */
export function lookOfEntries({ BE, BS, Border, CA, IC, LE }) {
  const dash = BS?.S === 'D' ? BS.D || [3] : !BS && Array.isArray(Border?.[3]) ? Border[3] : null;
  return {
    ...(dash?.length ? { dash } : {}),
    ...(typeof CA === 'number' && CA < 1 ? { opacity: CA } : {}),
    ...(hex(IC) ? { fill: hex(IC) } : {}),
    ...(Array.isArray(LE) && LE.some(name => name !== 'None') ? { ends: LE } : {}),
    ...(BE?.S === 'C' ? { cloud: Number(BE.I ?? 1) || 0 } : {}),
  };
}

// The ends of another program's dimension line as Fernwork's closest; its own /LE stays until others are chosen.
const ENDS_OF_LE = { Butt: 'bar', Slash: 'slash', OpenArrow: 'arrow', ClosedArrow: 'arrow', ROpenArrow: 'arrow', RClosedArrow: 'arrow',
  Circle: 'dot', Square: 'dot', Diamond: 'dot', None: 'none' };

/**
 * What the editor adds to a measurement of another program, whichever reader found it (pdf-lib at open, the live pages
 * later): `beyond` when its number cannot be worked out, its ends, look and place. `entries`: plain values.
 */
export function foreignMeasurementParts({ entries, dimension, viewports = [], point, rect }) {
  const beyond = entries.Measure ? measureBeyond(entries.Measure) : viewportForPoint(viewports, point)?.beyond || '';
  return {
    ...(beyond ? { beyond } : {}),
    dimension: entries.recorded ? dimension : { ...dimension, ends: Array.isArray(entries.LE) ? ENDS_OF_LE[entries.LE[0]] || 'none' : 'none' },
    look: lookOfEntries(entries),
    ...(typeof entries.RC === 'string' && entries.RC ? { rich: entries.RC } : {}),
    ...(Array.isArray(rect) ? { rect } : {}),
  };
}
/** The entries `foreignMeasurementParts` and `lookOfEntries` read. */
export const FOREIGN_LOOK_KEYS = Object.freeze(['BE', 'BS', 'Border', 'CA', 'IC', 'LE', 'Measure', 'RC']);
