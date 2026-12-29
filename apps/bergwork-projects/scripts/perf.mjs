// Performance-Messung der Web-Oberfläche mit dem großen Prüfmandanten (docs/PERFORMANCE.md, „Phase D“).
//
//   npx vite build --outDir /tmp/bw-perf && npx vite preview --outDir /tmp/bw-perf --port 4533 --strictPort
//   BERGWORK_URL=http://127.0.0.1:4533/projects/ heavy --exclusive -- node scripts/perf.mjs <out.json>
//
// Umgebung: BERGWORK_SEED (Standard gross), PERF_TOUR_MIN (Rundgang für den Speicher, Standard 10, 0 = aus),
// PERF_ONLY (Kommaliste von Abschnitten: start,tabs,project,lists,scroll,typing,palette,board,calendar,insights,mail,shared,intake,
// templates,tour),
// PERF_MAIL_REPEAT (Mail zuordnen/Rückgängig n-mal, Median; Standard 1),
// PERF_BUDGET=1 (Schwellen unten prüfen – Budget-Test im Browser: Exit-Code 1 bei Überschreitung, 3 wenn die Maschine für
// ein Urteil zu voll war, #385).
// Gemessen im Browser (Chromium headless, 1440 × 900): Long Tasks (PerformanceObserver), Event Timing (INP-ähnlich:
// Eingabe bis nächstes Bild), „bis sichtbar“ = Eingabe bis zum ersten Bild, in dem das erwartete Element steht,
// Tippen je Taste = keydown bis nach dem nächsten Bild, Scrollen = Bildabstände, Heap nach erzwungener Speicherbereinigung.

import { chromiumPfad } from "./chromium-pfad.mjs";
import { chromium } from "@playwright/test";
import fs from "node:fs";
import os from "node:os";
import { urteileImBrowser } from "../../../packages/test-tempo/browser.mjs";
import { fenster } from "../../../packages/test-tempo/fremdlast.mjs";
import { eiche, ruhewert, UNGEEICHT } from "../../../packages/test-tempo/tempo.mjs";

const [out = "perf.json"] = process.argv.slice(2);
const base = process.env.BERGWORK_URL ?? "http://127.0.0.1:4533/projects/";
const seedName = process.env.BERGWORK_SEED ?? "gross";
const tourMin = Number(process.env.PERF_TOUR_MIN ?? 10);
const only = process.env.PERF_ONLY ? new Set(process.env.PERF_ONLY.split(",")) : null;
const want = (k) => !only || only.has(k);
const url = (hash) => `${base}?seed=${seedName}#${hash}`;
/** So lange darf ein Schritt dauern (vorher-Stand: Reiterwechsel teils > 30 s) */
const STEP_TIMEOUT = 180_000;

// Eigenes Browserprofil: der gespeicherte Zustand (IndexedDB) überlebt einen Neustart des Browsers (Kaltstart)
const profileDir = fs.mkdtempSync(`${os.tmpdir()}/bw-perf-`);
const launch = () =>
  chromium.launchPersistentContext(profileDir, {
    executablePath: chromiumPfad,
    args: ["--no-sandbox", "--enable-precise-memory-info"],
    viewport: { width: 1440, height: 900 },
    locale: "de-DE",
  });

// ---------------------------------------------------------------- im Browser

const INSTRUMENT = () => {
  const bw = (window.__bw = { long: [], events: [], inputs: [], keys: [], ready: null, pred: null });
  try {
    new PerformanceObserver((l) => l.getEntries().forEach((e) => bw.long.push({ s: e.startTime, d: e.duration }))).observe({ type: "longtask", buffered: true });
    new PerformanceObserver((l) => l.getEntries().forEach((e) => bw.events.push({ n: e.name, s: e.startTime, d: e.duration }))).observe({ type: "event", durationThreshold: 16, buffered: true });
  } catch {}
  const afterPaint = (fn) => requestAnimationFrame(() => {
    const ch = new MessageChannel();
    ch.port1.onmessage = () => fn(performance.now());
    ch.port2.postMessage(0);
  });
  bw.afterPaint = afterPaint;
  for (const type of ["pointerdown", "keydown"]) addEventListener(type, (e) => bw.inputs.push(e.timeStamp), true);
  addEventListener("keydown", (e) => {
    if (e.key.length !== 1 && e.key !== "Backspace") return;
    const t = e.timeStamp;
    afterPaint((end) => bw.keys.push(end - t));
  }, true);
  // Bedingung je Bild prüfen; erstes Bild, in dem sie gilt = „sichtbar“
  bw.watch = (src) => {
    const pred = new Function(`return (${src})`);
    bw.ready = null;
    const token = {};
    bw.pred = token;
    const tick = () => {
      if (bw.pred !== token) return;
      let ok = false;
      try { ok = !!pred(); } catch {}
      if (ok) afterPaint((t) => { if (bw.pred === token) bw.ready = t; });
      else requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  };
  const vis = () => {
    const v = document.querySelector(".view");
    return !!v && !v.querySelector(".view-loading") && v.querySelectorAll("*").length > 5;
  };
  bw.viewReady = vis;
};

const results = { meta: { base, seed: seedName, at: new Date().toISOString(), tourMin }, steps: {} };
// Kapazität je Abschnitt (#385): Eichung davor und danach, fremde Rechenzeit dazwischen; gilt für alle Werte darin
const kapazitaet = {};
let neu = [];
const oeffne = () => ({ vor: eiche().wand, ende: fenster() });
let rahmen = oeffne();
const abschnittEnde = () => {
  const { vor, ende } = rahmen;
  const wert = { vor, anteile: ende(), nach: eiche().wand, ruhe: ruhewert()?.wand ?? null };
  for (const name of neu) kapazitaet[name] = wert;
  neu = [];
  rahmen = oeffne();
};
const put = (name, value) => {
  results.steps[name] = value;
  neu.push(name);
  console.log(name.padEnd(42), JSON.stringify(value));
};

async function newPage() {
  const ctx = await launch();
  await ctx.addInitScript(INSTRUMENT);
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  page.setDefaultTimeout(STEP_TIMEOUT);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const cdp = await ctx.newCDPSession(page);
  return { ctx, page, cdp, errors };
}

async function heapMB(cdp) {
  await cdp.send("HeapProfiler.collectGarbage");
  await cdp.send("HeapProfiler.collectGarbage");
  const { usedSize } = await cdp.send("Runtime.getHeapUsage");
  return Math.round(usedSize / 1e5) / 10;
}

/** Start bis interaktiv: erstes Bild mit Ansicht, danach 1 s ohne Long Task */
async function startMetrics(page, nav) {
  await nav();
  await page.waitForFunction(() => window.__bw?.viewReady(), null, { timeout: 120_000, polling: 50 });
  const firstView = await page.evaluate(() => new Promise((r) => window.__bw.afterPaint(r)));
  // ruhig = 1 s ohne Long Task (max. 60 s)
  const deadline = Date.now() + 60_000;
  for (;;) {
    const quiet = await page.evaluate(() => {
      const last = window.__bw.long.at(-1);
      const end = last ? last.s + last.d : 0;
      return { now: performance.now(), end };
    });
    if (quiet.now - quiet.end > 1000 || Date.now() > deadline) break;
    await page.waitForTimeout(200);
  }
  return page.evaluate((fv) => {
    const bw = window.__bw;
    const nav = performance.getEntriesByType("navigation")[0];
    const longs = bw.long.filter((l) => l.s >= 0);
    const lastBefore = longs.filter((l) => l.s < fv + 60_000).reduce((m, l) => Math.max(m, l.s + l.d), 0);
    const measure = (n) => performance.getEntriesByName(n).map((e) => Math.round(e.duration));
    return {
      domContentLoaded: Math.round(nav.domContentLoadedEventEnd),
      firstView: Math.round(fv),
      interactive: Math.round(Math.max(fv, lastBefore)),
      longestTask: Math.round(longs.reduce((m, l) => Math.max(m, l.d), 0)),
      longTasks: longs.length,
      state: measure("bw:state")[0] ?? null,
      // Startablauf (main.tsx): Plattform + gespeicherter Zustand gelesen, Module geladen, erstes Bild, erste Ansicht (App.tsx)
      marks: Object.fromEntries(["bw:platform", "bw:modules", "bw:first-frame", "bw:first-view"].map((n) => [n.slice(3), Math.round(performance.getEntriesByName(n)[0]?.startTime ?? -1)])),
      transferKB: Math.round(performance.getEntriesByType("resource").reduce((n, r) => n + (r.transferSize || 0), nav.transferSize || 0) / 1024),
    };
  }, firstView);
}

/**
 * Eine Interaktion: `act` löst die Eingabe aus, `until` (JS-Ausdruck im Browser) beschreibt das erwartete Bild.
 * Ergebnis: bis sichtbar (Eingabe → Bild), längster Long Task, Event Timing (max).
 */
async function interact(page, act, until, opts) {
  try {
    return await interactOnce(page, act, until, opts);
  } catch (e) {
    console.log("  Schritt fehlgeschlagen:", String(e.message ?? e).split("\n")[0]);
    return { ms: null, longest: null, inp: null, error: String(e.message ?? e).split("\n")[0].slice(0, 120) };
  }
}

async function interactOnce(page, act, until, { timeout = STEP_TIMEOUT } = {}) {
  await page.evaluate((u) => {
    const bw = window.__bw;
    bw.mark = performance.now();
    bw.inputs = [];
    bw.ready = null;
    bw.pred = null;
    if (u) bw.watch(u);
  }, until ?? null);
  await act();
  if (until) await page.waitForFunction(() => window.__bw.ready !== null, null, { timeout, polling: 20 });
  else await page.waitForTimeout(50);
  return page.evaluate(() => new Promise((res) => window.__bw.afterPaint((end) => {
    const bw = window.__bw;
    const from = bw.inputs.find((t) => t >= bw.mark - 5) ?? bw.mark;
    const to = bw.ready !== null && bw.ready >= from ? bw.ready : end;
    const longs = bw.long.filter((l) => l.s + l.d >= from && l.s <= end);
    const ev = bw.events.filter((e) => e.s >= from - 1 && e.s <= end);
    bw.pred = null;
    res({ ms: Math.round(to - from), longest: Math.round(longs.reduce((m, l) => Math.max(m, l.d), 0)), inp: Math.round(ev.reduce((m, e) => Math.max(m, e.d), 0)) });
  })));
}

const median = (xs) => {
  const a = [...xs].sort((x, y) => x - y);
  return a.length ? a[Math.floor((a.length - 1) / 2)] : null;
};
const summary = (all) => {
  const rs = all.filter((r) => r.ms !== null);
  return { median: median(rs.map((r) => r.ms)), max: Math.max(...rs.map((r) => r.ms)), longest: Math.max(...rs.map((r) => r.longest)), inp: Math.max(...rs.map((r) => r.inp)), failed: all.length - rs.length };
};

async function idle(page, ms = 600) {
  // warten, bis 600 ms ohne Long Task (nachlaufende Arbeit wie Speichern, Dateiabgleich)
  const deadline = Date.now() + 8_000;
  for (;;) {
    const q = await page.evaluate(() => {
      const last = window.__bw.long.at(-1);
      return performance.now() - (last ? last.s + last.d : 0);
    });
    if (q > ms || Date.now() > deadline) return;
    await page.waitForTimeout(100);
  }
}

const tabSel = (tab) => `.tabbar [data-tab='${tab}']`;
const tabReady = (tab, extra = "true") => `document.querySelector(".tab.is-on[data-tab='${tab}'], [data-tab='${tab}'].is-on") && window.__bw.viewReady() && (${extra})`;

async function openTab(page, tab, extra) {
  return interact(page, () => page.click(tabSel(tab)), tabReady(tab, extra));
}

async function go(page, hash) {
  await page.evaluate((h) => (location.hash = h), hash);
  await page.waitForFunction(() => window.__bw.viewReady(), null, { timeout: STEP_TIMEOUT, polling: 50 }).catch(() => console.log("  Ansicht nicht bereit:", hash));
  await idle(page);
}

/** Längste scrollbare Fläche in der Ansicht scrollen: Bildabstände */
async function scrollFrames(page, selector) {
  return page.evaluate((sel) => new Promise((res) => {
    const els = sel ? [...document.querySelectorAll(sel)] : [...document.querySelectorAll(".view *")];
    const el = els.filter((e) => e.scrollHeight > e.clientHeight + 50 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)).sort((a, b) => b.scrollHeight - a.scrollHeight)[0];
    if (!el) return res(null);
    const frames = [];
    let last = performance.now();
    let n = 0;
    const step = () => {
      const now = performance.now();
      frames.push(now - last);
      last = now;
      el.scrollTop += 90;
      if ((n += 1) < 150) requestAnimationFrame(step);
      else {
        const f = frames.slice(1).sort((a, b) => a - b);
        const avg = f.reduce((a, b) => a + b, 0) / f.length;
        res({ fps: Math.round(1000 / avg), p95: Math.round(f[Math.floor(f.length * 0.95)]), worst: Math.round(f.at(-1)), over20: f.filter((x) => x > 20).length, height: el.scrollHeight, cls: el.className.toString().slice(0, 40) });
      }
    };
    requestAnimationFrame(step);
  }), selector ?? null);
}

/** Tippen in ein Feld, Latenz je Taste */
async function typeKeys(page, text, delay = 120) {
  await page.evaluate(() => (window.__bw.keys = []));
  for (const ch of text) {
    await page.keyboard.type(ch);
    await page.waitForTimeout(delay);
  }
  await page.waitForTimeout(300);
  const keys = await page.evaluate(() => window.__bw.keys.map(Math.round));
  return { median: median(keys), max: Math.max(...keys), keys };
}

async function domNodes(page) {
  return page.evaluate(() => document.getElementsByTagName("*").length);
}

// ---------------------------------------------------------------- Ablauf

async function section(key, fn) {
  if (!want(key)) return;
  try {
    await fn();
  } catch (e) {
    put(`${key}.error`, String(e.message ?? e).split("\n")[0].slice(0, 200));
  }
  abschnittEnde();
}

// Erster Start: leeres Profil (Beispieldaten werden erzeugt und gespeichert)
let { page, cdp, errors, ctx } = await newPage();
const first = await startMetrics(page, () => page.goto(url("/personal/tasks"), { waitUntil: "commit" }));
if (want("start")) put("start.first", first);
await idle(page, 3000);
// Speichern abwarten (inkrementell: Schnappschuss im Leerlauf), dann Browser schließen
await page.waitForTimeout(6000);
await idle(page, 1500);
await ctx.close();
// Kaltstart: neuer Browserprozess, gleiches Profil (gespeicherter Zustand), HTTP-Cache geleert
({ page, cdp, errors, ctx } = await newPage());
await cdp.send("Network.enable");
await cdp.send("Network.clearBrowserCache");
const cold = await startMetrics(page, () => page.goto(url("/personal/tasks"), { waitUntil: "commit" }));
if (want("start")) put("start.cold", cold);
await idle(page, 1500);
if (want("start")) {
  put("start.heapMB", await heapMB(cdp));
  const warm = await startMetrics(page, () => page.reload({ waitUntil: "commit" }));
  put("start.warm", warm);
  await idle(page, 1500);
}

// Projekt mit viel Inhalt: das jüngste große Projekt, an dem ich beteiligt bin. Im großen Mandanten fest (die
// Projektleiste ist gefenstert, nicht jedes Projekt steht im DOM), sonst die erste gezeichnete Zeile.
const pid =
  seedName === "gross"
    ? "p-g299"
    : await page.evaluate(() => {
        const rows = [...document.querySelectorAll(".project-row[data-project]")].map((r) => r.getAttribute("data-project"));
        return rows.find((id) => id.startsWith("p-g")) ?? rows[0];
      });
results.meta.project = pid;
const TABS = ["files", "mail", "tasks", "chat", "calendar", "contacts", "notes", "insights"];

abschnittEnde(); // Start
await section("tabs", async () => {
  for (const [ctxName, hash] of [["project", `/project/${pid}/tasks`], ["personal", "/personal/tasks"], ["company", "/company/tasks"]]) {
    await go(page, hash);
    const first = {};
    const second = {};
    for (const round of [first, second]) {
      for (const tab of [...TABS.filter((t) => t !== "tasks"), "tasks"]) {
        const exists = await page.$(tabSel(tab));
        if (!exists) continue;
        round[tab] = await openTab(page, tab);
        await idle(page);
      }
    }
    put(`tabs.${ctxName}.first`, first);
    put(`tabs.${ctxName}.warm`, second);
  }
});

await section("project", async () => {
  await go(page, `/project/${pid}/tasks`);
  const ids = await page.evaluate(() => [...document.querySelectorAll(".project-row[data-project]")].map((r) => r.getAttribute("data-project")).slice(0, 6));
  const rs = [];
  for (let i = 0; i < 10; i += 1) {
    const id = ids[i % ids.length];
    rs.push(await interact(page, () => page.click(`.project-row[data-project="${id}"]`), `location.hash.includes("${id}") && window.__bw.viewReady()`));
    await idle(page);
  }
  put("project.switch", summary(rs));
});

await section(want("lists") ? "lists" : want("scroll") ? "scroll" : "typing", async () => {
  const lists = [
    ["mail.personal", "/personal/mail", null],
    ["mail.company", "/company/mail", null],
    ["tasks.table.company", "/company/tasks", "table"],
    ["contacts.company", "/company/contacts", null],
    ["notes.company", "/company/notes", null],
    ["projects.company", "/company/projects", null],
    ["templates.company", "/company/templates", null],
    ["insights.company.year", "/company/insights", null],
    ["files.bigfolder", `/project/${pid}/files`, null],
  ];
  for (const [name, hash, mode] of lists) {
    await go(page, "/personal/chat");
    await page.evaluate(([m]) => {
      if (m) localStorage.setItem("tasks:mode:company", JSON.stringify(m));
      localStorage.setItem("bergwork:insights-range-company", "year");
    }, [mode]);
    const tab = hash.split("/").pop();
    // die Ansicht darf die Adresse ergänzen (Auswahl, Ordner): nur den Anfang prüfen
    const opened = await interact(page, () => page.evaluate((h) => (location.hash = h), hash), `location.hash.startsWith("#${hash}") && window.__bw.viewReady()`);
    await idle(page);
    const entry = { open: opened, dom: await domNodes(page) };
    if (want("scroll")) {
      if (name === "files.bigfolder") {
        // in den großen Ordner (Index, seitenweise)
        const big = await page.$(".fx-item[data-kind=folder] >> text=Punktwolke Export");
        if (big) {
          entry.openFolder = await interact(page, () => big.dblclick(), `document.querySelectorAll(".fx-item[data-kind=file]").length > 10`);
          await idle(page);
        }
      }
      entry.scroll = await scrollFrames(page);
      await idle(page);
    }
    if (want("typing") && ["mail.personal", "tasks.table.company", "contacts.company", "files.bigfolder"].includes(name)) {
      const input = await page.$(".view .app-search input, .view input[type=search]");
      if (input) {
        await input.click();
        entry.typing = await typeKeys(page, "grundriss");
        // Treffer: letzte Taste bis Liste ruhig
        await idle(page);
        await page.keyboard.press("Control+a");
        await page.keyboard.press("Backspace");
        await idle(page);
      }
    }
    put(`list.${name}`, entry);
    void tab;
  }
});

await section("palette", async () => {
  await go(page, `/project/${pid}/tasks`);
  const open = await interact(page, () => page.keyboard.press("Control+k"), `document.querySelector(".palette input")`);
  const typing = await typeKeys(page, "sonnen");
  await idle(page);
  const hit = await interact(page, () => page.keyboard.type("h"), `document.querySelector(".palette-item")`);
  put("palette", { open, typing, hit });
  await page.keyboard.press("Escape");
  await idle(page);
  // Suche über alles nach Datei-/Mail-Begriff
  await page.keyboard.press("Control+k");
  await page.waitForSelector(".palette input");
  const typing2 = await typeKeys(page, "rückfrage");
  put("palette.mail", typing2);
  await page.keyboard.press("Escape");
  await idle(page);
});

await section("board", async () => {
  await go(page, "/company/chat");
  await page.evaluate(() => localStorage.setItem("tasks:mode:company", JSON.stringify("board")));
  const open = await interact(page, () => page.click(tabSel("tasks")), tabReady("tasks", `document.querySelector(".tk-card")`));
  await idle(page);
  const cards = await page.evaluate(() => document.querySelectorAll(".tk-card").length);
  const scroll = await scrollFrames(page, ".tk-col *, .tk-col");
  // Karte öffnen
  const card = await interact(page, () => page.click(".tk-card >> nth=2"), `document.querySelector(".app-peek, .app-cpeek, .tk-peek")`);
  await idle(page);
  put("board.company", { open, cards, dom: await domNodes(page), scroll, openCard: card });
  await page.keyboard.press("Escape");
});

await section("calendar", async () => {
  for (const scope of ["personal", "company"]) {
    await go(page, `/${scope}/chat`);
    await page.evaluate((sc) => localStorage.setItem(`cal:view:${sc}`, JSON.stringify({ v: "week" })), scope);
    const week = await interact(page, () => page.click(tabSel("calendar")), tabReady("calendar"));
    await idle(page);
    // Tastenkürzel gelten nur ohne Fokus in einem Feld und ohne offenes Menü
    await page.keyboard.press("Escape");
    await page.evaluate(() => document.activeElement?.blur?.());
    const month = await interact(page, () => page.keyboard.press("m"), `document.querySelector(".cal-month")`);
    await idle(page);
    const back = await interact(page, () => page.keyboard.press("w"), `!document.querySelector(".cal-month")`);
    await idle(page);
    const next = await interact(page, () => page.keyboard.press("ArrowRight"), null);
    await idle(page);
    put(`calendar.${scope}`, { week, month, back, next, dom: await domNodes(page) });
  }
});

await section("insights", async () => {
  for (const range of ["year", "all"]) {
    await go(page, "/company/chat");
    await page.evaluate((r) => localStorage.setItem("bergwork:insights-range-company", r), range);
    const open = await interact(page, () => page.click(tabSel("insights")), tabReady("insights", `document.querySelector(".ins-toolbar")`));
    await idle(page);
    put(`insights.company.${range}`, { open, dom: await domNodes(page) });
  }
  await go(page, "/personal/chat");
  await page.evaluate(() => localStorage.setItem("bergwork:insights-range-personal", "all"));
  const open = await interact(page, () => page.click(tabSel("insights")), tabReady("insights"));
  put("insights.personal.all", { open });
  await idle(page);
});

await section("mail", async () => {
  await go(page, "/personal/mail");
  const opens = [];
  for (const i of [3, 6, 9, 12]) {
    const rows = await page.$$(".ml-row");
    if (!rows[i]) break;
    const conv = await rows[i].getAttribute("data-conv");
    opens.push(await interact(page, () => rows[i].click(), `document.querySelector('.ml-row[data-conv="${conv}"][aria-selected="true"]') && document.querySelector(".ml-reader")`));
    await idle(page);
  }
  // PERF_MAIL_REPEAT=n: Zuordnen + Rückgängig n-mal (Einzelwert schwankt ±15 %), Ergebnis = Median, Einzelwerte in `all`
  const repeat = Math.max(1, Number(process.env.PERF_MAIL_REPEAT ?? 1));
  let menu = null;
  const assigns = [];
  const undos = [];
  for (let r = 0; r < repeat; r += 1) {
    // jede Wiederholung eine andere Mail: seit 0.1.16 nimmt Strg Z zuerst den Automationsschritt („Mailanhänge
    // ablegen“) zurück, die Mail bliebe zugeordnet und die nächste Runde mäße „umzuordnen“
    if (r > 0) {
      const rows = await page.$$(".ml-row");
      const row = rows[Math.min(12 + r, rows.length - 1)];
      if (!row) break;
      await row.click();
      await page.waitForSelector(".ml-reader");
      await idle(page);
    }
    const btn = (await page.$(".ml-assign")) ?? (await page.$(".ml-reader .ml-opt"));
    if (!btn) break;
    // bis 0.1.17 ein Menü mit Projekten, ab 0.1.18 die gemeinsame Projektwahl (ui/projectPick.tsx)
    const items_ = ".ui-menu [role^=menuitem], .pp-dialog .pp-row[data-row]:not(.is-extra)";
    const m = await interact(page, () => btn.click(), `document.querySelector(${JSON.stringify(items_)})`);
    menu ??= m;
    const items = await page.$$(items_);
    const pickIt = items[Math.min(4, items.length - 1)];
    // frühere Hinweise abwarten, damit der neue erkennbar ist
    await page.waitForFunction(() => !document.querySelector(".app-toast"), null, { timeout: 15_000 }).catch(() => {});
    assigns.push(await interact(page, () => pickIt.click(), `document.querySelector(".app-toast")`));
    await idle(page, 1200);
    await page.mouse.click(700, 5);
    await page.waitForFunction(() => !document.querySelector(".app-toast"), null, { timeout: 15_000 }).catch(() => {});
    undos.push(await interact(page, () => page.keyboard.press("Control+z"), `document.querySelector(".app-toast")`));
    await idle(page, 1200);
  }
  const pooled = (list) => (list.length <= 1 ? (list[0] ?? null) : { ...list[0], ms: median(list.map((x) => x.ms).filter((v) => v !== null)), all: list.map((x) => x.ms) });
  const assign = pooled(assigns);
  const undo = pooled(undos);
  const saves = await page.evaluate(() => performance.getEntriesByName("bw:save").map((e) => Math.round(e.duration)));
  put("mail", { open: summary(opens), menu, assign, undo });
  put("save", { count: saves.length, median: median(saves), max: saves.length ? Math.max(...saves) : null });
});

// Kern-Pakete A/B (12.11.2026): geteilte Projektmails, Zahl „Eingang“, Vorlagen
await section("shared", async () => {
  await go(page, `/project/${pid}/mail`);
  // Konversation mit Kopien von Kollegen („von …“)
  const row = await page.$(".ml-row:has(.ml-shared-by)");
  if (!row) return put("shared", { error: "keine geteilte Mail im Projekt" });
  const conv = await row.getAttribute("data-conv");
  const open = await interact(page, () => row.click(), `document.querySelector('.ml-row[data-conv="${conv}"][aria-selected="true"]') && document.querySelector(".ml-reader .ml-shared-tag")`);
  await idle(page);
  // Erledigt gilt pro Projekt (Haken an der Kopie)
  const was = await page.getAttribute(".ml-reader .ml-done-btn", "aria-pressed");
  const done = await interact(page, () => page.click(".ml-reader .ml-done-btn"), `document.querySelector(".ml-reader .ml-done-btn")?.getAttribute("aria-pressed") !== "${was}"`);
  await idle(page);
  const again = await interact(page, () => page.click(".ml-reader .ml-done-btn"), `document.querySelector(".ml-reader .ml-done-btn")?.getAttribute("aria-pressed") === "${was}"`);
  await idle(page);
  put("shared", { open, done, again });
});

await section("intake", async () => {
  // Zahl am eigenen Namen = unsortierte Konversationen im Posteingang: eine archivieren, Zahl muss sinken
  await go(page, "/personal/mail");
  const count = () => page.evaluate(() => document.querySelector(".sidebar-areas .area-row .app-count")?.textContent ?? "");
  const before = await count();
  const row = await page.$(".ml-row:not(:has(.ml-row-project)):not(.is-done)");
  if (!row) return put("intake", { error: "keine unsortierte Mail", before });
  await row.hover();
  const btn = await row.$(`.ml-row-actions button[aria-label="Archivieren"]`);
  if (!btn) return put("intake", { error: "kein Archivieren-Knopf", before });
  const archive = await interact(page, () => btn.click(), `(document.querySelector(".sidebar-areas .area-row .app-count")?.textContent ?? "") !== ${JSON.stringify(before)}`);
  await idle(page, 1200);
  await page.mouse.click(700, 5);
  const undo = await interact(page, () => page.keyboard.press("Control+z"), `(document.querySelector(".sidebar-areas .area-row .app-count")?.textContent ?? "") === ${JSON.stringify(before)}`);
  await idle(page, 1200);
  put("intake", { before, archive, undo });
});

await section("templates", async () => {
  // Vorlagen (Unternehmen) und „Neu aus Vorlage …“ in den Projektdateien
  await go(page, "/company/chat");
  const tab = await openTab(page, "templates");
  await idle(page);
  await go(page, `/project/${pid}/files`);
  const newBtn = await page.$(`.view button[aria-haspopup="menu"][aria-label="Neu"]`);
  let dialog = null;
  if (newBtn) {
    await newBtn.click();
    const entry = page.getByRole("menuitem", { name: /^Neu aus Vorlage/ });
    await entry.waitFor();
    dialog = await interact(page, () => entry.click(), `document.querySelector(".dt-dialog .dt-list")`);
    await idle(page);
    await page.keyboard.press("Escape");
    await idle(page);
  }
  put("templates", { tab, dialog });
});

await section(tourMin > 0 ? "tour" : "-", async () => {
  // Rundgang: Reiter und Bereiche durchklicken, Heap am Anfang, nach einer Runde und am Ende
  const hashes = [];
  for (const sc of [`/project/${pid}`, "/personal", "/company"]) for (const t of TABS) hashes.push(`${sc}/${t}`);
  hashes.push("/company/projects", "/company/people");
  const startHeap = await heapMB(cdp);
  const started = Date.now();
  let rounds = 0;
  let afterOne = null;
  const longest = [];
  while (Date.now() - started < tourMin * 60_000) {
    for (const h of hashes) {
      await page.evaluate((x) => (location.hash = x), h);
      await page.waitForFunction(() => window.__bw.viewReady(), null, { timeout: 60_000, polling: 50 }).catch(() => {});
      await page.waitForTimeout(250);
      const lv = await scrollFrames(page).catch(() => null);
      if (lv) longest.push(lv.worst);
    }
    rounds += 1;
    if (rounds === 1) afterOne = await heapMB(cdp);
    // Long-Task-Liste nicht endlos wachsen lassen
    await page.evaluate(() => (window.__bw.long = window.__bw.long.slice(-200)));
  }
  await idle(page, 1500);
  put("tour", { minutes: tourMin, rounds, heapStartMB: startHeap, heapAfterRoundMB: afterOne, heapEndMB: await heapMB(cdp), dom: await domNodes(page) });
});

// ---------------------------------------------------------------- Budget (Browser)

/**
 * Schwellen mit Puffer über dem Stand vom 12.11.2026 (Produktions-Build, Chromium headless, Linux-PC unter Last).
 * Ziele des Auftrags stehen in docs/PERFORMANCE.md; das Budget soll Rückfälle fangen, nicht Rauschen. Phase D2
 * (nachmittags): strenger, wo erreicht (Start, Projektwechsel, Mail, Board), neu für Kalender-Monat, Notizen,
 * geteilte Mails und Eingang. Phase D3 (abends): Start (Bereiche bei Bedarf), Unternehmensansichten, Strg K wieder 50 ms.
 */
const BUDGET = [
  ["start.cold.firstView", 1000],
  ["start.cold.interactive", 1500],
  ["start.cold.state", 300],
  ["start.warm.firstView", 1000],
  ["project.switch.median", 150],
  ["tabs.project.warm.*", 600],
  ["tabs.personal.warm.*", 600],
  ["tabs.company.warm.*", 400],
  // Ziel 50 ms je Taste (keydown bis zum nächsten Bild; die Suche läuft nach dem Bild mit dem Zeichen)
  ["palette.typing.median", 50],
  ["palette.hit.ms", 200],
  ["board.company.open.ms", 400],
  ["list.tasks.table.company.open.ms", 400],
  ["calendar.company.week.ms", 400],
  ["calendar.company.month.ms", 300],
  ["insights.company.year.open.ms", 500],
  ["insights.company.all.open.ms", 700],
  ["list.notes.company.open.ms", 250],
  ["mail.open.median", 150],
  ["mail.assign.ms", 300],
  ["mail.undo.ms", 250],
  ["shared.done.ms", 250],
  ["intake.archive.ms", 250],
  ["save.max", 100],
];

function pick(obj, path) {
  return path.split(".").reduce((o, k) => (o == null ? undefined : o[k]), obj);
}

if (process.env.PERF_BUDGET) {
  const over = [];
  const offen = [];
  for (const [key, max] of BUDGET) {
    // Schritt = längster Name, mit dem der Schlüssel beginnt; „*“ = alle Einträge darunter (Feld `ms`)
    const candidates = [];
    for (const [name, value] of Object.entries(results.steps)) {
      if (!key.startsWith(`${name}.`)) continue;
      const sub = key.slice(name.length + 1);
      if (sub === "*") for (const [tab, v] of Object.entries(value ?? {})) candidates.push([`${name}.${tab}`, v?.ms, name]);
      else candidates.push([key, pick(value, sub), name]);
    }
    for (const [label, v, name] of candidates) {
      if (typeof v !== "number" || v <= max) continue;
      const { anteile, ...eichung } = kapazitaet[name];
      const rot = urteileImBrowser({ ms: v, ...eichung }, anteile, max) === "rot";
      (rot ? over : offen).push(`${label}: ${v} ms (Budget ${max}${rot || !anteile ? "" : `, fremd ${Math.round(anteile.fremd * 100)} %`})`);
    }
  }
  results.budget = { over, offen };
  results.kapazitaet = kapazitaet;
  console.log(over.length ? `Budget überschritten:\n  ${over.join("\n  ")}` : offen.length ? "Budget nicht überschritten, aber nicht alles gemessen" : "Budget eingehalten");
  if (offen.length) console.log(`${ruhewert() ? "NICHT GEMESSEN, Maschine zu voll" : UNGEEICHT}:\n  ${offen.join("\n  ")}`);
  if (over.length || offen.length) process.exitCode = over.length ? 1 : 3;
}

results.errors = errors.slice(0, 20);
if (errors.length) console.log("Fehler im Browser:", errors.slice(0, 5));
fs.writeFileSync(out, JSON.stringify(results, null, 2));
await ctx.close();
fs.rmSync(profileDir, { recursive: true, force: true });
