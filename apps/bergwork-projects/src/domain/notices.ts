// Benachrichtigungen (Gesamtliste #174/#184, Rückmeldung 25.11.2026; interne Notiz notify-button-174 und
// florian-2026-11-25-seen-is-not-done.md). Zwei Fragen, zwei Zahlen:
// - Benachrichtigungen – „was habe ich noch nicht gesehen?“: ein Kollege hat mich an einem Objekt benachrichtigt
//   („Benachrichtigen“ an Aufgabe, Mail, Termin, Datei …), neue Mail im eigenen Posteingang, neue Chatnachricht.
// - Offen – „was muss ich noch tun?“: bleibt, wie es ist. „Zur Kenntnis genommen“ ändert daran nichts; erledigt
//   (Aufgabe fertig, Mail erledigt) nimmt dagegen auch die Benachrichtigung weg.
// Ein Eintrag bleibt, bis er abgehakt ist (#278, Rückmeldung 30.11.2026: solange niemand abhakt, darf der Eintrag nicht
// verschwinden): Anklicken, Öffnen, Lesen (auch in Outlook/Teams) oder Antworten nehmen ihn nicht weg – für Mail und
// Chat ab dem Startpunkt `seen.sticky` (vorher Eingegangenes zählt wie bisher nur ungelesen).
//
// Woher: Benachrichtigungen von Kollegen aus `.bergwork/hinweise/<Entra-ID des Absenders>.json` im Projektordner
// (graph/notice-share.ts), Mail und Chat aus dem eigenen Zustand. „Zur Kenntnis genommen“ steht je Eintrag im Konto
// (`seen.<Schlüssel>` in chat.json, domain/account-prefs.ts) – gesehen auf einem Gerät heißt gesehen auf allen.
// Rein (ohne Laufzeit-Abhängigkeiten), damit Tests, Abgleich und Ansichten dieselbe Regel nutzen.

import type { ID, ISO, MailFolderKind, MailMessage, Notice, State } from "./types";
import { seesMailbox } from "./mailbox-access";
import type { OpenRef } from "./notice-flags";
import type { LinkKind, ObjectLink } from "./object-link";
import { refOf, resolveRef, type NoticeTarget } from "./notice-ref";
import { linkLabels } from "./chat-links";

/** Ziel in der App (Aufbau wie domain/object-link-resolve.ts `LinkTarget`) */
export type LinkTarget = NoticeTarget;

/** Neue Mails und Chatnachrichten: höchstens so alt */
export const FEED_DAYS = 14;
const DAY = 86_400_000;
/** Präfix im Konto-Speicher; `seen.since` = ab wann Mail und Chat als neu zählen (erster Start mit Benachrichtigungen) */
export const SEEN_PREFIX = "seen.";
export const SINCE_KEY = "since";
/** ab wann gelesene Mail und Chat bis zum Haken stehen bleiben (#278; erster Start mit dieser Regel) */
export const STICKY_KEY = "sticky";

const iso = (ms: number): ISO => new Date(ms).toISOString();

export { NOTICE_DAYS, REF_KEYS, minimalRef, noticeTarget, notifyCandidates, notifyColleague, refOf, resolveRef } from "./notice-ref";
export { AREA_OF, flaggedAt, flaggedIds, type OpenRef } from "./notice-flags";
import { NOTICE_DAYS, minimalRef } from "./notice-ref";

/** Verweis, den die Datei trägt; null = Objekt hat noch keine Kennung aus Microsoft 365 */
export function noticeLink(s: State, n: Notice): Record<string, string> | null {
  if (n.link) return minimalRef(n.link);
  return n.item ? refOf(s, n.kind, n.item) : null;
}

/** Titel des Objekts in diesem Zustand (die Datei trägt keinen) */
export function titleOf(s: State, t: LinkTarget): string {
  if (!t.id) return "";
  const base = t.id.split("@")[0]!;
  switch (t.kind) {
    case "task":
      return s.tasks.find((x) => x.id === t.id)?.title ?? "";
    case "mail":
      return s.mails.find((m) => m.conversationId === t.id)?.subject ?? "";
    case "event":
      return s.events.find((e) => e.id === base)?.title ?? "";
    case "file":
      return s.files.find((f) => f.id === t.id)?.name ?? "";
    case "note":
      return s.pages.find((p) => p.id === t.id)?.title ?? "";
    case "chat": {
      const m = s.chat.find((x) => x.id === t.id);
      return m ? linkLabels(m.text).slice(0, 80) : (s.channels.find((c) => c.id === t.channelId)?.name ?? "");
    }
    case "contact":
      return s.contacts.find((c) => c.id === t.id)?.name ?? "";
    default:
      return "";
  }
}

// ---------------------------------------------------------------- Liste (Empfänger)

export type FeedKind = "ping" | "mail" | "chat" | "unsure" | "unsent";
/** open = zählt; gone = Objekt nicht mehr da (zeigt sich ohne Zahl, bis es abgehakt ist) */
export type FeedState = "open" | "gone";

export interface FeedEntry {
  /** Schlüssel für „zur Kenntnis genommen“ */
  key: string;
  kind: FeedKind;
  what: LinkKind;
  at: ISO;
  projectId: ID | null;
  /** Person (Kollege, Chat) bzw. Absendername (Mail) */
  from?: ID;
  fromName?: string;
  title: string;
  /** Chat: Vorschau der letzten Nachricht, Anzahl neuer */
  preview?: string;
  count?: number;
  /** Wert beim Abhaken (Chat: Zeit der letzten Nachricht – später Neues zählt wieder) */
  ackValue: string;
  /** Ziel in dieser App (null = hier nicht gefunden) */
  target: LinkTarget | null;
  /** Kollegen: Verweis aus der Datei (zum Suchen, wenn das Objekt noch nicht da ist) */
  link?: ObjectLink;
  state: FeedState;
}

export interface FeedInput {
  /** `seen.*` ohne Präfix */
  seen: Readonly<Record<string, unknown>>;
  /** Chat-Gelesen-Stand je Kanal und stumme Kanäle (features/chat/local.ts) */
  reads?: Readonly<Record<ID, string>>;
  muted?: Readonly<Record<ID, unknown>>;
  /** ohne gespeicherten Gelesen-Stand: alles davor gilt als gelesen */
  readBaseline?: string;
  now: number;
}

const seenAt = (seen: FeedInput["seen"], key: string) => (typeof seen[key] === "string" ? (seen[key] as string) : undefined);

/** Ist das Objekt hinter dem Ziel erledigt? (Aufgabe fertig, Mail erledigt, Termin abgehakt) */
function doneAt(s: State, t: LinkTarget): boolean {
  if (!t.id) return false;
  if (t.kind === "task") return !!s.tasks.find((x) => x.id === t.id)?.completedAt;
  if (t.kind === "mail") {
    const list = s.mails.filter((m) => m.conversationId === t.id && m.direction === "in" && !m.isDraft);
    return list.length > 0 && list.every((m) => m.done);
  }
  if (t.kind === "event") return !!s.events.find((x) => x.id === t.id!.split("@")[0])?.doneAt;
  return false;
}

/** Stand einer Benachrichtigung an mich: offen, erledigt (Objekt fertig) oder weg (Objekt nicht mehr da) */
function pingState(s: State, n: Notice, lastSync: string | undefined): { state: "open" | "done" | "gone"; target: LinkTarget | null; link?: ObjectLink } {
  const ref = n.link ?? (n.item ? (refOf(s, n.kind, n.item) ?? {}) : {});
  const link = { kind: n.kind, ...ref } as ObjectLink;
  const target = resolveRef(s, n.kind, ref, n.file ? undefined : n.item);
  if (target.id) return { state: doneAt(s, target) ? "done" : "open", target, link };
  // nicht gefunden: erst „weg“, wenn seit der Benachrichtigung vollständig abgeglichen wurde (sonst evtl. nur noch
  // nicht da – das Öffnen sucht dann); ohne Microsoft 365 (Beispieldaten) sofort
  return { state: !s.graph || (!!lastSync && lastSync > n.at) ? "gone" : "open", target: null, link };
}

/**
 * Aufräumen beim Empfänger (Rückmeldung 27.11.: wer räumt auf?): Benachrichtigungen an mich, deren Eintrag aus der Datei
 * des Absenders darf – zur Kenntnis genommen, Objekt erledigt oder gelöscht, älter als 30 Tage. Nur nach einem vollen
 * Abgleich (sonst wäre „nicht gefunden“ evtl. nur „noch nicht gelesen“).
 */
export function noticesToClear(s: State, seen: FeedInput["seen"], now: number): { n: Notice; why: "seen" | "done" | "gone" | "old" }[] {
  const lastSync = s.graph?.lastSync;
  if (!lastSync) return [];
  const limit = iso(now - NOTICE_DAYS * DAY);
  const out: { n: Notice; why: "seen" | "done" | "gone" | "old" }[] = [];
  for (const n of s.notices ?? []) {
    if (!n.file || n.to !== s.me) continue;
    if (n.at < limit) out.push({ n, why: "old" });
    else if (seenAt(seen, `n:${n.id}`)) out.push({ n, why: "seen" });
    else {
      const r = pingState(s, n, lastSync);
      if (r.state !== "open") out.push({ n, why: r.state });
    }
  }
  return out;
}

/** Benachrichtigungen von Kollegen an mich, wie sie jetzt stehen (ohne abgehakte und erledigte) */
function pings(s: State, inp: FeedInput, out: FeedEntry[]) {
  const limit = iso(inp.now - NOTICE_DAYS * DAY);
  const lastSync = s.graph?.lastSync;
  for (const n of s.notices ?? []) {
    if (n.to !== s.me || n.from === s.me || n.at < limit) continue;
    const key = `n:${n.id}`;
    if (seenAt(inp.seen, key)) continue;
    const r = pingState(s, n, lastSync);
    if (r.state === "done") continue;
    out.push({ key, kind: "ping", what: n.kind, at: n.at, projectId: r.target?.projectId ?? n.projectId, from: n.from, title: (r.target ? titleOf(s, r.target) : "") || n.title, ackValue: "", target: r.target, link: r.link, state: r.state });
  }
}

// ---------------------------------------------------------------- Mail (#285)

/**
 * Welche Mails zählen (#285, Rückmeldung 30.11.2026: eine neue, schon zugeordnete Mail erzeugte keine Benachrichtigung –
 * gezählt wurde nur der eigene Posteingang): jede neue eingehende Mail im eigenen Postfach in jedem Ordner außer Gesendet,
 * Entwürfe und Gelöscht (Junk liest der Abgleich gar nicht), dazu Firmenpostfächer, die ich sehe (mailbox-access.ts).
 * Kopien derselben Nachricht (eigenes Postfach und Firmenpostfach, zweimal zugestellt) ergeben einen Eintrag –
 * erkannt an der Message-ID (Benachrichtigungen zu Mails kommen doppelt).
 */
const NOT_NEW: ReadonlySet<string> = new Set<MailFolderKind>(["sent", "drafts", "trash"]);

/** Postfächer, deren neue Mails zählen: das eigene und Firmenpostfächer mit Zugriff (keine geteilten Projektkopien) */
export function noticeMailboxes(s: State): Map<ID, "personal" | "shared"> {
  const out = new Map<ID, "personal" | "shared">();
  for (const b of s.mailboxes) {
    if (b.id.startsWith("share:")) continue;
    if (b.kind === "personal" ? b.ownerId === s.me : seesMailbox(s, b.id)) out.set(b.id, b.kind);
  }
  return out;
}

/** Liegt die Mail in einem Ordner, aus dem Neues zählt? (Ordner im Zustand, sonst die Endung der ID wie `…:inbox`) */
export function countsFolder(s: State, m: MailMessage): boolean {
  return !NOT_NEW.has(s.mailFolders.find((f) => f.id === m.folderId)?.kind ?? m.folderId.split(":").pop() ?? "");
}

/** Dieselbe Nachricht (Message-ID; ohne sie Gespräch, Absender, Zeit und Betreff) */
export function sameMessageKey(m: MailMessage): string {
  const id = m.internetMessageId?.trim().toLowerCase();
  return id ? `id:${id}` : `fp:${m.conversationId}|${m.from.email.toLowerCase()}|${m.date.slice(0, 16)}|${m.subject}`;
}

/** kurzer, fester Schlüssel für „zur Kenntnis genommen“ (Message-IDs enthalten Zeichen, die im Konto-Speicher stören) */
function shortHash(text: string): string {
  let h1 = 0xdeadbeef;
  let h2 = 0x41c6ce57;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (h2 >>> 0).toString(36) + (h1 >>> 0).toString(36);
}

/** Schlüssel des Eintrags einer Mail (für alle Kopien derselben Nachricht gleich) */
export const mailNoticeKey = (m: MailMessage) => `mi:${shortHash(sameMessageKey(m))}`;

/** Zählung für das Protokoll `[glocke] Mails:` (graph-unabhängig, nur Anzahlen) */
export interface MailTally {
  /** eingehende Mails im Zeitfenster der Glocke */
  checked: number;
  shown: number;
  /** als Kopie einer schon gezählten Nachricht zusammengefasst */
  copies: number;
  skipped: { folder: number; mailbox: number; read: number; before: number; own: number; done: number; acked: number };
}
export const emptyMailTally = (): MailTally => ({ checked: 0, shown: 0, copies: 0, skipped: { folder: 0, mailbox: 0, read: 0, before: 0, own: 0, done: 0, acked: 0 } });

/** Neue Mails (ungelesen bzw. ab `sticky` auch gelesen, nicht erledigt, nicht von mir) – ein Eintrag je Nachricht */
function mails(s: State, inp: FeedInput, floor: string, since: string, sticky: string | undefined, out: FeedEntry[], tally: MailTally) {
  const boxes = noticeMailboxes(s);
  const meMail = s.people.find((p) => p.id === s.me)?.email.toLowerCase();
  const groups = new Map<string, MailMessage[]>();
  for (const m of s.mails) {
    if (m.direction !== "in" || m.isDraft || m.date < floor) continue;
    tally.checked += 1;
    const sk = tally.skipped;
    if (!boxes.has(m.mailboxId)) sk.mailbox += 1;
    else if (!countsFolder(s, m)) sk.folder += 1;
    else if (m.date < since) sk.before += 1;
    else if (meMail && m.from.email.toLowerCase() === meMail) sk.own += 1;
    else {
      const k = sameMessageKey(m);
      const list = groups.get(k);
      if (list) list.push(m);
      else groups.set(k, [m]);
    }
  }
  for (const [k, list] of groups) {
    tally.copies += list.length - 1;
    const key = mailNoticeKey(list[0]!);
    // erledigt an einer Kopie = erledigt; abgehakt unter dem Schlüssel der Nachricht oder (vor #285) einer Kopie
    if (list.some((m) => m.done)) {
      tally.skipped.done += 1;
      continue;
    }
    if (seenAt(inp.seen, key) || list.some((m) => seenAt(inp.seen, `m:${m.id}`))) {
      tally.skipped.acked += 1;
      continue;
    }
    // gelesen nimmt den Eintrag nicht weg (#278) – nur, was vor dem Startpunkt dieser Regel kam
    if (!list.some((m) => !m.read || (sticky && m.date >= sticky))) {
      tally.skipped.read += 1;
      continue;
    }
    // Ziel: die eigene Kopie vor der im Firmenpostfach
    const m = list.find((x) => boxes.get(x.mailboxId) === "personal") ?? list[0]!;
    const folder = s.mailFolders.find((f) => f.id === m.folderId);
    const projectId = s.conversations[m.conversationId] ?? folder?.projectId ?? null;
    const scope = boxes.get(m.mailboxId) === "shared" && !projectId ? "company" : "personal";
    const target: LinkTarget = { kind: "mail", id: m.conversationId, projectId, scope };
    out.push({ key, kind: "mail", what: "mail", at: m.date, projectId, fromName: m.from.name || m.from.email, title: m.subject, ackValue: "", target, state: "open" });
    tally.shown += 1;
  }
}

/**
 * Eigene Mails, die nicht hinausgingen (angehalten, gescheitert, „Nicht sicher, ob gesendet“): Sie liegen in Entwürfe, nie
 * von selbst erneut gesendet – fällt auch außerhalb der Mail-Ansicht und nach einem Neustart auf; Klick führt zur
 * Konversation mit dem Entwurf. Unabhängig vom Startpunkt der Liste; bleibt bis zur Kenntnisnahme bzw. bis der Entwurf
 * gesendet oder gelöscht ist.
 */
function nichtGesendet(s: State, inp: FeedInput, out: FeedEntry[]) {
  for (const m of s.mails) {
    if (!m.isDraft || !m.sendError || m.folderId.endsWith(":trash")) continue;
    const box = s.mailboxes.find((b) => b.id === m.mailboxId);
    if (!box || (box.kind === "personal" && box.ownerId !== s.me)) continue;
    const key = `u:${m.id}:${m.sendError.at}`;
    if (seenAt(inp.seen, key)) continue;
    const projectId = s.conversations[m.conversationId] ?? null;
    const target: LinkTarget = { kind: "mail", id: m.conversationId, projectId, scope: box.kind === "shared" && !projectId ? "company" : "personal" };
    out.push({ key, kind: m.sendError.unsicher ? "unsure" : "unsent", what: "mail", at: m.sendError.at, projectId, title: m.subject, ackValue: "", target, state: "open" });
  }
}

/**
 * Neue Chatnachrichten je Chat/Kanal (nicht stumm) – eine Zeile je Chat mit Anzahl. Ab dem Startpunkt `sticky` zählt jede
 * Nachricht nach dem Haken, auch gelesen oder beantwortet (#278); davor nur ungelesene wie bisher.
 */
function chats(s: State, inp: FeedInput, since: string, sticky: string | undefined, out: FeedEntry[]) {
  const reads = inp.reads ?? {};
  const muted = inp.muted ?? {};
  const max = (...xs: string[]) => xs.reduce((a, b) => (b > a ? b : a), "");
  // ab hier zählt (Startpunkt, Haken) bzw. bis hier gelesen (Gelesen-Stand, eigene Antwort)
  const from = new Map<ID, string>();
  const read = new Map<ID, string>();
  for (const c of s.channels) {
    if (muted[c.id]) continue;
    from.set(c.id, max(since, seenAt(inp.seen, `c:${c.id}`) ?? ""));
    read.set(c.id, reads[c.id] ?? inp.readBaseline ?? "");
  }
  // wer antwortet, hat gelesen (features/chat/local.ts readSince)
  for (const m of s.chat) if (m.authorId === s.me && read.has(m.channelId) && m.at > read.get(m.channelId)!) read.set(m.channelId, m.at);
  const news = new Map<ID, { n: number; last: (typeof s.chat)[number] }>();
  for (const m of s.chat) {
    const f = from.get(m.channelId);
    if (f === undefined || m.authorId === s.me || m.deleted || m.system || m.at <= f) continue;
    if (!(sticky && m.at >= sticky) && m.at <= read.get(m.channelId)!) continue;
    const x = news.get(m.channelId);
    if (!x) news.set(m.channelId, { n: 1, last: m });
    else {
      x.n += 1;
      if (m.at > x.last.at) x.last = m;
    }
  }
  for (const [id, x] of news) {
    const c = s.channels.find((y) => y.id === id)!;
    const projectId = c.kind === "channel" ? (c.projectId ?? null) : null;
    const target: LinkTarget = { kind: "chat", id: x.last.id, channelId: c.id, projectId, scope: c.kind === "channel" && !projectId ? "company" : "personal" };
    out.push({ key: `c:${c.id}`, kind: "chat", what: "chat", at: x.last.at, projectId, from: x.last.authorId, title: c.name, preview: linkLabels(x.last.text).slice(0, 120), count: x.n, ackValue: x.last.at, target, state: "open" });
  }
}

/** Alle Benachrichtigungen für mich, neueste zuerst; `tally` zählt die Mails fürs Protokoll mit */
export function noticeFeed(s: State, inp: FeedInput, tally: MailTally = emptyMailTally()): FeedEntry[] {
  const out: FeedEntry[] = [];
  pings(s, inp, out);
  nichtGesendet(s, inp, out);
  const floor = iso(inp.now - FEED_DAYS * DAY);
  const first = seenAt(inp.seen, SINCE_KEY);
  // ohne Startpunkt (noch nie berechnet): nichts aus Mail/Chat – sonst stünde beim ersten Start der ganze Posteingang da
  if (first) {
    const since = first > floor ? first : floor;
    const sticky = seenAt(inp.seen, STICKY_KEY);
    mails(s, inp, floor, since, sticky, out, tally);
    chats(s, inp, since, sticky, out);
  }
  return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
}

/** Offene Einträge je Art (Protokoll `[glocke] Feed offen`, shell/bellLog.ts) */
export function feedKinds(feed: readonly FeedEntry[]): Record<FeedKind, number> {
  const out: Record<FeedKind, number> = { ping: 0, mail: 0, chat: 0, unsure: 0, unsent: 0 };
  for (const e of feed) if (e.state === "open") out[e.kind] += 1;
  return out;
}

/** Zahl oben: offene Einträge */
export const openCount = (feed: readonly FeedEntry[]) => feed.reduce((n, e) => n + (e.state === "open" ? 1 : 0), 0);

/**
 * Projekte mit offenem Eintrag (Projektleiste: ! vor der Zahl, Reihenfolge bleibt): Benachrichtigung eines Kollegen, neue
 * Mail in einem Gespräch des Projekts, neue Nachricht im Kanal des Projekts (Rückmeldung 27.11.2026: neue Mails und
 * Chatnachrichten mit Ausrufezeichen am Projekt zeigen)
 */
export function flaggedProjects(feed: readonly FeedEntry[]): Set<ID> {
  const out = new Set<ID>();
  for (const e of feed) if (e.state === "open" && e.projectId) out.add(e.projectId);
  return out;
}

// ---------------------------------------------------------------- ! bis zum Eintrag (#262)

/** Offene Einträge mit Ziel in dieser App (die ! führen dorthin) */
export function openRefs(feed: readonly FeedEntry[]): OpenRef[] {
  const out: OpenRef[] = [];
  for (const e of feed) {
    const t = e.target;
    if (e.state !== "open" || !t) continue;
    out.push({ key: e.key, kind: t.kind, projectId: t.projectId, scope: t.scope, id: t.id, ...(t.channelId ? { channelId: t.channelId } : {}) });
  }
  return out;
}

/** Abhaken: Felder für den Konto-Speicher (`seen.<Schlüssel>` → Zeitpunkt bzw. letzte Chatnachricht) */
export function ackFields(entries: readonly FeedEntry[], now: number): Record<string, string> {
  const at = iso(now);
  return Object.fromEntries(entries.map((e) => [e.key, e.ackValue || at]));
}

/** Gemerkte Häkchen, die nichts mehr bewirken (älter als jede angezeigte Benachrichtigung) */
export function staleSeen(seen: FeedInput["seen"], now: number): string[] {
  const limit = iso(now - (NOTICE_DAYS + 5) * DAY);
  return Object.entries(seen)
    .filter(([k, v]) => k !== SINCE_KEY && k !== STICKY_KEY && typeof v === "string" && v < limit)
    .map(([k]) => k);
}

/** Eigene Benachrichtigungen, die nicht mehr angezeigt würden (Zustand klein halten; Datei räumt der Abgleich) */
export const expiredOwn = (s: State, now: number) => (s.notices ?? []).filter((n) => !n.file && n.at < iso(now - NOTICE_DAYS * DAY)).map((n) => n.id);
