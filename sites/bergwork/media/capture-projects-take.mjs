#!/usr/bin/env node
// Records the home page's Projects take (projects-take[-de].mp4 and its poster, 1600 × 1000): click a project, then Mail,
// Tasks, Calendar and Files. Same course and sample office as the app's tour clip “projects”
// (apps/bergwork-projects/scripts/tour-clips.mjs), which is only 960 px wide: too soft for the large stage in the hero.
//
//   node sites/bergwork/media/capture-projects-take.mjs <preview-url> [out-dir] [--lang=en|de]
//
// Playwright's recordVideo has CSS pixels only, so every frame is a page screenshot at 2×, scaled down to 1600. The page
// gets its time from the take (30 frames are one second, however long the screenshots need): clocks run right and the
// length does not depend on the load of the machine.
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const [url, out = path.join(here, '..', 'src', 'media')] = args;
if (!url) throw new Error('Give the address of the Projects preview');
const lang = process.argv.includes('--lang=de') ? 'de' : 'en';
const { chromium } = createRequire(process.env.PLAYWRIGHT_PACKAGE_JSON ?? path.join(here, '../../../package.json'))('playwright');
const FPS = 30, W = 1280, H = 800, WIDTH = 1600;
const START = Date.parse('2026-11-12T10:20:00+01:00');

/** Page time (Date) from the take, the pointer and its click ring. */
function stage(start) {
  const Real = Date, loaded = Real.now();
  let taken = null;
  const now = () => (taken === null ? start + Real.now() - loaded : taken);
  window.Date = class extends Real { constructor(...a) { if (a.length) super(...a); else super(now()); } static now() { return now(); } };
  const rings = [];
  let arrow;
  const at = (x, y) => { arrow.style.transform = `translate(${x - 5}px,${y - 3}px)`; };
  const install = () => {
    // The pointer rests longer in front of the camera than in the finished take: tooltips would flash up,
    // and a divider on its way would be black for a single frame.
    const quiet = document.createElement('style');
    quiet.textContent = '.app-tooltip { display: none !important; } .app-divider::after { background: none !important; }';
    document.documentElement.append(quiet);
    arrow = document.createElement('div');
    arrow.style.cssText = 'position:fixed;left:0;top:0;width:24px;height:24px;z-index:2147483647;pointer-events:none;transform:translate(-80px,-80px)';
    arrow.innerHTML = '<svg width="24" height="24" viewBox="0 0 24 24"><path d="M5 3l14 10.2-6.4.9L9.2 21z" fill="#fff" stroke="#141312" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.append(arrow);
    addEventListener('mousemove', (event) => at(event.clientX, event.clientY), true);
    addEventListener('mousedown', (event) => {
      const ring = document.createElement('div');
      ring.style.cssText = `position:fixed;left:${event.clientX - 16}px;top:${event.clientY - 16}px;width:32px;height:32px;border-radius:50%;background:rgba(140,180,245,.5);z-index:2147483646;pointer-events:none`;
      document.documentElement.append(ring);
      rings.push({ ring, since: now() });
    }, true);
  };
  if (document.documentElement) install(); else addEventListener('DOMContentLoaded', install);
  let base = null;
  window.__frame = (ms) => new Promise((done) => {
    base ??= now();
    taken = base + ms;
    for (const entry of [...rings]) {
      const t = Math.min(1, (taken - entry.since) / 450), ease = 1 - (1 - t) ** 3;
      entry.ring.style.transform = `scale(${1 + 0.9 * ease})`;
      entry.ring.style.opacity = String(1 - ease);
      if (t === 1) { entry.ring.remove(); rings.splice(rings.indexOf(entry), 1); }
    }
    requestAnimationFrame(() => done());
  });
}

const work = mkdtempSync(path.join(os.tmpdir(), 'projects-take-'));
const browser = await chromium.launch({ args: ['--mute-audio'], ...(process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {}) });
try {
  const context = await browser.newContext({ viewport: { width: W, height: H }, deviceScaleFactor: 2, locale: lang === 'de' ? 'de-DE' : 'en-GB', colorScheme: 'light' });
  await context.addInitScript(() => localStorage.setItem('bergwork-projects:theme', 'light'));
  await context.addInitScript(stage, START);
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  await page.goto(`${url}?seed=allgemein#/personal/mail`, { waitUntil: 'networkidle' });
  // The emoji come after the first paint.
  await page.waitForFunction(() => { const all = [...document.querySelectorAll('svg.app-emoji')]; return all.length > 0 && all.every((icon) => icon.childElementCount > 0); });
  let pointer = { x: W / 2, y: H / 2 + 120 }, count = 0;
  await page.mouse.move(pointer.x, pointer.y);
  await page.waitForTimeout(500);

  const frame = async () => {
    await page.evaluate((ms) => window.__frame(ms), (count * 1000) / FPS);
    await page.screenshot({ path: path.join(work, `${String(count).padStart(4, '0')}.jpg`), type: 'jpeg', quality: 95 });
    count += 1;
  };
  const hold = async (seconds) => { for (let i = Math.round(seconds * FPS); i > 0; i -= 1) await frame(); };
  const click = async (target) => {
    const box = await target.boundingBox(), from = pointer, steps = 16;
    pointer = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
    for (let i = 1; i <= steps; i += 1) {
      const t = i / steps, ease = t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;
      await page.mouse.move(from.x + (pointer.x - from.x) * ease, from.y + (pointer.y - from.y) * ease);
      await frame();
    }
    await hold(0.1);
    await page.mouse.down();
    await page.mouse.up();
    await page.waitForTimeout(250);   // the view is there with the next frame
    await hold(1.2);
  };
  await hold(0.2);
  await click(page.locator('.project-row[data-project="p-sonnenhain"]'));
  for (const name of ['mail', 'tasks', 'calendar', 'files']) await click(page.locator(`.tab[data-tab="${name}"]`));
  await hold(0.5);
  if (errors.length) throw new Error(errors.join(' | '));

  mkdirSync(out, { recursive: true });
  const name = `projects-take${lang === 'de' ? '-de' : ''}`;
  const mp4 = path.join(out, `${name}.mp4`), poster = path.join(out, `${name}-poster.jpg`);
  // Named colours (BT.709): a browser takes an unnamed video of this size for BT.709 anyway, and then it matches the poster.
  // accurate_rnd: without it scaling down turned white into light grey (251).
  for (const crf of [18, 20, 22, 24, 26, 28]) {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-framerate', String(FPS), '-i', path.join(work, '%04d.jpg'),
      '-vf', `scale=${WIDTH}:-2:flags=lanczos+accurate_rnd+full_chroma_int:in_color_matrix=bt601:in_range=pc:out_color_matrix=bt709:out_range=tv,format=yuv420p,setparams=range=tv:colorspace=bt709:color_primaries=bt709:color_trc=bt709`,
      '-c:v', 'libx264', '-preset', 'slow', '-crf', String(crf),
      '-movflags', '+faststart', '-an', mp4]);
    if (statSync(mp4).size < 600_000) break;
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', path.join(work, `${String(count - 1).padStart(4, '0')}.jpg`), '-frames:v', '1', '-vf', `scale=${WIDTH}:-2:flags=lanczos`, '-q:v', '3', poster]);
  console.log(`${name}: ${(count / FPS).toFixed(1)} s, ${Math.round(statSync(mp4).size / 1000)} kB, poster ${Math.round(statSync(poster).size / 1000)} kB`);
} finally {
  await browser.close();
  rmSync(work, { recursive: true, force: true });
}
