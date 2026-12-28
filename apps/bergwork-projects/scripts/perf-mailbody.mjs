// Mail-Körper: Klick in der Liste bis lesbar (Rückmeldung 24.11.2026: das Anzeigen dauerte Sekunden, währenddessen soll
// ein Ladezeichen stehen). Echter Modus gegen den Mock-Graph mit fester
// Verzögerung je Anfrage (wie Microsoft 365 aus dem Büro), Planner-ähnliche HTML-Mails mit eingebetteten Bildern.
//
//   npx vite build --outDir /tmp/bw-mb && npx vite preview --outDir /tmp/bw-mb --port 4534 --strictPort
//   BERGWORK_URL=http://127.0.0.1:4534/projects/ heavy --exclusive -- node scripts/perf-mailbody.mjs <out.json>
//
// Umgebung: PERF_LATENCY (ms je Graph-Anfrage, Standard 350), PERF_MOCK (URL eines laufenden Mocks; sonst startet das
// Skript einen, PERF_MOCK_PORT fest für Tunnel), BERGWORK_CHROMIUM, BERGWORK_CHANNEL (z. B. msedge), PERF_HEADED=1,
// PERF_CDP (fremder Browser über CDP, z. B. headless Edge auf dem Windows-PC).
//
// Gemessen je Öffnen (ab pointerdown auf der Zeile, Bild für Bild im Browser):
//   text   – Körper zeigt lesbaren Text (Abgleichstext oder HTML)
//   html   – HTML-Fassung steht sichtbar im iframe (Inhalt gemessen, Höhe gesetzt)
//   bilder – alle eingebetteten Bilder sind da
//   leer   – längste Zeit ohne Text und ohne Ladeanzeige (Ziel 0)
// Szenarien: „liste“ (Liste 3 s sichtbar, dann Klick), „wieder“ (schon geöffnete Mail), „kalt“ (frische Sitzung, Klick
// auf eine untere Mail, sobald ihre Zeile steht), „fern“ (frische Sitzung, Mail unter den oberen 8 – nicht vorab
// geholt). Verzögert werden nur Mail-Inhalte und Anhänge, von Anfang an.

import { chromiumPfad } from "./chromium-pfad.mjs";
import { chromium } from "@playwright/test";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import zlib from "node:zlib";

const [out = "perf-mailbody.json"] = process.argv.slice(2);
const base = process.env.BERGWORK_URL ?? "http://127.0.0.1:4534/projects/";
const latency = Number(process.env.PERF_LATENCY ?? 350);
const MAILS = 8;

// ---------------------------------------------------------------- Planner-ähnliche Mail

function crc32(buf) {
  let c = ~0;
  for (const b of buf) {
    c ^= b;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return ~c >>> 0;
}
/** PNG mit Rauschen (nicht komprimierbar, ähnlich groß wie echte Logos/Fotos) */
function png(w, h, seed) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let x = seed;
  for (let i = 0; i < raw.length; i++) raw[i] = i % (w * 3 + 1) === 0 ? 0 : (x = (x * 1103515245 + 12345) >>> 0) >>> 24;
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const td = Buffer.concat([Buffer.from(type), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(td));
    return Buffer.concat([len, td, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]).toString("base64");
}

function plannerMail(k, name = `Aufgabe ${k}`) {
  const inline = [
    { name: "planner-logo.png", contentId: `logo${k}@planner.example`, contentType: "image/png", contentBytes: png(96, 32, 1 + k) },
    { name: "avatar.png", contentId: `avatar${k}@planner.example`, contentType: "image/png", contentBytes: png(48, 48, 7 + k) },
    { name: "task.png", contentId: `task${k}@planner.example`, contentType: "image/png", contentBytes: png(560, 120, 13 + k) },
  ];
  const rows = Array.from({ length: 18 }, (_, i) => `<tr><td style="padding:4px 0;color:#605e5c;font-size:13px">Feld ${i + 1}</td><td style="padding:4px 8px;font-size:13px">Wert ${i + 1} der Aufgabe ${k}</td></tr>`).join("");
  const html = `<html><head><meta http-equiv="Content-Type" content="text/html; charset=utf-8"><style>${".x{color:#323130}".repeat(400)} td{font-family:'Segoe UI',sans-serif}</style></head><body>
<div style="display:none;max-height:0;overflow:hidden">Martin hat Ihnen eine Aufgabe zugewiesen</div>
<table width="100%" cellpadding="0" cellspacing="0" style="background:#f3f2f1"><tr><td align="center">
<table width="600" cellpadding="0" cellspacing="0" style="background:#ffffff">
<tr><td style="padding:16px"><img src="cid:logo${k}@planner.example" width="96" height="32" alt="Planner"></td></tr>
<tr><td style="padding:0 16px"><img src="cid:avatar${k}@planner.example" width="48" height="48" alt="" style="border-radius:24px"> <span style="font-size:20px;font-weight:600">Ihnen wurde eine Aufgabe zugewiesen</span></td></tr>
<tr><td style="padding:16px"><img src="cid:task${k}@planner.example" width="560" alt=""></td></tr>
<tr><td style="padding:0 16px"><p style="font-size:15px">Martin hat Ihnen „Aufgabe ${k}: Pläne prüfen“ im Plan „Projekte 2026“ zugewiesen.</p><table>${rows}</table>
<p><a href="https://tasks.office.com/example/de-DE/Home/Task/${k}" style="background:#0078d4;color:#fff;padding:8px 16px;text-decoration:none">Aufgabe öffnen</a></p>
<img src="https://statics.example/planner/tracking-${k}.gif" width="1" height="1" alt=""></td></tr>
<tr><td style="padding:16px;color:#605e5c;font-size:12px">Sie erhalten diese Benachrichtigung, weil Sie Mitglied der Gruppe sind. <a href="https://example.invalid/settings">Benachrichtigungen verwalten</a></td></tr>
</table></td></tr></table></body></html>`;
  return { subject: `Ihnen wurde eine Aufgabe zugewiesen: ${name}`, from: "noreply@planner.example", html, inline };
}

// ---------------------------------------------------------------- Mock

async function startMock() {
  if (process.env.PERF_MOCK) return { url: process.env.PERF_MOCK, stop: () => {} };
  const port = Number(process.env.PERF_MOCK_PORT ?? 4600 + Math.floor(Math.random() * 300));
  const child = spawn("npx", ["vite-node", "mock-graph/serve.ts", "--", "--port", String(port), "--fresh"], { stdio: "ignore", detached: true });
  const url = `http://127.0.0.1:${port}`;
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    if (await fetch(`${url}/v1.0/$bergwork-mock`).then((r) => r.ok).catch(() => false)) return { url, stop: () => process.kill(-child.pid, "SIGTERM") };
    await new Promise((r) => setTimeout(r, 300));
  }
  throw new Error("Mock-Graph startet nicht");
}

// ---------------------------------------------------------------- im Browser: Bild für Bild beobachten

const WATCH = () => {
  const w = (window.__mb = { t0: 0, row: "", text: null, html: null, images: null, spinner: null, blank: 0, lastShown: 0, done: false });
  addEventListener("pointerdown", (e) => {
    const row = e.target.closest?.(".ml-row");
    if (!row) return;
    Object.assign(w, { t0: e.timeStamp, row: row.textContent ?? "", text: null, html: null, images: null, spinner: null, blank: 0, lastShown: e.timeStamp, done: false });
  }, true);
  const tick = (now) => {
    if (w.t0 && !w.done) {
      // erst zählen, wenn der Lesebereich die angeklickte Mail zeigt (vorher steht dort noch die zuletzt geöffnete)
      const title = document.querySelector(".ml-reader-title")?.textContent?.trim() ?? "";
      const msg = title && w.row.includes(title) ? [...document.querySelectorAll(".ml-msg:not(.is-collapsed)")].at(-1) : undefined;
      const body = msg?.querySelector(".ml-msg-body");
      const frame = body?.querySelector("iframe");
      const fd = frame?.contentDocument;
      const frameText = fd?.body?.innerText?.trim().length ?? 0;
      const frameShown = !!frame && frame.offsetHeight > 120 && getComputedStyle(frame).visibility !== "hidden" && frameText > 40;
      const outerText = body ? [...body.querySelectorAll("p, pre")].filter((el) => el.offsetParent && getComputedStyle(el).visibility !== "hidden").reduce((n, el) => n + el.innerText.trim().length, 0) : 0;
      const spin = !!body?.querySelector(".app-loading, [aria-busy='true']");
      const shown = frameShown || outerText > 40;
      if (shown && w.text === null) w.text = now - w.t0;
      if (spin && w.spinner === null) w.spinner = now - w.t0;
      if (frameShown && w.html === null) w.html = now - w.t0;
      if (shown || spin) w.lastShown = now;
      else w.blank = Math.max(w.blank, now - w.lastShown);
      if (frameShown && w.images === null) {
        const imgs = [...fd.images].filter((i) => (i.getAttribute("src") ?? "").startsWith("data:") || i.dataset.cid);
        if (imgs.length >= 3 && imgs.every((i) => i.complete && i.naturalWidth > 0 && i.getAttribute("src"))) w.images = now - w.t0;
      }
      if (w.html !== null && w.images !== null) w.done = true;
      if (now - w.t0 > 20_000) w.done = true;
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

// ---------------------------------------------------------------- Ablauf

const mock = await startMock();
// „fern“: drei ältere Mails unter den oberen 8 der Liste – die holt die Liste nicht vorab (Klick aus Suche, Verweis …)
const far = [];
for (let k = 1; k <= 3; k++) {
  const m = plannerMail(20 + k, `Fern ${k}`);
  far.push(m.subject);
  const r = await fetch(`${mock.url}/$bergwork-mail`, { method: "POST", body: JSON.stringify(m) });
  if (!r.ok) throw new Error(`Mail Fern ${k} nicht eingespielt: ${r.status}`);
}
const subjects = [];
for (let k = 1; k <= MAILS; k++) {
  const m = plannerMail(k);
  subjects.push(m.subject);
  const r = await fetch(`${mock.url}/$bergwork-mail`, { method: "POST", body: JSON.stringify(m) });
  if (!r.ok) throw new Error(`Mail ${k} nicht eingespielt: ${r.status}`);
}
const sizes = { htmlKB: Math.round(plannerMail(1).html.length / 1024), inlineKB: Math.round(plannerMail(1).inline.reduce((n, a) => n + a.contentBytes.length, 0) / 1024) };

// „Microsoft 365“ liefert Mail-Inhalte und Anhänge von Anfang an mit Verzögerung – auch das Vorab-Holen, das schon
// läuft, sobald nach der Anmeldung die Mail-Liste steht. Der übrige Abgleich bleibt schnell (kürzere Anmeldung).
const SLOW = "body,hasAttachments|body%2ChasAttachments|/attachments";
await fetch(`${mock.url}/$bergwork-slow?match=${encodeURIComponent(SLOW)}&ms=${latency}`, { method: "POST" });

// PERF_CDP=http://127.0.0.1:<port>: fremder Browser (z. B. headless Edge auf dem Windows-PC über einen Tunnel), frischer
// Kontext je Sitzung; gemessen wird im Browser, die Steuerung läuft hier
const cdp = process.env.PERF_CDP ? await chromium.connectOverCDP(process.env.PERF_CDP) : null;
const newContext = () =>
  cdp
    ? cdp.newContext({ viewport: { width: 1440, height: 900 }, locale: "de-DE" })
    : chromium.launchPersistentContext(fs.mkdtempSync(`${os.tmpdir()}/bw-mb-`), {
        ...(process.env.BERGWORK_CHANNEL ? { channel: process.env.BERGWORK_CHANNEL } : { executablePath: chromiumPfad }),
        headless: !process.env.PERF_HEADED,
        args: ["--no-sandbox"],
        viewport: { width: 1440, height: 900 },
        locale: "de-DE",
      });
const results = { latency, sizes, runs: [] };
const round = (v) => (v == null ? null : Math.round(v));

/** Frische Sitzung: neuer Browserkontext (leerer Speicher und Platten-Zwischenspeicher), Anmeldung, Mail-Liste */
async function session(firstSubject) {
  const ctx = await newContext();
  const page = ctx.pages()[0] ?? (await ctx.newPage());
  await page.addInitScript(WATCH);
  await page.goto(`${base}?seed=neu&graphMock=${encodeURIComponent(mock.url)}`);
  await page.getByRole("button", { name: "Los geht’s" }).click();
  await page.getByRole("button", { name: /Mit Microsoft 365 anmelden/ }).click();
  await page.locator(".fr-root").waitFor({ timeout: 60_000 });
  await page.getByRole("button", { name: "Später einrichten" }).click();
  await page.locator(".fr-root").waitFor({ state: "detached", timeout: 30_000 });
  const offer = page.locator(".tour-offer");
  if (await offer.isVisible().catch(() => false)) await offer.getByRole("button", { name: /Später|Nein|Schließen/ }).first().click().catch(() => undefined);
  await page.evaluate(() => (location.hash = "#/personal/mail"));
  await page.locator(".ml-row", { hasText: firstSubject }).first().waitFor({ timeout: 90_000 });
  return { ctx, page };
}

async function open(page, scenario, subject) {
  const row = page.locator(".ml-row", { hasText: subject }).first();
  await row.scrollIntoViewIfNeeded();
  await row.click({ position: { x: 200, y: 20 } });
  await page.waitForFunction(() => window.__mb.done, null, { timeout: 30_000 });
  const r = await page.evaluate(() => ({ text: window.__mb.text, html: window.__mb.html, images: window.__mb.images, spinner: window.__mb.spinner, blank: window.__mb.blank }));
  const row2 = { scenario, subject: subject.replace(/^.*: /, ""), text: round(r.text), html: round(r.html), images: round(r.images), spinner: round(r.spinner), blank: round(r.blank) };
  results.runs.push(row2);
  console.log(JSON.stringify(row2));
  await page.waitForTimeout(400);
}

// neueste zuerst: oben in der Liste stehen Aufgabe 8, 7, 6 …
const top = [...subjects].reverse();
try {
  // 1) Liste 3 s sichtbar, dann die oberen Mails nacheinander öffnen; 2) schon geöffnete wieder öffnen
  {
    const { ctx, page } = await session(top[0]);
    for (const s of top) await page.locator(".ml-row", { hasText: s }).first().waitFor({ timeout: 60_000 });
    await page.waitForTimeout(3000);
    for (const s of top.slice(0, 4)) {
      await open(page, "liste", s);
      await page.waitForTimeout(1500);
    }
    await open(page, "wieder", top[1]);
    await open(page, "wieder", top[0]);
    await ctx.close();
  }
  // 3) kalt: frische Sitzung, Klick auf eine untere Mail, sobald ihre Zeile steht (Vorab-Holen hat sie noch nicht)
  for (const s of top.slice(5, 8)) {
    const { ctx, page } = await session(s);
    await open(page, "kalt", s);
    await ctx.close();
  }
  // 4) fern: frische Sitzung, Mail außerhalb des Vorab-Holens (der eine Abruf ohne Hilfe)
  for (const s of far) {
    const { ctx, page } = await session(s);
    await open(page, "fern", s);
    await ctx.close();
  }
} finally {
  await cdp?.close();
  await fetch(`${mock.url}/$bergwork-slow`, { method: "POST" }).catch(() => undefined);
  mock.stop();
}

const median = (xs) => {
  const v = xs.filter((x) => x != null).sort((a, b) => a - b);
  return v.length ? v[Math.floor((v.length - 1) / 2)] : null;
};
results.summary = Object.fromEntries(
  ["liste", "wieder", "kalt", "fern"].map((sc) => {
    const r = results.runs.filter((x) => x.scenario === sc);
    return [sc, { text: median(r.map((x) => x.text)), html: median(r.map((x) => x.html)), images: median(r.map((x) => x.images)), blankMax: Math.max(...r.map((x) => x.blank ?? 0)) }];
  }),
);
console.log(JSON.stringify(results.summary, null, 2));
fs.writeFileSync(out, JSON.stringify(results, null, 2));
