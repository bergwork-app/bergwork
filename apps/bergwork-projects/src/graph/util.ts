// Hilfen für die Graph-Anbindung: Seiten/Delta lesen, $batch, Fehler, stabile IDs, HTML ↔ Text/Blöcke.

import type { Block } from "../domain/types";
import { stableId } from "../domain/id";
import type { GraphRequest, GraphResponse, GraphTransport, KeyValueStore } from "./types";
import { gateOf, hasBreaker, noteServiceRequest, noteSkipped, noteThrottle, throttledFor, USER_MAX_WAIT_MS } from "./throttle";
import { oneNotePage } from "./onenote-html";
import { noteAnfrage } from "./anfragen-puffer";
import { appLog } from "../platform/applog";

export class GraphError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly request?: GraphRequest,
  ) {
    super(message);
  }
}

export function ok<T>(res: GraphResponse<T>, req?: GraphRequest): T {
  if (res.status >= 200 && res.status < 300) return res.body;
  const err = (res.body as { error?: { code?: string; message?: string } } | null)?.error;
  throw new GraphError(res.status, err?.code ?? String(res.status), err?.message ?? `Graph ${res.status}`, req);
}

export async function get<T = any>(t: GraphTransport, path: string, headers?: Record<string, string>): Promise<T> {
  const req: GraphRequest = { method: "GET", path, headers };
  return ok(await t.request<T>(req), req);
}

/** GET, 404 → null */
export async function getOrNull<T = any>(t: GraphTransport, path: string, headers?: Record<string, string>): Promise<T | null> {
  const res = await t.request<T>({ method: "GET", path, headers });
  if (res.status === 404) return null;
  return ok(res);
}

/** Alle Seiten einer Liste (`@odata.nextLink`) */
export async function getAll<T = any>(t: GraphTransport, path: string, headers?: Record<string, string>, limit = 5000): Promise<T[]> {
  const out: T[] = [];
  let next: string | undefined = path;
  while (next && out.length < limit) {
    const page: { value: T[]; "@odata.nextLink"?: string } = await get(t, next, headers);
    out.push(...page.value);
    next = page["@odata.nextLink"];
  }
  return out;
}

export interface DeltaResult<T> {
  items: T[];
  /** IDs mit `@removed` */
  removed: string[];
  deltaLink: string;
  /** true = vollständige Liste (erster Abruf oder Delta-Link ungültig) */
  full: boolean;
}

/** Delta-Abfrage; ungültiger/abgelaufener Delta-Link (410, syncStateNotFound) → neu von vorn */
export async function delta<T extends { id: string }>(t: GraphTransport, startPath: string, deltaLink: string | null | undefined, headers?: Record<string, string>, onPage?: (items: number) => void): Promise<DeltaResult<T>> {
  let full = !deltaLink;
  let next: string | undefined = deltaLink ?? startPath;
  const items: T[] = [];
  const removed: string[] = [];
  for (;;) {
    const res = await t.request({ method: "GET", path: next!, headers });
    if (!full && (res.status === 410 || (res.status === 400 && /syncState|resyncRequired|delta/i.test(JSON.stringify(res.body))))) {
      full = true;
      next = startPath;
      items.length = 0;
      removed.length = 0;
      continue;
    }
    const page = ok(res) as { value: (T & { "@removed"?: unknown })[]; "@odata.nextLink"?: string; "@odata.deltaLink"?: string };
    for (const item of page.value) {
      if (item["@removed"]) removed.push(item.id);
      else items.push(item);
    }
    onPage?.(items.length);
    if (page["@odata.nextLink"]) next = page["@odata.nextLink"];
    else return { items, removed, deltaLink: page["@odata.deltaLink"] ?? startPath, full };
  }
}

/** So viele $batch-Pakete gleichzeitig (Microsoft erlaubt mehr; mehr erhöht nur die Drosselgefahr) */
export const BATCH_PARALLEL = 3;

/**
 * Bis zu 20 GET-Anfragen je JSON-Batch, bis zu `BATCH_PARALLEL` Pakete gleichzeitig; Ergebnis je Pfad (Fehler → null).
 * `failed` sammelt, welche Pfade nicht „fehlt“ (404) sondern einen anderen Fehler hatten (Rechte, Drosselung nach dem
 * zweiten Versuch) – mit Status. Lesen im Abgleich (`t.maxWaitMs`): länger gedrosselte Teilanfragen nicht abwarten,
 * sondern mit Status 429 auslassen (graph/throttle.ts); der nächste Abgleich holt sie nach.
 *
 * Gedrosselte bzw. gestörte Teile (429/5xx, auch die ganze Hülle) gehen nach dem längsten Retry-After genau einmal
 * gesammelt als neuer `$batch` raus (#332, Microsoft: „retry the failed requests in a new batch“). Bis 0.1.77 wurde
 * jeder Teil einzeln wiederholt, jeder davon bis zu viermal – aus 20 gedrosselten Teilen wurden bis zu 100 Anfragen.
 */
export async function batchGet<T = any>(t: GraphTransport, paths: string[], headers?: Record<string, string>, failed?: { index: number; status: number }[], statuses?: number[], onChunk?: (done: number) => void): Promise<(T | null)[]> {
  const out: (T | null)[] = new Array(paths.length).fill(null);
  const maxWaitMs = t.maxWaitMs;
  // so lange darf ein Paket auf seine gedrosselten Teile warten (Abgleich `maxWaitMs`, sonst wie eine Nutzeraktion)
  const maxWait = maxWaitMs ?? USER_MAX_WAIT_MS;
  // je Anfrage der Status (z. B. 404 = sicher nicht vorhanden, 0 = nicht beantwortet)
  if (statuses) for (let i = 0; i < paths.length; i += 1) statuses[i] = 0;
  const skip = (idx: number) => {
    if (statuses) statuses[idx] = 429;
    failed?.push({ index: idx, status: 429 });
  };
  const chunks: number[][] = [];
  for (let i = 0; i < paths.length; i += 20) chunks.push(Array.from({ length: Math.min(20, paths.length - i) }, (_, n) => i + n));
  let done = 0;
  // Dienst gerade länger gesperrt, als das Paket warten mag: diese Teilanfragen gar nicht senden; mit Schutzschalter
  // (OneNote, #307) bei jeder Sperre
  const gated = (p: string) => (hasBreaker(p) ? throttledFor(p) > 0 : throttledFor(p) > maxWait);
  const notGated = (idx: number) => (gated(paths[idx]!) ? (noteSkipped(paths[idx]!), noteAnfrage("GET", paths[idx]!, 429, Date.now(), { skip: true }), skip(idx), false) : true);
  const runChunk = async (ids: number[]) => {
    let send = ids.filter(notGated);
    // höchstens eine Wiederholungsrunde
    for (let round = 0; send.length && round < 2; round += 1) {
      const req = { method: "POST" as const, path: "/$batch", body: { requests: send.map((idx) => ({ id: String(idx), method: "GET", url: paths[idx]!, headers })) }, ...(maxWaitMs !== undefined ? { maxWaitMs } : {}) };
      const res = await t.request<{ responses: { id: string; status: number; body: T; headers?: Record<string, string> }[] }>(req);
      const retry: number[] = [];
      let wait = 0;
      // je Sperre (Dienst bzw. Postfach, #338) die längste Drosselung: ein Paket mit Teilen mehrerer Postfächer sperrt
      // jedes gedrosselte Postfach, nicht nur eines
      const throttles = new Map<string, { status: number; after?: number; path: string }>();
      const retryAfterOf = (h: Record<string, string> | undefined) => Object.entries(h ?? {}).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
      // Teil (bzw. ganze Hülle) gedrosselt oder gestört: einmal gesammelt nachholen, sofern das Warten reicht
      const later = (idx: number, status: number, h: string | undefined) => {
        const secs = Number(h) || (status === 429 ? 2 : 0);
        if (status === 429 || status === 503) {
          const key = gateOf(paths[idx]!);
          const cur = throttles.get(key);
          if (!cur || (cur.after ?? 0) < secs * 1000) throttles.set(key, { status, after: Number(h) ? secs * 1000 : undefined, path: paths[idx]! });
        }
        // zweite Runde vorbei bzw. länger gedrosselt, als das Paket warten mag: auslassen (der nächste Abgleich holt nach)
        if (round > 0 || ((status === 429 || status === 503) && secs * 1000 > maxWait)) {
          failed?.push({ index: idx, status });
          return;
        }
        retry.push(idx);
        wait = Math.max(wait, secs);
      };
      if (res.status === 429 || res.status === 503) {
        // ganzes Paket gedrosselt: alle Teile wie gedrosselte Teile; nicht nachholbar und ohne `maxWaitMs` wie bisher als
        // Fehler an den Aufrufer (sonst gälte „null“ als „fehlt“)
        const h = res.headers["retry-after"];
        const secs = Number(h) || (res.status === 429 ? 2 : 0);
        const again = !res.notSent && round === 0 && secs * 1000 <= maxWait;
        if (!again && round === 0 && maxWaitMs === undefined) ok(res, req);
        for (const idx of send) {
          if (statuses) statuses[idx] = res.status;
          if (again) later(idx, res.status, h);
          else skip(idx);
        }
      } else {
        const body = ok(res, req);
        for (const r of body.responses) {
          const idx = Number(r.id);
          if (statuses) statuses[idx] = r.status;
          noteServiceRequest(paths[idx]!, r.status);
          // Schutzschalter (OneNote, #307): 429 pausiert alle Anfragen an den Dienst, keine Wiederholung hier
          if (r.status === 429 && hasBreaker(paths[idx]!)) {
            const h = retryAfterOf(r.headers);
            noteThrottle("GET", paths[idx]!, 429, Number(h) ? Number(h) * 1000 : undefined, 0);
            skip(idx);
            continue;
          }
          if (r.status >= 200 && r.status < 300) out[idx] = r.body;
          else if (r.status === 429 || r.status >= 500) later(idx, r.status, retryAfterOf(r.headers));
          else if (r.status !== 404) failed?.push({ index: idx, status: r.status });
        }
      }
      for (const th of throttles.values()) noteThrottle("GET", th.path, th.status, th.after, retry.length ? wait * 1000 : 0);
      if (!retry.length) break;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (throttles.size) appLog("info", "drossel", `$batch: ${retry.length} von ${send.length} Teilen gedrosselt bzw. gestört, einmal gesammelt nach ${wait} s`);
      if (wait) await new Promise((r) => setTimeout(r, wait * 1000));
      // inzwischen länger gesperrt (Dauerdrosselung): nicht senden
      send = retry.filter(notGated);
    }
    done += ids.length;
    onChunk?.(done);
  };
  let next = 0;
  const lanes = Array.from({ length: Math.min(BATCH_PARALLEL, chunks.length) }, async () => {
    while (next < chunks.length) await runChunk(chunks[next++]!);
  });
  await Promise.all(lanes);
  return out;
}

// ---------------------------------------------------------------- Delta-Stände

const DELTA_KEYS = "deltaKeys";

/** Schlüssel eines Delta-Stands merken (Firmenpostfach, Zeitkalender …), damit ein Neubeginn alle verwirft */
export async function trackDeltaKey(kv: KeyValueStore, ...keys: string[]): Promise<void> {
  const list = (await kv.get<string[]>(DELTA_KEYS)) ?? [];
  const add = keys.filter((k) => !list.includes(k));
  if (add.length) await kv.set(DELTA_KEYS, [...list, ...add]);
}

/**
 * Alle Delta-Stände verwerfen (Neubeginn, anderes Konto, Daten gelöscht): sonst läse z. B. das Firmenpostfach nur
 * die Änderungen seit dem letzten Mal in einen leeren Stand und bliebe fast leer
 */
export async function resetDeltas(kv: KeyValueStore, extra: string[] = []): Promise<void> {
  const list = (await kv.get<string[]>(DELTA_KEYS)) ?? [];
  for (const k of new Set([...list, ...extra])) await kv.set(k, null);
  await kv.set(DELTA_KEYS, []);
}

// ---------------------------------------------------------------- IDs

/** Kurze, stabile lokale ID aus einer langen Graph-ID */
export function localId(prefix: string, graphId: string): string {
  return stableId(prefix, graphId);
}

/** GUID-förmiger, stabiler Schlüssel (Planner-Checklisten) */
export function guidFrom(text: string): string {
  const parts: string[] = [];
  let h = 0x9e3779b9;
  for (let round = 0; round < 4; round += 1) {
    for (let i = 0; i < text.length; i += 1) h = Math.imul(h ^ text.charCodeAt(i), 2654435761) >>> 0;
    h = Math.imul(h ^ (round + 1), 2246822519) >>> 0;
    parts.push(h.toString(16).padStart(8, "0"));
  }
  const hex = parts.join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** Eigene Outlook-Eigenschaften (Nachricht, Termin, Kontakt) */
export const PROP_NS = "{6f1c2b7e-8a4d-4f1e-9c3a-2b5d7e9f1a10}";
export const PROP_LOCAL_ID = `String ${PROP_NS} Name BergworkId`;
export const PROP_PROJECT = `String ${PROP_NS} Name BergworkProject`;
export const EXPAND_PROPS = `singleValueExtendedProperties($filter=id eq '${PROP_LOCAL_ID}' or id eq '${PROP_PROJECT}')`;
/** Mail: eigener Punkt/zusammengeführt (Zählregel Schritt 5, Wahl je Nachricht, gilt auf allen Geräten) */
export const PROP_ITEM = `String ${PROP_NS} Name BergworkItem`;
/**
 * Antwort-Header als MAPI-Eigenschaften (PidTagInReplyToId, PidTagInternetReferences): verbinden eine spätere Antwort
 * im Postfach eines Kollegen mit der zugeordneten Unterhaltung (domain/mail-links.ts) – Graph-Konversationen sind je
 * Postfach verschieden
 */
export const PROP_IN_REPLY_TO = "String 0x1042";
export const PROP_REFERENCES = "String 0x1039";
export const EXPAND_MAIL_PROPS = `singleValueExtendedProperties($filter=id eq '${PROP_LOCAL_ID}' or id eq '${PROP_PROJECT}' or id eq '${PROP_ITEM}' or id eq '${PROP_IN_REPLY_TO}' or id eq '${PROP_REFERENCES}')`;
/** Erhöhen, wenn der Mail-Abgleich neue Eigenschaften liest: Delta-Links mit altem $expand einmal verwerfen */
// 4 (30.11.2026): einmal volles Lesen nach dem Update auf unveränderliche IDs im Puls – erst dabei werden Mails, die der
// Puls bis 0.1.62 mit veränderlicher ID angelegt hatte, wiedererkannt bzw. aufgeräumt (graph/map.ts sameItemOtherId)
// (#371b: NICHT erhöht für den Rückfall ohne $expand – ein volles Neulesen auf jedem Gerät wäre Last; dort prüft eine
// Anfrage je Postfach, graph/pull.ts `probeKey`, und graph/kopf-nachlesen.ts liest gezielt und gedrosselt nach)
export const MAIL_PROPS_VERSION = 4;
/** Zeitsegmente im Outlook-Zeitkalender: Aufgabe (Graph-ID `g:…` oder lokale ID) und Art (activity/work) */
/** Termine: Teilnehmer ohne Mailadresse (JSON `[{contactId?, name}]`, domain/attendees.ts) */
export const PROP_EXTRA_ATTENDEES = `String ${PROP_NS} Name BergworkExtraAttendees`;
/** Termine: abgehakt / aus welcher Mail-Konversation (JSON `{done?, conversation?}`) */
export const PROP_EVENT_META = `String ${PROP_NS} Name BergworkEventMeta`;
export const EXPAND_EVENT_PROPS = `singleValueExtendedProperties($filter=id eq '${PROP_LOCAL_ID}' or id eq '${PROP_PROJECT}' or id eq '${PROP_EXTRA_ATTENDEES}' or id eq '${PROP_EVENT_META}')`;
export const PROP_TASK = `String ${PROP_NS} Name BergworkTask`;
export const PROP_KIND = `String ${PROP_NS} Name BergworkKind`;
export const EXPAND_TIME_PROPS = `singleValueExtendedProperties($filter=id eq '${PROP_LOCAL_ID}' or id eq '${PROP_PROJECT}' or id eq '${PROP_TASK}' or id eq '${PROP_KIND}')`;

export function propOf(item: { singleValueExtendedProperties?: { id: string; value: string }[] }, id: string): string | undefined {
  return item.singleValueExtendedProperties?.find((p) => p.id.toLowerCase() === id.toLowerCase())?.value;
}

// ---------------------------------------------------------------- HTML

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

export function decodeEntities(s: string): string {
  return s.replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const code = e[1]?.toLowerCase() === "x" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : m;
    }
    return ENTITIES[e.toLowerCase()] ?? m;
  });
}

export const escapeHtml = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** HTML → Klartext (Teams-Nachrichten, HTML-Mails ohne Textfassung) */
export function htmlToText(html: string): string {
  return decodeEntities(
    html
      .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
      .replace(/<br\s*\/?>/gi, "\n")
      .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, "\n")
      .replace(/<li[^>]*>/gi, "• ")
      .replace(/<at[^>]*>([\s\S]*?)<\/at>/gi, "@$1")
      .replace(/<[^>]+>/g, ""),
  )
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/** Text → einfaches HTML (Teams-Nachricht, OneNote-Seite) */
export function textToHtml(text: string): string {
  return text
    .split(/\n{2,}/)
    .map((p) => `<p>${escapeHtml(p).replace(/\n/g, "<br>")}</p>`)
    .join("");
}

// OneNote-Seiten lesen/schreiben: graph/onenote-html.ts (#290)
export { blocksToOneNoteHtml } from "./onenote-html";

/** Graph-Basis eines OneNote-Besitzers („me“ bzw. Gruppen-ID) */
export const oneNoteBase = (owner: string | undefined) => (!owner || owner === "me" ? "/me/onenote" : `/groups/${owner}/onenote`);

/** OneNote-Seiten-HTML → Blöcke der Notizen-Ansicht; `base` = Graph-Basis der Seite (Bilder als Pfade darunter) */
export function oneNoteHtmlToBlocks(html: string, idPrefix: string, base?: string, inkml?: string): Block[] {
  return oneNotePage(html, idPrefix, base, inkml).blocks;
}

/** Base64 ohne Node-Buffer (Renderer) */
export function textToBase64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/** base64url eines Links für /shares/{id} */
export function shareId(url: string): string {
  return `u!${textToBase64(url).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-")}`;
}
