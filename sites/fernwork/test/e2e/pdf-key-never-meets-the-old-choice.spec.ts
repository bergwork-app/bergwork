// B12: a line on page 1 chosen, End, a click on page 2, Delete, and the line on page 1 was gone. The click had not decided yet: its page was still being
// read, or was not built at all, an empty sheet that takes no click. Whatever the click does, a key after it must never meet the choice from before it.
// Told by the saved file.
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { expect, test, type Page } from '@playwright/test';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { editorState, gotoEditor } from './support/editor';
import { openToolbarPopover, selectPdfTool } from './util';

test.use({ viewport: { width: 1280, height: 900 } });
const SIZE: [number, number] = [420, 595];
const ROWS = 8, PAGES = 12;
const name = (page: number, row: number) => `Line ${page + 1}-${row} here`;
const rowY = (row: number) => SIZE[1] - 330 - row * 30;

async function start(page: Page, path: string, { slow = 1, read = true, delay = 1_500, bytes = null as Uint8Array | null, at: [x, y] = [0, 0], wide = SIZE[0] } = {}) {
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica);
  for (let index = 0; index < PAGES; index += 1) {
    const sheet = pdf.addPage(SIZE);
    for (let row = 0; row < ROWS; row += 1) sheet.drawText(name(index, row), { x: 40, y: rowY(row), size: 16, font });
  }
  writeFileSync(path, bytes || await pdf.save());
  if (!read) page.on('worker', worker => { if (/pdfium-worker/u.test(worker.url())) void worker.evaluate(ms => { (globalThis as any).__fernworkPdfTestInspectionDelayMs = ms; }, delay).catch(() => {}); });
  await page.addInitScript(() => {
    const w = window as any;
    w.__fernworkPdfDebug = true;
    // Before the editor's own listeners, which let no waiting key through.
    window.addEventListener('keydown', event => { if (event.isTrusted) { w.__late = performance.now() - event.timeStamp; w.__onKey?.(); } }, true);
    localStorage.setItem('oo-cookie-dismissed-v1', '1');
    Object.defineProperty(window, 'showSaveFilePicker', { configurable: true, value: undefined });
    // The page builds its sheets in animation frames: held back, a sheet scrolled to stays empty, as on a busy machine.
    const frame = window.requestAnimationFrame.bind(window), waiting: FrameRequestCallback[] = [];
    window.requestAnimationFrame = run => (w.__holdFrames ? waiting.push(run) + 1e9 : frame(run));
    w.__letFramesGo = () => { w.__holdFrames = false; for (const run of waiting.splice(0)) frame(run); };
  });
  await gotoEditor(page);
  await page.locator('.oo-pdf-shell input[type="file"][accept*=".pdf"]').first().setInputFiles(path);
  await expect.poll(() => page.evaluate(() => (window as any).__fernworkPdfSession?.status || ''), { timeout: 60_000 }).toBe('open');
  await page.locator('.oo-pdf-tool-group-select > .oo-pdf-split-main').click();
  const at = bytes ? await page.evaluate(([x, y, wide]) => {
    const box = document.querySelector('.oo-pdf-sheet[data-page-index="0"]')!.getBoundingClientRect(), s = box.width / wide;
    return { x: box.x + x * s, y: box.y + y * s };
  }, [x, y, wide]) : await place(page, 0, 1);
  await choose(page, at);
  if (slow > 1) await (await page.context().newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: slow });
}
/** Chooses a line with one click. A second click on a chosen line opens it for writing, and End stays in the text then. */
async function choose(page: Page, at: { x: number; y: number }) {
  await expect.poll(async () => {
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
    await page.mouse.click(at.x, at.y);
    for (let look = 0; look < 30; look += 1) {
      await page.waitForTimeout(100);
      if ((await editorState(page)).selection?.type === 'text') return 'text';
    }
    return 'nothing';
  }, { timeout: 60_000 }).toBe('text');
  await expect(page.locator('.oo-pdf-viewport textarea')).toHaveCount(0);
}
const place = (page: Page, index: number, row: number, below = 0) => page.evaluate(([index, x, y, width]) => {
  const box = document.querySelector(`.oo-pdf-sheet[data-page-index="${index}"]`)!.getBoundingClientRect(), s = box.width / width;
  return { x: box.x + x * s, y: box.y + y * s };
}, [index, 90, SIZE[1] - rowY(row) - 5 + below, SIZE[0]]);
const last = PAGES - 1;

async function savedLines(page: Page, path: string) {
  const download = page.waitForEvent('download', { timeout: 60_000 });
  await page.getByRole('button', { name: 'Save PDF', exact: true }).click();
  await (await download).saveAs(path);
  const text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }), gone: string[] = [];
  for (let index = 0; index < PAGES; index += 1) for (let row = 0; row < ROWS; row += 1) if (!text.includes(name(index, row))) gone.push(name(index, row));
  return gone;
}

for (const slow of [1, 6]) for (const read of [true, false]) for (const on of ['a line', 'nothing', 'the grey'] as const) {
  test(`Delete after a click on ${on} of another page, ${read ? '' : 'not '}read yet, ${slow}x slower`, async ({ page }, info) => {
    test.setTimeout(300_000);
    await start(page, info.outputPath('many.pdf'), { slow, read });
    // A sheet not built yet takes no click: the line there stays.
    const onEmptySheet: string[] = [];
    for (const gap of [60, 150, 300, 500, 800]) {
      await page.keyboard.press('Home');
      // The view is not up yet when the key is through: measured at once, the line lay thousands of pixels above the window.
      await expect.poll(async () => page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.oo-pdf-sheet')?.getAttribute('data-page-index') ?? '', await place(page, 0, 1))).toBe('0');
      const first = await place(page, 0, 1);
      await choose(page, first);
      await page.keyboard.press('End');
      // As on the release package: 60 or 150 ms after End.
      await page.waitForTimeout(gap === 150 || gap === 500 ? 150 : 60);
      // 25 below the last line is still the page, 20 to the left of it is the grey.
      const line = await place(page, last, on === 'a line' ? [60, 150, 300, 500, 800].indexOf(gap) + 1 : ROWS - 1, on === 'nothing' ? 25 : 0);
      const at = on === 'the grey' ? { x: line.x - 160, y: line.y } : line;
      const met = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.oo-pdf-sheet')?.getAttribute('data-page-index') ?? 'grey', at);
      expect(met, 'the place clicked').toBe(on === 'the grey' ? 'grey' : String(last));
      const empty = () => page.evaluate(({ x, y }) => Boolean(document.elementFromPoint(x, y)?.closest('.oo-pdf-sheet-placeholder')), at);
      if (on === 'a line' && await empty()) onEmptySheet.push(name(last, [60, 150, 300, 500, 800].indexOf(gap) + 1));
      await page.mouse.click(at.x, at.y);
      await page.waitForTimeout(gap);
      await page.keyboard.press('Delete');
      await page.waitForTimeout(slow > 1 ? 4_000 : 2_500);
    }
    const gone = await savedLines(page, info.outputPath('after.pdf'));
    expect(gone.filter(line => !line.startsWith(`Line ${PAGES}-`)), 'nothing of another page').toEqual([]);
    if (on !== 'a line') expect(gone).toEqual([]);
    else if (read) expect([...new Set([...gone, ...onEmptySheet])].sort(), 'the lines clicked').toEqual([1, 2, 3, 4, 5].map(row => name(last, row)));
    if (on === 'a line' && read) expect(gone.length, 'most of them were on a built page').toBeGreaterThan(2);
  });
}

for (const [key, what] of [['Delete', 'Delete'], ['Backspace', 'Backspace'], ['F2', 'F2'], ['Enter', 'Enter'], ['ArrowRight', 'an arrow'], ['Control+b', 'Ctrl+B'], ['Control+d', 'Ctrl+D'],
  ['Control+x', 'Ctrl+X'], ['Control+BracketRight', 'Ctrl+]'], ['x', 'a letter']]) {
  test(`${what} after a click on a sheet not built yet does nothing, and nothing is chosen any more`, async ({ page }, info) => {
    test.setTimeout(120_000);
    const path = info.outputPath('many.pdf');
    await start(page, path);
    await page.evaluate(() => { (window as any).__holdFrames = true; });
    await page.keyboard.press('End');
    await expect(page.locator(`.oo-pdf-sheet-placeholder[data-page-index="${last}"]`), 'an empty sheet').toHaveCount(1);
    const at = await place(page, last, 3);
    await page.mouse.click(at.x, at.y);
    // However long after: the old choice stayed until something else was chosen.
    await page.waitForTimeout(700);
    await page.keyboard.press(key);
    await page.waitForTimeout(200);
    await page.evaluate(() => (window as any).__letFramesGo());
    await page.waitForTimeout(2_500);
    expect((await editorState(page)).selection).toBeNull();
    await expect(page.locator('.oo-pdf-viewport textarea')).toHaveCount(0);
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
    expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
  });
}

// The click tester's Schwer3.pdf, built here. The click is held while the page of 60,000 strokes is read; when it is, the notice about its many objects comes and
// may lie over the place clicked. The click was gone then, without a word, and the old choice stayed.
test('a held click over which a notice comes takes the old choice back', async ({ page }, info) => {
  test.setTimeout(240_000);
  const pdf = await PDFDocument.create(), font = await pdf.embedFont(StandardFonts.Helvetica), path = info.outputPath('many.pdf');
  pdf.addPage([595, 842]).drawText('Keep this line', { x: 60, y: 560, size: 16, font });
  const many = pdf.addPage([595, 842]);
  const strokes = Array.from({ length: 60_000 }, (_, i) => `${50 + (i * 37) % 490} ${40 + (i * 53) % 200} m ${50 + (i * 71) % 490} ${40 + (i * 29) % 200} l S`);
  many.node.addContentStream(pdf.context.register(pdf.context.flateStream(`0.3 w\n${strokes.join('\n')}`)));
  many.drawText('Second page', { x: 60, y: 300, size: 16, font });
  await start(page, path, { read: false, bytes: await pdf.save(), at: [100, 842 - 565], wide: 595 });
  await page.keyboard.press('End');
  await page.waitForTimeout(120);
  // Where the notice will lie: below the top bar, in the middle.
  const bar = (await page.locator('.oo-pdf-topbar').first().boundingBox())!, view = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  const at = { x: view.x + view.width / 2, y: bar.y + bar.height + 45 };
  expect(await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.oo-pdf-sheet')?.getAttribute('data-page-index'), at)).toBe('1');
  await page.mouse.click(at.x, at.y);
  const notice = page.locator('.oo-pdf-session-notice').first();
  await expect(notice).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('.oo-pdf-press-pending')).toHaveCount(0, { timeout: 60_000 });
  await page.waitForTimeout(700);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(2_500);
  expect((await editorState(page)).selection).toBeNull();
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
});

// The click tester on the release package: on ONE page, a line chosen seconds after opening, a click on white paper of the same page, Delete half a second later, and
// the line was gone. The page is drawn, its objects are still being read.
for (const slow of [1, 6]) {
  test(`the same page, drawn but not read yet: a click on white paper, then Delete, ${slow}x slower`, async ({ page }, info) => {
    test.setTimeout(240_000);
    await start(page, info.outputPath('many.pdf'), { slow, read: false });
    const line = await place(page, 0, 1), paper = await place(page, 0, ROWS - 1, 25);
    for (const gap of [60, 150, 250, 500, 800]) {
      // A change lets the page be read again: 1.5 s in which it is drawn and not read.
      const other = await place(page, 0, ROWS - 1);
      await choose(page, other);
      await page.keyboard.press('ArrowRight');
      await page.waitForTimeout(150);
      await page.mouse.click(line.x, line.y);
      await page.waitForTimeout(700);
      await page.mouse.click(paper.x, paper.y);
      await page.waitForTimeout(gap);
      await page.keyboard.press('Delete');
      await page.waitForTimeout(3_500);
      expect((await editorState(page)).selection, `${gap} ms`).toBeNull();
    }
    expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
  });
}

// The cause on the release package, measured in WebKitGTK: while the page is busy a key overtakes the mouse events made before it. Here the browser gets them in that order,
// each with the time it was made.
/** A mouse event the page has only just got: a key made before it may have overtaken a click. */
async function mouseJustNow(page: Page, at: { x: number; y: number }) {
  await page.evaluate(() => { (window as any).__moved = new Promise(done => window.addEventListener('pointermove', done, { capture: true, once: true })).then(() => true); });
  await page.mouse.move(at.x + 3, at.y);
  await page.evaluate(() => (window as any).__moved);
}
type Step = ['move' | 'down' | 'up', { x: number; y: number }, number] | ['key', string, number];
async function outOfOrder(page: Page, steps: Step[]) {
  const cdp = await page.context().newCDPSession(page), made = await page.evaluate(() => performance.timeOrigin + performance.now()) - 2_000;
  const send = ([type, what, after]: Step) => {
    const timestamp = (made + after) / 1_000;
    if (type !== 'key') return cdp.send('Input.dispatchMouseEvent', { type: ({ move: 'mouseMoved', down: 'mousePressed', up: 'mouseReleased' } as const)[type], ...what, button: type === 'move' ? 'none' : 'left',
      buttons: type === 'down' ? 1 : 0, clickCount: type === 'move' ? 0 : 1, timestamp });
    const [key, code, number, modifiers] = ({ Undo: ['z', 'KeyZ', 90, 2], Save: ['s', 'KeyS', 83, 2] } as Record<string, [string, string, number, number]>)[what] || [what, what, 46, 0];
    return cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code, windowsVirtualKeyCode: number, modifiers, timestamp });
  };
  // As WebKit does it: the first mouse event is with the page, the ones behind it wait for its answer, and the key overtakes those. Chromium would keep a move back for its next
  // picture, and the key came to a free line.
  const first = steps[0][0] === 'move' ? steps.shift() : null;
  if (first) {
    await page.evaluate(() => { (window as any).__moved = new Promise(done => window.addEventListener('pointermove', done, { capture: true, once: true })).then(() => true); });
    void send(first);
    await page.evaluate(() => (window as any).__moved);
  }
  await Promise.all(steps.map(send));
  expect(await page.evaluate(() => (window as any).__late), 'the key was made long before it came').toBeGreaterThan(500);
}
for (const [what, gone, steps] of [
  ['Delete between press and release on paper', [], (line, other, paper) => [['down', paper, 0], ['key', 'Delete', 600], ['up', paper, 20]]],
  ['Delete before the whole click on paper', [], (line, other, paper) => [['move', paper, 0], ['key', 'Delete', 600], ['down', paper, 10], ['up', paper, 30]]],
  ['Delete inside the click on a line, before the one on paper', [], (line, other, paper) => [['down', other, 0], ['key', 'Delete', 900], ['up', other, 20], ['move', paper, 390], ['down', paper, 400], ['up', paper, 420]]],
  ['Delete between press and release on another line', [4], (line, other) => [['down', other, 0], ['key', 'Delete', 600], ['up', other, 20]]],
  ['Delete before the whole click on another line', [4], (line, other) => [['move', other, 0], ['key', 'Delete', 600], ['down', other, 10], ['up', other, 30]]],
  ['Delete and Undo before the click on another line', [], (line, other) => [['move', other, 0], ['key', 'Delete', 600], ['key', 'Undo', 700], ['down', other, 10], ['up', other, 30]]],
  ['Delete and Save before the click on another line', [4], (line, other) => [['move', other, 0], ['key', 'Delete', 600], ['key', 'Save', 700], ['down', other, 10], ['up', other, 30]]],
  // The other way round: chosen, Delete, then a click somewhere else that came first. Its object is not chosen any more, the clicked one it does not mean.
  ['a click on paper made after Delete came before it', [], (line, other, paper) => [['down', paper, 600], ['up', paper, 620], ['key', 'Delete', 0]]],
  ['a click on another line made after Delete came before it', [], (line, other) => [['down', other, 600], ['key', 'Delete', 0], ['up', other, 620]]],
] as [string, number[], (line: any, other: any, paper: any) => Step[]][]) {
  test(`the key came first, but was pressed last: ${what}`, async ({ page }, info) => {
    await start(page, info.outputPath('many.pdf'));
    const line = await place(page, 0, 1), other = await place(page, 0, 4), paper = await place(page, 0, ROWS - 1, 25);
    await choose(page, line);
    // The steps are stamped up to 2 s back, and none may lie before this click.
    await page.waitForTimeout(2_500);
    // Saved by the key itself: the file must hold the Delete pressed before it.
    const byKey = what.includes('Save') ? page.waitForEvent('download', { timeout: 30_000 }) : null;
    await outOfOrder(page, steps(line, other, paper));
    if (byKey) {
      const path = info.outputPath('by-key.pdf');
      await (await byKey).saveAs(path);
      expect(execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }), 'the file saved by the key').not.toContain(name(0, 4));
    }
    await page.waitForTimeout(3_000);
    expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual(gone.map(row => name(0, row)));
  });
}

// Another clock for the keys than for the mouse (a compositor, a remote control): such a stamp says nothing, the key counts for the click before it.
// Chromium cuts a stamp from before the page off at its start, so the page is older than the clock is behind.
for (const [clock, off] of [['20 s behind', -20_000], ['an hour ahead', 3_600_000]] as const) {
  test(`keys whose clock is ${clock} act on what was clicked last`, async ({ page }, info) => {
    await start(page, info.outputPath('many.pdf'));
    const line = await place(page, 0, 1), other = await place(page, 0, 4), paper = await place(page, 0, ROWS - 1, 25);
    const press = async () => {
      const cdp = await page.context().newCDPSession(page), now = await page.evaluate(() => performance.timeOrigin + performance.now());
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, timestamp: (now + off) / 1_000 });
      const late = await page.evaluate(() => (window as any).__late);
      expect(Math.abs(late + off), 'the stamp is the one given').toBeLessThan(5_000);
    };
    await page.waitForFunction(() => performance.now() > 22_000);
    await choose(page, line);
    await page.mouse.click(paper.x, paper.y);
    await press();
    await page.waitForTimeout(1_500);
    await choose(page, line);
    await page.mouse.click(other.x, other.y);
    await press();
    await page.waitForTimeout(2_000);
    expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([name(0, 4)]);
  });
}

// An ordinary Delete at an ordinary pace on a busy machine: the last mouse event was late, so the key waits a few frames for clicks it may have overtaken. Whatever the user does
// next in that time, the Delete counts (package of d849eb46f: Ctrl+C, Delete, Ctrl+V 150 or 300 ms later, and the old line stayed beside its copy).
for (const [what, gap] of [['Ctrl+C, Delete, Ctrl+V', 150], ['Ctrl+C, Delete, Ctrl+V', 300], ['Ctrl+X, Ctrl+V', 150], ['Delete, then the Insert button', 60]] as const) {
  test(`a Delete that waits counts though the user goes on: ${what} ${gap} ms later`, async ({ page, context }, info) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await start(page, info.outputPath('many.pdf'));
    const line = await place(page, 0, 1), insert = (await page.getByRole('button', { name: 'Insert', exact: true }).boundingBox())!;
    await choose(page, line);
    await page.waitForTimeout(1_500);
    // Pictures take 33 ms each, as on the busy machine.
    await page.evaluate(() => { const frame = window.requestAnimationFrame; window.requestAnimationFrame = run => window.setTimeout(() => frame(run), 18) + 1e9; });
    const cdp = await context.newCDPSession(page), lateMouse = async () => {
      const now = await page.evaluate(() => performance.timeOrigin + performance.now());
      await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: line.x + 1, y: line.y, button: 'none', timestamp: (now - 400) / 1_000 });
    };
    if (what.startsWith('Ctrl+C')) { await page.keyboard.press('Control+c'); await page.waitForTimeout(400); }
    await lateMouse();
    await page.keyboard.press(what.startsWith('Ctrl+X') ? 'Control+x' : 'Delete');
    await page.waitForTimeout(gap);
    if (what.endsWith('Ctrl+V')) await page.keyboard.press('Control+v'); else await page.mouse.click(insert.x + insert.width / 2, insert.y + insert.height / 2);
    await page.waitForTimeout(3_000);
    await page.keyboard.press('Escape');
    const lines = async (file: string) => {
      const path = info.outputPath(file);
      await savedLines(page, path);
      return execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }).split(name(0, 1)).length - 1;
    };
    // Pasted, the copy has the same words: once, not twice.
    expect(await lines('after.pdf'), 'the old line is gone').toBe(what.endsWith('Ctrl+V') ? 1 : 0);
    const undo = page.getByRole('button', { name: 'Undo', exact: true });
    for (let step = 0; step < (what.endsWith('Ctrl+V') ? 2 : 1); step += 1) { await expect(undo).toBeEnabled(); await undo.click(); await page.waitForTimeout(1_500); }
    await expect(undo, 'one step for each').toBeDisabled();
    expect(await lines('undone.pdf'), 'and it is back').toBe(1);
  });
}

// A slow office machine: every key is late, every picture takes longer than a tenth of a second. But the mouse was still for two seconds, so nothing can have been overtaken
// (package of da47a10ae on one core: the Delete was lost in 13 of 24 rounds).
test('late keys act at once when the mouse was still: Ctrl+C, Delete, Ctrl+V on a slow machine', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page, info.outputPath('many.pdf'));
  await choose(page, await place(page, 0, 1));
  await page.waitForTimeout(2_000);
  await page.evaluate(() => { const frame = window.requestAnimationFrame; window.requestAnimationFrame = run => window.setTimeout(() => frame(run), 140) + 1e9; });
  const cdp = await context.newCDPSession(page), late = async (key: string, number: number, commands: string[] = []) => {
    const now = await page.evaluate(() => performance.timeOrigin + performance.now());
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key.length === 1 ? `Key${key.toUpperCase()}` : key, windowsVirtualKeyCode: number,
      modifiers: key.length === 1 ? 2 : 0, commands, timestamp: (now - 300) / 1_000 });
    await page.waitForTimeout(200);
  };
  await late('c', 67, ['copy']);
  await late('Delete', 46);
  await late('v', 86, ['paste']);
  await page.waitForTimeout(4_000);
  await page.keyboard.press('Escape');
  const path = info.outputPath('after.pdf');
  await savedLines(page, path);
  expect(execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' }).split(name(0, 1)).length - 1, 'the copy, and not the old line').toBe(1);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
});

// Delete, then paste, while the page is busy: Delete waits, the paste cannot. What was pasted must not be what Delete finds.
test('a Delete still waiting does not take what is pasted behind it', async ({ page, context }, info) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await start(page, info.outputPath('many.pdf'));
  const line = await place(page, 0, 1);
  await page.evaluate(() => navigator.clipboard.writeText('Pasted here'));
  await choose(page, line);
  await page.waitForTimeout(1_500);
  const cdp = await context.newCDPSession(page);
  await mouseJustNow(page, line);
  const made = await page.evaluate(() => performance.timeOrigin + performance.now()) - 1_000;
  await Promise.all([
    cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, timestamp: made / 1_000 }),
    cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'v', code: 'KeyV', windowsVirtualKeyCode: 86, modifiers: 2, commands: ['paste'], timestamp: (made + 200) / 1_000 }),
  ]);
  await page.waitForTimeout(3_000);
  expect((await editorState(page)).selection?.type, 'what was pasted is there and chosen').toBe('annotation');
  await page.keyboard.press('Escape');
  const path = info.outputPath('after.pdf');
  expect(await savedLines(page, path), 'the old line stays, too').toEqual([]);
  expect(execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })).toContain('Pasted here');
});

// One standstill after another: the time to wait runs out without certainty, and then nothing is deleted. The clock of the page is set on 130 ms with every frame.
test('a key that waits too long is dropped', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const line = await place(page, 0, 1);
  await choose(page, line);
  await page.waitForTimeout(500);
  await page.evaluate(() => {
    const w = window as any, clock = performance.now.bind(performance), frame = window.requestAnimationFrame;
    let ahead = 0;
    performance.now = () => clock() + ahead;
    window.requestAnimationFrame = run => (w.__standstills < 1_000 ? window.setTimeout(() => { run(performance.now()); }, 0) + 1e9 : frame(run));
    const next = () => { ahead += 130; w.__standstills += 1; if (w.__standstills < 1_000) requestAnimationFrame(next); };
    // From the key on, before the editor's own listeners see it.
    w.__onKey = () => { w.__onKey = null; w.__standstills = 0; requestAnimationFrame(next); };
  });
  const cdp = await page.context().newCDPSession(page);
  await mouseJustNow(page, line);
  const now = await page.evaluate(() => performance.timeOrigin + performance.now());
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, timestamp: (now - 300) / 1_000 });
  await page.waitForFunction(() => (window as any).__standstills >= 1_000, null, { timeout: 45_000 });
  await page.waitForTimeout(1_500);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
});

// Measurements have their own choice, and the measuring tools their own keys. Late keys were dropped there, because nothing was chosen.
test('late keys still end a dimension chain and delete a chosen measurement', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const cdp = await page.context().newCDPSession(page), late = async (key: string, number: number) => {
    const now = await page.evaluate(() => performance.timeOrigin + performance.now());
    await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key, code: key, windowsVirtualKeyCode: number, timestamp: (now - 400) / 1_000 });
  };
  await page.keyboard.press('Escape');
  await (await openToolbarPopover(page, 'Markup')).getByRole('button', { name: 'Dimension chain', exact: true }).click();
  const from = await place(page, 0, 0, -120), hits = page.locator('.oo-pdf-measure-hit');
  for (const x of [0, 80, 200]) { await page.mouse.click(from.x + x, from.y); await page.waitForTimeout(400); }
  await page.waitForTimeout(600);
  await late('Enter', 13);
  await expect(page.getByRole('button', { name: '1 measurement' }), 'the chain is ended').toBeVisible({ timeout: 15_000 });
  // It can be taken with the tool Select only.
  await selectPdfTool(page, 'Select');
  await expect(hits.first()).toBeAttached({ timeout: 15_000 });
  await page.mouse.click(from.x + 40, from.y);
  await expect(page.locator('.oo-pdf-measure-chip')).toBeVisible();
  await page.waitForTimeout(1_000);
  await late('Delete', 46);
  await expect(hits).toHaveCount(0, { timeout: 15_000 });
});

test('Shift+click that chooses nothing more leaves several chosen', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const first = await place(page, 0, 1), second = await place(page, 0, 3), paper = await place(page, 0, ROWS - 1, 25);
  await choose(page, first);
  await page.keyboard.down('Shift');
  await page.mouse.click(second.x, second.y);
  await expect.poll(async () => (await editorState(page)).selection?.type).toBe('multi');
  // A click with Shift the page gives no answer to: its gesture is dropped between press and release.
  await page.mouse.move(paper.x, paper.y);
  await page.mouse.down();
  await page.evaluate(() => document.querySelector('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-surface')!.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
  await page.mouse.up();
  await page.keyboard.up('Shift');
  await page.waitForTimeout(600);
  expect((await editorState(page)).selection?.type, 'both are still chosen').toBe('multi');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(1_500);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([name(0, 1), name(0, 3)]);
});

// Two ways a click on paper could leave the old choice standing, made here on purpose.
for (const key of ['Delete', 'x']) test(`a line that takes the focus again after a click on paper is not chosen for ${key === 'x' ? 'a letter' : key}`, async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const line = await place(page, 0, 1), paper = await place(page, 0, ROWS - 1, 25);
  await choose(page, line);
  await page.mouse.click(paper.x, paper.y);
  await expect.poll(async () => (await editorState(page)).selection).toBeNull();
  await page.waitForTimeout(300);
  await page.evaluate(name => (document.querySelector(`.oo-pdf-textbox[aria-label="PDF text: ${name}"]`) as HTMLElement).focus(), name(0, 1));
  await expect.poll(async () => (await editorState(page)).selection?.type, 'the focus chooses it again').toBe('text');
  await page.keyboard.press(key);
  await page.waitForTimeout(1_500);
  await expect(page.locator('.oo-pdf-viewport textarea')).toHaveCount(0);
  expect((await editorState(page)).selection).toBeNull();
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
});

// On the release package, 1 of 60: Delete waited out several standstills after a click on paper. Meanwhile its page was read again, the line chosen before took the focus
// back and chose itself, and that counted as the answer of the click.
for (const [what, on, steps] of [
  ['the click is long decided, Delete comes late', 'paper', null],
  ['Delete waits behind the click on paper', 'paper', (at: any) => [['down', at, 0], ['key', 'Delete', 600], ['up', at, 20]]],
  ['Delete waits behind the click on another line', 'line', (at: any) => [['down', at, 0], ['key', 'Delete', 600], ['up', at, 20]]],
] as [string, 'paper' | 'line', ((at: any) => Step[]) | null][]) {
  test(`the line chosen before takes the focus while Delete waits: ${what}`, async ({ page }, info) => {
    await start(page, info.outputPath('many.pdf'));
    const line = await place(page, 0, 1), at = on === 'paper' ? await place(page, 0, ROWS - 1, 25) : await place(page, 0, 4);
    await choose(page, line);
    await page.waitForTimeout(2_500);
    // Focused as soon as the key is there, before the time it waits is over.
    await page.evaluate(name => { (window as any).__onKey = () => { (window as any).__onKey = null; setTimeout(() => {
      (document.querySelector(`.oo-pdf-textbox[aria-label="PDF text: ${name}"]`) as HTMLElement).focus(); (window as any).__focused = true; }, 40); }; }, name(0, 1));
    if (steps) await outOfOrder(page, steps(at));
    else {
      await page.mouse.click(at.x, at.y);
      await expect.poll(async () => (await editorState(page)).selection).toBeNull();
      await page.waitForTimeout(900);
      const cdp = await page.context().newCDPSession(page);
      await mouseJustNow(page, at);
      const now = await page.evaluate(() => performance.timeOrigin + performance.now());
      await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'Delete', code: 'Delete', windowsVirtualKeyCode: 46, timestamp: (now - 400) / 1_000 });
    }
    await expect.poll(() => page.evaluate(() => (window as any).__focused)).toBe(true);
    await page.waitForTimeout(2_500);
    // Once more: what stands there now is not the old choice either.
    await page.keyboard.press('Delete');
    await page.waitForTimeout(1_500);
    expect((await savedLines(page, info.outputPath('after.pdf'))).filter(gone => gone !== name(0, 4) || on === 'paper')).toEqual([]);
  });
}

// The first click waits for its page to be read. A second press elsewhere, handled at once, was still down when the first was played: together they drew a frame, and Delete
// took every line in it (13 lines on the release package).
async function heldClickOnSecondPage(page: Page, path: string) {
  await start(page, path, { read: false, delay: 5_000 });
  const box = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 420);
  await page.waitForTimeout(300);
  const line = await place(page, 1, 2);
  await page.mouse.click(line.x, line.y);
  await expect(page.locator('.oo-pdf-press-pending'), 'the click waits').toHaveCount(1);
  return line;
}
// Or the second click was over altogether when the first was played, 12 ms after it: the line was chosen again, and Delete took it.
for (const how of ['while the button is down', 'after a whole click'] as const) for (const on of ['paper of a page read already', 'the grey'] as const) {
  test(`a click still waiting is not played ${how} on ${on}`, async ({ page }, info) => {
    test.setTimeout(120_000);
    await heldClickOnSecondPage(page, info.outputPath('many.pdf'));
    const paper = await place(page, 0, ROWS - 1, 25), at = on === 'the grey' ? { x: paper.x - 160, y: paper.y } : paper;
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    if (how === 'while the button is down') await page.waitForTimeout(6_500);
    await page.mouse.up();
    // Till the page of the first click is read.
    await page.waitForTimeout(how === 'while the button is down' ? 1_000 : 7_500);
    expect((await editorState(page)).selection).toBeNull();
    await page.keyboard.press('Delete');
    await page.waitForTimeout(1_500);
    expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
  });
}
test('a click still waiting is played though a button beside the page is pressed meanwhile', async ({ page }, info) => {
  test.setTimeout(120_000);
  await heldClickOnSecondPage(page, info.outputPath('many.pdf'));
  await page.getByRole('button', { name: 'Properties', exact: true }).click();
  await expect(page.locator(`.oo-pdf-textbox.is-selected[aria-label="PDF text: ${name(1, 2)}"]`)).toHaveCount(1, { timeout: 15_000 });
});
// It does not open the line for writing, as before: both presses wait, and only the last is played, as a click.
test('a double click on a line whose page is still being read chooses it', async ({ page }, info) => {
  test.setTimeout(120_000);
  const line = await heldClickOnSecondPage(page, info.outputPath('many.pdf'));
  await page.mouse.dblclick(line.x, line.y);
  await expect(page.locator(`.oo-pdf-textbox.is-selected[aria-label="PDF text: ${name(1, 2)}"]`)).toHaveCount(1, { timeout: 20_000 });
});

test('F2 opens a line that got the focus without a click or key, as from a screen reader', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const paper = await place(page, 0, ROWS - 1, 25);
  for (const row of [1, 3]) {
    await page.mouse.click(paper.x, paper.y);
    await expect.poll(async () => (await editorState(page)).selection).toBeNull();
    await page.waitForTimeout(300);
    await page.evaluate(name => (document.querySelector(`.oo-pdf-textbox[aria-label="PDF text: ${name}"]`) as HTMLElement).focus(), name(0, row));
    await page.keyboard.press('F2');
    await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue(name(0, row));
    await page.keyboard.press('Escape');
    await page.keyboard.press('Escape');
  }
});

test('a click whose gesture the page dropped before the release takes the old choice back', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const line = await place(page, 0, 1), paper = await place(page, 0, ROWS - 1, 25);
  await choose(page, line);
  await page.mouse.move(paper.x, paper.y);
  await page.mouse.down();
  await page.evaluate(() => document.querySelector('.oo-pdf-sheet[data-page-index="0"] .oo-pdf-page-surface')!.dispatchEvent(new PointerEvent('pointercancel', { pointerId: 1, bubbles: true })));
  await page.mouse.up();
  await page.waitForTimeout(500);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(1_500);
  expect((await editorState(page)).selection).toBeNull();
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
});

test('what the keyboard chooses after a click on paper is chosen for the keys', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const line = await place(page, 0, 1), paper = await place(page, 0, ROWS - 1, 25);
  await choose(page, line);
  await page.mouse.click(paper.x, paper.y);
  await page.waitForTimeout(400);
  await page.keyboard.press('Control+a');
  await expect.poll(async () => (await editorState(page)).selection?.type).toBe('multi');
  await page.keyboard.press('Delete');
  await page.waitForTimeout(1_500);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual(Array.from({ length: ROWS }, (_, row) => name(0, row)));
});

// A release that never comes must not leave the keys waiting for ever.
for (const lost of ['blur', 'visibilitychange', 'lostpointercapture'] as const) {
  test(`the button held down when the window goes (${lost}): the next Delete works`, async ({ page }, info) => {
    await start(page, info.outputPath('many.pdf'));
    const other = await place(page, 0, 4);
    await page.mouse.move(other.x, other.y);
    await page.mouse.down();
    await page.evaluate(lost => {
      if (lost === 'blur') window.dispatchEvent(new Event('blur'));
      else if (lost === 'lostpointercapture') document.querySelector('.oo-pdf-viewport .oo-pdf-textbox')!.dispatchEvent(new PointerEvent('lostpointercapture', { pointerId: 1, bubbles: true }));
      else {
        Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
        document.dispatchEvent(new Event('visibilitychange', { bubbles: true }));
        delete (document as any).visibilityState;
      }
    }, lost);
    await page.waitForTimeout(100);
    await page.keyboard.press('Delete');
    await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 10_000 });
    await page.mouse.up();
    await page.waitForTimeout(1_500);
    expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([name(0, 4)]);
  });
}

test('with rulers and guides switched on, too, a key does not meet the old choice', async ({ page }, info) => {
  test.setTimeout(120_000);
  await start(page, info.outputPath('many.pdf'), { read: false });
  const menu = await openToolbarPopover(page, 'Guides');
  for (const name of ['Rulers', 'Drawing guides']) await menu.getByRole('button', { name, exact: true }).click();
  await page.keyboard.press('Escape');
  const first = await place(page, 0, 1);
  await choose(page, first);
  await page.keyboard.press('End');
  await page.waitForTimeout(120);
  const at = await place(page, last, ROWS - 1, 25);
  await page.mouse.click(at.x, at.y);
  await expect(page.locator('.oo-pdf-press-pending'), 'the click is held').toBeVisible({ timeout: 3_000 });
  await page.keyboard.press('Delete');
  await expect(page.locator('.oo-pdf-press-pending')).toHaveCount(0, { timeout: 30_000 });
  await page.waitForTimeout(1_500);
  expect((await editorState(page)).selection).toBeNull();
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
});

test('a click on what is chosen, and Ctrl+click, keep the choice for the next key', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const first = await place(page, 0, 1), second = await place(page, 0, 3), third = await place(page, 0, 5);
  await choose(page, first);
  await page.keyboard.down('Control');
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up('Control');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 20_000 });
  await page.waitForTimeout(1_000);
  // At once after the click, on a page long read: no wait to be felt.
  await page.mouse.click(third.x, third.y);
  await page.keyboard.press('Delete');
  await page.waitForTimeout(2_000);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([name(0, 1), name(0, 3), name(0, 5)]);
});

// The second net: whatever happens to a click, nobody means an object whose page is out of sight once something was clicked in the view.
test('Delete and Cut leave alone what lies on a page out of sight after a click in the view; Select all still works', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const box = (await page.locator('.oo-pdf-viewport').boundingBox())!;
  await page.keyboard.press('End');
  await page.waitForTimeout(800);
  // The middle button takes nothing back: the choice stays, and is left behind.
  await page.mouse.click(box.x + 30, box.y + box.height / 2, { button: 'middle' });
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+x');
  await page.waitForTimeout(1_500);
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeDisabled();
  await page.keyboard.press('Control+a');
  await expect.poll(async () => (await editorState(page)).selection?.type).toBe('multi');
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled({ timeout: 20_000 });
  await page.waitForTimeout(1_500);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual(Array.from({ length: ROWS }, (_, row) => name(last, row)));
});

test('the same line taking focus again after a middle click stays out of reach of Delete', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const line = page.locator(`.oo-pdf-textbox[aria-label="PDF text: ${name(0, 1)}"]`);
  const view = page.locator('.oo-pdf-viewport');
  // Just beyond the first sheet: its lines are still mounted, as when a reread restores focus.
  await view.evaluate(node => {
    node.scrollTop += node.querySelector('.oo-pdf-sheet')!.getBoundingClientRect().bottom - node.getBoundingClientRect().top + 40;
  });
  const box = (await view.boundingBox())!;
  await page.mouse.click(box.x + 30, box.y + box.height / 2, { button: 'middle' });
  await line.evaluate((node: HTMLElement) => { node.blur(); node.focus({ preventScroll: true }); });
  await expect(line).toBeFocused();
  await expect(line).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.oo-pdf-sheet').first()).not.toBeInViewport();
  await page.keyboard.press('Delete');
  await page.waitForTimeout(1_500);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([]);
});

test('a double click on a line opens it for writing and leaves it chosen', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const other = await place(page, 0, 4);
  await page.mouse.dblclick(other.x, other.y);
  await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue(name(0, 4), { timeout: 10_000 });
  await page.waitForTimeout(1_000);
  expect((await editorState(page)).selection?.type).toBe('text');
  await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveCount(1);
});

test('a key of an input method opens the line, and only the input method writes', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  await page.waitForTimeout(500);
  const cdp = await page.context().newCDPSession(page);
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 229 });
  const field = page.locator('.oo-pdf-viewport textarea:focus');
  await expect(field).toHaveValue(name(0, 1));
  await page.waitForTimeout(500);
  await expect(field, 'nothing written by the editor').toHaveValue(name(0, 1));
  await cdp.send('Input.insertText', { text: 'a' });
  await expect(field, 'once, at the end').toHaveValue(`${name(0, 1)}a`);
});

// A click on one shape of a group chooses all of it, more than was clicked: that is what the next key acts on.
test('a click on one shape of a group chooses the group for the next key', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const draw = async (row: number) => {
    await selectPdfTool(page, 'Rect');
    const a = await place(page, 0, 0, -150 + row * 60), b = { x: a.x + 80, y: a.y + 35 };
    await page.mouse.move(a.x, a.y);
    await page.mouse.down();
    await page.mouse.move(b.x, b.y, { steps: 5 });
    await page.mouse.up();
    await page.waitForTimeout(900);
    return { x: a.x + 2, y: a.y + 17 };
  };
  const first = await draw(0), second = await draw(1);
  await selectPdfTool(page, 'Select');
  await page.keyboard.press('Escape');
  await page.mouse.click(first.x, first.y);
  await page.keyboard.down('Shift');
  await page.mouse.click(second.x, second.y);
  await page.keyboard.up('Shift');
  await page.keyboard.press('Control+g');
  await page.waitForTimeout(1_500);
  await page.keyboard.press('Escape');
  await page.mouse.click(first.x, first.y);
  await expect.poll(async () => (await editorState(page)).selection?.type).toBe('multi');
  await page.waitForTimeout(1_000);
  const left = () => page.locator('.oo-pdf-object.type-rect').evaluateAll(shapes => shapes.map(shape => shape.getBoundingClientRect().x)), before = await left();
  expect(before).toHaveLength(2);
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await left()).every((x, index) => x - before[index] > 3), { timeout: 10_000 }).toBe(true);
  // A second click inside the chosen group chooses that one shape, and the key moves only it.
  await page.waitForTimeout(1_000);
  await page.mouse.click(second.x + 20, second.y);
  await page.waitForTimeout(1_000);
  expect((await editorState(page)).selection?.type).toBe('annotation');
  const between = await left();
  await page.keyboard.press('Shift+ArrowRight');
  await expect.poll(async () => (await left()).filter((x, index) => x - between[index] > 3).length, { timeout: 10_000 }).toBe(1);
});

test('letters typed right after a click on another line go into that line', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  const other = await place(page, 0, 4);
  await page.mouse.click(other.x, other.y);
  await page.keyboard.type('abc');
  await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue(`${name(0, 4)}abc`, { timeout: 10_000 });
});

// outOfOrder sends keys made two seconds ago. They must be newer than the click that selected the first line.
async function chosenBeforeStall(page: Page, path: string) {
  await start(page, path);
  const chosenAt = await page.evaluate(() => performance.now());
  await page.waitForFunction(at => performance.now() > at + 2_000, chosenAt);
  await mouseJustNow(page, await place(page, 0, 1));
}

test('a late letter opens the chosen line at once when the mouse was still', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  await page.waitForTimeout(1_500);
  const cdp = await page.context().newCDPSession(page);
  const now = await page.evaluate(() => {
    (window as any).__holdFrames = true;
    return performance.timeOrigin + performance.now();
  });
  await cdp.send('Input.dispatchKeyEvent', { type: 'rawKeyDown', key: 'a', code: 'KeyA', windowsVirtualKeyCode: 65, timestamp: (now - 300) / 1_000 });
  const typed = await page.evaluate(() => (document.activeElement as HTMLTextAreaElement)?.value);
  await page.evaluate(() => (window as any).__letFramesGo());
  expect(typed).toBe(`${name(0, 1)}a`);
});

test('a late letter overtaking a click on paper never reaches the old line in the saved file', { tag: '@critical' }, async ({ page }, info) => {
  await chosenBeforeStall(page, info.outputPath('many.pdf'));
  const paper = await place(page, 0, ROWS - 1, 25);
  const saved = page.waitForEvent('download', { timeout: 12_000 });
  await outOfOrder(page, [['key', 'x', 170], ['down', paper, 0], ['up', paper, 20], ['key', 'Save', 220]]);
  const path = info.outputPath('after.pdf');
  await (await saved).saveAs(path);
  const text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
  expect(text).toContain(name(0, 1));
  expect(text).not.toContain('x');
});

test('late letters open the line clicked before them and stay in typing order', async ({ page }, info) => {
  await chosenBeforeStall(page, info.outputPath('many.pdf'));
  const other = await place(page, 0, 4);
  await outOfOrder(page, [['key', 'a', 100], ['key', 'b', 110], ['down', other, 0], ['up', other, 20], ['key', 'c', 120]]);
  await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue(`${name(0, 4)}abc`);
  await page.keyboard.type('de');
  await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue(`${name(0, 4)}abcde`);
});

test('letters typed while a new text box opens stay together', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  await selectPdfTool(page, 'Text');
  const paper = await place(page, 0, ROWS - 1, 25);
  await page.mouse.click(paper.x, paper.y);
  await page.keyboard.type('abcde');
  await expect(page.locator('.oo-pdf-viewport textarea:focus')).toHaveValue('abcde');
});

test('Undo behind a discarded Delete leaves the earlier edit in the saved file', async ({ page }, info) => {
  await start(page, info.outputPath('many.pdf'));
  await page.keyboard.press('Delete');
  await expect(page.getByRole('button', { name: 'Undo', exact: true })).toBeEnabled();
  for (const worker of page.workers()) if (/pdfium-worker/u.test(worker.url())) {
    await worker.evaluate(() => { (globalThis as any).__fernworkPdfTestInspectionDelayMs = 1_500; });
  }
  await page.keyboard.press('End');
  await expect(page.locator(`.oo-pdf-sheet[data-page-index="${last}"] .oo-pdf-page-surface`)).toBeInViewport();
  const line = await place(page, last, 4), paper = await place(page, last, ROWS - 1, 25);
  await page.mouse.click(line.x, line.y);
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+z');
  await expect(page.locator('.oo-pdf-press-pending')).toHaveCount(1);
  await page.mouse.click(paper.x, paper.y);
  expect(await savedLines(page, info.outputPath('after.pdf'))).toEqual([name(0, 1)]);
});

test('Save survives when a newer click discards a Delete waiting for an unread page', async ({ page }, info) => {
  await heldClickOnSecondPage(page, info.outputPath('many.pdf'));
  const paper = await place(page, 0, ROWS - 1, 25);
  const saved = page.waitForEvent('download', { timeout: 12_000 });
  await page.keyboard.press('Delete');
  await page.keyboard.press('Control+s');
  await expect(page.locator('.oo-pdf-press-pending')).toHaveCount(1);
  await page.mouse.click(paper.x, paper.y);
  const path = info.outputPath('kept.pdf');
  await (await saved).saveAs(path);
  const text = execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' });
  expect(text).toContain(name(0, 1));
  expect(text).toContain(name(1, 2));
});

test('Save includes a decided Delete when a newer click ends the wait', async ({ page }, info) => {
  await chosenBeforeStall(page, info.outputPath('many.pdf'));
  const paper = await place(page, 0, ROWS - 1, 25);
  await page.evaluate(() => { (window as any).__holdFrames = true; });
  const saved = page.waitForEvent('download', { timeout: 12_000 });
  await outOfOrder(page, [['key', 'Delete', 0], ['key', 'Save', 100], ['down', paper, 300], ['up', paper, 320]]);
  await page.evaluate(() => (window as any).__letFramesGo());
  const path = info.outputPath('kept.pdf');
  await (await saved).saveAs(path);
  expect(execFileSync('pdftotext', ['-layout', path, '-'], { encoding: 'utf8' })).not.toContain(name(0, 1));
});

test('Page Down, Page Up, End and Home pass a waiting Delete', async ({ page }, info) => {
  await chosenBeforeStall(page, info.outputPath('many.pdf'));
  await page.evaluate(() => { (window as any).__holdFrames = true; });
  await outOfOrder(page, [['key', 'Delete', 0]]);
  const top = () => page.locator('.oo-pdf-viewport').evaluate(view => view.scrollTop);
  const first = await top();
  await page.keyboard.press('PageDown');
  const second = await top();
  await page.keyboard.press('PageUp');
  expect(await top()).toBeLessThan(second);
  await page.keyboard.press('End');
  expect(await top()).toBeGreaterThan(second);
  await page.keyboard.press('Home');
  expect(await top()).toBeLessThanOrEqual(first + 1);
  await page.evaluate(() => (window as any).__letFramesGo());
});
