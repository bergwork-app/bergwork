#!/usr/bin/env node
// Zwei Protokolle nebeneinander (Rückmeldung 23.11.2026: mehr protokollieren, wenn das Protokoll zur Ursache nicht reicht;
// interne Notiz team-protokoll). Nur lokal ausführen, keine Abhängigkeiten:
//
//   node scripts/log-vergleich.mjs florian.zip martin.zip [--json]
//
// Eingaben: Protokoll-ZIP (Kontomenü „Protokoll als ZIP speichern …“), einzelne app.log oder ein Ordner mit app.log
// (ältere app.6.log … app.1.log werden davor gelesen, #330). Ausgewertet werden die Zeilen des Team-Protokolls (src/platform/teamlog.ts,
// src/graph/teamlog-state.ts): `[sitzung]`, `[datei]`, `[mitglied]`, `[aufgaben]`, `[abbruch]`, `[projekte]`,
// `[bucket]`, `[schreiben]`. Kennungen sind dort schon gekürzt (`#a1b2c3`, auf allen Geräten gleich), so lassen sich
// die Protokolle zweier Personen ohne Namen vergleichen:
// - gleiche Einrichtung? gleiche Version/Kanal? Module und persönliche Schalter mit Quelle
// - welche geteilten Dateien mit welchem ETag zuletzt gesehen (gelesen/geschrieben) – wer ist zurück?
// - Aufgaben je Projekt, nicht lesbare Pläne, Abbrüche, Gruppenwechsel, doppelte Buckets

import { readFileSync, statSync, existsSync } from "node:fs";
import { basename, join } from "node:path";
import { inflateRawSync } from "node:zlib";
import { pathToFileURL } from "node:url";

// ---------------------------------------------------------------- Eingabe

/** Protokolldateien, älteste zuerst (src-tauri/src/applog.rs: `app.log` und bis zu sechs ältere) */
const LOG_ORDER = ["app.6.log", "app.5.log", "app.4.log", "app.3.log", "app.2.log", "app.1.log", "app.log"];

/** Dateien aus einem ZIP (zentrales Verzeichnis, Deflate oder gespeichert) */
export function unzip(buf) {
  const out = new Map();
  let end = buf.length - 22;
  while (end >= 0 && buf.readUInt32LE(end) !== 0x06054b50) end -= 1;
  if (end < 0) throw new Error("kein ZIP (Ende des Verzeichnisses fehlt)");
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i += 1) {
    if (buf.readUInt32LE(at) !== 0x02014b50) throw new Error("ZIP-Verzeichnis beschädigt");
    const method = buf.readUInt16LE(at + 10);
    const packed = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const extra = buf.readUInt16LE(at + 30);
    const comment = buf.readUInt16LE(at + 32);
    const offset = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("utf8");
    const dataAt = offset + 30 + buf.readUInt16LE(offset + 26) + buf.readUInt16LE(offset + 28);
    const raw = buf.subarray(dataAt, dataAt + packed);
    out.set(name, method === 8 ? inflateRawSync(raw) : raw);
    at += 46 + nameLen + extra + comment;
  }
  return out;
}

/** Text der Protokolle einer Eingabe (ältere Datei zuerst) und Zusatzangaben aus dem ZIP */
export function readInput(path) {
  if (statSync(path).isDirectory()) {
    const parts = LOG_ORDER.map((f) => join(path, f)).filter((f) => existsSync(f));
    return { name: basename(path), text: parts.map((f) => readFileSync(f, "utf8")).join("\n"), info: null };
  }
  const buf = readFileSync(path);
  if (buf.readUInt32LE(0) === 0x04034b50) {
    const files = unzip(buf);
    const text = LOG_ORDER.filter((f) => files.has(f)).map((f) => files.get(f).toString("utf8")).join("\n");
    let zustand = null;
    try {
      zustand = files.has("zustand.json") ? JSON.parse(files.get("zustand.json").toString("utf8")) : null;
    } catch {
      zustand = null;
    }
    return { name: basename(path), text, info: files.has("info.txt") ? files.get("info.txt").toString("utf8").split("\n")[0] : null, zustand };
  }
  return { name: basename(path), text: buf.toString("utf8"), info: null };
}

// ---------------------------------------------------------------- Zeilen lesen

// app.log: „2026-11-23 14:05:09Z info  [bereich] text“; Speicher der Sitzung: „+12.3s info [bereich] text“
const LINE = /^(\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}Z?|\+[\d.]+s) +(info|warn|error) +\[([^\]]+)\] ?(.*)$/;
const HASH = /#[0-9a-f]{6}(?![0-9a-f])/;
const ETAG = /#[0-9a-f]{6}\.\d+/g;

/** Protokolltext → Zeilen { at, level, area, msg } (Folgezeilen eingerückt angehängt) */
export function parseLines(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const m = LINE.exec(raw);
    if (m) out.push({ at: m[1], level: m[2], area: m[3], msg: m[4] });
    else if (out.length && /^\s{2,}/.test(raw)) out[out.length - 1].msg += `\n${raw.trim()}`;
  }
  return out;
}

const facts = (text) => {
  const out = {};
  for (const m of text.matchAll(/(\S+?)=(\S+)/g)) out[m[1]] = m[2];
  return out;
};
const lastEtag = (s) => {
  const all = s.match(ETAG);
  return all ? all[all.length - 1] : null;
};
const entriesAfterColon = (msg) => {
  const i = msg.indexOf("): ");
  const j = i >= 0 ? i + 3 : msg.indexOf(": ") + 2;
  return msg.slice(j).split(/\s+/).filter(Boolean);
};

/** Auswertung eines Protokolls */
export function parseLog(text) {
  const lines = parseLines(text);
  const r = { lines: lines.length, from: lines[0]?.at ?? null, to: lines.at(-1)?.at ?? null, starts: 0, session: {}, sessionChanges: [], files: {}, tasks: {}, membership: null, unreadPlans: {}, aborts: [], groups: [], buckets: [], warnings: {}, writes: { ok: 0, failed: [] } };
  for (const l of lines) {
    if (l.level !== "info") r.warnings[l.area] = (r.warnings[l.area] ?? 0) + 1;
    if (l.area === "sitzung") {
      if (l.msg.startsWith("Start: ")) {
        r.starts += 1;
        r.session = facts(l.msg.slice(7));
      } else if (l.msg.startsWith("geändert")) {
        r.sessionChanges.push({ at: l.at, text: l.msg });
        const body = l.msg.slice(l.msg.indexOf("): ") + 3);
        for (const part of body.split(", ")) {
          const m = /^(\S+) (.*)→(\S*)$/.exec(part);
          if (m) r.session[m[1]] = m[3];
        }
      }
    } else if (l.area === "datei") {
      const file = l.msg.split(" ")[0];
      if (!/\.json$/.test(file)) continue;
      if (/ Stand( geändert)? \(| neu gelesen \(/.test(l.msg)) {
        // Sammelzeile: „#ordner@#etag.n[:…]“ bzw. „#ordner@#alt.n→#neu.m:…“
        for (const e of entriesAfterColon(l.msg)) {
          const m = /^(#[0-9a-f]{6})@(\S+)$/.exec(e);
          if (!m) continue;
          const tag = lastEtag(m[2]);
          if (tag) r.files[`${file} ${m[1]}`] = { etag: tag, at: l.at, how: "gelesen" };
        }
        continue;
      }
      // Ort: „app-ordner“ (persönlich) bzw. die erste Kennung nach dem Dateinamen (Ordner, Element, Team)
      const rest = l.msg.slice(file.length);
      const ort = rest.startsWith(" app-ordner") ? "app-ordner" : (HASH.exec(rest)?.[0] ?? null);
      const tag = lastEtag(l.msg);
      if (!ort) continue;
      const how = / gelesen /.test(l.msg) ? "gelesen" : /(geschrieben|angelegt|ergänzt)/.test(l.msg) && !/nicht geschrieben|nicht angelegt/.test(l.msg) ? "geschrieben" : null;
      if (tag && how) r.files[`${file} ${ort}`] = { etag: tag, at: l.at, how };
      if (/nicht (geschrieben|angelegt|gelesen)/.test(l.msg)) r.writes.failed.push(`${l.at} ${l.msg.slice(0, 200)}`);
    } else if (l.area === "aufgaben" && / je Projekt /.test(l.msg)) {
      for (const e of entriesAfterColon(l.msg)) {
        const m = /^(#[0-9a-f]{6}):(\S+)$/.exec(e);
        if (m) r.tasks[m[1]] = m[2];
      }
    } else if (l.area === "mitglied") {
      if (l.msg.startsWith("Plan nicht lesbar")) for (const e of entriesAfterColon(l.msg)) r.unreadPlans[e.split("→")[0]] = e.split("→")[1];
      else r.membership = l.msg;
    } else if (l.area === "abbruch") r.aborts.push(`${l.at} ${l.msg}`);
    else if (l.area === "projekte" && l.msg.startsWith("Gruppe geändert")) r.groups.push(`${l.at} ${l.msg}`);
    else if (l.area === "bucket" && l.level !== "info") r.buckets.push(`${l.at} ${l.msg}`);
    else if (l.area === "schreiben") {
      // gesammelt („N [weitere] Änderungen übertragen“) bzw. einzeln („task.create #a1b2c3 → done nach …“, ab 0.1.22)
      const m = /^(\d+) (?:weitere )?Änderungen übertragen/.exec(l.msg);
      if (m) r.writes.ok += Number(m[1]);
      else if (/^\S+ #[0-9a-f]{6} → done /.test(l.msg) || /^\S+ – → done /.test(l.msg)) r.writes.ok += 1;
      else if (l.level !== "info") r.writes.failed.push(`${l.at} ${l.msg.slice(0, 200)}`);
    }
  }
  return r;
}

// ---------------------------------------------------------------- Vergleich

const version = (tag) => Number(tag?.split(".")[1] ?? -1);
const element = (tag) => tag?.split(".")[0];

/** Kennung der Einrichtung: Ursprung (Zeitpunkt des Anlegens), sonst die gelesene Datei; null = keine */
function setupId(r) {
  const origin = r.session["einrichtung.ursprung"];
  if (origin && origin !== "–") return `ursprung ${origin}`;
  const file = r.session.einrichtung;
  return file && file !== "nicht-gelesen" && file !== "–" ? `datei ${file}` : null;
}

/** Zwei Auswertungen vergleichen; Ergebnis als Daten (für Tests und --json) */
export function compare(a, b) {
  const keys = [...new Set([...Object.keys(a.session), ...Object.keys(b.session)])];
  const session = keys.map((k) => ({ key: k, a: a.session[k] ?? "–", b: b.session[k] ?? "–", same: (a.session[k] ?? "–") === (b.session[k] ?? "–") }));
  const own = new Set(["ich", "einrichtung.von-mir", "ich-verwalte", "erststart", "persoenlich", "stempeluhr", "zeitkalender", "ausgeblendet", "zahl", "termine-zaehlen", "ueberordner", "wartet-auf-einrichtung", "beitritt-angeboten", "team.rolle", "teams", "modus"]);
  const shared = (k) => !own.has(k);
  const files = [...new Set([...Object.keys(a.files), ...Object.keys(b.files)])].sort().map((k) => {
    const x = a.files[k];
    const y = b.files[k];
    let state = "gleich";
    // eigene Dateien im App-Ordner: je Person verschieden, kein Unterschied im Team
    if (k.endsWith(" app-ordner")) state = "persönlich";
    else if (!x) state = "nur B";
    else if (!y) state = "nur A";
    else if (x.etag !== y.etag) state = element(x.etag) !== element(y.etag) ? "anderes Element" : version(x.etag) > version(y.etag) ? "B ist zurück" : "A ist zurück";
    return { file: k, a: x ?? null, b: y ?? null, state };
  });
  const projects = [...new Set([...Object.keys(a.tasks), ...Object.keys(b.tasks)])].sort().map((p) => ({ project: p, a: a.tasks[p] ?? "–", b: b.tasks[p] ?? "–", same: a.tasks[p] === b.tasks[p] }));
  return {
    sameSetup: setupId(a) !== null && setupId(a) === setupId(b),
    sameVersion: a.session.version === b.session.version,
    sameChannel: a.session.kanal === b.session.kanal,
    session: session.map((x) => ({ ...x, scope: shared(x.key) ? "gemeinsam" : "persönlich" })),
    files,
    projects,
    membership: { a: a.membership, b: b.membership },
    unreadPlans: { a: a.unreadPlans, b: b.unreadPlans },
    aborts: { a: a.aborts, b: b.aborts },
    groups: { a: a.groups, b: b.groups },
    buckets: { a: a.buckets, b: b.buckets },
    writes: { a: a.writes, b: b.writes },
  };
}

/** Bericht als Text */
export function report(nameA, nameB, a, b, c) {
  const out = [];
  const say = (s = "") => out.push(s);
  say(`Protokoll-Vergleich  A = ${nameA}  ·  B = ${nameB}`);
  say(`A: ${a.lines} Zeilen ${a.from ?? "?"} … ${a.to ?? "?"}, ${a.starts} Sitzungsstarts   B: ${b.lines} Zeilen ${b.from ?? "?"} … ${b.to ?? "?"}, ${b.starts} Sitzungsstarts`);
  if (!a.starts || !b.starts) say("Hinweis: mindestens ein Protokoll ohne [sitzung]-Zeile (ältere App-Fassung als 0.1.20 oder Protokoll gekürzt).");
  say();
  say(`Gleiche Einrichtung: ${c.sameSetup ? "ja" : "NEIN"}   Gleiche Version: ${c.sameVersion ? "ja" : "NEIN"}   Gleicher Kanal: ${c.sameChannel ? "ja" : "NEIN"}`);
  say();
  say("== Sitzung (letzter Stand; * = verschieden)");
  const w = Math.max(10, ...c.session.map((x) => x.key.length));
  for (const x of c.session) if (x.scope === "gemeinsam") say(`${x.same ? " " : "*"} ${x.key.padEnd(w)}  A ${x.a.padEnd(28)} B ${x.b}`);
  say("   — persönlich (darf verschieden sein):");
  for (const x of c.session) if (x.scope !== "gemeinsam") say(`${x.same ? " " : "·"} ${x.key.padEnd(w)}  A ${x.a.padEnd(28)} B ${x.b}`);
  for (const [n, r] of [["A", a], ["B", b]]) if (r.sessionChanges.length) {
    say(`   Änderungen ${n}:`);
    for (const ch of r.sessionChanges.slice(-15)) say(`     ${ch.at} ${ch.text}`);
  }
  say();
  say("== Geteilte Dateien (zuletzt gesehener ETag: #element.fassung)");
  const diff = c.files.filter((f) => f.state !== "gleich" && f.state !== "persönlich");
  say(`${c.files.length} Dateien, ${c.files.length - diff.length} gleich, ${diff.length} verschieden`);
  for (const f of diff.slice(0, 200)) say(`  ${f.file.padEnd(28)} A ${f.a ? `${f.a.etag} ${f.a.how} ${f.a.at}` : "–"}  B ${f.b ? `${f.b.etag} ${f.b.how} ${f.b.at}` : "–"}  → ${f.state}`);
  say();
  say("== Aufgaben je Projekt (gesamt/offen[,todo n][,lokal n]; * = verschieden)");
  const pd = c.projects.filter((p) => !p.same);
  say(`${c.projects.length} Projekte, ${pd.length} verschieden`);
  for (const p of pd.slice(0, 200)) say(`* ${p.project}  A ${p.a.padEnd(18)} B ${p.b}${a.unreadPlans[p.project] || b.unreadPlans[p.project] ? "  (Plan nicht lesbar bei " + [a.unreadPlans[p.project] ? "A" : "", b.unreadPlans[p.project] ? "B" : ""].filter(Boolean).join("+") + ")" : ""}`);
  say();
  say("== Mitgliedschaft (letzte Zeile)");
  say(`A: ${c.membership.a ?? "–"}`);
  say(`B: ${c.membership.b ?? "–"}`);
  for (const [n, list] of [["A", c.aborts.a], ["B", c.aborts.b]]) {
    say();
    say(`== Abbrüche ${n} (${list.length})`);
    for (const x of list.slice(-30)) say(`  ${x}`);
  }
  for (const [title, key] of [["Gruppenwechsel (offen→erledigt …)", "groups"], ["Doppelte Buckets", "buckets"]]) {
    say();
    say(`== ${title}`);
    for (const [n, list] of [["A", c[key].a], ["B", c[key].b]]) for (const x of list.slice(-20)) say(`  ${n} ${x}`);
  }
  say();
  say(`== Übertragungen: A ${c.writes.a.ok} ok, ${c.writes.a.failed.length} abgelehnt/verzögert   B ${c.writes.b.ok} ok, ${c.writes.b.failed.length} abgelehnt/verzögert`);
  for (const [n, list] of [["A", c.writes.a.failed], ["B", c.writes.b.failed]]) for (const x of list.slice(-20)) say(`  ${n} ${x}`);
  say();
  say(`== Warnungen je Bereich  A ${JSON.stringify(a.warnings)}  B ${JSON.stringify(b.warnings)}`);
  return out.join("\n");
}

function main(argv) {
  const json = argv.includes("--json");
  const paths = argv.filter((x) => !x.startsWith("--"));
  if (paths.length !== 2) {
    console.error("Aufruf: node scripts/log-vergleich.mjs <protokoll-A.zip|app.log|ordner> <protokoll-B…> [--json]");
    process.exit(2);
  }
  const [x, y] = paths.map(readInput);
  const a = parseLog(x.text);
  const b = parseLog(y.text);
  const c = compare(a, b);
  if (json) console.log(JSON.stringify({ a: { name: x.name, info: x.info }, b: { name: y.name, info: y.info }, ...c }, null, 2));
  else console.log(report(`${x.name}${x.info ? ` (${x.info})` : ""}`, `${y.name}${y.info ? ` (${y.info})` : ""}`, a, b, c));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
