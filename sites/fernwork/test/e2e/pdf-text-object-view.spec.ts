// Umbau U2b (docs/pdf/UMBAU-2026-11.md, "U2"): one read view of a text object. The mini toolbar and the Properties
// panel show what the PDF holds (colour, Bold/Italic, size, font), after every step of a sequence; the colour is always
// defined (Rückmeldung 16.11.): an object without a colour operator is black by the PDF specification, so Underline on it
// is not refused; while the page inspection is still running the action waits for the data.
// Shipped defaults, generated files, real mouse; the oracle is the PDFium inspection of the page and the picture.
import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { shippedDefaults, recordToasts, editorState } from './support/editor';
import { openLayers } from './util';
import {
  barState, clickBar, nativeObjects, clickProperties, deselect, find, mouseClick, norm, note, openEveryday, openProperties, outFile,
  pointOn, rendered, scaleOf, mouseDrag, selectedFrames, settle, snap, stextXml, surfaceBox, writeJson, PAGE_H, PAGE_W, type NativeObject,
} from './support/everyday';
import type { DecodedPng } from '../helpers/drag-composition-pixels';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

/** A minimal PDF (A4) whose texts carry no colour operator at all; `extra` is appended to the page content. */
function plainPdf(name: string, extra = '') {
  const content = [
    extra,
    'BT /F1 20 Tf 72 760 Td (Black Helvetica line) Tj ET',
    'BT /F2 20 Tf 72 700 Td (Black Arial line) Tj ET',
    'BT /F1 20 Tf 72 640 Td (Underline me now) Tj ET',
  ].join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_W} ${PAGE_H}] /Resources << /Font << /F1 4 0 R /F2 5 0 R >> >> /Contents 6 0 R >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /TrueType /BaseFont /Arial /Encoding /WinAnsiEncoding >>',
    `<< /Length ${Buffer.byteLength(content, 'latin1')} >>\nstream\n${content}\nendstream`,
  ];
  let body = '%PDF-1.7\n';
  const offsets: number[] = [];
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body, 'latin1'));
    body += `${index + 1} 0 obj\n${object}\nendobj\n`;
  });
  const xref = Buffer.byteLength(body, 'latin1');
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) body += `${String(offset).padStart(10, '0')} 00000 n \n`;
  body += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  const file = outFile(name);
  writeFileSync(file, Buffer.from(body, 'latin1'));
  return file;
}

/** Many short strokes below the texts: a page whose inspection takes a while (also without a colour operator). */
function strokes(count: number) {
  const out = ['0.3 w'];
  for (let i = 0; i < count; i += 1) {
    const x = 40 + (i % 250) * 2.0;
    const y = 60 + Math.floor(i / 250) * 1.9;
    out.push(`${x.toFixed(1)} ${y.toFixed(1)} m ${(x + 1.4).toFixed(1)} ${(y + 1.2).toFixed(1)} l S`);
  }
  return out.join('\n');
}

/** Rows below the original line bottom that are dark across most of the line: an underline. */
function underlineCoverage(image: DecodedPng, b: NativeObject['bounds']) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  const x0 = Math.ceil(b.left * sx) + 2, x1 = Math.floor(b.right * sx) - 2;
  let best = 0;
  for (let py = Math.floor((PAGE_H - b.bottom + 0.8) * sy); py <= Math.ceil((PAGE_H - b.bottom + 7) * sy); py += 1) {
    let dark = 0;
    for (let px = x0; px <= x1; px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 450) dark += 1;
    }
    best = Math.max(best, dark / Math.max(1, x1 - x0 + 1));
  }
  return +best.toFixed(2);
}

/** Mean colour of the darkest ink in a page box (the glyphs and an underline). */
function inkColour(image: DecodedPng, b: NativeObject['bounds']) {
  const sx = image.width / PAGE_W, sy = image.height / PAGE_H;
  let n = 0, r = 0, g = 0, bl = 0;
  for (let py = Math.floor((PAGE_H - b.top) * sy); py < Math.ceil((PAGE_H - b.bottom + 7) * sy); py += 1) {
    for (let px = Math.floor(b.left * sx); px < Math.ceil(b.right * sx); px += 1) {
      const i = (py * image.width + px) * 4;
      if (image.rgba[i] + image.rgba[i + 1] + image.rgba[i + 2] < 150) { n += 1; r += image.rgba[i]; g += image.rgba[i + 1]; bl += image.rgba[i + 2]; }
    }
  }
  return n ? { n, rgb: [r / n, g / n, bl / n].map(Math.round) } : { n, rgb: [] };
}

/**
 * What the PDF holds for the line whose text starts with `start`: the bytes PDFium would save now, read by MuPDF
 * (`mutool draw -F stext`: font name, size and colour of every glyph). Independent of the editor's own descriptors.
 */
async function truth(page: Page, start: string) {
  const b64 = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const bytes = new Uint8Array((await engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`truth-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = stextXml(file);
  const fonts: { name: string; size: number }[] = [];
  const colours = new Set<string>();
  let left: number | null = null;
  const unescape = (t: string) => t.replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCodePoint(parseInt(h, 16)));
  for (const line of xml.split('<line').slice(1)) {
    const body = line.split('</line>')[0];
    const text = [...body.matchAll(/<char c="([^"]*)"/g)].map(m => unescape(m[1])).join('');
    if (!norm(text).startsWith(start)) continue;
    const firstX = body.match(/<char [^>]*\bx="([-0-9.]+)"/);
    if (firstX && left == null) left = Number(firstX[1]);
    for (const part of body.split('<font').slice(1)) {
      const m = part.match(/^ name="([^"]*)" size="([^"]*)"/);
      if (m && /<char c="[^ "]/.test(part)) fonts.push({ name: m[1].replace(/^[A-Z]{6}\+/u, ''), size: Number(m[2]) });
      for (const c of part.matchAll(/<char c="([^"]*)"[^>]* color="(#[0-9a-f]{6})"/g)) if (c[1].trim()) colours.add(c[2]);
    }
  }
  return {
    fill: [...colours],
    fontSize: [...new Set(fonts.map(f => Math.round(f.size * 10) / 10))],
    bold: [...new Set(fonts.map(f => /bold|black|heavy|semibold/i.test(f.name)))],
    italic: [...new Set(fonts.map(f => /italic|oblique/i.test(f.name)))],
    fontName: [...new Set(fonts.map(f => f.name))],
    left,
  };
}

/** What the Properties panel shows for the selected text: Bold/Italic pressed, size, colour, font. */
async function propertiesState(page: Page) {
  await openProperties(page);
  return page.evaluate(() => {
    const panel = [...document.querySelectorAll('.oo-pdf-inspector')].find(e => e.getBoundingClientRect().width > 0
      && !e.closest('[inert]')) as HTMLElement | undefined;
    const row = panel?.querySelector('.oo-pdf-layer-item.is-active') || panel;
    if (!row) return null;
    const pressed = (name: string) => {
      const e = row.querySelector(`[aria-label="${name}"]`) as HTMLElement | null;
      if (!e) return null;
      const input = e.matches('input') ? e as HTMLInputElement : e.querySelector('input') as HTMLInputElement | null;
      if (input && input.type === 'checkbox') return input.checked;
      return e.getAttribute('aria-pressed') === 'true' || e.getAttribute('aria-checked') === 'true';
    };
    const size = (row.querySelector('input[aria-label="Size"], input[aria-label="Rich text size"]') as HTMLInputElement | null)?.value ?? '';
    const well = row.querySelector('[aria-label="Color"], [aria-label="Rich text color"]') as HTMLElement | null;
    const colour = ((well as HTMLInputElement | null)?.value || well?.querySelector('input')?.value
      || well?.style.getPropertyValue('--oo-pdf-swatch') || well?.textContent || '').trim().toLowerCase();
    const font = row.querySelector('.oo-pdf-font-field select, .oo-pdf-font-field button, .oo-pdf-font-field input, [role="toolbar"][aria-label="Character formatting"] button[aria-label="Font"]') as HTMLElement | null;
    return { bold: pressed('Bold'), italic: pressed('Italic'), size, colour,
      font: ((font as HTMLSelectElement | null)?.selectedOptions?.[0]?.textContent || font?.textContent || (font as HTMLInputElement | null)?.value || '').trim() };
  });
}

const sameSize = (shown: string, pdf: number[]) => {
  const value = Number(String(shown).replace(/[^0-9.,]/g, '').replace(',', '.'));
  return shown !== '' && value > 0 && pdf.length === 1 && Math.abs(value - pdf[0]) <= 0.6;
};
const sameColour = (shown: string, pdf: string[]) => pdf.length === 1 && shown.slice(0, 7) === pdf[0];
const fontAgrees = (shown: string, pdf: string[]) => {
  const words = (s: string) => s.toLowerCase().replace(/[-,_]/g, ' ').split(/\s+/).filter(w => w && !/^(mt|ps|regular|roman)$/.test(w));
  const family = words(shown).filter(w => !/^(bold|italic|oblique)$/.test(w))[0] || '';
  return pdf.length >= 1 && family !== '' && pdf.every(name => words(name).join(' ').includes(family));
};

test('Underline on a black text without a colour operator: underlined, black, no hint', async ({ page }) => {
  const toasts = await recordToasts(page);
  await openEveryday(page, plainPdf('plain-black.pdf'));
  const before = await rendered(page, '0-before');
  const objects = await nativeObjects(page);
  const results: any[] = [];
  for (const [start, how] of [['Black Arial line', 'properties'], ['Black Helvetica line', 'bar']] as const) {
    const line = find(objects, start);
    expect(line.fill, `${start}: PDFium reads the default black`).toBe('#000000');
    await mouseClick(page, await pointOn(page, line, 0.5), { wait: 900 });
    const ok = how === 'bar' ? await clickBar(page, 'Underline', { wait: 1500 }) : await clickProperties(page, 'Underline');
    await page.waitForTimeout(1500);
    await settle(page);
    await deselect(page);
    const image = await rendered(page, `1-${how}`);
    results.push({ start, how, control: ok, coverageBefore: underlineCoverage(before, line.bounds),
      coverage: underlineCoverage(image, line.bounds), ink: inkColour(image, line.bounds), pdf: await truth(page, start) });
  }
  await snap(page, '2-end');
  const hints = toasts.toasts.filter(t => t.type === 'error' || t.type === 'warning');
  note('plain black', { results, hints });
  writeJson('plain-black.json', { results, toasts: toasts.toasts });
  const wrong = results.flatMap(r => [
    r.control ? '' : `${r.start}: no Underline control (${r.how})`,
    r.coverage >= 0.8 ? '' : `${r.start}: not underlined (${r.coverageBefore} → ${r.coverage} of the width dark below the line)`,
    r.ink.n && Math.max(...r.ink.rgb) <= 60 ? '' : `${r.start}: ink ${JSON.stringify(r.ink)} is not black`,
    r.pdf.fill.every((f: string) => f === '#000000') ? '' : `${r.start}: PDF colour ${r.pdf.fill.join(', ')}`,
  ]).filter(Boolean);
  if (hints.length) wrong.push(`hints: ${hints.map(t => `${t.type}: ${t.text}`).join(' | ')}`);
  expect(wrong, 'underlined and black, without a hint').toEqual([]);
});

test('Underline right after opening a large page: the click waits for the line, then underlines in black', async ({ page }) => {
  // Umbau U1d1 (was Reihe 2): a click before the page's line list is not bound to a PDF.js row by its text; it waits
  // (a mark at the pointer) and selects the PDFium line under it once the list is there; Underline from its bar then
  // underlines in black. Before U1d1 the bar came on the PDF.js row and the Underline waited for the inspection.
  // erstklick/unterstreichen (01.12.): the press now gets the page's text lines first (the text-only inspection), so
  // the bar may come before the page is published, but only on the PDFium line, with the look the inspected page
  // gives it (black, 20 pt), and its Underline goes through at once: no wait for the page, no hint.
  const toasts = await recordToasts(page);
  // Opened without waiting for the page to settle: the click comes as soon as the line is there and Edit PDF is on,
  // while PDFium still inspects the page (45 000 strokes, under the 50 000 of a stepwise inspection, the texts last).
  await page.setViewportSize({ width: 1400, height: 1200 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
  });
  await page.goto('/tools/pdf-tools#document');
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(plainPdf('plain-large.pdf', strokes(45_000)));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 90_000 });
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  const inspected = () => page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const inspection = runtime?.pageInspections && [...runtime.pageInspections.values()][0];
    return (inspection?.objects || []).some((o: any) => String(o.text || '').startsWith('Underline me now'));
  });
  // The first click that selects the line (the mini toolbar appears), as soon as the page is on screen.
  await expect(page.locator('.oo-pdf-sheet').first().locator('.oo-pdf-page-surface')).toBeVisible({ timeout: 60_000 });
  const box = await surfaceBox(page);
  const s = scaleOf(box);
  const at = { x: box.x + 120 * s, y: box.y + (PAGE_H - 647) * s };
  // One click while the page is still read; the bar comes with the line (up to 90 s on a slow machine).
  const inspectingAtClick = !await inspected();
  await mouseClick(page, at, { wait: 0 });
  const markShown = await page.locator('.oo-pdf-press-pending').isVisible().catch(() => false);
  await expect.poll(() => barState(page), { timeout: 90_000 }).not.toBeNull();
  // Underline from the bar at once, as a user who opened the file and goes straight for it.
  const inspectingAtUnderline = !await inspected();
  const barAtUnderline = await barState(page);
  const selectionAtUnderline = (await editorState(page)).selection;
  const underlineDisabled = barAtUnderline?.disabled.includes('Underline') ?? null;
  const ok = await clickBar(page, 'Underline', { wait: 0 }).catch(() => false);
  // The user keeps the line selected until the page is read; then the underline should come on its own.
  const clickedAt = Date.now();
  await expect.poll(inspected, { timeout: 90_000 }).toBe(true);
  const inspectedAfterMs = Date.now() - clickedAt;
  await page.waitForTimeout(1000);
  await settle(page);
  await page.waitForTimeout(2000);
  await settle(page);
  await deselect(page);
  const image = await rendered(page, '1-after');
  const objects = await nativeObjects(page);
  const line = objects.find(o => norm(o.text).startsWith('Underline me now'));
  const bounds = line?.bounds || { left: 72, right: 72 + 170, bottom: 640 - 1, top: 640 + 15 };
  const waits = await page.evaluate(() => (window as any).__fernworkTextWaits || []);
  const follow = await page.evaluate(() => ((window as any).__fernworkStyleTrace || []).filter((t: any) => /^row-follow/.test(t.step)));
  const result = { inspectingAtClick, markShown, inspectingAtUnderline, bar: barAtUnderline && { size: barAtUnderline.size,
    swatch: barAtUnderline.swatch }, selectionAtUnderline, underlineDisabled, inspectedAfterMs, waits, follow, control: ok, coverage: underlineCoverage(image, { ...bounds, bottom: 640 }),
    ink: inkColour(image, { ...bounds, bottom: 640 }), pdf: await truth(page, 'Underline me now'), toasts: toasts.toasts };
  await snap(page, '2-end');
  note('early underline', result);
  // Any toast is a hint here: the info "Reading this page; the change follows in a moment." is the Underline waiting.
  const hints = toasts.toasts;
  const nativeLine = (selection: unknown) => JSON.stringify(selection ?? null).includes(':txt:native:');
  const waited = waits.filter((w: any) => w.at === 'wait' || w.at === 'missing');
  const wrong = [
    inspectingAtClick ? '' : 'the inspection was already done at the click (the test proves nothing)',
    inspectingAtClick && !markShown ? 'no mark while the click waited for the line' : '',
    inspectingAtUnderline && !nativeLine(selectionAtUnderline)
      ? `the bar came before the line list on no PDFium line (${JSON.stringify(selectionAtUnderline)})` : '',
    barAtUnderline && barAtUnderline.swatch.slice(0, 7) === '#000000' && sameSize(barAtUnderline.size, [20]) ? ''
      : `the bar is not the inspected line's (size ${barAtUnderline?.size}, colour ${barAtUnderline?.swatch})`,
    waited.length ? `the Underline waited for the page (${waited.map((w: any) => w.at).join(', ')})` : '',
    follow.length ? `bound by text search: ${follow.map((t: any) => t.step).join(', ')}` : '',
    ok ? '' : 'no Underline in the bar',
    underlineDisabled ? 'Underline was disabled while the page was being read' : '',
    result.coverage >= 0.8 ? '' : `not underlined (${result.coverage} of the width dark below the line)`,
    result.ink.n && Math.max(...result.ink.rgb) <= 60 ? '' : `ink ${JSON.stringify(result.ink)} is not black`,
    hints.length ? `hints: ${hints.map(t => `${t.type}: ${t.text}`).join(' | ')}` : '',
  ].filter(Boolean);
  expect(wrong, 'the click waits for the line, the underline is black').toEqual([]);
});

/** The page's click surfaces over most of a page box (PDF points), as their distinct text source ids. */
async function textSurfaces(page: Page, b: { left: number; right: number; bottom: number; top: number }) {
  const box = await surfaceBox(page);
  const s = scaleOf(box);
  const area = { left: box.x + b.left * s, right: box.x + b.right * s, top: box.y + (PAGE_H - b.top) * s, bottom: box.y + (PAGE_H - b.bottom) * s };
  return page.evaluate(a => [...document.querySelectorAll('.oo-pdf-sheet [data-source-id]')].filter(node => {
    const r = node.getBoundingClientRect();
    const w = Math.min(r.right, a.right) - Math.max(r.left, a.left);
    const h = Math.min(r.bottom, a.bottom) - Math.max(r.top, a.top);
    return w > 0 && h > 0 && w * h > 0.5 * (a.right - a.left) * (a.bottom - a.top);
  }).map(node => node.getAttribute('data-source-id') || ''), area).then(ids => [...new Set(ids)].filter(id => id.includes(':txt:')));
}

/** The Layers entries whose row names `start`, as their layer keys. */
async function layerKeys(page: Page, start: string) {
  const layers = await openLayers(page, 'Layers');
  const keys = await layers.locator('.oo-pdf-layer-item').evaluateAll((items, text) => items
    .filter(item => (item.querySelector('.oo-pdf-layer-row')?.textContent || '').replace(/\s+/g, ' ').includes(text as string))
    .map(item => item.getAttribute('data-layer-key') || ''), start);
  await openLayers(page, 'Properties');
  return keys;
}

test('Underline on text beyond the loaded part of a dense page: the line stays one object', async ({ page }) => {
  // Over 50 000 objects PDFium's inspection loads the page stepwise; the texts come last in the content, beyond the
  // first part. With the PDFium text source the page's text objects come from their own request (text-only), so
  // Underline runs; the line becomes a Fernwork frame and stays one object: clickable, one hit area and one Layers
  // entry under its key, draggable, styled again, and Undo gives back the original. (U1d2: the PDF.js source, whose
  // action ended with a one-line hint here, is gone.)
  test.setTimeout(420_000);
  const toasts = await recordToasts(page);
  await page.setViewportSize({ width: 1400, height: 1200 });
  await page.addInitScript(() => {
    (window as any).__fernworkPdfDebug = true;
    try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
  });
  await page.goto('/tools/pdf-tools#document');
  await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(plainPdf('plain-dense.pdf', strokes(60_000)));
  await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
  const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
  if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
  await expect(edit).toHaveAttribute('aria-pressed', 'true');
  // The first part of the page's inspection is published and says the page is not complete.
  const batch = () => page.evaluate(() => {
    const runtime = (window as any).__fernworkPdfDebugRuntime;
    const inspection = runtime?.pageInspections && [...runtime.pageInspections.values()][0];
    if (!inspection) return null;
    return { complete: inspection.inspectionBatch?.complete ?? null, objects: (inspection.objects || []).length,
      hasText: (inspection.objects || []).some((o: any) => String(o.text || '').startsWith('Underline me now')) };
  });
  await expect.poll(async () => (await batch())?.complete, { timeout: 120_000 }).toBe(false);
  const before = await batch();
  await settle(page);
  const pdfBefore = await truth(page, 'Underline me now');
  const box = await surfaceBox(page);
  const s = scaleOf(box);
  const at = { x: box.x + 120 * s, y: box.y + (PAGE_H - 647) * s };
  const lineBox = { left: 72, right: 72 + 160, bottom: 640, top: 655 };
  for (let attempt = 0; attempt < 20 && !await barState(page); attempt += 1) await mouseClick(page, at, { wait: 400 });
  const keysBefore = await textSurfaces(page, lineBox);
  const toastsBeforeUnderline = toasts.toasts.map(t => `${t.type}: ${t.text}`);
  const clickedAt = Date.now();
  const ok = await clickBar(page, 'Underline', { wait: 0 }).catch(() => false);
  const errors = () => toasts.toasts.filter(t => (t.type === 'error' || t.type === 'warning') && t.at >= clickedAt - 50)
    .map(t => t.text);
  const coverageNow = async (name: string, b = lineBox) => underlineCoverage(await rendered(page, name), b);
  await expect.poll(async () => { await settle(page); return coverageNow('1-underlined'); }, { timeout: 60_000 })
    .toBeGreaterThanOrEqual(0.8).catch(() => {});
  const pdfUnderlined = await truth(page, 'Underline me now');
  await deselect(page);
  await settle(page);
  // Clickable again: one hit area and one Layers entry under the line's key.
  await mouseClick(page, at, { wait: 900 });
  const barAgain = await barState(page);
  const keysAfter = await textSurfaces(page, lineBox);
  const layers = await layerKeys(page, 'Underline me now');
  // Draggable: 60 pt to the right, the underline goes with it (grabbed as a user grabs a line: not selected, so the
  // mini toolbar above a selected line is not in the way).
  const dx = 60;
  await deselect(page);
  await mouseDrag(page, at, { x: at.x + dx * s, y: at.y }, { wait: 600 });
  await settle(page);
  const pdfMoved = await truth(page, 'Underline me now');
  const movedBox = { ...lineBox, left: lineBox.left + dx, right: lineBox.right + dx };
  const coverageMoved = await coverageNow('2-moved', movedBox);
  const keysMoved = await textSurfaces(page, movedBox);
  // Styled again: Bold from the bar.
  await deselect(page);
  const atMoved = { x: at.x + dx * s, y: at.y };
  for (let attempt = 0; attempt < 10 && !await barState(page); attempt += 1) await mouseClick(page, atMoved, { wait: 600 });
  const boldOk = await clickBar(page, 'Bold', { wait: 0 }).catch(() => false);
  await expect.poll(async () => (await truth(page, 'Underline me now')).bold, { timeout: 60_000 }).toEqual([true]).catch(() => {});
  const pdfBold = await truth(page, 'Underline me now');
  await deselect(page);
  // Undo three times: Bold, the move, Underline; the original is back.
  for (let step = 0; step < 3; step += 1) {
    await page.keyboard.press('Control+z');
    await page.waitForTimeout(1200);
    await settle(page);
  }
  await expect.poll(async () => JSON.stringify(await truth(page, 'Underline me now')), { timeout: 60_000 })
    .toBe(JSON.stringify(pdfBefore)).catch(() => {});
  const pdfUndone = await truth(page, 'Underline me now');
  const coverageUndone = await coverageNow('3-undone');
  const keysUndone = await textSurfaces(page, lineBox);
  await snap(page, '4-end');
  const result = { before, keysBefore, control: ok, pdfUnderlined, bar: barAgain, keysAfter, layers, pdfMoved, coverageMoved, keysMoved,
    boldOk, pdfBold, pdfUndone, coverageUndone, keysUndone, errors: errors(), toastsBeforeUnderline };
  note('dense page, PDFium text source', result);
  const status = await page.locator('.oo-pdf-viewport').getAttribute('data-pdf-session-status');
  const wrong = [
    before?.hasText ? 'the text is in the loaded part (the test proves nothing)' : '',
    ok ? '' : 'no Underline in the bar',
    keysBefore.length === 1 && /:txt:native:/.test(keysBefore[0]) ? '' : `before: not one native hit area ${JSON.stringify(keysBefore)}`,
    errors().length ? `error hints: ${JSON.stringify(errors())}` : '',
    barAgain?.pressed.Underline ? '' : `the line is not selected again with Underline pressed: ${JSON.stringify(barAgain)}`,
    JSON.stringify(keysAfter) === JSON.stringify(keysBefore) ? '' : `hit areas after Underline ${JSON.stringify(keysAfter)} (before ${JSON.stringify(keysBefore)})`,
    layers.length === 1 && keysBefore[0] && layers[0].includes(keysBefore[0]) ? '' : `Layers entries ${JSON.stringify(layers)} (key ${keysBefore[0]})`,
    pdfMoved.left != null && pdfBefore.left != null && Math.abs(pdfMoved.left - pdfBefore.left - dx) < 6
      ? '' : `the line did not move by ${dx} pt in the PDF (${pdfBefore.left} -> ${pdfMoved.left})`,
    coverageMoved >= 0.8 ? '' : `the underlined line did not move along (${coverageMoved})`,
    JSON.stringify(keysMoved) === JSON.stringify(keysBefore) ? '' : `hit areas after the move ${JSON.stringify(keysMoved)}`,
    boldOk && JSON.stringify(pdfBold.bold) === '[true]' ? '' : `Bold did not apply: ${JSON.stringify(pdfBold)}`,
    JSON.stringify(pdfUndone) === JSON.stringify(pdfBefore) ? '' : `Undo: ${JSON.stringify(pdfBefore)} -> ${JSON.stringify(pdfUndone)}`,
    coverageUndone < 0.5 ? '' : `the underline is still there after Undo (${coverageUndone})`,
    JSON.stringify(keysUndone) === JSON.stringify(keysBefore) ? '' : `hit areas after Undo ${JSON.stringify(keysUndone)}`,
    status === 'open' ? '' : `session ${status}`,
  ].filter(Boolean);
  expect(wrong, 'the underlined line stays one object: clickable, draggable, styled, undone').toEqual([]);
});

/** Every text line of page 1 in the saved bytes (MuPDF stext): its text, first glyph's x and baseline y, fonts. */
async function pdfLines(page: Page) {
  const b64 = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const bytes = new Uint8Array((await engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`lines-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = stextXml(file);
  return xml.split('<line').slice(1).map(line => {
    const body = line.split('</line>')[0];
    const text = norm([...body.matchAll(/<char c="([^"]*)"/g)].map(m => m[1]).join(''));
    const first = body.match(/<char [^>]*\bx="([-0-9.]+)" y="([-0-9.]+)"/);
    const fonts = [...new Set([...body.matchAll(/<font name="([^"]*)" size="([^"]*)"/g)].map(m => `${m[1]} ${m[2]}`))];
    return { text, x: first ? Math.round(Number(first[1]) * 10) / 10 : null, y: first ? Math.round(Number(first[2]) * 10) / 10 : null, fonts };
  }).filter(l => l.text);
}

const inspectorOpen = (page: Page) => page.locator('.oo-pdf-inspector').isVisible();

for (const size of ['dense', 'small'] as const) {
  test(`a selected underlined line drags on a ${size} page, with Properties closed and open`, async ({ page }) => {
    // Review ein-2 G1: on a page over 50 000 objects (stepwise inspection, the line from the text-only request) the
    // underlined line became a Fernwork frame and, still selected, did not move when dragged. The same sequence on a
    // small page (full inspection) is the control. Grab point measured right before each drag (the Properties panel
    // changes the layout); after each drag the line has moved in the PDF and in the picture, nothing else changed.
    test.setTimeout(420_000);
    const toasts = await recordToasts(page);
    await page.setViewportSize({ width: 1400, height: 1200 });
    await page.addInitScript(() => {
      (window as any).__fernworkPdfDebug = true;
      try { localStorage.setItem('oo-cookie-dismissed-v1', '1'); } catch {}
    });
    await page.goto('/tools/pdf-tools#document');
    await page.waitForFunction(() => !!document.querySelector('.oo-pdf-shell'));
    const file = size === 'dense' ? plainPdf('frame-drag-dense.pdf', strokes(60_000)) : plainPdf('frame-drag-small.pdf');
    await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 120_000 });
    const edit = page.getByRole('button', { name: 'Edit PDF', exact: true });
    if (await edit.getAttribute('aria-pressed') !== 'true') await edit.click();
    await expect(edit).toHaveAttribute('aria-pressed', 'true');
    const complete = () => page.evaluate(() => {
      const runtime = (window as any).__fernworkPdfDebugRuntime;
      const inspection = runtime?.pageInspections && [...runtime.pageInspections.values()][0];
      return inspection ? inspection.inspectionBatch?.complete ?? true : null;
    });
    if (size === 'dense') await expect.poll(complete, { timeout: 120_000 }).toBe(false);
    else await expect.poll(complete, { timeout: 60_000 }).not.toBeNull();
    await settle(page);
    const target = 'Underline me now';
    const grab = async (dx = 0, dy = 0) => {
      const box = await surfaceBox(page);
      const s = scaleOf(box);
      return { at: { x: box.x + (120 + dx) * s, y: box.y + (PAGE_H - 647 + dy) * s }, s, box };
    };
    const lineBox = { left: 72, right: 72 + 160, bottom: 640, top: 655 };
    let g = await grab();
    for (let attempt = 0; attempt < 20 && !await barState(page); attempt += 1) await mouseClick(page, g.at, { wait: 400 });
    const keysBefore = await textSurfaces(page, lineBox);
    const linesBefore = await pdfLines(page);
    const ok = await clickBar(page, 'Underline', { wait: 0 }).catch(() => false);
    await expect.poll(async () => { await settle(page); return underlineCoverage(await rendered(page, `${size}-1-underlined`), lineBox); },
      { timeout: 60_000 }).toBeGreaterThanOrEqual(0.8).catch(() => {});
    const coverageUnderlined = underlineCoverage(await rendered(page, `${size}-1-underlined`), lineBox);
    const linesUnderlined = await pdfLines(page);
    const others = (lines: Awaited<ReturnType<typeof pdfLines>>) => JSON.stringify(lines.filter(l => !l.text.startsWith(target)));
    const mine = (lines: Awaited<ReturnType<typeof pdfLines>>) => lines.find(l => l.text.startsWith(target));
    const steps: any[] = [];
    let offset = 0;
    // Drag 1: still selected, Properties closed; drag 2: still selected, Properties open (grab point measured again).
    for (const panel of ['closed', 'open'] as const) {
      // Select the line (a click on it), then bring the panel to the state of this step; `rendered` presses Escape,
      // so no picture is taken between selecting and dragging.
      const trigger = page.locator('[data-pdf-layers-trigger="true"]:visible').first();
      g = await grab(offset);
      for (let attempt = 0; attempt < 10 && !await barState(page); attempt += 1) { await mouseClick(page, g.at, { wait: 600 }); g = await grab(offset); }
      if (panel === 'closed' && await inspectorOpen(page)) await trigger.click();
      if (panel === 'open') await openLayers(page, 'Properties');
      await page.waitForTimeout(800);
      await page.mouse.move(60, 600, { steps: 2 });
      await page.waitForTimeout(300);
      // Selected: the mini toolbar (Properties closed) or the active row of the open Properties panel.
      const bar = await barState(page);
      const activeRow = await page.locator('.oo-pdf-inspector .oo-pdf-layer-item.is-active').filter({ hasText: target }).count();
      g = await grab(offset);
      const beforeDrag = await pdfLines(page);
      const shot = async () => page.screenshot({ clip: (await surfaceBox(page)) });
      const imageBefore = await shot();
      const selectedBefore = await textSurfaces(page, { ...lineBox, left: lineBox.left + offset, right: lineBox.right + offset });
      const dx = 50;
      await mouseDrag(page, g.at, { x: g.at.x + dx * g.s, y: g.at.y }, { wait: 600 });
      await settle(page);
      await page.waitForTimeout(400);
      const afterDrag = await pdfLines(page);
      const movedBox = { ...lineBox, left: lineBox.left + offset + dx, right: lineBox.right + offset + dx };
      const imageAfterRaw = await shot();
      const panelAtDrag = await inspectorOpen(page);
      const imageAfter = await rendered(page, `${size}-3-${panel}-moved`);
      const step = {
        panel, inspectorOpen: panelAtDrag, selectedBar: Boolean(bar), activeRow, barRect: bar?.rect, grab: g.at,
        surfaceX: Math.round(g.box.x), hitKeys: selectedBefore,
        before: mine(beforeDrag), after: mine(afterDrag), othersSame: others(beforeDrag) === others(afterDrag),
        coverageMoved: underlineCoverage(imageAfter, movedBox),
        imageSame: Buffer.compare(imageBefore, imageAfterRaw) === 0,
      };
      steps.push(step);
      offset += dx;
    }
    await snap(page, `${size}-4-end`);
    const errors = toasts.toasts.filter(t => t.type === 'error' || t.type === 'warning').map(t => t.text);
    note(`selected frame drag, ${size} page`, { keysBefore, ok, coverageUnderlined, underlined: mine(linesUnderlined), steps, errors });
    const wrong = [
      ok ? '' : 'no Underline in the bar',
      coverageUnderlined >= 0.8 ? '' : `not underlined (${coverageUnderlined})`,
      others(linesBefore) === others(linesUnderlined) ? '' : 'Underline changed another line',
      ...steps.flatMap(st => [
        (st.panel === 'closed' ? st.selectedBar : st.activeRow === 1) ? '' : `${st.panel}: the line was not selected before the drag`,
        st.inspectorOpen === (st.panel === 'open') ? '' : `${st.panel}: Properties ${st.inspectorOpen ? 'open' : 'closed'}`,
        st.before && st.after && st.before.x != null && st.after.x != null && Math.abs(st.after.x - st.before.x - 50) < 4
          && Math.abs((st.after.y ?? 0) - (st.before.y ?? 0)) < 2
          ? '' : `${st.panel}: the line did not move by 50 pt in the PDF (${JSON.stringify(st.before)} -> ${JSON.stringify(st.after)})`,
        st.coverageMoved >= 0.8 ? '' : `${st.panel}: the underline did not move along (${st.coverageMoved})`,
        st.imageSame ? `${st.panel}: the picture did not change` : '',
        st.othersSame ? '' : `${st.panel}: another line changed`,
      ]),
      errors.length ? `hints: ${JSON.stringify(errors)}` : '',
    ].filter(Boolean);
    expect(wrong, 'the selected underlined line drags, with Properties closed and open; nothing else changes').toEqual([]);
  });
}

test('bar and Properties show what the PDF holds after every step of a sequence', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const start = 'Rückfrage an die Statik';
  const other = 'Stand der Arbeiten';
  const rows: any[] = [];
  const check = async (step: string) => {
    await page.waitForTimeout(500);
    const bar = await barState(page);
    const props = await propertiesState(page);
    const pdf = await truth(page, start);
    const row = { step, pdf, bar: bar && { pressed: bar.pressed, size: bar.size, swatch: bar.swatch }, props };
    rows.push(row);
    return row;
  };
  const select = async () => {
    const o = find(await nativeObjects(page), start);
    await mouseClick(page, await pointOn(page, o, 0.5), { wait: 900 });
    await settle(page);
  };
  await select();
  await check('select');
  const o = find(await nativeObjects(page), start);
  const s = scaleOf(await surfaceBox(page));
  const a = await pointOn(page, o, 0.5);
  await mouseDrag(page, a, { x: a.x + 40 * s, y: a.y + 24 * s }, { wait: 300 });
  await settle(page);
  await check('move');
  await clickBar(page, 'Bold', { wait: 1500 });
  await settle(page);
  await check('bold');
  for (const n of [1, 2]) {
    const input = page.locator('.oo-pdf-mini-toolbar').filter({ visible: true }).first().locator('input[aria-label="Size"], input[aria-label="Rich text size"]').first();
    const current = Number(await input.inputValue().catch(() => '0')) || 0;
    await input.click();
    await input.fill(String((current || 11) + 2));
    await input.press('Enter');
    await page.waitForTimeout(1500);
    await settle(page);
    await check(`size ${n}`);
  }
  await page.keyboard.press('Escape');
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(1500);
  await settle(page);
  await select();
  await check('undo');
  const heading = find(await nativeObjects(page), other);
  await mouseClick(page, await pointOn(page, heading, 0.5), { wait: 900 });
  await settle(page);
  await select();
  await check('back');
  await snap(page, '1-end');
  writeJson('sequence.json', rows);
  const wrong = rows.flatMap(r => {
    const out: string[] = [];
    const pdfBold = r.pdf.bold.length === 1 ? r.pdf.bold[0] : null;
    for (const [where, v] of [['bar', r.bar && { bold: r.bar.pressed.Bold, size: r.bar.size, colour: r.bar.swatch }], ['properties', r.props]] as const) {
      if (!v) { out.push(`${r.step}: no ${where}`); continue; }
      if (pdfBold !== null && v.bold !== pdfBold) out.push(`${r.step}: ${where} Bold ${v.bold}, PDF ${pdfBold}`);
      if (!sameSize(v.size, r.pdf.fontSize)) out.push(`${r.step}: ${where} size ${v.size}, PDF ${r.pdf.fontSize.join('/')}`);
      if (!sameColour(v.colour, r.pdf.fill)) out.push(`${r.step}: ${where} colour ${v.colour}, PDF ${r.pdf.fill.join('/')}`);
    }
    if (r.props && !fontAgrees(r.props.font, r.pdf.fontName)) out.push(`${r.step}: properties font ${r.props.font}, PDF ${r.pdf.fontName.join('/')}`);
    return out;
  });
  note('sequence', rows.map(r => `${r.step}: pdf ${JSON.stringify(r.pdf)} bar ${JSON.stringify(r.bar)} props ${JSON.stringify(r.props)}`));
  expect(wrong, 'bar and Properties agree with the PDF').toEqual([]);
});
