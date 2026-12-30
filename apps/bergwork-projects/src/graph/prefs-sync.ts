// Einstellungen, die dem Konto folgen (domain/account-prefs.ts) ↔ OneDrive-App-Ordner (`special/approot`, Recht
// Files.ReadWrite.All ist schon erteilt): ansichten.json und chat.json. Schreiben = lesen, je Feld zusammenführen
// (neueste Änderung gewinnt), bedingt schreiben (If-Match); hat ein anderes Gerät dazwischen geschrieben (412), von
// vorn – so überschreiben sich Handy und PC nie gegenseitig. Chats: Gelesen-Stand zusätzlich in Teams selbst
// (`viewpoint`, markChatReadForUser), damit er auch in der Teams-App stimmt.

import { fileOf, groupOf, sectionOf, type PrefDoc, type PrefEntry, type PrefFields, type PrefFile, type PrefSection, type PrefStore } from "../domain/account-prefs";
import type { State } from "../domain/types";
import { APP_FOLDER_FALLBACK } from "./docs";
import type { GraphRequest, GraphResponse } from "./types";
import { newerDoc, type DocFile } from "../domain/doc-format";
import { docLabel, fetchDoc, meldeUnlesbar } from "./doc-file";

export const PREF_FILES: PrefFile[] = ["ansichten", "chat"];

/** Neuere Änderung gewinnt (gleich alt: der vorhandene Stand bleibt) */
export const newer = (a: PrefEntry | undefined, b: PrefEntry | undefined) => !!b && (!a || b.at > a.at);

/** Zwei Stände einer Datei je Abschnitt und Feld zusammenführen */
export function mergePrefDocs(a: PrefDoc | null | undefined, b: PrefDoc | null | undefined): PrefDoc {
  // übrige Schlüssel der vorhandenen Fassung (neuere App-Fassung) bleiben erhalten
  const out: PrefDoc = { ...unknownKeys(a), format: 1 };
  for (const sec of ["all", "desktop", "phone"] as PrefSection[]) {
    const x = a?.[sec];
    const y = b?.[sec];
    if (!x && !y) continue;
    const m: PrefFields = { ...x };
    for (const [k, e] of Object.entries(y ?? {})) if (newer(m[k], e)) m[k] = e;
    out[sec] = m;
  }
  return out;
}

/** Eigener Stand einer Datei (ohne „Nur auf diesem Gerät“) */
export function prefDoc(prefs: PrefStore, file: PrefFile): PrefDoc {
  prefs.refresh();
  const out: PrefDoc = { format: 1 };
  for (const [s, fields] of Object.entries(prefs.fields()) as [PrefSection, PrefFields][]) {
    const mine = Object.entries(fields).filter(([k]) => fileOf(groupOf(k)) === file && !prefs.localOnly(groupOf(k)));
    if (mine.length) out[s] = Object.fromEntries(mine);
  }
  return out;
}

/** Stand aus dem Konto übernehmen: eigene Abschnitte, neuere Felder gewinnen, „Nur auf diesem Gerät“ bleibt */
export function mergeIntoPrefs(prefs: PrefStore, file: PrefFile, remote: PrefDoc | null | undefined): boolean {
  prefs.refresh();
  const have = prefs.fields();
  const take: [PrefSection, string, PrefEntry][] = [];
  for (const s of ["all", prefs.deviceClass] as PrefSection[]) {
    for (const [k, e] of Object.entries(remote?.[s] ?? {})) {
      const g = groupOf(k);
      if (fileOf(g) === file && !prefs.localOnly(g) && sectionOf(k, prefs.deviceClass) === s && newer(have[s]?.[k], e)) take.push([s, k, e]);
    }
  }
  prefs.adopt(take);
  return take.length > 0;
}

/** Gelöschte Felder (Grabsteine) so lange aufheben, damit sie nicht von einem länger abgemeldeten Gerät zurückkommen */
const TOMBSTONE_MS = 60 * 86_400_000;

type Call = <T = unknown>(req: GraphRequest, accept?: number[]) => Promise<GraphResponse<T>>;

const KNOWN = new Set(["format", "all", "desktop", "phone"]);
const unknownKeys = (doc: PrefDoc | null | undefined) => Object.fromEntries(Object.entries(doc ?? {}).filter(([k]) => !KNOWN.has(k)));

function prune(doc: PrefDoc, now: number): PrefDoc {
  const limit = new Date(now - TOMBSTONE_MS).toISOString();
  const out: PrefDoc = { ...unknownKeys(doc), format: 1 };
  for (const sec of ["all", "desktop", "phone"] as const) {
    const fields = doc[sec];
    if (fields) out[sec] = Object.fromEntries(Object.entries(fields).filter(([, e]) => !e.del || e.at > limit));
  }
  return out;
}

export function parsePrefDoc(body: unknown): PrefDoc | null {
  try {
    const doc = (typeof body === "string" ? JSON.parse(body) : body) as PrefDoc | null;
    return doc && typeof doc === "object" ? doc : null;
  } catch {
    return null;
  }
}

/**
 * Datei zusammenführen und schreiben. „busy“ = vier Mal kam ein anderes Gerät dazwischen (später erneut).
 * Danach hat der Speicher auch die Felder der anderen Geräte (kein zusätzliches Lesen beim nächsten Abgleich).
 */
export async function writePrefDoc(call: Call, file: PrefFile, prefs: PrefStore, now = Date.now()): Promise<"done" | "busy" | { newer: unknown; by?: { user?: { displayName?: string; email?: string } } }> {
  let base = `/me/drive/special/approot:/${file}.json`;
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const stamp = prefs.stamp(file);
    const meta = await call<{ id?: string; eTag?: string; lastModifiedBy?: { user?: { displayName?: string; email?: string } } }>({ method: "GET", path: `${base}?$select=id,eTag,lastModifiedBy` }, [404, 400]);
    // App-Ordner in OneDrive for Business mancher Mandanten: 400 → normaler Ordner „Apps/…“ (wie exec.ts writeDoc)
    if (meta.status === 400 && base.includes("/special/approot")) {
      base = `/me/drive/root:/${APP_FOLDER_FALLBACK}/${file}.json`;
      attempt -= 1;
      continue;
    }
    let remote: PrefDoc | null = null;
    if (meta.status === 200) {
      // Bytes (BOM, UTF-16); von Hand unlesbar gemacht: nicht überschreiben, Hinweis, später erneut (graph/doc-file.ts)
      const parsed = await fetchDoc((req) => call(req, [404]), `${base}:/content`);
      if (parsed && !parsed.ok) {
        meldeUnlesbar({ file: `${file}.json`, label: docLabel(`${file}.json`), itemId: meta.body.id }, parsed.problem, parsed.detail);
        return "busy";
      }
      remote = parsed?.ok ? (parsed.doc as unknown as PrefDoc) : null;
    }
    // von einer neueren App-Fassung: nicht schreiben (domain/doc-format.ts)
    if (newerDoc(remote, `${file}.json` as DocFile)) return { newer: remote, by: meta.body?.lastModifiedBy };
    const merged = prune(mergePrefDocs(remote, prefDoc(prefs, file)), now);
    const etag = meta.status === 200 ? meta.body.eTag : undefined;
    const put = await call<{ eTag?: string }>({ method: "PUT", path: `${base}:/content`, bodyText: JSON.stringify(merged), contentType: "application/json", headers: etag ? { "if-match": etag } : undefined }, [412, 409]);
    if (put.status === 412 || put.status === 409) continue;
    mergeIntoPrefs(prefs, file, merged);
    prefs.setEtag(file, put.body?.eTag);
    prefs.clean(file, stamp);
    return "done";
  }
  return "busy";
}

/** Gelesene Fassung übernehmen (null = unverändert, nicht neu gelesen) */
export function applyPrefPull(prefs: PrefStore, file: PrefFile, pull: { etag?: string; json: unknown } | undefined) {
  if (!pull) return;
  if (pull.json !== null) mergeIntoPrefs(prefs, file, parsePrefDoc(pull.json));
  prefs.setEtag(file, pull.etag);
}

/** Gelesen-Stand aus Teams (Chats): neuer als hier → übernehmen, ohne neu zu schreiben (Teams hat ihn schon) */
export function applyChatViewpoints(prefs: PrefStore, s: State, chats: { id: string; viewpoint?: { lastMessageReadDateTime?: string } | null }[]) {
  const all: Record<string, { v: string; at: string }> = {};
  for (const c of chats) {
    const at = c.viewpoint?.lastMessageReadDateTime;
    if (!at || at < "2000") continue;
    const ch = s.channels.find((x) => x.kind === "chat" && x.graph?.id === c.id);
    if (ch) all[`chat.read.${ch.id}`] = { v: at, at };
  }
  if (Object.keys(all).length) mergeIntoPrefs(prefs, "chat", { format: 1, all });
}

/** Chats, deren Gelesen-Stand sich hier geändert hat (seit `before`): an Teams melden */
export function changedChatReads(s: State, before: Record<string, unknown>, after: Record<string, unknown>): { id: string; at: string; all: boolean }[] {
  const out: { id: string; at: string; all: boolean }[] = [];
  for (const [id, at] of Object.entries(after)) {
    if (before[id] === at || typeof at !== "string") continue;
    const ch = s.channels.find((x) => x.id === id && x.kind === "chat" && x.graph);
    if (!ch) continue;
    let latest = "";
    for (const m of s.chat) if (m.channelId === id && !m.parentId && m.authorId !== s.me && m.at > latest) latest = m.at;
    out.push({ id, at, all: at >= latest });
  }
  return out;
}
