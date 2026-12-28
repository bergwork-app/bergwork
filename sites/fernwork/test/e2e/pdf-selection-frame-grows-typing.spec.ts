// PDF-A6 (interne Notiz pdf-a6-selection-frame-grows-while-typing): "the selection frame grows while typing" on a
// desktop. The phone half is PDF-F35 (pdf-text-edit-one-renderer.spec.ts). Shipped defaults, 1440 × 900, real mouse and
// keyboard: a line of a LibreOffice Writer export and a new text box, typed into one key at a time. After every key and
// in every animation frame between keys the frame around the editor is measured against where the text ends (PDFium's
// editor: its drawn caret at the end of the line; the DOM editor of a new box: the field's text measured in its own
// font). The frame grows only as the text needs: the text never runs out of it, it does not reach far past the text, it
// never jumps by more than one letter and its height stays the height of the line.
// The Writer line is typed only with letters its embedded subset has (" und weitere "): after a letter the subset lacks
// ("W") PDFium draws it, the frame fits the picture, but its caret did not move and no `fernwork:text-edit-extent` came
// within 5 s (30.11., interne Notiz pdfium-caret-stalls-after-letter-subset-lacks), so the drawn end is not measurable there.
import { expect, test, type Page } from '@playwright/test';
import { shippedDefaults } from './support/editor';
import { TAG, find, mouseDblclick, nativeObjects, note, openEveryday, pointOn, settle, snap } from './support/everyday';
import { selectPdfTool } from './util';

test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)), trace: 'off', video: 'off' });
test.setTimeout(180_000);

type Sample = { n: number; value: string; left: number; right: number; top: number; bottom: number; textEnd: number | null; drawn: boolean; em: number };

/** Starts the per-frame sampler: the frame around the focused field and where its text ends (client px). */
const startSampling = (page: Page) => page.evaluate(() => {
  const w = window as any;
  w.__growSamples = [] as any[];
  const canvas = document.createElement('canvas').getContext('2d')!;
  w.__growSample = () => {
    const field = document.activeElement as HTMLTextAreaElement | null;
    if (!field || field.tagName !== 'TEXTAREA') return null;
    const box = field.closest('.oo-pdf-textbox, .oo-pdf-object');
    if (!box) return null;
    const r = box.getBoundingClientRect();
    const f = field.getBoundingClientRect();
    const s = getComputedStyle(field);
    const scale = field.offsetWidth > 0 ? f.width / field.offsetWidth : 1;
    canvas.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
    const lastLine = field.value.split('\n').pop() || '';
    const measured = f.left + (parseFloat(s.paddingLeft) + parseFloat(s.borderLeftWidth) + canvas.measureText(lastLine).width) * scale;
    // PDFium's editor: the drawn line ends where its caret stands (the caret is at the end while typing; the caret's
    // polyline is drawn with each picture, as in the PDF-F35 phone spec).
    const caret = document.querySelector<SVGPolylineElement>('[data-text-edit-renderer="pdfium-caret"] polyline.oo-pdf-positioned-caret');
    const points = String(caret?.getAttribute('points') || '').trim().split(/\s+/).map(pair => pair.split(',').map(Number));
    const svg = caret?.ownerSVGElement?.getBoundingClientRect();
    const drawn = svg && points.length > 1 && Number.isFinite(points[0][0]) && field.selectionEnd === field.value.length
      ? svg.left + points[0][0] : null;
    return { n: field.value.length, value: field.value, left: r.left, right: r.right, top: r.top, bottom: r.bottom,
      textEnd: drawn ?? (field.value ? measured : null), drawn: drawn != null, em: parseFloat(s.fontSize) * scale };
  };
  const loop = () => {
    if (!w.__growSampling) return;
    const sample = w.__growSample();
    if (sample) w.__growSamples.push(sample);
    requestAnimationFrame(loop);
  };
  w.__growSampling = true;
  requestAnimationFrame(loop);
});
const stopSampling = (page: Page): Promise<Sample[]> => page.evaluate(() => {
  const w = window as any; w.__growSampling = false; return w.__growSamples;
});
const sampleNow = (page: Page): Promise<Sample | null> => page.evaluate(() => (window as any).__growSample());

/** Types `text` one key at a time and returns the settled sample after every key. */
async function typeAndMeasure(page: Page, text: string) {
  const settled: Sample[] = [];
  for (const key of text) {
    const prior = await sampleNow(page);
    const before = prior?.n ?? 0;
    await page.keyboard.type(key);
    // PDFium's picture of the line comes back from the worker: wait until its caret has moved on (in the DOM editor
    // there is no PDFium caret: the value is enough).
    await expect.poll(async () => {
      const s = await sampleNow(page);
      if (!s || s.n <= before) return false;
      return prior?.drawn ? s.drawn && Math.abs(s.textEnd! - prior.textEnd!) > 0.5 : s.textEnd != null;
    }, { timeout: 5_000 }).toBe(true);
    await page.waitForTimeout(120);
    const s = await sampleNow(page);
    if (s) settled.push(s);
  }
  return settled;
}

const r1 = (s: Sample) => ({ n: s.n, left: +s.left.toFixed(1), right: +s.right.toFixed(1), h: +(s.bottom - s.top).toFixed(1),
  textEnd: s.textEnd == null ? null : +s.textEnd.toFixed(1), drawn: s.drawn });

/** The frame grows only as the text needs. `slack0`: how far the frame reached past the text before the first key. */
function judge(start: Sample, settled: Sample[], frames: Sample[], what: string) {
  const em = start.em;
  const height0 = start.bottom - start.top;
  const info = (s: Sample) => `${what} ${JSON.stringify(r1(s))} start ${JSON.stringify(r1(start))} em ${em.toFixed(1)}`;
  const slack0 = Math.max(0, (start.right - (start.textEnd ?? start.right)));
  for (const s of settled) {
    expect(s.textEnd, `the text end is known ${info(s)}`).not.toBeNull();
    expect(s.right - s.textEnd!, `the text stays inside the frame ${info(s)}`).toBeGreaterThanOrEqual(-2);
    expect(s.right - s.textEnd!, `the frame reaches at most one letter past the text ${info(s)}`).toBeLessThanOrEqual(slack0 + em + 4);
    expect(Math.abs((s.bottom - s.top) - height0), `the frame keeps the line's height ${info(s)}`).toBeLessThanOrEqual(2);
    expect(Math.abs(s.left - start.left), `the frame's left edge stays ${info(s)}`).toBeLessThanOrEqual(1);
  }
  // Between keys (every animation frame): no jump of the right edge by more than one letter, no height pumping, never
  // narrower again than it was (a frame that shrinks and grows back flickers).
  let widest = start.right;
  for (let i = 1; i < frames.length; i += 1) {
    const a = frames[i - 1], b = frames[i];
    expect(b.right - a.right, `no jump between frames ${info(b)} after ${JSON.stringify(r1(a))}`).toBeLessThanOrEqual(em * 1.2 + 4);
    expect(Math.abs((b.bottom - b.top) - height0), `no height change between frames ${info(b)}`).toBeLessThanOrEqual(2);
    expect(b.right, `the frame does not shrink back while typing ${info(b)}`).toBeGreaterThanOrEqual(widest - 1);
    widest = Math.max(widest, b.right);
  }
}

test('a line of a Writer export: its frame grows with the typed text, one letter at a time, and keeps its height', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  const line = find(await nativeObjects(page), 'Stand: 1. November');
  await mouseDblclick(page, await pointOn(page, line, 0.5));
  await page.keyboard.press('End');
  await startSampling(page);
  await expect.poll(async () => !!(await sampleNow(page)), { timeout: 10_000 }).toBe(true);
  await page.waitForTimeout(400);
  const start = (await sampleNow(page))!;
  const settled = await typeAndMeasure(page, ' und weitere ');
  const frames = await stopSampling(page);
  await snap(page, 'writer-line-typed');
  note('writer-line', { start: r1(start), settled: settled.map(r1), frames: frames.length });
  judge(start, settled, frames, 'writer line');
  expect(settled.at(-1)!.right - start.right, 'the frame grew with the text').toBeGreaterThan(start.em * 3);
  // The text box must follow a deletion too. Check the intermediate
  // width, then the original line and one character less than the original.
  const right = async () => (await sampleNow(page))!.right;
  const full = await right();
  await page.keyboard.press('Backspace');
  await expect.poll(right).toBeLessThan(full - 1);
  const partial = await right();
  expect(partial).toBeGreaterThan(start.right + 1);
  await page.locator('.oo-pdf-textbox textarea:focus').evaluate((field: HTMLTextAreaElement, length) =>
    field.setSelectionRange(length, field.value.length), start.n);
  await page.keyboard.press('Backspace');
  await expect.poll(async () => Math.abs(await right() - start.right)).toBeLessThanOrEqual(1);
  const restored = (await sampleNow(page))!;
  await snap(page, 'writer-line-restored');
  await page.keyboard.press('Backspace');
  await expect.poll(async () => (await sampleNow(page))!.n).toBe(start.n - 1);
  const shorter = (await sampleNow(page))!;
  expect(shorter.right).toBeGreaterThanOrEqual(start.right - 1);
  expect(Math.abs(shorter.bottom - start.bottom)).toBeLessThanOrEqual(1);
  console.log('frame deletion', JSON.stringify({ start: start.right, full, partial, restored: restored.right, shorter: shorter.right }));
  await page.keyboard.press('Escape');
  await settle(page);
});

test('a new text box: its frame grows with the typed text, one letter at a time, and keeps its height', { tag: TAG }, async ({ page }) => {
  await openEveryday(page, 'office-report', { viewport: { width: 1440, height: 900 } });
  await selectPdfTool(page, 'Text');
  const surface = page.locator('.oo-pdf-page-surface').first();
  const sb = (await surface.boundingBox())!;
  await surface.click({ position: { x: sb.width * 0.25, y: sb.height * 0.82 } });
  const editor = page.locator('.oo-pdf-object.type-text textarea').last();
  await expect(editor).toBeFocused({ timeout: 10_000 });
  await startSampling(page);
  const settled = await typeAndMeasure(page, 'Neue Box mit Text');
  const frames = await stopSampling(page);
  await snap(page, 'new-box-typed');
  // The empty box has its own starting width: judge from the first key on.
  const start = settled[0];
  note('new-box', { start: r1(start), settled: settled.map(r1), frames: frames.length });
  judge(start, settled.slice(1), frames.filter(f => f.n >= 1), 'new box');
  await page.keyboard.press('Escape');
  await settle(page);
});
