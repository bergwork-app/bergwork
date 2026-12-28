// Bilder der Demo-Galerie (demo/): hell und dunkel, Desktop und Handy, dazu Menü, Dialog, Hover der Fensterknöpfe und das
// Fenster „For enterprise“ und „Fehlerbericht“.
// Gedacht als Baseline für Umbauten an der Designbasis (wie scripts/visual-baseline.mjs in Projects).
//   npx vite build                                   → dist-demo/
//   node scripts/demo-shots.mjs <ordner>             → Aufnahme (z. B. ~/Workspace/ui-bergwork-baseline/<stand>)
//   node scripts/demo-shots.mjs <ordner> --compare <baseline> → Aufnahme und Vergleich, Exit 1 bei Abweichung
// Läuft headless; Browser über BERGWORK_CHROMIUM (sonst der Playwright-Chromium).
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const args = process.argv.slice(2);
const out = args[0];
const ref = args.includes('--compare') ? args[args.indexOf('--compare') + 1] : null;
if (!out) throw new Error('Aufruf: node scripts/demo-shots.mjs <ordner> [--compare <baseline-ordner>]');
mkdirSync(out, { recursive: true });
const dist = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist-demo');
if (!existsSync(path.join(dist, 'index.html'))) throw new Error('dist-demo fehlt: erst `npx vite build` im Paket');

const types = { js: 'text/javascript', css: 'text/css', html: 'text/html', svg: 'image/svg+xml', woff2: 'font/woff2', png: 'image/png' };
const browser = await chromium.launch({ executablePath: process.env.BERGWORK_CHROMIUM || undefined });
const views = [];
for (const theme of ['light', 'dark']) {
  views.push({ name: `desktop-${theme}`, theme });
  views.push({ name: `phone-${theme}`, theme, phone: true });
  views.push({ name: `menu-${theme}`, theme, open: '.bw-titlebar-actions [aria-haspopup]' });
  views.push({ name: `window-close-hover-${theme}`, theme, hover: '.bw-titlebar-window .is-close', clip: { x: 1040, y: 0, width: 400, height: 60 } });
  // „For enterprise“ (schliff/enterprise): Dialog am Desktop, Blatt am Handy, einmal auf Deutsch.
  views.push({ name: `enterprise-desktop-${theme}`, theme, query: '?enterprise' });
  views.push({ name: `enterprise-phone-${theme}`, theme, phone: true, query: '?enterprise&lang=de' });
  // „Create bug report“ (schliff/agents): Dialog am Desktop (Inhalt aufgeklappt), Blatt am Handy auf Deutsch.
  views.push({ name: `report-desktop-${theme}`, theme, query: '?report&open', open: '.bw-agents-details > summary' });
  views.push({ name: `report-phone-${theme}`, theme, phone: true, query: '?report&lang=de' });
  // „Connect AI assistant“: every state (connected, off, moved program, by hand), one row unfolded; phone in German.
  views.push({ name: `connect-desktop-${theme}`, theme, query: '?connect', open: '[data-assistant="codex"] summary' });
  views.push({ name: `connect-phone-${theme}`, theme, phone: true, query: '?connect&lang=de' });
}

for (const v of views) {
  const ctx = await browser.newContext(v.phone
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
  await ctx.route('http://demo.local/**', async (route) => {
    const rel = decodeURIComponent(new URL(route.request().url()).pathname).replace(/^\/+/, '') || 'index.html';
    const file = path.resolve(dist, rel);
    if (!file.startsWith(dist) || !existsSync(file) || statSync(file).isDirectory()) return route.fulfill({ status: 404, body: '' });
    return route.fulfill({ body: readFileSync(file), contentType: types[file.split('.').pop()] ?? 'application/octet-stream' });
  });
  await ctx.addInitScript((theme) => localStorage.setItem('bergwork.appearance', JSON.stringify({ theme, corners: 'round' })), v.theme);
  const page = await ctx.newPage();
  await page.goto(`http://demo.local/index.html${v.query ?? ''}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(720, 450); // Zeiger über die Arbeitsfläche, nicht über einen Knopf
  if (v.open) await page.click(v.open);
  if (v.hover && !(await page.locator(v.hover).count())) { console.log(`übersprungen (fehlt): ${v.name}`); await ctx.close(); continue; }
  if (v.hover) await page.hover(v.hover);
  await page.waitForTimeout(300);
  await page.screenshot({ path: `${out}/${v.name}.png`, animations: 'disabled', caret: 'hide', clip: v.clip });
  await ctx.close();
}

let bad = 0;
if (ref) {
  const page = await browser.newPage();
  for (const v of views) {
    const a = `${ref}/${v.name}.png`;
    const b = `${out}/${v.name}.png`;
    if (!existsSync(a)) { console.log(`fehlt in der Baseline: ${v.name}`); bad++; continue; }
    const share = await page.evaluate(async ([x, y]) => {
      const load = (src) => new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = src; });
      const [i1, i2] = await Promise.all([load(x), load(y)]);
      if (i1.width !== i2.width || i1.height !== i2.height) return 1;
      const c = new OffscreenCanvas(i1.width, i1.height).getContext('2d');
      c.drawImage(i1, 0, 0); const d1 = c.getImageData(0, 0, i1.width, i1.height).data;
      c.drawImage(i2, 0, 0); const d2 = c.getImageData(0, 0, i2.width, i2.height).data;
      let n = 0;
      for (let i = 0; i < d1.length; i += 4) if (Math.abs(d1[i] - d2[i]) + Math.abs(d1[i + 1] - d2[i + 1]) + Math.abs(d1[i + 2] - d2[i + 2]) > 24) n++;
      return n / (d1.length / 4);
    }, [`data:image/png;base64,${readFileSync(a).toString('base64')}`, `data:image/png;base64,${readFileSync(b).toString('base64')}`]);
    const ok = share < 0.001;
    if (!ok) bad++;
    console.log(`${ok ? 'gleich ' : 'ANDERS '} ${v.name} ${(share * 100).toFixed(3)} %`);
  }
}
await browser.close();
console.log(`${views.length} Bilder in ${out}${ref ? `, ${bad} abweichend` : ''}`);
process.exit(bad ? 1 : 0);
