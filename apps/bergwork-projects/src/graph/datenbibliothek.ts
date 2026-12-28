// Datenbibliothek „berg:work-Daten“ (#344, Notiz zum Aufbau #341, interne Notiz datenbibliothek-344):
// Der geteilte Zustand (projekt.json, Zuordnungen, Stunden, Hinweise, personen.json …) lag bisher in `.bergwork/`-
// Ordnern mitten in der vom OneDrive-Client synchronisierten Bibliothek. Jetzt gibt es eine eigene Dokumentbibliothek
// auf derselben Site, die niemand synchronisiert. Gleiche Dateien, gleiche Struktur, gleicher `writeDoc`-Weg:
//
//   <Ordner>/.bergwork/<Pfad>   →   berg:work-Daten/ordner/<Item-ID des Ordners>/<Pfad>
//
// Umgesetzt als Schicht über dem Transport (eine Stelle statt jeder Leser und Schreiber einzeln):
// - Lesen: zuerst die Datenbibliothek, fehlt die Datei dort (404), dann `.bergwork/`. Listen (`:/children`, z. B.
//   `zeiten/`) aus beiden Orten, je Name die jüngere Fassung.
// - Schreiben (Phase 1): zuerst die Datenbibliothek, danach `.bergwork/` (Geräte mit alter Fassung lesen weiter dort),
//   je Eintrag zusammengeführt (domain/doc-merge.ts) – was ein altes Gerät inzwischen in `.bergwork/` geändert hat, bleibt.
// - Ausnahme Stunden (`zeiten/`): nur noch in die Datenbibliothek (eigener Rechtekreis, Gäste eines Projektordners sehen
//   sie nicht mehr). Gelesen wird aus beiden Orten.
// - Sperren (`ablauf-anlegen.json`): bleiben in `.bergwork/`, alte und neue Fassungen müssen dieselbe Sperre sehen.
// - Phase 2 („nur noch Datenbibliothek“): `nurNeu` – Schalter NUR_NEU_SCHALTER, noch aus.
// Ohne Datenbibliothek (nicht gefunden, alte Fassung) geht jede Anfrage unverändert durch.

import { CLASH, merge3, sameJson } from "../domain/doc-merge";
import { appLog, kurz } from "../platform/applog";
import { bytesToBase64 } from "./http";
import type { GraphRequest, GraphResponse, GraphTransport } from "./types";

/** Name der Bibliothek in SharePoint (fest; Vergleich ohne Groß-/Kleinschreibung und Satzzeichen) */
export const DATEN_NAME = "berg:work-Daten";
/** Ordner der Zustandsdateien je Projektordner bzw. Hauptablage (Item-ID des Ordners mit `.bergwork`) */
export const DATEN_ORDNER = "ordner";
/** Gerätebericht (#340): `geraete/<Geräte-ID>.json` */
export const DATEN_GERAETE = "geraete";
/**
 * Phase 2 – nur noch die Datenbibliothek, kein Spiegel nach `.bergwork/`. Die Logik steht (graph/datenbibliothek-
 * pflege.ts `phase2Bereit`: alle in 30 Tagen gesehenen Geräte kennen die Bibliothek), eingeschaltet wird sie hier.
 */
export const NUR_NEU_SCHALTER = false;

/** Bibliotheksname vergleichbar machen: „berg:work-Daten“, „bergwork-Daten“, „Bergwork Daten“ gelten gleich */
export const datenNameGleich = (name: string | undefined) => !!name && name.toLowerCase().replace(/[^a-z0-9]/g, "") === "bergworkdaten";

/** Gefundene Datenbibliothek */
export interface DatenOrt {
  driveId: string;
  webUrl?: string;
  /** Site, auf der sie liegt (für „In SharePoint öffnen“) */
  siteUrl?: string;
}

/** Zustand der Suche: unbekannt (noch nicht gesucht), fehlt (Site gelesen, keine Bibliothek), da */
export type DatenStand = { art: "unbekannt" } | { art: "fehlt"; siteUrl?: string; at: number } | ({ art: "da"; at: number } & DatenOrt);

/** Zerlegter `.bergwork`-Pfad */
export interface DatenPfad {
  /** Laufwerk und Ordner mit `.bergwork` */
  drive: string;
  anchor: string;
  /** Pfad unterhalb von `.bergwork` (`projekt.json`, `zeiten/<ID>.json`, `zeiten`) */
  rel: string;
  /** `:/content`, `:/children` … */
  action: string;
  query: string;
  /** dieselbe Datei in `.bergwork/` bzw. in der Datenbibliothek (ohne Aktion und Abfrage) */
  legacy: string;
  data: string;
  /** Stunden: nur noch in der Datenbibliothek */
  zeiten: boolean;
}

const LEGACY = /^\/drives\/([^/?]+)\/items\/([^/:?]+):\/\.bergwork\/([^:?]+?)(:\/[A-Za-z]+)?:?(\?.*)?$/;
/** bleiben in `.bergwork/` (Sperren: alte und neue Fassungen müssen dieselbe sehen) */
const NUR_ALT = new Set(["ablauf-anlegen.json"]);

/** `.bergwork`-Pfad zerlegen und auf die Datenbibliothek abbilden; `null` = kein Zustandspfad */
export function datenPfad(path: string, dataDrive: string): DatenPfad | null {
  const m = LEGACY.exec(path);
  if (!m) return null;
  const [, drive, anchor, relRaw, action = "", query = ""] = m;
  const rel = relRaw!.replace(/\/+$/, "");
  if (!rel || NUR_ALT.has(rel)) return null;
  const legacy = `/drives/${drive}/items/${anchor}:/.bergwork/${rel}`;
  const data = `/drives/${dataDrive}/root:/${DATEN_ORDNER}/${encodeURIComponent(anchor!)}/${rel}`;
  return { drive: drive!, anchor: anchor!, rel, action, query, legacy, data, zeiten: rel === "zeiten" || rel.startsWith("zeiten/") };
}

/** Schlüssel einer Datei (Ordner + Pfad), unabhängig von Aktion und Abfrage */
const keyOf = (p: DatenPfad) => `${p.anchor}/${p.rel.toLowerCase()}`;

const okStatus = (s: number) => s >= 200 && s < 300;
/** in der Datenbibliothek nicht da bzw. dort keine Rechte (eigene Berechtigungen der Bibliothek): `.bergwork/` gilt */
const fehltDort = (s: number) => s === 404 || s === 403;

function textOfBody(req: GraphRequest): string | undefined {
  if (req.bodyText !== undefined) return req.bodyText;
  if (req.bodyBase64 !== undefined) return b64Text(req.bodyBase64);
  if (req.body !== undefined) return JSON.stringify(req.body);
  return undefined;
}

function b64Text(b64: string): string | undefined {
  try {
    const bin = atob(b64);
    const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
    // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
    return new TextDecoder("utf-8").decode(bytes).replace(/^﻿/, "");
  } catch {
    return undefined;
  }
}

function jsonOf(text: string | undefined): Record<string, unknown> | undefined {
  if (text === undefined) return undefined;
  try {
    const v = JSON.parse(text) as unknown;
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

/** Inhalt einer Antwort als JSON (Text, Base64 oder schon zerlegt) */
function jsonOfResponse(res: GraphResponse): Record<string, unknown> | undefined {
  const b = res.body as unknown;
  if (b && typeof b === "object" && !Array.isArray(b)) return b as Record<string, unknown>;
  if (typeof b !== "string") return undefined;
  return jsonOf(b) ?? jsonOf(b64Text(b));
}

/**
 * Eigene Fassung (`local`) auf eine vorhandene (`remote`) legen, Basis = Stand vor der eigenen Änderung: je Eintrag
 * zusammengeführt; echter Widerspruch → die eigene (neuere) Fassung je oberstem Schlüssel
 */
export function zusammen(base: Record<string, unknown> | undefined, local: Record<string, unknown>, remote: Record<string, unknown>): Record<string, unknown> {
  const whole = merge3(base, local, remote);
  if (whole !== CLASH && whole && typeof whole === "object") return whole as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const k of new Set([...Object.keys(remote), ...Object.keys(local)])) {
    const v = merge3(base?.[k], local[k], remote[k]);
    const val = v === CLASH ? local[k] : v;
    if (val !== undefined) out[k] = val;
  }
  return out;
}

/** personen.json aus beiden Orten: je Person und Gerät der zuletzt gesehene Eintrag (alte Geräte schreiben nur `.bergwork/`) */
export function personenZusammen(a: Record<string, unknown>, b: Record<string, unknown>): Record<string, unknown> {
  type Entry = Record<string, unknown> & { devices?: Record<string, { seen?: string }> };
  const pa = (a.people ?? {}) as Record<string, Entry>;
  const pb = (b.people ?? {}) as Record<string, Entry>;
  const people: Record<string, Entry> = {};
  for (const id of new Set([...Object.keys(pa), ...Object.keys(pb)])) {
    const x = pa[id];
    const y = pb[id];
    if (!x || !y) {
      people[id] = (x ?? y)!;
      continue;
    }
    const devices: Record<string, { seen?: string }> = { ...(y.devices ?? {}) };
    for (const [k, d] of Object.entries(x.devices ?? {})) if (!devices[k] || (d.seen ?? "") >= (devices[k]!.seen ?? "")) devices[k] = d;
    people[id] = { ...y, ...x, devices };
  }
  return { ...b, ...a, people };
}

type Item = { id?: string; name?: string; eTag?: string; lastModifiedDateTime?: string; folder?: unknown; parentReference?: { id?: string; driveId?: string } };

/** Liste aus beiden Orten: je Name die jüngere Fassung (alte Geräte schreiben Stunden weiter nach `.bergwork/zeiten`) */
function listen(a: Item[], b: Item[]): Item[] {
  const by = new Map<string, Item>();
  for (const x of [...a, ...b]) {
    const k = (x.name ?? x.id ?? "").toLowerCase();
    const cur = by.get(k);
    if (!cur || (x.lastModifiedDateTime ?? "") > (cur.lastModifiedDateTime ?? "")) by.set(k, x);
  }
  return [...by.values()];
}


export interface Datenbibliothek {
  stand(): DatenStand;
  /** gefunden bzw. nicht (graph/datenbibliothek-pflege.ts `findeDatenbibliothek`) */
  setze(stand: DatenStand): void;
  /** Laufwerk, solange die Bibliothek da ist */
  driveId(): string | undefined;
  /** Phase 2 aktiv: kein Spiegel nach `.bergwork/` */
  nurNeu(): boolean;
  setzeNurNeu(on: boolean): void;
  /** Ordner der Datenbibliothek → Item-ID des Ordners mit `.bergwork` (gelernt aus Antworten und dem Delta der Bibliothek) */
  ankerVon(dirId: string | undefined): string | undefined;
  merkeOrdner(dirId: string, anker: string): void;
  /** Transport mit Umleitung */
  wrap(t: GraphTransport): GraphTransport;
  /** Transport ohne Umleitung (Übernahme, Nachziehen) */
  roh(): GraphTransport | undefined;
}

type Parts = { responses?: { id: string; status: number; body?: unknown; headers?: Record<string, string> }[] };
type Part = { id: string; method: string; url: string; headers?: Record<string, string>; dependsOn?: string[] };

/** Eine Instanz je Abgleich (Tests: mehrere Geräte im selben Prozess) */
export function createDatenbibliothek(): Datenbibliothek {
  let stand: DatenStand = { art: "unbekannt" }; // i18n-ignore (Fachwert)
  let nurNeu = false;
  let inner: GraphTransport | undefined;
  /** Datei-IDs → Datei und Ort (Inhalt nach ID: Datenbibliothek dorthin lenken, Basis fürs Spiegeln merken) */
  const files = new Map<string, { p: DatenPfad; side: "data" | "legacy" }>();
  /** Ordner der Datenbibliothek → Anker */
  const dirs = new Map<string, string>();
  /** zuletzt gelesener Inhalt je Datei (Basis fürs Zusammenführen beim Spiegeln) und woher */
  const basis = new Map<string, Record<string, unknown> | undefined>();
  const seite = new Map<string, "data" | "legacy">();
  const merke = <V>(map: Map<string, V>, k: string, v: V, max = 300) => {
    map.delete(k);
    map.set(k, v);
    if (map.size > max) map.delete(map.keys().next().value!);
  };
  const dataDrive = () => (stand.art === "da" ? stand.driveId : undefined);
  const at = (p: DatenPfad) => `${p.data}${p.action}${p.query}`;

  /** aus einer Antwort lernen: Datei-IDs (Einzelabruf) und Ordner der Datenbibliothek */
  function lerne(p: DatenPfad, res: { status: number; body?: unknown }, side: "data" | "legacy") {
    if (!okStatus(res.status)) return;
    const b = res.body as (Item & { value?: Item[] }) | undefined;
    if (!b || typeof b !== "object") return;
    if (b.id && !b.folder && !Array.isArray(b.value)) merke(files, b.id, { p, side }, 20_000);
    if (side !== "data") return;
    for (const x of [b, ...(Array.isArray(b.value) ? b.value : [])]) {
      if (x.parentReference?.id) dirs.set(x.parentReference.id, p.anchor);
      // Dateien einer Liste (Stunden, Hinweise): Inhalt nach ID ebenfalls aus der Datenbibliothek
      if (x !== b && x.id && x.name && !x.folder && x.parentReference?.driveId !== p.drive) {
        const rel = `${p.rel}/${x.name}`;
        merke(files, x.id, { p: { ...p, rel, action: "", query: "", legacy: `${p.legacy}/${x.name}`, data: `${p.data}/${x.name}` }, side }, 20_000);
      }
    }
  }

  /** Inhalt bzw. Element nach ID: Datei der Datenbibliothek dorthin lenken */
  async function nachId(t: GraphTransport, req: GraphRequest, m: RegExpExecArray, drive: string): Promise<GraphResponse> {
    const info = files.get(m[2]!);
    if (!info) return t.request(req);
    const path = info.side === "data" ? `/drives/${drive}/items/${m[2]}${m[3]}` : req.path;
    const res = await t.request({ ...req, path });
    if (req.method !== "GET" || !/^\/content(\?|$)/.test(m[3]!) || !okStatus(res.status) || info.p.zeiten) return res;
    const key = keyOf(info.p);
    const json = jsonOfResponse(res);
    merke(basis, key, json);
    merke(seite, key, info.side);
    return info.side === "data" ? personenBeide(t, req, info.p, res) : res;
  }

  /** personen.json: alte Geräte schreiben nur `.bergwork/` – beide Orte lesen, je Gerät der jüngste Eintrag */
  async function personenBeide(t: GraphTransport, req: GraphRequest, p: DatenPfad, res: GraphResponse): Promise<GraphResponse> {
    if (p.rel !== "personen.json" || nurNeu) return res;
    // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
    const old = await t.request({ method: "GET", path: `${p.legacy}:/content`, responseType: "text" });
    const a = jsonOfResponse(res);
    const b = okStatus(old.status) ? jsonOfResponse(old) : undefined;
    if (!a || !b) return res;
    const text = JSON.stringify(personenZusammen(a, b));
    const body = req.responseType === "base64" ? bytesToBase64(new TextEncoder().encode(text)) : req.responseType === "text" ? text : JSON.parse(text);
    return { ...res, body };
  }

  async function lesen(t: GraphTransport, req: GraphRequest, p: DatenPfad): Promise<GraphResponse> {
    const key = keyOf(p);
    if (p.action === ":/children") {
      const [a, b] = await Promise.all([t.request({ ...req, path: at(p) }), t.request(req)]);
      lerne(p, a, "data");
      if (fehltDort(a.status)) return b;
      if (!okStatus(a.status)) return a;
      if (b.status === 404) return a;
      if (!okStatus(b.status)) return b;
      return { ...a, body: { ...(a.body as object), value: listen(((a.body as { value?: Item[] })?.value ?? []) as Item[], ((b.body as { value?: Item[] })?.value ?? []) as Item[]) } };
    }
    const res = await t.request({ ...req, path: at(p) });
    lerne(p, res, "data");
    if (!fehltDort(res.status)) {
      merke(seite, key, "data");
      if (p.action === ":/content" && okStatus(res.status)) {
        merke(basis, key, jsonOfResponse(res));
        return personenBeide(t, req, p, res);
      }
      return res;
    }
    const old = await t.request(req);
    lerne(p, old, "legacy");
    if (old.status !== 404) {
      merke(seite, key, "legacy");
      if (p.action === ":/content" && okStatus(old.status)) merke(basis, key, jsonOfResponse(old));
    }
    return old;
  }

  /**
   * Fassung `text` an `path` (Datei, ohne Aktion) ablegen und mit einer vorhandenen zusammenführen (Basis `base`);
   * Nicht-JSON (.eml) wird nur angelegt bzw. ersetzt. Von Hand unlesbar gemacht: nie überschreiben.
   */
  async function ablegen(t: GraphTransport, path: string, req: GraphRequest, text: string, base: Record<string, unknown> | undefined): Promise<boolean> {
    const local = jsonOf(text);
    const contentType = req.contentType;
    // Nicht-JSON (.eml): Originalkörper (Bytes), nie über Text
    const raw: Pick<GraphRequest, "body" | "bodyText" | "bodyBase64"> = local ? { bodyText: text } : { ...(req.body !== undefined ? { body: req.body } : {}), ...(req.bodyText !== undefined ? { bodyText: req.bodyText } : {}), ...(req.bodyBase64 !== undefined ? { bodyBase64: req.bodyBase64 } : {}) };
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const meta = await t.request<Item>({ method: "GET", path: `${path}?$select=id,eTag` });
      if (meta.status === 404) {
        const put = await t.request({ method: "PUT", path: `${path}:/content?@microsoft.graph.conflictBehavior=fail`, ...raw, contentType: contentType ?? "application/json" });
        if (put.status === 409 || put.status === 412) continue;
        return okStatus(put.status);
      }
      if (!okStatus(meta.status)) return false;
      let next: Pick<GraphRequest, "body" | "bodyText" | "bodyBase64"> = raw;
      if (local) {
        // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
        const cur = await t.request<string>({ method: "GET", path: `${path}:/content`, responseType: "text" });
        if (cur.status === 404) continue;
        const remote = okStatus(cur.status) ? jsonOfResponse(cur) : undefined;
        // Gegenstück von Hand unlesbar gemacht: nicht überschreiben (wie writeDoc)
        if (!remote) return false;
        const merged = zusammen(base, local, remote);
        if (sameJson(merged, remote)) return true;
        next = { bodyText: JSON.stringify(merged, null, 2) };
      }
      const put = await t.request({ method: "PUT", path: `${path}:/content`, ...next, contentType: contentType ?? "application/json", headers: meta.body?.eTag ? { "if-match": meta.body.eTag } : undefined });
      if (put.status === 412 || put.status === 409) continue;
      return okStatus(put.status);
    }
    return false;
  }

  async function schreiben(t: GraphTransport, req: GraphRequest, p: DatenPfad): Promise<GraphResponse> {
    const key = keyOf(p);
    const text = textOfBody(req);
    const base = basis.get(key);
    const legacyFirst = seite.get(key) === "legacy";
    seite.delete(key);
    basis.delete(key);
    let res: GraphResponse;
    if (legacyFirst) {
      // zuletzt aus `.bergwork/` gelesen (noch nicht in der Datenbibliothek): dort neu anlegen; legte sie inzwischen
      // jemand an, liest der Aufrufer neu (412 wie bei jeder gleichzeitigen Änderung)
      const headers = Object.fromEntries(Object.entries(req.headers ?? {}).filter(([k]) => k.toLowerCase() !== "if-match"));
      res = await t.request({ ...req, path: `${p.data}:/content?@microsoft.graph.conflictBehavior=fail`, headers });
      if (res.status === 409) return { ...res, status: 412 };
    } else res = await t.request({ ...req, path: at(p) });
    // keine Rechte an der Datenbibliothek: wie bisher in `.bergwork/` (nichts geht verloren)
    if (res.status === 403) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("warn", "datei", `Datenbibliothek: ${p.rel.split("/")[0]} ${kurz(p.anchor)} – keine Schreibrechte (403), in .bergwork geschrieben`);
      return t.request(req);
    }
    lerne(p, res, "data");
    if (!okStatus(res.status) || p.zeiten || nurNeu || text === undefined) return res;
    // Spiegel für Geräte mit alter Fassung (Phase 1): auf die gelesene `.bergwork`-Fassung (If-Match des Aufrufers),
    // sonst je Eintrag zusammengeführt
    const direct = legacyFirst ? okStatus((await t.request(req)).status) : false;
    const done = direct || (await ablegen(t, p.legacy, req, text, base));
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!done) appLog("warn", "datei", `Datenbibliothek: ${p.rel.split("/")[0]} ${kurz(p.anchor)} geschrieben, Spiegel in .bergwork nicht – ältere Fassungen sehen es beim nächsten Schreiben`);
    return res;
  }

  async function loeschen(t: GraphTransport, req: GraphRequest, p: DatenPfad): Promise<GraphResponse> {
    const a = await t.request({ ...req, path: at(p) });
    if (nurNeu) return a;
    // `.bergwork/` mit (auch die alte eigene Stundendatei, wenn „Stunden im Projekt“ ausgeschaltet wird)
    const b = await t.request({ ...req, headers: undefined });
    return a.status === 404 ? b : a;
  }

  async function batch(t: GraphTransport, req: GraphRequest, drive: string): Promise<GraphResponse> {
    const body = req.body as { requests?: Part[] } | undefined;
    const parts = body?.requests ?? [];
    const mapped = parts.map((r) => (r.method === "GET" ? datenPfad(r.url, drive) : null));
    const route = (url: string) => {
      const m = /^\/drives\/([^/]+)\/items\/([^/:?]+)(.*)$/.exec(url);
      const info = m && files.get(m[2]!);
      return info?.side === "data" && m![1] !== drive ? `/drives/${drive}/items/${m![2]}${m![3]}` : url;
    };
    if (!mapped.some(Boolean)) return t.request({ ...req, body: { ...body, requests: parts.map((r) => ({ ...r, url: route(r.url) })) } });
    // erst die Datenbibliothek, dann (was dort fehlt, und Listen) `.bergwork/` – je als eigenes Paket
    const first = await t.request<Parts>({ ...req, body: { ...body, requests: parts.map((r, i) => ({ ...r, url: mapped[i] ? at(mapped[i]!) : route(r.url) })) } });
    if (first.status !== 200 || !first.body?.responses) return first;
    const responses = first.body.responses.map((r) => ({ ...r }));
    const byId = new Map(responses.map((r) => [r.id, r]));
    const again: Part[] = [];
    parts.forEach((r, i) => {
      const p = mapped[i];
      const got = byId.get(r.id);
      if (!p || !got) return;
      lerne(p, got, "data");
      if (fehltDort(got.status) || (p.action === ":/children" && okStatus(got.status))) again.push({ id: r.id, method: "GET", url: r.url, ...(r.headers ? { headers: r.headers } : {}) });
      else if (got.status !== 404) merke(seite, keyOf(p), "data");
    });
    if (!again.length) return { ...first, body: { ...first.body, responses } };
    const second = await t.request<Parts>({ ...req, body: { requests: again } });
    if (second.status !== 200 || !second.body?.responses) {
      // zweites Paket gedrosselt bzw. gestört: die fehlenden Teile mit dessen Status (Listen bleiben bei der Datenbibliothek)
      for (const a of again) {
        const cur = byId.get(a.id)!;
        if (fehltDort(cur.status)) Object.assign(cur, { status: second.status || 503, body: second.body, headers: second.headers });
      }
      return { ...first, body: { ...first.body, responses } };
    }
    for (const r of second.body.responses) {
      const cur = byId.get(r.id);
      const p = mapped[parts.findIndex((x) => x.id === r.id)];
      if (!cur || !p) continue;
      if (p.action === ":/children" && okStatus(cur.status)) {
        if (okStatus(r.status)) cur.body = { ...(cur.body as object), value: listen(((cur.body as { value?: Item[] })?.value ?? []) as Item[], ((r.body as { value?: Item[] })?.value ?? []) as Item[]) };
        else if (r.status !== 404) Object.assign(cur, r);
        continue;
      }
      lerne(p, r, "legacy");
      if (r.status !== 404) merke(seite, keyOf(p), "legacy");
      Object.assign(cur, r);
    }
    return { ...first, body: { ...first.body, responses } };
  }

  return {
    stand: () => stand,
    setze(s) {
      if (s.art !== "da" || stand.art !== "da" || s.driveId !== stand.driveId) {
        files.clear();
        dirs.clear();
        basis.clear();
        seite.clear();
      }
      stand = s;
    },
    driveId: dataDrive,
    nurNeu: () => nurNeu,
    setzeNurNeu(on) {
      nurNeu = on;
    },
    ankerVon: (dirId) => (dirId ? dirs.get(dirId) : undefined),
    merkeOrdner(dirId, anker) {
      dirs.set(dirId, anker);
    },
    roh: () => inner,
    wrap(t) {
      inner = t;
      return {
        ...t,
        request: async <T>(req: GraphRequest): Promise<GraphResponse<T>> => {
          const drive = dataDrive();
          if (!drive) return t.request<T>(req);
          if (req.path === "/$batch" && req.method === "POST") return (await batch(t, req, drive)) as GraphResponse<T>;
          const p = datenPfad(req.path, drive);
          if (!p) {
            const m = /^\/drives\/([^/]+)\/items\/([^/:?]+)(.*)$/.exec(req.path);
            return (m && m[1] !== drive ? await nachId(t, req, m, drive) : await t.request(req)) as GraphResponse<T>;
          }
          if (req.method === "GET") return (await lesen(t, req, p)) as GraphResponse<T>;
          if (req.method === "PUT" && p.action === ":/content") return (await schreiben(t, req, p)) as GraphResponse<T>;
          if (req.method === "DELETE") return (await loeschen(t, req, p)) as GraphResponse<T>;
          // Upload-Sitzungen u. a.: nur die Datenbibliothek
          return t.request<T>({ ...req, path: at(p) });
        },
      } as GraphTransport;
    },
  };
}
