// The matrix "operation x file" inside a headless page: the editor's engine and journal do one operation on a real PDF,
// and the PICTURE of the page is checked, not only its text. Every file goes through every operation; a cell says what a
// user would see. Run by run.mjs. Text editing has its own measurement (typed through the real page), see README.md.
//
// After an operation, for the page it changed:
//   rest      nothing outside the touched place changed
//   ghost     the old place of a moved or deleted object is empty (an object moved twice used to stay behind)
//   picture   the moved object looks as before; a page copied, turned or shifted by another looks as before
//   visible   something added can be seen
//   saved     the saved file, opened again, shows the same picture
//   undo      Undo brings the picture from before back, to the bit
import { CommandType } from '@editor/pdf-editor/model/commands.js';
import { measurementWrite } from '@editor/pdf-editor/engine/native-annotation-writes.js';
import { defaultScale } from '@editor/pdf-editor/model/pdf-measure.js';
import { cornerRadiusEntry } from '@editor/pdf-editor/model/shape-geometry.js';
import { shapeGroupEntry } from '@editor/pdf-editor/model/shape-group.js';
import { strokeDashEntries } from '@editor/pdf-editor/model/stroke-dash.js';
import * as Shell from 'bergwork-shell-internals';
import { configure, resetWorker, uid, asBytes, sha256Hex, errorInfo, withTimeout, upload, Session, command, pageBox } from '../../headless/engine.js';

const SCALE = 1.5; // pixels per point; the moves below are whole pixels at this scale
const MOVE = { x: 24, y: -16 };
const CHANNEL = 48; // a pixel differs when a channel differs by more
const POISON = /function signature mismatch|memory access out of bounds|unreachable|RuntimeError|table index|call stack size|Aborted\(|timed out|Worker failed|transport closed/i;

export async function init(options = {}) { configure(options); resetWorker(); }
export { resetWorker };

const differs = (a, i, b, j) => Math.abs(a[i] - b[j]) > CHANNEL || Math.abs(a[i + 1] - b[j + 1]) > CHANNEL || Math.abs(a[i + 2] - b[j + 2]) > CHANNEL;
const grow = (rect, by) => ({ left: rect.left - by, right: rect.right + by, bottom: rect.bottom - by, top: rect.top + by });
const shifted = rect => ({ left: rect.left + MOVE.x, right: rect.right + MOVE.x, bottom: rect.bottom + MOVE.y, top: rect.top + MOVE.y });
const meet = (a, b) => a.left < b.right && a.right > b.left && a.bottom < b.top && a.top > b.bottom;
/** A rectangle of the page as pixels of its picture, cut at the page's edge. */
const pixels = (rect, box, image) => ({
  x0: Math.max(0, Math.floor((rect.left - box.left) * SCALE)), x1: Math.min(image.width, Math.ceil((rect.right - box.left) * SCALE)),
  y0: Math.max(0, Math.floor((box.top - rect.top) * SCALE)), y1: Math.min(image.height, Math.ceil((box.top - rect.bottom) * SCALE)),
});
const inside = (list, x, y) => list.some(r => x >= r.x0 && x < r.x1 && y >= r.y0 && y < r.y1);

/** Bytes that differ, and by how much at most: Undo has to bring back exactly the picture from before. */
function exact(a, b) {
  if (a.width !== b.width || a.height !== b.height) return { bytes: Infinity, most: 255 };
  let bytes = 0, most = 0;
  for (let i = 0; i < a.pixels.length; i += 1) { const d = Math.abs(a.pixels[i] - b.pixels[i]); if (d) { bytes += 1; if (d > most) most = d; } }
  return { bytes, most };
}
/** Pixels that differ between two pictures, outside the given places. */
function changed(a, b, places = []) {
  if (a.width !== b.width || a.height !== b.height) return Infinity;
  let count = 0;
  for (let y = 0; y < a.height; y += 1) for (let x = 0; x < a.width; x += 1) {
    const i = (y * a.width + x) * 4;
    if (differs(a.pixels, i, b.pixels, i) && !inside(places, x, y)) count += 1;
  }
  return count;
}
/** Share of the object's ink that is not where the move put it. */
function lostPicture(before, after, from) {
  const dx = MOVE.x * SCALE, dy = -MOVE.y * SCALE;
  const paper = paperOf(before, from);
  let ink = 0, wrong = 0;
  for (let y = from.y0; y < from.y1; y += 1) for (let x = from.x0; x < from.x1; x += 1) {
    const i = (y * before.width + x) * 4;
    if (!differs(before.pixels, i, paper, 0)) continue;
    const tx = x + dx, ty = y + dy;
    if (tx < 0 || ty < 0 || tx >= after.width || ty >= after.height) continue;
    ink += 1;
    if (differs(before.pixels, i, after.pixels, (ty * after.width + tx) * 4)) wrong += 1;
  }
  return { ink, share: ink ? wrong / ink : 0 };
}
/** The colour around a place, when it is one colour; else null (then nothing can be said about what is left there). */
function paperOf(image, r) {
  const counts = new Map();
  let total = 0;
  const look = (x, y) => {
    if (x < 0 || y < 0 || x >= image.width || y >= image.height) return;
    const i = (y * image.width + x) * 4, key = `${image.pixels[i]},${image.pixels[i + 1]},${image.pixels[i + 2]}`;
    counts.set(key, (counts.get(key) ?? 0) + 1); total += 1;
  };
  for (let x = r.x0 - 3; x < r.x1 + 3; x += 1) { look(x, r.y0 - 3); look(x, r.y1 + 2); }
  for (let y = r.y0 - 3; y < r.y1 + 3; y += 1) { look(r.x0 - 3, y); look(r.x1 + 2, y); }
  const [key, count] = [...counts].sort((a, b) => b[1] - a[1])[0] ?? ['255,255,255', 0];
  const colour = key.split(',').map(Number);
  colour.plain = total > 0 && count / total > 0.97;
  return colour;
}
function leftBehind(image, place, except, paper) {
  let count = 0;
  for (let y = place.y0; y < place.y1; y += 1) for (let x = place.x0; x < place.x1; x += 1)
    if (!inside(except, x, y) && differs(image.pixels, (y * image.width + x) * 4, paper, 0)) count += 1;
  return count;
}
/** A quarter turn clockwise of a picture. */
function turned(image) {
  const out = new Uint8Array(image.pixels.length);
  for (let y = 0; y < image.height; y += 1) for (let x = 0; x < image.width; x += 1) {
    const from = (y * image.width + x) * 4, to = (x * image.height + (image.height - 1 - y)) * 4;
    for (let c = 0; c < 4; c += 1) out[to + c] = image.pixels[from + c];
  }
  return { width: image.height, height: image.width, pixels: out };
}
/** Share of 6 x 6 blocks whose mean differs: turning draws every glyph edge anew, a missing word still shows. */
function blocksOff(a, b) {
  if (Math.abs(a.width - b.width) > 2 || Math.abs(a.height - b.height) > 2) return 1;
  let off = 0, all = 0;
  for (let y = 0; y + 6 <= Math.min(a.height, b.height); y += 6) for (let x = 0; x + 6 <= Math.min(a.width, b.width); x += 6) {
    let sa = 0, sb = 0;
    for (let v = 0; v < 6; v += 1) for (let u = 0; u < 6; u += 1) { const i = ((y + v) * a.width + x + u) * 4, j = ((y + v) * b.width + x + u) * 4; sa += a.pixels[i + 1]; sb += b.pixels[j + 1]; }
    all += 1; if (Math.abs(sa - sb) / 36 > 60) off += 1;
  }
  return off / all;
}

async function picture(session, index) { return session.render(index, SCALE); }
async function png(name, image) {
  const canvas = new OffscreenCanvas(image.width, image.height), rgba = new Uint8ClampedArray(image.width * image.height * 4);
  for (let i = 0; i < rgba.length; i += 4) { rgba[i] = image.pixels[i + 2]; rgba[i + 1] = image.pixels[i + 1]; rgba[i + 2] = image.pixels[i]; rgba[i + 3] = 255; }
  canvas.getContext('2d').putImageData(new ImageData(rgba, image.width, image.height), 0, 0);
  await upload(name, new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer()));
  return name;
}

/** The object of a type a user would take: on the page, not the whole page, as free of others as possible, then the largest. */
function choose(state, type) {
  const { inspection, box } = state;
  const area = rect => Math.max(0, rect.right - rect.left) * Math.max(0, rect.top - rect.bottom);
  const page = box.width * box.height;
  const all = (inspection.objects ?? []).filter(object => !object.nested && object.stableId && object.bounds && object.matrix);
  const list = all.filter(object => object.typeName === type && area(object.bounds) > (type === 'text' ? 20 : 60) && area(object.bounds) < page * 0.45
    && object.bounds.left >= box.left && object.bounds.right <= box.right && object.bounds.bottom >= box.bottom && object.bounds.top <= box.top
    && (type !== 'text' || String(object.text ?? '').trim().length >= 3))
    .map(object => ({ object, over: all.filter(other => other !== object && (meet(grow(object.bounds, 1), other.bounds) || meet(grow(shifted(object.bounds), 1), other.bounds))).length }))
    .sort((a, b) => a.over - b.over || area(b.object.bounds) - area(a.object.bounds));
  return list[0] ?? null;
}

const none = reason => ({ none: reason });
const matrixOf = object => ['a', 'b', 'c', 'd', 'e', 'f'].map(key => Number(object.matrix[key]));
async function restorable(session, prefix) { const before = await session.snapshot({ retain: true }); return [session.restoreCommand(prefix, before)]; }

const move = type => async state => {
  const found = choose(state, type);
  if (!found) return none(`kein freistehendes Objekt (${type}) auf der Seite`);
  const { object, over } = found, from = matrixOf(object), to = [...from.slice(0, 4), from[4] + MOVE.x, from[5] + MOVE.y], id = uid('move');
  await state.session.execute('Move', [command(id, CommandType.OBJECT_TRANSFORM, object.stableId, { pageIndex: state.index, matrix: to })],
    [command(`${id}:inv`, CommandType.OBJECT_TRANSFORM, object.stableId, { pageIndex: state.index, matrix: from })]);
  return { places: [object.bounds, shifted(object.bounds)], moved: over ? null : object.bounds };
};
const remove = (type, otherwise = null) => async state => {
  const found = choose(state, type) ?? otherwise;
  if (!found) return none(`kein freistehendes Objekt (${type}) auf der Seite`);
  const { object, over } = found, id = uid('del');
  await state.session.execute('Delete', [command(id, CommandType.OBJECT_DELETE, object.stableId, { pageIndex: state.index })], await restorable(state.session, id));
  return { places: [object.bounds], gone: over ? null : object.bounds };
};
/**
 * Every letter of a line deleted, as the editor does it: the line is drawn without letters while it is typed, then its object goes. PDFium
 * stopped on a text without letters and the document was locked (2026-12-23, nearly every PDF), so a few lines of the page are drawn empty.
 */
const emptied = async state => {
  const lines = (state.inspection.objects ?? []).filter(object => object.typeName === 'text' && !object.nested && object.stableId && String(object.text ?? '').trim());
  if (!lines.length) return none('kein Text auf der Seite');
  const chosen = choose(state, 'text') ?? { object: lines[0], over: 1 }, step = Math.max(1, Math.ceil(lines.length / 6));
  for (const line of new Set([...lines.filter((_, i) => i % step === 0), chosen.object])) {
    const editId = uid('edit');
    await state.session.engine.textEditPreview({ op: 'render', editId, seq: 1, scale: 1, pageIndex: state.index, stableId: line.stableId, sourceText: line.text, text: '',
      fontSize: line.fontSize, fontKey: 'helvetica', fontWeight: '400', fontStyle: 'normal', allowNaturalWidth: true, textBlock: false });
    await state.session.engine.textEditPreview({ op: 'close', editId });
  }
  return remove('text', chosen)(state);
};
/** Where new things go: the middle of the page. */
const spot = (box, width, height) => { const left = box.left + (box.width - width) / 2, bottom = box.bottom + (box.height - height) / 2; return { left, bottom, right: left + width, top: bottom + height }; };
const annotate = (payload, margin = 3) => async state => {
  const bounds = spot(state.box, Math.min(160, state.box.width * 0.5), Math.min(70, state.box.height * 0.3)), id = uid('note');
  const own = payload(bounds, state);
  if (own.none) return own;
  await state.session.execute('Annotate', [command(id, CommandType.ANNOTATION_SET, id, { pageIndex: state.index, bounds, opacity: 1, ...own })],
    [command(`${id}:inv`, CommandType.ANNOTATION_SET, id, { pageIndex: state.index, deleted: true })]);
  return { places: [grow(own.bounds ?? bounds, margin)], added: true };
};
/**
 * A change of something drawn before (moved, turned, regrouped …): `draw` puts it on the page, `change` is the operation,
 * judged from the page with the drawing on it. Afterwards the drawing goes again (judge), the next cell has the file's page.
 */
const redraw = (draw, change) => async state => {
  const bounds = spot(state.box, Math.min(160, state.box.width * 0.5), Math.min(70, state.box.height * 0.3)), id = uid('drawn');
  const set = (suffix, payload) => command(`${id}${suffix}`, CommandType.ANNOTATION_SET, id, { pageIndex: state.index, ...payload });
  const first = draw(bounds);
  await state.session.execute('Draw', [set('', first)], [set(':inv', { deleted: true })]);
  const file = state.before, next = change(bounds, first);
  state.before = await picture(state.session, state.index);
  await state.session.execute('Change', [set(':change', next.payload)], [set(':change:inv', next.back ?? first)]);
  return { drawnOn: file, ...next.did };
};
const SHAPE = { subtypeName: 'square', fillColor: '#ffeb3b', strokeColor: '#e65100', fillEnabled: true, strokeEnabled: true, borderWidth: 2, opacity: 1 };
/** A distance across the place, `offset` points away from its line, as the measuring tool writes it. */
const distance = (bounds, offset, existing = null) => measurementWrite({ kind: 'distance', scale: defaultScale(), locale: 'de', existing,
  points: [{ x: bounds.left, y: bounds.bottom }, { x: bounds.right, y: bounds.bottom }], style: { color: '#e03131', width: 1, offset }, now: new Date('2026-12-23T00:00:00Z') });
const rectOf = write => ({ left: write.payload.bounds.left, bottom: write.payload.bounds.bottom, right: write.payload.bounds.right, top: write.payload.bounds.top });
const pages = (type, target, payload) => async state => {
  const id = uid('page'), more = payload(state);
  await state.session.execute(type, [command(id, type, target(state, more), { ...more, rollbackResourceHash: (await state.session.snapshot({ retain: true })).hash })], await restorable(state.session, id));
  return { pages: more };
};

/**
 * The fields on a page as pdf-lib reads them: object number of the widget, its place and its value. On the way the places of
 * all annotations (`state.annotations`): a field or a link frame is an object of its own and stays when text under it goes.
 */
async function fields(state, type) {
  state.fields ??= await (async () => {
    state.annotations = [];
    const { PDFDocument, PDFName, PDFDict, PDFArray, PDFRef } = globalThis.PDFLib, key = name => PDFName.of(name);
    const pdf = await PDFDocument.load(state.original, { ignoreEncryption: true, updateMetadata: false }), out = [];
    const annots = pdf.context.lookup(pdf.getPages()[state.index].node.get(key('Annots')));
    for (const ref of annots instanceof PDFArray ? annots.asArray() : []) {
      const widget = pdf.context.lookup(ref);
      if (!(widget instanceof PDFDict)) continue;
      const place = pdf.context.lookup(widget.get(key('Rect')));
      if (place instanceof PDFArray) { const [x0, y0, x1, y1] = place.asArray().map(n => pdf.context.lookup(n).asNumber()); state.annotations.push({ left: Math.min(x0, x1), right: Math.max(x0, x1), bottom: Math.min(y0, y1), top: Math.max(y0, y1) }); }
      if (!(ref instanceof PDFRef) || String(widget.get(key('Subtype'))) !== '/Widget') continue;
      const up = name => { for (let dict = widget, depth = 0; dict instanceof PDFDict && depth < 12; dict = pdf.context.lookup(dict.get(key('Parent'))), depth += 1) { const value = pdf.context.lookup(dict.get(key(name))); if (value !== undefined) return value; } return undefined; };
      const [left, bottom, right, top] = pdf.context.lookup(widget.get(key('Rect'))).asArray().map(n => pdf.context.lookup(n).asNumber());
      const value = up('V'), states = pdf.context.lookup(pdf.context.lookup(widget.get(key('AP')))?.get?.(key('N')));
      out.push({ number: ref.objectNumber, type: String(up('FT')), flags: up('Ff')?.asNumber?.() ?? 0, hidden: Boolean((widget.lookup(key('F'))?.asNumber?.() ?? 0) & 2), most: up('MaxLen')?.asNumber?.() ?? 99,
        value: value?.decodeText ? value.decodeText() : value ? String(value).slice(1) : '', on: states instanceof PDFDict ? states.keys().map(name => String(name).slice(1)).find(name => name !== 'Off') : null,
        bounds: { left: Math.min(left, right), right: Math.max(left, right), bottom: Math.min(bottom, top), top: Math.max(bottom, top) } });
    }
    return out;
  })();
  return state.fields.filter(field => field.type === type && !field.hidden && !(field.flags & 1) && field.bounds.right - field.bounds.left > 6 && field.bounds.top - field.bounds.bottom > 5);
}
const fill = (type, kind, fits, next) => async state => {
  const field = (await fields(state, type)).filter(fits).sort((a, b) => (b.bounds.right - b.bounds.left) - (a.bounds.right - a.bounds.left))[0];
  if (!field) return none(`kein ausfüllbares Feld (${kind}) auf der Seite`);
  const id = uid('field'), set = (suffix, value) => command(`${id}${suffix}`, CommandType.FORM_SET_VALUE, `form-field:${field.number}`, { pageIndex: state.index, objectNumber: field.number, kind, value });
  await state.session.execute('Fill in', [set('', next(field))], [set(':inv', kind === 'checkbox' ? 'false' : field.value)]);
  return { places: [grow(field.bounds, 3)], added: true, field: true };
};

export const OPERATIONS = {
  'text-verschieben': move('text'),
  'bild-verschieben': move('image'),
  'form-verschieben': move('path'),
  'text-loeschen': remove('text'),
  'zeile-leeren': emptied,
  'bild-loeschen': remove('image'),
  'form-loeschen': remove('path'),
  'bild-einfuegen': async state => {
    const width = 64, height = 40, bytes = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i += 1) bytes.set([(i % width) * 4, 90, 160, 255], i * 4);
    const resource = { hash: await sha256Hex(bytes), kind: 'rgba8', width, height, bytes }, bounds = spot(state.box, 128, 80), id = uid('img');
    await state.session.kernel.registerResource(resource);
    await state.session.execute('Add image', [command(id, CommandType.OBJECT_INSERT, id, { pageIndex: state.index, bounds, kind: 'image', resourceHash: resource.hash })], [command(`${id}:inv`, CommandType.OBJECT_DELETE, id, {})]);
    return { places: [grow(bounds, 2)], added: true };
  },
  'form-einfuegen': async state => {
    const bounds = spot(state.box, 120, 80), id = uid('shape');
    await state.session.execute('Add shape', [command(id, CommandType.OBJECT_INSERT, id, { pageIndex: state.index, bounds, kind: 'rect', fillColor: Shell.pdfiumColorWithOpacity('#4caf50', 1), strokeColor: Shell.pdfiumColorWithOpacity('#1a237e', 1), strokeWidth: 2 })], [command(`${id}:inv`, CommandType.OBJECT_DELETE, id, {})]);
    return { places: [grow(bounds, 3)], added: true };
  },
  'text-markieren': annotate((_, state) => {
    const found = choose(state, 'text');
    if (!found) return none('kein Text auf der Seite');
    const b = found.object.bounds;
    return { subtypeName: 'highlight', bounds: b, color: '#fff176', borderWidth: 1, quadPoints: [b.left, b.top, b.right, b.top, b.left, b.bottom, b.right, b.bottom] };
  }),
  'kommentar': annotate(bounds => ({ subtypeName: 'text', bounds: { left: bounds.left, bottom: bounds.bottom, right: bounds.left + 24, top: bounds.bottom + 24 }, contents: 'Bitte prüfen: Größe', title: 'Matrix', color: '#facc15' }), 12),
  'textfeld': annotate(() => ({ subtypeName: 'freetext', contents: 'Prüfung äöü 12,50 €', fontColor: '#111111', fontSize: 12, fontFamily: 4, backgroundColor: '#fffde7', borderColor: '#9e9e9e', borderWidth: 1 })),
  'rahmen-anmerkung': annotate(() => ({ subtypeName: 'square', fillColor: '#ffeb3b', strokeColor: '#e65100', fillEnabled: true, strokeEnabled: true, borderWidth: 2 })),
  // Drawn shapes and measurements (Florian, 2026-12-22: they behaved nothing like PowerPoint and CAD).
  'form-rund-gestrichelt': annotate(() => ({ ...SHAPE, entries: { ...strokeDashEntries('dash', 2), ...cornerRadiusEntry({ type: 'rect', cornerRadius: 14 }) } })),
  'gezeichnete-form-verschieben': redraw(bounds => ({ ...SHAPE, bounds }), bounds => ({ payload: { ...SHAPE, bounds: shifted(bounds) }, did: { places: [bounds, shifted(bounds)], moved: bounds } })),
  'gezeichnete-form-drehen': redraw(bounds => ({ ...SHAPE, bounds }), bounds => {
    const x = (bounds.left + bounds.right) / 2, y = (bounds.bottom + bounds.top) / 2, reach = Math.hypot(bounds.right - x, bounds.top - y) + 3;
    return { payload: { ...SHAPE, bounds, rotation: 30 }, back: { ...SHAPE, bounds, rotation: 0 }, did: { places: [{ left: x - reach, right: x + reach, bottom: y - reach, top: y + reach }], added: true } };
  }),
  // Only the group's entry is written: nothing on the page may change.
  'gezeichnete-form-gruppieren': redraw(bounds => ({ ...SHAPE, bounds }), () => ({ payload: { subtypeName: 'square', entries: shapeGroupEntry('matrix') }, back: { subtypeName: 'square', entries: shapeGroupEntry('') }, did: { places: [] } })),
  'mass-parallel-verschieben': redraw(bounds => distance(bounds, 0).payload, bounds => {
    const from = distance(bounds, 0), to = distance(bounds, 40, from.item);
    return { payload: to.payload, back: distance(bounds, 0, from.item).payload, did: { places: [grow(rectOf(from), 2), grow(rectOf(to), 2)], added: true } };
  }),
  // Bits of /Ff: 13 multiline, 14 password, 21 file, 16 radio, 17 push button.
  'formular-text': fill('/Tx', 'text', field => !(field.flags & ((1 << 13) | (1 << 20))) && field.most >= 3, field => 'Größe 12'.slice(0, field.most)),
  'formular-haken': fill('/Btn', 'checkbox', field => !(field.flags & ((1 << 15) | (1 << 16))) && field.on && field.value !== field.on, () => 'true'),
  'seite-drehen': async state => {
    const id = uid('rot');
    await state.session.execute('Rotate', [command(id, CommandType.PAGE_ROTATE, state.pageId, { pageIndex: state.index, rotation: (state.rotation + 1) % 4 })], [command(`${id}:inv`, CommandType.PAGE_ROTATE, state.pageId, { pageIndex: state.index, rotation: state.rotation })]);
    return { quarter: true };
  },
  'seite-kopieren': pages(CommandType.PAGE_DUPLICATE, state => state.pageId, state => ({ pageIndex: state.index + 1, newPageId: uid('dup') })),
  'leere-seite': pages(CommandType.PAGE_NEW, (_, more) => { const id = uid('new'); more.blank = id; return id; }, state => ({ pageIndex: state.index, width: 595.28, height: 841.89 })),
};

// Red proof (run.mjs --rotprobe): after the operation something goes wrong on purpose, and the named check has to see it.
const block = async (state, bounds) => { const id = uid('sabotage'); await state.session.execute('Sabotage', [command(id, CommandType.OBJECT_INSERT, id, { pageIndex: state.index, bounds, kind: 'rect', fillColor: Shell.pdfiumColorWithOpacity('#000000', 1) })], [command(`${id}:inv`, CommandType.OBJECT_DELETE, id, {})]); };
export const SABOTAGE = {
  rest: ['text-verschieben', state => block(state, { left: state.box.left + 4, bottom: state.box.bottom + 4, right: state.box.left + 12, top: state.box.bottom + 12 })],
  ghost: ['text-loeschen', (state, did) => block(state, { left: did.gone.left, right: did.gone.left + 10, bottom: did.gone.bottom, top: did.gone.bottom + 6 })],
  ghost_drawn: ['gezeichnete-form-verschieben', (state, did) => block(state, { left: did.moved.left, right: did.moved.left + 10, bottom: did.moved.bottom, top: did.moved.bottom + 6 })],
  picture: ['text-verschieben', (state, did) => { const at = shifted(did.moved); return block(state, { left: at.left, right: at.left + (at.right - at.left) / 2, bottom: at.bottom, top: at.top }); }],
  visible: ['form-einfuegen', async state => { await state.session.kernel.undo(); }],
  saved: ['form-einfuegen', async state => { const engine = state.session.engine, checkpoint = engine.checkpoint.bind(engine); engine.checkpoint = async (...args) => ({ ...await checkpoint(...args), bytes: state.original.slice() }); }],
  undo: ['form-einfuegen', async state => { await block(state, { left: state.box.left + 200, bottom: state.box.bottom + 20, right: state.box.left + 210, top: state.box.bottom + 30 }); }],
};

const SMALL = 12; // pixels: single glyph edges where a picture is composed anew
async function judge(state, did, name, job) {
  try { await fields(state, ''); } catch { state.fields = []; state.annotations ??= []; } // pdf-lib cannot read it: no fields known
  const { session, before } = state, facts = {}, wrong = [], pictures = {};
  const check = (key, value, limit, what) => { facts[key] = Number.isFinite(value) ? Math.round(value * 1e4) / 1e4 : -1; if (!(value <= limit)) wrong.push(`${key}: ${what} (${facts[key]}, erlaubt ${limit})`); };
  let index = state.index;
  if (did.pages) { // a page came: the page itself moves back by one, or stands there twice
    const ids = asIds(await session.engine.checkpoint(), session);
    session.pageIds = ids;
    check('pages', Math.abs(ids.length - state.count - 1), 0, 'falsche Seitenzahl');
    index = ids.indexOf(state.pageId);
    if (index < 0) { wrong.push('picture: die Seite ist weg'); return { facts, wrong, after: before, pictures }; }
    if (did.pages.newPageId) { pictures.kopie = await picture(session, ids.indexOf(did.pages.newPageId)); check('picture', changed(before, pictures.kopie), SMALL, 'die Kopie sieht anders aus'); }
  }
  const after = await picture(session, index);
  if (did.quarter) check('picture', blocksOff(turned(before), after), 0.004, 'die gedrehte Seite sieht anders aus');
  else {
    const places = (did.places ?? []).map(rect => pixels(grow(rect, 1.5), state.box, before));
    check('rest', changed(before, after, places), SMALL, 'der Rest der Seite hat sich geändert');
    if (did.added && changed(before, after) < (did.field ? 6 : 60)) wrong.push('visible: das Neue ist nicht zu sehen');
    const object = did.moved ?? did.gone;
    // Drawn on the file's page: where it was, that page has to show again, whatever it had there.
    if (did.drawnOn && did.moved) check('ghost', changed(did.drawnOn, after, [pixels(grow(shifted(did.moved), 1.5), state.box, before)]), SMALL, 'am alten Platz ist nicht wieder die Seite zu sehen');
    if (object && !state.annotations.some(rect => meet(grow(rect, 2), object) || meet(grow(rect, 2), shifted(object)))) {
      const place = pixels(object, state.box, before), paper = paperOf(before, place);
      if (paper.plain) {
        if (!did.drawnOn) check('ghost', leftBehind(after, place, did.moved ? [pixels(grow(shifted(object), 1.5), state.box, before)] : [], paper), SMALL, 'am alten Platz ist noch etwas zu sehen');
        if (did.moved && paperOf(before, pixels(shifted(object), state.box, before)).plain) {
          const lost = lostPicture(before, after, place);
          if (lost.ink > 30) check('picture', lost.share, 0.08, // glyph edges fall on other pixels: up to 5.5 % seen, no eye finds it; a covered word is 50 %
            'das verschobene Objekt sieht anders aus');
        }
      }
    }
  }
  const saved = await Session.open(asBytes((await session.engine.checkpoint()).bytes).slice(), { password: job.password ?? '' });
  try { check('saved', changed(after, await picture(saved, index)), SMALL, 'gespeichert sieht die Seite anders aus'); } finally { await saved.close(); }
  await session.kernel.undo();
  session.pageIds = asIds(await session.engine.checkpoint(), session);
  const back = await picture(session, session.pageIds.indexOf(state.pageId));
  // To the bit (coordinator, 2026-12-22); `undo_most` says whether an eye would see it (0..255 per channel).
  const undo = exact(before, back);
  if (undo.bytes) pictures.rueckgaengig = back;
  check('undo', undo.bytes, 0, `Rückgängig ergibt nicht dasselbe Bild, stärkste Abweichung ${undo.most} von 255`);
  facts.undo_most = undo.most;
  if (did.drawnOn) { await session.kernel.undo(); session.pageIds = asIds(await session.engine.checkpoint(), session); state.before = did.drawnOn; }
  return { facts, wrong, after, pictures };
}
const asIds = (checkpoint, session) => checkpoint.pageIds?.length ? [...checkpoint.pageIds] : session.pageIds;

/** One file through the operations. Returns its cells. */
export async function runFile(job) {
  const cells = [], original = new Uint8Array(await (await fetch(job.url)).arrayBuffer());
  let state = null;
  const open = async () => {
    const session = await withTimeout(Session.open(original.slice(), { password: job.password ?? '' }), 40_000, 'open');
    for (let index = 0; index < Math.min(session.pageIds.length, 4); index += 1) { // the first upright page with something on it
      const inspection = await session.inspect(index), rotation = Number(inspection?.rotation || 0);
      if (rotation || !(inspection?.objects?.length > 1)) continue;
      return { session, index, inspection, rotation, box: pageBox(inspection), original, pageId: session.pageIds[index], count: session.pageIds.length, before: await picture(session, index) };
    }
    await session.close();
    return null;
  };
  for (const name of job.operations) {
    const started = performance.now(), cell = { datei: job.id, erzeuger: job.producer, bedienung: name };
    cells.push(cell);
    try {
      state ??= await open();
      if (!state) { Object.assign(cell, { ergebnis: 'nicht-anwendbar', grund: 'keine aufrechte Seite mit Inhalt unter den ersten vier' }); continue; }
      const current = state;
      await withTimeout((async () => {
        const did = await OPERATIONS[name](current);
        if (did.none) { Object.assign(cell, { ergebnis: 'nicht-anwendbar', grund: did.none }); return; }
        if (job.sabotage) await SABOTAGE[job.sabotage][1](current, did);
        const { facts, wrong, after, pictures } = await judge(current, did, name, job);
        Object.assign(cell, { ergebnis: wrong.length ? 'rot' : 'ok', grund: wrong.join('; '), messwerte: facts });
        if (wrong.length) { // the state is not to be trusted any more, and somebody will want to look
          cell.bild_vorher = await png(`${job.prefix}.${name}.vorher.png`, current.before);
          cell.bild_nachher = await png(`${job.prefix}.${name}.nachher.png`, after);
          for (const [key, image] of Object.entries(pictures)) cell[`bild_${key}`] = await png(`${job.prefix}.${name}.${key}.png`, image);
          await current.session.close(); state = null;
        }
      })(), job.limitMs ?? 40_000, name);
    } catch (error) {
      const info = errorInfo(error);
      // The editor refuses and says why (XFA forms, damaged structure): nothing was drawn wrong.
      if (info.code === 'unsupported-operation') { Object.assign(cell, { ergebnis: 'nicht-anwendbar', grund: `abgelehnt: ${info.message}`.slice(0, 200) }); try { await state?.session.close(); } catch { /* gone */ } state = null; continue; }
      Object.assign(cell, { ergebnis: 'fehler', grund: `${info.code}: ${info.message}`.slice(0, 300) });
      try { await state?.session.close(); } catch { /* gone */ }
      state = null;
      if (POISON.test(info.message)) resetWorker();
    } finally { cell.ms = Math.round(performance.now() - started); }
  }
  try { await state?.session.close(); } catch { /* gone */ }
  return cells;
}
