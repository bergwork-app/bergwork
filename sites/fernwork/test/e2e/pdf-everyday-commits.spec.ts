// Umbau U4, "Diagnose Textverlust" (docs/pdf/UMBAU-2026-11.md, Abnahme A18, A19): several commits on one line –
// typing into a line that a style or the first typing turned into a frame, and a style after typing. Found by the U4a0
// measurement (18.11., TODO inbox): the second typing into an underlined line says "The text edit no longer matches its
// confirmed formatting", Underline then "Rich-text command text must equal its canonical plain-text projection", and
// later typing is not written while the character typed before is gone (silent text loss); Bold/Italic from the bar on a
// line already typed into does nothing, without a notice. Shipped defaults, the Writer export office-report, real mouse
// and keyboard. See support/everyday.ts.
import { expect, test, type Page } from '@playwright/test';
import { recordToasts, shippedDefaults, waitIdle } from './support/editor';
import {
  TAG, barControl, busyWithin, clickBar, deselect, faceOf, find, holdNextCommit, mouseClick, mouseDblclick, mouseDrag, nativeObjects, norm, note,
  openEveryday,
  pointOn,
} from './support/everyday';
import { openLayers } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(240_000);

const LINE = 'Projektleitung';
const HEADER = 'NORDLICHT PLANUNG GMBH';

/** Double click into the line, End, type, Escape, deselect; returns what the editor's field showed. */
async function typeInto(page: Page, start: string, text: string) {
  const o = find(await nativeObjects(page), start);
  await mouseDblclick(page, await pointOn(page, o, 0.5));
  await page.keyboard.press('End');
  await page.keyboard.type(text);
  const field = await page.evaluate(() => {
    const e = document.activeElement as any;
    return typeof e?.value === 'string' ? e.value : e?.isContentEditable ? e.textContent : null;
  });
  await page.keyboard.press('Escape');
  await page.waitForTimeout(800);
  await deselect(page);
  return String(field ?? '');
}

/** Select the line with a click and press a control of the mini toolbar; returns its aria-pressed afterwards. */
async function styleFromBar(page: Page, start: string, label: string) {
  const o = find(await nativeObjects(page), start);
  await mouseClick(page, await pointOn(page, o, 0.5), { wait: 900 });
  expect(await clickBar(page, label, { wait: 1500 }), `the bar has ${label}`).toBeTruthy();
  const pressed = await barControl(page, label).getAttribute('aria-pressed', { timeout: 1500 }).catch(() => null);
  await deselect(page);
  return pressed;
}

const lineText = async (page: Page, start: string) => norm(find(await nativeObjects(page), start).text);
/** The glyph box (bottom, top) of the line from PDFium's inspection (pt). */
async function glyphRows(page: Page, start: string) {
  return page.evaluate(async start => {
    const engine = (window as any).__fernworkPdfDebugRuntime?.engine;
    const result = await engine.inspectPage({ pageIndex: 0 });
    const o = result.objects.find((x: any) => String(x.text || '').replace(/\s+/g, ' ').trim().startsWith(start));
    const b = o?.paintedPageBounds || o?.pageBounds || o?.bounds;
    return b ? [+Number(b.bottom).toFixed(2), +Number(b.top).toFixed(2)] : null;
  }, start);
}
const errors = (recorder: Awaited<ReturnType<typeof recordToasts>>, from = 0) =>
  recorder.toasts.slice(from).filter(t => t.type === 'error').map(t => t.text.replace(/×$/u, ''));

test('A18 U, type, type again on a line: everything typed is in the PDF, no error notice, the line stays at its height', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = await lineText(page, LINE);
  await deselect(page);
  await styleFromBar(page, LINE, 'Underline');
  const afterU = await glyphRows(page, LINE);
  const fieldX = await typeInto(page, LINE, ' X');
  const textX = await lineText(page, LINE);
  const rowsX = await glyphRows(page, LINE);
  const fieldY = await typeInto(page, LINE, ' Y');
  const textY = await lineText(page, LINE);
  const rowsY = await glyphRows(page, LINE);
  const result = { original, afterU, fieldX, textX, rowsX, fieldY, textY, rowsY, errors: errors(recorder) };
  note('result', result);
  expect.soft(textX, 'the first typing is in the PDF').toBe(`${original} X`);
  expect.soft(textY, 'the second typing is in the PDF').toBe(`${original} X Y`);
  expect.soft(result.errors, 'no error notice').toEqual([]);
  // The line's glyphs stay where Underline left them (U4a3 holds the commits after the first at the frame's own place).
  for (const rows of [rowsX, rowsY]) {
    expect.soft(Math.abs(rows![0] - afterU![0]) <= 0.5 && Math.abs(rows![1] - afterU![1]) <= 0.5,
      `the glyphs stay at their height: ${JSON.stringify({ afterU, rows })}`).toBe(true);
  }
});

test('Text loss: U, type, type, U, type: no character typed is lost in the PDF and nothing fails without a notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = await lineText(page, LINE);
  await deselect(page);
  const steps: Record<string, unknown>[] = [];
  const step = async (label: string, act: () => Promise<unknown>) => {
    const from = recorder.toasts.length;
    const seen = await act();
    steps.push({ label, seen, text: await lineText(page, LINE), errors: errors(recorder, from) });
  };
  await step('U', () => styleFromBar(page, LINE, 'Underline'));
  await step('type X', () => typeInto(page, LINE, ' X'));
  await step('type Y', () => typeInto(page, LINE, ' Y'));
  await step('U', () => styleFromBar(page, LINE, 'Underline'));
  await step('type Z', () => typeInto(page, LINE, ' Z'));
  note('steps', steps);
  const last = steps.at(-1)!;
  // What the user typed: " X", " Y", " Z". The last typing repeats the notice of the second only as "×2" on the card
  // still shown (web-kit toast), so for the user it goes silently; the characters typed before it must still be there.
  expect.soft(String(last.text), 'the "Y" typed before is still in the PDF').toContain(' Y');
  expect.soft(String(last.text), 'everything typed is in the PDF').toBe(`${original} X Y Z`);
});

// Review K1 (19.11.): a resize of the frame writes no text command; the confirmed edit must not take a document then.
test('U, resize the frame at its corner, then type: the typing is in the PDF, no error notice', { tag: TAG }, async ({ page }) => {
  const recorder = await recordToasts(page);
  await openEveryday(page, 'office-report');
  const original = await lineText(page, LINE);
  await deselect(page);
  await styleFromBar(page, LINE, 'Underline');
  await mouseClick(page, await pointOn(page, find(await nativeObjects(page), LINE), 0.5), { wait: 900 });
  const handle = await page.locator('.oo-pdf-viewport .is-selected .oo-pdf-resize.se').first().boundingBox({ timeout: 3000 }).catch(() => null);
  expect(handle, 'the frame has its lower right handle').toBeTruthy();
  const from = { x: handle!.x + handle!.width / 2, y: handle!.y + handle!.height / 2 };
  await mouseDrag(page, from, { x: from.x + 60, y: from.y }, { steps: 15, wait: 900 });
  await deselect(page);
  const resized = await lineText(page, LINE);
  const field = await typeInto(page, LINE, ' X');
  const result = { original, resized, field, text: await lineText(page, LINE), errors: errors(recorder) };
  note('result', result);
  expect.soft(result.resized, 'the resize keeps the text').toBe(original);
  expect.soft(result.text, 'the typing after the resize is in the PDF').toBe(`${original} X`);
  expect.soft(result.errors, 'no error notice').toEqual([]);
});

for (const [name, start, before] of [
  ['the line', LINE, [] as string[]],
  ['the header (bold), underlined first', HEADER, ['Underline']],
] as const) {
  test(`A19 ${name}: typed into, then Bold and Italic from the bar: the style comes, the bar shows it, no notice`, { tag: TAG }, async ({ page }) => {
    const recorder = await recordToasts(page);
    await openEveryday(page, 'office-report');
    await deselect(page);
    for (const label of before) await styleFromBar(page, start, label);
    await typeInto(page, start, ' X');
    const typed = await lineText(page, start);
    const typedFaces = await faceOf(page, start);
    const isBold = (names: string[]) => names.length > 0 && names.every(n => /bold/i.test(n));
    const isItalic = (names: string[]) => names.length > 0 && names.every(n => /italic|oblique/i.test(n));
    // Bold toggles the weight the line has (the header is bold, Bold makes it regular).
    const wantBold = !isBold(typedFaces);
    const bold = await styleFromBar(page, start, 'Bold');
    const boldFaces = await faceOf(page, start);
    const italic = await styleFromBar(page, start, 'Italic');
    const italicFaces = await faceOf(page, start);
    const result = { typed, typedFaces, wantBold, bold, boldFaces, italic, italicFaces, text: await lineText(page, start), errors: errors(recorder) };
    note('result', result);
    expect.soft(typed.endsWith(' X'), `the typing is in the PDF: ${typed}`).toBe(true);
    expect.soft(isBold(boldFaces), `Bold toggled the weight (bold now: ${wantBold}): ${boldFaces}`).toBe(wantBold);
    expect.soft(bold, 'the bar shows Bold as the line is').toBe(String(wantBold));
    expect.soft({ italic: isItalic(italicFaces), bold: isBold(italicFaces) }, `Italic made the line italic, the weight stays: ${italicFaces}`)
      .toEqual({ italic: true, bold: wantBold });
    expect.soft(italic, 'the bar shows Italic pressed').toBe('true');
    expect.soft(result.text, 'the text stays as typed').toBe(typed);
    expect.soft(result.errors, 'no error notice').toEqual([]);
  });
}

// Umbau U2c5 (docs/pdf/UMBAU-2026-11.md, A21; session text loss, Fund A, 19.11.): after typing into a frame and Escape,
// while "Applying change" shows, the bar showed the values of the line before it was styled (0.3 to 4.2 s, e.g. B off,
// U off on a bold, underlined line), and a click on B then toggled from the wrong state. It reads the text object's
// newest state now. Sampled in the page every 30 ms from Escape until the page is idle again, in the mini toolbar
// (Properties closed) and in the selected row of the Properties panel. The commit of the typing is held 1.5 s in the
// worker (review U2c-b2 F4: on a fast machine the wrong values showed only 35–210 ms, between two samples).
type ShownValues = { bold: boolean | null; italic: boolean | null; underline: boolean | null; size: string; font: string };
async function startValueSampling(page: Page, where: 'bar' | 'properties') {
  await page.evaluate(where => {
    const w = window as any;
    const visible = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0; };
    const root = () => {
      if (where === 'bar') return [...document.querySelectorAll<HTMLElement>('.oo-pdf-mini-toolbar')].find(visible) || null;
      return [...document.querySelectorAll<HTMLElement>('.oo-pdf-inspector.is-tab-properties')].find(e => visible(e) && !e.closest('[inert]')) || null;
    };
    // In Properties, the panel's own controls (not a mini toolbar shown inside it).
    const own = (at: HTMLElement, e: Element) => visible(e) && (where === 'bar' || !e.closest('.oo-pdf-mini-toolbar') || at.matches('.oo-pdf-mini-toolbar'));
    const read = () => {
      const at = root();
      if (!at) return null;
      if (!w.__shownValueLabels) w.__shownValueLabels = [...new Set([...at.querySelectorAll('[aria-label]')].filter(e => own(at, e))
        .map(e => `${e.tagName.toLowerCase()}:${e.getAttribute('aria-label')}`))].slice(0, 80);
      const pressed = (name: string) => {
        const b = [...at.querySelectorAll(`[aria-label="${name}"]`)].find(e => own(at, e));
        return b ? b.getAttribute('aria-pressed') === 'true' || b.getAttribute('aria-checked') === 'true' : null;
      };
      const size = ([...at.querySelectorAll<HTMLInputElement>('input[aria-label="Size"], input[aria-label="Rich text size"], input[aria-label="Font size"]')]
        .find(e => own(at, e))?.value ?? '');
      // The frame's font picker is a combobox button (data-value = family, its label the face); a line has a <select>.
      const picker = [...at.querySelectorAll<HTMLElement>('[role="combobox"][aria-label="Font"], select[aria-label="Font"]')].find(e => own(at, e));
      const font = !picker ? '' : picker instanceof HTMLSelectElement
        ? `${picker.value}|${picker.selectedOptions[0]?.textContent?.trim() || ''}`
        : `${picker.getAttribute('data-value') || ''}|${(picker.textContent || '').trim()}`;
      return { bold: pressed('Bold'), italic: pressed('Italic'), underline: pressed('Underline'), size, font };
    };
    w.__shownValueSamples = [];
    w.__shownValueLabels = null;
    const started = performance.now();
    w.__shownValueTimer = setInterval(() => {
      const values = read();
      if (values) w.__shownValueSamples.push({ t: Math.round(performance.now() - started), ...values });
    }, 30);
  }, where);
}
const stopValueSampling = (page: Page) => page.evaluate(() => {
  const w = window as any;
  clearInterval(w.__shownValueTimer);
  return { samples: w.__shownValueSamples as (ShownValues & { t: number })[], labels: w.__shownValueLabels as string[] | null };
});

for (const where of ['bar', 'properties'] as const) {
  for (const [name, start, styles] of [
    ['a line made bold and underlined', LINE, ['Bold', 'Underline']],
    ['the header (bold), underlined', HEADER, ['Underline']],
  ] as const) {
    test(`A21 ${name}: typed into, Escape: the ${where === 'bar' ? 'bar' : 'Properties panel'} shows the text's values from Escape until the change is applied`, { tag: TAG }, async ({ page }) => {
      await openEveryday(page, 'office-report');
      await deselect(page);
      for (const label of styles) await styleFromBar(page, start, label);
      // Typed once: the line is a frame now, its look is in its rich-text document.
      await typeInto(page, start, ' X');
      const o = find(await nativeObjects(page), start);
      if (where === 'properties') {
        // Selected first: the panel then shows the text; the Properties tab chosen explicitly (it can open on Layers).
        await mouseClick(page, await pointOn(page, o, 0.5), { wait: 700 });
        await openLayers(page, 'Properties');
      }
      await mouseDblclick(page, await pointOn(page, o, 0.5));
      await page.keyboard.press('End');
      await page.keyboard.type(' Y');
      await startValueSampling(page, where);
      await holdNextCommit(page, 1500, 600);
      await page.keyboard.press('Escape');
      const busy = await busyWithin(page, 1000);
      await waitIdle(page);
      await page.waitForTimeout(600);
      const { samples, labels } = await stopValueSampling(page);
      const settled = samples.at(-1);
      const wrong = samples.filter(s => s.bold !== settled?.bold || s.italic !== settled?.italic ||
        s.underline !== settled?.underline || s.size !== settled?.size || s.font !== settled?.font);
      const result = { where, busy, settled, samples: samples.length, wrongMs: wrong.length ? [wrong[0].t, wrong.at(-1)!.t] : null,
        firstWrong: wrong[0] || null, text: await lineText(page, start), labels: settled?.size ? undefined : labels };
      note('A21', result);
      expect(settled, `the ${where} shows the text after Escape`).toBeTruthy();
      expect.soft(busy, 'the change was still being applied after Escape (the window this test watches)').not.toBe('');
      expect.soft(settled!.underline, 'the settled values show Underline').toBe(true);
      if ((styles as readonly string[]).includes('Bold')) expect.soft(settled!.bold, 'the settled values show Bold').toBe(true);
      expect.soft(Number(settled!.size), 'the settled values show a size').toBeGreaterThan(0);
      expect.soft(settled!.font.replace('|', ''), 'the settled values show a font').not.toBe('');
      expect.soft(result.text, 'the typing is in the PDF').toMatch(/ X Y$/u);
      expect(wrong, `the ${where} shows the text's values throughout (${JSON.stringify(result)})`).toEqual([]);
    });
  }
}
