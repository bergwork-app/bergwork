#!/usr/bin/env node
// Projektfenster-Probe am gebauten Programm (Linux): Projekt in eigenem Fenster öffnen, danach im Hauptfenster UND im Projektfenster
// etwas ändern. Rot, wenn eine der Änderungen nicht im state.journal landet. Anlass (#400, 22.12.2026): Mit offenem Projektfenster
// speicherte das Hauptfenster nichts mehr; am Bildschirm sah alles richtig aus, Start-Probe und Unit-Tests waren grün.
//
//   NATIVE_DRIVER=/pfad/WebKitWebDriver node scripts/projektfenster-probe.mjs <Programm oder .AppImage> [Bilder-Ordner]
//
// WebKitWebDriver steckt unter Arch im Paket webkitgtk-6.0 (Entpacken genügt). Eigenes HOME, eigene Daten, eigene D-Bus-Sitzung und
// Xvfb: die echte App bleibt unberührt. Eingaben klein schreiben: der Treiber verliert die Umschalttaste.
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { AUF_PLATTE, auspackenWeg, druckwaechter, urteil } from "./druck.mjs";

const [programm, bilder] = process.argv.slice(2);
// Namen aus der Demo, deutsch wie LANG unten, an einer Stelle mit dem Test (tests/demo-namen.json): allgemeines Büro
// ab 0.1.105, dazu das Standardbüro älterer Fassungen
const DEMO = JSON.parse(readFileSync(new URL("../tests/demo-namen.json", import.meta.url), "utf8")).de;
const einer = (i) => [DEMO.projekte[i], DEMO.frueher[i]].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
const [PROJEKT, PROJEKT_ZWEI] = [einer(0), einer(1)];
const treiber = process.env.NATIVE_DRIVER ?? "/usr/bin/WebKitWebDriver";
if (!programm || !existsSync(programm) || !existsSync(treiber)) {
  console.error(!programm || !existsSync(programm) ? "Aufruf: projektfenster-probe.mjs <Programm> [Bilder-Ordner]" : `WebKitWebDriver fehlt: ${treiber} (NATIVE_DRIVER)`);
  process.exit(2);
}
if (bilder) mkdirSync(bilder, { recursive: true });
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
const port = await new Promise((r) => { const s = net.createServer().listen(0, "127.0.0.1", () => { const p = s.address().port; s.close(() => r(p)); }); });

const h = mkdtempSync(path.join(process.env.TMPDIR ?? AUF_PLATTE, "bw-pf-"));
for (const d of ["heim", "daten", "run", "tmp"]) mkdirSync(path.join(h, d), { mode: 0o700 });
writeFileSync(path.join(h, "daten/api.json"), '{"enabled":false,"port":47971}');
const xvfb = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"], detached: true });
const display = await Promise.race([new Promise((r) => xvfb.stdio[3].once("data", (d) => r(String(d).trim()))), warte(20_000)]);
const env = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "de_DE.UTF-8", HOME: path.join(h, "heim"), XDG_RUNTIME_DIR: path.join(h, "run"), TMPDIR: path.join(h, "tmp"), BERGWORK_DATA_DIR: path.join(h, "daten"), GDK_BACKEND: "x11", LIBGL_ALWAYS_SOFTWARE: "1", WEBKIT_DISABLE_DMABUF_RENDERER: "1", APPIMAGE_EXTRACT_AND_RUN: "1", TAURI_WEBVIEW_AUTOMATION: "true", DISPLAY: `:${display}` };
const fahrer = spawn("dbus-run-session", ["--", treiber, `--port=${port}`], { env, detached: true, stdio: "ignore" });

// ---------------------------------------------------------------- WebDriver (W3C, ohne Abhängigkeiten wie scripts/e2e-tauri.mjs)
let sid = "";
async function wd(method, url, body) {
  const r = await fetch(`http://127.0.0.1:${port}${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`${method} ${url}: ${JSON.stringify(j.value ?? j).slice(0, 300)}`);
  return j.value;
}
const s = (url) => `/session/${sid}${url}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
async function bis(was, f, ms = 20_000) {
  let letzter;
  for (const ende = Date.now() + ms; Date.now() < ende; await warte(300)) {
    try { const v = await f(); if (v) return v; } catch (e) { letzter = e; }
  }
  throw new Error(`${was} nicht erreicht${letzter ? ` (${letzter.message.slice(0, 160)})` : ""}`);
}
const FINDE = "const re = new RegExp(arguments[1]); return [...document.querySelectorAll(arguments[0])].filter((e) => e.checkVisibility()).find((e) => re.test((e.getAttribute('aria-label') || '') + '|' + e.textContent.trim()))";
const element = (sel, re, ms) => bis(`„${re}“`, async () => { const r = await exec(FINDE, sel, re); return r && Object.values(r)[0]; }, ms);
const klick = async (sel, re, ms) => wd("POST", s(`/element/${await element(sel, re, ms)}/click`), {});
const tippe = async (text) => wd("POST", s(`/element/${Object.values(await wd("GET", s("/element/active")))[0]}/value`), { text });
const bild = async (name) => bilder && writeFileSync(path.join(bilder, `${name}.png`), Buffer.from(await wd("GET", s("/screenshot")), "base64"));
const rechtsklick = (id) => wd("POST", s("/actions"), { actions: [{ type: "pointer", id: "maus", parameters: { pointerType: "mouse" }, actions: [{ type: "pointerMove", duration: 50, origin: { "element-6066-11e4-a52e-4f735466cecf": id }, x: 0, y: 0 }, { type: "pointerDown", button: 2 }, { type: "pointerUp", button: 2 }] }] });
const TASTE = { f2: "\uE032", strgA: "\uE009a\uE000", eingabe: "\uE007" };

// ---------------------------------------------------------------- Ablauf
const lies = (n) => { const f = path.join(h, "daten", n); return existsSync(f) ? readFileSync(f, "utf8") : ""; };
const aufPlatte = (text) => bis(text, () => lies("state.journal").includes(text) || lies("state.json").includes(text), 12_000).then(() => true, () => false);
const druck = druckwaechter();
let ok = true, falsch = false; // falsch: nicht nur zu spät
const sag = (gut, text, warten = true) => { console.log(`${gut ? "✓" : "✗"} ${text}`); if (!gut) { ok = false; if (!warten) falsch = true; } };
try {
  await bis("WebDriver", () => fetch(`http://127.0.0.1:${port}/status`).then((r) => r.ok));
  sid = (await wd("POST", "/session", { capabilities: { alwaysMatch: { "webkitgtk:browserOptions": { binary: path.resolve(programm), args: [] } } } })).sessionId;
  await klick("button", "Los geht", 60_000);
  await klick("button", "Beispieldaten ansehen");
  await element(".project-row", PROJEKT, 30_000);
  await warte(2500);
  const spaeter = await exec(FINDE, "button", "\\|Später$"); // Rundgang
  if (spaeter) await wd("POST", s(`/element/${Object.values(spaeter)[0]}/click`), {});
  const [haupt] = await wd("GET", s("/window/handles"));

  await rechtsklick(await element(".project-row", PROJEKT));
  await klick("[role=menuitem]", "In neuem Tab öffnen");
  await klick("button", "In eigenem Fenster öffnen");
  const projekt = await bis("zweites Fenster", async () => (await wd("GET", s("/window/handles"))).find((w) => w !== haupt)).catch(() => null);
  sag(!!projekt, "Projektfenster geht auf");
  await warte(4000);

  await wd("POST", s("/window"), { handle: haupt });
  await klick(".project-row", PROJEKT_ZWEI);
  await warte(800);
  await tippe(TASTE.f2);
  await warte(800);
  await tippe(TASTE.strgA);
  await tippe(`probe hauptfenster${TASTE.eingabe}`);
  sag(await aufPlatte("probe hauptfenster"), "Änderung im Hauptfenster steht auf der Platte");
  await bild("hauptfenster");

  if (projekt) {
    await wd("POST", s("/window"), { handle: projekt });
    await klick("button, a, [role=tab]", "Aufgaben");
    await klick("button", "Neue Aufgabe");
    await warte(700);
    await tippe(`probe projektfenster${TASTE.eingabe}`);
    sag(await aufPlatte("probe projektfenster"), "Änderung im Projektfenster steht auf der Platte");
    await bild("projektfenster");
  }
} catch (e) {
  sag(false, e.message, /nicht erreicht/.test(e.message));
  try {
    await bild("fehler");
    console.log(`  Knöpfe: ${(await exec("return [...document.querySelectorAll('button,[role=menuitem]')].filter((b) => b.checkVisibility()).map((b) => (b.getAttribute('aria-label') || b.textContent).trim().slice(0, 28)).slice(0, 40)")).join(" · ")}`);
  } catch { /* Fenster schon weg */ }
}
const abgewiesen = lies("app.log").split("\n").filter((l) => /\[seite\].*(abgewiesen|ohne Seitennummer)/.test(l));
sag(!abgewiesen.length, `app.log ohne abgewiesene Aufrufe${abgewiesen.length ? `: ${abgewiesen[0].slice(0, 170)}` : ""}`, false);
for (const g of [fahrer.pid, xvfb.pid]) try { process.kill(-g, "SIGKILL"); } catch { /* schon beendet */ }
await warte(500);
auspackenWeg(h);
const ende = urteil({ ok, zuSpaet: !falsch, druckHoch: druck.hoch() });
console.log(`  ${druck.text()}`);
console.log(`PROJEKTFENSTER-PROBE: ${ende.wort}${ok ? "" : ` (Daten: ${h})`}`);
process.exit(ende.exit);
