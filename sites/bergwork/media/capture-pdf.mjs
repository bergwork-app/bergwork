#!/usr/bin/env node
// Captures the /pdf/ media of bergwork.app from a web build of berg:work PDF (headless Chromium, 1280 × 800 at 2×,
// light appearance, en-US), as listed in content/media.json: small screenshots cropped to what each one explains, and
// one short take of moving and editing objects. Run it against a local web build of apps/bergwork-pdf as it is on
// `main` (`npm ci` at the root, `npm run build:web -w @bergwork/pdf`, any static server on apps/bergwork-pdf/dist):
//
//   node sites/bergwork/media/capture-pdf.mjs [app-url] [out-dir] [--theme=light|dark] [--no-video] [--only=name,name] [--debug=<dir>]
//
// `?sample` opens the sample (scripts/fixtures/smoke.pdf, shown as “Office move report.pdf”); the scan for OCR comes in
// through the app's file input. PLAYWRIGHT_PATH names playwright's index.mjs, PLAYWRIGHT_CHROMIUM a Chromium (the
// headless shell is enough). --debug also saves the whole window of every picture there.
import { execFileSync } from 'node:child_process';
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cursorOverlay } from './pointer.mjs';
import { pdfReady } from './pdf-ready.mjs';
import { recordPdfTake } from './pdf-take.mjs';
import { encodeFrames, sessionPace, videoSeconds } from './video.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const [url = 'http://127.0.0.1:5321/', target = path.join(here, '..', 'src', 'media')] = args;
const out = path.resolve(target); // ffmpeg reads the frame list from its own folder
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = option('only')?.split(',');
const debug = option('debug');
const theme = option('theme') ?? 'light';
const tone = theme === 'dark' ? '-dark' : '';
const want = (name) => !only || only.includes(name);
const scan = path.join(repo, 'apps/bergwork-pdf/scripts/fixtures/scanned-page.pdf');
// The picture for replacing and cropping: the site's own mine-dusk illustration (the sample itself has none).
const picture = path.join(repo, 'sites/bergwork/src/assets/img/mine-dusk@1440.jpg');
mkdirSync(out, { recursive: true });
if (debug) mkdirSync(debug, { recursive: true });

const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}) });
const problems = [];

async function open({ file = null, video = false } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, colorScheme: theme, locale: 'en-US' });
  await context.addInitScript((t) => localStorage.setItem('bergwork.appearance', JSON.stringify({ theme: t, corners: 'round' })), theme);
  if (video) await context.addInitScript(cursorOverlay);
  const page = await context.newPage();
  page.on('pageerror', (error) => problems.push(String(error)));
  if (file) {
    await page.goto(url);
    const input = page.locator('input[type=file][accept*="pdf"], input[type=file]').first();
    await input.waitFor({ state: 'attached', timeout: 60000 });
    await page.waitForTimeout(800);
    await input.setInputFiles(file);
  } else {
    await page.goto(`${url}?sample`);
  }
  // Edit PDF stays disabled until the editing engine has loaded.
  await page.waitForFunction(() => { const b = document.querySelector('button[aria-label="Edit PDF"]'); return b && !b.disabled; }, null, { timeout: 120000 });
  await page.waitForTimeout(800);
  if (!await pdfReady(page)) problems.push('open: the page never stood sharp and still');
  return { context, page };
}

/** Screenshot of one region (CSS pixels), saved as WebP (`width` scales it down); with --debug also the whole window. */
async function shot(page, name, clip, width = 0) {
  const box = { x: Math.max(0, Math.round(clip.x)), y: Math.max(0, Math.round(clip.y)) };
  box.width = Math.min(1280 - box.x, Math.round(clip.width));
  box.height = Math.min(800 - box.y, Math.round(clip.height));
  if (!await pdfReady(page)) problems.push(`${name}: the page never stood sharp and still`);
  if (debug) await page.screenshot({ path: path.join(debug, `${name}.png`), scale: 'css' });
  const png = path.join(out, `.${name}${tone}.png`);
  await page.screenshot({ path: png, clip: box });
  execFileSync('magick', [png, ...(width ? ['-resize', `${width}x`] : []), '-quality', '82', path.join(out, `${name}${tone}.webp`)]);
  rmSync(png);
  console.log(`${name}: ${box.width * 2} × ${box.height * 2}`);
}

/** Visible buttons on screen (CSS px boxes keyed by position), to find what a click opened. */
const visibleButtons = (page) => page.evaluate(() => [...document.querySelectorAll('button, [role=menuitem]')].map((el) => el.getBoundingClientRect())
  .filter((r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.top < innerHeight).map((r) => ({ x: r.x, y: r.y, width: r.width, height: r.height })));

/** Clicks `opener` and returns a clip around the menu it opens (the new buttons, the menu's padding) and the opener. */
async function openMenu(page, opener, { margin = 16, pad = 8 } = {}) {
  const key = (r) => `${Math.round(r.x)},${Math.round(r.y)},${Math.round(r.width)}`;
  const before = new Set((await visibleButtons(page)).map(key));
  await opener.click();
  await page.waitForTimeout(700);
  const added = (await visibleButtons(page)).filter((r) => !before.has(key(r)));
  if (!added.length) throw new Error('no menu opened');
  const b = await opener.boundingBox();
  const x0 = Math.min(b.x, ...added.map((r) => r.x - pad)) - margin, y0 = Math.min(b.y, ...added.map((r) => r.y - pad)) - margin;
  const x1 = Math.max(b.x + b.width, ...added.map((r) => r.x + r.width + pad)) + margin, y1 = Math.max(b.y + b.height, ...added.map((r) => r.y + r.height + pad)) + margin;
  return { x: x0, y: y0, width: x1 - x0, height: y1 - y0 };
}

/** The tool drawer at the left (rail and panel). */
async function drawerBox(page) {
  return page.evaluate(() => {
    let el = document.querySelector('.oo-pdf-drawer-tool');
    while (el && el.getBoundingClientRect().width < 300) el = el.parentElement;
    const r = el.getBoundingClientRect();
    return { x: r.x, y: r.y, width: r.width, height: r.height };
  });
}
const drawerTool = (page, name) => page.locator(`button.oo-pdf-drawer-tool[title="${name}"]`).first();

const editMode = async (page) => {
  await page.getByRole('button', { name: 'Edit PDF', exact: true }).first().click();
  await page.waitForTimeout(900);
};
async function drag(page, from, to, steps = 18) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(to.x, to.y, { steps });
  await page.mouse.up();
}

async function slot(name, run) {
  if (!want(name)) return;
  try { await run(); } catch (error) { problems.push(`${name}: ${String(error.message || error).split('\n')[0]}`); }
}

// Exact values: the meeting table of the room plan selected, with handles, rotation and its position and size.
await slot('pdf-precise', async () => {
  const { context, page } = await open();
  await editMode(page);
  await page.mouse.click(640, 640);
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Properties', exact: true }).first().click();
  await page.waitForTimeout(900);
  // The meeting table with its handles and Edit path points, and Position & size at the foot of the Properties panel.
  await shot(page, 'pdf-precise', { x: 330, y: 300, width: 940, height: 420 });
  await context.close();
});

// Select many: a marquee over the table picks its 20 cells and 4 rules at once.
await slot('pdf-select-many', async () => {
  const { context, page } = await open();
  await editMode(page);
  await drag(page, { x: 372, y: 336 }, { x: 900, y: 452 });
  await page.waitForTimeout(800);
  await shot(page, 'pdf-select-many', { x: 360, y: 240, width: 910, height: 480 });
  await context.close();
});

// The text bar alone, over the selected heading on the empty stretch above the table: the strip in the typeset example of
// the home page and /pdf/ (684 × 140, copied to src/assets/img/home/pdf-edit[-dark].webp).
await slot('pdf-edit', async () => {
  const { context, page } = await open();
  await editMode(page);
  await drag(page, { x: 430, y: 205 }, { x: 430, y: 313 });
  await page.waitForTimeout(900);
  await page.mouse.move(1150, 640);
  await page.waitForTimeout(500);
  const bar = await page.locator('.oo-pdf-mini-toolbar').first().boundingBox();
  await shot(page, 'pdf-edit', { x: bar.x - 21, y: bar.y - 3, width: 435, height: 89 }, 684);
  await context.close();
});

// Find and replace (Ctrl+H): every match of a word in the whole document, one by one or all at once.
await slot('pdf-replace', async () => {
  const { context, page } = await open();
  await page.keyboard.press('Control+h');
  const dialog = page.getByRole('dialog', { name: 'Find and replace' });
  await dialog.getByLabel('Find', { exact: true }).fill('Saturday');
  await dialog.getByLabel('Replace with').fill('Monday');
  await dialog.getByText(/1 of \d+ · Page \d+/).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1200);
  const box = await dialog.boundingBox();
  const hit = await page.locator('.oo-pdf-search-hit.is-active').first().boundingBox();
  if (!hit) problems.push('pdf-replace: the match is not on screen');
  // The window and the match on the page beside it.
  const x0 = Math.min(box.x - 24, hit ? hit.x - 60 : box.x), x1 = Math.max(box.x + box.width + 24, hit ? hit.x + hit.width + 60 : 0);
  await shot(page, 'pdf-replace', { x: x0, y: box.y - 24, width: x1 - x0, height: box.height + 48 });
  await context.close();
});

/** Puts the picture on page 2 with its middle at `at` (CSS px on screen), selected in Edit PDF. */
async function placePicture(page, at) {
  await page.locator('[data-page-id]').nth(1).evaluate((sheet) => sheet.scrollIntoView({ block: 'start' }));
  await page.waitForTimeout(600);
  if (at.scroll) { await page.mouse.move(640, 450); await page.mouse.wheel(0, at.scroll); }
  await page.waitForTimeout(700);
  await page.locator('input[type="file"][accept^="image/"]').first().setInputFiles(picture);
  await page.getByText('Click a page to place the image.', { exact: true }).waitFor();
  const sheet = await page.locator('[data-page-id]').nth(1).boundingBox();
  await page.mouse.click(sheet.x + sheet.width * at.across, at.y);
  const image = page.locator('.oo-pdf-object.type-image').first();
  await image.waitFor();
  await page.waitForTimeout(1200);
  return image;
}

// Replace a picture: its menu with Crop and Replace picture…, the picture beside it, its toolbar above.
await slot('pdf-picture', async () => {
  const { context, page } = await open();
  const image = await placePicture(page, { across: 0.3, y: 310, scroll: 85 });
  const box = await image.boundingBox();
  await page.mouse.click(box.x + box.width - 14, box.y + 14, { button: 'right' });
  const item = page.getByRole('menuitem', { name: 'Replace picture…', exact: true });
  await item.waitFor();
  await item.hover();
  await page.waitForTimeout(500);
  const menu = await page.getByRole('menu').last().boundingBox();
  const bar = await page.locator('.oo-pdf-mini-toolbar').first().boundingBox().catch(() => null);
  const top = Math.min(box.y, menu.y, bar?.y ?? box.y) - 14;
  // Below the picture the menu goes on: the clip ends between two of its lines.
  const rows = await Promise.all((await page.getByRole('menuitem').all()).map((row) => row.boundingBox()));
  const bottom = Math.min(...rows.filter(Boolean).map((row) => row.y + row.height).filter((y) => y > box.y + box.height + 8)) + 2;
  const x0 = Math.min(box.x, bar?.x ?? box.x) - 24, x1 = Math.max(menu.x + menu.width, bar ? bar.x + bar.width : 0) + 24;
  await shot(page, 'pdf-picture', { x: x0, y: top, width: x1 - x0, height: bottom - top });
  await context.close();
});

// Crop: the frame with its eight grips; the bar always stands at the foot of the window, so the picture goes right above it.
await slot('pdf-crop', async () => {
  const { context, page } = await open();
  const image = await placePicture(page, { across: 0.5, y: 570 });
  const box = await image.boundingBox();
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { button: 'right' });
  await page.getByRole('menuitem', { name: 'Crop', exact: true }).click();
  const bar = page.getByRole('toolbar', { name: 'Crop picture' });
  await bar.waitFor();
  await page.waitForTimeout(700);
  for (const [grip, dx, dy] of [['se', -0.12, -0.14], ['nw', 0.3, 0.1]]) {
    const handle = await page.locator(`.oo-picture-crop-frame [data-grip="${grip}"]`).boundingBox();
    const from = { x: handle.x + handle.width / 2, y: handle.y + handle.height / 2 };
    await drag(page, from, { x: from.x + box.width * dx, y: from.y + box.height * dy });
    await page.waitForTimeout(400);
  }
  const foot = await bar.boundingBox();
  const x0 = Math.min(box.x, foot.x) - 60, x1 = Math.max(box.x + box.width, foot.x + foot.width) + 60;
  await shot(page, 'pdf-crop', { x: x0, y: box.y - 26, width: x1 - x0, height: foot.y + foot.height + 12 - box.y + 26 });
  await context.close();
});

// Insert: text, images, shapes, drawing, comments and a visible signature.
await slot('pdf-insert', async () => {
  const { context, page } = await open();
  const clip = await openMenu(page, page.getByRole('button', { name: 'Insert', exact: true }).first(), { margin: 24 });
  await shot(page, 'pdf-insert', clip);
  await context.close();
});

// Document tools: every whole-document tool.
await slot('pdf-tools', async () => {
  const { context, page } = await open();
  const clip = await openMenu(page, page.getByRole('button', { name: 'More document tools', exact: true }).first());
  // The menu scrolls: only what is on screen.
  await shot(page, 'pdf-tools', { ...clip, height: Math.min(clip.height, 640 - clip.y) });
  await context.close();
});

// Organise pages: the Pages panel with all four thumbnails, page 2 selected.
await slot('pdf-pages', async () => {
  const { context, page } = await open();
  await page.getByRole('button', { name: 'Pages', exact: true }).first().click();
  await page.waitForTimeout(1500);
  await page.locator('.oo-pdf-thumb').nth(1).click().catch(() => problems.push('pdf-pages: no thumbnail'));
  await page.waitForTimeout(800);
  const d = await drawerBox(page);
  await shot(page, 'pdf-pages', { x: d.x - 12, y: d.y - 12, width: d.width + 24, height: 440 });
  await context.close();
});

// Redact: every match of a name found and marked; export deletes the characters.
await slot('pdf-redaction', async () => {
  const { context, page } = await open();
  await page.getByRole('button', { name: 'Markup', exact: true }).first().click();
  await page.getByRole('menuitem', { name: /Redact/ }).or(page.getByRole('button', { name: /^Redact$/ })).first().click();
  await page.waitForTimeout(800);
  if (debug) await page.screenshot({ path: path.join(debug, 'pdf-redact-mode.png'), scale: 'css' });
  await page.getByRole('button', { name: /Find and redact/ }).first().click();
  const dialog = page.getByRole('dialog', { name: /Find and redact/ });
  await dialog.getByRole('searchbox').or(dialog.getByRole('textbox')).first().fill('Keller');
  await page.getByRole('button', { name: /Find matches/ }).click();
  await page.getByText(/matches? on \d+ page/).waitFor({ timeout: 30000 });
  await page.waitForTimeout(600);
  const box = await dialog.boundingBox();
  await shot(page, 'pdf-redaction-find', { x: box.x - 40, y: box.y - 30, width: box.width + 80, height: box.height + 60 });
  await page.getByRole('button', { name: /^Mark \d+ for redaction/ }).click();
  await page.waitForTimeout(1500);
  await dialog.getByRole('button', { name: 'Close' }).click().catch(() => page.keyboard.press('Escape'));
  await page.waitForTimeout(800);
  await page.mouse.move(640, 450);
  await page.mouse.wheel(0, 420);
  await page.waitForTimeout(600);
  await page.mouse.move(1200, 300);
  await page.waitForTimeout(1000);
  const line = await page.getByText(/marks? redacted on export/).first().boundingBox().catch(() => null);
  const y = line ? Math.max(90, Math.round(line.y) - 150) : 380;
  await shot(page, 'pdf-redaction', { x: 340, y, width: 600, height: 300 });
  await context.close();
});

// Sign: a handwritten mark (drawn, typed or an image) or a certificate signature, on the device.
await slot('pdf-sign', async () => {
  const { context, page } = await open();
  await page.getByRole('button', { name: 'Document tools', exact: true }).first().click();
  await page.waitForTimeout(600);
  await drawerTool(page, 'Sign').click();
  await page.waitForTimeout(1200);
  const d = await drawerBox(page);
  await shot(page, 'pdf-sign', { x: d.x - 12, y: d.y - 12, width: d.width + 24, height: 240 });
  await context.close();
});

// OCR: an image-only scan made searchable on the device.
await slot('pdf-ocr', async () => {
  const { context, page } = await open({ file: scan });
  await page.getByRole('button', { name: 'Document tools', exact: true }).first().click();
  await page.waitForTimeout(600);
  await drawerTool(page, 'OCR').click();
  await page.waitForTimeout(800);
  await page.getByRole('button', { name: 'Run OCR' }).click();
  const started = Date.now();
  await page.waitForTimeout(1000);
  await page.waitForFunction(() => /OCR done|OCR complete/i.test(document.body.innerText), null, { timeout: 180000 }).catch(() => problems.push('pdf-ocr: no “OCR done”'));
  console.log(`OCR took ${((Date.now() - started) / 1000).toFixed(1)} s`);
  await page.waitForTimeout(1200);
  const d = await drawerBox(page);
  await shot(page, 'pdf-ocr', { x: d.x - 12, y: d.y - 12, width: 760, height: 636 });
  await context.close();
});

// The take (media/pdf-take.mjs): in Edit PDF, move the heading, pick up the meeting table with its label and move it, then
// retype the heading – one continuous session. Frames are grabbed sharp at 2× but only ~5 per second, so the session
// runs several times slower than a hand would and is played back faster (`sessionPace`).
await slot('pdf-move-video', async () => {
  if (process.argv.includes('--no-video')) return;
  const { context, page } = await open({ video: true });
  await editMode(page);
  await page.mouse.move(1000, 520);
  await page.waitForTimeout(500);
  // The page with a little of the desk on both sides, the full height below the top islands.
  const sheet = await page.locator('[data-page-id]').first().boundingBox();
  const clip = { x: Math.round(sheet.x + sheet.width / 2 - 318), y: 108, width: 636, height: 692 };
  const frames = path.join(out, `.frames-pdf${tone}`);
  const { slow, speed } = await sessionPace(page, clip);
  const take = await recordPdfTake(page, { slow, clip, scale: 2, quality: 90, frames, switchOn: false, rest: { x: 1000, y: 520 } });
  problems.push(...take.problems);
  const { list, clock } = take;
  if (debug) await page.screenshot({ path: path.join(debug, 'pdf-move-end.png'), scale: 'css' });
  await context.close();
  const length = encodeFrames(list, {
    t0: clock.t0, cuts: clock.cuts, speed, width: 1000,
    mp4: path.join(out, `pdf-move${tone}.mp4`), poster: path.join(out, `pdf-move-poster${tone}.jpg`), posterAt: 1,
  });
  rmSync(frames, { recursive: true, force: true });
  // Where every press and release landed in the take, for `pointer-frames.mjs` (not published).
  const timing = { t0: clock.t0, cuts: clock.cuts, speed, end: list.at(-1).at + 600 };
  writeFileSync(path.join(out, `.pdf-move${tone}-marks.json`), JSON.stringify({ clip, width: 1000,
    marks: take.marks.map((mark) => ({ ...mark, video: videoSeconds(mark.at, timing) })) }, null, 1));
  console.log(`pdf-move.mp4: ${length.toFixed(1)} s, ${list.length} frames`);
});

await browser.close();
console.log(problems.length ? problems.join('\n') : `capture-pdf: media in ${out}`);
