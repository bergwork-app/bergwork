// Ende-zu-Ende-Test der Tauri-App über tauri-driver (W3C WebDriver, ohne weitere Abhängigkeiten).
//
//   env -u WAYLAND_DISPLAY xvfb-run -a node scripts/e2e-tauri.mjs [Programm]
//
// Startet die App mit eigenem Datenordner, startet die Demo, verbindet ein Projekt mit einem echten Ordner in einem
// Temp-Verzeichnis, legt dort über die Oberfläche einen Ordner an, benennt ihn um, löscht ihn (Papierkorb des
// Systems, hier ein eigener), stellt ihn mit Strg Z wieder her, prüft jede Änderung auf der Platte, spiegelt eine
// außen angelegte Datei zurück und prüft nach einem Neustart, dass der Zustand erhalten bleibt.
// Schnittstelle (docs/API-MCP.md): in Einstellungen → Verbindungen einschalten und einen Zugang anlegen, über HTTP eine
// Aufgabe anlegen (erscheint in der Oberfläche), MCP `tools/list` + `tools/call` (Streamable HTTP und stdio-Brücke),
// Löschen mit Bestätigung in der App, Widerruf; nach dem Neustart läuft die Schnittstelle mit demselben Token weiter.
// Umgebung: TAURI_DRIVER (Standard ~/.cargo/bin/tauri-driver), NATIVE_DRIVER (WebKitWebDriver bzw. msedgedriver),
// E2E_OUT (Ordner für Bericht und Bildschirmfotos), E2E_ONLY=api|files (nur ein Teil), E2E_API_PORT (Standard 47931).

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const win = process.platform === "win32";
const exe = win ? "bergwork-projects.exe" : "bergwork-projects";
const binary = path.resolve(process.argv[2] ?? [path.join(app, "src-tauri/target/release", exe), path.join(app, "src-tauri/target/debug", exe)].find((p) => fs.existsSync(p)) ?? "");
const out = path.resolve(process.env.E2E_OUT ?? path.join(app, "test-results/e2e-tauri"));
fs.mkdirSync(out, { recursive: true });
// Temp-Ordner auf derselben Platte wie das Benutzerverzeichnis: der Papierkorb landet dann im eigenen XDG_DATA_HOME
const tmp = fs.mkdtempSync(path.join(process.env.E2E_TMP ?? (win ? os.tmpdir() : path.join(out, "..")), "bergwork-e2e-"));
const dataDir = path.join(tmp, "data");
const disk = path.join(tmp, "Ablage", "26-E2E Projekt");
const report = { binary, tmp, disk, steps: [], ok: false, screenshots: [] };
const only = process.env.E2E_ONLY ?? "";
const apiPort = Number(process.env.E2E_API_PORT ?? 47931);

const log = (msg) => {
  report.steps.push(msg);
  console.log(`• ${msg}`);
};

// ---------------------------------------------------------------- WebDriver

// Eigene Ports, wenn mehrere Läufe gleichzeitig auf dem Rechner laufen (E2E_DRIVER_PORT, Standard 4444)
const PORT = Number(process.env.E2E_DRIVER_PORT ?? 4444);
let sid = "";

async function wd(method, url, body) {
  const res = await fetch(`http://127.0.0.1:${PORT}${url}`, { method, headers: { "content-type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`${method} ${url}: ${JSON.stringify(json.value ?? json).slice(0, 400)}`);
  return json.value;
}
const s = (url) => `/session/${sid}${url}`;
const exec = (script, ...args) => wd("POST", s("/execute/sync"), { script, args });
const execAsync = (script, ...args) => wd("POST", s("/execute/async"), { script, args });

async function waitFor(what, fn, timeout = 20000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Zeitüberschreitung: ${what} (${last instanceof Error ? last.message : JSON.stringify(last)})`);
}

async function find(css) {
  const el = await wd("POST", s("/element"), { using: "css selector", value: css });
  return Object.values(el)[0];
}

async function clickText(css, text) {
  const id = await waitFor(`${css} „${text}“`, () => exec(`return [...document.querySelectorAll(arguments[0])].find((e) => e.textContent.trim().includes(arguments[1])) ? true : false`, css, text));
  if (!id) return;
  await exec(`[...document.querySelectorAll(arguments[0])].find((e) => e.textContent.trim().includes(arguments[1])).click()`, css, text);
}

const KEY = { Null: "\uE000", Control: "\uE009", Shift: "\uE008", Enter: "\uE007", F2: "\uE032", Delete: "\uE017" };

async function keys(...combo) {
  const down = combo.map((k) => ({ type: "keyDown", value: KEY[k] ?? k }));
  const up = [...combo].reverse().map((k) => ({ type: "keyUp", value: KEY[k] ?? k }));
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions: [...down, ...up] }] });
  await wd("DELETE", s("/actions")).catch(() => undefined);
}

async function typeText(text) {
  const actions = [...text].flatMap((c) => [{ type: "keyDown", value: c }, { type: "keyUp", value: c }]);
  await wd("POST", s("/actions"), { actions: [{ type: "key", id: "kb", actions }] });
  await wd("DELETE", s("/actions")).catch(() => undefined);
}

async function screenshot(name) {
  const png = await wd("GET", s("/screenshot"));
  const file = path.join(out, `${name}.png`);
  fs.writeFileSync(file, Buffer.from(png, "base64"));
  report.screenshots.push(file);
  log(`Bildschirmfoto ${file}`);
}

/** Läuft die App noch? (AppImage: die Hülle endet, das Programm darin nicht immer – dann gilt der nächste Start als
 * zweite Instanz und übergibt an die alte.) Nach 10 s wird sie beendet. */
async function appGone() {
  if (win) return;
  const running = () => spawnSync("pgrep", ["-x", "bergwork-projec"]).status === 0;
  const end = Date.now() + 10000;
  while (running() && Date.now() < end) await new Promise((r) => setTimeout(r, 250));
  if (running()) {
    log("App lief nach dem Beenden der Sitzung weiter – beendet");
    spawnSync("pkill", ["-x", "bergwork-projec"]);
    await new Promise((r) => setTimeout(r, 1000));
  }
}

async function startSession() {
  await startDriver();
  const caps = { capabilities: { alwaysMatch: { "tauri:options": { application: binary } } } };
  const value = await waitFor("WebDriver-Sitzung", () => wd("POST", "/session", caps), 60000);
  sid = value.sessionId;
  await wait("App geladen", () => exec("return document.querySelector('#root')?.children.length > 0"));
}

const wait = (what, fn, t) => waitFor(what, fn, t);
const exists = (p) => fs.existsSync(p);
const state = (expr) => exec(`const t = window.__bergworkTest; const s = t.store.getState(); return (${expr});`);
const settled = () => execAsync("const done = arguments[arguments.length - 1]; window.__bergworkTest.sync.settled().then(() => done(true), (e) => done(String(e)));");


// ---------------------------------------------------------------- Schnittstelle (REST + MCP)

const apiBase = `http://127.0.0.1:${apiPort}`;
async function http(method, url, token, body, headers = {}) {
  const res = await fetch(`${apiBase}${url}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  const text = await res.text();
  let json = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* CSV o. ä. */
  }
  return { status: res.status, json, text };
}
const invoke = (cmd, args) => execAsync(`const done = arguments[arguments.length - 1]; window.__TAURI_INTERNALS__.invoke(arguments[0], arguments[1]).then((r) => done({ ok: r }), (e) => done({ error: String(e) }));`, cmd, args);
const MODERN = "2026-07-28";
const modern = (id, method, params = {}) => ({ jsonrpc: "2.0", id, method, params: { ...params, _meta: { "io.modelcontextprotocol/protocolVersion": MODERN, "io.modelcontextprotocol/clientInfo": { name: "e2e", version: "1" }, "io.modelcontextprotocol/clientCapabilities": {} } } });
const modernHeaders = (method, name) => ({ "mcp-protocol-version": MODERN, "mcp-method": method, ...(name ? { "mcp-name": name } : {}), accept: "application/json, text/event-stream" });

/** stdio-Brücke: Programm mit --mcp-stdio, Zeilen rein, Zeilen raus */
function stdioBridge(token, lines) {
  return new Promise((resolve, reject) => {
    const child = spawn(binary, ["--mcp-stdio"], { env: { ...process.env, BERGWORK_TOKEN: token, BERGWORK_API_URL: apiBase, BERGWORK_NO_KEYRING: "1" }, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (err += d));
    child.on("error", reject);
    child.on("close", () => resolve({ responses: out.split("\n").filter(Boolean).map((l) => JSON.parse(l)), stderr: err }));
    for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
    child.stdin.end();
    setTimeout(() => child.kill(), 30000);
  });
}

let apiToken = "";

async function apiSteps(project) {
  // Einstellungen → Verbindungen über die Oberfläche
  await exec("window.__bergworkTest.ui.openDialog({ type: 'personal-setup', section: 'connections' })");
  await wait("Verbindungen", () => exec("return !!document.querySelector('[role=switch][aria-label=Schnittstelle]')"));
  await exec("document.querySelector('[role=switch][aria-label=Schnittstelle]').click()");
  await wait("Schnittstelle läuft", async () => (await fetch(`${apiBase}/api/v1/health`).then((r) => r.json()).catch(() => null))?.api === "v1");
  log(`Schnittstelle eingeschaltet: ${apiBase}`);
  await clickText("button", "Neuer Zugang");
  await wait("Formular", () => exec("return !!document.querySelector('input[aria-label=\"Name des Zugangs\"]')"));
  await exec("document.querySelector('input[aria-label=\"Name des Zugangs\"]').focus()");
  await typeText("E2E-Skript");
  await clickText("[role=radio]", "Nie");
  await clickText("button", "Anlegen");
  apiToken = await wait("Token", () => exec("return document.querySelector('.api-token')?.textContent || null"));
  if (!/^bwp_[A-Za-z0-9_-]{43}$/.test(apiToken)) throw new Error(`Token sieht falsch aus: ${apiToken}`);
  log("Zugang „E2E-Skript“ angelegt (Lesen und ändern, ohne Rückfrage), Token in der Oberfläche angezeigt");
  if (fs.readFileSync(path.join(dataDir, "api-clients.json"), "utf8").includes(apiToken)) throw new Error("Token steht im Klartext auf der Platte");
  await new Promise((r) => setTimeout(r, 400)); // Dialog fertig eingeblendet
  await screenshot("5-verbindungen-token");
  await exec("window.__bergworkTest.ui.closeDialog()");

  // REST: ohne Token 401, mit Token Aufgabe anlegen → erscheint in der Oberfläche
  if ((await http("GET", "/api/v1/projects")).status !== 401) throw new Error("ohne Token nicht abgewiesen");
  if ((await http("GET", "/api/v1/projects", null, undefined, { origin: "https://evil.example" })).status !== 403) throw new Error("fremde Webseite nicht abgewiesen");
  const projects = await http("GET", "/api/v1/projects", apiToken);
  if (projects.status !== 200 || !projects.json.projects.some((p) => p.id === project.id)) throw new Error(`Projekte: ${projects.status} ${projects.text.slice(0, 200)}`);
  const title = `API-Aufgabe ${Date.now() % 100000}`;
  const created = await http("POST", "/api/v1/tasks", apiToken, { projectId: project.id, title, assigneeIds: ["me"], due: "2026-11-30" });
  if (created.status !== 201) throw new Error(`Aufgabe anlegen: ${created.status} ${created.text}`);
  log(`REST: POST /api/v1/tasks → 201 („${title}“)`);
  await exec("location.hash = arguments[0]", `#/project/${project.id}/tasks`);
  await wait("Aufgabe in der Oberfläche", () => exec("return document.querySelector('.view')?.textContent.includes(arguments[0])", title));
  log("Aufgabe erscheint in der Aufgabenansicht");
  await screenshot("6-aufgabe-aus-api");
  const csv = await http("GET", "/api/v1/time/export?from=2020-01-01&to=2030-12-31", apiToken);
  if (csv.status !== 200 || !csv.text.includes("Projektnummer")) throw new Error(`Zeitexport: ${csv.status}`);
  log("REST: Zeitexport als CSV");

  // MCP über Streamable HTTP: ältere Clients (initialize) und 2026-07-28 (zustandslos)
  const init = await http("POST", "/mcp", apiToken, { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "e2e", version: "1" } } });
  if (init.json?.result?.protocolVersion !== "2025-06-18") throw new Error(`initialize: ${init.text}`);
  const list = await http("POST", "/mcp", apiToken, modern(2, "tools/list"), modernHeaders("tools/list"));
  const tools = list.json?.result?.tools ?? [];
  if (!tools.some((t) => t.name === "task_create")) throw new Error(`tools/list: ${list.text.slice(0, 300)}`);
  const mcpTitle = `${title} (MCP)`;
  const call = await http("POST", "/mcp", apiToken, modern(3, "tools/call", { name: "task_create", arguments: { projectId: project.id, title: mcpTitle } }), modernHeaders("tools/call", "task_create"));
  if (call.json?.result?.isError || call.json?.result?.structuredContent?.title !== mcpTitle) throw new Error(`tools/call: ${call.text.slice(0, 300)}`);
  await wait("MCP-Aufgabe in der Oberfläche", () => exec("return document.querySelector('.view')?.textContent.includes(arguments[0])", mcpTitle));
  log(`MCP (HTTP): initialize 2025-06-18, tools/list (${tools.length} Werkzeuge) und tools/call task_create nach ${MODERN} – Aufgabe in der Oberfläche`);

  // MCP über die stdio-Brücke desselben Programms
  const bridge = await stdioBridge(apiToken, [
    { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "stdio-e2e", version: "1" } } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", id: 2, method: "tools/list" },
    { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "search", arguments: { query: project.name.split(" ")[0] } } },
  ]);
  const byId = Object.fromEntries(bridge.responses.map((r) => [r.id, r]));
  if (byId[1]?.result?.protocolVersion !== "2025-11-25" || !byId[2]?.result?.tools?.length || !byId[3]?.result?.structuredContent?.hits?.length || bridge.responses.length !== 3) throw new Error(`stdio-Brücke: ${JSON.stringify(bridge).slice(0, 500)}`);
  log("MCP (stdio-Brücke --mcp-stdio): initialize, tools/list, tools/call search");

  // Bestätigung in der App: Zugang, der jede Änderung bestätigen muss, löscht eine Aufgabe
  const confirmClient = await invoke("api_client_create", { name: "Claude Code", scopes: ["read", "write"], confirm: "all" });
  const confirmToken = confirmClient.ok.token;
  const pending = http("DELETE", `/api/v1/tasks/${created.json.id}`, confirmToken);
  await wait("Bestätigungsdialog", () => exec("return !!document.querySelector('.api-prompt')"));
  await new Promise((r) => setTimeout(r, 400)); // Dialog fertig eingeblendet
  await screenshot("7-bestaetigung");
  await clickText(".api-prompt button", "Löschen erlauben");
  const deleted = await pending;
  if (deleted.status !== 200) throw new Error(`Löschen nach Bestätigung: ${deleted.status} ${deleted.text}`);
  await wait("Aufgabe gelöscht", () => state(`s.tasks.find((t) => t.id === ${JSON.stringify(created.json.id)})?.deleted === true`));
  const refused = http("DELETE", `/api/v1/tasks/${call.json.result.structuredContent.id}`, confirmToken);
  await wait("zweiter Bestätigungsdialog", () => exec("return !!document.querySelector('.api-prompt')"));
  await clickText(".api-prompt button", "Ablehnen");
  if ((await refused).status !== 403) throw new Error("Ablehnen wirkt nicht");
  log("Löschen erst nach „Löschen erlauben“ in der App; „Ablehnen“ → 403, Aufgabe bleibt");

  // Protokoll und Widerruf über die Oberfläche
  await exec("window.__bergworkTest.ui.openDialog({ type: 'personal-setup', section: 'connections' })");
  await wait("Protokoll", () => exec("return document.querySelectorAll('.api-log-row').length >= 5"));
  await new Promise((r) => setTimeout(r, 400)); // Dialog fertig eingeblendet
  await screenshot("8-verbindungen-protokoll");
  await exec("[...document.querySelectorAll('.api-client')].find((r) => r.textContent.includes('Claude Code')).querySelector('button[aria-label=Widerrufen]').click()");
  await clickText(".app-dialog button", "Widerrufen");
  await wait("widerrufen", async () => (await http("GET", "/api/v1/projects", confirmToken)).status === 401);
  await exec("window.__bergworkTest.ui.closeDialog()");
  log("Widerrufen in der Oberfläche → Token abgewiesen (401)");
}

// ---------------------------------------------------------------- Ablauf

const driverBin = process.env.TAURI_DRIVER ?? path.join(os.homedir(), ".cargo", "bin", win ? "tauri-driver.exe" : "tauri-driver");
const nativeDriver = process.env.NATIVE_DRIVER;
const env = { ...process.env, BERGWORK_DATA_DIR: dataDir, BERGWORK_E2E: "1", BERGWORK_API_PORT: String(apiPort) };
if (!win) env.XDG_DATA_HOME = path.join(tmp, "xdg");
const driverLog = fs.createWriteStream(path.join(out, "tauri-driver.log"));
let driver;

/** tauri-driver je Sitzung neu (beim AppImage endet er mit der App) */
async function startDriver() {
  driver?.kill();
  await new Promise((r) => setTimeout(r, 500));
  driver = spawn(driverBin, ["--port", String(PORT), "--native-port", String(PORT + 1), ...(nativeDriver ? ["--native-driver", nativeDriver] : [])], { env, stdio: ["ignore", "pipe", "pipe"] });
  driver.stdout.pipe(driverLog, { end: false });
  driver.stderr.pipe(driverLog, { end: false });
  await waitFor("tauri-driver", () => fetch(`http://127.0.0.1:${PORT}/status`).then((r) => r.ok), 30000);
}

async function main() {
  if (!fs.existsSync(binary)) throw new Error(`Programm fehlt: ${binary} (erst npm run tauri:build)`);
  log(`Programm ${binary}`);

  // 1. Start: Anmeldeseite (Willkommen) → Beispieldaten
  await startSession();
  await clickText("button", "Los geht’s");
  await clickText("button", "Beispieldaten ansehen");
  await wait("Titelleiste", () => exec("return !!document.querySelector('.titlebar')"));
  await wait("Testschnittstelle", () => exec("return !!window.__bergworkTest"));
  log("Demo gestartet");
  await screenshot("1-start");
  const first = await state("{ id: s.projects[0].id, name: s.projects[0].name }");
  if (only !== "files") await apiSteps(first);
  if (only === "api") return restartWithApi();

  // 2. Projekt öffnen und mit einem echten Ordner verbinden (die Ordnerwahl ist ein nativer Dialog → Testschnittstelle)
  const project = await state("{ id: s.projects[0].id, name: s.projects[0].name, deviceId: t.platform.info.deviceId }");
  await exec(
    `const t = window.__bergworkTest; const root = t.files.projectRootId(arguments[0]);
     t.store.mutate("leeren", (d) => { d.files = d.files.filter((f) => f.rootId !== root); t.files.createFolder(d, root, null, "01_Eingang"); });
     t.store.mutate("Lokaler Ordner gewählt", (d) => t.workspace.chooseLocalPath(d, root, arguments[1], arguments[2]));`,
    project.id,
    project.deviceId,
    disk,
  );
  await wait("Projektordner auf der Platte", () => exists(path.join(disk, "01_Eingang")));
  log(`Projekt „${project.name}“ mit ${disk} verbunden, 01_Eingang angelegt`);
  await exec("location.hash = arguments[0]", `#/project/${project.id}/files`);
  await wait("Dateien-Ansicht", () => exec("return !!document.querySelector('.fx-body')"));

  // 3. Neuer Ordner über die Oberfläche (Strg ⇧ N), Name eintippen
  await exec("document.querySelector('.fx-body').focus()");
  await keys("Control", "Shift", "n");
  await wait("Umbenennen-Feld", () => exec("return !!document.querySelector('.fx-rename')"));
  // Feld hat den Fokus (Name markiert): Alles markieren und über die Tastatur überschreiben
  await keys("Control", "a");
  await typeText("E2E Ordner");
  await keys("Enter");
  await wait("Ordner auf der Platte", () => exists(path.join(disk, "E2E Ordner")));
  log("Neuer Ordner „E2E Ordner“ liegt auf der Platte");

  // 4. Umbenennen (F2)
  await exec("document.querySelector('.fx-body').focus()");
  await keys("F2");
  await wait("Umbenennen-Feld", () => exec("return !!document.querySelector('.fx-rename')"));
  // Feld hat den Fokus (Name markiert): Alles markieren und über die Tastatur überschreiben
  await keys("Control", "a");
  await typeText("E2E umbenannt");
  await keys("Enter");
  await wait("umbenannt auf der Platte", () => exists(path.join(disk, "E2E umbenannt")) && !exists(path.join(disk, "E2E Ordner")));
  log("Umbenannt in „E2E umbenannt“ (Platte geprüft)");

  // 5. Datei von außen → erscheint in der App
  fs.writeFileSync(path.join(disk, "E2E umbenannt", "von-aussen.txt"), "Hallo vom Dateisystem");
  await wait("externe Datei im Zustand", () => state("s.files.some((f) => f.name === 'von-aussen.txt' && f.content?.type === 'blob')"));
  if (await state("JSON.stringify(s).includes('Hallo vom Dateisystem')")) throw new Error("Dateiinhalt steht im Zustand");
  log("Außen angelegte Datei wurde übernommen (Watcher), Inhalt nicht im Zustand");
  // Datei-Index (Rust): Namenssuche und Volltext finden sie, ohne dass sie im Zustand gesucht wird
  const index = (expr) => execAsync(`const done = arguments[arguments.length - 1]; const ix = window.__bergworkTest.platform.files.index; Promise.resolve(${expr}).then((r) => done(r), (e) => done("Fehler: " + e));`);
  await wait("Namenssuche im Index", async () => (await index("ix.search('von-aussen')"))?.items?.some((i) => i.rel === "E2E umbenannt/von-aussen.txt"));
  const hits = await index("ix.search('aussen')");
  log(`Index-Namenssuche: ${hits.total} Treffer in ${(hits.micros / 1000).toFixed(2)} ms`);
  await wait("Volltext im Index", async () => (await index("ix.fulltext('Dateisystem')"))?.some?.((h) => h.name === "von-aussen.txt"), 30000);
  log("Volltext findet den Dateiinhalt (lokal, im Hintergrund indiziert)");
  await screenshot("2-ordner");

  // 6. Löschen (Entf) → Papierkorb des Systems, Strg Z stellt wieder her
  await exec("document.querySelector('.fx-body').focus()");
  await keys("Delete");
  await wait("Ordner von der Platte entfernt", () => !exists(path.join(disk, "E2E umbenannt")));
  const trashDir = win ? null : path.join(tmp, "xdg", "Trash", "files");
  if (trashDir) await wait("im Papierkorb", () => fs.existsSync(trashDir) && fs.readdirSync(trashDir).some((n) => n.startsWith("E2E umbenannt")));
  log(`Gelöscht: Ordner weg${trashDir ? ", liegt im Papierkorb des Systems" : ""}`);
  await keys("Control", "z");
  await wait("wiederhergestellt", () => exists(path.join(disk, "E2E umbenannt", "von-aussen.txt")));
  log("Strg Z: Ordner samt Datei wiederhergestellt");
  await settled();
  await screenshot("3-wiederhergestellt");

  // 7. Neustart: Zustand bleibt
  await new Promise((r) => setTimeout(r, 1500));
  await wd("DELETE", s(""));
  await appGone();
  log("App beendet");
  await startSession();
  await wait("Titelleiste nach Neustart", () => exec("return !!document.querySelector('.titlebar')"));
  await wait("Testschnittstelle", () => exec("return !!window.__bergworkTest"));
  if (only !== "files") await checkApiAfterRestart();
  const kept = await state(`s.files.some((f) => f.name === 'E2E umbenannt' && !f.trashedAt) && s.fileRoots.some((r) => Object.values(r.localPaths ?? {}).includes(${JSON.stringify(disk)}))`);
  if (!kept) throw new Error("Zustand nach Neustart verloren");
  if (!fs.existsSync(path.join(dataDir, "state.json"))) throw new Error("state.json fehlt");
  log("Neustart: Demo, Ordner und lokaler Pfad sind erhalten (state.json im Datenordner)");
  await exec("location.hash = arguments[0]", `#/project/${project.id}/files`);
  await wait("Dateien-Ansicht", () => exec("return [...document.querySelectorAll('.fx-body *')].some((e) => e.textContent === 'E2E umbenannt')"));
  await screenshot("4-nach-neustart");
  await wd("DELETE", s(""));
  report.ok = true;
}

async function checkApiAfterRestart() {
  await wait("Schnittstelle nach Neustart", async () => (await http("GET", "/api/v1/projects", apiToken)).status === 200, 30000);
  log("Neustart: Schnittstelle läuft wieder, Token gilt weiter");
}

/** Nur Schnittstelle: Neustart und Fortbestand prüfen */
async function restartWithApi() {
  await settled();
  await new Promise((r) => setTimeout(r, 1500));
  await wd("DELETE", s(""));
  await appGone();
  await startSession();
  await wait("Titelleiste nach Neustart", () => exec("return !!document.querySelector('.titlebar')"));
  await checkApiAfterRestart();
  await wd("DELETE", s(""));
  report.ok = true;
}

main()
  .catch(async (error) => {
    report.error = String(error?.stack ?? error);
    console.error(error);
    if (sid) await screenshot("fehler").catch(() => undefined);
  })
  .finally(() => {
    driver?.kill();
    fs.writeFileSync(path.join(out, "report.json"), JSON.stringify(report, null, 2));
    console.log(report.ok ? "E2E bestanden" : "E2E fehlgeschlagen");
    process.exit(report.ok ? 0 : 1);
  });
