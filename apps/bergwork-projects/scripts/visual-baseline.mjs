// Bild-Regressionen in unter einer Minute: dieselben 26 Ansichten (alle Projekt-Reiter und Firmen-Ansichten dunkel und hell, 2 mobil) mit fester Uhrzeit
// aufnehmen und mit einer Baseline vergleichen. Gedacht für Umbauten, nach denen Projects gleich aussehen muss (UI-Core).
//   npm run build && npx vite preview --port 4173 &
//   node scripts/visual-baseline.mjs <ordner>                      → Aufnahme (z. B. ~/Workspace/projects-baseline/0.1.2)
//   node scripts/visual-baseline.mjs <ordner> --compare <baseline> → Aufnahme und Vergleich, Exit 1 bei Abweichung
// Basis-URL über BERGWORK_URL (Standard http://127.0.0.1:4173/projects/), Browser über BERGWORK_CHROMIUM.
import { chromium } from '@playwright/test';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';

const args = process.argv.slice(2);
const out = args[0], ref = args.includes('--compare') ? args[args.indexOf('--compare') + 1] : null;
if (!out) throw new Error('Aufruf: node scripts/visual-baseline.mjs <ordner> [--compare <baseline-ordner>]');
mkdirSync(out, { recursive: true });
const base = process.env.BERGWORK_URL ?? 'http://127.0.0.1:4173/projects/';
const shells = ['1228', '1217'].map((v) => `${homedir()}/.cache/ms-playwright/chromium_headless_shell-${v}/chrome-headless-shell-linux64/chrome-headless-shell`);
const executablePath = process.env.BERGWORK_CHROMIUM ?? shells.find(existsSync);
const NOW = new Date('2026-11-14T09:30:00+01:00'); // feste Uhrzeit: Beispieldaten, Uhren und „Heute“ bleiben gleich

const P = 'project/p-sonnenhain/';
const tabs = { files: `${P}files?item=f-root%3Ap-sonnenhain-248`, mail: `${P}mail?item=conv-lenz-abstand`, tasks: `${P}tasks`, chat: `${P}chat`, calendar: `${P}calendar` };
// Seit 15.11.2026 auch die übrigen Reiter und die Firmen-Ansichten, damit der Umbau zur UI-Core mehr Fläche prüft.
const more = { contacts: `${P}contacts`, notes: `${P}notes`, insights: `${P}insights`, 'company-projects': 'company/projects', 'company-people': 'company/people', 'company-templates': 'company/templates', 'personal-mail': 'personal/mail' };
const views = [
  ...['dark', 'light'].flatMap((theme) => Object.entries(tabs).map(([tab, hash]) => ({ name: `${theme}-${tab}`, hash, theme }))),
  ...['dark', 'light'].flatMap((theme) => Object.entries(more).map(([tab, hash]) => ({ name: `${theme}-${tab}`, hash, theme }))),
  { name: 'mobile-files', hash: `${P}files`, theme: 'dark', mobile: true },
  { name: 'mobile-mail', hash: `${P}mail`, theme: 'dark', mobile: true },
];

const browser = await chromium.launch({ executablePath });
const errors = [];
for (const v of views) {
  const ctx = await browser.newContext(v.mobile
    ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale: 'de-DE', timezoneId: 'Europe/Berlin' }
    : { viewport: { width: 1240, height: 775 }, deviceScaleFactor: 1, locale: 'de-DE', timezoneId: 'Europe/Berlin' });
  await ctx.addInitScript((t) => { try { localStorage.setItem('bergwork-projects:theme', t); } catch {} }, v.theme);
  // Baseline der klassischen Mail-Darstellung (Standard ist seit 27.11.2026 der Verlauf, src/features/mail/darstellung.ts)
  await ctx.addInitScript(() => { try { localStorage.setItem('mail:layoutStart', JSON.stringify('classic')); } catch {} });
  const page = await ctx.newPage();
  await page.clock.setFixedTime(NOW);
  page.on('console', (m) => m.type() === 'error' && errors.push(`${v.name}: ${m.text()}`));
  page.on('pageerror', (e) => errors.push(`${v.name}: ${e.message}`));
  await page.goto(`${base}#/${v.hash}`, { waitUntil: 'networkidle' });
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(700);
  await page.screenshot({ path: `${out}/${v.name}.png`, animations: 'disabled', caret: 'hide' });
  await ctx.close();
}

let bad = 0;
if (ref) {
  // Pixelvergleich im Browser (keine Bildbibliothek nötig): Anteil abweichender Pixel je Ansicht.
  const page = await browser.newPage();
  for (const v of views) {
    const a = `${ref}/${v.name}.png`, b = `${out}/${v.name}.png`;
    if (!existsSync(a)) { console.log(`fehlt in der Baseline: ${v.name}`); bad++; continue; }
    const diff = await page.evaluate(async ([x, y]) => {
      const load = (src) => new Promise((ok, err) => { const i = new Image(); i.onload = () => ok(i); i.onerror = err; i.src = src; });
      const [i1, i2] = await Promise.all([load(x), load(y)]);
      if (i1.width !== i2.width || i1.height !== i2.height) return { size: true };
      const px = (i) => { const c = new OffscreenCanvas(i.width, i.height), g = c.getContext('2d'); g.drawImage(i, 0, 0); return g.getImageData(0, 0, i.width, i.height).data; };
      const d1 = px(i1), d2 = px(i2); let n = 0;
      for (let k = 0; k < d1.length; k += 4) if (Math.abs(d1[k] - d2[k]) + Math.abs(d1[k + 1] - d2[k + 1]) + Math.abs(d1[k + 2] - d2[k + 2]) > 24) n++;
      return { n, share: n / (d1.length / 4) };
    }, [a, b].map((f) => `data:image/png;base64,${readFileSync(f).toString('base64')}`));
    const ok = !diff.size && diff.n === 0;
    if (!ok) bad++;
    console.log(`${ok ? 'gleich   ' : 'ANDERS   '} ${v.name}${diff.size ? ' (andere Größe)' : diff.n ? ` (${diff.n} Pixel, ${(diff.share * 100).toFixed(2)} %)` : ''}`);
  }
}
await browser.close();
console.log(errors.length ? errors.join('\n') : 'keine Konsolenfehler');
if (ref) console.log(bad ? `${bad} von ${views.length} Ansichten weichen ab` : `alle ${views.length} Ansichten gleich`);
process.exit(bad || errors.length ? 1 : 0);
