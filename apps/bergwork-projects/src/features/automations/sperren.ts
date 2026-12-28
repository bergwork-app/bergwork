// Sperrdateien „welches meiner Geräte führt aus“ im eigenen OneDrive-App-Ordner (`approot:/automationen/sperren`, B1):
// je Zeitplan-Termin, geteiltem Ereignis und Explorer-Datei eine. Bis 0.1.81 räumte sie niemand weg (#354 Fehler 5), der
// App-Ordner jeder freigebenden Person wuchs ohne Ende. Hier: abgelaufene Sperren gedrosselt löschen.
//
// Wann ist eine Sperre abgelaufen (kein Gerät fragt sie je wieder an)?
// - Zeitplan `<id>[.<projekt>]-<termin>.json`: Geräte holen nur den jüngsten fälligen Termin nach. Gibt es für dieselbe
//   Automation (und dasselbe Projekt) eine jüngere Sperre und ist der Termin älter als `SLOT_KEEP_MS`, fragt niemand
//   mehr nach ihm. Die jüngste bleibt immer.
// - Ereignis `ereignis-<hash>.json` und Datei `datei-<hash>.json`: älter als `EVENT_KEEP_MS`. Das Nachholen der geteilten
//   Ereignisse reicht höchstens `SCAN_MAX_MS` zurück (engine.ts `scanShared`), also weniger weit.
// - Aufräum-Sperre `aufraeumen-<stunde>.json` (nur ein Gerät räumt je Stunde): nach `SLOT_KEEP_MS`.
// - Unbekannte Namen bleiben.
//
// Ohne Anfragesturm: höchstens `MAX_PAGES` Seiten lesen, höchstens `MAX_DELETES` löschen, in `$batch` zu je 20 (Graph
// zählt jeden Teil einzeln) mit Pause dazwischen; bei Drosselung (429/503) sofort aufhören, das nächste Mal weiter.
// Zwei Geräte: Löschen nur mit `If-Match` (eTag aus der Liste) – eine inzwischen neu geschriebene Sperre gleichen Namens
// bleibt; 404 (das andere Gerät war schneller) zählt als erledigt.

import type { GraphResponse, GraphTransport } from "../../graph/types";

export const OWN_LOCKS = "/me/drive/special/approot:/automationen/sperren";
const DAY = 86_400_000;
export const SLOT_KEEP_MS = 14 * DAY;
export const EVENT_KEEP_MS = 90 * DAY;
/** so weit holt `scanShared` höchstens nach (kleiner als `EVENT_KEEP_MS`: jede nachgeholte Sperre steht noch) */
export const SCAN_MAX_MS = 60 * DAY;
export const MAX_PAGES = 10;
export const MAX_DELETES = 400;
export const BATCH = 20;
export const PAUSE_MS = 3_000;

export interface LockItem {
  id: string;
  name: string;
  createdDateTime?: string;
  lastModifiedDateTime?: string;
  eTag?: string;
}

const SLOT = /^(.+)-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z\.json$/;

/** Zeitplan-Sperre: Automation (samt Projekt) und Termin aus dem Namen (`takeLock` in engine.ts) */
export function slotOf(name: string): { key: string; at: number } | null {
  const m = SLOT.exec(name);
  if (!m) return null;
  const at = Date.parse(`${m[2]}T${m[3]}:${m[4]}:${m[5]}.${m[6]}Z`);
  return Number.isFinite(at) ? { key: m[1]!, at } : null;
}

const ageOf = (it: LockItem, now: number) => {
  const at = Date.parse(it.createdDateTime ?? it.lastModifiedDateTime ?? "");
  return Number.isFinite(at) ? now - at : 0;
};

/** Abgelaufene Sperren (älteste zuerst); alles andere bleibt */
export function expiredLocks(items: LockItem[], now: Date): LockItem[] {
  const t = now.getTime();
  const newest = new Map<string, number>();
  for (const it of items) {
    const slot = slotOf(it.name);
    if (slot && !it.name.startsWith("aufraeumen-")) newest.set(slot.key, Math.max(newest.get(slot.key) ?? 0, slot.at));
  }
  const out: { it: LockItem; at: number }[] = [];
  for (const it of items) {
    if (/^(ereignis|datei)-[a-z0-9]+\.json$/.test(it.name)) {
      if (ageOf(it, t) > EVENT_KEEP_MS) out.push({ it, at: t - ageOf(it, t) });
      continue;
    }
    const slot = slotOf(it.name);
    if (!slot) continue;
    if (it.name.startsWith("aufraeumen-")) {
      if (t - slot.at > SLOT_KEEP_MS) out.push({ it, at: slot.at });
      continue;
    }
    if (t - slot.at > SLOT_KEEP_MS && slot.at < (newest.get(slot.key) ?? 0)) out.push({ it, at: slot.at });
  }
  return out.sort((a, b) => a.at - b.at).map((x) => x.it);
}

export interface SweepResult {
  listed: number;
  deleted: number;
  /** gedrosselt bzw. gestört: abgebrochen */
  stopped: boolean;
  /** es bleibt Abgelaufenes (Grenze erreicht): bald wieder */
  more: boolean;
}

export interface SweepOptions {
  pause?: (ms: number) => Promise<void>;
  maxPages?: number;
  maxDeletes?: number;
}

const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const busy = (status: number) => status === 429 || status === 503 || status === 0 || status >= 500;

/** Abgelaufene Sperren im eigenen App-Ordner löschen (gedrosselt, siehe oben) */
export async function sweepLocks(t: GraphTransport, now: Date, options: SweepOptions = {}): Promise<SweepResult> {
  const pause = options.pause ?? wait;
  const maxPages = options.maxPages ?? MAX_PAGES;
  const maxDeletes = options.maxDeletes ?? MAX_DELETES;
  const items: LockItem[] = [];
  let next: string | undefined = `${OWN_LOCKS}:/children?$select=id,name,createdDateTime,lastModifiedDateTime,eTag&$top=999`;
  let pages = 0;
  while (next && pages < maxPages) {
    const res: GraphResponse<{ value?: LockItem[]; "@odata.nextLink"?: string }> = await t.request({ method: "GET", path: next });
    pages += 1;
    // noch keine Sperre angelegt
    if (res.status === 404) return { listed: 0, deleted: 0, stopped: false, more: false };
    if (res.status < 200 || res.status >= 300) return { listed: items.length, deleted: 0, stopped: true, more: true };
    items.push(...(res.body?.value ?? []));
    next = res.body?.["@odata.nextLink"];
  }
  const expired = expiredLocks(items, now);
  const todo = expired.slice(0, maxDeletes);
  let deleted = 0;
  for (let i = 0; i < todo.length; i += BATCH) {
    if (i > 0) await pause(PAUSE_MS);
    const part = todo.slice(i, i + BATCH);
    const requests = part.map((it, n) => ({ id: String(n), method: "DELETE", url: `/me/drive/items/${encodeURIComponent(it.id)}`, ...(it.eTag ? { headers: { "If-Match": it.eTag } } : {}) }));
    // außenwirkung: niemand (nur der eigene App-Ordner, abgelaufene Sperren) – Aufräumen im Hintergrund, keine Post an andere
    const res = await t.request<{ responses?: { id: string; status: number }[] }>({ method: "POST", path: "/$batch", body: { requests } });
    if (busy(res.status) || res.status >= 400) return { listed: items.length, deleted, stopped: true, more: true };
    let throttled = false;
    for (const r of res.body?.responses ?? []) {
      // 404: ein anderes eigenes Gerät war schneller; 412: inzwischen neu geschrieben – bleibt
      if ((r.status >= 200 && r.status < 300) || r.status === 404) deleted += 1;
      else if (busy(r.status)) throttled = true;
    }
    if (throttled) return { listed: items.length, deleted, stopped: true, more: true };
  }
  return { listed: items.length, deleted, stopped: false, more: expired.length > todo.length || !!next };
}
