// Messlauf der echten App über tauri-driver (wie scripts/e2e-tauri.mjs, nie auf dem echten Bildschirm):
//
//   env -u WAYLAND_DISPLAY xvfb-run -a env NATIVE_DRIVER=/usr/bin/WebKitWebDriver PERF_TREE=/pfad/ablage node scripts/perf-tauri.mjs [Programm]
//
// PERF_TREE: synthetische Ablage (z. B. vom Rust-Messlauf `index_bench` erzeugt: 200 000 Dateien, 21 000 Ordner,
// ein Ordner mit 100 000 Dateien). Misst: Start bis erstes Bild, Indexaufbau in der App, Ordner öffnen (klein und
// 100 000 Einträge) bis die Zeilen gezeichnet sind, Suche bis zum ersten Treffer in der Liste, Speicher aller
// App-Prozesse. Ergebnis: PERF_OUT (Standard test-results/perf-tauri/report.json).

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const app = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const win = process.platform === "win32";
const exe = win ? "bergwork-projects.exe" : "bergwork-projects";
const binary = path.resolve(process.argv[2] ?? path.join(app, "src-tauri/target/release", exe));
const tree = path.resolve(process.env.PERF_TREE ?? "");
const outFile = path.resolve(process.env.PERF_OUT ?? path.join(app, "test-results/perf-tauri/report.json"));
fs.mkdirSync(path.dirname(outFile), { recursive: true });
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "bergwork-perf-"));
const report = { binary, tree, platform: `${os.type()} ${os.release()}`, cpus: os.cpus().length, cpu: os.cpus()[0]?.model, results: {}, ok: false };
const put = (k, v) => {
  report.results[k] = v;
  console.log(`${k.padEnd(40)} ${typeof v === "number" ? v.toFixed(1) : JSON.stringify(v)}`);
};

// nicht 4444/4445 (e2e-tauri bzw. Standard-Port des nativen Treibers)
const PORT = 4446;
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
async function waitFor(what, fn, timeout = 60000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      last = e;
    }
    await new Promise((r) => setTimeout(r, 50));
  }
  throw new Error(`Zeitüberschreitung: ${what}${last ? ` (${last})` : ""}`);
}
/**
 * Im Fenster messen: `start` ausführen, dann nach jeder DOM-Änderung (MutationObserver, nicht requestAnimationFrame –
 * das taktet WebKitGTK unter Xvfb stark herunter) prüfen, bis `done` wahr ist. Zeit in ms, im Fenster gemessen.
 */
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

/** Speicher (RSS) der App und ihrer Kindprozesse (WebKit-Web-/Netzwerkprozess), nicht anderer Programme */
function rssOfApp() {
  if (win) return null;
  const rows = spawnSync("ps", ["-eo", "pid=,ppid=,rss=,comm="], { encoding: "utf8" }).stdout.trim().split("\n").map((l) => l.trim().split(/\s+/));
  const app = rows.filter((r) => r[3] === "bergwork-projec").map((r) => r[0]).at(-1);
  if (!app) return null;
  const keep = new Set([app]);
  for (let changed = true; changed; ) {
    changed = false;
    for (const r of rows) if (keep.has(r[1]) && !keep.has(r[0])) (keep.add(r[0]), (changed = true));
  }
  return rows.filter((r) => keep.has(r[0])).reduce((kb, r) => kb + Number(r[2]), 0) / 1024;
}

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
/** `runs` Wiederholungen, Median und Minimum */
async function repeat(key, runs, fn) {
  const xs = [];
  for (let i = 0; i < runs; i += 1) xs.push(await fn());
  put(`${key}_median_ms`, median(xs));
  put(`${key}_min_ms`, Math.min(...xs));
}

const env = { ...process.env, BERGWORK_DATA_DIR: path.join(tmp, "data"), BERGWORK_E2E: "1" };
if (!win) env.XDG_DATA_HOME = path.join(tmp, "xdg");
const driverBin = process.env.TAURI_DRIVER ?? path.join(os.homedir(), ".cargo", "bin", win ? "tauri-driver.exe" : "tauri-driver");
let driver;

async function main() {
  if (!fs.existsSync(binary)) throw new Error(`Programm fehlt: ${binary}`);
  if (!fs.existsSync(path.join(tree, "99 Archiv gross"))) throw new Error(`PERF_TREE fehlt oder ist nicht die synthetische Ablage: ${tree}`);
  driver = spawn(driverBin, ["--port", String(PORT), "--native-port", String(PORT + 1), ...(process.env.NATIVE_DRIVER ? ["--native-driver", process.env.NATIVE_DRIVER] : [])], { env, stdio: "ignore" });
  await waitFor("tauri-driver", () => fetch(`http://127.0.0.1:${PORT}/status`).then((r) => r.ok), 30000);

  // 1. Start bis die Oberfläche steht (inkl. WebDriver-Aufbau) und im Fenster gemessen
  const t0 = Date.now();
  const value = await waitFor("Sitzung", () => wd("POST", "/session", { capabilities: { alwaysMatch: { "tauri:options": { application: binary } } } }));
  sid = value.sessionId;
  await waitFor("App geladen", () => exec("return document.querySelector('#root')?.children.length > 0"));
  put("start_bis_oberflaeche_ms_inkl_webdriver", Date.now() - t0);
  put("start_im_fenster_bis_dom_fertig_ms", await exec("const n = performance.getEntriesByType('navigation')[0]; return n ? n.domContentLoadedEventEnd : -1"));
  put("start_im_fenster_bis_load_ms", await exec("const n = performance.getEntriesByType('navigation')[0]; return n ? n.loadEventEnd : -1"));

  // Anmeldeseite: Willkommen → „Beispieldaten ansehen“ (shell/SignIn.tsx)
  await waitFor("Beispieldaten", () => exec("const all = () => [...document.querySelectorAll('button')]; all().find((b) => /Los geht’s|Get started/.test(b.textContent))?.click(); const d = all().find((b) => /Beispieldaten ansehen|Explore sample data/.test(b.textContent)); d?.click(); return !!d"));
  await waitFor("Testschnittstelle", () => exec("return !!window.__bergworkTest && !!document.querySelector('.titlebar')"));
  put("speicher_app_start_mb", rssOfApp());

  // 2. Projekt mit der synthetischen Ablage verbinden → Indexaufbau in der App
  const project = await exec("const t = window.__bergworkTest; const s = t.store.getState(); return { id: s.projects[0].id, deviceId: t.platform.info.deviceId, root: t.files.projectRootId(s.projects[0].id) }");
  const tIndex = Date.now();
  await exec(
    `const t = window.__bergworkTest; const root = arguments[0];
     t.store.mutate("leeren", (d) => { d.files = d.files.filter((f) => f.rootId !== root); });
     t.store.mutate("Ordner", (d) => t.workspace.chooseLocalPath(d, root, arguments[1], arguments[2]));`,
    project.root,
    project.deviceId,
    tree,
  );
  const ix = (expr) => execAsync(`const done = arguments[arguments.length - 1]; const ix = window.__bergworkTest.platform.files.index; Promise.resolve(${expr}).then(done, (e) => done("Fehler: " + e));`);
  const status = await waitFor("Index bereit", async () => (await ix("ix.status()")).find((r) => r.rootId === project.root && r.ready && !r.building && r.files > 0), 300000);
  put("indexaufbau_in_der_app_ms", Date.now() - tIndex);
  put("index_dateien", status.files);
  put("index_ordner", status.folders);
  // Volltext läuft danach im Hintergrund an (2 s gebündelt): abwarten, damit er die Messungen nicht verfälscht
  const tFull = Date.now();
  const full = await waitFor("Volltext fertig", async () => {
    const st = await ix("ix.fulltextStatus()");
    return st && !st.running && st.documents > 0 ? st : false;
  }, 600000).catch(() => null);
  if (full) {
    put("volltext_aufbau_nach_index_ms", Date.now() - tFull);
    put("volltext_dokumente", full.documents);
  }
  put("speicher_app_nach_index_mb", rssOfApp());
  // Rohe Abfragezeit inkl. IPC aus der Seite (ohne Zeichnen)
  await repeat("ipc_ordner_100000_erste_seite", 9, async () => (await execAsync(`const done = arguments[arguments.length - 1]; const ix = window.__bergworkTest.platform.files.index; const t = performance.now(); ix.list(arguments[0], '99 Archiv gross', { limit: 200 }).then(() => done(performance.now() - t));`, project.root)));
  await repeat("ipc_suche_zwei_begriffe", 9, async () => (await execAsync(`const done = arguments[arguments.length - 1]; const ix = window.__bergworkTest.platform.files.index; const t = performance.now(); ix.search('grundriss 0042', {}, 100).then(() => done(performance.now() - t));`)));
  put("zustand_dateiknoten", await exec("return window.__bergworkTest.store.getState().files.filter((f) => f.rootId === arguments[0]).length", project.root));

  // 3. Ordner öffnen: Dateien-Reiter, dann großer Ordner (100 000) und ein kleiner tief im Baum
  await exec("location.hash = arguments[0]", `#/project/${project.id}/files`);
  await waitFor("Dateien-Ansicht", () => exec("return !!document.querySelector('.fx-body .fx-item')"));
  const big = await waitFor("großer Ordner im Zustand", () => exec("return window.__bergworkTest.store.getState().files.find((f) => f.rootId === arguments[0] && f.name === '99 Archiv gross')?.id", project.root));
  // Wurzel: nur Ordner; großer Ordner: Dateien aus dem Index in derselben (gefensterten) Liste wie überall
  // (seit 11.11. abends keine eigene Index-Liste `.fx-index` mehr)
  const toRoot = async () => {
    await exec("location.hash = arguments[0]", `#/project/${project.id}/files`);
    await waitFor("Wurzel", () => exec("return document.querySelectorAll('.fx-body .fx-item').length > 0 && !document.querySelector('.fx-body .fx-item[data-kind=file]')"));
  };
  const fileRows = `() => document.querySelectorAll('.fx-body .fx-item[data-kind=file]').length > 10`;
  await repeat("ordner_100000_oeffnen_bis_zeilen", 5, async () => {
    await toRoot();
    return measure(`(p, id) => { location.hash = '#/project/' + p + '/files?item=' + id; }`, fileRows, project.id, big);
  });
  put("ordner_100000_gezeichnete_zeilen", await exec("return document.querySelectorAll('.fx-body .fx-item').length"));
  const firstName = await exec("return document.querySelector('.fx-body .fx-item[data-kind=file] .fx-name')?.textContent ?? ''");
  put(
    "ordner_100000_ans_ende_scrollen_ms",
    await measure(
      `() => { const b = document.querySelector('.fx-body'); b.scrollTop = b.scrollHeight; }`,
      `(first) => { const rows = [...document.querySelectorAll('.fx-body .fx-item[data-kind=file] .fx-name')]; return rows.length > 10 && !rows.some((r) => r.textContent === first); }`,
      firstName,
    ),
  );
  const leaf = (await ix(`ix.list(${JSON.stringify(project.root)}, '', { limit: 1 })`)).items[0].rel;
  const sub = (await ix(`ix.list(${JSON.stringify(project.root)}, ${JSON.stringify(leaf)}, { limit: 1 })`)).items[0].rel;
  const deep = (await ix(`ix.list(${JSON.stringify(project.root)}, ${JSON.stringify(sub)}, { limit: 1 })`)).items[0];
  const deepId = await execAsync(
    `const done = arguments[arguments.length - 1]; window.__bergworkTest.sync.materialize(arguments[0], [arguments[1]]).then((m) => done(m.get(arguments[1].rel)));`,
    project.root,
    deep,
  );
  const firstFile = (await ix(`ix.list(${JSON.stringify(project.root)}, ${JSON.stringify(deep.rel)}, { limit: 1 })`)).items[0].name;
  // mittlerer Ordner (1 500 Einträge, unter der Grenze für die Index-Liste: normale Liste, nicht virtualisiert)
  const medium = await exec("return window.__bergworkTest.store.getState().files.find((f) => f.rootId === arguments[0] && f.name === '98 Eingang mittel')?.id", project.root);
  const mediumFirst = (await ix(`ix.list(${JSON.stringify(project.root)}, '98 Eingang mittel', { limit: 1 })`)).items[0].name;
  for (const [label, runs] of [["ordner_1500_erstes_oeffnen", 1], ["ordner_1500_wieder_oeffnen", 3]]) {
    await repeat(label, runs, async () => {
      await toRoot();
      return measure(`(p, id) => { location.hash = '#/project/' + p + '/files?item=' + id; }`, `(p, id, name) => [...document.querySelectorAll('.fx-body .fx-item .fx-name')].some((e) => e.textContent === name)`, project.id, medium, mediumFirst);
    });
  }
  // erstes Öffnen (Ordner wird eingelesen) und wiederholtes Öffnen (steht schon im Zustand)
  for (const [label, runs] of [["ordner_klein_tief_erstes_oeffnen", 1], ["ordner_klein_tief_wieder_oeffnen", 5]]) {
    await repeat(label, runs, async () => {
      await toRoot();
      return measure(
        `(p, id) => { location.hash = '#/project/' + p + '/files?item=' + id; }`,
        `(p, id, name) => [...document.querySelectorAll('.fx-body .fx-item .fx-name')].some((e) => e.textContent === name)`,
        project.id,
        deepId,
        firstFile,
      );
    });
  }

  // 4. Suche: Eingabe bis zum ersten Treffer in der Liste (über alle Ordner des Projekts)
  await exec("location.hash = arguments[0]", `#/project/${project.id}/files`);
  await waitFor("Wurzel", () => exec("return !!document.querySelector('.fx-search input')"));
  // schmales Fenster: Suchfeld steckt hinter dem Knopf „Suchen“
  const openSearch = async () => {
    if (await exec("return !!document.querySelector('.fx-search input')")) return;
    await exec("document.querySelector('[aria-label=\"Suchen\"]')?.click()");
    await waitFor("Suchfeld", () => exec("return !!document.querySelector('.fx-search input')"));
  };
  const typeQuery = `(q) => { const i = document.querySelector('.fx-search input'); const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(i, q); i.dispatchEvent(new Event('input', { bubbles: true })); }`;
  for (const [label, q, expect] of [["zwei_begriffe", "grundriss 0042", "0042"], ["viele_treffer", "plan", "Plan"], ["unscharf", "grdrss", "Grundriss"]]) {
    await repeat(`suche_${label}_bis_treffer_in_liste`, 5, async () => {
      // Suche leeren und warten, bis wieder der Ordner zu sehen ist (keine alten Treffer mehr)
      await openSearch();
      await exec(`(${typeQuery})('')`);
      // in der Wurzel liegen nur Ordner: ein Treffer ist eine Datei, deren Name den erwarteten Teil enthält
      const hit = `(q, e) => [...document.querySelectorAll('.fx-body .fx-item .fx-name')].some((n) => /\\.[a-z]{3,4}$/.test(n.textContent) && n.textContent.toLowerCase().includes(e.toLowerCase()))`;
      await waitFor("Suche geleert", () => exec(`return !document.querySelector('.fx-search.is-active') && !(${hit})(null, arguments[0])`, expect));
      await new Promise((r) => setTimeout(r, 200));
      await openSearch();
      return measure(typeQuery, hit, q, expect);
    });
    const hits = await ix(`ix.search(${JSON.stringify(q)}, {}, 200)`);
    put(`suche_${label}_im_index_ms`, hits.micros / 1000);
    put(`suche_${label}_treffer`, hits.total);
  }
  put("speicher_app_ende_mb", rssOfApp());
  put("zustand_dateiknoten_ende", await exec("return window.__bergworkTest.store.getState().files.filter((f) => f.rootId === arguments[0]).length", project.root));
  await wd("DELETE", s(""));
  report.ok = true;
}

main()
  .catch((e) => {
    report.error = String(e?.stack ?? e);
    console.error(e);
  })
  .finally(() => {
    driver?.kill();
    if (!win) spawnSync("pkill", ["-x", "bergwork-projec"]);
    fs.writeFileSync(outFile, JSON.stringify(report, null, 2));
    fs.rmSync(tmp, { recursive: true, force: true });
    console.log(report.ok ? `Messlauf fertig: ${outFile}` : "Messlauf fehlgeschlagen");
    process.exit(report.ok ? 0 : 1);
  });
