#!/usr/bin/env node
// Pixel fidelity of the on-page text editor. A double click on text opens a textarea over the PDF text; it has to look
// like the text on the page: same place, baseline, font, weight, size, colour, leading, angle. Opening, typing and
// closing must not make anything jump. For every text this measures, at 100 % and 200 % zoom:
//
//   A  the box on the page, before the editor opens (selection frame and handles hidden by test CSS)
//   B  the same box with the editor open (caret and text selection invisible)           A -> B: does the editor match the page?
//   C  after typing one character and deleting it                                       B -> C: does it jump while typing?
//   D  after Esc                                                                        A -> D: has to be pixel-identical
//   E  a real edit (one character at the end), editor still open
//   F  the page after the commit                                                        E -> F: do the unchanged characters stay?
//
// The thresholds below are fixed and strict. They are not loosened to make the run green: where the editor is wrong the run
// is red, that is what it is for. The editor code is not touched.
//
//   node apps/bergwork-pdf/tests/ui-matrix/run-text-fidelity.mjs [--out dir] [--files a.pdf,b.pdf] [--profile word-tagged,...]
//     [--max 40] [--probe 100] [--zooms 1,2] [--dpr 2] [--seed N] [--pages 3] [--no-corpus] [--renderer pdfium|dom]
import { execFile as execFileCallback } from 'node:child_process';
import { promises as fs } from 'node:fs';
import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { startServer } from '../../headless/server.mjs';
import { launchBrowser, loadPlaywright } from '../../headless/host.mjs';
import { collectInPage, locateProbedLine, previewReadyInPage, summarizeTextFidelity, TEXT_FIDELITY_CSS } from '../../../../packages/pdf-editor/scripts/text-fidelity-target.mjs';
import { MatrixSession } from './lib/session.mjs';
import { selectFiles } from './lib/select-files.mjs';
import { currentObject, openEditor as doubleClick, typeAndCommit } from './lib/objects.mjs';

const execFile = promisify(execFileCallback);
const testsDir = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const appDir = path.dirname(testsDir);

// ---- Thresholds (CSS pixels at the zoom under test; fixed) ---------------------------------------------------------
export const THRESHOLDS = Object.freeze({
  positionPx: 0.5,        // left edge of every line's ink box
  baselinePx: 0.5,        // baseline, and top and bottom edge of the ink box of every line
  heightPx: 0.5,          // height of the ink box of every line
  widthPct: 1,            // width of every line's ink box ...
  widthFloorPx: 0.25,     // ... but never tighter than this: below it the measurement itself is not that exact (DPR 2)
  inkPct: 8,              // amount of ink (area), the measure of bold
  slant: 0.05,            // shear of the ink (dx per dy), the measure of italic; 0.05 is about 3 degrees
  colorChannel: 10,       // core colour of the ink and colour of the background, per channel (0-255)
  pitchPx: 0.5,           // distance between two baselines (leading)
  angleDeg: 0.5,          // direction of a turned text
  pixelDiffShare: 0.15,   // pixels that differ (more than a little) in relation to the pixels of ink
  boxPx: 0.5,             // the visible frame and the handle centres may not move or change size
  returnPixels: 0,        // after Esc: number of pixels that may differ from before the editor opened
});

const argv = process.argv.slice(2);
const arg = (name, fallback = null) => { const index = argv.indexOf(name); return index >= 0 ? argv[index + 1] : fallback; };
const flag = name => argv.includes(name);
const MAX_PER_FILE = Number(arg('--max', 40));
const PROBE_PER_FILE = Number(arg('--probe', 100));
const ZOOMS = (arg('--zooms', '1,2')).split(',').map(Number);
const DPR = Number(arg('--dpr', 2));
const FIRST_PAGES = Number(arg('--pages', 3));
// Inline editor renderer (PDF-F1): `pdfium` (the default, PDFium draws the edited line) or `dom` (the DOM editor).
const RENDERER = arg('--renderer', '');
const seed = Number(arg('--seed', 20261031));
const outDir = path.resolve(arg('--out') || path.join(appDir, 'tests', '.out', 'text-fidelity'));
const SHOTS = path.join(outDir, 'shots');
const VIEWPORT = { width: 1600, height: 1000 };

// ---- Files ----------------------------------------------------------------------------------------------------------------
const manifest = JSON.parse(await fs.readFile(path.join(testsDir, 'corpus', 'manifest.json'), 'utf8'));
const corpusRoot = path.resolve((process.env.BERGWORK_PDF_CORPUS || manifest.defaultRoot).replace(/^~(?=\/)/u, os.homedir()));
const extras = [path.join(appDir, 'scripts', 'fixtures', 'smoke.pdf'), process.env.BERGWORK_PDF_EXTRA, ...(arg('--files') ? arg('--files').split(',') : [])]
  .filter((file, index, all) => existsSync(file) && all.indexOf(file) === index);
const profileFilter = arg('--profile')?.split(',');
const matrixFiles = flag('--no-corpus') ? [] : selectFiles(manifest, corpusRoot, { profiles: profileFilter });
const files = [...extras.map(file => ({ profile: path.basename(file, '.pdf'), label: 'Extra file', id: path.basename(file), path: path.resolve(file) })), ...matrixFiles]
  .filter(file => !profileFilter || profileFilter.includes(file.profile) || matrixFiles.includes(file));

const random = (() => { let state = seed >>> 0 || 1; return () => { state ^= state << 13; state ^= state >>> 17; state ^= state << 5; return (state >>> 0) / 2 ** 32; }; })();
const round = (value, digits = 2) => (value === null || value === undefined || !Number.isFinite(value) ? null : Number(value.toFixed(digits)));

// ---- Fonts of the file: embedded or not ------------------------------------------------------------------------------
async function fontTable(file) {
  const table = new Map();
  try {
    const { stdout } = await execFile('pdffonts', ['-l', String(FIRST_PAGES), file], { maxBuffer: 2 ** 24 });
    for (const line of stdout.split('\n').slice(2)) {
      const match = /^(\S+)\s+.*?\s(yes|no)\s+(yes|no)\s+(yes|no)\s+\d+\s+\d+\s*$/.exec(line);
      if (match) table.set(match[1].replace(/^[A-Z]{6}\+/u, ''), match[2] === 'yes');
    }
  } catch { /* no poppler: unknown */ }
  return table;
}

// ---- In the page: text boxes, editor facts, image analysis ---------------------------------------------------------
function facts(key) {
  const node = [...document.querySelectorAll('[data-selection-key]')].find(item => item.dataset.selectionKey === key);
  if (!node) return null;
  const sheet = node.closest('.oo-pdf-sheet');
  const sheetBox = sheet.getBoundingClientRect();
  const box = node.getBoundingClientRect();
  // Editing retains the input's baseline rectangle. The outline sits at the glyph insets.
  const inset = side => parseFloat(node.style.getPropertyValue('--oo-pdf-glyph-' + side)) || 0;
  const frame = {
    x: box.left - sheetBox.left + inset('left'), y: box.top - sheetBox.top + inset('top'),
    w: box.width - inset('left') - inset('right'), h: box.height - inset('top') - inset('bottom'),
  };
  const nw = node.querySelector(':scope > .oo-pdf-resize.nw')?.getBoundingClientRect();
  const se = node.querySelector(':scope > .oo-pdf-resize.se')?.getBoundingClientRect();
  const handles = nw?.width && se?.width ? {
    x: nw.left + nw.width / 2 - sheetBox.left, y: nw.top + nw.height / 2 - sheetBox.top,
    w: se.left + se.width / 2 - nw.left - nw.width / 2, h: se.top + se.height / 2 - nw.top - nw.height / 2,
  } : null;
  const field = node.querySelector('textarea');
  const svg = node.querySelector('svg.oo-pdf-positioned-text');
  const result = {
    sheet: { x: sheetBox.left, y: sheetBox.top, w: sheetBox.width, h: sheetBox.height },
    box: { x: box.left - sheetBox.left, y: box.top - sheetBox.top, w: box.width, h: box.height },
    frame, handles, text: node.dataset.currentText ?? '',
  };
  if (field) {
    const style = getComputedStyle(field);
    const field_box = field.getBoundingClientRect();
    const specs = svg ? [...svg.querySelectorAll('text')].map(item => {
      const computed = getComputedStyle(item);
      return { font: `${computed.fontFamily}|${computed.fontWeight}|${computed.fontStyle}|${computed.fontSize}`, fill: item.getAttribute('fill') || '' };
    }) : [];
    result.editor = {
      renderer: field.dataset.textEditRenderer || 'dom', positioned: !!svg, fontFamily: style.fontFamily, fontSize: style.fontSize, fontWeight: style.fontWeight, fontStyle: style.fontStyle,
      color: style.color, lineHeight: style.lineHeight, letterSpacing: style.letterSpacing, padding: style.padding, textAlign: style.textAlign,
      fieldBox: { x: field_box.left - sheetBox.left, y: field_box.top - sheetBox.top, w: field_box.width, h: field_box.height },
      fonts: [...new Set(specs.map(item => item.font))], fills: [...new Set(specs.map(item => item.fill))],
    };
  }
  return result;
}

function otherBoxes({ key, pages }) {
  const out = [];
  const own = [...document.querySelectorAll('[data-selection-key]')].find(item => item.dataset.selectionKey === key);
  const sheet = own?.closest('.oo-pdf-sheet');
  if (!sheet) return out;
  const sheetBox = sheet.getBoundingClientRect();
  for (const node of sheet.querySelectorAll('[data-selection-key]')) {
    if (node === own) continue;
    const box = node.getBoundingClientRect();
    if (box.width < 1 || box.height < 1 || box.width > sheetBox.width * 0.9) continue;
    out.push({ x: box.left - sheetBox.left, y: box.top - sheetBox.top, w: box.width, h: box.height });
  }
  return out;
}

// Everything the comparison knows about one picture. Coordinates come back in CSS pixels on the sheet.
async function analyzeInPage({ b64, dpr, originX, originY, own, masks, rotated }) {
  const blob = await (await fetch(`data:image/png;base64,${b64}`)).blob();
  const bitmap = await createImageBitmap(blob);
  const W = bitmap.width;
  const H = bitmap.height;
  const canvas = new OffscreenCanvas(W, H);
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.drawImage(bitmap, 0, 0);
  const px = context.getImageData(0, 0, W, H).data;
  const masked = new Uint8Array(W * H);
  const fill = (rect, value) => {
    const x0 = Math.max(0, Math.floor((rect.x - originX) * dpr));
    const x1 = Math.min(W, Math.ceil((rect.x + rect.w - originX) * dpr));
    const y0 = Math.max(0, Math.floor((rect.y - originY) * dpr));
    const y1 = Math.min(H, Math.ceil((rect.y + rect.h - originY) * dpr));
    for (let y = y0; y < y1; y += 1) for (let x = x0; x < x1; x += 1) masked[y * W + x] = value;
  };
  // Neighbouring text boxes are not ours; where they overlap our own box, they stay.
  for (const mask of masks) fill(mask, 1);
  fill(own, 0);
  // Background: the most common colour.
  const bins = new Map();
  for (let index = 0; index < W * H; index += 1) {
    if (masked[index]) continue;
    const o = index * 4;
    const k = ((px[o] >> 3) << 10) | ((px[o + 1] >> 3) << 5) | (px[o + 2] >> 3);
    let bin = bins.get(k);
    if (!bin) { bin = [0, 0, 0, 0]; bins.set(k, bin); }
    bin[0] += 1; bin[1] += px[o]; bin[2] += px[o + 1]; bin[3] += px[o + 2];
  }
  let best = null;
  for (const bin of bins.values()) if (!best || bin[0] > best[0]) best = bin;
  if (!best) return { empty: true, W, H };
  const bg = [best[1] / best[0], best[2] / best[0], best[3] / best[0]];
  const dist = new Float32Array(W * H);
  const strong = [];
  for (let index = 0; index < W * H; index += 1) {
    if (masked[index]) continue;
    const o = index * 4;
    const d = (Math.abs(px[o] - bg[0]) + Math.abs(px[o + 1] - bg[1]) + Math.abs(px[o + 2] - bg[2])) / 3;
    dist[index] = d;
    if (d >= 24) strong.push(d);
  }
  if (strong.length < 3) return { empty: true, W, H, bg };
  strong.sort((a, b) => a - b);
  const contrast = strong[Math.min(strong.length - 1, Math.floor(strong.length * 0.99))];
  const alpha = new Float32Array(W * H);
  let inkPixels = 0;
  for (let index = 0; index < W * H; index += 1) {
    alpha[index] = dist[index] < 8 ? 0 : Math.min(1, dist[index] / contrast);
    if (alpha[index] >= 0.25) inkPixels += 1;
  }
  const rowMax = new Float32Array(H);
  for (let y = 0; y < H; y += 1) { let m = 0; for (let x = 0; x < W; x += 1) m = Math.max(m, alpha[y * W + x]); rowMax[y] = m; }
  // Where a profile first reaches half: the edge, to a fraction of a pixel.
  const edge = (profile, from, to, step) => {
    let previous = 0;
    for (let i = from; i !== to; i += step) {
      const value = profile[i] ?? 0;
      if (value >= 0.5) {
        const t = value === previous ? 1 : (0.5 - previous) / (value - previous);
        return (i - step + 0.5) + t * step;
      }
      previous = value;
    }
    return null;
  };
  let runs = [];
  if (rotated) {
    let first = -1; let last = -1;
    for (let y = 0; y < H; y += 1) if (rowMax[y] >= 0.2) { if (first < 0) first = y; last = y; }
    if (first >= 0) runs = [[first, last]];
  } else {
    let start = -1; let last = -1; let gap = 0;
    for (let y = 0; y < H; y += 1) {
      if (rowMax[y] >= 0.2) { if (start < 0) start = y; last = y; gap = 0; } else if (start >= 0) {
        gap += 1;
        if (gap >= 2) { runs.push([start, last]); start = -1; gap = 0; }
      }
    }
    if (start >= 0) runs.push([start, last]);
  }
  const lines = [];
  for (const [ya, yb] of runs) {
    const colMax = new Float32Array(W);
    const rowMass = new Float32Array(yb - ya + 3);
    let mass = 0; let sx = 0; let sy = 0;
    for (let y = ya; y <= yb; y += 1) for (let x = 0; x < W; x += 1) {
      const a = alpha[y * W + x];
      if (!a) continue;
      if (a > colMax[x]) colMax[x] = a;
      mass += a; sx += a * x; sy += a * y; rowMass[y - ya + 1] += a;
    }
    if (mass / (dpr * dpr) < 0.5) continue;
    const mx = sx / mass; const my = sy / mass;
    let cov = 0; let varY = 0; let sxx = 0; let syy = 0;
    // Slant: along the near-vertical edges (stems) the gradient of the ink leans by the same amount as the letters do.
    let sgxy = 0; let sgxx = 0;
    for (let y = Math.max(1, ya); y <= Math.min(H - 2, yb); y += 1) for (let x = 1; x < W - 1; x += 1) {
      const i = y * W + x;
      const gx = alpha[i - 1 - W] * -1 + alpha[i + 1 - W] + alpha[i - 1] * -2 + alpha[i + 1] * 2 + alpha[i - 1 + W] * -1 + alpha[i + 1 + W];
      const gy = alpha[i - 1 - W] * -1 + alpha[i - W] * -2 + alpha[i + 1 - W] * -1 + alpha[i - 1 + W] + alpha[i + W] * 2 + alpha[i + 1 + W];
      if (Math.abs(gx) > 2 * Math.abs(gy)) { sgxy += gx * gy; sgxx += gx * gx; }
    }
    const strongList = [];
    for (let y = ya; y <= yb; y += 1) for (let x = 0; x < W; x += 1) {
      const a = alpha[y * W + x];
      if (!a) continue;
      cov += a * (x - mx) * (y - my); varY += a * (y - my) ** 2; sxx += a * (x - mx) ** 2; syy += a * (y - my) ** 2;
      if (a >= 0.95) strongList.push(y * W + x);
    }
    // Baseline: the row below which the ink mass falls the most, in the lower part of the line.
    let baseline = null;
    {
      const lo = Math.floor((yb - ya) * 0.4);
      let bestIndex = -1; let bestDrop = 0;
      for (let i = lo; i <= yb - ya + 1; i += 1) {
        const drop = rowMass[i] - rowMass[i + 1];
        if (drop > bestDrop) { bestDrop = drop; bestIndex = i; }
      }
      if (bestIndex >= 0) {
        let weight = 0; let total = 0;
        for (let k = -1; k <= 1; k += 1) {
          const i = bestIndex + k;
          if (i < 0 || i >= rowMass.length - 1) continue;
          const drop = Math.max(0, rowMass[i] - rowMass[i + 1]);
          weight += drop; total += drop * (ya + i);
        }
        baseline = weight ? total / weight : null;
      }
    }
    let r = 0; let g = 0; let b = 0; let n = 0;
    for (const index of strongList) { r += px[index * 4]; g += px[index * 4 + 1]; b += px[index * 4 + 2]; n += 1; }
    const top = edge(rowMax, Math.max(0, ya - 1), yb + 2, 1);
    const bottom = edge(rowMax, Math.min(H - 1, yb + 1), ya - 2, -1);
    const left = edge(colMax, 0, W, 1);
    const right = edge(colMax, W - 1, -1, -1);
    lines.push({
      top: originY + top / dpr, bottom: originY + bottom / dpr, left: originX + left / dpr, right: originX + right / dpr,
      baseline: baseline === null ? null : originY + baseline / dpr,
      mass: mass / (dpr * dpr), slant: sgxx ? sgxy / sgxx : 0, color: n ? [r / n, g / n, b / n] : null,
      angle: Math.atan2(2 * (cov / mass), sxx / mass - syy / mass) * 90 / Math.PI,
    });
  }
  let r = 0; let g = 0; let b = 0; let n = 0; let total = 0;
  for (const line of lines) total += line.mass;
  for (const line of lines) if (line.color) { r += line.color[0] * line.mass; g += line.color[1] * line.mass; b += line.color[2] * line.mass; n += line.mass; }
  return { empty: false, W, H, bg, contrast, inkPixels, lines, mass: total, color: n ? [r / n, g / n, b / n] : null };
}

async function composeInPage({ a, b, dpr, labels }) {
  const load = async base64 => createImageBitmap(await (await fetch(`data:image/png;base64,${base64}`)).blob());
  const [first, second] = await Promise.all([load(a), load(b)]);
  const width = Math.max(first.width, second.width);
  const scale = Math.max(1, Math.min(6, Math.floor(1500 / width)));
  const label = 16;
  const heights = [first.height, second.height, Math.max(first.height, second.height)];
  const canvas = new OffscreenCanvas(width * scale, heights.reduce((s, h) => s + h * scale + label, 0));
  const context = canvas.getContext('2d', { willReadFrequently: true });
  context.imageSmoothingEnabled = false;
  context.fillStyle = '#ddd';
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.font = '12px sans-serif';
  let y = 0;
  const draw = (bitmap, text) => {
    context.fillStyle = '#000';
    context.fillText(text, 4, y + 12);
    y += label;
    context.drawImage(bitmap, 0, y, bitmap.width * scale, bitmap.height * scale);
    y += bitmap.height * scale;
  };
  draw(first, labels[0]);
  draw(second, labels[1]);
  // Difference: white where equal, red where the pictures differ.
  const small = new OffscreenCanvas(width, heights[2]);
  const sc = small.getContext('2d', { willReadFrequently: true });
  const take = bitmap => { const c = new OffscreenCanvas(width, heights[2]); const x = c.getContext('2d', { willReadFrequently: true }); x.fillStyle = '#fff'; x.fillRect(0, 0, width, heights[2]); x.drawImage(bitmap, 0, 0); return x.getImageData(0, 0, width, heights[2]); };
  const one = take(first); const two = take(second);
  const out = sc.createImageData(width, heights[2]);
  for (let i = 0; i < out.data.length; i += 4) {
    const delta = (Math.abs(one.data[i] - two.data[i]) + Math.abs(one.data[i + 1] - two.data[i + 1]) + Math.abs(one.data[i + 2] - two.data[i + 2])) / 3;
    out.data[i] = 255; out.data[i + 1] = 255 - delta; out.data[i + 2] = 255 - delta; out.data[i + 3] = 255;
  }
  sc.putImageData(out, 0, 0);
  context.fillStyle = '#000';
  context.fillText(labels[2], 4, y + 12);
  y += label;
  context.drawImage(small, 0, y, width * scale, heights[2] * scale);
  const result = await canvas.convertToBlob({ type: 'image/png' });
  const buffer = new Uint8Array(await result.arrayBuffer());
  let text = '';
  for (let index = 0; index < buffer.length; index += 0x8000) text += String.fromCharCode(...buffer.subarray(index, index + 0x8000));
  return btoa(text);
}

// ---- Comparison of two analysed pictures ----------------------------------------------------------------------------------
const T = THRESHOLDS;
const absMax = values => values.reduce((worst, value) => (Math.abs(value) > Math.abs(worst) ? value : worst), 0);

/** Metrics of test against reference and the error kinds they trip. Each kind carries how many times over its limit it is. */
function compare(ref, test, own, rotated) {
  const m = { lines: [ref?.lines?.length ?? 0, test?.lines?.length ?? 0] };
  const kinds = {};
  const trip = (kind, ratio) => { if (ratio > 1) kinds[kind] = Math.max(kinds[kind] || 0, ratio); };
  if (!ref || ref.empty || !test || test.empty) {
    m.empty = [!!ref?.empty, !!test?.empty];
    if (ref?.empty !== test?.empty) trip('Tinte fehlt', 99);
    return { m, kinds };
  }
  const keep = line => {
    if (rotated) return true;
    const overlap = Math.min(line.bottom, own.y + own.h + 1) - Math.max(line.top, own.y - 1);
    return overlap >= 0.5 * (line.bottom - line.top);
  };
  const a = ref.lines.filter(keep);
  const b = test.lines.filter(keep);
  m.lines = [a.length, b.length];
  if (a.length !== b.length) {
    // Lines that do not correspond cannot be compared line by line; the count itself is the error.
    trip('Zeilenzahl', 99);
    m.bgDelta = round(Math.max(...ref.bg.map((v, i) => Math.abs(v - test.bg[i]))));
    trip('Hintergrund', m.bgDelta / T.colorChannel);
    return { m, kinds };
  }
  const n = Math.min(a.length, b.length);
  const diff = key => Array.from({ length: n }, (_, i) => (a[i][key] === null || b[i][key] === null ? 0 : b[i][key] - a[i][key]));
  m.dLeft = round(absMax(diff('left')));
  m.dTop = round(absMax(diff('top')));
  m.dBottom = round(absMax(diff('bottom')));
  m.dBaseline = rotated ? null : round(absMax(diff('baseline')));
  m.dHeight = round(absMax(Array.from({ length: n }, (_, i) => (b[i].bottom - b[i].top) - (a[i].bottom - a[i].top))));
  const widthRatio = [];
  const widthPct = [];
  for (let i = 0; i < n; i += 1) {
    const refWidth = a[i].right - a[i].left;
    const delta = (b[i].right - b[i].left) - refWidth;
    widthPct.push(refWidth ? delta / refWidth * 100 : 0);
    widthRatio.push(Math.abs(delta) / Math.max(T.widthFloorPx, refWidth * T.widthPct / 100));
  }
  m.widthPct = round(absMax(widthPct));
  m.dSlant = rotated ? null : round(absMax(diff('slant')), 3);
  const massA = a.reduce((s, l) => s + l.mass, 0);
  const massB = b.reduce((s, l) => s + l.mass, 0);
  m.inkPct = massA ? round((massB / massA - 1) * 100) : null;
  m.colorDelta = ref.color && test.color ? round(Math.max(...ref.color.map((v, i) => Math.abs(v - test.color[i])))) : null;
  m.bgDelta = round(Math.max(...ref.bg.map((v, i) => Math.abs(v - test.bg[i]))));
  m.dPitch = null;
  if (!rotated && n > 1) {
    const pitches = [];
    for (let i = 1; i < n; i += 1) if (a[i].baseline !== null && b[i].baseline !== null && a[i - 1].baseline !== null && b[i - 1].baseline !== null) {
      pitches.push((b[i].baseline - b[i - 1].baseline) - (a[i].baseline - a[i - 1].baseline));
    }
    m.dPitch = pitches.length ? round(absMax(pitches)) : null;
  }
  m.dAngle = rotated && n ? round(absMax(diff('angle'))) : null;
  trip('Position', Math.abs(m.dLeft) / T.positionPx);
  trip('Grundlinie', Math.max(Math.abs(m.dBaseline ?? 0), Math.abs(m.dTop), Math.abs(m.dBottom)) / T.baselinePx);
  trip('Höhe', Math.abs(m.dHeight) / T.heightPx);
  trip('Breite', Math.max(0, ...widthRatio));
  trip('Gewicht', m.inkPct === null ? 0 : Math.abs(m.inkPct) / T.inkPct);
  trip('Neigung', Math.abs(m.dSlant ?? 0) / T.slant);
  trip('Farbe', Math.abs(m.colorDelta ?? 0) / T.colorChannel);
  trip('Hintergrund', m.bgDelta / T.colorChannel);
  trip('Zeilenabstand', Math.abs(m.dPitch ?? 0) / T.pitchPx);
  trip('Drehung', Math.abs(m.dAngle ?? 0) / T.angleDeg);
  return { m, kinds };
}

// ---- Selection of the texts ----------------------------------------------------------------------------------------------
const tagsOf = item => {
  const tags = [];
  if (item.editor?.fonts?.length > 1) tags.push('mehrere Schriften in der Zeile');
  if (item.angle && Math.abs(item.angle) > 0.5) tags.push('gedreht');
  if (item.justified) tags.push('Blocksatz');
  if (item.rightAligned) tags.push('rechtsbündig');
  if (item.italic || /italic|oblique/i.test(item.fontName)) tags.push('kursiv');
  if (item.weight >= 600 || /bold|black|heavy|semibold/i.test(item.fontName)) tags.push('fett');
  if (item.colored) tags.push('farbig');
  if (item.size && item.size < 8.5) tags.push('klein');
  if (item.size >= 14) tags.push('groß');
  tags.push(item.embedded === true ? 'eingebettet' : item.embedded === false ? 'nicht eingebettet' : 'Einbettung unbekannt');
  tags.push(item.editor?.positioned ? 'Editor: positioniert' : 'Editor: einfach');
  if (!tags.some(tag => ['fett', 'kursiv', 'farbig', 'klein', 'groß', 'gedreht', 'Blocksatz', 'rechtsbündig', 'mehrere Schriften in der Zeile'].includes(tag))) tags.push('normal');
  if (item.edited) tags.push('vorher geändert');
  return tags;
};

function markGeometry(items) {
  // Right-aligned: others end at the same right edge but start elsewhere. Justified: three or more share both edges.
  for (const item of items) {
    const same = items.filter(other => other !== item && other.page === item.page && !other.angle);
    const right = item.x + item.w;
    const sharesRight = same.filter(other => Math.abs(other.x + other.w - right) < 0.6 && Math.abs(other.x - item.x) > 3);
    const sharesBoth = same.filter(other => Math.abs(other.x + other.w - right) < 0.6 && Math.abs(other.x - item.x) < 0.6);
    item.rightAligned = !item.angle && sharesRight.length >= 1 && item.w > 20 && !sharesBoth.length;
    item.justified = !item.angle && sharesBoth.length >= 2 && item.w > 150;
    const [r, g, b] = (item.color.match(/\d+(\.\d+)?/gu) || [17, 17, 17]).map(Number);
    item.colored = Math.max(r, g, b) - Math.min(r, g, b) > 40 || Math.min(r, g, b) > 200;
  }
}

function choose(pool, max) {
  const poolCount = new Map();
  for (const item of pool) for (const tag of item.tags) poolCount.set(tag, (poolCount.get(tag) || 0) + 1);
  const taken = new Map();
  const chosen = [];
  const left = new Set(pool);
  while (chosen.length < max && left.size) {
    let best = null; let bestScore = -1;
    for (const item of left) {
      // A tag counts for more the fewer texts of the file have it and the fewer we already took.
      const score = item.tags.reduce((sum, tag) => sum + 1 / (1 + (taken.get(tag) || 0)) / Math.sqrt(poolCount.get(tag)), 0) + random() * 1e-3;
      if (score > bestScore) { best = item; bestScore = score; }
    }
    left.delete(best);
    chosen.push(best);
    for (const tag of best.tags) taken.set(tag, (taken.get(tag) || 0) + 1);
  }
  // A few of the plain ones are edited first: text that was changed in the editor before has to look right, too.
  const plain = chosen.filter(item => !item.angle && !(item.editor?.fonts?.length > 1) && !item.rightAligned && !item.justified);
  const want = Math.min(plain.length, Math.max(2, Math.round(max * 0.12)));
  for (let i = 0; i < want; i += 1) {
    const item = plain[Math.floor(i * plain.length / want)];
    item.edited = true;
    item.tags = tagsOf(item);
  }
  return chosen.sort((a, b) => a.page - b.page || a.y - b.y || a.x - b.x);
}

// ---- Session helpers -----------------------------------------------------------------------------------------------------
let browser;
const launch = async () => {
  const instance = await launchBrowser(loadPlaywright(), 'chromium');
  // The sheet lands on fractions of a pixel; two device pixels per CSS pixel make the edges measurable to well below 0.5.
  const original = instance.newContext.bind(instance);
  instance.newContext = async options => {
    const context = await original({ ...options, deviceScaleFactor: DPR });
    if (RENDERER) await context.addInitScript(renderer => { try { localStorage.setItem('oo-pdf-text-edit-renderer', renderer); } catch {} }, RENDERER);
    return context;
  };
  return instance;
};

const frames = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
// The PDFium-drawn editor (PDF-F1) paints the draft from its worker: wait until the field's text is on screen (or the
// editor fell back to the DOM). No-op for the DOM editor.
const previewMark = page => page.evaluate(() => window.__fernworkTextEditPreviewLog?.length || 0);
const previewSettled = async (page, from, stage) => {
  try { await page.waitForFunction(previewReadyInPage, from, { timeout: 15_000 }); }
  catch (error) {
    const lengths = await page.evaluate(from => {
      const field = document.querySelector('.oo-pdf-textbox textarea');
      const log = window.__fernworkTextEditPreviewLog || [];
      return { input: field?.value?.length, preview: log.slice(from).at(-1)?.text?.length };
    }, from);
    throw new Error(`${stage} paint (input ${lengths.input}, preview ${lengths.preview}): ${error.message}`);
  }
};

async function openFile(session, file) {
  await session.open(file);
  await session.page.setViewportSize(VIEWPORT);
  // Properties closed: the whole width belongs to the page.
  await session.page.getByRole('button', { name: 'Properties' }).first().click().catch(() => {});
  await session.settled();
  await session.page.mouse.move(VIEWPORT.width - 6, VIEWPORT.height - 6);
}

async function setZoom(session, target) {
  const { page } = session;
  await page.keyboard.press('Shift+Digit0');
  await session.settled();
  await page.waitForTimeout(500);
  const sheetWidth = () => page.evaluate(() => document.querySelector('.oo-pdf-sheet').getBoundingClientRect().width);
  const base = await sheetWidth();
  for (let guard = 0; guard < 12 && target !== 1; guard += 1) {
    const zoom = (await sheetWidth()) / base;
    if (Math.abs(zoom - target) < 0.002) break;
    const dy = Math.max(-50, Math.min(50, -Math.log(target / zoom) / Math.log(1.0018 ** 2)));
    await page.mouse.move(VIEWPORT.width / 2, VIEWPORT.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, dy);
    await page.keyboard.up('Control');
    await session.settled();
    await page.waitForTimeout(300);
  }
  await page.mouse.move(VIEWPORT.width - 6, VIEWPORT.height - 6);
  return (await sheetWidth()) / base;
}

async function reveal(session, key) {
  await session.page.evaluate(selectionKey => {
    const node = [...document.querySelectorAll('[data-selection-key]')].find(item => item.dataset.selectionKey === selectionKey);
    node?.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  }, key);
  await frames(session.page);
  await session.page.mouse.move(VIEWPORT.width - 6, VIEWPORT.height - 6);
}

/** The clip around a box, kept relative to the sheet so every picture of one text covers the same page area. */
function clipAround(box, sheet, zoom) {
  const padX = Math.max(5, 0.04 * box.w + 3 * zoom);
  const padY = 4 * Math.max(1, zoom);
  return { x: box.x - padX, y: box.y - padY, w: box.w + 2 * padX + Math.max(0, 0.08 * box.w), h: box.h + 2 * padY };
}

async function shot(session, relativeClip) {
  const { page } = session;
  const sheetBox = await relativeClip.sheetBox(page);
  const x0 = Math.floor(sheetBox.x + relativeClip.x);
  const y0 = Math.floor(sheetBox.y + relativeClip.y);
  const x1 = Math.ceil(sheetBox.x + relativeClip.x + relativeClip.w);
  const y1 = Math.ceil(sheetBox.y + relativeClip.y + relativeClip.h);
  const clip = { x: Math.max(0, x0), y: Math.max(0, y0), width: Math.min(VIEWPORT.width, x1) - Math.max(0, x0), height: Math.min(VIEWPORT.height, y1) - Math.max(0, y0) };
  if (clip.width < 2 || clip.height < 2) throw new Error('box outside the window');
  const png = await page.screenshot({ clip, animations: 'disabled', caret: 'hide', style: TEXT_FIDELITY_CSS });
  return { png, origin: { x: clip.x - sheetBox.x, y: clip.y - sheetBox.y }, size: clip };
}

async function stable(session, clipFor, { tries = 25 } = {}) {
  let previous = await shot(session, clipFor);
  for (let i = 0; i < tries; i += 1) {
    await session.page.waitForTimeout(120);
    const next = await shot(session, clipFor);
    if (next.png.equals(previous.png)) return next;
    previous = next;
  }
  return { ...previous, unstable: true };
}

const unionBox = boxes => {
  const x0 = Math.min(...boxes.map(b => b.x)); const y0 = Math.min(...boxes.map(b => b.y));
  const x1 = Math.max(...boxes.map(b => b.x + b.w)); const y1 = Math.max(...boxes.map(b => b.y + b.h));
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
};

// ---- One text -------------------------------------------------------------------------------------------------------------
// A nearby selection can intercept the double click. Never type into a different line.
async function openEditor(session, { key }) {
  if (!(await doubleClick(session, { key }))) return false;
  return session.page.evaluate(expected => {
    const field = document.activeElement;
    return field?.matches('.oo-pdf-textbox textarea') &&
      field.closest('[data-selection-key]')?.dataset.selectionKey === expected;
  }, key);
}

async function measureText(session, item, zoom, id) {
  const { page } = session;
  const result = { id, file: item.fileId, profile: item.profile, zoomWanted: zoom, page: item.page, suffix: item.suffix, text: item.text.slice(0, 80),
    fontName: item.fontName, embedded: item.embedded, size: item.size, weight: item.weight, italic: item.italic, tags: item.tags, edited: !!item.edited,
    angle: item.angle, editorMode: item.editor?.positioned ? 'positioned' : 'plain', editorFonts: item.editor?.fonts?.length ?? null, kinds: {}, stages: {} };
  let key = await locateProbedLine(page, item);
  if (!key) return { ...result, status: 'missing', detail: 'text not found again' };
  const baseDepth = await session.historyDepth();
  const rotated = !!item.angle && Math.abs(item.angle) > 0.5;
  await session.takeProblems();
  if (item.edited) {
    await reveal(session, key);
    if (!(await openEditor(session, { key }))) return { ...result, status: 'error', detail: 'pre-edit did not open the requested line' };
    await typeAndCommit(session, ' ed');
    await session.settled();
    key = (await currentObject(session, key))?.key || key;
  }
  await reveal(session, key);
  const f0 = await page.evaluate(facts, key);
  if (!f0) return { ...result, status: 'missing', detail: item.edited ? 'text gone after the pre-edit' : 'text gone after reveal' };
  if (item.edited && f0.text !== item.text + ' ed') {
    return { ...result, status: 'error', detail: 'pre-edit did not commit to the probed line' };
  }
  const relative = { ...clipAround(f0.box, f0.sheet, zoom), sheetBox: async p => p.evaluate(selectionKey => {
    const node = [...document.querySelectorAll('[data-selection-key]')].find(i => i.dataset.selectionKey === selectionKey);
    const b = (node?.closest('.oo-pdf-sheet') || document.querySelector('.oo-pdf-sheet')).getBoundingClientRect();
    return { x: b.left, y: b.top };
  }, key) };
  result.zoom = round(f0.sheet.w / item.sheetWidth1, 3);
  const A = await stable(session, relative);
  const masks = await page.evaluate(otherBoxes, { key, pages: FIRST_PAGES });
  const boxes = [f0.box];
  const keep = { A };
  // B: the editor is open.
  const opening = await previewMark(page);
  const opened = await openEditor(session, { key });
  if (!opened) {
    return { ...result, status: 'fail', kinds: { 'Editor öffnet nicht': 99 }, detail: 'double click did not open the requested line', shots: await save(id, { A }) };
  }
  await previewSettled(page, opening, 'opening');
  await frames(page);
  await page.mouse.move(VIEWPORT.width - 6, VIEWPORT.height - 6);
  await page.waitForTimeout(150);
  const fB = await page.evaluate(facts, key);
  const B = await shot(session, relative);
  keep.B = B;
  boxes.push(fB.box);
  result.editor = fB.editor;
  result.editorMode = fB.editor?.renderer === 'pdfium' ? 'pdfium' : fB.editor?.positioned ? 'positioned' : 'plain';
  // C: one character typed and deleted.
  const typed = (f0.text.trim().slice(-1) || 'x');
  await page.keyboard.press('Control+End');
  const typing = await previewMark(page);
  await page.keyboard.type(typed, { delay: 10 });
  await page.keyboard.press('Backspace');
  await previewSettled(page, typing, 'typing');
  await frames(page);
  await page.waitForTimeout(150);
  const fC = await page.evaluate(facts, key);
  const C = await shot(session, relative);
  keep.C = C;
  boxes.push(fC.box);
  // D: Esc.
  await page.keyboard.press('Escape');
  await session.settled();
  await frames(page);
  const depthAfterEsc = await session.historyDepth();
  const D = await stable(session, relative);
  keep.D = D;
  const fD = await page.evaluate(facts, key);
  if (!fD || fD.text !== f0.text) throw new Error('original line missing or changed after Escape');
  boxes.push(fD.box);
  // E, F: a real edit, one character at the end.
  const reopened = await openEditor(session, { key });
  let offered = false;
  if (!reopened) throw new Error('could not reopen the requested line for the commit check');
  await page.keyboard.press('Control+End');
  const appending = await previewMark(page);
  await page.keyboard.type(typed, { delay: 10 });
  await previewSettled(page, appending, 'appending');
  await frames(page);
  await page.waitForTimeout(150);
  const fE = await page.evaluate(facts, key);
  const E = await shot(session, relative);
  await page.keyboard.press('Escape');
  await session.settled();
  const offer = page.getByRole('button', { name: /^Use / }).first();
  if (await offer.isVisible().catch(() => false)) { offered = true; await offer.click(); await session.settled(); }
  await frames(page);
  key = (await currentObject(session, key))?.key || key;
  const fF = await page.evaluate(facts, key);
  const F = await stable(session, relative);
  keep.E = E; keep.F = F;
  if (!fE || !fF || fF.text !== f0.text + typed) throw new Error('commit missing or changed the requested text');
  boxes.push(fE.box, fF.box);
  const problems = await session.takeProblems();
  await session.undoTo(baseDepth);
  const own = unionBox(boxes);
  const analyse = async shotItem => (shotItem ? page.evaluate(analyzeInPage, { b64: shotItem.png.toString('base64'), dpr: DPR, originX: shotItem.origin.x, originY: shotItem.origin.y, own, masks, rotated }) : null);
  const [mA, mB, mC, mD, mE, mF] = [await analyse(A), await analyse(B), await analyse(C), await analyse(D), await analyse(E), await analyse(F)];
  const share = async (x, y, extra = {}) => {
    const d = await session.diff(x.png, y.png, { threshold: 40, ...extra });
    const ink = Math.max(1, mA?.inkPixels || 1);
    return { count: d.count, share: round(d.count / ink, 3), box: d.box, sizeChanged: !!d.sizeChanged };
  };
  const boxMove = (p, q) => (p && q ? Math.max(Math.abs(p.x - q.x), Math.abs(p.y - q.y), Math.abs(p.w - q.w), Math.abs(p.h - q.h)) : 0);
  const frameMove = (p, q) => Math.max(boxMove(p, q),
    Math.abs(p.x + p.w - q.x - q.w), Math.abs(p.y + p.h - q.y - q.h));
  const stage = async (name, mRef, mTest, shotRef, shotTest, boxRef, boxTest) => {
    const { m, kinds } = compare(mRef, mTest, own, rotated);
    m.inputBox = round(boxMove(boxRef.box, boxTest.box));
    // The line may be unselected before opening. Escape leaves this same line selected.
    const corners = boxRef.handles || (name === 'open' ? fD.handles : null);
    if (!!corners !== !!boxTest.handles) throw new Error(name + ' lost a pair of resize handles');
    m.handles = corners && boxTest.handles ? round(frameMove(corners, boxTest.handles)) : null;
    m.box = round(Math.max(frameMove(boxRef.frame, boxTest.frame), m.handles || 0,
      name === 'type' ? m.inputBox : 0));
    if (m.box > T.boxPx) kinds['Box'] = m.box / T.boxPx;
    const px = await share(shotRef, shotTest);
    m.pixelDiff = px.share;
    m.pixelDiffCount = px.count;
    if (px.share > T.pixelDiffShare) kinds['Pixel-Diff'] = px.share / T.pixelDiffShare;
    result.stages[name] = { ...m, kinds };
    return kinds;
  };
  const open = await stage('open', mA, mB, A, B, f0, fB);
  const type = await stage('type', mB, mC, B, C, fB, fC);
  const exact = await session.diff(A.png, D.png, { threshold: 0 });
  const back = { pixels: A.png.equals(D.png) ? 0 : exact.count, box: exact.box, sizeChanged: !!exact.sizeChanged, boxMove: round(boxMove(f0.box, fD.box)), historySteps: depthAfterEsc - baseDepth };
  result.stages.return = back;
  if (!mE || !mF) throw new Error('commit images could not be measured');
  // The unchanged characters are the left part of the last line: the new one sits at its right end.
  let exclude = [];
  const lastE = mE.lines?.at(-1);
  if (!rotated && lastE) {
    const cut = (lastE.left + (lastE.right - lastE.left) * 0.7 - E.origin.x) * DPR;
    exclude = [[{ x: cut, y: 0 }, { x: E.size.width * DPR + 4, y: 0 }, { x: E.size.width * DPR + 4, y: E.size.height * DPR + 4 }, { x: cut, y: E.size.height * DPR + 4 }]];
  }
  const commit = await stage('commit', mE, mF, E, F, fE, fF);
  const left = await session.diff(E.png, F.png, { threshold: 40, exclude });
  const leftShare = round(left.count / Math.max(1, mE.inkPixels), 3);
  result.stages.commit.prefixDiff = leftShare;
  result.stages.commit.offeredOtherFont = offered;
  if (leftShare > T.pixelDiffShare) commit['Commit: Zeichen wandern'] = leftShare / T.pixelDiffShare;
  const kinds = {};
  for (const [name, value] of Object.entries(open)) kinds[name] = Math.max(kinds[name] || 0, value);
  // Typing must not move or change the ink; that the text box itself stays wide after the character is deleted again is its own error.
  const jump = Object.entries(type).filter(([name]) => name !== 'Box');
  if (jump.length) kinds['Sprung beim Tippen'] = Math.max(...jump.map(([, v]) => v));
  if (type.Box) kinds['Box nach Tippen'] = type.Box;
  if (back.pixels > T.returnPixels || back.boxMove > T.boxPx) kinds['Rückkehr'] = Math.max(1.01, back.pixels);
  const commitKinds = Object.entries(commit);
  if (commitKinds.length) kinds['Commit'] = Math.max(...commitKinds.map(([, v]) => v));
  const note = [];
  if (A.unstable) note.push('A unruhig');
  if (D.unstable) note.push('D unruhig');
  if (problems.length) note.push(...problems.map(p => `${p.type}: ${p.text}`.slice(0, 120)));
  return { ...result, status: Object.keys(kinds).length ? 'fail' : 'ok', kinds, detail: note.join('; '), shots: await save(id, keep), measures: { A: slim(mA), B: slim(mB) } };
}

const slim = measure => (measure && !measure.empty ? { lines: measure.lines.map(l => ({ top: round(l.top), bottom: round(l.bottom), left: round(l.left), right: round(l.right), baseline: round(l.baseline), mass: round(l.mass), slant: round(l.slant, 3), color: l.color?.map(Math.round) })), bg: measure.bg.map(Math.round) } : { empty: true });

async function save(id, shots) {
  const dir = path.join(SHOTS, id);
  await fs.mkdir(dir, { recursive: true });
  const names = {};
  for (const [label, value] of Object.entries(shots)) if (value) { await fs.writeFile(path.join(dir, `${label}.png`), value.png); names[label] = path.join('shots', id, `${label}.png`); }
  return names;
}

// ---- The run ----------------------------------------------------------------------------------------------------------------
await fs.rm(outDir, { recursive: true, force: true });
await fs.mkdir(SHOTS, { recursive: true });
browser = await launch();
const server = await startServer({ distDir: process.env.BERGWORK_PDF_DIST || path.join(appDir, 'dist'), harnessDir: path.join(testsDir, '.build'), corpusRoot, outDir: path.join(outDir, 'upload') });
const session = new MatrixSession(browser, server.url);
const results = [];
const startedAt = Date.now();
const filesNote = [];
const saveJsonl = () => fs.writeFile(path.join(outDir, 'results.jsonl'), results.map(item => JSON.stringify(item)).join('\n') + '\n');

for (const file of files) {
  const fileStart = Date.now();
  console.log(`== ${file.profile}: ${file.id}`);
  const fonts = await fontTable(file.path);
  let pool = [];
  try {
    await openFile(session, file.path);
    await setZoom(session, 1);
    const sheetWidth1 = await session.page.evaluate(() => document.querySelector('.oo-pdf-sheet').getBoundingClientRect().width);
    const all = await session.page.evaluate(collectInPage, { pages: FIRST_PAGES });
    pool = all.filter(item => item.text.trim() && !item.invisible && !item.locked && item.w >= 3 && item.h >= 3 && item.size > 0 && !/^rgba\(.*,\s*0\)$/.test(item.color));
    for (const item of pool) {
      item.fileId = file.id; item.profile = file.profile; item.sheetWidth1 = sheetWidth1;
      item.suffix = item.key.slice(item.key.indexOf(':', 5));
      const name = item.fontName.replace(/^[A-Z]{6}\+/u, '');
      item.embedded = fonts.has(name) ? fonts.get(name) : null;
    }
    markGeometry(pool);
    // Probe a share of them in the real editor: it tells which texts are mixed-font lines and which editor they get.
    const step = Math.max(1, pool.length / PROBE_PER_FILE);
    const probed = [];
    for (let i = 0; i < pool.length && probed.length < PROBE_PER_FILE; i += step) probed.push(pool[Math.floor(i)]);
    for (const item of probed) {
      await reveal(session, item.key);
      const opened = await openEditor(session, { key: item.key });
      if (!opened) {
        item.noEditor = true;
        await session.blur();
      } else {
        item.editor = (await session.page.evaluate(facts, item.key))?.editor || null;
        await session.page.keyboard.press('Escape');
        await session.settled();
      }
      await session.takeProblems();
    }
    for (const item of pool) item.tags = tagsOf(item);
    const reachable = probed.filter(item => !item.noEditor);
    for (const item of probed.filter(entry => entry.noEditor)) {
      results.push({ id: `${file.profile}-p${item.page}-${item.suffix}`.replace(/\W+/gu, '_'), file: file.id, profile: file.profile, zoomWanted: 1, page: item.page, text: item.text.slice(0, 80), fontName: item.fontName,
        embedded: item.embedded, tags: item.tags, status: 'fail', kinds: { 'Editor öffnet nicht': 99 }, stages: {}, detail: 'double click did not open the requested line (probe)' });
    }
    pool = choose(reachable, MAX_PER_FILE);
    filesNote.push({ file: file.id, profile: file.profile, texts: all.length, usable: reachable.length + probed.filter(e => e.noEditor).length, chosen: pool.length });
    console.log(`   ${all.length} text boxes, ${probed.length} probed, ${pool.length} chosen, ${((Date.now() - fileStart) / 1000).toFixed(0)} s`);
  } catch (error) {
    console.log(`   probe failed: ${String(error.message).split('\n')[0]}`);
    results.push({ file: file.id, profile: file.profile, status: 'error', kinds: {}, stages: {}, detail: `probe: ${String(error.message).split('\n')[0].slice(0, 200)}`, tags: [] });
    continue;
  }
  for (const zoom of ZOOMS) {
    try {
      await openFile(session, file.path);
      await setZoom(session, zoom);
    } catch (error) {
      results.push({ file: file.id, profile: file.profile, zoomWanted: zoom, status: 'error', kinds: {}, stages: {}, detail: `open: ${String(error.message).split('\n')[0].slice(0, 200)}`, tags: [] });
      continue;
    }
    let index = 0;
    for (const item of pool) {
      index += 1;
      const id = `${file.profile}-z${Math.round(zoom * 100)}-${String(index).padStart(2, '0')}`.replace(/\W+/gu, '_');
      let entry;
      try {
        entry = await measureText(session, item, zoom, id);
        // An early return after the optional pre-edit must not contaminate the next measurement.
        if (!entry.measures) {
          await openFile(session, file.path);
          await setZoom(session, zoom);
        }
      } catch (error) {
        entry = { id, file: file.id, profile: file.profile, zoomWanted: zoom, page: item.page, text: item.text.slice(0, 80), tags: item.tags, status: 'error', kinds: {}, stages: {}, detail: String(error.message).split('\n')[0].slice(0, 200) };
        if (!browser.isConnected()) { browser = await launch(); session.browser = browser; }
        try { await openFile(session, file.path); await setZoom(session, zoom); } catch { /* next one reports it */ }
      }
      results.push(entry);
      process.stdout.write(entry.status === 'ok' ? '.' : entry.status === 'fail' ? 'F' : 'E');
    }
    process.stdout.write('\n');
    await saveJsonl();
  }
}
await session.close();
await saveJsonl();

// ---- Report ----------------------------------------------------------------------------------------------------------------
const { measured, withKinds, errors, exitCode } = summarizeTextFidelity(results);
const KIND_ORDER = ['Grundlinie', 'Position', 'Höhe', 'Breite', 'Gewicht', 'Neigung', 'Farbe', 'Hintergrund', 'Zeilenabstand', 'Zeilenzahl', 'Drehung', 'Box', 'Pixel-Diff', 'Tinte fehlt',
  'Sprung beim Tippen', 'Box nach Tippen', 'Rückkehr', 'Commit', 'Commit: Zeichen wandern', 'Editor öffnet nicht'];
const kindCounts = new Map();
for (const item of measured) for (const kind of Object.keys(item.kinds)) kindCounts.set(kind, (kindCounts.get(kind) || 0) + 1);
const pct = (n, d) => (d ? `${(100 * n / d).toFixed(1)} %` : '–');

async function severity(item, kind) { return item.kinds[kind] || 0; }
void severity;
const evidenceFor = (item, kind) => {
  const pairs = { 'Sprung beim Tippen': ['B', 'C'], 'Box nach Tippen': ['B', 'C'], 'Rückkehr': ['A', 'D'], 'Commit': ['E', 'F'], 'Commit: Zeichen wandern': ['E', 'F'] };
  return pairs[kind] || ['A', 'B'];
};

await fs.mkdir(path.join(outDir, 'worst'), { recursive: true });
const page = await browser.newPage();
const worstLines = [];
const keptShots = new Set();
for (const kind of KIND_ORDER.filter(name => kindCounts.has(name))) {
  const worst = measured.filter(item => item.kinds[kind]).sort((a, b) => b.kinds[kind] - a.kinds[kind]).slice(0, 10);
  const lines = [];
  let rank = 0;
  for (const item of worst) {
    rank += 1;
    const [first, second] = evidenceFor(item, kind);
    let link = '';
    if (item.shots?.[first] && item.shots?.[second]) {
      const a = await fs.readFile(path.join(outDir, item.shots[first]));
      const b = await fs.readFile(path.join(outDir, item.shots[second]));
      const labels = { A: 'Seite vorher (A)', B: 'Editor offen (B)', C: 'nach Tippen+Löschen (C)', D: 'nach Esc (D)', E: 'Editor mit Zeichen (E)', F: 'Seite nach Commit (F)' };
      const base64 = await page.evaluate(composeInPage, { a: a.toString('base64'), b: b.toString('base64'), dpr: DPR, labels: [labels[first], labels[second], 'Unterschied'] }).catch(() => null);
      if (base64) {
        const name = `${kind.replace(/\W+/gu, '_')}-${String(rank).padStart(2, '0')}-${item.id}.png`;
        await fs.writeFile(path.join(outDir, 'worst', name), Buffer.from(base64, 'base64'));
        link = `[Bild](worst/${name})`;
      }
    }
    const stageName = { 'Sprung beim Tippen': 'type', 'Box nach Tippen': 'type', 'Rückkehr': 'return', 'Commit': 'commit', 'Commit: Zeichen wandern': 'commit' }[kind] || 'open';
    const s = item.stages[stageName] || {};
    const values = stageName === 'return' ? `${s.pixels} Pixel anders` : ['dLeft', 'dBaseline', 'dTop', 'dBottom', 'dHeight', 'widthPct', 'inkPct', 'dSlant', 'colorDelta', 'bgDelta', 'dPitch', 'lines', 'pixelDiff', 'box']
      .filter(k => s[k] !== undefined && s[k] !== null).map(k => `${k} ${JSON.stringify(s[k])}`).join(', ');
    lines.push(`| ${rank} | ${item.profile}, Seite ${item.page + 1}, ${Math.round((item.zoom || item.zoomWanted) * 100)} % | "${(item.text || '').replace(/\|/gu, '/').slice(0, 40)}" | ${item.fontName || '?'} ${item.embedded === true ? '(eingebettet)' : item.embedded === false ? '(nicht eingebettet)' : ''} | ${item.kinds[kind] >= 99 ? 'qualitativ' : `${item.kinds[kind].toFixed(1)}x`} | ${values} | ${link} |`);
  }
  worstLines.push(`### ${kind}\n\n${kindCounts.get(kind)} von ${measured.length} Messungen (${pct(kindCounts.get(kind), measured.length)}).\n\n| # | Datei, Seite, Zoom | Text | Schrift | über Limit | Werte | Bild |\n| --- | --- | --- | --- | --- | --- | --- |\n${lines.join('\n')}\n`);
}
await page.close();

const groupBy = (items, keyOf) => {
  const groups = new Map();
  for (const item of items) for (const key of [].concat(keyOf(item))) { if (!groups.has(key)) groups.set(key, []); groups.get(key).push(item); }
  return groups;
};
const table = (groups, headLabel) => {
  const rows = [...groups.entries()].sort((a, b) => b[1].length - a[1].length).map(([name, list]) => {
    const failing = list.filter(item => Object.keys(item.kinds).length);
    const cells = ['Grundlinie', 'Gewicht', 'Breite', 'Farbe', 'Sprung beim Tippen', 'Rückkehr'].map(kind => list.filter(item => item.kinds[kind]).length);
    return `| ${name} | ${list.length} | ${pct(list.length - failing.length, list.length)} | ${cells.join(' | ')} |`;
  });
  return `| ${headLabel} | Messungen | innerhalb | Grundlinie | Gewicht | Breite | Farbe | Sprung | Rückkehr |\n| --- | --- | --- | --- | --- | --- | --- | --- | --- |\n${rows.join('\n')}\n`;
};
const fontKey = item => `${(item.fontName || '?').replace(/^[A-Z]{6}\+/u, '')} / ${item.embedded === true ? 'eingebettet' : item.embedded === false ? 'nicht eingebettet' : 'unbekannt'}`;
const tagGroups = groupBy(measured, item => item.tags || []);
const within = measured.length - withKinds.length;
const stageShare = name => {
  const list = measured.filter(item => item.stages?.[name] && !item.stages[name].skipped);
  const failing = list.filter(item => (name === 'return' ? item.kinds['Rückkehr'] : name === 'open'
    ? Object.keys(item.stages.open.kinds || {}).length : name === 'type' ? (item.kinds['Sprung beim Tippen'] || item.kinds['Box nach Tippen']) : item.kinds.Commit || item.kinds['Commit: Zeichen wandern']));
  return `${list.length - failing.length} von ${list.length} (${pct(list.length - failing.length, list.length)})`;
};

const summary = `# Pixeltreue des Text-Editors

Lauf ${new Date(startedAt).toISOString()}, ${((Date.now() - startedAt) / 60_000).toFixed(1)} min. ${files.length} Dateien, Zoom ${ZOOMS.map(z => `${z * 100} %`).join(' und ')}, Gerätepixelverhältnis ${DPR}, Seed ${seed}.
Test: \`apps/bergwork-pdf/tests/ui-matrix/run-text-fidelity.mjs\` (\`npm run test:text-fidelity\`). Der Editor wurde nicht geändert.

## Ergebnis

- Messungen (Text x Zoom): **${measured.length}**, davon **${within}** innerhalb aller Schwellen (**${pct(within, measured.length)}**), **${withKinds.length}** mit mindestens einer Abweichung.
- Nicht messbar (Fehler im Test oder Text nicht wieder gefunden): ${errors.length}.
- Je Stufe innerhalb der Schwellen: Editor gegen Seite (A zu B) ${stageShare('open')}; kein Sprung beim Tippen (B zu C) ${stageShare('type')}; Rückkehr nach Esc pixelgleich (A zu D) ${stageShare('return')}; Commit gegen Editorbild (E zu F) ${stageShare('commit')}.

## Schwellen (fest, siehe Konstanten oben im Test)

${Object.entries(THRESHOLDS).map(([k, v]) => `- ${k}: ${v}`).join('\n')}

Position und Grundlinie sind in CSS-Pixeln des geprüften Zooms gemessen (Kanten der Tinte auf Zehntelpixel genau, bei 2 Gerätepixeln je CSS-Pixel). Die Breite darf höchstens um 1 % abweichen, aber nie unter 0,25 px, weil darunter die Messung selbst nicht genauer ist.

## Fehlerarten

| Fehlerart | Messungen betroffen | Anteil |
| --- | --- | --- |
${KIND_ORDER.filter(k => kindCounts.has(k)).map(k => `| ${k} | ${kindCounts.get(k)} | ${pct(kindCounts.get(k), measured.length)} |`).join('\n')}

Hauptfehlerarten sind die sechs aus dem Auftrag: Grundlinie (Grundlinie, Ober- und Unterkante der Tinte), Gewicht (Tintenmenge), Breite, Farbe, Sprung beim Tippen, Rückkehr nach Esc. Dazu Box nach Tippen (der Textrahmen bleibt nach Tippen und Löschen breiter, die Tinte bewegt sich nicht), Position (linke Kante), Höhe, Neigung (Kursiv), Hintergrund (Farbe unter dem Editor), Zeilenabstand, Zeilenzahl, Drehung, Box (Textrahmen springt), Pixel-Diff (Anteil abweichender Pixel an der Tinte) und Commit (Editorbild gegen Seite nach dem Speichern).

## Nach Schriftart und Einbettung

${table(groupBy(measured, fontKey), 'Schrift / Einbettung')}
## Nach Eigenschaft des Textes

${table(tagGroups, 'Eigenschaft')}
## Nach Datei

${table(groupBy(measured, item => `${item.profile} (${item.file})`), 'Datei')}
## Die schlimmsten 10 je Fehlerart

Bilder in \`worst/\`: oben die Referenz, in der Mitte der geprüfte Zustand, unten der Unterschied (rot).

${worstLines.join('\n')}
## Ausgewählte Dateien

${filesNote.map(item => `- ${item.profile}: ${item.file}, ${item.texts} Textobjekte auf den ersten ${FIRST_PAGES} Seiten, ${item.chosen} gemessen`).join('\n')}

## Fehler im Test

${errors.length ? errors.slice(0, 40).map(item => `- ${item.profile} ${item.id || ''}: ${item.detail}`).join('\n') : 'keine'}

Rohdaten: \`results.jsonl\` (eine Zeile je Text und Zoom, alle Messwerte der Stufen open, type, return, commit).
`;
await fs.writeFile(path.join(outDir, 'summary.md'), summary);
void keptShots;
await fs.rm(SHOTS, { recursive: true, force: true });
// The pictures are gone after the report; the paths in results.jsonl name the folder they were in.
await browser.close();
await server.close();
console.log(`text-fidelity: ${measured.length} measured, ${within} within thresholds (${pct(within, measured.length)}), ${errors.length} errors, ${((Date.now() - startedAt) / 60_000).toFixed(1)} min. ${path.join(outDir, 'summary.md')}`);
process.exitCode = exitCode;
