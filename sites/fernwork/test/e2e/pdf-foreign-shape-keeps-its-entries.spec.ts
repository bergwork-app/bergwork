import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFNumber, PDFRef, PDFStream, PDFString } from 'pdf-lib';
import { clickAndDownload, openLayers, openPdfTools, openPropertySection, selectAllObjects, uploadPdf } from './util';
import { waitIdle } from './support/editor';
// What another program wrote into its shapes is still in the saved file, and in the picture there, after a move, a new
// shape, a new colour. Until 2026-12-23 a new corner lost line style, opacity, fill and ends, and a new end of a
// dimension line replaced heights at their own scale by lengths.
test.describe.configure({ mode: 'parallel' });
const S = (value: string) => PDFString.of(value);
const RED = [0.9, 0.1, 0.1], GREEN = [0.6, 0.9, 0.6];
const COMMON = { C: RED, CA: 0.5, ca: 0.5, BM: 'Multiply', T: S('Fremd'), Subj: S('Betreff'), Contents: S('Notiz'), RC: S('<body><p>Notiz</p></body>'),
  CreationDate: S("D:20200101000000Z"), Lang: S('de'), FremdX: S('eigen'), Border: [7, 7, 3, [6, 3]], BS: { W: 3, S: 'D', D: [6, 3] } };
const LINE = [46, 176, 134, 234];
const format = (C: number) => [{ U: S('m'), C, D: 100 }];
const MEASURE = { Type: 'Measure', Subtype: 'RL', R: S('1 cm = 1 m'), X: [{ U: S('m'), C: 0.0353, D: 100 }], D: [{ U: S('m'), C: 1, D: 100 }], A: [{ U: S('qm'), C: 1, D: 100 }] };
const SECTION = { Type: 'Measure', Subtype: 'RL', R: S('H 1:1000 V 1:100'), X: format(0.35278), Y: format(0.035278), D: format(1), A: [{ U: S('qm'), C: 1, D: 100 }] };
// `reshaped`: PDFium draws it anew from its entries, its picture is taken along, Fernwork writes a new number, or no.
type Reshaped = 'drawn anew' | 'taken along' | 'measured anew' | 'refused' | 'none';
const KINDS: Record<string, { subtype: string; extra: Record<string, unknown>; grab: [number, number]; reshaped: Reshaped; colour?: 'written' | 'refused' }> = {
  rectangle: { subtype: 'Square', extra: { IC: GREEN, RD: [8, 8, 8, 8], BE: { S: 'C', I: 1 } }, grab: [90, 95], reshaped: 'drawn anew', colour: 'written' },
  ellipse: { subtype: 'Circle', extra: { IC: GREEN, RD: [8, 8, 8, 8], BE: { S: 'C', I: 1 } }, grab: [90, 95], reshaped: 'drawn anew', colour: 'written' },
  'line with a caption': { subtype: 'Line', extra: { L: LINE, LE: ['Diamond', 'Butt'], IC: GREEN, Cap: true, CP: 'Top', CO: [3, 5], LL: 12, LLE: 4, LLO: 2 }, grab: [90, 95], reshaped: 'taken along', colour: 'refused' },
  'dimension line': { subtype: 'Line', extra: { L: LINE, LE: ['OpenArrow', 'OpenArrow'], IT: 'LineDimension', Measure: MEASURE, Cap: true, CP: 'Inline', LL: 12, LLE: 4, LLO: 2 }, grab: [97, 105], reshaped: 'measured anew' },
  // Only its line slides aside (found 2026-12-23): the measured points and so the number stay, and with them its own words.
  'dimension line that says its number': { subtype: 'Line', extra: { L: LINE, LE: ['OpenArrow', 'OpenArrow'], IT: 'LineDimension', Measure: MEASURE, Cap: true, CP: 'Inline', LL: 12, LLE: 4, LLO: 2,
    Contents: S('3,73 m gemessen'), RC: S('<body><p>3,73 m gemessen</p></body>') }, grab: [97, 105], reshaped: 'none' },
  'height in a section': { subtype: 'Line', extra: { L: LINE, LE: ['OpenArrow', 'OpenArrow'], IT: 'LineDimension', Measure: SECTION, LL: 12 }, grab: [97, 105], reshaped: 'refused' },
  freehand: { subtype: 'Ink', extra: { InkList: [[46, 176, 90, 205, 134, 234], [50, 230, 90, 215]] }, grab: [90, 95], reshaped: 'drawn anew', colour: 'written' },
  'cloud polygon': { subtype: 'Polygon', extra: { Vertices: [46, 176, 134, 176, 90, 234], IC: GREEN, IT: 'PolygonCloud', BE: { S: 'C', I: 2 } }, grab: [60, 124], reshaped: 'drawn anew' },
  polyline: { subtype: 'PolyLine', extra: { Vertices: [46, 176, 90, 205, 134, 234], LE: ['Square', 'RClosedArrow'], IC: GREEN }, grab: [57, 117], reshaped: 'drawn anew' },
  'text box': { subtype: 'FreeText', extra: { DA: S('/Helv 12 Tf 0.9 0.1 0.1 rg'), DS: S('font: 12pt Helvetica'), Q: 1, RD: [3, 3, 3, 3], BE: { S: 'C', I: 1 } }, grab: [90, 95], reshaped: 'none' },
  stamp: { subtype: 'Stamp', extra: { Name: 'Approved', IT: 'StampImage' }, grab: [90, 95], reshaped: 'none' },
};
function plain(document: PDFDocument, value: any, depth = 0): any {
  const at = value instanceof PDFRef ? document.context.lookup(value) : value;
  if (depth > 12) return '…';
  if (at instanceof PDFStream) return 'stream';
  if (at instanceof PDFArray) return at.asArray().map(entry => plain(document, entry, depth + 1));
  if (at instanceof PDFDict) return Object.fromEntries(at.entries().filter(([key]) => !['/P', '/Parent'].includes(String(key))).map(([key, entry]) => [String(key), plain(document, entry, depth + 1)]));
  if (at instanceof PDFNumber) return Math.round(at.asNumber() * 100) / 100;
  return String(at);
}
async function entries(bytes: Uint8Array) {
  const document = await PDFDocument.load(bytes, { updateMetadata: false });
  const annots = document.getPage(0).node.lookup(PDFName.of('Annots'), PDFArray);
  const list = annots.asArray().map((_, index) => annots.lookup(index, PDFDict)).filter(dict => String(dict.get(PDFName.of('Subtype'))) !== '/Popup');
  const dict = list[0], found = plain(document, dict);
  delete found['/AP'];
  const N = (dict.lookup(PDFName.of('AP')) as PDFDict | undefined)?.lookup(PDFName.of('N'));
  // A picture that was taken along lies in forms of its own: what all of them say.
  const looks: any[] = [];
  const collect = (form: unknown, depth = 0) => {
    if (!(form instanceof PDFStream) || depth > 6) return;
    looks.push(plain(document, form.dict));
    const inner = (form.dict.lookup(PDFName.of('Resources')) as PDFDict | undefined)?.lookup(PDFName.of('XObject'));
    if (inner instanceof PDFDict) inner.keys().forEach(key => collect(inner.lookup(key), depth + 1));
  };
  collect(N);
  return { count: list.length, entries: found, look: looks };
}
const PLACE = ['/Rect', '/L', '/Vertices', '/InkList', '/M'];
// Fernwork's own notes on the tips, and the fold of a cloud around its new corners.
const OURS = ['/FWArrowTip', '/FWArrowTipStart', '/FWArrowTipEnd', '/RD'];
// What a dimension line's new place changes. Not its scale, nor its text: here a note, and no number.
const DIMENSION = ['/CP', '/FWDimension', '/LL', '/LLE', '/LLO', '/Cap', '/BS'];
const sorted = (value: any): any => (Array.isArray(value) ? value.map(sorted) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, sorted(value[key])])) : value);
const changedKeys = (before: any, after: any) => [...new Set([...Object.keys(before), ...Object.keys(after)])]
  .filter(key => JSON.stringify(sorted(before[key])) !== JSON.stringify(sorted(after[key])));

for (const [kind, { subtype, extra, grab, reshaped, colour }] of Object.entries(KINDS)) for (const change of ['moved', 'reshaped', 'in a new colour']) {
  if ((change === 'reshaped' && reshaped === 'none') || (change === 'in a new colour' && !colour)) continue;
  test(`another program's ${kind}, ${change}: what it says stays in the saved file`, async ({ page }, info) => {
    const document = await PDFDocument.create(), sheet = document.addPage([420, 300]), { context } = document;
    const state = context.register(context.obj({ Type: 'ExtGState', CA: 0.5, ca: 0.5, BM: 'Multiply' }));
    const look = context.register(context.flateStream('q /G gs 0.9 0.1 0.1 RG 0.6 0.9 0.6 rg 3 w [6 3] 0 d 20 15 60 40 re B 6 6 m 94 64 l S Q', { Type: 'XObject', Subtype: 'Form', FormType: 1, BBox: [0, 0, 100, 70], Resources: { ExtGState: { G: state } } }));
    sheet.node.set(PDFName.of('Annots'), context.obj([context.register(context.obj({ Type: 'Annot', Subtype: subtype, Rect: [40, 170, 140, 240], F: 4, NM: S('fremd-0'), AP: { N: look }, ...COMMON, ...extra } as any))]));
    const file = info.outputPath('vorher.pdf');
    writeFileSync(file, await document.save({ useObjectStreams: false }));
    await page.addInitScript(() => { localStorage.setItem('oo-pdf-snap', 'off'); Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined }); });
    await openPdfTools(page, 'document');
    await uploadPdf(page, file);
    await expect(page.locator('.oo-pdf-viewport')).toHaveAttribute('data-pdf-session-status', 'open', { timeout: 60_000 });
    await selectAllObjects(page);
    // Over the network the shapes of a file come a moment after it is open; a press before that takes nothing.
    await expect(page.locator('.oo-pdf-object, .oo-pdf-measure-item')).toHaveCount(1, { timeout: 30_000 });
    const surface = (await page.locator('.oo-pdf-page-surface').first().boundingBox())!, zoom = surface.width / 420;
    const start = { x: surface.x + grab[0] * zoom, y: surface.y + grab[1] * zoom };
    const drag = async (from: { x: number; y: number }, dx: number, dy: number) => {
      await page.mouse.move(from.x, from.y);
      await page.mouse.down();
      await page.mouse.move(from.x + dx, from.y + dy, { steps: 6 });
      await page.mouse.up();
    };
    if (change === 'moved') await drag(start, 100, 60);
    else {
      await page.mouse.click(start.x, start.y);
      if (change === 'reshaped') {
        const handle = page.locator('.oo-pdf-arrow-endpoint[aria-label="Move arrow end"], .oo-pdf-object.is-selected .oo-pdf-resize.se, .oo-pdf-measure-layer .oo-pdf-measure-handle:not(.is-add)').last();
        await expect(handle).toBeVisible();
        const box = (await handle.boundingBox())!;
        await page.waitForTimeout(600); // the press is no double click
        await drag({ x: box.x + box.width / 2, y: box.y + box.height / 2 }, 40, 30);
      } else {
        await openLayers(page, 'Properties');
        const details = page.locator('.oo-pdf-layer-item.is-selected, .oo-pdf-layer-item').first().locator('.oo-pdf-layer-details');
        await openPropertySection(details, 'Appearance');
        await details.getByLabel('Stroke', { exact: true }).fill('#0000ff');
      }
    }
    await waitIdle(page);
    const refused = (change === 'reshaped' && reshaped === 'refused') || (change === 'in a new colour' && colour === 'refused');
    if (refused) await expect(page.locator('.toast, .oo-pdf-operation-notice, [role="alert"]').filter({ hasText: /Nothing was changed|nothing was changed/u }).first()).toBeVisible();
    await page.screenshot({ path: info.outputPath('schirm.png') });
    if (refused) return; // nothing to save: the file is as it was
    const { path } = await clickAndDownload(page, () => page.getByRole('button', { name: 'Save PDF', exact: true }).click(), `fremd-${kind}-${change}`.replace(/ /gu, '-'));
    const saved = info.outputPath('nachher.pdf');
    writeFileSync(saved, readFileSync(path));
    execFileSync('pdftoppm', ['-r', '110', '-png', '-singlefile', saved, info.outputPath('nachher-poppler')]);
    const before = await entries(readFileSync(file)), after = await entries(readFileSync(saved));
    expect(after.count).toBe(1);
    if (change === 'in a new colour') expect(after.entries['/C'], 'the change is in the file').toEqual([0, 0, 1]);
    else expect(after.entries['/Rect'], 'the change is in the file').not.toEqual(before.entries['/Rect']);
    const measured = kind.startsWith('dimension line'); // moved, it slides beside its measured points, as in CAD
    const allowed = [...PLACE, ...(change === 'moved' ? [] : OURS), ...(measured ? DIMENSION : []), ...(change === 'in a new colour' ? ['/C'] : [])];
    expect(changedKeys(before.entries, after.entries).filter(key => !allowed.includes(key)), 'entries lost or changed').toEqual([]);
    if (measured) expect([after.entries['/BS']['/S'], after.entries['/BS']['/D'], after.entries['/LE'], after.entries['/CA']], 'its look').toEqual(['/D', [6, 3], ['/OpenArrow', '/OpenArrow'], 0.5]);
    else expect(JSON.stringify(after.look), 'the picture has its blend mode and opacity').toMatch(/"\/BM":"\/Multiply"/u);
  });
}
