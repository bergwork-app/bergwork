// Datenbibliothek „berg:work-Daten“ (#344): finden, Hinweis für Verwalter, einmalige Übernahme aus `.bergwork/`,
// Nachziehen von Änderungen alter Fassungen, Prüfung für Phase 2. Nachgeladen (nicht im Startpfad); die Umleitung
// selbst steht in graph/datenbibliothek.ts.

import { appLog, kurz, logInfo } from "../platform/applog";
import { DATEN_NAME, DATEN_ORDNER, datenNameGleich, personenZusammen, type Datenbibliothek, type DatenStand } from "./datenbibliothek";
import type { GraphTransport, KeyValueStore } from "./types";

type Item = { id: string; name: string; eTag?: string; lastModifiedDateTime?: string; folder?: unknown; file?: unknown; parentReference?: { id?: string; driveId?: string }; lastModifiedBy?: { user?: { id?: string } } };
const ok = (s: number) => s >= 200 && s < 300;

/** Bibliotheksadresse → Site (`https://host/sites/<Name>`); persönliches OneDrive hat keine */
export function siteOf(webUrl: string | undefined): { host: string; path: string } | null {
  if (!webUrl) return null;
  try {
    const u = new URL(webUrl);
    const segs = decodeURIComponent(u.pathname).split("/").filter(Boolean);
    if ((segs[0] !== "sites" && segs[0] !== "teams") || !segs[1]) return null;
    return { host: u.host, path: `/${segs[0]}/${segs[1]}` };
  } catch {
    return null;
  }
}

type Fund = DatenStand & { siteId?: string };

/**
 * Bibliothek auf einer Site suchen: erst `/sites/{id}/drives`, sonst über die Listen der Site (eine versteckte
 * Bibliothek steht womöglich nicht unter `drives`) und deren Laufwerk (`/lists/{id}/drive`)
 */
async function aufSite(t: GraphTransport, site: { id: string; webUrl?: string }, now: number): Promise<Fund | null> {
  const list = await t.request<{ value?: { id: string; name?: string; webUrl?: string }[] }>({ method: "GET", path: `/sites/${site.id}/drives?$select=id,name,webUrl` });
  if (!ok(list.status)) return null;
  const hit = (list.body.value ?? []).find((x) => datenNameGleich(x.name));
  if (hit) return { art: "da", driveId: hit.id, webUrl: hit.webUrl, siteUrl: site.webUrl, at: now, siteId: site.id };
  const lists = await t.request<{ value?: { id: string; displayName?: string; name?: string }[] }>({ method: "GET", path: `/sites/${site.id}/lists?$select=id,displayName,name&$top=999` });
  const l = ok(lists.status) ? (lists.body.value ?? []).find((x) => datenNameGleich(x.displayName) || datenNameGleich(x.name)) : undefined;
  if (l) {
    const d = await t.request<{ id: string; webUrl?: string }>({ method: "GET", path: `/sites/${site.id}/lists/${l.id}/drive?$select=id,webUrl` });
    if (ok(d.status)) return { art: "da", driveId: d.body.id, webUrl: d.body.webUrl, siteUrl: site.webUrl, at: now, siteId: site.id };
  }
  return { art: "fehlt", siteUrl: site.webUrl, at: now, siteId: site.id }; // i18n-ignore (Fachwert)
}

/**
 * Datenbibliothek auf der Site der Hauptablage suchen (Sites.Read.All). `drives`: Laufwerke in Reihenfolge (Ort der
 * Einrichtung, dann Projektablage). Nicht lesbar = „unbekannt“.
 */
export async function findeDatenbibliothek(t: GraphTransport, drives: string[], now: number): Promise<Fund> {
  let fehlt: Fund | undefined;
  for (const driveId of [...new Set(drives.filter(Boolean))]) {
    const d = await t.request<{ id: string; webUrl?: string }>({ method: "GET", path: `/drives/${driveId}?$select=id,webUrl` });
    const site = ok(d.status) ? siteOf(d.body.webUrl) : null;
    if (!site) continue;
    const s = await t.request<{ id: string; webUrl?: string }>({ method: "GET", path: `/sites/${site.host}:${site.path}?$select=id,webUrl` });
    if (!ok(s.status)) continue;
    const f = await aufSite(t, s.body, now);
    if (f?.art === "da") return f;
    if (f) fehlt ??= f;
  }
  return fehlt ?? { art: "unbekannt" }; // i18n-ignore (Fachwert)
}

/**
 * Datenbibliothek anlegen (#344): `POST /sites/{id}/lists`, Vorlage documentLibrary, versteckt (`list.hidden`: nicht in
 * Navigation und Websiteinhalten – niemand synchronisiert sie versehentlich). Braucht Sites.Manage.All; delegiert nur,
 * was die Person auf der Site selbst darf (403 = keine Rechte dort: nichts anlegen, warten). Wettlauf zweier Geräte:
 * 409 → die vorhandene nehmen. Liefert den neuen Stand bzw. `null` (nicht angelegt).
 */
export async function legeDatenbibliothekAn(t: GraphTransport, siteId: string, scopes: string[], now = Date.now()): Promise<Fund | null> {
  if (!scopes.some((s) => s.toLowerCase().replace(/^https:\/\/graph\.microsoft\.com\//, "") === "sites.manage.all")) return null;
  const res = await t.request<{ id?: string }>({ method: "POST", path: `/sites/${siteId}/lists`, body: { displayName: DATEN_NAME, list: { template: "documentLibrary", hidden: true } } });
  // i18n-ignore (Protokoll, nicht für Nutzer)
  logInfo("einrichtung", `Datenbibliothek anlegen: HTTP ${res.status}${res.status === 409 ? " (gibt es schon – vorhandene genommen)" : res.status === 403 ? " (keine Rechte auf der Site – wartet auf den Verwalter)" : ""}`);
  if (!ok(res.status) && res.status !== 409) return null;
  const site = await t.request<{ id: string; webUrl?: string }>({ method: "GET", path: `/sites/${siteId}?$select=id,webUrl` });
  if (ok(res.status) && res.body.id) {
    const d = await t.request<{ id: string; webUrl?: string }>({ method: "GET", path: `/sites/${siteId}/lists/${res.body.id}/drive?$select=id,webUrl` });
    if (ok(d.status)) return { art: "da", driveId: d.body.id, webUrl: d.body.webUrl, siteUrl: ok(site.status) ? site.body.webUrl : undefined, at: now, siteId };
  }
  const f = ok(site.status) ? await aufSite(t, site.body, now) : null;
  return f?.art === "da" ? f : null;
}

/** Websiteinhalte der Site („Neu › Dokumentbibliothek“) */
export const websiteinhalte = (siteUrl: string) => `${siteUrl.replace(/\/+$/, "")}/_layouts/15/viewlsts.aspx`;

// ---------------------------------------------------------------- Einmal-Übernahme

const UEBERNOMMEN = "daten.uebernommen";
/** JSON-Dateien unter `.bergwork`, die übernommen werden (Unterordner mit Je-Person-Dateien, Mail-Index) */
const UNTER = ["zeiten", "hinweise", "klingel", "verbunden", "mails"]; // i18n-ignore (Ordnernamen)
const NICHT = new Set(["ablauf-anlegen.json"]);

/**
 * Fehlende Dateien einmalig aus `.bergwork/` in die Datenbibliothek übernehmen (je Ordner mit `.bergwork`). Idempotent:
 * angelegt wird nur, was fehlt (`conflictBehavior=fail`), fertige Ordner merkt sich das Gerät; geteilte .eml bleiben
 * in `.bergwork/mails` (Lesen greift dort zurück). Höchstens `limit` Ordner je Lauf.
 */
export async function uebernehmen(t: GraphTransport, dataDrive: string, anchors: { driveId: string; itemId: string }[], kv: KeyValueStore, limit = 25): Promise<{ ordner: number; kopiert: number; vorhanden: number; offen: number }> {
  const done = new Set((await kv.get<string[]>(`${UEBERNOMMEN}:${dataDrive}`)) ?? []);
  const todo = anchors.filter((a) => !done.has(a.itemId));
  let kopiert = 0;
  let vorhanden = 0;
  let ordner = 0;
  for (const a of todo.slice(0, limit)) {
    const base = `/drives/${a.driveId}/items/${a.itemId}:/.bergwork`;
    const top = await t.request<{ value?: Item[] }>({ method: "GET", path: `${base}:/children?$top=999&$select=id,name,file,folder` });
    if (top.status === 404) {
      done.add(a.itemId);
      ordner += 1;
      continue;
    }
    if (!ok(top.status)) continue;
    const files: string[] = [];
    for (const x of top.body.value ?? []) {
      if (x.file && /\.json$/i.test(x.name) && !NICHT.has(x.name)) files.push(x.name);
      if (x.folder && UNTER.includes(x.name)) {
        const sub = await t.request<{ value?: Item[] }>({ method: "GET", path: `${base}/${x.name}:/children?$top=999&$select=id,name,file` });
        for (const y of ok(sub.status) ? (sub.body.value ?? []) : []) if (y.file && /\.json$/i.test(y.name)) files.push(`${x.name}/${y.name}`);
      }
    }
    let fehler = false;
    for (const rel of files) {
      const target = `/drives/${dataDrive}/root:/${DATEN_ORDNER}/${encodeURIComponent(a.itemId)}/${rel}`;
      const there = await t.request({ method: "GET", path: `${target}?$select=id` });
      if (ok(there.status)) {
        vorhanden += 1;
        continue;
      }
      // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
      const src = await t.request<string>({ method: "GET", path: `${base}/${rel}:/content`, responseType: "text" });
      if (!ok(src.status) || typeof src.body !== "string") {
        fehler = true;
        continue;
      }
      const put = await t.request({ method: "PUT", path: `${target}:/content?@microsoft.graph.conflictBehavior=fail`, bodyText: src.body, contentType: "application/json" });
      if (ok(put.status)) kopiert += 1;
      else if (put.status === 409) vorhanden += 1;
      else fehler = true;
    }
    if (!fehler) {
      done.add(a.itemId);
      ordner += 1;
    }
  }
  await kv.set(`${UEBERNOMMEN}:${dataDrive}`, [...done]);
  const offen = anchors.filter((a) => !done.has(a.itemId)).length;
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (ordner || kopiert || offen) logInfo("datei", `Datenbibliothek: Übernahme aus .bergwork – ${ordner} Ordner fertig, ${kopiert} Dateien übernommen, ${vorhanden} schon vorhanden, ${offen} Ordner offen`);
  return { ordner, kopiert, vorhanden, offen };
}

// ---------------------------------------------------------------- Nachziehen (alte Fassungen schreiben nur `.bergwork/`)

/** `.bergwork`-Ordner → Ordner mit `.bergwork` und Pfad darunter */
const wege = new Map<string, { anchor: string; rel: string } | null>();

async function wegVon(t: GraphTransport, driveId: string, dirId: string): Promise<{ anchor: string; rel: string } | null> {
  if (wege.has(dirId)) return wege.get(dirId)!;
  const chain: string[] = [];
  let cur = dirId;
  for (let i = 0; i < 3; i += 1) {
    const res = await t.request<Item>({ method: "GET", path: `/drives/${driveId}/items/${cur}?$select=id,name,parentReference` });
    if (!ok(res.status)) return null;
    if (res.body.name === ".bergwork" && res.body.parentReference?.id) {
      const out = { anchor: res.body.parentReference.id, rel: chain.reverse().join("/") };
      wege.set(dirId, out);
      return out;
    }
    chain.push(res.body.name);
    if (!res.body.parentReference?.id) break;
    cur = res.body.parentReference.id;
  }
  wege.set(dirId, null);
  return null;
}

/**
 * Änderungen an `.bergwork`-Dateien aus dem Delta der Projektablage, solange Geräte mit alter Fassung aktiv sind: Ist
 * die Fassung in `.bergwork/` jünger und anders als die in der Datenbibliothek, kommt sie dorthin (sonst sähen neue
 * Fassungen die Änderung des alten Geräts nicht). Stunden nicht (die liest die neue Fassung aus beiden Orten).
 * Liefert die betroffenen Ordner (gezielt nachlesen). Höchstens 20 je Durchgang.
 */
export async function nachziehen(t: GraphTransport, dataDrive: string, driveId: string, items: Item[]): Promise<string[]> {
  const out = new Set<string>();
  let gezogen = 0;
  for (const x of items.slice(0, 20)) {
    if (!x.parentReference?.id || !/\.json$/i.test(x.name)) continue;
    const weg = await wegVon(t, driveId, x.parentReference.id);
    if (!weg || weg.rel.startsWith("zeiten") || NICHT.has(x.name)) continue;
    const rel = weg.rel ? `${weg.rel}/${x.name}` : x.name;
    const target = `/drives/${dataDrive}/root:/${DATEN_ORDNER}/${encodeURIComponent(weg.anchor)}/${rel}`;
    const there = await t.request<Item>({ method: "GET", path: `${target}?$select=id,eTag,lastModifiedDateTime` });
    if (ok(there.status) && (there.body.lastModifiedDateTime ?? "") >= (x.lastModifiedDateTime ?? "")) continue;
    // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
    const src = await t.request<string>({ method: "GET", path: `/drives/${driveId}/items/${x.id}/content`, responseType: "text" });
    if (!ok(src.status) || typeof src.body !== "string") continue;
    if (ok(there.status)) {
      // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
      const cur = await t.request<string>({ method: "GET", path: `${target}:/content`, responseType: "text" });
      if (ok(cur.status) && typeof cur.body === "string" && sameText(cur.body, src.body)) continue;
    }
    const put = await t.request({ method: "PUT", path: `${target}:/content${ok(there.status) ? "" : "?@microsoft.graph.conflictBehavior=fail"}`, bodyText: src.body, contentType: "application/json", headers: ok(there.status) && there.body.eTag ? { "if-match": there.body.eTag } : undefined });
    if (ok(put.status)) {
      gezogen += 1;
      out.add(weg.anchor);
    }
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (gezogen) logInfo("datei", `Datenbibliothek: ${gezogen} Änderungen älterer Fassungen aus .bergwork nachgezogen (${[...out].map((a) => kurz(a)).join(", ")})`);
  return [...out];
}

function sameText(a: string, b: string): boolean {
  try {
    return JSON.stringify(JSON.parse(a)) === JSON.stringify(JSON.parse(b));
  } catch {
    return a === b;
  }
}

// ---------------------------------------------------------------- Phase 2 vorbereiten

/** so lange gilt ein Gerät als aktiv */
export const AKTIV_MS = 30 * 86_400_000;

/**
 * Kennen alle aktiven Geräte (in 30 Tagen gesehen) die Datenbibliothek? Aus personen.json beider Orte (alte Geräte
 * schreiben nur `.bergwork/`). `alte` = aktive Geräte ohne Kennzeichen (dann wird nachgezogen).
 */
export function phase2Stand(doc: Record<string, unknown> | undefined, now: number): { bereit: boolean; alte: number; aktiv: number } {
  const people = (doc?.people ?? {}) as Record<string, { devices?: Record<string, { seen?: string; daten?: unknown }> }>;
  let alte = 0;
  let aktiv = 0;
  for (const p of Object.values(people))
    for (const d of Object.values(p.devices ?? {})) {
      if (!d.seen || now - Date.parse(d.seen) > AKTIV_MS) continue;
      aktiv += 1;
      if (!d.daten) alte += 1;
    }
  return { bereit: aktiv > 0 && alte === 0, alte, aktiv };
}

/** personen.json aus beiden Orten lesen (roh, ohne Umleitung) und Phase 2 prüfen */
export async function pruefePhase2(t: GraphTransport, dataDrive: string, anchor: string, now: number): Promise<{ bereit: boolean; alte: number; aktiv: number } | null> {
  const [driveId, itemId] = anchor.split("/");
  if (!driveId || !itemId) return null;
  const read = async (path: string) => {
    // kodierung-ok: eigene JSON-Datei der App in der Datenbibliothek (immer UTF-8)
    const r = await t.request<string>({ method: "GET", path, responseType: "text" });
    if (!ok(r.status) || typeof r.body !== "string") return undefined;
    try {
      return JSON.parse(r.body) as Record<string, unknown>;
    } catch {
      return undefined;
    }
  };
  const a = await read(`/drives/${dataDrive}/root:/${DATEN_ORDNER}/${encodeURIComponent(itemId)}/personen.json:/content`);
  const b = await read(`/drives/${driveId}/items/${itemId}:/.bergwork/personen.json:/content`);
  if (!a && !b) return null;
  return phase2Stand(a && b ? personenZusammen(a, b) : (a ?? b), now);
}

/** Ein Pflege-Durchgang nach dem Abgleich (graph/sync.ts): Phase 2 prüfen, Übernahme fortsetzen */
export async function pflege(daten: Datenbibliothek, h: { kv: KeyValueStore; now: number; anchor?: string; ordner: { driveId: string; itemId: string }[]; schalter: boolean }): Promise<{ alte: number | null; offen: number }> {
  const t = daten.roh();
  const drive = daten.driveId();
  if (!t || !drive) return { alte: null, offen: 0 };
  let alte: number | null = null;
  let offen = 0;
  try {
    const anchors = h.anchor ? [{ driveId: h.anchor.split("/")[0]!, itemId: h.anchor.split("/")[1]! }, ...h.ordner] : h.ordner;
    offen = (await uebernehmen(t, drive, anchors, h.kv)).offen;
    const p2 = h.anchor ? await pruefePhase2(t, drive, h.anchor, h.now) : null;
    if (p2) {
      alte = p2.alte;
      const an = h.schalter && p2.bereit;
      if (an !== daten.nurNeu()) {
        daten.setzeNurNeu(an);
        // i18n-ignore (Protokoll, nicht für Nutzer)
        logInfo("datei", `Datenbibliothek: ${an ? "nur noch Datenbibliothek (Phase 2)" : "Spiegel nach .bergwork wieder an (Phase 1)"}`);
      }
      // i18n-ignore (Protokoll, nicht für Nutzer)
      logInfo("datei", `Datenbibliothek: ${p2.aktiv} aktive Geräte, ${p2.alte} ohne Datenbibliothek – Phase 2 ${p2.bereit ? "bereit" : "nicht bereit"}${h.schalter ? "" : " (Schalter aus)"}`);
    }
  } catch (error) {
    // i18n-ignore (Protokoll, nicht für Nutzer)
    appLog("warn", "datei", `Datenbibliothek: Pflege abgebrochen – ${String((error as Error)?.message ?? error).split("\n")[0]}`);
  }
  return { alte, offen };
}
