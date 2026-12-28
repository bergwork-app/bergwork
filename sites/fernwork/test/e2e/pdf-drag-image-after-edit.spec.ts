import { expect, test, type Locator, type Page } from '@playwright/test';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { openPdfTools, selectAllObjects, uploadPdf } from './util';

// A drag right after a text edit (the label still selected, pointer down within ~300 ms of the commit's answer) must
// show the native drag image (`.oo-pdf-drag-composition`) like a drag without an edit before it, not move the label
// as a DOM draft. On a light page and on the synthetic dense plan (its map label amid ~43 000 paths), with the pointer
// down after the edit's answer and before it.

const FIXTURES = join(process.cwd(), 'test/fixtures');
// Made by `npm run fixtures` (test/fixtures/generate-dense-plan.mjs).
const DENSE_PLAN = join(FIXTURES, 'dense-plan.pdf');
const DENSE_PLAN_MAP_LABEL = 'Feldweg Ost 12';

async function lightPdf(path: string) {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([842, 595]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Erste Zeile Hallo', { x: 80, y: 480, size: 24, font, color: rgb(0, 0, 0) });
  page.drawText('Zweite Zeile Welt', { x: 80, y: 420, size: 24, font, color: rgb(0, 0, 0) });
  page.drawRectangle({ x: 500, y: 380, width: 160, height: 90, color: rgb(0.2, 0.4, 0.8) });
  writeFileSync(path, await pdf.save({ useObjectStreams: false }));
}

async function open(page: Page, path: string) {
  await page.addInitScript(() => { (window as any).__fernworkPdfDebug = true; });
  await page.goto('/');
  await page.evaluate(() => {
    try { localStorage.clear(); localStorage.setItem('oo-pdf-snap', 'off');
      localStorage.setItem('oo-cookie-dismissed-v1', '1'); sessionStorage.clear(); } catch {}
  });
  await page.reload();
  await openPdfTools(page, 'document');
  await uploadPdf(page, path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''),
    { timeout: 180_000 }).toBe('open');
  await selectAllObjects(page);
  await page.evaluate(() => document.querySelectorAll('.toast, .oo-consent-notice').forEach(node => node.remove()));
  await page.waitForTimeout(2500);
}

const revision = (page: Page) => page.evaluate(() => Number((window as any).__fernworkPdfSession?.revision || 0));

// On the dense plan the composition of a whole-map view runs past the worker's paint-proof time budget and falls
// back to an outline (with or without an edit); at 200 % its crop is small, as when a user works on a label.
async function zoomTo(page: Page, target: Locator, percent: number) {
  const level = page.locator('.oo-pdf-topbar, .oo-pdf-toolbar').getByRole('button', { name: /^\d+%$/ }).first();
  for (let step = 0; step < 40; step += 1) {
    if (Number(String(await level.textContent()).replace('%', '')) >= percent) break;
    await target.scrollIntoViewIfNeeded();
    const box = (await target.boundingBox())!;
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.keyboard.down('Control');
    await page.mouse.wheel(0, -240);
    await page.keyboard.up('Control');
    await page.waitForTimeout(200);
  }
  await target.scrollIntoViewIfNeeded();
  await page.waitForTimeout(3000);
}

async function quiet(page: Page) {
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.mouse.move(2, 2);
  await page.waitForTimeout(1500);
}

/** Watches for the native drag image from now on; `__dragImageAfterEdit.at` is when it first appeared. */
async function armImageProbe(page: Page) {
  await page.evaluate(() => {
    const state: any = ((window as any).__dragImageAfterEdit = { at: 0 });
    const seen = () => {
      if (!state.at && document.querySelector('.oo-pdf-drag-composition')) {
        state.at = performance.now();
        observer.disconnect();
      }
    };
    const observer = new MutationObserver(seen);
    observer.observe(document.body, { subtree: true, childList: true });
    (window as any).__fernworkPdfDragAdmissionEvents = [];
  });
}

/** Pointer down on the label now, then small moves for up to `ms`; returns when and whether the drag image showed. */
async function dragAndWatch(page: Page, line: Locator, ms = 4000) {
  const box = (await line.boundingBox())!;
  const x = box.x + box.width * 0.4, y = box.y + box.height / 2;
  const down = await page.evaluate(() => performance.now());
  await page.mouse.move(x, y);
  await page.mouse.down();
  let shown = 0;
  let draft = 0;
  // The page's shown revision during the drag: [ms since pointer down, revision] at each change.
  const shownRevisions: Array<[number, number]> = [];
  for (let index = 1; index * 50 <= ms && !shown; index += 1) {
    await page.mouse.move(x + (index % 2 ? 30 : 32), y + 20, { steps: 2 });
    await page.waitForTimeout(50);
    const probe = await line.evaluate(node => ({
      at: Number((window as any).__dragImageAfterEdit?.at || 0),
      draft: document.querySelectorAll('[data-interaction-draft]').length,
      now: performance.now(),
      revision: Number(node.closest<HTMLElement>('.oo-pdf-page-surface')?.dataset.shownRevision ?? -1),
    }));
    shown = probe.at;
    draft = Math.max(draft, probe.draft);
    if (shownRevisions.at(-1)?.[1] !== probe.revision) shownRevisions.push([Math.round(probe.now - down), probe.revision]);
  }
  const state = await page.evaluate(() => ({
    preview: (window as any).__fernworkPdfDragPreview || null,
    admissions: [...((window as any).__fernworkPdfDragAdmissionEvents || [])],
  }));
  await page.mouse.move(x + 40, y + 24, { steps: 2 });
  await page.mouse.up();
  return { shown: Boolean(shown), downToImage: shown ? Math.round(shown - down) : null, draft, shownRevisions, ...state };
}

async function editThenDrag(page: Page, line: Locator, typed: string) {
  await quiet(page);
  await line.scrollIntoViewIfNeeded();
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.waitForTimeout(800);
  await page.keyboard.press('End');
  await page.keyboard.type(typed, { delay: 40 });
  await page.waitForTimeout(800);
  const from = await revision(page);
  await armImageProbe(page);
  const committed = await page.evaluate(() => performance.now());
  await page.keyboard.press('Control+Enter');
  // The commit's answer: the session revision moved on. Then drag at once, as a user would.
  await expect.poll(() => revision(page), { timeout: 60_000, intervals: [20] }).toBeGreaterThan(from);
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 30_000 });
  const answered = await page.evaluate(() => performance.now());
  const result = await dragAndWatch(page, line);
  return { ...result, commitToDown: Math.round(answered - committed) };
}

// The real dense plan answers a text edit ~1–2 s after the commit key, so a drag ~0.3 s after it starts before the
// answer. An edit that writes a replacement object (letters the source font lacks) starts a new page epoch. The
// answer moves the worker to it, but the commit keeps its inspection unpublished while
// the pointer holds the label, and every composition request carried the epoch before the commit (worker: invalid, for
// the whole drag; note drag-image-after-edit-on-the-real-plan). The engine's commit gate holds this edit's answer
// back here, so the press comes before it on any page and any machine.
async function editThenDragBeforeAnswer(page: Page, line: Locator, typed: string, holdMs = 1200) {
  await quiet(page);
  await line.scrollIntoViewIfNeeded();
  await line.dblclick();
  await expect(page.locator('.oo-pdf-textbox textarea')).toBeFocused({ timeout: 30_000 });
  await page.waitForTimeout(800);
  await page.keyboard.press('End');
  await page.keyboard.type(typed, { delay: 40 });
  await page.waitForTimeout(800);
  const from = await revision(page);
  await armImageProbe(page);
  await page.evaluate(holdMs => {
    // One transaction only: the edit's commit (the drag's own commit after the drop is not held).
    (window as any).__fernworkPdfDragCommitGate = () => {
      (window as any).__fernworkPdfDragCommitGate = undefined;
      return new Promise<void>(resolve => setTimeout(resolve, holdMs));
    };
  }, holdMs);
  const committed = await page.evaluate(() => performance.now());
  await page.keyboard.press('Control+Enter');
  await expect(page.locator('.oo-pdf-textbox textarea')).toHaveCount(0, { timeout: 30_000 });
  const pressedBeforeAnswer = await revision(page) === from;
  const atDown = await page.evaluate(() => performance.now());
  const result = await dragAndWatch(page, line, 15_000);
  await page.evaluate(() => { (window as any).__fernworkPdfDragCommitGate = undefined; });
  return { ...result, pressedBeforeAnswer, commitToDown: Math.round(atDown - committed) };
}

async function selectThenDrag(page: Page, line: Locator) {
  await quiet(page);
  await line.scrollIntoViewIfNeeded();
  await line.click();
  await expect(line).toHaveClass(/is-selected/u);
  // The click's hit-cycle marker may own the pointer for 450 ms; give the prewarm its time like a user pausing.
  await page.waitForTimeout(1500);
  await armImageProbe(page);
  return dragAndWatch(page, line);
}

const scenarios = [
  {
    name: 'light page',
    prepare: async (dir: string) => { const file = join(dir, 'light.pdf'); await lightPdf(file); return file; },
    label: (page: Page) => page.locator('.oo-pdf-textbox[data-source-text="Zweite Zeile Welt"]').first(),
    zoom: 0,
    controlFirst: false,
    // Helvetica (not embedded) writes the letters in place: the page epoch stays, and only the composition gate waits
    // for the answer's paint (the control for the case above).
    typedBeforeAnswer: (rep: number) => ` ${String.fromCharCode(108 + rep)}`,
  },
  {
    name: 'dense plan (synthetic)',
    prepare: async () => {
      test.skip(!existsSync(DENSE_PLAN), `missing ${DENSE_PLAN}: npm run fixtures`);
      return DENSE_PLAN;
    },
    label: (page: Page) => page.locator(`.oo-pdf-sheet[data-page-index="1"] .oo-pdf-textbox[data-source-text="${DENSE_PLAN_MAP_LABEL}"]`).first(),
    zoom: 200,
    controlFirst: true,
    // The map label's edit writes a replacement object (a new page epoch), as the real plan's does: red before the fix.
    typedBeforeAnswer: (rep: number) => ` ${String.fromCharCode(108 + rep)}`,
  },
];

// The dense plan's label composition used to run past the worker's 2.5 s upper-paint proof budget and was an outline
// even without an edit (PC and cloud, 2026-11-26; note dense-plan-drag-image-missing-without-edit): the native proof
// rendered the whole page for each of its ~28 000 later paths. Both drags are judged there now; the control without an
// edit runs first in the same page, so a drag after the edit is compared with a drag that had its image.
test.use({ trace: 'off', video: 'off', viewport: { width: 1440, height: 900 } });

/** Opens the scenario's file, zooms if it asks to, and returns its label, pinned by source id across edits. */
async function openAt(page: Page, scenario: typeof scenarios[number], dir: string) {
  await open(page, await scenario.prepare(dir));
  const first = scenario.label(page);
  await first.scrollIntoViewIfNeeded();
  await expect(first).toBeVisible({ timeout: 60_000 });
  const id = await first.getAttribute('data-source-id');
  expect(id).toBeTruthy();
  const line = page.locator(`.oo-pdf-textbox[data-source-id="${id}"]`).first();
  if (scenario.zoom) await zoomTo(page, line, scenario.zoom);
  await page.waitForTimeout(3000);
  return line;
}

for (const scenario of scenarios) {
  test.describe(`drag image after a text edit: ${scenario.name}`, () => {
    test.describe.configure({ timeout: 600_000 });

    test('a drag without an edit before it shows the native drag image', async ({ page }, info) => {
      const line = await openAt(page, scenario, info.outputPath('.'));
      const result = await selectThenDrag(page, line);
      writeFileSync(info.outputPath('control.json'), JSON.stringify(result, null, 2));
      console.log(`[drag-image] control ${scenario.name} ${JSON.stringify({ shown: result.shown,
        downToImage: result.downToImage, draft: result.draft })}`);
      expect(result.shown, 'native drag image without an edit before the drag').toBe(true);
    });

    test('a drag right after a text edit shows the native drag image', async ({ page }, info) => {
      const line = await openAt(page, scenario, info.outputPath('.'));
      if (scenario.controlFirst) {
        const control = await selectThenDrag(page, line);
        writeFileSync(info.outputPath('control.json'), JSON.stringify(control, null, 2));
        console.log(`[drag-image] control-first ${scenario.name} ${JSON.stringify({ shown: control.shown,
          downToImage: control.downToImage, preview: control.preview?.previewKind, reason: control.preview?.reason })}`);
        expect(control.shown, `native drag image without an edit first (${control.preview?.previewKind || 'none'} ${
          control.preview?.reason || ''})`).toBe(true);
      }
      const results: Array<Awaited<ReturnType<typeof editThenDrag>>> = [];
      for (let rep = 1; rep <= 2; rep += 1) {
        const result = await editThenDrag(page, line, ` ${String.fromCharCode(106 + rep)}`);
        console.log(`[drag-image] after-edit ${scenario.name} ${rep} ${JSON.stringify({ shown: result.shown,
          downToImage: result.downToImage, commitToDown: result.commitToDown, draft: result.draft })}`);
        results.push(result);
      }
      writeFileSync(info.outputPath('after-edit.json'), JSON.stringify(results, null, 2));
      expect(results.map(result => result.shown), 'native drag image in each drag right after an edit')
        .toEqual(results.map(() => true));
    });

    test('a drag that starts before the edit\'s answer shows the native drag image once it arrives', async ({ page }, info) => {
      const line = await openAt(page, scenario, info.outputPath('.'));
      const results: Array<Awaited<ReturnType<typeof editThenDragBeforeAnswer>>> = [];
      for (let rep = 1; rep <= 2; rep += 1) {
        const result = await editThenDragBeforeAnswer(page, line, scenario.typedBeforeAnswer(rep));
        console.log(`[drag-image] before-answer ${scenario.name} ${rep} ${JSON.stringify({ shown: result.shown,
          downToImage: result.downToImage, commitToDown: result.commitToDown, pressedBeforeAnswer: result.pressedBeforeAnswer,
          draft: result.draft, preview: result.preview?.previewKind, reason: result.preview?.reason })}`);
        results.push(result);
      }
      writeFileSync(info.outputPath('before-answer.json'), JSON.stringify(results, null, 2));
      expect(results.map(result => result.pressedBeforeAnswer), 'pointer down before the edit\'s answer')
        .toEqual(results.map(() => true));
      expect(results.map(result => result.shown), 'native drag image in each drag that started before the answer')
        .toEqual(results.map(() => true));
    });
  });
}
