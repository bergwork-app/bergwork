import { expect, test, type Page, type TestInfo } from '@playwright/test';
import { readdirSync, writeFileSync } from 'node:fs';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { barControl, barState, clickBarNow, deselect, emptySpot, faceOf, find, gateNextCommit, mouseClick, mouseDblclick, mouseDrag, note,
  openEveryday, outFile, PAGE_H, PAGE_W, pointOn, scaleOf, stextXml, surfaceBox } from './support/everyday';
import { shippedDefaults } from './support/editor';
import { nativeObjects, type NativeObject } from './support/office-drag';
import { settle } from './support/text-over-shape';

// history-order-style-then-drag (2026-12-23): Bold, then a drag at once: the drop wrote the line back as it was before the
// Bold, in the saved file too. Every pair of steps on one object, the second made while PDFium still works on the first
// (the worker holds it until the second is on its way, so a fast machine tests the same as a slow one): both must be there,
// and each Ctrl+Z takes back exactly one.

// With the bar over the selection, as shipped.
test.use({ storageState: async ({ baseURL }, use) => use(shippedDefaults(baseURL!)) });

type State = { left: number; bottom: number; width: number; height: number; text: string; bold: boolean; size: number };
type Step = { name: string; run: (page: Page, object: NativeObject) => Promise<void>; changed: (before: State, after: State) => boolean };
const LINE = 'Erste Probezeile';
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const near = (a: number, b: number, by: number) => Math.abs(a - b) <= by;

async function fixture(info: TestInfo, image = false) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([PAGE_W, PAGE_H]);
  page.drawText(LINE, { x: 80, y: 640, size: 16, font: await pdf.embedFont(StandardFonts.Helvetica) });
  page.drawRectangle({ x: 100, y: 420, width: 160, height: 80, color: rgb(0.2, 0.4, 0.8), borderColor: rgb(0, 0, 0), borderWidth: 1 });
  if (image) page.drawImage(await pdf.embedPng(PIXEL), { x: 100, y: 220, width: 120, height: 90 });
  const file = info.outputPath('steps.pdf');
  writeFileSync(file, await pdf.save({ useObjectStreams: false }));
  return file;
}

const shape = (objects: NativeObject[]) => objects.find(object => /path/i.test(object.type))!;
type Kind = 'text' | 'shape' | 'image';
const objectOf = async (page: Page, kind: Kind) => {
  const objects = await nativeObjects(page);
  if (kind === 'image') return objects.find(object => /image/i.test(object.type))!;
  return kind === 'text' ? find(objects, 'Erste') : shape(objects);
};
async function state(page: Page, kind: Kind): Promise<State> {
  const object = await objectOf(page, kind), { left, bottom, right, top } = object.bounds;
  const line = kind === 'text' ? await savedLine(page) : { bold: false, size: 0 };
  return { left, bottom, width: right - left, height: top - bottom, text: kind === 'text' ? object.text.trim() : '', ...line };
}
/** The line as another program reads it from the saved file: its face and its size in points. */
async function savedLine(page: Page) {
  const bold = (await faceOf(page, 'Erste')).some(name => /bold/i.test(name));
  const newest = readdirSync(test.info().outputDir).filter(name => /^face-.*\.pdf$/.test(name)).sort().at(-1)!;
  // A line PDFium wrote as a frame has one <font> per letter: the size at the E of "Erste".
  const size = /<font [^>]*size="([\d.]+)"[^>]*>\s*<char c="E"/.exec(stextXml(outFile(newest)))?.[1];
  return { bold, size: Number(size || 0) };
}

const drag = (dx: number, dy: number, at = 0.3) => async (page: Page, object: NativeObject) => {
  const a = await pointOn(page, object, at), s = scaleOf(await surfaceBox(page));
  await mouseDrag(page, a, { x: a.x + dx * s, y: a.y - dy * s });
};
/** A press on the bar over the object; after a text was left it is selected again first, as a user has to. */
const press = async (page: Page, object: NativeObject, label: string) => {
  const control = barControl(page, label);
  if (!await control.isVisible()) {
    await mouseClick(page, await pointOn(page, object, 0.5), { wait: 0 });
    await expect(control, `the bar has ${label}`).toBeVisible();
  }
  expect(await clickBarNow(page, label), `the bar has ${label}`).toBe(true);
};
/** The drag begins while the step before still runs, and is dropped only once that step is in the page. */
const SLOW_DRAG = 'place, dropped later';
const TEXT_STEPS: Step[] = [
  { name: 'style', run: (page, object) => press(page, object, 'Bold'),
    changed: (before, after) => before.bold !== after.bold },
  { name: 'text', run: async (page, object) => {
    await mouseDblclick(page, await pointOn(page, object, 0.5), { wait: 0 });
    await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused();
    await page.keyboard.press('End');
    await page.keyboard.type(' neu');
    await mouseClick(page, await emptySpot(page), { wait: 0 });
  }, changed: (before, after) => before.text !== after.text },
  { name: 'place', run: drag(0, -60), changed: (before, after) => !near(before.bottom, after.bottom, 20) },
  { name: SLOW_DRAG, run: drag(0, -60), changed: (before, after) => !near(before.bottom, after.bottom, 20) },
  { name: 'size', run: async (page, object) => {
    for (let time = 0; time < 3; time += 1) await press(page, object, 'Increase');
  }, changed: (before, after) => near(after.size - before.size, 3, 0.2) },
];
const slowDrag = async (page: Page, object: NativeObject, landed: () => Promise<unknown>) => {
  const a = await pointOn(page, object, 0.3), s = scaleOf(await surfaceBox(page));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  for (let part = 1; part <= 6; part += 1) await page.mouse.move(a.x, a.y + 10 * part * s);
  await landed();
  await page.mouse.move(a.x, a.y + 60 * s + 1);
  await page.mouse.up();
};
const SHAPE_STEPS: Step[] = [
  // A thicker outline: the drawn box grows a little on every side.
  { name: 'style', run: (page, object) => press(page, object, 'Increase'),
    changed: (before, after) => Math.abs(after.width - before.width) > 0.4 && Math.abs(after.width - before.width) < 10 },
  { name: 'place', run: drag(90, 0, 0.5), changed: (before, after) => !near(before.left, after.left, 40) },
  { name: 'size', run: async page => {
    const handle = (await page.locator('.is-selected .oo-pdf-resize.se').first().boundingBox())!;
    const a = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await mouseDrag(page, a, { x: a.x, y: a.y + 60 });
  }, changed: (before, after) => !near(before.height, after.height, 20) },
];

// Two styles, then a step: the second style waits behind the first in the bar's row when the step comes (the reported case).
const TWO_STYLES: Step = { name: 'two styles', run: async (page, object) => { await press(page, object, 'Underline'); await press(page, object, 'Bold'); },
  changed: (before, after) => before.bold !== after.bold };

for (const [kind, steps] of [['text', [...TEXT_STEPS, TWO_STYLES]], ['shape', SHAPE_STEPS]] as const) {
  for (const first of steps) for (const second of steps) if (first !== second && first.name !== SLOW_DRAG && !(first.name === 'place' && second.name === SLOW_DRAG) && second !== TWO_STYLES && !(first === TWO_STYLES && second.name === 'style')) {
    test(`${kind}: ${first.name}, then ${second.name} at once: both stay, each Undo takes one back`, async ({ page }, info) => {
      test.setTimeout(120_000);
      await openEveryday(page, await fixture(info));
      const object = await objectOf(page, kind);
      const at = await state(page, kind);
      await mouseClick(page, await pointOn(page, object, 0.5), { wait: 900 });
      if (kind === 'shape') note('bar', (await barState(page))?.labels);
      const gate = await gateNextCommit(page);
      await first.run(page, object);
      // The first step is with PDFium, or on its way there (a face being loaded); the second does not wait for it.
      const there = await objectWhileHeld(page, kind, object, first);
      let held = 0;
      if (second.name === SLOW_DRAG) await slowDrag(page, there, async () => { held = await gate.open(); await page.waitForTimeout(6_000); });
      else {
        await second.run(page, there);
        held = await gate.open();
      }
      await settle(page);
      const now = await state(page, kind);
      note('states', { held, at, now });
      note('trace', await page.evaluate(() => { const w = window as any; return { steps: (w.__fernworkStyleTrace || []).map((each: any) => `${each.at} ${each.step} ${each.kind || each.reason || ''} ${each.moved || ''}`),
        waits: (w.__fernworkTextWaits || []).map((each: any) => `${each.kind} ${each.at}`), toasts: [...document.querySelectorAll('.toast')].map(each => each.textContent) }; }));
      const both = { [first.name]: first.changed(at, now), [second.name]: second.changed(at, now) };
      expect(both, 'both steps are in the PDF').toEqual({ [first.name]: true, [second.name]: true });
      await deselect(page);
      await page.keyboard.press('ControlOrMeta+z');
      await settle(page);
      const one = await state(page, kind);
      expect({ [first.name]: first.changed(at, one), [second.name]: second.changed(at, one) }, 'one Undo takes the second step back')
        .toEqual({ [first.name]: true, [second.name]: false });
      for (let more = 0; more < 3 && await page.locator('.oo-pdf-shell').getAttribute('data-history-depth') !== '0'; more += 1) {
        await page.keyboard.press('ControlOrMeta+z');
        await settle(page);
      }
      const none = await state(page, kind);
      expect({ [first.name]: first.changed(at, none), [second.name]: second.changed(at, none) }, 'the page is as it was')
        .toEqual({ [first.name]: false, [second.name]: false });
    });
  }
}

test('two styles, then a click beside: the second still waits then, and both are applied', async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  const object = await objectOf(page, 'text');
  await mouseClick(page, await pointOn(page, object, 0.5), { wait: 900 });
  const gate = await gateNextCommit(page);
  await TWO_STYLES.run(page, object);
  await mouseClick(page, await emptySpot(page), { wait: 1_800 }); // longer than a row without its text was kept
  await gate.open();
  await settle(page);
  await expect.poll(async () => (await state(page, 'text')).bold, { timeout: 15_000 }).toBe(true);
  expect(await page.evaluate(() => [...document.querySelectorAll('.toast')].map(each => each.textContent)), 'no click was given up').toEqual([]);
});

// nudge-right-after-drag-lost: an arrow key right after the drop joined the drop's commit (75 ms), so one Undo took both back.
const ARROW: Step = { name: 'arrow key', run: page => page.keyboard.press('Shift+ArrowDown'),
  changed: (before, after) => near(before.bottom - after.bottom, 10, 2) };
// The release and the next key without anything between them.
const ACROSS: Step = { name: 'drag', run: async (page, object) => {
  const a = await pointOn(page, object, 0.5), by = 90 * scaleOf(await surfaceBox(page));
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move(a.x + by, a.y, { steps: 10 });
  await page.mouse.up();
}, changed: (before, after) => near(after.left - before.left, 90, 12) };
for (const kind of ['text', 'shape', 'image'] as const) for (const [first, second] of [[ACROSS, ARROW], [ARROW, ACROSS]]) {
  test(`${kind}: ${first.name}, then ${second.name} at once: two steps, each Undo takes one back`, async ({ page }, info) => {
    await openEveryday(page, await fixture(info, kind === 'image'));
    const object = await objectOf(page, kind), at = await state(page, kind);
    const both = async () => { const now = await state(page, kind); return [first.changed(at, now), second.changed(at, now)]; };
    await mouseClick(page, await pointOn(page, object, 0.5), { wait: 900 });
    await first.run(page, object);
    const { left, right, bottom, top } = object.bounds;
    await second.run(page, first === ARROW ? { ...object, bounds: { left, right, bottom: bottom - 10, top: top - 10 } } : object);
    await settle(page);
    expect(await both(), 'both steps are in the PDF').toEqual([true, true]);
    await page.keyboard.press('ControlOrMeta+z');
    await settle(page);
    expect(await both(), 'one Undo takes the second step back').toEqual([true, false]);
    await page.keyboard.press('ControlOrMeta+z');
    await settle(page);
    expect(await both(), 'the page is as it was').toEqual([false, false]);
  });
}

/** Where the user sees the object while the first step is held: moved on screen, although PDFium does not have it yet. */
async function objectWhileHeld(page: Page, kind: 'text' | 'shape', object: NativeObject, first: Step): Promise<NativeObject> {
  if (first.name !== 'place') return object;
  const [dx, dy] = kind === 'text' ? [0, -60] : [90, 0], { left, bottom, right, top } = object.bounds;
  return { ...object, bounds: { left: left + dx, right: right + dx, bottom: bottom + dy, top: top + dy } };
}

// Full run of 27 December: Bold came 9 ms after the size was written, before the page had shown it. Here it comes in the same moment.
test('text: Bold pressed as the size is written, before the page shows it: both stay', async ({ page }, info) => {
  await openEveryday(page, await fixture(info));
  const object = await objectOf(page, 'text');
  const at = await state(page, 'text');
  await mouseClick(page, await pointOn(page, object, 0.5), { wait: 900 });
  await expect(barControl(page, 'Bold')).toBeVisible();
  await page.evaluate(() => {
    const later = window.setTimeout.bind(window);
    // The pause of the size field (STEP_COMMIT_DELAY_MS).
    (window as any).setTimeout = (run: any, ms?: number, ...rest: any[]) => later(() => {
      run(...rest);
      if (ms !== 250 || (window as any).__pressed || !(window as any).__fernworkStyleTrace?.some((each: any) => each.step === 'click-property')) return;
      (window as any).__pressed = true;
      document.querySelector<HTMLElement>('.oo-pdf-mini-toolbar button[aria-label="Bold"]')!.click();
    }, ms);
  });
  await press(page, object, 'Increase');
  await expect.poll(() => page.evaluate(() => (window as any).__pressed), { timeout: 10_000 }).toBe(true);
  await settle(page);
  const now = await state(page, 'text');
  note('states', { at, now });
  expect({ size: now.size > at.size, bold: now.bold }).toEqual({ size: true, bold: true });
});
