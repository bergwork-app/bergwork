#!/usr/bin/env node
// Link-Probe am gebauten Programm (Linux): Start mit einem berg:work-Link auf eine Projektnotiz, danach Sprünge in der laufenden App.
// Rot, wenn die App nicht auf der Projektnotiz bleibt. Anlass (#411, 24.12.2026): Wählte die Notizansicht eine Seite, während die Adresse
// schon einen anderen Ort zeigte (`hashchange` stand noch aus), überschrieb die Auswahl das Ziel, und die App landete auf den persönlichen Notizen.
//
//   NATIVE_DRIVER=/pfad/WebKitWebDriver node scripts/link-probe.mjs <Programm oder .AppImage> [Bilder-Ordner]
//
// Was welcher Fall belegt (Gegenprobe mit 0.1.103, ohne die Korrektur in src/store/nav.ts):
//   „Anklicken bei ausstehendem hashchange“  belegt die Korrektur aus #411: mit 0.1.103 rot (Adresse danach `#/personal/notes?item=…`).
//   Start mit Link, Sprünge, verschwindende Seite  sichern nur den Ablauf: Sie sind auch mit 0.1.103 grün.
// Die Auswahl der ersten Seite durch die Ansicht selbst (Auslöser im Browser-Test) trifft diese Probe nicht: src/store/nav-auswahl-411.test.ts.
//
// Eigenes HOME, eigene Daten (Beispieldaten), eigene D-Bus-Sitzung und Xvfb wie projektfenster-probe.mjs. Der Proxy zeigt ins Leere, damit
// die App kein Update lädt; `NO_PROXY` muss 127.0.0.1 ausnehmen, sonst kommt die Sitzung mit dem Treiber nicht zustande.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { AUF_PLATTE, auspackenWeg, druckwaechter, urteil } from "./druck.mjs";

const [programm, bilder] = process.argv.slice(2);
const treiber = process.env.NATIVE_DRIVER ?? "/usr/bin/WebKitWebDriver";
if (!programm || !existsSync(programm) || !existsSync(treiber)) {
  console.error(!programm || !existsSync(programm) ? "Aufruf: link-probe.mjs <Programm> [Bilder-Ordner]" : `WebKitWebDriver fehlt: ${treiber} (NATIVE_DRIVER)`);
  process.exit(2);
}
if (bilder) mkdirSync(bilder, { recursive: true });
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const h = mkdtempSync(path.join(process.env.TMPDIR ?? AUF_PLATTE, "bw-link-"));
const daten = path.join(h, "daten");
for (const d of ["heim", "daten", "run", "tmp"]) mkdirSync(path.join(h, d), { mode: 0o700 });
writeFileSync(path.join(daten, "api.json"), '{"enabled":false,"port":47971}');
const xvfb = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"], detached: true });
const display = await Promise.race([new Promise((r) => xvfb.stdio[3].once("data", (d) => r(String(d).trim()))), warte(20_000)]);
const leer = "http://127.0.0.1:9", lokal = "127.0.0.1,localhost";
const env = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "de_DE.UTF-8", HOME: path.join(h, "heim"), XDG_RUNTIME_DIR: path.join(h, "run"), TMPDIR: path.join(h, "tmp"), BERGWORK_DATA_DIR: daten, BERGWORK_E2E: "1", GDK_BACKEND: "x11", LIBGL_ALWAYS_SOFTWARE: "1", WEBKIT_DISABLE_DMABUF_RENDERER: "1", APPIMAGE_EXTRACT_AND_RUN: "1", TAURI_WEBVIEW_AUTOMATION: "true", HTTP_PROXY: leer, HTTPS_PROXY: leer, http_proxy: leer, https_proxy: leer, NO_PROXY: lokal, no_proxy: lokal, DISPLAY: `:${display}` };
const fahrer = spawn("dbus-run-session", ["--", treiber, `--port=${port}`], { env, detached: true, stdio: "ignore" });

// ---------------------------------------------------------------- WebDriver (W3C, wie projektfenster-probe.mjs)
let sid = "";
async function wd(method, url, body) {
  const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${url}: ${JSON.stringify(j.value ?? j).slice(0, 300)}`);
  return j.value;
}
const exec = (script, ...args) => wd("POST", `/session/${sid}/execute/sync`, { script, args });
async function bis(was, f, ms = 20_000) {
  let letzter;
  for (const ende = Date.now() + ms; Date.now() < ende; await warte(150)) {
    try { const v = await f(); if (v) return v; } catch (e) { letzter = e; }
  }
  throw new Error(`${was} nicht erreicht${letzter ? ` (${letzter.message.slice(0, 160)})` : ""}`);
}
const bild = async (name) => bilder && writeFileSync(path.join(bilder, `${name}.png`), Buffer.from(await wd("GET", `/session/${sid}/screenshot`), "base64"));
const lies = (n) => { const f = path.join(daten, n); return existsSync(f) ? readFileSync(f, "utf8") : ""; };
/** Laufende App dieser Probe (am eigenen Datenordner erkannt, nie die echte) */
const appProzesse = () => readdirSync("/proc").filter((p) => {
  try { return /^\d+$/.test(p) && /^bergwork-projec/.test(readFileSync(`/proc/${p}/comm`, "utf8")) && readFileSync(`/proc/${p}/environ`, "utf8").includes(`BERGWORK_DATA_DIR=${daten}\0`); } catch { return false; }
});
/** App (neu) starten, `link` als einziges Argument wie vom Betriebssystem */
async function starte(link) {
  if (sid) {
    await wd("DELETE", `/session/${sid}`).catch(() => undefined);
    // das Ende der Sitzung schließt nur die Verbindung, die App läuft weiter
    for (const p of appProzesse()) try { process.kill(Number(p), "SIGTERM"); } catch { /* schon beendet */ }
    await bis("Ende der App", () => !appProzesse().length);
  }
  sid = (await wd("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: path.resolve(programm), args: link ? [link] : [] } } } })).sessionId;
}
const oberflaeche = () => bis("Oberfläche mit Beispieldaten", () => exec("return !!document.querySelector('.titlebar') && window.__bergworkTest?.store.getState().pages.length > 0"), 60_000);

// ---------------------------------------------------------------- Ablauf
const PERSOENLICH = "#/personal/notes";
const ort = () => exec("return { hash: location.hash, titel: document.querySelector('article.nt-page h1.nt-title')?.textContent ?? '' }");
const geh = (hash) => exec("location.hash = arguments[0]; return true", hash);
const persoenlich = async () => { await geh(PERSOENLICH); await bis("persönliche Notizen", async () => { const o = await ort(); return o.hash.startsWith(`${PERSOENLICH}?item=`) && o.titel; }); await warte(500); };
const druck = druckwaechter();
let ok = true, falsch = false; // falsch: nicht nur zu spät
const sag = (gut, text, warten = true) => { console.log(`${gut ? "✓" : "✗"} ${text}`); if (!gut) { ok = false; if (!warten) falsch = true; } };
/** Ziel erreicht und danach `ms` lang bei jeder Abfrage noch da. `weg`: war da und blieb nicht (nie bloß zu spät) */
async function bleibt(ziel, ms, frist) {
  const orte = [];
  let da = false, weg = false;
  for (let ende = Date.now() + frist; Date.now() < ende; await warte(100)) {
    const o = await ort().catch(() => null);
    if (!o) continue;
    if (orte.at(-1) !== o.hash) orte.push(o.hash);
    const am = o.hash === ziel.hash && o.titel.includes(ziel.titel);
    if (am && !da) { da = true; ende = Date.now() + ms; } else if (da && !am) weg = true;
  }
  return { gut: da && !weg, weg, text: orte.join(" → ") };
}
try {
  await bis("WebDriver", () => fetch(`http://127.0.0.1:${port}/status`).then((r) => r.ok));
  await starte();
  await bis("Beispieldaten ansehen", () => exec("const k = (re) => [...document.querySelectorAll('button')].find((b) => re.test(b.textContent)); k(/Los geht/)?.click(); const b = k(/Beispieldaten ansehen/); b?.click(); return !!b"), 60_000);
  await oberflaeche();
  const ziel = await bis("Projektnotiz in den Beispieldaten", () => exec("const s = window.__bergworkTest.store.getState(); for (const g of s.pages) { const c = s.sections.find((x) => x.id === g.sectionId), p = c && s.projects.find((x) => x.notebookId === c.notebookId); if (p) return { id: g.id, titel: g.title, projekt: p.id, hash: `#/project/${p.id}/notes?item=${g.id}` }; } return null"));
  await persoenlich();
  await warte(2000); // letzter Ort und Daten auf der Platte

  const link = `bergwork://o/note?p=${encodeURIComponent(ziel.projekt)}&x=${encodeURIComponent(ziel.id)}`;
  for (let i = 1; i <= 2; i++) {
    await starte(link);
    await oberflaeche();
    const r = await bleibt(ziel, 5000, 20_000);
    sag(r.gut, `Start ${i} mit Link, zuletzt persönliche Notizen: bleibt 5 s auf der Projektnotiz${r.gut ? "" : ` – ${r.text}`}`, !r.weg);
    await bild(`start-${i}`);
    await persoenlich();
    await warte(1500);
  }
  sag(lies("app.log").includes("[link] App mit einem berg:work-Link gestartet"), "app.log: App mit einem berg:work-Link gestartet", false);

  const daneben = [];
  for (const abstand of [0, 10, 30, 80, 200]) {
    await geh("#/personal/files");
    await warte(300);
    await exec("const [z, n, ms] = arguments; location.hash = n; setTimeout(() => { location.hash = z; }, ms); return true", ziel.hash, PERSOENLICH, abstand);
    const r = await bleibt(ziel, 700, 5000);
    if (!r.gut) daneben.push(`${abstand} ms: ${r.text}`);
    if (r.weg) falsch = true;
  }
  sag(!daneben.length, `5 Sprünge 0–200 ms nach dem Öffnen der persönlichen Notizen${daneben.length ? ` – daneben: ${daneben.join(" | ")}` : ""}`);

  // belegt die Korrektur aus #411: neue Adresse und Klick im selben Augenblick, also sicher vor dem `hashchange`
  await persoenlich();
  const klick = await exec("const s = window.__bergworkTest.store.getState(), buch = s.notebooks.filter((b) => b.scope === 'personal').map((b) => b.id), teil = s.sections.filter((c) => buch.includes(c.notebookId)).map((c) => c.id), seiten = s.pages.filter((g) => teil.includes(g.sectionId)); const name = (r) => r.querySelector('.nt-row-label')?.textContent.trim(); const zeile = [...document.querySelectorAll('.nt-row:not(.is-selected)')].find((r) => seiten.some((g) => g.title === name(r))); if (!zeile) return null; const id = seiten.find((g) => g.title === name(zeile)).id; location.hash = arguments[0]; zeile.click(); return { hash: location.hash, id }", ziel.hash);
  if (!klick) sag(false, "Anklicken bei ausstehendem hashchange: keine zweite persönliche Seite in der Liste, Fall trifft nichts", false);
  else {
    const r = await bleibt(ziel, 1500, 5000);
    const gut = klick.hash === ziel.hash && r.gut;
    sag(gut, `Anklicken bei ausstehendem hashchange (#411): Ziel bleibt${gut ? "" : ` nicht – sofort ${klick.hash}, dann ${r.text}`}`, klick.hash === ziel.hash && !r.weg);
    await bild("anklicken");

    await geh(`${PERSOENLICH}?item=${klick.id}`);
    await bis("zweite persönliche Seite", async () => { const o = await ort(); return o.hash === `${PERSOENLICH}?item=${klick.id}` && o.titel && !o.titel.includes(ziel.titel); });
    await warte(500);
    await exec("const [z, id] = arguments; window.__bergworkTest.store.applyExternal((d) => { d.pages = d.pages.filter((g) => g.id !== id); }); location.hash = z; return true", ziel.hash, klick.id);
    const w = await bleibt(ziel, 1500, 5000);
    sag(w.gut, `Gezeigte persönliche Seite verschwindet (Abgleich), zugleich kommt der Sprung: Ziel bleibt${w.gut ? "" : ` nicht – ${w.text}`}`, !w.weg);
  }
} catch (e) {
  sag(false, e.message, /nicht erreicht|aborted due to timeout/.test(e.message));
  try { await bild("fehler"); } catch { /* Fenster schon weg */ }
}
druck.miss();
druck.ende();
if (sid) await wd("DELETE", `/session/${sid}`).catch(() => undefined);
for (const g of [fahrer.pid, xvfb.pid]) try { process.kill(-g, "SIGKILL"); } catch { /* schon beendet */ }
await warte(500);
auspackenWeg(h);
const ende = urteil({ ok, zuSpaet: !falsch, druckHoch: druck.hoch() });
console.log(`  ${druck.text()}`);
console.log(`LINK-PROBE: ${ende.wort}${ok ? "" : ` (Daten: ${h})`}`);
process.exit(ende.exit);
