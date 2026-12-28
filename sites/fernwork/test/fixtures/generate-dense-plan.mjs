/**
 * A synthetic large plan for the time pairs of pdf-dirty-commit-tiles ("dense plan (synthetic)"), built to the same
 * build as the private dense plan A plan but with made-up content: neutral words from a fixed list and random
 * geometry from a fixed seed, so the file is the same on every machine (the cloud makes it in `npm run fixtures`).
 *
 * Only these figures of the real plan were taken over (counted locally, Umbau `dicht` 20.11.2026):
 *   page 1: A4 portrait, 123 objects (62 text, 58 filled rectangles, 2 lines, 1 image), 16 clips, 3 fonts
 *     (2 simple TrueType, 1 Type0), content stream ~10 kB.
 *   page 2 (the map): 14173 x 2591 pt, 43 518 objects: 247 text, 24 478 stroked-only paths, 18 769 filled and stroked,
 *     20 filled-only, 4 images with soft masks; 15 clips; 5 embedded Type0 fonts; per path on average 1.45 subpaths,
 *     2.28 line segments, 0.89 closes, 0.04 curves; ~920 line-width and ~910 colour changes, ~150 q/cm groups;
 *     ~10 glyphs per text object; content stream ~2.8 MB decoded. Path extent (larger side of its box, pt):
 *     p10 0, median 1.3, p90 7.8, p99 85, p99.9 440, 26 paths over 500. Around the first text object of the map (the
 *     label the test moves and edits, 12 pt high): 515 paths within 50 pt of its box, 21 174 within 200 pt, 30 974
 *     within 500 pt (Koordinierung 21.11.: the drag preparation of that label cost ~5x more on the real plan);
 *     the first text comes after 15 270 of the paths, and 21 of the 63 paths over the label box are painted after it.
 * Images are Flate here (the real ones are JPEG with a Flate mask) and the fonts are whole Liberation Sans programs
 * (the real ones are subsets), so the file is larger than the real one. The fonts carry their real name: the editor
 * offers Bold only for a family it has both faces of (bundled Liberation Sans).
 *
 *   node test/fixtures/generate-dense-plan.mjs [out.pdf]     (default test/fixtures/dense-plan.pdf)
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib';

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const fontDir = join(dirname(require.resolve('pdfjs-dist/package.json')), 'standard_fonts');

// The label the test edits on page 1, and neutral words for everything else.
export const DENSE_PLAN_TITLE = 'Planung Lagerhalle Feldweg';
// The map label the test moves and edits (the first text of the map, amid the crowd of paths).
export const DENSE_PLAN_MAP_LABEL = 'Feldweg Ost 12';
const WORDS = ['Weg', 'Feld', 'Halle', 'Graben', 'Achse', 'Hof', 'Wiese', 'Bach', 'Platz', 'Linie', 'Rand', 'Zaun',
  'Mauer', 'Tor', 'Steg', 'Damm', 'Hang', 'Kante', 'Flur', 'Ost', 'West', 'Nord', 'Sued', 'Mitte', 'Punkt', 'Becken',
  'Rinne', 'Schacht', 'Leitung', 'Bestand', 'Neu', 'Alt', 'Ebene', 'Gruppe', 'Block', 'Zone'];

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- a minimal TrueType reader: glyph ids (cmap 3/1 format 4) and advance widths (hmtx) -----------------------------
function readTtf(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const tables = {};
  const count = view.getUint16(4);
  for (let index = 0; index < count; index += 1) {
    const at = 12 + index * 16;
    const tag = String.fromCharCode(...bytes.subarray(at, at + 4));
    tables[tag] = view.getUint32(at + 8);
  }
  const unitsPerEm = view.getUint16(tables.head + 18);
  const bbox = [0, 2, 4, 6].map(offset => view.getInt16(tables.head + 36 + offset));
  const ascent = view.getInt16(tables.hhea + 4), descent = view.getInt16(tables.hhea + 6);
  const metrics = view.getUint16(tables.hhea + 34);
  const cmap = tables.cmap;
  let sub = -1;
  for (let index = 0; index < view.getUint16(cmap + 2); index += 1) {
    const at = cmap + 4 + index * 8;
    if (view.getUint16(at) === 3 && view.getUint16(at + 2) === 1) sub = cmap + view.getUint32(at + 4);
  }
  if (sub < 0 || view.getUint16(sub) !== 4) throw new Error('font without a cmap 3/1 format 4');
  const segments = view.getUint16(sub + 6) / 2;
  const ends = sub + 14, starts = ends + segments * 2 + 2, deltas = starts + segments * 2, ranges = deltas + segments * 2;
  const glyph = code => {
    for (let index = 0; index < segments; index += 1) {
      if (view.getUint16(ends + index * 2) < code) continue;
      const start = view.getUint16(starts + index * 2);
      if (start > code) return 0;
      const delta = view.getInt16(deltas + index * 2), range = view.getUint16(ranges + index * 2);
      if (!range) return (code + delta) & 0xffff;
      const id = view.getUint16(ranges + index * 2 + range + (code - start) * 2);
      return id ? (id + delta) & 0xffff : 0;
    }
    return 0;
  };
  const advance = id => view.getUint16(tables.hmtx + Math.min(id, metrics - 1) * 4);
  const scale = value => Math.round(value * 1000 / unitsPerEm);
  return { glyph, width: id => scale(advance(id)), bbox: bbox.map(scale), ascent: scale(ascent), descent: scale(descent) };
}

function fontProgram(context, bytes) {
  return context.register(context.stream(deflateSync(bytes), { Filter: 'FlateDecode', Length1: bytes.length }));
}

function descriptor(context, name, ttf, file, bold) {
  return context.register(context.obj({
    Type: 'FontDescriptor', FontName: name, Flags: 32, FontBBox: ttf.bbox, ItalicAngle: 0, Ascent: ttf.ascent,
    Descent: ttf.descent, CapHeight: Math.round(ttf.ascent * 0.76), StemV: bold ? 140 : 80, FontFile2: file,
  }));
}

// A simple TrueType font (WinAnsi, ASCII range), like the two on page 1 of the real plan.
function simpleFont(context, name, bytes, bold) {
  const ttf = readTtf(bytes);
  const widths = [];
  for (let code = 32; code <= 126; code += 1) widths.push(ttf.width(ttf.glyph(code)));
  const font = context.register(context.obj({
    Type: 'Font', Subtype: 'TrueType', BaseFont: name, FirstChar: 32, LastChar: 126, Widths: widths,
    Encoding: 'WinAnsiEncoding', FontDescriptor: descriptor(context, name, ttf, fontProgram(context, bytes), bold),
  }));
  const show = text => `(${text.replace(/[\\()]/gu, ch => `\\${ch}`)})`;
  return { ref: font, show };
}

// A Type0 Identity-H font with ToUnicode, like the fonts of the map. Widths and ToUnicode are filled in at the end
// for the glyphs used.
function type0Font(context, name, bytes, bold) {
  const ttf = readTtf(bytes);
  const used = new Map();
  const hex4 = value => value.toString(16).toUpperCase().padStart(4, '0');
  const show = text => `<${Array.from(text, ch => {
    const id = ttf.glyph(ch.codePointAt(0));
    if (!id) throw new Error(`glyph missing for ${JSON.stringify(ch)}`);
    used.set(id, ch.codePointAt(0));
    return hex4(id);
  }).join('')}>`;
  const file = fontProgram(context, bytes);
  const fontDescriptor = descriptor(context, name, ttf, file, bold);
  const ref = context.nextRef();
  const finish = () => {
    const ids = [...used.keys()].sort((a, b) => a - b);
    const widths = ids.flatMap(id => [id, [ttf.width(id)]]);
    const cmap = `/CIDInit /ProcSet findresource begin 12 dict begin begincmap\n/CIDSystemInfo << /Registry (Adobe) ` +
      `/Ordering (UCS) /Supplement 0 >> def\n/CMapName /Adobe-Identity-UCS def /CMapType 2 def\n1 begincodespacerange ` +
      `<0000> <FFFF> endcodespacerange\n${ids.length} beginbfchar\n${ids.map(id => `<${hex4(id)}> <${hex4(used.get(id))}>`)
        .join('\n')}\nendbfchar\nendcmap CMapName currentdict /CMap defineresource pop end end`;
    const toUnicode = context.register(context.stream(deflateSync(Buffer.from(cmap)), { Filter: 'FlateDecode' }));
    const descendant = context.register(context.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: name,
      CIDSystemInfo: { Registry: PDFHexString.fromText('Adobe'), Ordering: PDFHexString.fromText('Identity'), Supplement: 0 },
      FontDescriptor: fontDescriptor, CIDToGIDMap: 'Identity', DW: 1000, W: widths,
    }));
    context.assign(ref, context.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: name, Encoding: 'Identity-H', DescendantFonts: [descendant], ToUnicode: toUnicode,
    }));
  };
  return { ref, show, finish };
}

// A smooth RGB picture with a grey soft mask (Flate), drawn at `scale` pt per pixel.
function image(context, width, height, seed) {
  const rgb = Buffer.alloc(width * height * 3), alpha = Buffer.alloc(width * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const at = y * width + x;
      const cell = ((x >> 4) + (y >> 4) + seed) & 7;
      rgb[at * 3] = 120 + cell * 15; rgb[at * 3 + 1] = 150 + ((x >> 6) & 3) * 20; rgb[at * 3 + 2] = 110 + ((y >> 6) & 3) * 25;
      alpha[at] = 255 - (((x >> 5) ^ (y >> 5)) & 3) * 30;
    }
  }
  const mask = context.register(context.stream(deflateSync(alpha), {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceGray', BitsPerComponent: 8,
    Filter: 'FlateDecode' }));
  return context.register(context.stream(deflateSync(rgb), {
    Type: 'XObject', Subtype: 'Image', Width: width, Height: height, ColorSpace: 'DeviceRGB', BitsPerComponent: 8,
    Filter: 'FlateDecode', SMask: mask }));
}

const n = value => (Math.round(value * 100) / 100).toString();

function words(random, count) {
  const out = [];
  for (let index = 0; index < count; index += 1) out.push(WORDS[Math.floor(random() * WORDS.length)]);
  return out.join(' ');
}

function pageOne(random, fonts) {
  const ops = [];
  let text = 0, rects = 0, clips = 0;
  // Header band and title block cells: filled rectangles, some under a clip.
  for (let index = 0; index < 58; index += 1) {
    const clip = clips < 16 && index % 4 === 0;
    if (clip) { ops.push(`q 30 30 535 782 re W* n`); clips += 1; }
    const x = 40 + (index % 6) * 85, y = 60 + Math.floor(index / 6) * 70;
    ops.push(`${n(0.75 + random() * 0.2)} ${n(0.8 + random() * 0.15)} ${n(0.85 + random() * 0.1)} rg ${n(x)} ${n(y)} ${n(80)} ${n(18 + random() * 30)} re f*`);
    rects += 1;
    if (clip) ops.push('Q');
  }
  ops.push('0.3 G 0.8 w 40 780 m 555 780 l S 40 120 m 555 120 l S');
  ops.push('q 151.2 0 0 62.8 400 30 cm /Im1 Do Q');
  // The title the test edits: one line, one Tj, regular simple TrueType.
  ops.push(`BT /F1 16 Tf 0 g 1 0 0 1 60 740 Tm ${fonts.F1.show(DENSE_PLAN_TITLE)} Tj ET`);
  text += 1;
  // 20 more blocks: kerned TJ lines and ' lines, like the real page 1 (43 TJ, 13 ', 6 Tj).
  for (let block = 0; block < 20 && text < 62; block += 1) {
    const font = block % 5 === 4 ? 'F3' : block % 3 === 0 ? 'F2' : 'F1';
    const y = 700 - block * 28;
    ops.push(`BT /${font} ${n(8 + (block % 3))} Tf 14 TL 0 g 1 0 0 1 ${n(60 + (block % 2) * 260)} ${n(y)} Tm`);
    const lines = block < 2 ? 5 : 3;
    for (let line = 0; line < lines && text < 62; line += 1) {
      const kind = (block * 3 + line) % 10;
      const a = fonts[font].show(words(random, 2)), b = fonts[font].show(words(random, 1));
      if (line === 0 || kind < 7) ops.push(line === 0 ? `[${a} -${Math.floor(random() * 80)} ${b}] TJ` : `T* [${a} ${b}] TJ`);
      else if (kind < 9) ops.push(`${a} '`);
      else ops.push(`T* ${a} Tj`);
      text += 1;
    }
    ops.push('ET');
  }
  return { content: ops.join('\n'), stats: { text, rects } };
}

function pageMap(random, fonts, W, H) {
  const ops = [];
  const stats = { stroke: 0, both: 0, fill: 0, text: 0, images: 0, clips: 0, m: 0, l: 0, h: 0, c: 0 };
  // Clusters like settlements on a map, plus a thin background spread.
  const clusters = Array.from({ length: 70 }, () => ({ x: 300 + random() * (W - 600), y: 200 + random() * (H - 400),
    r: 120 + random() * 500 }));
  const gauss = () => { let s = 0; for (let index = 0; index < 4; index += 1) s += random(); return (s - 2) / 0.58; };
  // Half of all paths crowd around the first label (as on the real map), the rest as before.
  const core = { x: W * 0.37, y: H * 0.46 };
  let labelDrawn = false;
  // The label stands in a gap: few paths within 50 pt of it (515 there, 21 174 within 200 pt).
  const near = (radius) => {
    for (;;) {
      const x = core.x + 40 + (random() * 2 - 1) * radius, y = core.y + 6 + (random() * 2 - 1) * radius;
      if (x < core.x - 50 || x > core.x + 135 || y < core.y - 52 || y > core.y + 62 || random() < (labelDrawn ? 0.015 : 0.1)) return [x, y];
    }
  };
  const spot = () => {
    const u = random();
    if (u < 0.45) return near(170);
    if (u < 0.68) return near(470);
    if (random() < 0.15) return [20 + random() * (W - 40), 20 + random() * (H - 40)];
    const c = clusters[Math.floor(random() * clusters.length)];
    return [Math.min(W - 20, Math.max(20, c.x + gauss() * c.r)), Math.min(H - 20, Math.max(20, c.y + gauss() * c.r * 0.6))];
  };
  const pick = (table) => { let u = random(); for (const [value, p] of table) { if ((u -= p) < 0) return value; } return table.at(-1)[0]; };
  // Path extent from the real distribution (piecewise log-linear between its percentiles).
  const EXTENT = [[0, 0.05], [0.1, 0.2], [0.5, 1.3], [0.9, 7.8], [0.99, 85], [0.999, 440], [1, 2500]];
  const extent = () => {
    const u = random();
    for (let index = 1; index < EXTENT.length; index += 1) {
      const [u1, e1] = EXTENT[index];
      if (u <= u1) {
        const [u0, e0] = EXTENT[index - 1];
        return Math.exp(Math.log(e0) + (Math.log(e1) - Math.log(e0)) * (u - u0) / (u1 - u0));
      }
    }
    return 2500;
  };
  const strokeColor = () => (random() < 0.4 ? `${n(random() * 0.6)} G` : `${n(random())} ${n(random())} ${n(random())} RG`);
  const fillColor = () => `${n(0.6 + random() * 0.4)} ${n(0.6 + random() * 0.4)} ${n(0.6 + random() * 0.4)} rg`;

  // One stroked path (lines, ~1.57 subpaths, ~1.17 segments per subpath, some closed, a few curves).
  const strokePath = () => {
    const [x0, y0] = spot();
    const e = extent();
    const subpaths = pick([[1, 0.5], [2, 0.43], [3, 0.07]]);
    const parts = [];
    for (let s = 0; s < subpaths; s += 1) {
      let x = x0 + (random() - 0.5) * e * 0.5, y = y0 + (random() - 0.5) * e * 0.5;
      parts.push(`${n(x)} ${n(y)} m`); stats.m += 1;
      const segments = pick([[1, 0.85], [2, 0.13], [3, 0.02]]);
      for (let k = 0; k < segments; k += 1) {
        const dx = (random() - 0.5) * e, dy = (random() - 0.5) * e;
        if (random() < 0.035) {
          parts.push(`${n(x + dx / 3)} ${n(y + dy)} ${n(x + dx)} ${n(y + dy / 3)} ${n(x + dx)} ${n(y + dy)} c`); stats.c += 1;
        } else { parts.push(`${n(x + dx)} ${n(y + dy)} l`); stats.l += 1; }
        x += dx; y += dy;
      }
      if (random() < 0.362) { parts.push('h'); stats.h += 1; }
    }
    parts.push('S'); stats.stroke += 1;
    return parts.join(' ');
  };
  // One filled and stroked shape (building-like polygons, ~1.3 subpaths, ~2.2 line segments each, closed).
  const shape = (op = 'B') => {
    const [x0, y0] = spot();
    // Filled shapes stay within p99 of the extent; the long tail is lines.
    const e = Math.min(85, extent());
    const subpaths = pick([[1, 0.7], [2, 0.3]]);
    const parts = [];
    for (let s = 0; s < subpaths; s += 1) {
      const x = x0 + s * e * 0.3, y = y0 + s * e * 0.2;
      const w = e * (0.5 + random() * 0.5), h = e * (0.4 + random() * 0.6), corners = pick([[2, 0.8], [3, 0.2]]);
      const k = e * 0.1;
      parts.push(`${n(x)} ${n(y)} m`); stats.m += 1;
      parts.push(`${n(x + w)} ${n(y + random() * k)} l`, `${n(x + w - random() * k)} ${n(y + h)} l`);
      if (corners === 3) parts.push(`${n(x + random() * k)} ${n(y + h + random() * k)} l`);
      stats.l += corners; parts.push('h'); stats.h += 1;
    }
    parts.push(op); stats[op === 'B' ? 'both' : 'fill'] += 1;
    return parts.join(' ');
  };
  const label = (font, rotated, first) => {
    const [x, y] = first ? [core.x, core.y] : spot();
    const size = first ? 12 : 6 + Math.floor(random() * 8);
    const angle = rotated ? (random() - 0.5) * Math.PI : 0;
    const cos = Math.cos(angle) * size, sin = Math.sin(angle) * size;
    return `BT /${font} 1 Tf ${n(cos)} ${n(sin)} ${n(-sin)} ${n(cos)} ${n(x)} ${n(y)} Tm`;
  };

  // The content: 145 groups (q, cm) of ~300 paths each; the 140 text blocks (247 text objects) follow the groups from
  // the 52nd on (the first text after ~35 % of the paths, as on the real map),
  // images and clips spread over the groups.
  const totalStroke = 24478, totalBoth = 18769, totalFill = 20, groups = 145, textObjects = 247, blocks = 140;
  const imageSizes = [[3317, 1487], [572, 726], [160, 160], [1245, 1760]];
  let textLeft = textObjects, blocksDone = 0;
  for (let group = 0; group < groups; group += 1) {
    const clip = group % 13 === 5 && stats.clips < 11;
    ops.push(`q 1 0 0 1 ${n((random() - 0.5) * 4)} ${n((random() - 0.5) * 4)} cm`);
    if (clip) { ops.push(`0 0 ${W} ${H} re W n`); stats.clips += 1; }
    const end = Math.round(((group + 1) / groups) * (totalStroke + totalBoth + totalFill));
    while (stats.stroke + stats.both + stats.fill < end) {
      // Style changes: ~920 widths and joins, ~600 stroke and ~320 fill colours over the page.
      if (random() < 0.021) ops.push(`${n(0.1 + random() * 1.2)} w ${Math.floor(random() * 3)} j`);
      if (random() < 0.014) ops.push(strokeColor());
      if (random() < 0.0073) ops.push(fillColor());
      const left = { s: totalStroke - stats.stroke, b: totalBoth - stats.both, f: totalFill - stats.fill };
      const all = left.s + left.b + left.f, u = random() * all;
      ops.push(u < left.s ? strokePath() : u < left.s + left.b ? shape('B') : shape('f'));
    }
    if (group % 36 === 7 && stats.images < imageSizes.length) {
      const [iw, ih] = imageSizes[stats.images];
      const [x, y] = spot();
      ops.push(`q ${n(x)} ${n(y)} ${n(iw * 0.4)} ${n(ih * 0.4)} re W n ${n(iw * 0.4)} 0 0 ${n(ih * 0.4)} ${n(x)} ${n(y)} cm /Im${stats.images + 1} Do Q`);
      stats.images += 1; stats.clips += 1;
    }
    ops.push('Q');
    const firstText = 51, before = group < firstText ? 0 : Math.floor((group - firstText + 1) * blocks / (groups - firstText));
    const due = group < firstText ? 0 : before - Math.floor((group - firstText) * blocks / (groups - firstText));
    for (let b = 0; b < due; b += 1) {
      const block = blocksDone; blocksDone += 1;
      // The first block holds the label the test moves and edits: horizontal, amid the crowd of paths.
      const want = block === 0 ? 1 : block === blocks - 1 ? textLeft : (random() < 0.7 ? 2 : 1) + (random() < 0.07 ? 1 : 0);
      const inBlock = Math.max(1, Math.min(textLeft - (blocks - block - 1), want));
      // The first label is regular and horizontal; later ones use all five fonts, some turned.
      const key = block === 0 ? 'T1' : `T${1 + Math.floor(random() * 5)}`;
      ops.push(label(key, block > 0 && random() < 0.3, block === 0) + ' 0 g 1.2 TL');
      labelDrawn = true;
      for (let k = 0; k < inBlock; k += 1) {
        const kind = random();
        const made = words(random, 1 + Math.floor(random() * 2)) + (random() < 0.4 ? ` ${Math.floor(random() * 900) + 10}` : '');
        const t = fonts[key].show(block === 0 ? DENSE_PLAN_MAP_LABEL : made);
        if (k > 0 && random() < 0.2) ops.push(`/${key} 1 Tf`);
        ops.push(k === 0 ? `${t} Tj` : kind < 0.3 ? `${t} '` : `0 -1.2 Td ${t} Tj`);
        stats.text += 1; textLeft -= 1;
      }
      ops.push('ET');
    }
  }
  return { content: ops.join('\n'), stats };
}

export async function makeDensePlan(out = join(here, 'dense-plan.pdf')) {
  const started = performance.now();
  const random = mulberry32(0x1120d);
  const pdf = await PDFDocument.create({ updateMetadata: false });
  const context = pdf.context;
  const font = name => readFileSync(join(fontDir, name));
  const regular = font('LiberationSans-Regular.ttf'), bold = font('LiberationSans-Bold.ttf');
  const italic = font('LiberationSans-Italic.ttf'), boldItalic = font('LiberationSans-BoldItalic.ttf');
  const one = { F1: simpleFont(context, 'LiberationSans', regular, false), F2: simpleFont(context, 'LiberationSans-Bold', bold, true),
    F3: type0Font(context, 'LiberationSans', regular, false) };
  const map = { T1: type0Font(context, 'LiberationSans', regular, false), T2: type0Font(context, 'LiberationSans-Bold', bold, true),
    T3: type0Font(context, 'LiberationSans-Italic', italic, false), T4: type0Font(context, 'LiberationSans-BoldItalic', boldItalic, true),
    T5: type0Font(context, 'LiberationSans', regular, false) };

  const first = pdf.addPage([595.3, 841.9]);
  const page1 = pageOne(random, one);
  const grey = Buffer.alloc(378 * 157);
  for (let index = 0; index < grey.length; index += 1) grey[index] = 200 + ((index % 378) >> 5) * 4;
  const im1 = context.register(context.stream(deflateSync(grey), { Type: 'XObject', Subtype: 'Image', Width: 378,
    Height: 157, ColorSpace: 'DeviceGray', BitsPerComponent: 8, Filter: 'FlateDecode' }));
  first.node.set(PDFName.of('Resources'), context.obj({ Font: { F1: one.F1.ref, F2: one.F2.ref, F3: one.F3.ref }, XObject: { Im1: im1 } }));
  first.node.set(PDFName.of('Contents'), context.register(context.stream(deflateSync(Buffer.from(page1.content)), { Filter: 'FlateDecode' })));

  const W = 14173, H = 2591;
  const second = pdf.addPage([W, H]);
  const page2 = pageMap(random, map, W, H);
  const images = {};
  [[3317, 1487], [572, 726], [160, 160], [1245, 1760]].forEach(([w, h], index) => { images[`Im${index + 1}`] = image(context, w, h, index); });
  second.node.set(PDFName.of('Resources'), context.obj({ Font: Object.fromEntries(Object.entries(map).map(([k, v]) => [k, v.ref])), XObject: images }));
  const mapBytes = Buffer.from(page2.content);
  second.node.set(PDFName.of('Contents'), context.register(context.stream(deflateSync(mapBytes), { Filter: 'FlateDecode' })));
  one.F3.finish();
  Object.values(map).forEach(entry => entry.finish());

  const bytes = await pdf.save({ useObjectStreams: false });
  writeFileSync(out, bytes);
  const ms = Math.round(performance.now() - started);
  const s = page2.stats;
  console.log(`  wrote ${out.split('/').pop()} (${bytes.length} bytes, ${ms} ms): map ${s.text + s.stroke + s.both + s.fill + s.images} ` +
    `objects (${s.text} text, ${s.stroke} stroked, ${s.both} filled+stroked, ${s.fill} filled, ${s.images} images), ` +
    `content ${mapBytes.length} bytes; page 1 ${page1.stats.text} text, ${page1.stats.rects} rects`);
  return { bytes: bytes.length, ms };
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  makeDensePlan(process.argv[2]).catch(error => { console.error(error); process.exit(1); });
}
