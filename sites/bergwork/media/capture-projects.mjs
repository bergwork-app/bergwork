#!/usr/bin/env node
// Captures the berg:work Projects media of bergwork.app from the public web preview (sample data only, headless
// Chromium, 2×) and converts the app's own tour clips to MP4, as listed in content/media.json:
//
//   node sites/bergwork/media/capture-projects.mjs [preview-url] [out-dir] [--lang=en|de] [--theme=light|dark] [--tour=<dir>] [--only=name,name] [--no-clips] [--seed=allgemein]
//
// --lang=de takes the German interface (locale de-DE, `lang=de`) and the German tour clips for the /de/ pages; its files
// end in -de (projects-files-de.webp, projects-drag-de.mp4 …). --theme=dark takes the dark appearance; those files end in
// -dark and the pages show them to visitors whose system is dark. --only names files without that ending; `home` is the
// home page's Projects window (src/assets/img/home: win-<tab>, f-<tab>-<cut> after TABS in render.mjs); `home-win` and `home-frag` take one part of it.
// Parts with different --only can run side by side.
//
// preview-url defaults to https://bergwork.app/demo/projects/; a local `vite build` of apps/bergwork-projects works too.
// The pictures use the same general office as the live demo (`?seed=allgemein`).
// --tour is a folder of the app's tour clips for this language, recorded by apps/bergwork-projects/scripts/tour-clips.mjs
// with BERGWORK_SEED=allgemein BERGWORK_TOUR_OUT=<dir> and BERGWORK_TOUR_MP4=1 (H.264, faststart, no audio).
// Do not use the app's own public/tour clips. They were recorded with different data.
// Playwright comes from PLAYWRIGHT_PACKAGE_JSON or one of the known checkouts; the browser from BERGWORK_CHROMIUM if set.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { LIVE_HASH, TABS } from '../src/home/render.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.resolve(here, '../../..');
const home = os.homedir();
const playwrightFrom = [
  process.env.PLAYWRIGHT_PACKAGE_JSON,
  path.join(repo, 'apps/bergwork-projects/package.json'),
  path.join(home, 'Workspace/bergwork-projects/rebuild/apps/bergwork-projects/package.json'),
  path.join(repo, 'package.json'),
].filter(Boolean).find((file) => existsSync(path.join(path.dirname(file), 'node_modules/playwright')));
if (!playwrightFrom) throw new Error('Playwright not found: set PLAYWRIGHT_PACKAGE_JSON to a package.json next to node_modules/playwright');
const { chromium } = createRequire(playwrightFrom)('playwright');

const args = process.argv.slice(2).filter((arg) => !arg.startsWith('--'));
const [base = 'https://bergwork.app/demo/projects/', out = path.join(here, '..', 'src', 'media')] = args;
const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const only = option('only')?.split(',');
const want = (name) => !only || only.includes(name);
const lang = option('lang') ?? 'en';
if (!['en', 'de'].includes(lang)) throw new Error(`--lang must be en or de, not ${lang}`);
const theme = option('theme') ?? 'light';
if (!['light', 'dark'].includes(theme)) throw new Error(`--theme must be light or dark, not ${theme}`);
// projects-files.webp, projects-files-de.webp, projects-files-dark.webp, projects-files-de-dark.webp
const tone = theme === 'dark' ? '-dark' : '';
const suffix = `${lang === 'de' ? '-de' : ''}${tone}`;
const sample = option('seed') ?? 'allgemein';
if (sample !== 'allgemein') throw new Error('Website captures require --seed=allgemein');
const locale = lang === 'de' ? 'de-DE' : 'en-GB';
// What the capture clicks, in the interface language (apps/bergwork-projects/src/i18n/onboarding.ts, de.ts).
const ui = lang === 'de' ? { company: 'Unternehmen', preset: /^Allgemein$/ } : { company: 'Company', preset: /^General$/ };
const tour = option('tour');
mkdirSync(out, { recursive: true });


// projects-take is larger and has its own script (capture-projects-take.mjs). The tour clips are 960 × 600 H.264 (older Safari has no VP9 in WebM), recorded with BERGWORK_TOUR_MP4=1.
if (!process.argv.includes('--no-clips') && (!only || only.some((name) => /^projects-(intake|drag)$/.test(name)))) {
  if (!tour || !existsSync(tour)) throw new Error('Tour clips not found: pass --tour=<dir of tour-clips.mjs with BERGWORK_SEED> or --no-clips');
  for (const [clip, name] of [['intake', 'projects-intake'], ['drag', 'projects-drag']]) {
    if (!want(name)) continue;
    copyFileSync(path.join(tour, `${clip}.mp4`), path.join(out, `${name}${suffix}.mp4`));
    copyFileSync(path.join(tour, `${clip}.jpg`), path.join(out, `${name}${lang === 'de' ? '-de' : ''}-poster${tone}.jpg`));
    console.log(`${name}${suffix}.mp4 ← ${lang}/${clip}.mp4`);
  }
}

const browser = await chromium.launch({
  ...(process.env.BERGWORK_CHROMIUM ? { executablePath: process.env.BERGWORK_CHROMIUM } : {}),
});
// A fixed weekday morning keeps the calendar and relative dates the same on every run.
const context = await browser.newContext({
  viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, locale, timezoneId: 'Europe/Berlin', colorScheme: theme,
});
const themed = (t) => localStorage.setItem('bergwork-projects:theme', t);
await context.addInitScript(themed, theme);
await context.clock.setFixedTime(new Date('2026-11-12T10:20:00+01:00'));
const page = await context.newPage();
/** The app draws its emoji after the first paint (ui/emoji.tsx); a picture without them would look broken. */
const emojiReady = (p) => p.waitForFunction(() => {
  const all = [...document.querySelectorAll('svg.app-emoji')];
  return all.length > 0 && all.every((emoji) => emoji.childElementCount > 0);
}, null, { timeout: 10_000 });
// Every address carries the sample and the language (the app takes `lang` over the browser's language).
const url = (query, hash = '') => `${base}?${[query || `seed=${sample}`, `lang=${lang}`].join('&')}${hash ? `#${hash}` : ''}`;

async function open(query, hash) {
  await page.goto(url(query, hash), { waitUntil: 'networkidle' });
  if (hash) await emojiReady(page);
  await page.waitForTimeout(900);
}

async function shot(name, clip) {
  if (!want(name)) return;
  const png = path.join(os.tmpdir(), `bergwork-${process.pid}-${name}.png`), file = path.join(out, `${name}${suffix}.webp`);
  await page.mouse.move(2, 790);
  await page.waitForTimeout(250);
  await page.screenshot({ path: png, clip });
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-c:v', 'libwebp', '-quality', '82', file]);
  rmSync(png);
  console.log(`${name}${suffix}.webp ${clip.width * 2} × ${clip.height * 2}`);
}

/** One picture of one view; a view nobody asked for (--only) is not even loaded. */
async function view(hash, name, clip) {
  if (!want(name)) return;
  await open('', hash);
  await shot(name, clip);
}

const project = 'project/p-sonnenhain';
await view('/company/projects', 'projects-overview', { x: 282, y: 48, width: 998, height: 480 });
await view(`/${project}/files`, 'projects-files', { x: 282, y: 48, width: 998, height: 600 });
await view(`/${project}/tasks`, 'projects-tasks', { x: 282, y: 48, width: 920, height: 360 });
await view(`/${project}/chat`, 'projects-chat', { x: 282, y: 48, width: 998, height: 720 });
await view(`/${project}/calendar`, 'projects-calendar', { x: 282, y: 48, width: 998, height: 600 });
await view(`/${project}/contacts`, 'projects-contacts', { x: 282, y: 48, width: 998, height: 372 });
await view(`/${project}/notes`, 'projects-notes', { x: 282, y: 48, width: 998, height: 460 });
await view(`/${project}/insights`, 'projects-insights', { x: 282, y: 48, width: 998, height: 720 });

// Show the General template's preview without the list of industry presets.
if (want('projects-setup')) {
  await open('seed=neu');
  await page.locator('.welcome-go').click();
  await page.locator('.welcome-option').first().click();
  await page.locator('.fr-root').waitFor();
  await page.waitForTimeout(700);
  await page.locator('.fr-root').getByText(ui.company, { exact: true }).first().click();
  await page.waitForTimeout(700);
  await page.getByText(ui.preset).first().click();
  await page.waitForTimeout(700);
  const preview = page.locator('.fr-preview');
  await preview.scrollIntoViewIfNeeded();
  const clip = await preview.boundingBox();
  await shot('projects-setup', { ...clip, height: Math.floor(clip.height) });
}

// The home page's Projects window: the whole app at 1240 × 775 – one
// picture per tab at 1600 × 1000 and the cut-outs of TABS (render.mjs) at 3×, all WebP.
const homeKinds = ['win', 'frag'].filter((kind) => want('home') || want(`home-${kind}`));
if (homeKinds.length) {
  const dir = path.join(here, '..', 'src', 'assets', 'img', 'home');
  const routes = { files: LIVE_HASH.slice(2), mail: `${project}/mail?item=conv-lenz-abstand`, tasks: `${project}/tasks`, chat: `${project}/chat`, calendar: `${project}/calendar` };
  const window = async (scale) => {
    const ctx = await browser.newContext({ viewport: { width: 1240, height: 775 }, deviceScaleFactor: scale, locale, timezoneId: 'Europe/Berlin', colorScheme: theme });
    await ctx.addInitScript(themed, theme);
    await ctx.clock.setFixedTime(new Date('2026-11-12T10:20:00+01:00'));
    return { ctx, page: await ctx.newPage() };
  };
  const save = (png, name) => {
    execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', png, '-c:v', 'libwebp', '-quality', '82', path.join(dir, `${name}${suffix}.webp`)]);
    console.log(`home/${name}${suffix}.webp`);
  };
  const tmp = path.join(os.tmpdir(), `bergwork-home-${process.pid}.png`);
  const go = async (p, hash) => {
    await p.goto(url('', hash), { waitUntil: 'networkidle' });
    await p.evaluate(() => document.fonts.ready);
    await emojiReady(p);
    await p.waitForTimeout(900);
    await p.mouse.move(1238, 773);
    await p.waitForTimeout(250);
  };
  for (const [scale, kind] of [[1600 / 1240, 'win'], [3, 'frag']]) {
    if (!homeKinds.includes(kind)) continue;
    const { ctx, page: p } = await window(scale);
    for (const t of TABS) {
      await go(p, routes[t.id]);
      if (kind === 'win') { await p.screenshot({ path: tmp }); save(tmp, `win-${t.id}`); continue; }
      for (const [n, x, y, w, h] of t.cuts) {
        await p.screenshot({ path: tmp, clip: { x, y, width: w, height: h } }); save(tmp, `f-${t.id}-${n}`);
      }
    }
    await ctx.close();
  }
}

await browser.close();
