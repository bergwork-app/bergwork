// Umbau U2a (docs/pdf/UMBAU-2026-11.md, "U2"): a style change changes only what was clicked. Colour, font and face of
// a line are never overwritten on the side: not by Italic or Bold on a bold or italic line, not by Underline, not by
// the opacity slider on an untouched coloured line. Shipped defaults, the Writer export test/fixtures/
// office-everyday.fodt (a bold #1f4e79 heading, an italic subtitle, two #1f5fbf lines), real mouse. The oracle is the
// PDFium object (colour, font name) and every other object of the page. See support/everyday.ts.
import { expect, test, type Page } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { shippedDefaults } from './support/editor';
import {
  changedOthers, clickProperties, deselect, find, inkIn, mouseClick, mouseDrag, nativeObjects, norm, note, openEveryday,
  openProperties, outFile, pointOn, rendered, scaleOf, settle, snap, surfaceBox, wholeFontNames, type NativeObject,
} from './support/everyday';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

/**
 * Font names of the line whose text starts with `start`, read from the PDF as PDFium would save it now
 * (`mutool draw -F stext` on the exported bytes): PDFium's page inspection carries no font name.
 */
async function faceOf(page: Page, start: string) {
  const b64 = await page.evaluate(async () => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const bytes = new Uint8Array((await engine.export()).bytes);
    let s = '';
    for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return btoa(s);
  });
  const file = outFile(`face-${Date.now()}.pdf`);
  writeFileSync(file, Buffer.from(b64, 'base64'));
  const xml = execFileSync('mutool', ['draw', '-q', '-F', 'stext', '-o', '-', file, '1'], { encoding: 'utf8' });
  const names = new Set<string>();
  const wholeName = wholeFontNames(file);
  for (const line of xml.split('<line').slice(1)) {
    const body = line.split('</line>')[0];
    const text = [...body.matchAll(/ c="([^"]*)"/g)].map(m => m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"')).join('');
    if (!norm(text).startsWith(start)) continue;
    for (const m of body.matchAll(/<font name="([^"]*)"/g)) names.add(wholeName(m[1]));
  }
  return { names: [...names] };
}
const isBold = (names: string[]) => names.some(n => /bold|black|heavy|semibold|[-,]?(w[6-9]00)/i.test(n));
const isItalic = (names: string[]) => names.some(n => /italic|oblique/i.test(n));

async function dragBy(page: Page, o: NativeObject, dx: number, dy: number) {
  const s = scaleOf(await surfaceBox(page));
  const a = await pointOn(page, o, 0.5);
  await mouseDrag(page, a, { x: a.x + dx * s, y: a.y - dy * s }, { wait: 300 });
  await settle(page);
  await deselect(page);
}

/** Selects the line and clicks a control of the Properties panel; true when the control is there. */
async function propertiesClick(page: Page, o: NativeObject, label: string) {
  await mouseClick(page, await pointOn(page, o, 0.5), { wait: 900 });
  const ok = await clickProperties(page, label);
  await page.waitForTimeout(1200);
  await settle(page);
  await deselect(page);
  return ok;
}

test('a bold blue heading keeps face and colour: drag, then Italic and Underline from Properties', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const start = 'Stand der Arbeiten';
  const heading = find(objects, start);
  const faceBefore = await faceOf(page, start);
  expect(heading.fill, 'the heading is #1f4e79').toBe('#1f4e79');
  expect(isBold(faceBefore.names), `the heading is bold (${JSON.stringify(faceBefore)})`).toBeTruthy();
  // To the right, into the free space beside it (down would land it on the table).
  await dragBy(page, heading, 80, 0);
  const states: any[] = [];
  for (const label of ['Italic', 'Underline']) {
    const now = find(await nativeObjects(page), start);
    const ok = await propertiesClick(page, now, label);
    const after = find(await nativeObjects(page), start);
    states.push({ step: label, control: ok, fill: after.fill, face: (await faceOf(page, start)).names });
  }
  await snap(page, '1-italic-underline');
  const after = await nativeObjects(page);
  note('bold heading', { faceBefore, states });
  const wrong = states.flatMap(s => [
    s.control ? '' : `${s.step}: no control in Properties`,
    s.fill !== '#1f4e79' ? `${s.step}: PDF colour ${s.fill}` : '',
    s.face.length && !isBold(s.face) ? `${s.step}: no longer bold (${s.face.join(', ')})` : '',
  ]).filter(Boolean);
  if (!isItalic(states[0].face)) wrong.push(`Italic: not italic (${states[0].face.join(', ')})`);
  expect(wrong, `face and colour stay\n${JSON.stringify(states)}`).toEqual([]);
  expect(changedOthers(objects, after, [heading]), 'every other object of the page is unchanged').toEqual([]);
});

test('an italic line keeps its face: drag, then Bold from Properties', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const start = 'Neubau Lagerhalle';
  const line = find(objects, start);
  const faceBefore = await faceOf(page, start);
  expect(isItalic(faceBefore.names), `the line is italic (${JSON.stringify(faceBefore)})`).toBeTruthy();
  await dragBy(page, line, 0, -30);
  const ok = await propertiesClick(page, find(await nativeObjects(page), start), 'Bold');
  const faceAfter = await faceOf(page, start);
  const after = await nativeObjects(page);
  const now = find(after, start);
  await snap(page, '1-bold');
  note('italic line', { faceBefore, faceAfter, fill: now.fill });
  const wrong = [
    ok ? '' : 'no Bold in Properties',
    isBold(faceAfter.names) ? '' : `not bold (${faceAfter.names.join(', ')})`,
    isItalic(faceAfter.names) ? '' : `no longer italic (${faceAfter.names.join(', ')})`,
    now.fill !== line.fill ? `PDF colour ${line.fill} → ${now.fill}` : '',
  ].filter(Boolean);
  expect(wrong, 'Bold keeps the italic face and the colour').toEqual([]);
  expect(changedOthers(objects, after, [line]), 'every other object of the page is unchanged').toEqual([]);
});

test('the opacity slider on an untouched blue line keeps it blue', async ({ page }) => {
  await openEveryday(page, 'office-everyday');
  const objects = await nativeObjects(page);
  const start = 'Rückfrage an die Statik';
  const blue = find(objects, start);
  expect(blue.fill).toBe('#1f5fbf');
  await mouseClick(page, await pointOn(page, blue, 0.5), { wait: 900 });
  const panel = await openProperties(page);
  const slider = await panel.locator('input[type="range"][aria-label="Opacity"]').filter({ visible: true }).first().boundingBox({ timeout: 5000 }).catch(() => null);
  expect(slider, 'Properties has an opacity slider').toBeTruthy();
  await mouseClick(page, { x: slider!.x + slider!.width * 0.6, y: slider!.y + slider!.height / 2 }, { wait: 1200 });
  await settle(page);
  await snap(page, '1-opacity');
  await deselect(page);
  const image = await rendered(page, '2-end');
  const after = await nativeObjects(page);
  const now = find(after, start);
  const ink = inkIn(image, now.bounds);
  note('opacity', { fill: now.fill, ink });
  const wrong = [
    now.fill !== '#1f5fbf' ? `PDF colour ${now.fill}` : '',
    ink.blue <= ink.grey ? `${ink.blue} blue, ${ink.grey} grey ink pixels` : '',
  ].filter(Boolean);
  expect(wrong, 'Blue stays blue').toEqual([]);
  expect(changedOthers(objects, after, [blue]), 'every other object of the page is unchanged').toEqual([]);
});
