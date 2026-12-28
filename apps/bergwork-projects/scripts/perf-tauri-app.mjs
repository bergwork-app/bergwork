// Messlauf der echten Desktop-App mit großem Zustand (docs/PERFORMANCE.md, „Desktop“): Start, Reiterwechsel,
// Speichern (Journal), Neustart mit Journal. Wie scripts/perf-tauri.mjs über tauri-driver, nie auf dem echten Bildschirm:
//
//   env -u WAYLAND_DISPLAY xvfb-run -a env NATIVE_DRIVER=/pfad/WebKitWebDriver PERF_STATE=/pfad/state.json \
//     PERF_OUT=/pfad/app.json heavy --exclusive -- node scripts/perf-tauri-app.mjs [Programm]
//
// PERF_STATE: Zustand als `state.json`-Hülle (z. B. der Prüfmandant `?seed=gross`, aus dem Web-Schnappschuss
// exportiert); PERF_MIGRATE=1 lässt einen alten einzeiligen Stand zuerst ins Zeilenformat schreiben (Phase D3). Gemessen im Fenster (User Timing der App: bw:platform, bw:state, bw:modules, bw:first-frame,
// bw:first-view, bw:save) bzw. per MutationObserver bis zum erwarteten Element; Journal über die Dateigröße.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const binary = path.resolve(process.argv[2] ?? path.join(app, "src-tauri/target/release/bergwork-projects"));
const stateFile = path.resolve(process.env.PERF_STATE ?? "");
const outFile = path.resolve(process.env.PERF_OUT ?? path.join(app, "test-results/perf-tauri/app.json"));
const runs = Number(process.env.PERF_STARTS ?? 3);
fs.mkdirSync(path.dirname(outFile), { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bergwork-perf-app-"));
const dataDir = path.join(tmp, "data");
const report = { binary, state: stateFile, platform: `${os.type()} ${os.release()}`, cpus: os.cpus().length, cpu: os.cpus()[0]?.model, results: {}, ok: false };
const put = (k, v) => {
  report.results[k] = v;
  console.log(`${k.padEnd(44)} ${typeof v === "number" ? v.toFixed(1) : JSON.stringify(v)}`);
};
const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

// eigene Ports (perf-tauri: 4446/4447, e2e: 4444/4445)
const PORT = 4448;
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
async function waitFor(what, fn, timeout = 120000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`Zeitüberschreitung: ${what}${last ? ` (${last})` : ""}`);
}
/** Im Fenster: `start` ausführen, nach jeder DOM-Änderung prüfen, bis `done` wahr ist (ms; wie perf-tauri.mjs) */
const measure = (start, done, ...args) =>
  execAsync(
    `const finish = arguments[arguments.length - 1]; const args = [...arguments].slice(0, -1);
     let over = false; const t0 = performance.now();
     const check = () => { if (over) return; let ok = false; try { ok = (${done})(...args); } catch {} if (ok || performance.now() - t0 > 20000) { over = true; mo.disconnect(); finish(ok ? performance.now() - t0 : -1); } };
     const mo = new MutationObserver(check);
     mo.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true });
     (${start})(...args);
     const poll = () => { check(); if (!over) setTimeout(poll, 5); };
     setTimeout(poll, 0);`,
    ...args,
  );

function rssOfApp() {
  const rows = spawnSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).stdout.trim().split("\n").map((l) => l.trim().split(/\s+/));
  const appPid = rows.filter((r) => r[3] === "bergwork-projec").map((r) => r[0]).at(-1);
  if (!appPid) return null;
  const keep = new Set([appPid]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const r of rows) if (keep.has(r[1]) && !keep.has(r[0])) (keep.add(r[0]), (changed = true));
  }
  return Math.round(rows.filter((r) => keep.has(r[0])).reduce((kb, r) => kb + Number(r[2]), 0) / 1024);
}

const env = { ...process.env, BERGWORK_DATA_DIR: dataDir, BERGWORK_E2E: "1", XDG_DATA_HOME: path.join(tmp, "xdg") };
const driverBin = process.env.TAURI_DRIVER ?? path.join(os.homedir(), ".cargo", "bin", "tauri-driver");
let driver;

const viewReady = `() => { const v = document.querySelector('.view'); return !!v && !v.querySelector('.view-loading') && v.querySelectorAll('*').length > 5; }`;

/** App starten (neue Sitzung), bis die Ansicht steht; Messpunkte aus dem Fenster */
async function start(label) {
  const t0 = Date.now();
  const value = await waitFor("Sitzung", () => wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: binary } } } }));
  sid = value.sessionId;
  await waitFor("Ansicht", () => exec(`return (${viewReady})()`));
  const wall = Date.now() - t0;
  // Messpunkte nach dem Laden (ruhig werden lassen: Leerlaufarbeit nach dem Start)
  await new Promise((r) => setTimeout(r, 3000));
  const marks = await exec(`const m = (n) => Math.round(performance.getEntriesByName(n)[0]?.startTime ?? -1);
    const nav = performance.getEntriesByType('navigation')[0];
    return { domContentLoaded: Math.round(nav?.domContentLoadedEventEnd ?? -1), platform: m('bw:platform'), state: Math.round(performance.getEntriesByName('bw:state')[0]?.duration ?? -1), modules: m('bw:modules'), firstFrame: m('bw:first-frame'), firstView: m('bw:first-view') };`);
  return { label, wallInclWebdriver: wall, ...marks, rssMB: rssOfApp() };
}

async function stop() {
  await wd("DELETE", s("")).catch(() => {});
  spawnSync("pkill", ["-x", "bergwork-projec"]);
  await new Promise((r) => setTimeout(r, 1500));
}

async function main() {
  if (!fs.existsSync(binary)) throw new Error(`Programm fehlt: ${binary}`);
  if (!fs.existsSync(stateFile)) throw new Error(`PERF_STATE fehlt: ${stateFile}`);
  fs.mkdirSync(dataDir, { recursive: true });
  fs.copyFileSync(stateFile, path.join(dataDir, "state.json"));
  put("zustand_mb", fs.statSync(stateFile).size / 1e6);
  driver = spawn(driverBin, ["--port", String(PORT), "--native-port", String(PORT + 1), ...(process.env.NATIVE_DRIVER ? ["--native-driver", process.env.NATIVE_DRIVER] : [])], { env, stdio: "ignore" });
  await waitFor("tauri-driver", () => fetch(`http://127.0.0.1:${PORT}/status`).then((r) => r.ok), 30000);

  // 0. PERF_MIGRATE=1: alter Stand (eine JSON-Zeile) – der erste Start schreibt ihn im Leerlauf ins Zeilenformat
  // (src/platform/sections.ts); gemessen wird danach wie bei jedem weiteren Start
  if (process.env.PERF_MIGRATE) {
    const file = path.join(dataDir, "state.json");
    const before = fs.statSync(file).mtimeMs;
    put("migration_start", await start("migration"));
    const end = Date.now() + 180000;
    while (Date.now() < end && !(fs.statSync(file).mtimeMs > before && fs.readFileSync(file).includes(10))) await new Promise((r) => setTimeout(r, 500));
    put("migration_zeilen", fs.readFileSync(file).toString("latin1").split("\n").length);
    await stop();
  }

  // 1. Start mit großem Zustand (mehrmals; Seiten-Cache des Systems danach warm)
  const starts = [];
  for (let i = 0; i < runs; i += 1) {
    const st = await start(`start${i + 1}`);
    starts.push(st);
    put(`start_${i + 1}`, st);
    if (i < runs - 1) await stop();
  }
  for (const k of ["wallInclWebdriver", "platform", "state", "modules", "firstFrame", "firstView"]) put(`start_median_${k}_ms`, median(starts.map((x) => x[k])));

  // 2. Reiterwechsel im Projekt mit viel Inhalt und im Unternehmen (zweite Runde: Module geladen)
  const pid = await exec("const s = window.__bergworkTest.store.getState(); return (s.projects.find((p) => p.id === 'p-g299') ?? s.projects.find((p) => !p.archived)).id");
  const tabs = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"];
  for (const [ctx, hash] of [["projekt", `#/project/${pid}/tasks`], ["unternehmen", "#/company/tasks"]]) {
    await exec("location.hash = arguments[0]", hash);
    await waitFor("Ansicht", () => exec(`return (${viewReady})()`));
    for (const round of [1, 2]) {
      const times = {};
      for (const tab of [...tabs.filter((t) => t !== "tasks"), "tasks"]) {
        const exists = await exec("return !!document.querySelector(`.tabbar [data-tab='${arguments[0]}']`)", tab);
        if (!exists) continue;
        times[tab] = Math.round(await measure(`(t) => document.querySelector(".tabbar [data-tab='" + t + "']").click()`, `(t) => document.querySelector(".tab.is-on[data-tab='" + t + "'], [data-tab='" + t + "'].is-on") && (${viewReady})()`, tab));
        await new Promise((r) => setTimeout(r, 400));
      }
      put(`reiter_${ctx}_${round === 1 ? "erstes_mal" : "warm"}_ms`, times);
    }
  }

  // 3. Projektwechsel
  const ids = await exec("return [...document.querySelectorAll('.project-row[data-project]')].slice(0, 6).map((r) => r.getAttribute('data-project'))");
  const switches = [];
  for (let i = 0; i < 8; i += 1) {
    const id = ids[i % ids.length];
    switches.push(await measure(`(id) => document.querySelector('.project-row[data-project="' + id + '"]').click()`, `(id) => location.hash.includes(id) && (${viewReady})()`, id));
    await new Promise((r) => setTimeout(r, 300));
  }
  put("projektwechsel_median_ms", median(switches));

  // 4. Speichern: Änderung → Journal-Eintrag (Datei wächst); Dauer im Fenster (bw:save) und bis die Datei geschrieben ist
  const journal = path.join(dataDir, "state.journal");
  const size = () => (fs.existsSync(journal) ? fs.statSync(journal).size : 0);
  const saves = [];
  for (let i = 0; i < 6; i += 1) {
    const before = size();
    const t0 = Date.now();
    await exec("const t = window.__bergworkTest; t.store.mutate('Messung', (d) => { const task = d.tasks.find((x) => !x.deleted); task.title = task.title.replace(/ ·\\d+$/, '') + ' ·' + arguments[0]; });", i);
    await waitFor("Journal geschrieben", () => size() > before, 20000);
    saves.push(Date.now() - t0);
    await new Promise((r) => setTimeout(r, 300));
  }
  put("speichern_bis_journal_geschrieben_median_ms", median(saves));
  put("speichern_bis_journal_geschrieben_ms", saves);
  put("speichern_im_fenster_bw_save_ms", await exec("return performance.getEntriesByName('bw:save').map((e) => Math.round(e.duration))"));
  put("journal_bytes", size());
  put("speicher_app_mb", rssOfApp());

  // 5. Neustart: Schnappschuss + Journal nachspielen
  await stop();
  put("neustart_mit_journal", await start("neustart"));
  put("journal_nach_neustart_bytes", size());
  await stop();
  report.ok = true;
}

main()
  .catch((e) => {
    report.error = String(e?.stack ?? e);
    console.error(e);
  })
  .finally(() => {
    driver?.kill();
    spawnSync("pkill", ["-x", "bergwork-projec"]);
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(report.ok ? `Messlauf fertig: ${outFile}` : "Messlauf fehlgeschlagen");
    process.exit(report.ok ? 0 : 1);
  });
