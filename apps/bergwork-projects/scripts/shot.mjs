// QA-Screenshots: node scripts/shot.mjs <out-dir> <name>=<hash>[@mobile] ...
// Startet nichts selbst; erwartet `vite preview` auf BERGWORK_URL (Standard http://127.0.0.1:4173/projects/).
// @mobile = 390 × 844, @<Breite> = Desktop mit dieser Breite; Sprache über BERGWORK_LOCALE (Standard de-DE).
import { chromiumPfad } from "./chromium-pfad.mjs";
import { chromium } from '@playwright/test';
const [out, ...shots] = process.argv.slice(2);
const base = process.env.BERGWORK_URL ?? 'http://127.0.0.1:4173/projects/';
const browser = await chromium.launch({ executablePath: chromiumPfad, args: ['--no-sandbox'] });
const errors = [];
for (const spec of shots) {
  const [name, rest] = spec.split('=');
  const [hash, mode] = (rest ?? '').split('@');
  const mobile = mode === 'mobile';
  const locale = process.env.BERGWORK_LOCALE ?? 'de-DE';
  const ctx = await browser.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale } : { viewport: { width: Number(mode) || 1440, height: 900 }, locale });
  const page = await ctx.newPage();
  page.on('console', (m) => m.type() === 'error' && errors.push(`${name}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
  await page.goto(base + (hash ? '#' + hash : ''), { waitUntil: 'networkidle' });
  await page.waitForTimeout(600);
  await page.screenshot({ path: `${out}/${name}.png` });
  await ctx.close();
}
await browser.close();
console.log(errors.length ? errors.join('\n') : 'no console errors');
