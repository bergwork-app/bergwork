// Dauertest Neuladen (docs/PERFORMANCE.md, „Neuladen und Speicher“): 40× Reiter wechseln + Neuladen im selben Tab,
// nach jedem Schritt eine vollständige Speicherbereinigung (CDP). Schlägt fehl, wenn alte Dokumente auch danach
// leben bleiben (echtes Leck: Listener, Worker, offene Verbindungen …), der Heap wächst, die Seite abstürzt oder
// Fehler meldet. Gegen Produktions-Build + `vite preview` (wie review.mjs):
//
//   npx vite build --outDir /tmp/bw-soak && npx vite preview --outDir /tmp/bw-soak --host 127.0.0.1 --port 4578 --strictPort
//   BERGWORK_URL=http://127.0.0.1:4578/projects/ heavy -- node scripts/reload-soak.mjs   # BERGWORK_SEED, BERGWORK_LOCALE, SOAK_STEPS
//
// Ohne die erzwungene Bereinigung stapeln sich bei so schnellem Neuladen die Dokumente trotzdem (V8 schiebt die große
// Bereinigung während des Ladens auf, die App legt danach kaum noch Speicher an) – das zeigt die Spalte „ohne GC“
// und ist kein Fehler; ein Mensch lädt nicht im Sekundentakt neu, nach ein paar Sekunden Ruhe räumt V8 selbst auf.

import { chromiumPfad } from "./chromium-pfad.mjs";
import { chromium } from "@playwright/test";

const base = (process.env.BERGWORK_URL ?? "http://127.0.0.1:4578/projects/") + (process.env.BERGWORK_SEED ? `?seed=${process.env.BERGWORK_SEED}` : "");
const steps = Number(process.env.SOAK_STEPS ?? 40);
/** Nach der Bereinigung höchstens so viele Dokumente (aktuelles + Rest des vorigen) */
const MAX_DOCS = 4;
/** Heap nach der Bereinigung darf gegenüber den ersten Schritten höchstens so viel wachsen */
const MAX_GROWTH_MB = 8;

const b = await chromium.launch({ executablePath: chromiumPfad, args: ["--no-sandbox"] });
const ctx = await b.newContext({ viewport: { width: 1440, height: 900 }, locale: process.env.BERGWORK_LOCALE ?? "de-DE" });
const page = await ctx.newPage();
const problems = [];
let crashed = false;
page.on("crash", () => (crashed = true));
page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
page.on("console", (m) => m.type() === "error" && problems.push(`console: ${m.text()}`));
const cdp = await ctx.newCDPSession(page);
await cdp.send("Performance.enable");
const metrics = async () => Object.fromEntries((await cdp.send("Performance.getMetrics")).metrics.map((x) => [x.name, x.value]));

await page.goto(base);
await page.evaluate(() => localStorage.clear());
const hashes = [];
for (const t of ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes"]) hashes.push(`/personal/${t}`);
for (const t of ["projects", "files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "people", "templates"]) hashes.push(`/company/${t}`);
const project = process.env.BERGWORK_SEED === "agentur" ? "p-alpenmilch" : "p-sonnenhain";
for (const t of ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes"]) hashes.push(`/project/${project}/${t}`);

const rows = [];
let baseline = null;
for (let i = 0; i < steps && !crashed; i += 1) {
  const h = hashes[i % hashes.length];
  try {
    await page.goto(`${base}#${h}`);
    await page.reload();
    await page.waitForTimeout(900);
    const before = await metrics();
    await cdp.send("HeapProfiler.collectGarbage");
    await cdp.send("HeapProfiler.collectGarbage");
    await page.waitForTimeout(100);
    const after = await metrics();
    const row = { step: i, hash: h, docsNoGc: before.Documents, docs: after.Documents, heapMB: Math.round(after.JSHeapUsedSize / 1e5) / 10 };
    rows.push(row);
    if (i === 2) baseline = row.heapMB;
    console.log(String(i).padStart(2), h.padEnd(30), `ohne GC ${row.docsNoGc} Dok.`.padEnd(16), `nach GC ${row.docs} Dok., Heap ${row.heapMB} MB`);
    if (row.docs > MAX_DOCS) problems.push(`Schritt ${i} (${h}): ${row.docs} Dokumente nach der Bereinigung (höchstens ${MAX_DOCS})`);
  } catch (e) {
    problems.push(`Schritt ${i} (${h}): ${String(e.message ?? e).split("\n")[0]}`);
    break;
  }
}
if (crashed) problems.push("Seite abgestürzt");
if (rows.length < steps) problems.push(`nur ${rows.length} von ${steps} Schritten`);
const last = rows.at(-1);
if (baseline !== null && last && last.heapMB - baseline > MAX_GROWTH_MB) problems.push(`Heap wächst: ${baseline} → ${last.heapMB} MB (höchstens +${MAX_GROWTH_MB} MB)`);
await b.close();
console.log(problems.length ? `FEHLER\n  ${problems.slice(0, 20).join("\n  ")}` : `ok: ${rows.length} Neuladen, Heap ${baseline} → ${last?.heapMB} MB, höchstens ${Math.max(...rows.map((r) => r.docs))} Dokumente nach GC`);
if (problems.length) process.exitCode = 1;
