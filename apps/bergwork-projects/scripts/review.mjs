// Vollständige Screenshot-Runde für die UI-Prüfung: node scripts/review.mjs <out> [base]
// Beispielmandant über BERGWORK_SEED (leer = Standard, `agentur` = Werbeagentur, siehe src/domain/seed-agentur.ts)
import { chromiumPfad } from "./chromium-pfad.mjs";
import { chromium } from '@playwright/test';
const out = process.argv[2];
const SEED = process.env.BERGWORK_SEED ?? '';
const base = (process.argv[3] ?? 'http://127.0.0.1:4330/projects/') + (SEED ? `?seed=${SEED}` : '');
// Stationen je Mandant: Projekt, Datei zur Vorschau (Ordnerpfad), Termin, Tätigkeit, Kontakt, Notizseite, Bild mobil
const CFG = SEED === 'agentur'
  ? { project: 'p-alpenmilch', folders: ['Entwürfe'], file: 'KV_Variante_A.pdf', event: 'Präsentation', activity: 'Northwind', contact: 'Emma', page: null, picFolders: ['Assets', 'Fotos'], pic: 'Testshooting_01.jpg', search: 'alpen' }
  : { project: 'p-sonnenhain', folders: ['04_Planung', 'Lageplan'], file: 'Lageplan_Sonnenhain_Entwurf.pdf', event: 'Abstimmung', activity: 'Lageplan', contact: 'Clara', page: 'Ortstermin mit Familie Roth', picFolders: ['07_Bilder'], pic: 'IMG_4471.jpg', search: 'roth' };
const P = CFG.project;
const b = await chromium.launch({ executablePath: chromiumPfad, args: ['--no-sandbox'] });
// Beschriftungen je Sprache (BERGWORK_LOCALE): deutsche Texte im Skript, englische Entsprechung hier
const EN = /^en/.test(process.env.BERGWORK_LOCALE ?? '');
const EN_LABELS = {"Navigation": "Navigation", "Konto": "Account", "Tätigkeit wählen": "Choose activity", "Neues Projekt": "New project", "^Neu": "^New", "zurücksetzen": "Reset", "Woche|Monat|Tag|Agenda": "Week|Month|Day|Agenda", "Variablen": "Variables", "Tabelle": "Table", "Symbol": "Icon", "^Monat": "^Month", "Helles Design": "Light theme", "Eigenschaften": "Properties", "Board": "Board", "^Antworten": "^Reply", "Als Vorlage": "Save as template", "1 Antwort|Antwort": "1 reply|repl", "Unternehmensein": "Company sett", "Meine Einst": "My sett"};
const L = (de) => (EN ? EN_LABELS[de] ?? de : de);
const R = (re) => (EN ? new RegExp(EN_LABELS[re.source] ?? re.source, re.flags) : re);
const log = [];
async function session(mobile, fn) {
  // Sprache der App = Browsersprache (BERGWORK_LOCALE, Standard Deutsch)
  const locale = process.env.BERGWORK_LOCALE ?? "de-DE";
  const ctx = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2, locale } : { viewport: { width: 1440, height: 900 }, locale });
  const page = await ctx.newPage();
  gcOf.set(page, await ctx.newCDPSession(page));
  page.on('pageerror', (e) => log.push(`pageerror: ${e.message}`));
  page.on('console', (m) => m.type() === 'error' && log.push(`console: ${m.text()}`));
  await page.goto(base); await page.evaluate(() => localStorage.clear()); 
  await fn(page);
  await ctx.close();
}
// Nach jedem Neuladen aufräumen: V8 startet die große Speicherbereinigung nur bei Speicheranlage und schiebt sie
// während des Ladens auf. Die App legt fast nur beim Laden an, danach ist die Seite ruhig – bei Neuladen alle ~1 s
// stapeln sich so die alten Dokumente, bis Chromium mit ERR_INSUFFICIENT_RESOURCES abbricht (kein Leck: nach einer
// GC bleiben 2 Dokumente, siehe scripts/reload-soak.mjs und docs/PERFORMANCE.md). Ein Mensch lädt nicht so schnell neu.
const gcOf = new WeakMap();
const go = async (page, h) => { await page.goto(base + '#' + h); await page.reload(); await page.waitForTimeout(900); await gcOf.get(page)?.send('HeapProfiler.collectGarbage').catch(() => {}); };
const shot = async (page, name) => { await page.waitForTimeout(250); await page.screenshot({ path: `${out}/${name}.png` }); };
const step = async (page, name, fn) => { try { await fn(); await shot(page, name); } catch (e) { log.push(`FAIL ${name}: ${e.message.split('\n')[0]}`); } try { await page.keyboard.press('Escape'); await page.keyboard.press('Escape'); } catch {} };

await session(false, async (p) => {
  for (const t of ['files','mail','tasks','chat','calendar','contacts','notes']) await step(p, `d-personal-${t}`, () => go(p, `/personal/${t}`));
  for (const t of ['projects','files','mail','tasks','chat','calendar','contacts','notes','people','templates']) await step(p, `d-company-${t}`, () => go(p, `/company/${t}`));
  for (const t of ['files','mail','tasks','chat','calendar','contacts','notes']) await step(p, `d-project-${t}`, () => go(p, `/project/${P}/${t}`));
  // Auswahlzustände
  await step(p, 's-files-preview', async () => { await go(p, `/project/${P}/files`); for (const f of CFG.folders) { await p.getByText(f, { exact: true }).first().dblclick(); await p.waitForTimeout(300); } await p.getByText(CFG.file).first().click(); });
  await step(p, 's-files-ctx', async () => { await p.getByText(CFG.file).first().click({ button: 'right' }); });
  await step(p, 's-files-ctx-empty', async () => { const box = await p.locator('.fx-details, .fx-listgrid, .fx-tiles').first().boundingBox(); await p.mouse.click(box.x + box.width / 2, box.y + box.height - 20, { button: 'right' }); });
  await step(p, 's-mail-reader', async () => { await go(p, '/personal/mail'); await p.locator('.ml-row').first().click(); });
  await step(p, 's-mail-ctx', async () => { await p.locator('.ml-row').nth(1).click({ button: 'right' }); });
  await step(p, 's-mail-compose', async () => { await go(p, '/personal/mail'); await p.locator('.app-toolbar').getByRole('button', { name: R(/^Neu/) }).first().click(); });
  await step(p, 's-mail-reply', async () => { await go(p, '/personal/mail'); await p.locator('.ml-row').first().click(); await p.getByRole('button', { name: R(/^Antworten/) }).first().click(); });
  await step(p, 's-tasks-menu', async () => { await go(p, `/project/${P}/tasks`); await p.locator('.tk-card-more').first().click(); });
  await step(p, 's-tasks-peek', async () => { await go(p, `/project/${P}/tasks`); await p.locator('.tk-card').nth(2).click({ position: { x: 200, y: 60 } }); });
  await step(p, 's-tasks-table', async () => { await go(p, `/project/${P}/tasks`); await p.getByRole('radio', { name: R(/Tabelle/) }).click(); });
  await step(p, 's-tasks-person', async () => { await go(p, `/project/${P}/tasks`); await p.getByRole('radio', { name: R(/Board/) }).click().catch(()=>{}); await p.locator('.tk-card .tk-chip').first().click(); });
  await step(p, 's-cal-event', async () => { await go(p, '/personal/calendar'); await p.locator('.cal-block').filter({ hasText: CFG.event }).first().click(); });
  await step(p, 's-cal-activity', async () => { await go(p, '/personal/calendar'); await p.locator('.cal-block').filter({ hasText: CFG.activity }).first().click(); });
  await step(p, 's-cal-month', async () => { await go(p, '/personal/calendar'); await p.locator('.cal-toolbar').getByRole('button', { name: R(/Woche|Monat|Tag|Agenda/) }).first().click(); await p.getByRole('menuitem', { name: R(/^Monat/) }).click(); });
  await step(p, 's-cal-new', async () => { await go(p, '/personal/calendar'); await p.locator('.app-toolbar').getByRole('button', { name: R(/^Neu/) }).first().click(); });
  await step(p, 's-contacts-detail', async () => { await go(p, '/personal/contacts'); await p.locator('.ct-row').filter({ hasText: CFG.contact }).first().click(); });
  await step(p, 's-chat-thread', async () => { await go(p, `/project/${P}/chat`); await p.getByText(R(/1 Antwort|Antwort/)).first().click(); });
  if (CFG.page) await step(p, 's-notes-page', async () => { await go(p, `/project/${P}/notes`); await p.getByText(CFG.page).first().click(); });
  // Shell-Popups
  await step(p, 'p-account', async () => { await go(p, '/personal/mail'); await p.getByRole('button', { name: L('Konto') }).click(); });
  await step(p, 'p-timebar', async () => { await p.getByRole('button', { name: L('Tätigkeit wählen') }).click(); });
  await step(p, 'p-project-ctx', async () => { await p.locator('.project-row').nth(1).click({ button: 'right' }); });
  await step(p, 'p-props', async () => { await go(p, `/project/${P}/files`); await p.getByRole('button', { name: R(/Eigenschaften/) }).first().click(); });
  await step(p, 'p-company-setup', async () => { await go(p, '/company/projects'); await p.keyboard.press('Control+k'); await p.keyboard.type(L('Unternehmensein')); await p.keyboard.press('Enter'); });
  await step(p, 'p-personal-setup', async () => { await go(p, '/personal/mail'); await p.keyboard.press('Control+k'); await p.keyboard.type(L('Meine Einst')); await p.keyboard.press('Enter'); });
  await step(p, 'p-icon-picker', async () => { await go(p, `/project/${P}/files`); await p.locator('.project-row').nth(1).click({ button: 'right' }); await p.getByRole('menuitem', { name: R(/Symbol/) }).click(); });
  await step(p, 'p-palette', async () => { await p.keyboard.press('Control+k'); await p.keyboard.type(CFG.search); });
  await step(p, 'p-new-project', async () => { await p.getByRole('button', { name: L('Neues Projekt') }).last().click(); });
  await step(p, 'p-save-template', async () => { await p.locator('.project-row').nth(1).click({ button: 'right' }); await p.getByRole('menuitem', { name: R(/Als Vorlage/) }).click(); });
  await step(p, 'p-settings', async () => { await p.locator('.project-row').nth(1).click({ button: 'right' }); await p.getByRole('menuitem', { name: R(/Variablen/) }).click(); });
  await step(p, 'p-confirm', async () => { await p.getByRole('button', { name: L('Konto') }).click(); await p.getByRole('menuitem', { name: R(/zurücksetzen/) }).click(); });
  await step(p, 'p-tooltip', async () => { await go(p, `/project/${P}/files`); await p.locator('.project-row .app-count').first().hover(); await p.waitForTimeout(700); });
  await step(p, 'd-light-mail', async () => { await go(p, '/personal/mail'); await p.getByRole('button', { name: L('Konto') }).click(); await p.getByRole('menuitem', { name: R(/Helles Design/) }).click(); await p.locator('.ml-row').first().click(); });
  await step(p, 'd-light-tasks', async () => { await go(p, `/project/${P}/tasks`); });
  await step(p, 'd-light-calendar', async () => { await go(p, '/personal/calendar'); });
  await step(p, 'd-light-files', async () => { await go(p, `/project/${P}/files`); });
});

await session(true, async (p) => {
  for (const t of ['files','mail','tasks','chat','calendar','contacts','notes']) await step(p, `m-project-${t}`, () => go(p, `/project/${P}/${t}`));
  await step(p, 'm-company-projects', () => go(p, '/company/projects'));
  await step(p, 'm-drawer', async () => { await go(p, '/personal/mail'); await p.getByRole('button', { name: L('Navigation') }).tap(); });
  await step(p, 'm-mail-reader', async () => { await go(p, '/personal/mail'); await p.locator('.ml-row').first().tap(); });
  await step(p, 'm-files-preview', async () => { await go(p, `/project/${P}/files`); for (const f of CFG.picFolders) { await p.getByText(f, { exact: true }).first().tap(); await p.waitForTimeout(400); } await p.getByText(CFG.pic).first().tap(); });
  await step(p, 'm-tasks-peek', async () => { await go(p, `/project/${P}/tasks`); await p.locator('.tk-card-title').first().tap(); });
  await step(p, 'm-cal-detail', async () => { await go(p, '/personal/calendar'); await p.locator('.cal-block').first().tap(); });
  await step(p, 'm-new-project', async () => { await go(p, '/personal/mail'); await p.getByRole('button', { name: L('Navigation') }).tap(); await p.getByRole('button', { name: L('Neues Projekt') }).last().tap(); });
  // Schliff: mobil steht die Zeiterfassung unten in der Projektleiste (☰)
  await step(p, 'm-timebar-menu', async () => { await go(p, '/personal/mail'); await p.getByRole('button', { name: L('Navigation') }).tap(); await p.getByRole('button', { name: L('Tätigkeit wählen') }).tap(); });
});
await b.close();
console.log(log.join('\n') || 'ok');
