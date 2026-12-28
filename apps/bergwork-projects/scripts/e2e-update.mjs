// Ende-zu-Ende-Test des Updates aus der App (docs/RELEASE.md) mit echten Release-Paketen:
//
//   env -u WAYLAND_DISPLAY xvfb-run -a env NATIVE_DRIVER=/pfad/WebKitWebDriver \
//     node scripts/e2e-update.mjs <alte .AppImage> <Ausgabe-Ordner der neuen Version (latest.json, .AppImage, .sig)>
//
// „Installiert“ die alte AppImage in einen Temp-Ordner (wie ~/Applications, ohne root), startet sie über tauri-driver
// mit eigenem Datenordner, startet die Demo und ändert Daten. Ein lokaler HTTPS-Server (eigene Test-CA über
// SSL_CERT_FILE – der Release-Build verlangt https) liefert latest.json der neuen Version. Die App findet das Update,
// zeigt „Update bereit – neu starten“, installiert es (AppImage ersetzt sich selbst) und startet neu. Geprüft:
// AppImage-Datei = neue Version, Sicherung vor dem Update, Neustart hat den Hinweis übernommen, danach meldet die App
// die neue Version mit unveränderten Daten und findet kein weiteres Update.
// Exit 0 bestanden, 1 rot, 3 nicht gemessen: Nur ein Warten lief ab, und dem Rechner fehlte Speicher oder Platte (druck.mjs).
// Umgebung: TAURI_DRIVER, NATIVE_DRIVER, E2E_OUT (Bericht, Bildschirmfotos), E2E_DRIVER_PORT (4444), E2E_UPDATE_PORT (47961).

import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import https from "node:https";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { druckwaechter, urteil } from "./druck.mjs";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const [oldImage, newDir] = process.argv.slice(2).map((p) => p && path.resolve(p));
if (!oldImage || !newDir || !fs.existsSync(oldImage) || !fs.existsSync(path.join(newDir, "latest.json"))) {
  console.error("Aufruf: node scripts/e2e-update.mjs <alte .AppImage> <Ordner mit latest.json der neuen Version>");
  process.exit(2);
}
const out = path.resolve(process.env.E2E_OUT ?? path.join(app, "test-results/e2e-update"));
fs.mkdirSync(out, { recursive: true });
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP ?? path.join(out, ".."), "bergwork-update-e2e-"));
const installed = path.join(tmp, "Applications", "bergwork-projects.AppImage");
const dataDir = path.join(tmp, "data");
const PORT = Number(process.env.E2E_DRIVER_PORT ?? 4444);
const UPDATE_PORT = Number(process.env.E2E_UPDATE_PORT ?? 47961);
const latest = JSON.parse(fs.readFileSync(path.join(newDir, "latest.json"), "utf8"));
const newFile = path.basename(decodeURIComponent(new URL(latest.platforms["linux-x86_64"].url).pathname));
const report = { oldImage, newDir, newVersion: latest.version, tmp, steps: [], requests: [], screenshots: [], ok: false };
const log = (msg) => {
  report.steps.push(msg);
  console.log(`• ${msg}`);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha = (file) => createHash("sha256").update(fs.readFileSync(file)).digest("hex");

// ---------------------------------------------------------------- HTTPS-Update-Server mit eigener CA

function certificates() {
  const dir = path.join(tmp, "tls");
  fs.mkdirSync(dir);
  const ssl = (...a) => {
    const r = spawnSync("openssl", a, { cwd: dir, encoding: "utf8" });
    if (r.status !== 0) throw new Error(`openssl ${a[0]}: ${r.stderr}`);
  };
  ssl("req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", "ca.key", "-out", "ca.pem", "-days", "2", "-subj", "/CN=bergwork-e2e-ca", "-addext", "basicConstraints=critical,CA:TRUE", "-addext", "keyUsage=critical,keyCertSign,cRLSign");
  ssl("req", "-newkey", "rsa:2048", "-nodes", "-keyout", "server.key", "-out", "server.csr", "-subj", "/CN=127.0.0.1");
  fs.writeFileSync(path.join(dir, "ext.cnf"), "subjectAltName=IP:127.0.0.1,DNS:localhost\nbasicConstraints=CA:FALSE\nextendedKeyUsage=serverAuth\nkeyUsage=digitalSignature,keyEncipherment\n");
  ssl("x509", "-req", "-in", "server.csr", "-CA", "ca.pem", "-CAkey", "ca.key", "-CAcreateserial", "-out", "server.pem", "-days", "2", "-extfile", "ext.cnf");
  // Systemzertifikate + Test-CA (rustls liest SSL_CERT_FILE)
  const system = ["/etc/ssl/certs/ca-certificates.crt", "/etc/ssl/cert.pem"].find((f) => fs.existsSync(f));
  const bundle = path.join(dir, "bundle.pem");
  fs.writeFileSync(bundle, `${system ? fs.readFileSync(system, "utf8") : ""}\n${fs.readFileSync(path.join(dir, "ca.pem"), "utf8")}`);
  return { key: fs.readFileSync(path.join(dir, "server.key")), cert: fs.readFileSync(path.join(dir, "server.pem")), bundle };
}

function serveUpdates(tls) {
  const base = `https://127.0.0.1:${UPDATE_PORT}`;
  const manifest = { ...latest, platforms: Object.fromEntries(Object.entries(latest.platforms).map(([k, v]) => [k, { ...v, url: `${base}/${encodeURIComponent(path.basename(decodeURIComponent(new URL(v.url).pathname)))}` }])) };
  const server = https.createServer({ key: tls.key, cert: tls.cert }, (req, res) => {
    const name = decodeURIComponent(new URL(req.url, base).pathname.slice(1));
    report.requests.push(`${req.method} /${name}`);
    if (name === "latest.json") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(manifest));
      return;
    }
    const file = path.join(newDir, path.basename(name));
    if (!fs.existsSync(file)) {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/octet-stream", "content-length": fs.statSync(file).size });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise((resolve) => server.listen(UPDATE_PORT, "127.0.0.1", () => resolve({ server, url: `${base}/latest.json` })));
}

// ---------------------------------------------------------------- WebDriver (wie scripts/e2e-tauri.mjs)

let sid = "";
let driver = null;
const driverBin = process.env.TAURI_DRIVER ?? path.join(os.homedir(), ".cargo/bin/tauri-driver");
const nativeDriver = process.env.NATIVE_DRIVER;
const driverLog = fs.createWriteStream(path.join(out, "tauri-driver.log"));
let env = { ...process.env };

async function wd(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url}: ${JSON.stringify(json.value ?? json).slice(0, 400)}`);
  return json.value;
}
const s = (url) => `/session/${sid}${url}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
// Ergebnis in der Seite ablegen und nachfragen statt `/execute/async`: dort kam mit WebKitWebDriver 2.54.5 und 0.1.21 nie eine
// Antwort (22.12.2026), obwohl die App längst gespeichert hatte
async function execAsync(script, ...args) {
  await exec(`window.__e2eAntwort = null; (function () { ${script} }).apply(null, [...arguments, (v) => { window.__e2eAntwort = { v: v ?? null }; }]); return true;`, ...args);
  return (await waitFor("Antwort der Seite", () => exec("return window.__e2eAntwort"), 180000)).v;
}
const state = (expr) => exec(`const t = window.__bergworkTest; const s = t.store.getState(); return (${expr});`);

async function waitFor(what, fn, timeout = 30000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await sleep(250);
  }
  throw new Error(`Zeitüberschreitung: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function screenshot(name) {
  const png = await wd("GET", s("/screenshot"));
  const file = path.join(out, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(png, "base64"));
  report.screenshots.push(file);
  log(`Bildschirmfoto ${file}`);
}

async function startSession() {
  driver?.kill();
  await sleep(500);
  driver = spawn(driverBin, ["--port", String(PORT), "--native-port", String(PORT + 1), ...(nativeDriver ? ["--native-driver", nativeDriver] : [])], { env, stdio: ["ignore", "pipe", "pipe"] });
  driver.stdout.pipe(driverLog, { end: false });
  driver.stderr.pipe(driverLog, { end: false });
  await waitFor("tauri-driver", () => fetch(`http://127.0.0.1:${PORT}/status`).then((r) => r.ok), 30000);
  const caps = { capabilities: { alwaysMatch: { "tauri:options": { application: installed } } } };
  sid = (await waitFor("WebDriver-Sitzung", () => wd("POST", "/session", caps), 90000)).sessionId;
  await waitFor("App geladen", () => exec("return document.querySelector('#root')?.children.length > 0"));
}

/** Prozesse der App mit unserem Datenordner (auch der vom Updater neu gestartete, ohne WebDriver) */
function ourProcesses() {
  const pids = [];
  for (const pid of fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p))) {
    try {
      const environ = fs.readFileSync(`/proc/${pid}/environ`, "utf8");
      const comm = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim();
      if (environ.includes(`BERGWORK_DATA_DIR=${dataDir}\0`) && comm.startsWith("bergwork-projec")) pids.push(Number(pid));
    } catch {
      /* beendet oder fremd */
    }
  }
  return pids;
}

/** Programmprozesse (nicht die AppImage-Laufzeit) mit ihrer ausführbaren Datei im Mount der jeweiligen AppImage */
function appProcesses() {
  return ourProcesses()
    .map((pid) => {
      try {
        return { pid, exe: fs.readlinkSync(`/proc/${pid}/exe`) };
      } catch {
        return null;
      }
    })
    .filter((p) => p && !/\.AppImage( \(deleted\))?$/.test(p.exe));
}

function describe(pid) {
  try {
    return `${pid} ${fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim().slice(0, 160)}`;
  } catch {
    return `${pid} (beendet)`;
  }
}

/** Bildschirm des virtuellen Displays (zeigt die neu gestartete App ohne WebDriver) */
function displayShot(name) {
  const file = path.join(out, `${name}.png`);
  const tool = ["magick", "import"].find((t) => spawnSync("which", [t]).status === 0);
  if (!tool || !process.env.DISPLAY) return;
  const r = spawnSync(tool, tool === "magick" ? ["import", "-window", "root", file] : ["-window", "root", file]);
  if (r.status === 0) {
    report.screenshots.push(file);
    log(`Bildschirmfoto (Display) ${file}`);
  }
}

// ---------------------------------------------------------------- Ablauf

async function main() {
  fs.mkdirSync(path.dirname(installed), { recursive: true });
  fs.copyFileSync(oldImage, installed);
  fs.chmodSync(installed, 0o755);
  log(`Installiert (ohne root): ${installed}`);
  const tls = certificates();
  const { server, url } = await serveUpdates(tls);
  log(`Update-Server ${url} → ${latest.version}`);
  env = { ...process.env, BERGWORK_DATA_DIR: dataDir, BERGWORK_E2E: "1", BERGWORK_UPDATE_URL: url, SSL_CERT_FILE: tls.bundle, BERGWORK_API_PORT: String(UPDATE_PORT + 1) };

  // 1. alte Version: Demo starten, Daten ändern
  await startSession();
  // Anmeldeseite: Willkommen → „Beispieldaten ansehen“ (shell/SignIn.tsx)
  await waitFor("Beispieldaten ansehen", () => exec(`const all = () => [...document.querySelectorAll("button")]; all().find((e) => /Los geht’s|Get started/.test(e.textContent))?.click(); const b = all().find((e) => /Beispieldaten ansehen|Explore sample data/.test(e.textContent)); b?.click(); return !!b;`));
  await waitFor("Testschnittstelle", () => exec("return !!window.__bergworkTest && !!document.querySelector('.titlebar')"));
  const before = await state("({ version: t.platform.info.version, project: s.projects[0].id })");
  if (before.version === latest.version) throw new Error(`Alte AppImage meldet schon ${before.version}`);
  await exec(`window.__bergworkTest.store.mutate("E2E", (d) => { d.projects.find((p) => p.id === arguments[0]).name = "E2E vor dem Update"; });`, before.project);
  await execAsync("const done = arguments[arguments.length - 1]; window.__bergworkTest.store.flush().then(() => done(true), (e) => done(String(e)));");
  // Bestand je Bereich (Listen im Zustand) mit Kennungen: nach dem Update darf in keinem etwas fehlen
  const bestand = () => state("Object.fromEntries(Object.entries(s).filter(([, v]) => Array.isArray(v) && v.length && v.every((x) => x && typeof x.id === 'string')).map(([k, v]) => [k, v.map((x) => x.id)]))");
  const vorher = await bestand();
  log(`Version ${before.version} läuft, Projekt ${before.project} umbenannt und gespeichert; Bestand: ${Object.entries(vorher).map(([k, v]) => `${k} ${v.length}`).join(", ")}`);
  const status = await waitFor("Update-Status", () => exec("const u = window.__bergworkTest.updateState.getUpdateState(); return u.currentVersion ? u : null;"));
  if (!status.supported) throw new Error(`App hält Updates für nicht möglich: ${status.reason}`);
  log(`Updates möglich (Kanal ${status.channel})`);

  // 2. Update finden und laden (dieselbe Funktion wie die automatische Prüfung)
  const info = await execAsync("const done = arguments[arguments.length - 1]; window.__bergworkTest.update.checkForUpdates({ quiet: true }).then(done, (e) => done(String(e)));");
  if (info?.version !== latest.version) throw new Error(`Update nicht gefunden: ${JSON.stringify(info)} / ${JSON.stringify(await exec("return window.__bergworkTest.updateState.getUpdateState()"))}`);
  log(`Update ${info.version} gefunden und geladen; Hinweise: ${JSON.stringify(info.notes.de).slice(0, 80)}`);
  await waitFor("Hinweis in der Titelleiste", () => exec("return !!document.querySelector('.titlebar-update')"));
  await screenshot("1-update-bereit");
  await exec("document.querySelector('.titlebar-update').click()");
  await waitFor("Update-Dialog", () => exec("return [...document.querySelectorAll('button')].some((b) => /Jetzt neu starten|Restart now/.test(b.textContent))"));
  await screenshot("2-update-dialog");

  // 3. Installieren und neu starten (Knopf im Dialog)
  const oldPids = ourProcesses();
  const oldApp = appProcesses();
  log(`Laufende Version: ${oldApp.map((p) => `pid ${p.pid} ${p.exe}`).join(", ")}`);
  // verzögert klicken: die App beendet sich beim Installieren, bevor WebDriver antworten könnte
  await exec("setTimeout(() => [...document.querySelectorAll('button')].find((b) => /Jetzt neu starten|Restart now/.test(b.textContent)).click(), 300); return true;");
  log("„Jetzt neu starten“ geklickt");
  await waitFor("AppImage ersetzt", () => sha(installed) === sha(path.join(newDir, newFile)), 60000);
  log("AppImage-Datei ist jetzt die neue Version");
  const backups = path.join(dataDir, "update-backups");
  const backup = await waitFor("Sicherung vor dem Update", () => fs.existsSync(backups) && fs.readdirSync(backups).find((d) => d.startsWith(`${before.version}-${latest.version}-`)));
  if (!fs.existsSync(path.join(backups, backup, "state.json"))) throw new Error("Sicherung ohne state.json");
  log(`Sicherung ${path.join("update-backups", backup)} mit state.json`);
  // Die neue Version liest beim Start den Hinweis (update-notice.json) und zeigt „Aktualisiert auf …“
  await waitFor("Hinweis übernommen", () => !fs.existsSync(path.join(dataDir, "update-notice.json")), 60000);
  log("Neu gestartete App hat den Update-Hinweis übernommen");
  // Programm-Prozesse (nicht die AppImage-Laufzeit, die den FUSE-Mount hält): alter beendet, neuer aus anderem Mount
  const restarted = await waitFor("neu gestartete App", () => {
    const now = appProcesses();
    return !now.some((p) => oldApp.some((o) => o.pid === p.pid)) && now.find((p) => !oldApp.some((o) => o.exe === p.exe));
  }, 30000).catch((e) => {
    report.processes = { before: oldApp, timeout: ourProcesses().map(describe) };
    throw e;
  });
  log(`Alter Programmprozess beendet, neu gestartet: pid ${restarted.pid} (${restarted.exe})`);
  const lingering = ourProcesses().filter((p) => oldPids.includes(p));
  if (lingering.length) log(`Hinweis: AppImage-Laufzeit der alten Version hält ihren Mount noch (pid ${lingering.join(", ")}), bis die neue App endet`);
  await sleep(1500);
  displayShot("3-nach-neustart-display");
  await wd("DELETE", s("")).catch(() => undefined);
  for (const pid of ourProcesses()) process.kill(pid, "SIGTERM");
  await waitFor("App beendet", () => ourProcesses().length === 0, 15000);

  // 4. erneut starten: neue Version, Daten unverändert, kein weiteres Update
  await startSession();
  await waitFor("Titelleiste", () => exec("return !!window.__bergworkTest && !!document.querySelector('.titlebar')"));
  const after = await state("({ version: t.platform.info.version, name: s.projects.find((p) => p.id === arguments[0])?.name, mode: t.store.getMode() })".replace("arguments[0]", JSON.stringify(before.project)));
  if (after.version !== latest.version) throw new Error(`Version nach dem Update: ${after.version}`);
  if (after.name !== "E2E vor dem Update" || after.mode !== "demo") throw new Error(`Daten nach dem Update verändert: ${JSON.stringify(after)}`);
  const nachher = await bestand();
  const fehlt = Object.entries(vorher).map(([k, ids]) => [k, ids.filter((id) => !(nachher[k] ?? []).includes(id))]).filter(([, ids]) => ids.length);
  report.bestand = { vorher: Object.fromEntries(Object.entries(vorher).map(([k, v]) => [k, v.length])), nachher: Object.fromEntries(Object.entries(nachher).map(([k, v]) => [k, v.length])) };
  if (fehlt.length) throw new Error(`Nach dem Update fehlen Einträge: ${fehlt.map(([k, ids]) => `${k} ${ids.length} (${ids.slice(0, 3).join(", ")})`).join("; ")}`);
  log(`Version ${after.version}, Daten unverändert (${after.name}), kein Eintrag fehlt in ${Object.keys(vorher).length} Bereichen`);
  // Ein Update ist keine Wiederherstellung (#402): Automationen dürfen danach nicht nach „Ereignissen von vor der Wiederherstellung“
  // fragen. Die alte Version kennt die gemerkte Eintragsnummer nicht; geprüft nach beiden Starts der neuen (Updater, WebDriver)
  const protokoll = () => (fs.existsSync(path.join(dataDir, "app.log")) ? fs.readFileSync(path.join(dataDir, "app.log"), "utf8") : "");
  const kennt402 = latest.version.localeCompare("0.1.102", undefined, { numeric: true }) >= 0;
  if (kennt402) {
    await sleep(35000); // Warteschlange nach 5 s, Zeitplan nach 20 s (features/automations/engine.ts)
    const w = await state("({ seit: s.wiederhergestellt ?? null, gehalten: (s.automationQueue ?? []).filter((q) => String(q.held ?? '').startsWith('restored|')).length, wartend: (s.automationQueue ?? []).length, automationen: (s.setup?.automations ?? []).length + Object.values(s.personalSetup ?? {}).flatMap((x) => x?.automations ?? []).length, laeufe: (s.automationRuns ?? []).length, merker: localStorage.getItem('bergwork:stand-nr') })");
    const anzeige = await exec("return /von vor der Wiederherstellung|from before (the )?restor/i.test(document.body.innerText)");
    const zeile = protokoll().split("\n").find((l) => /älterer Stand geladen|vor dem Wiederherstellen zurückgehalten/.test(l));
    if (w.seit || w.gehalten || anzeige || zeile) throw new Error(`Update gilt als Wiederherstellung: ${JSON.stringify({ ...w, anzeige, zeile })}`);
    log(`Keine Rückfrage „von vor der Wiederherstellung“ (${w.automationen} Automationen, ${w.laeufe} Läufe, ${w.wartend} wartende Ereignisse, gemerkte Nummer ${w.merker})`);
  }
  const again = await execAsync("const done = arguments[arguments.length - 1]; window.__bergworkTest.update.checkForUpdates({ quiet: true }).then(done, (e) => done(String(e)));");
  if (again !== null) throw new Error(`Weiteres Update gemeldet: ${JSON.stringify(again)}`);
  log("Keine weitere Aktualisierung gefunden");
  await screenshot("4-neue-version");
  await wd("DELETE", s("")).catch(() => undefined);
  for (const pid of ourProcesses()) process.kill(pid, "SIGTERM");
  // Gegenprobe: der Stand von vor dem Update zurückgespielt MUSS als älterer Stand erkannt werden, sonst beweist die Prüfung oben nichts
  if (kennt402) {
    await waitFor("App beendet", () => ourProcesses().length === 0, 15000);
    fs.renameSync(path.join(dataDir, "state.json"), path.join(dataDir, "state.json.neu"));
    if (fs.existsSync(path.join(dataDir, "state.journal"))) fs.renameSync(path.join(dataDir, "state.journal"), path.join(dataDir, "state.journal.neu"));
    for (const f of ["state.json", "state.journal"]) if (fs.existsSync(path.join(backups, backup, f))) fs.copyFileSync(path.join(backups, backup, f), path.join(dataDir, f));
    await startSession();
    await waitFor("Gegenprobe: „älterer Stand geladen“ im app.log", () => /älterer Stand geladen/.test(protokoll()), 40000);
    log(`Gegenprobe: zurückgespielte Sicherung erkannt (${protokoll().split("\n").find((l) => l.includes("älterer Stand geladen")).slice(26, 130)})`);
    await wd("DELETE", s("")).catch(() => undefined);
    for (const pid of ourProcesses()) process.kill(pid, "SIGTERM");
  }
  server.close();
  report.ok = true;
}

const druck = druckwaechter();
let zuSpaet = false;
main()
  .catch(async (error) => {
    zuSpaet = /^Zeitüberschreitung:/.test(error?.message ?? "");
    report.error = String(error?.stack ?? error);
    console.error(error);
    if (sid) await screenshot("fehler").catch(() => undefined);
    displayShot("fehler-display");
  })
  .finally(() => {
    driver?.kill();
    for (const pid of ourProcesses()) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* schon weg */
      }
    }
    const ende = urteil({ ok: report.ok, zuSpaet, druckHoch: druck.hoch() });
    report.druck = druck.text();
    report.urteil = ende.wort;
    fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
    console.log(report.druck);
    console.log(`Update-E2E ${report.ok ? "bestanden" : `fehlgeschlagen: ${ende.wort}`}`);
    process.exit(ende.exit);
  });
