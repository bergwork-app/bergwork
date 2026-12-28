// Comment annotations beyond the basic ones: their appearances, and reading them with pdf-lib (at open).
//
//   polyline -> /PolyLine /Vertices
//   polygon  -> /Polygon  /Vertices
//   cloud    -> /Polygon  /Vertices /IT /PolygonCloud /BE << /S /C /I 1 >>
//   stamp    -> /Stamp    /Name /Approved … (or an own image), appearance with text, date and name
//   callout  -> /FreeText /IT /FreeTextCallout /CL [tip knee end] /LE /OpenArrow /RD, appearance with box, text
//               and leader line
//
// Each gets its own appearance stream, so every viewer shows it. The worker writes them natively
// (native-annotation-writes.js, PDF-C1): one transaction per change, no whole-file rewrite.

import { needsOtherFace } from '../text/letters-outside-standard-faces.js';
import {
  captionWidth, colorComponents, foreignEntries, hex, n, name, numbers, pageAnnots, parsePdfDate, readMeasureDataFromDocument, text, pageTurn,
} from './measure-annotations.js';
import { lookOfEntries } from './foreign-appearance.js';
import { isOwnAnnotationName } from '../brand.js';

export const STAMP_NAMES = Object.freeze({
  approved: 'Approved', draft: 'Draft', confidential: 'Confidential', reviewed: '#Reviewed', rejected: 'NotApproved',
  image: '#Image',
});

// ---------------------------------------------------------------------------------------------------------------
// Appearances (user space; BBox = Rect, identity matrix)

function boundsOf(points, margin = 0) {
  const xs = points.map(point => point.x), ys = points.map(point => point.y);
  return [Math.min(...xs) - margin, Math.min(...ys) - margin, Math.max(...xs) + margin, Math.max(...ys) + margin]
    .map(value => Math.round(value * 1000) / 1000);
}

function signedArea(points) {
  let sum = 0;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index], b = points[(index + 1) % points.length];
    sum += a.x * b.y - b.x * a.y;
  }
  return sum / 2;
}

/** Path operators of a cloudy border around a closed polygon: one outward half circle per ~2·radius of edge. */
export function cloudPath(points, radius = 5) {
  const ops = [];
  const outward = signedArea(points) >= 0 ? 1 : -1; // counter-clockwise in user space: outward is to the right
  const k = 0.5522847498;
  let started = false;
  for (let index = 0; index < points.length; index += 1) {
    const a = points[index], b = points[(index + 1) % points.length];
    const length = Math.hypot(b.x - a.x, b.y - a.y);
    if (length < 0.01) continue;
    const count = Math.max(1, Math.round(length / (radius * 2)));
    const ux = (b.x - a.x) / length, uy = (b.y - a.y) / length;
    const nx = uy * outward, ny = -ux * outward;
    for (let step = 0; step < count; step += 1) {
      const sx = a.x + ux * length * step / count, sy = a.y + uy * length * step / count;
      const ex = a.x + ux * length * (step + 1) / count, ey = a.y + uy * length * (step + 1) / count;
      const r = length / count / 2;
      const mx = (sx + ex) / 2, my = (sy + ey) / 2;
      const px = mx + nx * r, py = my + ny * r; // top of the arc
      if (!started) { ops.push(`${n(sx)} ${n(sy)} m`); started = true; }
      ops.push(`${n(sx + nx * r * k)} ${n(sy + ny * r * k)} ${n(px - ux * r * k)} ${n(py - uy * r * k)} ${n(px)} ${n(py)} c`);
      ops.push(`${n(px + ux * r * k)} ${n(py + uy * r * k)} ${n(ex + nx * r * k)} ${n(ey + ny * r * k)} ${n(ex)} ${n(ey)} c`);
    }
  }
  if (started) ops.push('h');
  return ops.join(' ');
}

export function shapeAppearance(kind, points, style = {}) {
  const width = Math.max(0.25, Number(style.width) || 1.5);
  const rgb = colorComponents(style.color);
  const ops = [`${rgb.join(' ')} RG`, `${n(width)} w`, '1 J 1 j'];
  let margin = width + 1;
  if (kind === 'cloud') {
    const radius = Math.max(3, Number(style.cloudRadius) || 6);
    ops.push(`${cloudPath(points, radius)} S`);
    margin += radius * 1.2;
  } else {
    const path = points.map((point, index) => `${n(point.x)} ${n(point.y)} ${index ? 'l' : 'm'}`).join(' ');
    ops.push(kind === 'polygon' ? `${path} h S` : `${path} S`);
  }
  return { content: ops.join('\n'), rect: boundsOf(points, margin) };
}

/** Lines of `value` wrapped to `width` (Helvetica widths); explicit line breaks are kept. */
export function wrapText(value, width, fontSize) {
  const lines = [];
  for (const paragraph of String(value || '').split(/\r\n|\r|\n/u)) {
    let line = '';
    for (const word of paragraph.split(/(\s+)/u)) {
      const candidate = line + word;
      if (line && captionWidth(candidate.trimEnd(), fontSize) > width) {
        lines.push(line.trimEnd());
        line = word.trimStart();
      } else {
        line = candidate;
      }
    }
    lines.push(line.trimEnd());
  }
  return lines;
}

/** What stands upright around `center` in user space, turned about it so that it reads upright on a page with /Rotate `rotation`. */
function turnedAbout(center, rotation) {
  const angle = pageTurn(rotation), cos = Math.round(Math.cos(angle)), sin = Math.round(Math.sin(angle));
  const point = (x, y) => [center.x + cos * (x - center.x) - sin * (y - center.y), center.y + sin * (x - center.x) + cos * (y - center.y)];
  return {
    matrix: [cos, sin, -sin, cos, ...point(0, 0)],
    point,
    rect: ([left, bottom, right, top]) => {
      const [[x1, y1], [x2, y2]] = [point(left, bottom), point(right, top)];
      return [Math.min(x1, x2), Math.min(y1, y2), Math.max(x1, x2), Math.max(y1, y2)];
    },
  };
}

/** Stamp appearance: a rounded frame with the stamp text, a second line with date and name. `rotation`: the page's /Rotate; it reads upright there. */
export function stampAppearance({ label, detail = '', color = '#2b8a3e', center, scale = 1, rotation = 0 }) {
  const rgb = colorComponents(color);
  const big = 16 * scale, small = 7.5 * scale, pad = 7 * scale;
  const width = Math.max(captionWidth(label, big) * 1.06, detail ? captionWidth(detail, small) : 0) + pad * 2;
  const height = big + pad * 1.6 + (detail ? small * 1.5 : 0);
  const x = center.x - width / 2, y = center.y - height / 2;
  const radius = 4 * scale;
  const k = 0.5522847498 * radius;
  const r = [x, y, x + width, y + height];
  const frame = [
    `${n(r[0] + radius)} ${n(r[1])} m`, `${n(r[2] - radius)} ${n(r[1])} l`,
    `${n(r[2] - radius + k)} ${n(r[1])} ${n(r[2])} ${n(r[1] + radius - k)} ${n(r[2])} ${n(r[1] + radius)} c`,
    `${n(r[2])} ${n(r[3] - radius)} l`,
    `${n(r[2])} ${n(r[3] - radius + k)} ${n(r[2] - radius + k)} ${n(r[3])} ${n(r[2] - radius)} ${n(r[3])} c`,
    `${n(r[0] + radius)} ${n(r[3])} l`,
    `${n(r[0] + radius - k)} ${n(r[3])} ${n(r[0])} ${n(r[3] - radius + k)} ${n(r[0])} ${n(r[3] - radius)} c`,
    `${n(r[0])} ${n(r[1] + radius)} l`,
    `${n(r[0])} ${n(r[1] + radius - k)} ${n(r[0] + radius - k)} ${n(r[1])} ${n(r[0] + radius)} ${n(r[1])} c h`,
  ].join(' ');
  const labelY = r[3] - pad * 0.8 - big * 0.78;
  const ops = [
    'q /GSbox gs 1 1 1 rg', `${frame} f`, 'Q',
    `${rgb.join(' ')} RG ${rgb.join(' ')} rg`, `${n(1.6 * scale)} w`, `${frame} S`,
  ];
  // What Helvetica cannot write (a name with ł, ř, ğ, Greek, Cyrillic) the worker sets in another face (`texts`).
  const texts = [];
  const elsewhere = (text, size, baseline, face) => texts.push({ text, size, baseline, left: r[0], right: r[2], align: 'center', color, face });
  if (needsOtherFace(label)) elsewhere(label, big, labelY, 'Helvetica-Bold');
  else {
    ops.push('BT', `/Helv ${n(big)} Tf`, `2 Tr ${n(0.45 * scale)} w`,
      `1 0 0 1 ${n(center.x - captionWidth(label, big) * 1.03 / 2)} ${n(labelY)} Tm`, `${n(big * 0.03)} Tc`, `${hex(label)} Tj`, 'ET');
  }
  if (detail && needsOtherFace(detail)) elsewhere(detail, small, r[1] + pad * 0.75, 'Helvetica');
  else if (detail) {
    ops.push('BT', `/Helv ${n(small)} Tf`, '0 Tr 0 Tc',
      `1 0 0 1 ${n(center.x - captionWidth(detail, small) / 2)} ${n(r[1] + pad * 0.75)} Tm`, `${hex(detail)} Tj`, 'ET');
  }
  const thousandths = values => values.map(value => Math.round(value * 1000) / 1000);
  if (!pageTurn(rotation)) return { content: ops.join('\n'), rect: thousandths(r), ...(texts.length ? { texts } : {}) };
  const { matrix, rect } = turnedAbout(center, rotation);
  return { content: ['q', `${matrix.map(n).join(' ')} cm`, ...ops, 'Q'].join('\n'), rect: thousandths(rect(r)),
    ...(texts.length ? { texts: texts.map(text => ({ ...text, matrix })) } : {}) };
}

/** The geometry of a callout on a page with /Rotate `rotation`, in user space: laid out as the page shows it, then turned back about the tip. */
export function calloutOnPage({ tip, anchor, value, style = {}, rotation = 0 }) {
  if (!pageTurn(rotation)) return calloutAppearance({ tip, anchor, value, style });
  const [x, y] = turnedAbout(tip, -rotation).point(anchor.x, anchor.y);
  const { rect, box, callout, ...upright } = calloutAppearance({ tip, anchor: { x, y }, value, style });
  const turned = turnedAbout(tip, rotation);
  return { ...upright, rect: turned.rect(rect), box: turned.rect(box), callout: callout.map(point => { const [px, py] = turned.point(point.x, point.y); return { x: px, y: py }; }) };
}

/** Callout: box with text at `box` (its top-left corner), leader line from the box to `tip` with an open arrow. */
export function calloutAppearance({ tip, anchor, value, style = {} }) {
  const fontSize = Math.max(4, Number(style.fontSize) || 12);
  const boxWidth = Math.max(40, Number(style.boxWidth) || 160);
  const pad = 4;
  const lines = wrapText(value, boxWidth - pad * 2, fontSize);
  const textWidth = Math.max(...lines.map(line => captionWidth(line, fontSize)), 10);
  const width = Math.min(boxWidth, textWidth + pad * 2 + 1);
  const height = lines.length * fontSize * 1.2 + pad * 2;
  // The box sits on the side of the anchor that faces away from the tip.
  const left = anchor.x >= tip.x ? anchor.x : anchor.x - width;
  const bottom = anchor.y - height / 2;
  const box = [left, bottom, left + width, bottom + height];
  const end = { x: anchor.x >= tip.x ? box[0] : box[2], y: (box[1] + box[3]) / 2 };
  const knee = { x: end.x + (anchor.x >= tip.x ? -12 : 12), y: end.y };
  const text = colorComponents(style.textColor || '#111111');
  const border = colorComponents(style.borderColor || '#e03131');
  const lineWidth = Math.max(0.5, Number(style.borderWidth) || 1);
  const angle = Math.atan2(knee.y - tip.y, knee.x - tip.x);
  const arrow = 7;
  const spread = Math.PI / 7;
  const ops = [
    `${border.join(' ')} RG ${n(lineWidth)} w 1 J 1 j`,
    `${n(tip.x)} ${n(tip.y)} m ${n(knee.x)} ${n(knee.y)} l ${n(end.x)} ${n(end.y)} l S`,
    `${n(tip.x + Math.cos(angle + spread) * arrow)} ${n(tip.y + Math.sin(angle + spread) * arrow)} m ${n(tip.x)} ${n(tip.y)} l ` +
      `${n(tip.x + Math.cos(angle - spread) * arrow)} ${n(tip.y + Math.sin(angle - spread) * arrow)} l S`,
    '1 1 1 rg', `${n(box[0])} ${n(box[1])} ${n(width)} ${n(height)} re B`,
    `${text.join(' ')} rg`, 'BT', `/Helv ${n(fontSize)} Tf`,
  ];
  lines.forEach((line, index) => {
    ops.push(`1 0 0 1 ${n(box[0] + pad)} ${n(box[3] - pad - fontSize * (index + 0.85) * 1.2 + fontSize * 0.2)} Tm`, `${hex(line)} Tj`);
  });
  ops.push('ET');
  const all = [tip, knee, end, { x: box[0], y: box[1] }, { x: box[2], y: box[3] }];
  const rect = boundsOf(all, arrow + lineWidth);
  return { content: ops.join('\n'), rect, box, callout: [tip, knee, end], fontSize, lines };
}

// ---------------------------------------------------------------------------------------------------------------
// Reading

function hasCloudBorder(PDFLib, dict) {
  const border = dict.lookup(PDFLib.PDFName.of('BE'));
  return border instanceof PDFLib.PDFDict && name(PDFLib, border, 'S') === 'C';
}

/** Polygons, polylines, clouds and stamps that are not measurements, as plain data. */
export function readMarkupItemsFromDocument(PDFLib, document) {
  const items = [];
  document.getPages().forEach((page, pageIndex) => {
    const annots = pageAnnots(PDFLib, page);
    if (!annots) return;
    annots.asArray().forEach((item, annotationIndex) => {
      const ref = item instanceof PDFLib.PDFRef ? item : null;
      const dict = document.context.lookup(item);
      if (!ref || !(dict instanceof PDFLib.PDFDict)) return;
      const subtype = name(PDFLib, dict, 'Subtype');
      const intent = name(PDFLib, dict, 'IT');
      if (!['Polygon', 'PolyLine', 'Stamp'].includes(subtype)) return;
      if (dict.get(PDFLib.PDFName.of('Measure')) || /Dimension$/u.test(intent)) return;
      const nm = text(PDFLib, dict, 'NM');
      const color = numbers(PDFLib, dict, 'C');
      const border = dict.lookup(PDFLib.PDFName.of('BS'));
      const widthValue = border instanceof PDFLib.PDFDict ? document.context.lookup(border.get(PDFLib.PDFName.of('W'))) : null;
      const base = {
        pageIndex,
        annotationIndex,
        objectNumber: ref.objectNumber,
        name: nm,
        own: isOwnAnnotationName(nm, 'markup'),
        contents: text(PDFLib, dict, 'Contents'),
        author: text(PDFLib, dict, 'T'),
        modified: parsePdfDate(text(PDFLib, dict, 'M') || text(PDFLib, dict, 'CreationDate')),
        color: color?.length === 3 ? `#${color.map(value => Math.round(Math.max(0, Math.min(1, value)) * 255)
          .toString(16).padStart(2, '0')).join('')}` : '#e03131',
        width: widthValue instanceof PDFLib.PDFNumber ? widthValue.asNumber() : 1,
        rect: numbers(PDFLib, dict, 'Rect'),
      };
      if (subtype === 'Stamp') {
        if (!base.rect) return;
        items.push({ ...base, kind: 'stamp', stampName: name(PDFLib, dict, 'Name'), points: [] });
        return;
      }
      const vertices = numbers(PDFLib, dict, 'Vertices') || [];
      const points = [];
      for (let index = 0; index + 1 < vertices.length; index += 2) points.push({ x: vertices[index], y: vertices[index + 1] });
      if (points.length < 2) return;
      const kind = subtype === 'PolyLine' ? 'polyline'
        : intent === 'PolygonCloud' || hasCloudBorder(PDFLib, dict) ? 'cloud' : 'polygon';
      items.push({ ...base, kind, points, ...(base.own ? {} : { look: lookOfEntries(foreignEntries(PDFLib, dict)) }) });
    });
  });
  return items;
}

/** Measurements, page scales and these markups in one read: { pages, markups }. */
export function readPageMarkupFromDocument(PDFLib, document) {
  return { ...readMeasureDataFromDocument(PDFLib, document), markups: readMarkupItemsFromDocument(PDFLib, document) };
}

export async function readPageMarkup(PDFLib, bytes) {
  const document = await PDFLib.PDFDocument.load(bytes, { updateMetadata: false, ignoreEncryption: true });
  return readPageMarkupFromDocument(PDFLib, document);
}

// ---------------------------------------------------------------------------------------------------------------
// Writing: native payloads in native-annotation-writes.js. Only an image stamp's appearance is built here, as a
// one-page PDF (the image as XObject) the worker imports as the stamp's /AP /N.

function dataUrlBytes(dataUrl) {
  const base64 = String(dataUrl).split(',')[1] || '';
  const binary = globalThis.atob ? globalThis.atob(base64) : Buffer.from(base64, 'base64').toString('binary');
  const out = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) out[index] = binary.charCodeAt(index);
  return out;
}

/** The stamp's second line: date (in the locale) and name. */
export function stampDetail({ withDate = true, withName = true, author = '', locale, now = new Date() } = {}) {
  const parts = [];
  if (withDate) {
    try {
      parts.push(new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(now));
    } catch {
      parts.push(now.toISOString().slice(0, 16).replace('T', ' '));
    }
  }
  if (withName && author) parts.push(author);
  return parts.join(' · ');
}

/**
 * An image stamp centred at `center` ({ dataUrl, width, height, displayWidth? }): { bytes, rect }, a one-page PDF
 * whose MediaBox is the stamp's /Rect in the target page's user space and whose content draws the image there.
 */
export async function stampImageFragment(PDFLib, { dataUrl, width: imageWidth, height: imageHeight, displayWidth, center, rotation = 0 }) {
  const document = await PDFLib.PDFDocument.create();
  const bytesOfImage = dataUrlBytes(dataUrl);
  const embedded = /^data:image\/png/u.test(dataUrl) ? await document.embedPng(bytesOfImage) : await document.embedJpg(bytesOfImage);
  const width = Math.min(220, Math.max(24, Number(displayWidth) || 150));
  const height = width * (Number(imageHeight) || embedded.height) / Math.max(1, Number(imageWidth) || embedded.width);
  const upright = [center.x - width / 2, center.y - height / 2, center.x + width / 2, center.y + height / 2];
  const turned = turnedAbout(center, rotation);
  const rect = turned.rect(upright).map(value => Math.round(value * 1000) / 1000);
  const page = document.addPage([rect[2] - rect[0], rect[3] - rect[1]]);
  page.setMediaBox(rect[0], rect[1], rect[2] - rect[0], rect[3] - rect[1]);
  const [x, y] = turned.point(upright[0], upright[1]);
  page.drawImage(embedded, { x, y, width, height, rotate: PDFLib.degrees(pageTurn(rotation) * 180 / Math.PI) });
  return { bytes: new Uint8Array(await document.save({ useObjectStreams: false })), rect };
}
