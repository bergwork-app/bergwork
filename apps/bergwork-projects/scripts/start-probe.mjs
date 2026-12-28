#!/usr/bin/env node
// Start-Probe vor jedem Go: Startet die GEBAUTE App wirklich? Grün nur, wenn die Oberfläche „Erstes Bild“ ins app.log schreibt; sonst rot
// samt den JavaScript-Fehlern der Seite. Anlass (#400, 22.12.2026): Clippy, Unit-Tests und Bau grün, Fenster in richtiger Größe da – aber leer.
//
//   node scripts/start-probe.mjs linux <Programm oder .AppImage> [--dist <dist-desktop>] [--sekunden 60]
//   node scripts/start-probe.mjs android <app.apk> [--sekunden 60]      (laufender Emulator, adb im PATH; App-Daten bleiben)
//   node scripts/start-probe.mjs seite [--dist <dist-desktop>]          (nur die Seitenfehler in Chrome, nicht am PC)
//
// Linux: eigenes HOME, eigene Daten, eigene D-Bus-Sitzung, Xvfb – die echte App und ihre Daten bleiben unberührt. WebKitGTK gibt im
// Release-Bau keine Seitenfehler heraus; bei Rot läuft deshalb derselbe Oberflächen-Bau (--dist) in Chrome, mit Tauris Schnittstelle so
// schreibgeschützt wie im Original (tauri scripts/core.js). Das findet Fehler beim Laden, nicht solche, die nur WebKit hat.
// Am PC startet dafür kein Browser (docs/testing/STRATEGY.md, „Wo läuft was“): Die Probe nennt dort den Aufruf für den Laptop.
// Android: die Fehler kommen aus der laufenden Webansicht. Exit 0 grün, 1 rot, 2 falsch aufgerufen, 3 nicht
// gemessen: Das Bild kam zu spät, aber dem Rechner fehlte Speicher oder Platte (druck.mjs) – in Ruhe wiederholen.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import http from "node:http";
import { homedir, tmpdir, userInfo } from "node:os";
import path from "node:path";
import { AUF_PLATTE, auspackenWeg, druckwaechter, urteil } from "./druck.mjs";
import { browserForbidden } from "../../../sites/fernwork/test/support/rechner.mjs";

const [art, ...args] = process.argv.slice(2);
const [datei, ...rest] = art === "seite" ? [null, ...args] : args;
const opt = (n, v) => (rest.includes(n) ? rest[rest.indexOf(n) + 1] : v);
const GRENZE = Number(opt("--sekunden", "60")) * 1000;
const APP = path.resolve(import.meta.dirname, "..");
const DIST = path.resolve(opt("--dist", path.join(APP, "dist-desktop")));
const AM_LAPTOP = "flotte run --auf laptop -- bash -c 'npm run build:desktop && node scripts/start-probe.mjs seite'";
const PAKET = "app.bergwork.projects";
const MARKE = "Erstes Bild nach";
const warte = (ms) => new Promise((r) => setTimeout(r, ms));
if (art === "seite") process.exit((await fehlerInChrome()) === 0 ? 0 : 1);
if (!["linux", "android"].includes(art) || !datei || !existsSync(datei)) {
  console.error("Aufruf: start-probe.mjs linux <Programm> [--dist <Ordner>] | android <app.apk> | seite [--dist <Ordner>]");
  process.exit(2);
}
const druck = druckwaechter();
let zuSpaet = false; // das Programm lief noch, nur das Bild fehlte
const ok = art === "linux" ? await linux(path.resolve(datei)) : await android(path.resolve(datei));
const ende = urteil({ ok, zuSpaet, druckHoch: druck.hoch() });
console.log(`  ${druck.text()}`);
console.log(`START-PROBE: ${ende.wort}`);
process.exit(ende.exit);

/** Bis die Marke im Protokoll steht; Antwort: die Zeile oder null */
async function aufMarke(lesen, vorbei = () => false) {
  for (const ende = Date.now() + GRENZE; Date.now() < ende; await warte(500)) {
    const schluss = vorbei();
    const zeile = lesen().split("\n").find((l) => l.includes(MARKE));
    if (zeile) return zeile.trim();
    if (schluss) return null;
  }
  return null;
}

async function linux(programm) {
  const h = mkdtempSync(path.join(process.env.TMPDIR ?? AUF_PLATTE, "bw-start-"));
  for (const d of ["heim", "daten", "run", "tmp"]) mkdirSync(path.join(h, d), { mode: 0o700 });
  writeFileSync(path.join(h, "daten/api.json"), '{"enabled":false,"port":47951}');
  const env = { PATH: "/usr/local/bin:/usr/bin:/bin", LANG: "de_DE.UTF-8", HOME: path.join(h, "heim"), XDG_RUNTIME_DIR: path.join(h, "run"), TMPDIR: path.join(h, "tmp"), BERGWORK_DATA_DIR: path.join(h, "daten"), GDK_BACKEND: "x11", LIBGL_ALWAYS_SOFTWARE: "1", WEBKIT_DISABLE_DMABUF_RENDERER: "1", APPIMAGE_EXTRACT_AND_RUN: "1" };
  // eigenes Display (Xvfb wählt eine freie Nummer und nennt sie): `xvfb-run -a` gibt zwei gleichzeitigen Läufen dieselbe
  const x = spawn("Xvfb", ["-displayfd", "3", "-screen", "0", "1600x1000x24", "-nolisten", "tcp"], { stdio: ["ignore", "ignore", "ignore", "pipe"], detached: true });
  const nr = await Promise.race([new Promise((r) => x.stdio[3].once("data", (d) => r(String(d).trim()))), warte(20_000)]);
  if (!nr) return console.log("✗ Xvfb startet nicht"), false;
  // eigene Prozessgruppe: am Ende genau diese beenden, nie nach Namen (die echte App kann laufen)
  const p = spawn("dbus-run-session", ["--", programm], { env: { ...env, DISPLAY: `:${nr}` }, detached: true, stdio: "ignore" });
  let aus = null;
  p.on("exit", (code) => (aus = code ?? "Signal"));
  const log = path.join(h, "daten/app.log");
  const lesen = () => (existsSync(log) ? readFileSync(log, "utf8") : "");
  const zeile = await aufMarke(lesen, () => aus !== null);
  const text = lesen();
  const vorzeitig = aus; // vor dem eigenen Beenden festhalten
  zuSpaet = vorzeitig === null;
  try { process.kill(-p.pid, "SIGTERM"); } catch { /* schon beendet */ }
  await warte(1500);
  for (const g of [p.pid, x.pid]) try { process.kill(-g, "SIGKILL"); } catch { /* schon beendet */ }
  auspackenWeg(h);
  if (zeile) {
    // xdg-document-portal hängt $XDG_RUNTIME_DIR/doc ein: erst aushängen, dann nur diesen Ordner entfernen
    try { execFileSync("fusermount3", ["-uz", path.join(h, "run/doc")], { stdio: "ignore" }); } catch { /* nicht eingehängt */ }
    try { execFileSync("rm", ["-rf", "--one-file-system", h], { stdio: "ignore" }); } catch { /* Dienste legen noch Dateien an */ }
    console.log(`✓ ${zeile}`);
    return true;
  }
  console.log(`✗ kein „${MARKE}“ in ${GRENZE / 1000} s${vorzeitig === null ? ", das Programm lief noch (leeres Fenster)" : `, Programm von selbst beendet (${vorzeitig})`}. app.log (${log}):`);
  console.log(text.split("\n").filter(Boolean).slice(-8).map((l) => `    ${l.slice(0, 200)}`).join("\n") || "    leer");
  await fehlerInChrome();
  return false;
}

/** Antwort: Zahl der Seitenfehler, `null` = nicht geprüft */
async function fehlerInChrome() {
  // das echte Heim, nicht $HOME: Proben laufen auch mit eigenem HOME, die Sperre gilt trotzdem
  if (browserForbidden({ FW_CLOUD_DIR: process.env.FW_CLOUD_DIR || path.join(userInfo().homedir, "Workspace/fw-cloud") })) {
    console.log("  Seitenfehler nicht geprüft: Am PC startet kein Browser. Am Laptop, derselbe Arbeitsbaum (in apps/bergwork-projects):");
    console.log(`    ${AM_LAPTOP}`);
    return null;
  }
  if (!existsSync(path.join(DIST, "index.html"))) return console.log(`  Seitenfehler nicht geprüft: ${DIST}/index.html fehlt (--dist)`), null;
  const chrome = ["/usr/bin/google-chrome-stable", "/usr/bin/chromium", ...finde(path.join(homedir(), ".cache/ms-playwright"), /^chrome(-headless-shell)?$/)].find((c) => existsSync(c));
  if (!chrome) return console.log("  Seitenfehler nicht geprüft: kein Chrome gefunden"), null;
  const typ = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json", ".wasm": "application/wasm", ".woff2": "font/woff2" };
  const srv = http.createServer((q, s) => {
    const f = path.join(DIST, path.normalize(decodeURIComponent(new URL(q.url, "http://x").pathname)));
    const ziel = f.startsWith(DIST) && existsSync(f) && statSync(f).isFile() ? f : path.join(DIST, "index.html");
    let inhalt = readFileSync(ziel);
    // Seitennummer wie src-tauri/src/seite.rs sie einträgt
    if (ziel.endsWith("index.html")) inhalt = inhalt.toString().replace(/<head>/i, '<head><meta name="bergwork-seite" content="1">');
    s.writeHead(200, { "content-type": typ[path.extname(ziel)] ?? "application/octet-stream" }).end(inhalt);
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const prof = mkdtempSync(path.join(process.env.TMPDIR ?? tmpdir(), "bw-start-chrome-"));
  const c = spawn(chrome, ["--headless=new", "--no-first-run", "--disable-gpu", "--remote-debugging-port=0", `--user-data-dir=${prof}`, "about:blank"], { stdio: "ignore", detached: true });
  try {
    const pf = path.join(prof, "DevToolsActivePort");
    for (let i = 0; i < 60 && !existsSync(pf); i++) await warte(250);
    const port = readFileSync(pf, "utf8").split("\n")[0];
    // Tauris Schnittstelle: alles schreibgeschützt wie in core.js; Aufrufe bleiben offen (es gibt hier keine Rust-Seite)
    const tauri = `(() => { const i = {}; const fest = (o, k, value) => Object.defineProperty(o, k, { value }); fest(window, "__TAURI_INTERNALS__", i); let n = 0;
      fest(i, "transformCallback", () => ++n); fest(i, "unregisterCallback", () => {}); fest(i, "runCallback", () => {}); fest(i, "callbacks", new Map()); fest(i, "convertFileSrc", (p, s = "asset") => s + "://localhost/" + encodeURIComponent(p));
      fest(i, "invoke", () => new Promise(() => {})); fest(i, "metadata", { currentWindow: { label: "main" }, currentWebview: { windowLabel: "main", label: "main" } }); fest(i, "plugins", {}); })()`;
    return await seitenfehler(`http://127.0.0.1:${port}`, { vorher: tauri, url: `http://127.0.0.1:${srv.address().port}/` }, "Chrome, derselbe Oberflächen-Bau");
  } catch (e) {
    console.log(`  Seitenfehler nicht geprüft: ${e.message}`);
    return null;
  } finally {
    try { process.kill(-c.pid, "SIGKILL"); } catch { /* schon beendet */ }
    srv.close();
  }
}

function finde(ordner, name, tiefe = 3) {
  if (!existsSync(ordner) || tiefe < 0) return [];
  return readdirSync(ordner, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? finde(path.join(ordner, e.name), name, tiefe - 1) : name.test(e.name) ? [path.join(ordner, e.name)] : []));
}

/** Seite (neu) laden und Ausnahmen, Konsolenfehler und fehlgeschlagene Dateien ausgeben */
async function seitenfehler(cdp, { vorher, url } = {}, woher) {
  const ziel = (await (await fetch(`${cdp}/json/list`)).json()).find((z) => z.type === "page");
  if (!ziel) return console.log("  Seitenfehler nicht geprüft: keine Seite gefunden"), null;
  const ws = new WebSocket(ziel.webSocketDebuggerUrl);
  await new Promise((r, x) => ((ws.onopen = r), (ws.onerror = () => x(new Error("CDP nicht erreichbar")))));
  let id = 0;
  const offen = new Map(), gesehen = new Set();
  const ruf = (method, params = {}) => new Promise((r) => (offen.set(++id, r), ws.send(JSON.stringify({ id, method, params }))));
  const melde = (t) => gesehen.size < 12 && !gesehen.has(t) && (gesehen.add(t), console.log(`  ${t.replaceAll("\n", "\n    ")}`));
  ws.onmessage = (m) => {
    const d = JSON.parse(m.data);
    if (d.id) return offen.get(d.id)?.(d.result ?? {});
    if (d.method === "Runtime.exceptionThrown") { const e = d.params.exceptionDetails; melde(`JAVASCRIPT-FEHLER: ${(e.exception?.description ?? e.text).slice(0, 600)}`); }
    if (d.method === "Runtime.consoleAPICalled" && d.params.type === "error") melde(`Konsole: ${d.params.args.map((a) => a.value ?? a.description ?? "").join(" ").slice(0, 300)}`);
    if (d.method === "Network.loadingFailed" && !d.params.canceled) melde(`Datei nicht geladen: ${d.params.type} ${d.params.errorText}`);
  };
  console.log(`  Seitenfehler (${woher}):`);
  for (const b of ["Runtime.enable", "Network.enable", "Page.enable"]) await ruf(b);
  if (vorher) await ruf("Page.addScriptToEvaluateOnNewDocument", { source: vorher });
  await (url ? ruf("Page.navigate", { url }) : ruf("Page.reload"));
  await warte(8000);
  const n = (await ruf("Runtime.evaluate", { expression: "document.getElementById('root')?.childElementCount ?? -1", returnByValue: true })).result?.value;
  if (!gesehen.size) console.log("  keine");
  console.log(`  Elemente in #root: ${n}`);
  ws.close();
  return gesehen.size;
}

async function android(apk) {
  const adb = (...a) => execFileSync("adb", a, { encoding: "utf8", maxBuffer: 64e6 });
  const log = `/data/data/${PAKET}/app.log`;
  adb("root"); adb("wait-for-device");
  adb("install", "-r", "-d", apk);
  adb("shell", "am", "force-stop", PAKET);
  // nur Zeilen nach diesem Start zählen: das Protokoll bleibt über Starts erhalten
  const lesen = () => { try { return adb("exec-out", "cat", log); } catch { return ""; } };
  const vorher = lesen().length;
  adb("shell", "am", "start", "-n", `${PAKET}/.MainActivity`);
  const neu = () => { const t = lesen(); return t.length >= vorher ? t.slice(vorher) : t; };
  const zeile = await aufMarke(neu);
  if (zeile) return console.log(`✓ ${zeile}`), true;
  try { zuSpaet = !!adb("shell", "pidof", PAKET).trim(); } catch { /* Programm weg: rot */ }
  console.log(`✗ kein „${MARKE}“ in ${GRENZE / 1000} s. app.log seit dem Start:`);
  console.log(neu().split("\n").filter(Boolean).slice(-8).map((l) => `    ${l.slice(0, 200)}`).join("\n") || "    leer");
  try {
    const pid = adb("shell", "pidof", PAKET).trim();
    const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`).trim();
    await seitenfehler(`http://127.0.0.1:${port}`, {}, "laufende Webansicht");
    adb("forward", "--remove", `tcp:${port}`);
  } catch (e) { console.log(`  Seitenfehler nicht geprüft: ${e.message.split("\n")[0]}`); }
  return false;
}
