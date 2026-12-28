// „Benachrichtigen“ über die geteilte Ablage (#174, interne Notiz notify-button-174). Kein eigener Server
// (Florian): wer einen Kollegen an einem Objekt benachrichtigt, schreibt in den Projektordner
// `.bergwork/hinweise/<eigene Entra-ID>.json` – je Absender eine Datei (wie die Stundendateien, graph/hours-share.ts).
// Lesbar für alle mit Zugriff auf den Projektordner, auch Gäste (Rückmeldung 27.11.). Darum nur: Element-ID (Kennungen
// aus Microsoft 365, domain/notices.ts `minimalRef`), Art, Absender (Dateiname und `person`), Empfänger, Zeit – kein
// Titel, kein Betreff, kein Freitext, keine Namen, keine Pfade, keine Mailinhalte.
//
// Aufräumen (Rückmeldung 27.11.: wer räumt auf?): Der Absender wirft beim Schreiben Einträge älter als 30 Tage und an
// Personen, die nicht mehr im Team sind, hinaus (einmal je Sitzung auch ohne neuen Eintrag, `notice.put` mit
// `tidy:<Projekt>`). Der Empfänger nimmt seine eigenen Einträge aus der Datei, sobald er sie zur Kenntnis genommen hat,
// das Objekt erledigt bzw. gelöscht ist oder sie zu alt sind (`notice.clear`) – nur Einträge an ihn, nur mit If-Match,
// die Datei selbst wird nie gelöscht.
//
// Robust im Team:
// - Kollege offline: die Datei liegt; sein nächster Abgleich liest sie (Projektordner-Durchgang, graph/pull.ts), der
//   Puls sieht sie schon vorher im Delta der Hauptablage und liest nur diese Datei nach (graph/sync.ts).
// - Zwei Geräte des Absenders schreiben gleichzeitig: lesen, je Eintrag zusammenführen, bedingt schreiben (If-Match,
//   neu nur mit conflictBehavior=fail); 412/409 → von vorn. Einträge haben zufällige IDs – nichts geht verloren,
//   nichts doppelt.
// - Objekt gelöscht: der Eintrag bleibt, die Liste zeigt ihn ohne Zahl als „nicht mehr vorhanden“ (domain/notices.ts).
// - Gesehen: nicht in dieser Datei, sondern im eigenen Konto (chat.json `seen.*`) – auf allen eigenen Geräten gleich.
// - Rückgängig: der Eintrag fällt beim nächsten Schreiben aus der Datei. Einträge älter als 30 Tage ebenso.

import type { ID, ISO, Notice, State } from "../domain/types";
import { minimalRef, NOTICE_DAYS } from "../domain/notice-ref";
import type { GraphOp } from "./ops";

/** Ordner im Projektordner, je Absender eine Datei `<Entra-ID>.json` */
export const NOTICE_DIR = ".bergwork/hinweise";
export const NOTICE_DIR_NAME = "hinweise";
/** Bauart (höher: von einer neueren App-Fassung – nicht lesen, nicht schreiben) */
export const NOTICE_FORMAT = 1;

export const noticeFile = (aad: string) => `${aad}.json`;

/** Ein Eintrag in der Datei: Empfänger (Entra-ID), Art, Element-ID(s), Zeit – sonst nichts */
export interface NoticeEntry {
  to: string;
  kind: Notice["kind"];
  ref: Record<string, string>;
  at: ISO;
}

export interface NoticeDoc {
  format: 1;
  person: string;
  notices: Record<ID, NoticeEntry>;
}

const KINDS = new Set<Notice["kind"]>(["task", "mail", "event", "file", "note", "chat", "contact"]);

/** Eigene Benachrichtigungen, die `prev` → `next` neu hat oder wieder entfernt (Rückgängig): je eine Operation */
export function noticeOps(prev: State, next: State): GraphOp[] {
  if (prev.notices === next.notices || prev.me !== next.me) return [];
  const own = (s: State) => new Map((s.notices ?? []).filter((n) => !n.file && n.from === s.me).map((n) => [n.id, n]));
  const a = own(prev);
  const b = own(next);
  const ops: GraphOp[] = [];
  // außenwirkung: eine Benachrichtigung an einen Kollegen – nur nach dem ausdrücklichen Klick „Benachrichtigen“ (bzw.
  // dessen Rückgängig); Datei im Projektordner, lesbar für alle mit Zugriff darauf
  for (const [id, n] of b) if (!a.has(id)) ops.push({ key: `notice.put:${id}`, kind: "notice.put", ref: id, data: { projectId: n.projectId } });
  for (const [id, n] of a) if (!b.has(id)) ops.push({ key: `notice.put:${id}`, kind: "notice.put", ref: id, data: { projectId: n.projectId } });
  return ops;
}

/** Eintrag aus einer fremden Datei prüfen (von Hand geändert, andere Fassung): ungültige fallen weg */
export function validNotice(v: unknown): NoticeEntry | null {
  if (!v || typeof v !== "object") return null;
  const e = v as Record<string, unknown>;
  if (typeof e.to !== "string" || typeof e.at !== "string" || !Number.isFinite(Date.parse(e.at))) return null;
  if (typeof e.kind !== "string" || !KINDS.has(e.kind as Notice["kind"])) return null;
  if (!e.ref || typeof e.ref !== "object" || Array.isArray(e.ref)) return null;
  // nur bekannte Kennungen übernehmen (was sonst in der Datei steht, bleibt draußen)
  const ref = minimalRef(e.ref as Record<string, unknown>);
  if (!Object.keys(ref).length) return null;
  return { to: e.to, kind: e.kind as Notice["kind"], ref, at: e.at };
}

/** Einträge einer Datei zusammenführen: eigener Stand für `id` (null = entfernen), alte fallen weg */
export function mergeNoticeDoc(doc: Record<string, unknown>, aad: string, id: ID, entry: NoticeEntry | null, now: number, team?: ReadonlySet<string>): { doc: NoticeDoc; changed: boolean } {
  const before = doc.notices && typeof doc.notices === "object" && !Array.isArray(doc.notices) ? (doc.notices as Record<string, unknown>) : {};
  const limit = new Date(now - NOTICE_DAYS * 86_400_000).toISOString();
  const notices: Record<ID, NoticeEntry> = {};
  let changed = false;
  for (const [k, v] of Object.entries(before)) {
    const e = validNotice(v);
    // abgelaufen, unlesbar bzw. an jemanden, der nicht mehr im Team ist: beim Schreiben aufräumen
    if (!e || e.at < limit || (team && team.size > 1 && !team.has(e.to))) {
      changed = true;
      continue;
    }
    notices[k] = e;
  }
  if (entry) {
    if (JSON.stringify(notices[id]) !== JSON.stringify(entry)) changed = true;
    notices[id] = entry;
  } else if (id in notices) {
    delete notices[id];
    changed = true;
  }
  // nur die bekannten Felder (übrige Schlüssel einer Hand-Änderung fallen weg – die Datei ist für alle lesbar)
  return { doc: { format: NOTICE_FORMAT, person: aad, notices }, changed };
}

/** Empfänger: eigene Einträge `ids` aus der Datei eines Kollegen nehmen (nur an mich gerichtete, nie fremde) */
export function clearFromDoc(doc: Record<string, unknown>, ids: readonly ID[], me: string): { doc: Record<string, unknown>; removed: number } {
  const before = doc.notices && typeof doc.notices === "object" && !Array.isArray(doc.notices) ? (doc.notices as Record<string, unknown>) : {};
  const notices: Record<string, unknown> = { ...before };
  let removed = 0;
  for (const id of ids) {
    const e = notices[id] as { to?: unknown } | undefined;
    if (e && e.to === me) {
      delete notices[id];
      removed += 1;
    }
  }
  return { doc: { ...doc, notices }, removed };
}

/** Aufräum-Aufträge des Empfängers (domain/notices.ts `noticesToClear`); `done` = in dieser Sitzung schon eingereiht */
export function noticeClearOps(s: State, list: { n: Notice; why: string }[], done: Set<ID>): GraphOp[] {
  const ops: GraphOp[] = [];
  for (const { n, why } of list) {
    if (done.has(n.id) || !n.file) continue;
    const sender = s.noticeFiles?.[n.projectId]?.[n.file]?.aad;
    if (!sender) continue;
    done.add(n.id);
    // außenwirkung: nimmt den eigenen Eintrag aus der Hinweis-Datei des Absenders (Projektordner, „Geändert von“ = ich)
    // – nach eigenem Abhaken bzw. weil das Objekt erledigt/gelöscht oder der Eintrag alt ist; niemand bekommt Post
    ops.push({ key: `notice.clear:${n.id}`, kind: "notice.clear", ref: n.id, data: { projectId: n.projectId, sender, why } });
  }
  return ops;
}

/** Absender: eigene Hinweis-Dateien einmal je Sitzung aufräumen (abgelaufene, ausgetretene Empfänger) */
export function noticeTidyOps(s: State, aad: string | undefined, done: Set<ID>): GraphOp[] {
  if (!aad || !s.graph?.lastSync) return [];
  const ops: GraphOp[] = [];
  for (const [pid, files] of Object.entries(s.noticeFiles ?? {})) {
    if (done.has(pid) || !Object.values(files).some((f) => f.aad === aad)) continue;
    done.add(pid);
    // außenwirkung: schreibt die eigene Hinweis-Datei nur, wenn darin Abgelaufenes bzw. Einträge an Ausgetretene stehen
    ops.push({ key: `notice.put:tidy:${pid}`, kind: "notice.put", ref: `tidy:${pid}`, data: { projectId: pid } });
  }
  return ops;
}

/** Gelesene Hinweis-Dateien eines Projektordners (`json` null = unverändert bzw. die eigene, nicht gelesen) */
export interface NoticePull {
  item: { id: string; name: string; eTag?: string; parentReference?: { id?: string } };
  json: Record<string, unknown> | null;
}

export interface NoticesApplied {
  files: number;
  read: number;
  mine: number;
  removed: number;
}

/**
 * Gelesene Hinweis-Dateien übernehmen: je fremder Datei deren Einträge an mich statt der bisherigen; verschwundene
 * Dateien und Projekte nehmen ihre mit. Nicht gelesene Ordner bleiben, wie sie sind. Eigene (ohne `file`) bleiben.
 */
export function applyNoticePulls(s: State, byFolder: Record<string, NoticePull[]>, projectOfFolder: (folderId: string) => ID | undefined, aad: string | undefined, personOf: (aad: string) => ID, now = Date.now()): NoticesApplied {
  const out: NoticesApplied = { files: 0, read: 0, mine: 0, removed: 0 };
  const known = s.noticeFiles ?? {};
  const next: NonNullable<State["noticeFiles"]> = { ...known };
  const drop = new Set<string>();
  const add: Notice[] = [];
  for (const [folderId, files] of Object.entries(byFolder)) {
    const pid = projectOfFolder(folderId);
    if (!pid) continue;
    const before = known[pid] ?? {};
    const nowFiles: Record<string, { aad: string; etag: string; dir?: string }> = {};
    for (const f of files) {
      out.files += 1;
      const who = f.item.name.replace(/\.json$/i, "");
      const etag = f.item.eTag ?? "";
      const dir = f.item.parentReference?.id;
      const rec = { aad: who, etag, ...(dir ? { dir } : {}) };
      if (who === aad || f.json === null) {
        // eigene (nie gelesen) bzw. unverändert: bekannter Stand bleibt (unbekannt liest der Durchgang den Inhalt)
        if (who === aad || before[f.item.id]) nowFiles[f.item.id] = rec;
        continue;
      }
      if (typeof f.json.format === "number" && f.json.format > NOTICE_FORMAT) {
        // neuere App-Fassung: nicht übernehmen, ETag nicht merken
        if (before[f.item.id]) nowFiles[f.item.id] = { ...before[f.item.id]!, etag: "" };
        continue;
      }
      out.read += 1;
      drop.add(f.item.id);
      add.push(...noticesOfDoc(f.json, f.item.id, pid, aad, personOf(who), personOf));
      nowFiles[f.item.id] = rec;
    }
    for (const id of Object.keys(before)) if (!nowFiles[id]) drop.add(id);
    if (Object.keys(nowFiles).length) next[pid] = nowFiles;
    else delete next[pid];
  }
  const ids = new Set(s.projects.map((p) => p.id));
  for (const [pid, files] of Object.entries(next))
    if (!ids.has(pid)) {
      for (const id of Object.keys(files)) drop.add(id);
      delete next[pid];
    }
  const limit = new Date(now - NOTICE_DAYS * 86_400_000).toISOString();
  const list = s.notices ?? [];
  const kept = list.filter((n) => (n.file ? !drop.has(n.file) : n.at >= limit));
  out.removed = list.length - kept.length;
  out.mine = add.length;
  const merged = [...kept, ...add];
  if (JSON.stringify(merged) !== JSON.stringify(list)) {
    if (merged.length) s.notices = merged;
    else delete s.notices;
  }
  if (JSON.stringify(next) !== JSON.stringify(known)) {
    if (Object.keys(next).length) s.noticeFiles = next;
    else delete s.noticeFiles;
  }
  return out;
}

/** Einträge einer Datei, die an mich gehen */
export function noticesOfDoc(json: Record<string, unknown>, fileId: string, projectId: ID, aad: string | undefined, from: ID, personOf: (aad: string) => ID): Notice[] {
  if (!aad) return [];
  const raw = json.notices && typeof json.notices === "object" && !Array.isArray(json.notices) ? (json.notices as Record<string, unknown>) : {};
  const out: Notice[] = [];
  for (const [id, v] of Object.entries(raw)) {
    const e = validNotice(v);
    if (!e || e.to !== aad) continue;
    out.push({ id, from, to: personOf(aad), projectId, kind: e.kind, link: e.ref, title: "", at: e.at, file: fileId });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** Ordner `.bergwork/hinweise` → Projekt (Puls: geänderte Datei im Delta gezielt nachlesen) */
export function noticeDirs(s: State): Map<string, ID> {
  const out = new Map<string, ID>();
  for (const [pid, files] of Object.entries(s.noticeFiles ?? {})) for (const f of Object.values(files)) if (f.dir) out.set(f.dir, pid);
  return out;
}

/** Eine im Puls gemeldete Datei übernehmen (Inhalt eben gelesen): ersetzt die Einträge dieser Datei */
export function applyNoticeFile(s: State, pid: ID, item: NoticePull["item"], json: Record<string, unknown>, aad: string | undefined, personOf: (aad: string) => ID): number {
  if (typeof json.format === "number" && json.format > NOTICE_FORMAT) return 0;
  const who = item.name.replace(/\.json$/i, "");
  if (who === aad) return 0;
  const add = noticesOfDoc(json, item.id, pid, aad, personOf(who), personOf);
  const list = (s.notices ?? []).filter((n) => n.file !== item.id);
  s.notices = [...list, ...add];
  s.noticeFiles = { ...(s.noticeFiles ?? {}), [pid]: { ...(s.noticeFiles?.[pid] ?? {}), [item.id]: { aad: who, etag: item.eTag ?? "", ...(item.parentReference?.id ? { dir: item.parentReference.id } : {}) } } };
  return add.length;
}
