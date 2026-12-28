// Gemeinsamer Puls (#210, graph/sync.ts `tick`): gezielt übernehmen, was die Deltas von eigenem Kalender, Posteingang und
// Gesendeten Elementen melden. Erst geladen, wenn ein Delta Änderungen bringt (hält den Abgleich-Chunk klein, Budget
// scripts/bundle-budget.mjs). Regeln: angelegt und aktualisiert, entfernt nur bei `@removed`, eigene wartende Änderungen
// gewinnen; Serien und viele Änderungen entscheidet der volle Abgleich.

import type { ChatChannel, ID, State } from "../domain/types";
import { applyConversationMessages, applyEventChanges, applyMailChanges } from "./map";
import { EVENT_SELECT, MSG_SELECT, type GAttachment, type GChatMessage, type GEvent, type GMessage } from "./pull";
import { throttledFor } from "./throttle";
import type { GraphTransport } from "./types";
import { EXPAND_EVENT_PROPS } from "./util";
import { noteCloudVersion } from "../domain/cloud-version";
import { logInfo } from "../platform/applog";

/** höchstens so viele Folge-Lesungen je Takt und Quelle, mehr liest der volle Abgleich */
export const PULSE_READS = 20;

export interface PulseReadHost {
  state(): State;
  /** Abgleich beendet bzw. inzwischen voll übernommen: nichts mehr übernehmen */
  stale(applies: number): boolean;
  /** ausstehende eigene Änderungen in Aufträge fassen */
  flush(): void;
  apply(fn: (d: State) => void): void;
  pending(touched: Set<ID>): Set<ID>;
  /** übernommene IDs, solange ein voller Abgleich liest (dessen älterer Stand nimmt sie nicht zurück) */
  fast(ids: ID[]): void;
  changes(src: "calendar" | "inbox" | "sent", n: number): void;
  syncNow(): void;
  /** Folge-Lesungen einzeln nacheinander (eine gleichzeitige Outlook-Anfrage) */
  readSeq<T>(src: "calendar" | "inbox" | "sent", paths: string[], headers?: Record<string, string>): Promise<(T | null)[]>;
  /** eigene Postfach-Adresse */
  address(): string;
  /** neue Antworten in Konversationen mit Projekt → Projektordner */
  route(conversations: ID[]): void;
  /** Anhänge im Hintergrund nachfüllen */
  fill(): void;
}

const isSeries = (x: { type?: string; seriesMasterId?: string }) => x.type === "seriesMaster" || x.type === "occurrence" || x.type === "exception" || !!x.seriesMasterId;

export async function pulseCalendar(h: PulseReadHost, items: { id: string; "@removed"?: unknown; type?: string; seriesMasterId?: string; changeKey?: string }[], applies: number, touched: Set<ID>) {
  const s = h.state();
  const known = new Map(s.events.filter((e) => e.ownerId === s.me && e.graph?.id).map((e) => [e.graph!.id, e]));
  const removed = items.filter((x) => x["@removed"]).map((x) => x.id);
  const changed = items.filter((x) => !x["@removed"]);
  // Serien (Muster, Vorkommen, Ausnahmen) und unbekanntes Gelöschtes (womöglich ein Vorkommen): voller Abgleich
  const series = changed.some(isSeries) || removed.some((id) => !known.has(id));
  // eigene Änderung, eben geschrieben (gleicher changeKey): nichts zu lesen
  const read = changed.filter((x) => !isSeries(x) && !(x.changeKey && known.get(x.id)?.graph?.etag === x.changeKey)).map((x) => x.id);
  if (read.length > PULSE_READS) {
    h.changes("calendar", read.length);
    return h.syncNow();
  }
  const got = await h.readSeq<GEvent>("calendar", read.map((id) => `/me/events/${id}?$select=${EVENT_SELECT}&$expand=${EXPAND_EVENT_PROPS}`), { prefer: 'outlook.timezone="UTC"' });
  if (h.stale(applies)) return;
  const events = got.filter((x): x is GEvent => !!x);
  const gone = removed.filter((id) => known.has(id));
  if (events.length || gone.length) {
    h.flush();
    let r: ReturnType<typeof applyEventChanges> | undefined;
    h.apply((d) => void (r = applyEventChanges(d, { items: events, removed: gone }, h.address(), { pending: h.pending(touched) })));
    h.fast(r!.ids);
    h.changes("calendar", r!.applied + r!.removed);
  }
  if (series) {
    h.changes("calendar", 1);
    h.syncNow();
  }
}

export async function pulseMail(h: PulseReadHost, src: "inbox" | "sent", items: { id: string; "@removed"?: unknown }[], applies: number, touched: Set<ID>) {
  const s = h.state();
  const box = s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me);
  const folder = box && s.mailFolders.find((f) => f.mailboxId === box.id && f.kind === (src === "inbox" ? "inbox" : "sent") && f.graph?.id);
  if (!box || !folder) return;
  const removed = items.filter((x) => x["@removed"]).map((x) => x.id);
  const msgs = items.filter((x) => !x["@removed"]) as unknown as GMessage[];
  // wie im vollen Abgleich (pull.ts `fillPartialMessages`, Anhang-Metadaten), aber einzeln nacheinander
  const partial = msgs.filter((m) => m.subject === undefined || m.from === undefined || m.receivedDateTime === undefined);
  const withAtt = msgs.filter((m) => m.hasAttachments);
  if (partial.length + withAtt.length > PULSE_READS) {
    h.changes(src, msgs.length);
    return h.syncNow();
  }
  const full = await h.readSeq<GMessage>(src, partial.map((m) => `/me/messages/${m.id}?$select=${MSG_SELECT}`));
  partial.forEach((m, i) => {
    for (const [k, v] of Object.entries(full[i] ?? {})) if (v !== undefined && (m as unknown as Record<string, unknown>)[k] === undefined) (m as unknown as Record<string, unknown>)[k] = v;
  });
  const atts = await h.readSeq<{ value: GAttachment[] }>(src, withAtt.map((m) => `/me/messages/${m.id}/attachments?$select=id,name,contentType,size,isInline`));
  withAtt.forEach((m, i) => (m.attachments = atts[i]?.value)); // nicht gelesen: bekannte Anhänge bleiben
  if (h.stale(applies)) return;
  h.flush();
  let r: ReturnType<typeof applyMailChanges> | undefined;
  h.apply((d) => void (r = applyMailChanges(d, { address: box.address, folderGraphId: folder.graph!.id, items: msgs, removed }, { pending: h.pending(touched) })));
  h.fast(r!.ids);
  h.changes(src, r!.applied + r!.removed);
  const bound = r!.newInbox.filter((c) => h.state().conversations[c]);
  if (bound.length) h.route(bound);
  if (r!.applied && withAtt.length) h.fill();
}

/** Teams bei Bedarf (#216, graph/sync.ts `readConversation`): was das gezielte Lesen eines Chats/Kanals braucht */
export interface ConversationHost {
  t(): GraphTransport;
  state(): State;
  stale(applies: number): boolean;
  flush(): void;
  apply(fn: (d: State) => void): void;
  pending(touched: Set<ID>): Set<ID>;
  teamsPaused(): boolean;
  pauseTeams(status: number, retryAfter?: string): void;
  /** eine Lesung (Protokoll) bzw. so viele geänderte Nachrichten */
  noteRead(changed: number): void;
}

/**
 * EINEN Chat bzw. Kanal lesen und übernehmen (gleiche Abbildung wie der volle Abgleich; löscht nie). Liefert, ob gelesen
 * wurde (nein: ohne Freigabe, gedrosselt, unbekannt).
 */
export async function readConversationMessages(h: ConversationHost, ch: ChatChannel, caps: { chats: boolean; channelMessages: boolean }, applies: number, touched: Set<ID>): Promise<boolean> {
  if (!ch.graph?.id) return false;
  const path =
    ch.kind === "chat"
      ? caps.chats ? `/chats/${ch.graph.id}/messages?$top=50` : undefined
      : caps.channelMessages && ch.graph.extra?.teamId ? `/teams/${ch.graph.extra.teamId}/channels/${ch.graph.id}/messages?$top=50&$expand=replies` : undefined;
  if (!path || h.teamsPaused() || throttledFor(path) > 0) return false;
  const res = await h.t().request<{ value?: GChatMessage[] }>({ method: "GET", path, maxWaitMs: 0 }).catch(() => null);
  if (!res) return false;
  if (res.status === 429 || res.status === 503) {
    h.pauseTeams(res.status, res.headers?.["retry-after"]);
    return false;
  }
  if (res.status !== 200 || !res.body?.value) {
    h.noteRead(0);
    return true;
  }
  if (h.stale(applies)) return true;
  h.flush();
  let n = 0;
  h.apply((d) => void (n = applyConversationMessages(d, ch.id, res.body!.value!, { pending: h.pending(touched) })));
  h.noteRead(n);
  return true;
}

/** höchstens so viele Ordner je Puls nachlesen (Pfad unbekannt) */
const PULSE_FOLDER_READS = 5;

/** Element aus dem Delta der Hauptablage (wie graph/sync.ts) */
export interface DriveDeltaItem {
  id: string;
  name?: string;
  file?: unknown;
  folder?: unknown;
  root?: unknown;
  deleted?: unknown;
  size?: number;
  webUrl?: string;
  lastModifiedDateTime?: string;
  fileSystemInfo?: { lastModifiedDateTime?: string };
  lastModifiedBy?: { user?: { displayName?: string } };
  parentReference?: { id?: string; driveId?: string; path?: string };
}

export interface ChangedFilesHost {
  t: GraphTransport;
  state(): State;
  now(): number;
  /** Ordner der Hauptablage: Item-ID → Pfad in der Bibliothek (Gedächtnis des Pulses) */
  paths: Map<string, string>;
  /** Ordner: Item-ID → „Name|Elternordner“ (Umbenennen leert `paths`) */
  folders: Map<string, string>;
}

/**
 * Geänderte Dateien in Projektordnern (#198): Änderungszeit, Größe, von wem festhalten (domain/cloud-version.ts). Das
 * Delta nennt keinen Pfad, nur den Elternordner: dessen Pfad aus Ordnern im selben Delta bzw. einmal gelesen (gemerkt).
 */
export async function noteChangedFiles(h: ChangedFilesHost, driveId: string, items: DriveDeltaItem[]) {
  const pulseFolders = h.folders;
  const pulsePaths = h.paths;
  const transport = h.t;
  const now = h.now;
  const folders = new Map<string, DriveDeltaItem>();
  for (const x of items) {
    if (!x.folder && x.root === undefined) continue;
    folders.set(x.id, x);
    // umbenannt bzw. verschoben: gemerkte Pfade gelten nicht mehr
    const sig = `${x.name}|${x.parentReference?.id ?? ""}`;
    if (pulseFolders.has(x.id) && pulseFolders.get(x.id) !== sig) pulsePaths.clear();
    pulseFolders.set(x.id, sig);
  }
  const changed = items.filter((x) => x.file && !x.deleted && x.parentReference?.id && x.name && x.name !== "projekt.json").slice(0, 50);
  if (!changed.length) return;
  const s = h.state();
  const roots = s.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network" && (r.storage.driveId ?? driveId) === driveId).map((r) => r.storage!.path.toLowerCase());
  if (!roots.length) return;
  let reads = PULSE_FOLDER_READS;
  const pathOf = async (id: string, depth = 0): Promise<string | null> => {
    const known = pulsePaths.get(id);
    if (known !== undefined) return known;
    const f = folders.get(id);
    let path: string | null = null;
    if (f?.root !== undefined) path = "";
    else if (f?.parentReference?.id && depth < 30) {
      const up = await pathOf(f.parentReference.id, depth + 1);
      path = up === null ? null : [up, f.name].filter(Boolean).join("/");
    }
    if (path === null) {
      if (reads <= 0) return null;
      reads -= 1;
      const r = await transport.request<DriveDeltaItem>({ method: "GET", path: `/drives/${driveId}/items/${id}?$select=id,name,root,parentReference`, maxWaitMs: 0 }).catch(() => null);
      if (!r || r.status !== 200 || !r.body) return null;
      const parent = r.body.parentReference?.path ?? "";
      path = r.body.root !== undefined ? "" : [decodeURIComponent(parent.includes("root:") ? parent.slice(parent.indexOf("root:") + 5) : ""), r.body.name].join("/").replace(/^\/+/, "");
    }
    pulsePaths.set(id, path);
    return path;
  };
  let noted = 0;
  for (const x of changed) {
    const parent = await pathOf(x.parentReference!.id!);
    if (parent === null) continue;
    const path = [parent, x.name].filter(Boolean).join("/");
    const lower = path.toLowerCase();
    // nur Dateien in Projektordnern, nichts aus .bergwork (Bergwork-Dateien liest der Abgleich)
    if (!roots.some((r) => lower.startsWith(`${r}/`)) || lower.split("/").includes(".bergwork")) continue;
    noteCloudVersion({ driveId, itemId: x.id, path, modifiedAt: x.fileSystemInfo?.lastModifiedDateTime ?? x.lastModifiedDateTime ?? new Date(now()).toISOString(), size: x.size, by: x.lastModifiedBy?.user?.displayName, webUrl: x.webUrl });
    noted += 1;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  if (noted) logInfo("abgleich", `Puls: ${noted} geänderte Dateien in Projektordnern festgehalten`);
}
