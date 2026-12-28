#!/usr/bin/env node
// The home page's PDF take: berg:work PDF in its Schliff interface (dark, round corners), the whole window, one
// continuous session with the sample PDF – the heading moved, the meeting table of the room plan and its label
// picked up together and moved, the heading retyped. Run it against a local web build of apps/bergwork-pdf (`npm run build:web
// -w @bergwork/pdf`, then any static server on apps/bergwork-pdf/dist):
//
//   node sites/bergwork/media/capture-pdf-schliff.mjs [app-url] [out-dir] [--theme=dark|light]
//
// PLAYWRIGHT_PATH names playwright's index.mjs, PLAYWRIGHT_CHROMIUM a Chromium (headless shell is enough).
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cursorOverlay } from './pointer.mjs';
import { pdfReady } from './pdf-ready.mjs';
import { recordPdfTake } from './pdf-take.mjs';
import { encodeFrames, sessionPace, videoSeconds } from './video.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const { chromium } = await import(process.env.PLAYWRIGHT_PATH || 'playwright');
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const [url = 'http://127.0.0.1:5321/', outArg = path.join(here, '..', 'src', 'media')] = args;
const out = path.resolve(outArg);
const theme = process.argv.find((arg) => arg.startsWith('--theme='))?.slice(8) || 'light';
const tone = theme === 'dark' ? '-dark' : '';
const name = `pdf-schliff${tone}`;

const browser = await chromium.launch({ headless: true, ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}) });
const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 1.5, colorScheme: theme, locale: 'en-US' });
await context.addInitScript((t) => localStorage.setItem('bergwork.appearance', JSON.stringify({ theme: t, corners: 'round' })), theme);
await context.addInitScript(cursorOverlay);
const page = await context.newPage();
const problems = [];
page.on('pageerror', (error) => problems.push(String(error)));
await page.goto(`${url}?sample`);
// Edit PDF stays disabled until the editing engine has loaded.
await page.waitForFunction(() => { const b = document.querySelector('button[aria-label="Edit PDF"]'); return b && !b.disabled; }, null, { timeout: 120000 });
await page.waitForTimeout(800);
if (!await pdfReady(page)) problems.push('open: the page never stood sharp and still');

// Frames are grabbed sharp but only a few per second, so the session runs several times slower than a hand would
// and is played back faster (`sessionPace`): brisk, never jumpy.
const clip = { x: 0, y: 0, width: 1280, height: 800 };
const frames = path.join(out, `.frames-${name}`);
const { slow, speed } = await sessionPace(page, clip, { scale: 1.5, quality: 88 });
const take = await recordPdfTake(page, { slow, clip, scale: 1.5, quality: 88, frames, switchOn: true, rest: { x: 1060, y: 470 } });
problems.push(...take.problems);
const { list, clock } = take;
await page.screenshot({ path: path.join(out, `.${name}-end.png`) });
await browser.close();
const length = encodeFrames(list, {
  t0: clock.t0, cuts: clock.cuts, speed, width: 1920,
  mp4: path.join(out, `${name}.mp4`), poster: path.join(out, `pdf-schliff-poster${tone}.jpg`), posterAt: 1,
});
rmSync(frames, { recursive: true, force: true });
// Where every press and release landed in the take, for `pointer-frames.mjs` (not published).
const timing = { t0: clock.t0, cuts: clock.cuts, speed, end: list.at(-1).at + 600 };
writeFileSync(path.join(out, `.${name}-marks.json`), JSON.stringify({ clip, width: 1920,
  marks: take.marks.map((mark) => ({ ...mark, video: videoSeconds(mark.at, timing) })) }, null, 1));
console.log(`${name}.mp4: ${length.toFixed(1)} s, ${list.length} frames`);
console.log(problems.length ? problems.join('\n') : 'capture-pdf-schliff: ok');
