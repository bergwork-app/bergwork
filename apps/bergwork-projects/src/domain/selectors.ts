// Zentrale Selektoren – jede Ansicht rechnet Fortschritt, Offen-Zahlen usw. hiermit.

import type { Bucket, CalendarEvent, ID, MailMessage, Person, Project, Scope, State, StatusFlag, StatusKind, Task } from "./types";
import { flagOf, kindLabel } from "./status";
import { compareTitles, nameFor } from "./naming";
import { companyInboxAddress } from "./company-inbox";
import { behaviorOn, MAILS_COUNT_AS_OPEN, OLD_MAILS_SETTLED, oldMailMonths, PRE_START_MAILS_SETTLED } from "./behavior";
import { activityIndex, bucketIndex, mailIndex, memoOn, projectIndex, sectionPending, taskIndex } from "./indexes";
import { countsFor, isUnassigned } from "./responsibility";
import { openActivity } from "./time";
import { hiddenCopies, ownBoxes, seesShares, shareBoxId, showsCopy } from "./mail-share";
import { seesMailbox } from "./mailbox-access";
import { digestKey, fromDigest } from "./digest";
import { currentOccurrence } from "./recurrence";
import { t as tr } from "../i18n";

/**
 * Kennzahlen je Projekt (Fortschritt, Offen-Zahlen, Gruppen der Projektleiste) – die Projektleiste fragt sie bei jedem
 * Zeichnen für alle Projekte ab. Gemerkt je Version der Einstellungen (Status, Projekte, Postfächer, sichtbare Kopien)
 * und je Projekt an dessen Aufgaben- und Mail-Gruppe aus den Indexen: Die bleiben bei Änderungen in anderen
 * Projekten dieselbe Liste (strukturelles Teilen), also rechnet z. B. Mail zuordnen nur die betroffenen Projekte neu.
 */
type Facts = WeakMap<object, WeakMap<object, Map<string, unknown>>>;
const factsRoot = new WeakMap<object, unknown>();
function remember<T>(s: State, projectId: ID, key: string, make: () => T): T {
  const tasks = taskIndex(s);
  // Mails nach dem Start noch nicht geparst: ohne Zwischenspeicher rechnen (Mail-Zahlen kommen dann aus dem Auszug)
  const mails = sectionPending(s, "mails") ? null : mailIndex(s);
  const all = tasks && mails ? memoOn<Facts>(factsRoot, [s.buckets, s.mailboxes, s.projects, s.setup, s.personalSetup, hiddenCopies(s)], s.me, () => new WeakMap()) : null;
  if (!all) return make();
  const t = tasks!.byProject.get(projectId) ?? NONE;
  const m = mails!.byProject.get(projectId) ?? NONE;
  let byMails = all.get(t);
  if (!byMails) all.set(t, (byMails = new WeakMap()));
  let f = byMails.get(m);
  if (!f) byMails.set(m, (f = new Map()));
  const k = `${key}|${projectId}`;
  if (!f.has(k)) f.set(k, make());
  return f.get(k) as T;
}

export const me = (s: State): Person => s.people.find((p) => p.id === s.me)!;

/** Name eines Bereichs wie in der Seitenleiste: eigener Name bzw. Firmenname */
export const scopeTitle = (s: State, scope: Scope): string => (scope === "company" ? s.company.name : s.people.find((p) => p.id === s.me)?.name ?? "");

/**
 * Darf die Hülle zeichnen? Es gibt eine Person für „mich“, und mit Microsoft-Konto ist der erste Abgleich ganz
 * durchgelaufen (`graph.lastSync`) – sonst Verbindungsseite (auch nach einem abgebrochenen ersten Abgleich).
 */
export const shellReady = (s: State): boolean => !!s.me && s.people.some((p) => p.id === s.me) && (!s.graph?.account || !!s.graph.lastSync);
export const person = (s: State, id: ID | undefined) => s.people.find((p) => p.id === id);
export const project = (s: State, id: ID | null | undefined): Project | undefined => (id ? projectIndex(s)?.get(id) : undefined) ?? s.projects.find((p) => p.id === id);

/**
 * Projekttitel = Bezeichnung (= Name des Projektordners). Die Nummer ist ein eigenes, optionales Feld und wird nicht
 * vorangestellt (Rückmeldung 20.11.2026). `s` bleibt für die Aufrufer und wird nicht gebraucht.
 */
export const projectTitle = (p: { name: string; number?: string }, _s?: unknown) => nameFor(null, "title", p);

const NONE: never[] = [];

export function bucketsOf(s: State, projectId: ID): Bucket[] {
  const ix = bucketIndex(s);
  if (ix) return (ix.byProject.get(projectId) ?? NONE).slice();
  return s.buckets.filter((b) => b.projectId === projectId).sort((a, b) => a.order - b.order);
}

/** Aufgaben eines Projekts ohne Kopie (nur lesen) – für Zählungen über viele Projekte */
function liveTasks(s: State, projectId: ID): readonly Task[] {
  const ix = taskIndex(s);
  if (ix) return ix.byProject.get(projectId) ?? NONE;
  return s.tasks.filter((t) => t.projectId === projectId && !t.deleted).sort((a, b) => a.order - b.order);
}

export function tasksOf(s: State, projectId: ID): Task[] {
  return liveTasks(s, projectId).slice();
}

export function bucketOf(s: State, task: Task): Bucket | undefined {
  const ix = bucketIndex(s);
  if (ix) return ix.byId.get(task.bucketId);
  return s.buckets.find((b) => b.id === task.bucketId);
}

/** Eigenschaft des Status einer Aufgabe (Aufgabe ohne gültigen Bucket: wie „offen“) */
export function taskFlag(s: State, task: Task, flag: StatusFlag): boolean {
  return flagOf(bucketOf(s, task), flag);
}

export function taskKind(s: State, task: Task): StatusKind {
  return bucketOf(s, task)?.kind ?? "open";
}

/** zählt als erledigt (Fortschritt, Haken) */
export function isCompleted(s: State, task: Task) {
  // In Planner erledigt (percentComplete 100) zählt unabhängig von der Spalte
  return !!task.completedAt || taskFlag(s, task, "countsDone");
}

/** noch nicht erledigt und nicht verworfen */
export function isOpenTask(s: State, task: Task) {
  return !task.completedAt && !taskFlag(s, task, "countsDone") && taskFlag(s, task, "countsTotal");
}

/** hier ist gerade etwas zu tun (Offen-Zahl, Meine Aufgaben, Zeitleiste) */
export function isActionable(s: State, task: Task, now = new Date()) {
  return isOpenTask(s, task) && (taskFlag(s, task, "actionable") || waitExpired(s, task, now));
}

/**
 * Warten abgelaufen (Rückmeldung 20.11.): Aufgabe in einem wartenden Status („Projekt wartet“ bzw. Grundart „wartet“) mit
 * Fälligkeit heute oder früher – das Warten ist um, sie zählt wieder als zu tun (Offen-Zahl, „Meine“, To-dos). Ohne
 * Fälligkeit bleibt sie wartend.
 */
export function waitExpired(s: State, task: Task, now = new Date()): boolean {
  if (!task.due || !isOpenTask(s, task) || taskFlag(s, task, "actionable")) return false;
  if (!taskFlag(s, task, "parksProject") && taskKind(s, task) !== "waiting") return false;
  return task.due.slice(0, 10) <= localDay(now);
}

/** Fälligkeit/Erinnerung aktiv, „überfällig“ wird angezeigt */
export function remindsOf(s: State, task: Task) {
  return taskFlag(s, task, "reminders");
}

export interface Progress {
  done: number;
  total: number;
  /** null = keine Aufgaben */
  percent: number | null;
}

/** erledigte / mitzählende Aufgaben (Status ohne „Zählt im Fortschritt“, z. B. Verworfen, fallen heraus) */
export function progressOf(s: State, projectId: ID): Progress {
  return remember(s, projectId, "progress", () => progressRaw(s, projectId));
}

function progressRaw(s: State, projectId: ID): Progress {
  const tasks = liveTasks(s, projectId).filter((t) => taskFlag(s, t, "countsTotal"));
  const done = tasks.filter((t) => isCompleted(s, t)).length;
  return { done, total: tasks.length, percent: tasks.length ? Math.round((done / tasks.length) * 100) : null };
}

/** Rot → Orange → Grün nach Prozent (bewusste Datencodierung, kein UI-Zustand) */
export function progressColor(percent: number | null): string {
  if (percent === null) return "var(--ui-line-strong)";
  const hue = Math.round((Math.max(0, Math.min(100, percent)) / 100) * 125);
  return `hsl(${hue} 72% 50%)`;
}

/** Projekt einer Mail: über die Konversationsbindung (gilt für alle Antworten) */
export function mailProject(s: State, mail: MailMessage): ID | undefined {
  return s.conversations[mail.conversationId];
}

/**
 * Unbearbeitete eingehende Mail (zählt als offene Arbeit). Gezählt wird je Konversation (`openMailCount`), nicht je
 * Nachricht. Mit Zustand: Absender = ich oder ein eigenes Postfach (auch die Kopie meiner Mail im Firmenpostfach) ist nie
 * offen – eigene Antworten und Weiterleitungen machen keinen neuen Punkt.
 */
export function isOpenMail(mail: MailMessage, s?: State) {
  return mailNotOpenWhy(mail, s) === null;
}

/**
 * Warum eine Nachricht nicht als offen zählt – die eine Regel hinter `isOpenMail`, Zahlen, Zeilen-Hinweis und Tooltip
 * (Rückmeldung 24.11.2026: eine nicht erledigte Mail war vorhanden, die Zahl am Reiter Mail fehlte). `null` = zählt offen. Reihenfolge = was zuerst greift.
 */
export type MailNotOpen = "out" | "draft" | "trash" | "done" | "own" | "old" | "beforeStart";
export function mailNotOpenWhy(mail: MailMessage, s?: State): MailNotOpen | null {
  if (mail.direction !== "in") return "out";
  if (mail.isDraft) return "draft";
  if (isTrashed(mail)) return "trash";
  if (mail.done) return "done";
  if (!s) return null;
  if (fromOwnAddress(s, mail)) return "own";
  return settledWhy(s, mail);
}

/** Beginn mit berg:work für mich (von Hand, sonst erster Abgleich, sonst Abschluss der Einrichtung); undefined = unbekannt */
export function bergworkStart(s: State): string | undefined {
  return bergworkStartOf(s).at;
}

/**
 * Beginn mit Herkunft: `manual` (von Hand gesetzt, `auto` = was automatisch gälte), `sync` (erster Abgleich mit
 * Microsoft 365), `setup` (Abschluss der persönlichen Einrichtung), `none` (unbekannt)
 */
export function bergworkStartOf(s: State): { at?: string; from: "manual" | "sync" | "setup" | "none"; auto?: string } {
  const ps = s.personalSetup?.[s.me];
  const auto = ps?.since ?? ps?.completedAt;
  if (ps?.startOverride) return { at: ps.startOverride, from: "manual", auto };
  if (ps?.since) return { at: ps.since, from: "sync" };
  if (ps?.completedAt) return { at: ps.completedAt, from: "setup" };
  return { from: "none" };
}

/**
 * Gilt als erledigt, ohne abgehakt zu sein (nur Zählung/Anzeige, nichts in Outlook): älter als die Frist (Standard 12
 * Monate, einstellbar) bzw. vor dem
 * Beginn mit berg:work eingegangen – je ein persönlicher Schalter, Voreinstellung an.
 */
export function settledByAge(s: State, mail: MailMessage, now = Date.now()): boolean {
  return settledWhy(s, mail, now) !== null;
}

/**
 * Welche der beiden Ableitungen greift (null = keine). „Alt“ zuerst: Abschalten von „vor dem Beginn“ hilft dort nicht.
 * Ausweg je Konversation: „Trotzdem zählen“ (`countAnyway`) – schlägt beide Ableitungen, nie den Erledigt-Haken.
 */
export function settledWhy(s: State, mail: MailMessage, now = Date.now()): "old" | "beforeStart" | null {
  const at = Date.parse(mail.date);
  if (!Number.isFinite(at)) return null;
  const old = behaviorOn(s, OLD_MAILS_SETTLED);
  const pre = behaviorOn(s, PRE_START_MAILS_SETTLED);
  if (!old && !pre) return null;
  if (countAnyway(s, mail.conversationId)) return null;
  if (old) {
    const limit = new Date(now);
    limit.setMonth(limit.getMonth() - oldMailMonths(s));
    if (at < limit.getTime()) return "old";
  }
  const start = bergworkStart(s);
  return pre && !!start && at < Date.parse(start) ? "beforeStart" : null;
}

/** Konversationen, die ich trotz Alter bzw. Beginn mit berg:work als offen zählen will (persönlich, einstellungen.json) */
export function countAnyway(s: State, conversationId: ID): boolean {
  const list = s.personalSetup?.[s.me]?.countMails;
  return !!list?.length && list.includes(conversationId);
}

/**
 * Zählt eine Konversation nicht, obwohl sie nicht abgehakt ist – warum? Nur die Ableitungen, die ein Mensch nicht
 * sieht (Alter, Beginn mit berg:work); abgehakte, eigene und gesendete erklärt die Zeile selbst. `at` = Beginn bzw.
 * Frist, für den Text. Gilt nur, wenn keine Nachricht der Konversation offen zählt.
 */
export function conversationSettledWhy(s: State, mails: readonly MailMessage[]): { why: "old" | "beforeStart"; at: string } | null {
  let why: "old" | "beforeStart" | null = null;
  for (const m of mails) {
    const w = mailNotOpenWhy(m, s);
    if (w === null) return null;
    if (w === "old" || w === "beforeStart") why = why === "beforeStart" ? why : w;
  }
  if (!why) return null;
  if (why === "beforeStart") return { why, at: bergworkStart(s)! };
  const limit = new Date();
  limit.setMonth(limit.getMonth() - oldMailMonths(s));
  return { why, at: limit.toISOString() };
}

const ownAddressCache = new WeakMap<object, Map<ID, { email: string; mine: Set<string>; boxes: Map<ID, string> }>>();
const myEmailCache = new WeakMap<object, { me: ID; email: string }>();
/** Adresse meines Kontos, je Personenliste einmal nachgesehen (`fromOwnAddress` fragt je Mail) */
function myEmail(s: State): string {
  let hit = myEmailCache.get(s.people);
  if (hit?.me !== s.me) myEmailCache.set(s.people, (hit = { me: s.me, email: s.people.find((p) => p.id === s.me)?.email?.toLowerCase() ?? "" }));
  return hit!.email;
}
/**
 * Absender ist „eigener Absender“ (zählt nie offen): ich selbst – oder das Postfach, in dem die Nachricht liegt (die dort
 * gesendeten Kopien, z. B. in der Firmenpostfach-Sicht). Rückmeldung 20.11. (Namen geändert): im PERSÖNLICHEN Postfach ist das Firmenpostfach
 * (info@) kein eigener Absender – leitet Jonas eine Mail aus info@ an mich weiter und hakt sie in info@ ab, ist sie bei
 * mir offen (Abhaken gilt je Postfach). Bis 0.1.14 zählte jedes Postfach des Unternehmens als eigener Absender.
 */
export function fromOwnAddress(s: State, mail: MailMessage): boolean {
  const from = mail.from?.email?.toLowerCase();
  if (!from) return false;
  let byMe = ownAddressCache.get(s.mailboxes);
  if (!byMe) ownAddressCache.set(s.mailboxes, (byMe = new Map()));
  const email = myEmail(s);
  let own = byMe.get(s.me);
  // neu nur bei anderen Postfächern oder meiner geänderten Adresse, nicht bei jeder Änderung an einer anderen Person
  if (own?.email !== email) {
    own = { email, mine: myAddresses(s), boxes: new Map(s.mailboxes.filter((b) => b.address).map((b) => [b.id, b.address.toLowerCase()])) };
    byMe.set(s.me, own);
  }
  return own!.mine.has(from) || own!.boxes.get(mail.mailboxId) === from;
}

/** Meine Adressen: Person (Konto) und eigenes persönliches Postfach */
function myAddresses(s: State): Set<string> {
  const out = new Set<string>();
  const mine = myEmail(s);
  if (mine) out.add(mine);
  for (const b of s.mailboxes) if (b.kind === "personal" && b.ownerId === s.me && b.address) out.add(b.address.toLowerCase());
  return out;
}

/**
 * Zählregel Schritt 4 – automatisch eigener Punkt: eingehende Weiterleitung (WG:/FW:/Fwd:) von einer Kollegin bzw.
 * einem Kollegen, ich stehe direkt in „An“ und war vorher an der Konversation nicht beteiligt (keine frühere Nachricht
 * von mir, an mich oder in meinem Postfach). Dann ist es ein neuer Auftrag, nicht nur ein weiterer Stand.
 */
export function derivedOwnItem(s: State, m: MailMessage): boolean {
  if (m.direction !== "in" || m.isDraft || !/^\s*(WG|FW|FWD)\s*:/i.test(m.subject)) return false;
  const from = m.from?.email?.toLowerCase();
  // von einem Kollegen – oder aus einem Postfach des Unternehmens (info@: ein Kollege leitet aus dem Firmenpostfach weiter)
  const companyBox = s.mailboxes.some((b) => b.kind !== "personal" && b.address?.toLowerCase() === from) || companyInboxAddress(s) === from;
  if (!from || (!companyBox && !s.people.some((p) => p.id !== s.me && p.email?.toLowerCase() === from))) return false;
  const mine = myAddresses(s);
  if (!m.to.some((a) => mine.has(a.email.toLowerCase()))) return false;
  const myBox = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)?.id;
  const conv = mailIndex(s)?.byConversation.get(m.conversationId) ?? s.mails.filter((x) => x.conversationId === m.conversationId);
  const at = new Date(m.date).getTime();
  return !conv.some(
    (x) =>
      x.id !== m.id &&
      new Date(x.date).getTime() < at &&
      (mine.has(x.from?.email?.toLowerCase() ?? "") || x.to.some((a) => mine.has(a.email.toLowerCase())) || x.cc.some((a) => mine.has(a.email.toLowerCase())) || (!!myBox && x.mailboxId === myBox && !x.shared)),
  );
}

/** Eigener offener Punkt? Die Wahl des Menschen (Leser-Menü, gespeichert an der Nachricht) schlägt die Ableitung. */
export function isOwnItem(s: State, m: MailMessage): boolean {
  if (m.item) return m.item === "own";
  return derivedOwnItem(s, m);
}

/** Zählschlüssel einer Mail: ihre Konversation – oder die Nachricht selbst, wenn sie ein eigener Punkt ist */
export function openItemKey(s: State, m: MailMessage): string {
  return isOwnItem(s, m) ? `${m.conversationId}#${m.id}` : m.conversationId;
}

/**
 * Offene Mail-Punkte – die eine Zählfunktion für Projekte, Listen und Posteingang: Konversationen mit ≥ 1 offener
 * eingehender Mail (Antworten/Weiterleitungen derselben Konversation = 1), eigene Punkte (Schritt 4–5) extra.
 */
export function openMailCount(s: State, mails: Iterable<MailMessage>): number {
  return openMailItems(s, mails).size;
}

/** Offene Mail-Punkte mit ihren offenen Nachrichten (Zählschlüssel → Nachrichten) – die Quelle von `openMailCount` */
export function openMailItems(s: State, mails: Iterable<MailMessage>): Map<string, MailMessage[]> {
  const out = new Map<string, MailMessage[]>();
  for (const m of mails) {
    if (!isOpenMail(m, s)) continue;
    const k = openItemKey(s, m);
    const list = out.get(k);
    if (list) list.push(m);
    else out.set(k, [m]);
  }
  return out;
}

/** Zählen unbearbeitete Mails für mich als offene Arbeit? (Einstellung „Mails zählen als offene Arbeit“) */
export const mailsCountAsOpen = (s: State) => behaviorOn(s, MAILS_COUNT_AS_OPEN);

function isTrashed(mail: MailMessage) {
  return mail.folderId.endsWith(":trash");
}

/** Postfächer, die ein Benutzer sieht: eigenes + Firmenpostfach (sofern in Bergwork für ihn freigegeben) */
export function myMailboxIds(s: State, userId = s.me): ID[] {
  return s.mailboxes.filter((m) => m.ownerId === userId || (m.kind === "shared" && seesMailbox(s, m.id, userId))).map((m) => m.id);
}

export function personalMailboxId(s: State, userId = s.me): ID {
  // Ohne eigenes Postfach (Mail nicht gelesen, keine Exchange-Lizenz, halber Zustand): leer statt Absturz der Hülle
  return s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === userId)?.id ?? "";
}

/** Mails eines Projekts (über die Konversationsbindung), ohne Kopie */
function projectMails(s: State, projectId: ID): readonly MailMessage[] {
  const ix = mailIndex(s);
  if (ix) return ix.byProject.get(projectId) ?? NONE;
  return s.mails.filter((m) => s.conversations[m.conversationId] === projectId);
}

export interface OpenCount {
  tasks: number;
  waiting: number;
  mails: number;
  /** Termine des Projekts, die jetzt zählen – an ihrem Tag (Einstellung `eventCount`), nicht vorbei, nicht abgehakt (persönlich: eigene, nicht abgesagt) */
  events: number;
  total: number;
}

type OpenBase = Omit<OpenCount, "events" | "total">;

/**
 * Personenkreis der Projektleiste (Rückmeldung 24.11.2026: „Alle“ so gliedern wie „Meine“):
 * `personal` = ich („Meine“), `person:<ID>` = was diese Person unter „Meine“ sieht, soweit es geteilt ist (Aufgaben,
 * ihre laufende Zeit, geteilte Projektmails, Projekttermine im sichtbaren Kalender – nie ihr eigenes Postfach),
 * `company` = alle zusammen samt offener Aufgaben ohne Zuständige.
 */
export type Circle = Scope | `person:${ID}`;
export const personCircle = (id: ID): `person:${ID}` => `person:${id}`;
/** Person eines Personenkreises (`person:<ID>`), sonst null */
export const circlePerson = (c: Circle): ID | null => (c.startsWith("person:") ? c.slice(7) : null);

/**
 * DIE Offen-Zahl eines Projekts (Projektleiste, Übersicht, Schnittstelle, „Meine“-Gruppen): offene Aufgaben +
 * unbearbeitete Mails + Termine an ihrem Tag (persönlich: nur eigene). `tasks` = handlungsfähige,
 * `waiting` = solche in einem Status mit „Projekt wartet“ (zählen nicht in `total`).
 */
export function openCountOf(s: State, projectId: ID, scope: Circle, now = new Date()): OpenCount {
  const base = openBaseOf(s, projectId, scope);
  // Start: Termine noch nicht geparst – Zahl aus dem Auszug
  const events = fromDigest<number>(s, digestKey.openEvents(projectId, scope), "events") ?? openEventsOf(s, projectId, scope, now).length;
  return { tasks: base.tasks, waiting: base.waiting, mails: base.mails, events, total: base.tasks + base.mails + events };
}

/** Aufgaben- und Mail-Teil der Offen-Zahl (gemerkt bzw. aus dem Auszug) – Termine rechnet `openCountOf` je Aufruf dazu (zeitabhängig) */
export function openBaseOf(s: State, projectId: ID, scope: Circle): OpenBase {
  // Start: Mails noch nicht geparst – gespeicherter Auszug (domain/digest.ts; nur „Meine“ und „Alle“)
  const early = circlePerson(scope) ? undefined : fromDigest<OpenBase>(s, digestKey.openCount(projectId, scope));
  if (early) return early;
  // Tag im Schlüssel: „Warten abgelaufen“ hängt am Datum
  return remember(s, projectId, `open|${scope}|${localDay(new Date())}`, () => openCountRaw(s, projectId, scope));
}

function openCountRaw(s: State, projectId: ID, scope: Circle): OpenBase {
  const items = openItemsOf(s, projectId, scope);
  return { tasks: items.tasks.length, waiting: items.waiting.length, mails: items.mails.size };
}

/** Was hinter der Offen-Zahl eines Projekts steht (Aufgaben/Mails; Termine: `openEventsOf`) – Quelle von `openBaseOf` */
export interface OpenItems {
  /** handlungsfähig bzw. Warten abgelaufen */
  tasks: Task[];
  /** offen in einem Status, der das Projekt parkt (zählt nicht, nur „wartet“) */
  waiting: Task[];
  /** offene Mail-Punkte (`openMailItems`) */
  mails: Map<string, MailMessage[]>;
}

/** Einträge hinter der Offen-Zahl (ohne Termine): dieselbe Auswahl wie die Zahl, jetzt gerechnet (nicht gemerkt) */
export function openItemsOf(s: State, projectId: ID, scope: Circle): OpenItems {
  const who = circlePerson(scope);
  const out: OpenItems = { tasks: [], waiting: [], mails: new Map() };
  for (const t of liveTasks(s, projectId)) {
    if (who ? !countsFor(s, t, who) : scope !== "company" && !countsFor(s, t)) continue;
    if (!isOpenTask(s, t)) continue;
    if (taskFlag(s, t, "actionable") || waitExpired(s, t)) out.tasks.push(t);
    else if (taskFlag(s, t, "parksProject")) out.waiting.push(t);
  }
  if (mailsCountAsOpen(s)) out.mails = who ? openMailItems(s, sharedMailsOf(s, projectId, who).filter((m) => isOpenFor(s, m, who))) : openMailItems(s, projectMailsFor(s, projectId, scope === "company" ? "company" : "personal"));
  return out;
}

/** Geteilte Projektmails (Kopien im Projektordner), die diese Person im Projektteam sieht – und ich auch */
function sharedMailsOf(s: State, projectId: ID, who: ID): readonly MailMessage[] {
  if (!seesShares(s, projectId, who) || !seesShares(s, projectId)) return NONE;
  const share = shareBoxId(projectId);
  return projectMails(s, projectId).filter((m) => m.mailboxId === share);
}

/** Offen für diese Person: offen (Zählregel) und nicht von ihr selbst geschrieben */
function isOpenFor(s: State, m: MailMessage, who: ID): boolean {
  const from = m.from?.email?.toLowerCase();
  const own = s.people.find((p) => p.id === who)?.email?.toLowerCase();
  return isOpenMail(m, s) && !(own && from === own);
}

/**
 * Projektmails, die in einem Bereich zählen – dieselbe Auswahl für Projektleiste, „Meine“-Gruppe und Reiter Mail
 * (`mailTabCount`): persönlich das eigene Postfach, Unternehmen alle eigenen samt Firmenpostfach; geteilte
 * Projektmails (Kopien) zählen mit, wenn man das Original nicht selbst hat (domain/mail-share.ts).
 */
export function projectMailsFor(s: State, projectId: ID, scope: "personal" | "company"): MailMessage[] {
  const boxes = [...(scope === "company" ? ownBoxes(s) : [personalMailboxId(s)]), shareBoxId(projectId)];
  return projectMails(s, projectId).filter((m) => boxes.includes(m.mailboxId) && showsCopy(s, m));
}

// ---------------------------------------------------------------- Termine in der Offen-Zahl

const eventsByProjectCache = new WeakMap<object, Map<ID, CalendarEvent[]>>();
function projectEvents(s: State, projectId: ID): readonly CalendarEvent[] {
  const list = s.events ?? NONE;
  let ix = eventsByProjectCache.get(list);
  if (!ix) {
    ix = new Map();
    for (const e of list) if (e.projectId) (ix.get(e.projectId) ?? ix.set(e.projectId, []).get(e.projectId)!).push(e);
    eventsByProjectCache.set(list, ix);
  }
  return ix.get(projectId) ?? NONE;
}

/** Mein Termin: in meinem Kalender (ich organisiere oder bin eingeladen) und nicht abgesagt */
export function isMyEvent(s: State, e: CalendarEvent) {
  return e.ownerId === s.me && e.response !== "declined";
}

// Variante B (Rückmeldung 21.11.: Variante B): Ein Termin zählt an seinem Tag – ab 0:00 seines ersten Tags, bis er
// vorbei oder abgehakt ist. Vorher ist er geplant: Die Projektzeile zeigt dann das Datum, „Meine“ die Gruppe „Geplant“.
// Persönlich umstellbar auf „ab dem Vortag“ und „sofort“ (bis 0.1.16: zählt ab dem Anlegen).

export type EventCountMode = "day" | "eve" | "now";

/** Ab wann ein Termin in der Offen-Zahl zählt (persönliche Einstellung, Standard „an seinem Tag“) */
export const eventCountMode = (s: State, userId: ID = s.me): EventCountMode => s.personalSetup?.[userId]?.eventCount ?? "day";

/** Zählt dieses Vorkommen schon (sein Tag bzw. Vortag ist da)? */
function countsYet(occ: CalendarEvent, now: Date, mode: EventCountMode): boolean {
  if (mode === "now") return true;
  const from = new Date(occ.start);
  from.setHours(0, 0, 0, 0);
  if (mode === "eve") from.setDate(from.getDate() - 1);
  return now.getTime() >= from.getTime();
}

/** Erstes nicht abgehaktes Vorkommen, das noch nicht vorbei ist (abgehakte Vorkommen einer Serie überspringen) */
function nextOpen(e: CalendarEvent, now: Date): CalendarEvent | null {
  let occ = currentOccurrence(e, now);
  for (let i = 0; occ?.doneAt && e.recurrence && i < 12; i += 1) occ = currentOccurrence(e, new Date(occ.end));
  return occ && !occ.doneAt ? occ : null;
}

const startMs = (e: CalendarEvent) => new Date(e.start).getTime();

/**
 * Termine als Zähl-Einheiten: ein Einzeltermin für sich, eine Serie samt gelösten Vorkommen (und den einzeln gelieferten
 * Vorkommen eines Outlook-Musters) als eine. Je Einheit das aktuelle Vorkommen – das erste, das noch nicht vorbei ist
 * (domain/recurrence.ts; abgehakt zählt es bis zu seinem Ende nicht) – und das nächste offene (für Datum und „Geplant“).
 */
function eventUnits(list: readonly CalendarEvent[], now: Date): { current: CalendarEvent | null; next: CalendarEvent | null }[] {
  const out: { current: CalendarEvent | null; next: CalendarEvent | null }[] = [];
  let series: Map<ID, { current: CalendarEvent | null; next: CalendarEvent | null }> | null = null;
  const earlier = (a: CalendarEvent | null, b: CalendarEvent | null) => (!a ? b : !b ? a : startMs(b) < startMs(a) ? b : a);
  for (const e of list) {
    const current = currentOccurrence(e, now);
    if (!current) continue;
    const next = current.doneAt ? nextOpen(e, now) : current;
    const key = e.recurrence ? e.id : e.seriesId;
    if (!key) {
      out.push({ current, next });
      continue;
    }
    series ??= new Map();
    const prev = series.get(key);
    series.set(key, prev ? { current: earlier(prev.current, current), next: earlier(prev.next, next) } : { current, next });
  }
  if (series) out.push(...series.values());
  return out;
}

/** Zählt die Einheit jetzt (aktuelles Vorkommen offen und sein Tag – bzw. der Vortag – ist da)? */
const unitCounts = (u: { current: CalendarEvent | null }, now: Date, mode: EventCountMode): u is { current: CalendarEvent } =>
  !!u.current && !u.current.doneAt && countsYet(u.current, now, mode);

/** Termine eines Projekts, die in der Offen-Zahl stehen (persönlich: meine; Unternehmen: alle nicht abgesagten, je Besprechung einmal) */
export function openEventsOf(s: State, projectId: ID, scope: Circle, now = new Date()): CalendarEvent[] {
  const all = projectEvents(s, projectId);
  if (!all.length) return [];
  const who = circlePerson(scope);
  const mode = eventCountMode(s, who ?? s.me);
  const counted = (list: readonly CalendarEvent[]) => eventUnits(list, now).filter((u) => unitCounts(u, now, mode)).map((u) => u.current!);
  if (scope === "personal") return counted(all.filter((e) => isMyEvent(s, e)));
  return onePerMeeting(counted(circleEvents(s, projectId, scope)));
}

/** Je Besprechung einmal (dieselbe Besprechung steht in mehreren Kalendern) */
function onePerMeeting(list: CalendarEvent[]): CalendarEvent[] {
  const seen = new Set<string>();
  return list.filter((e) => {
    const k = `${e.title}|${e.start}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

/**
 * Projekttermine eines Personenkreises aus den Kalendern, die ich sehe: „Alle“ jeder nicht abgesagte, eine Person
 * die, in deren Kalender sie stehen (freigegeben) oder zu denen sie eingeladen ist (Zuordnung steht in den
 * Projektdaten). Ihren übrigen Kalender kennt die App nicht.
 */
function circleEvents(s: State, projectId: ID, scope: Circle): readonly CalendarEvent[] {
  const all = projectEvents(s, projectId);
  if (scope === "personal") return all.filter((e) => isMyEvent(s, e));
  const who = circlePerson(scope);
  if (!who) return all.filter((e) => e.response !== "declined");
  const mail = s.people.find((p) => p.id === who)?.email?.toLowerCase();
  return all.filter((e) => (e.ownerId === who ? e.response !== "declined" : e.attendeeIds.includes(who) && (!mail || e.responses?.[mail] !== "declined")));
}

/** Nächster eigener offener Termin eines Projekts, der noch nicht zählt (Datum in der Projektzeile, Gruppe „Geplant“) */
export function nextEventOf(s: State, projectId: ID, now = new Date(), scope: Circle = "personal"): CalendarEvent | null {
  const all = projectEvents(s, projectId);
  if (!all.length) return null;
  const mode = eventCountMode(s, circlePerson(scope) ?? s.me);
  let best: CalendarEvent | null = null;
  for (const u of eventUnits(circleEvents(s, projectId, scope), now)) {
    // zählt das aktuelle Vorkommen schon, steht der Termin in der Zahl – nicht noch einmal als Datum
    if (unitCounts(u, now, mode) || !u.next) continue;
    if (!best || startMs(u.next) < startMs(best)) best = u.next;
  }
  return best;
}

/** Spätestens zur nächsten Mitternacht neu rechnen (Tageswechsel; „Warten abgelaufen“ und gemerkte Werte hängen am Tag) */
export function nextMidnight(now = new Date()): number {
  const d = new Date(now);
  d.setHours(24, 0, 0, 0);
  return d.getTime();
}

const countChangeMemo = new WeakMap<readonly CalendarEvent[], { from: number; until: number }>();

/**
 * Nächster Zeitpunkt (ms), an dem sich Termin-Zahlen ändern können: Ende des aktuellen Vorkommens eines Projekttermins
 * (danach zählt er nicht mehr bzw. das nächste Vorkommen der Serie), spätestens die nächste Mitternacht. Für den
 * Zeitgeber der Projektleiste und den Tagesstempel im Startauszug (domain/digest.ts).
 */
export function nextEventCountChange(s: State, now = new Date()): number {
  const t = now.getTime();
  const list = s.events ?? NONE;
  const hit = countChangeMemo.get(list);
  if (hit && t >= hit.from && t < hit.until) return hit.until;
  let until = nextMidnight(now);
  for (const e of list) {
    if (!e.projectId) continue;
    const occ = currentOccurrence(e, now);
    if (!occ) continue;
    const end = new Date(occ.end).getTime();
    if (end > t && end < until) until = end;
  }
  countChangeMemo.set(list, { from: t, until });
  return until;
}

export function localDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export type PersonalGroup = "active" | "planned" | "waiting" | "done" | "none";

/** Liegt alles Offene in Status mit „Projekt wartet“? (leer = nein) */
function allParked(s: State, open: readonly Task[]) {
  return open.length > 0 && open.every((t) => taskFlag(s, t, "parksProject") && !waitExpired(s, t));
}

/**
 * Warum steht ein Projekt unter „Meine“ in seiner Gruppe? Die eine Begründung für Gruppe, Tooltip der Projektzeile und
 * Protokoll (Rückmeldung 24.11.2026: „Ableitungen sichtbar“). `personalGroup` ist ihre Gruppe.
 * - `clock`: eigene Uhr läuft im Projekt (an `taskId`)
 * - `tasks`: eigene handlungsfähige Aufgaben (zugewiesen bzw. über die Rolle), `taskId` = die erste
 * - `new`: heute selbst angelegte Aufgaben ohne Zuständige
 * - `mails`: offene Mails im eigenen Postfach (bzw. geteilte Projektkopie), `conversationId` = die erste
 * - `open`: eigene offene Aufgaben in einem Status, der weder handlungsfähig ist noch das Projekt parkt
 * - `event` / `planned`: eigener Termin zählt jetzt bzw. nur spätere
 * - `parked`: alles eigene Offene parkt das Projekt (`bucketId` = Status der ersten)
 * - `nothing`: beteiligt, nichts offen; `past`: nur frühere eigene Termine; `manual`: Projekt von Hand erledigt (#141);
 *   `none`: nie beteiligt
 * - `start`: Gruppe aus dem Startauszug (Mails noch nicht geparst), Begründung folgt nach dem Parsen
 */
export type GroupWhy =
  | { group: "active"; why: "clock"; taskId?: ID }
  | { group: "active"; why: "tasks" | "new" | "open"; n: number; taskId: ID }
  | { group: "active"; why: "mails"; n: number; conversationId: ID }
  | { group: "active"; why: "event" }
  | { group: "planned"; why: "planned" }
  | { group: "waiting"; why: "parked"; n: number; bucketId: ID }
  | { group: "done"; why: "nothing" | "past" | "manual" }
  | { group: "none"; why: "none" }
  | { group: PersonalGroup; why: "start" };

const WHY_EVENT: GroupWhy = { group: "active", why: "event" };
const WHY_PLANNED: GroupWhy = { group: "planned", why: "planned" };
const WHY_PAST: GroupWhy = { group: "done", why: "past" };
const WHY_MANUAL: GroupWhy = { group: "done", why: "manual" };
const WHY_START = new Map<PersonalGroup, GroupWhy>((["active", "planned", "waiting", "done", "none"] as const).map((g) => [g, { group: g, why: "start" }]));

/**
 * Persönliche Relevanz: aktiv (eigene handlungsfähige Aufgabe, offene Mail, Termin an seinem Tag oder sonst Offenes),
 * geplant (sonst nichts offen, nur spätere eigene Termine), wartend (alles eigene Offene parkt das Projekt), done =
 * „Nichts offen“ (beteiligt, aber nichts Offenes für mich), none (nie beteiligt). Laufende eigene Zeit macht das
 * Projekt immer aktiv. Grund: `personalWhy`.
 */
export function personalGroup(s: State, projectId: ID, now = new Date()): PersonalGroup {
  return personalWhy(s, projectId, now).group;
}

/** Gruppe unter „Meine“ mit Grund (`GroupWhy`) */
export function personalWhy(s: State, projectId: ID, now = new Date()): GroupWhy {
  // eigene laufende Zeit: hier wird gerade gearbeitet (Rückmeldung 23.11.2026: eine neu angelegte und gestartete
  // Aufgabe landete unter „Erledigt“)
  const clock = openActivity(s, s.me);
  if (clock?.projectId === projectId) return { group: "active", why: "clock", ...(clock.taskId ? { taskId: clock.taskId } : {}) };
  const base = personalBaseWhy(s, projectId);
  // von Hand erledigt (fürs Team, domain/project-done.ts): „Nichts offen“, auch wenn danach Neues kam (das zeigt
  // `newSinceDone` dezent an); nie beteiligt bleibt nie beteiligt
  if (project(s, projectId)?.manualDone?.on) return base.group === "none" && myEventsState(s, projectId, now) === "none" ? base : WHY_MANUAL;
  if (base.group === "active" || base.group === "waiting") return base;
  // eigene Termine: einer, der heute zählt, macht das Projekt aktiv, spätere „geplant“, nur vergangene „früher beteiligt“
  // („Wartet“ bleibt: dort liegt alles Offene bewusst beim Gegenüber, der Termin steht trotzdem in der Zahl bzw. als Datum)
  const mine = myEventsState(s, projectId, now);
  if (mine === "ahead") return WHY_EVENT;
  if (mine === "planned") return WHY_PLANNED;
  return base.group === "none" && mine === "past" ? WHY_PAST : base;
}

export type MyEvents = "ahead" | "planned" | "past" | "none";

/** Eigene Termine eines Projekts: einer zählt jetzt, nur spätere offene, nur vergangene/abgehakte, keine (Start: Auszug) */
export function myEventsState(s: State, projectId: ID, now = new Date()): MyEvents {
  const early = fromDigest<MyEvents>(s, digestKey.myEvents(projectId), "events");
  if (early) return early;
  const mine = projectEvents(s, projectId).filter((e) => isMyEvent(s, e));
  if (!mine.length) return "none";
  const mode = eventCountMode(s);
  const units = eventUnits(mine, now);
  if (units.some((u) => unitCounts(u, now, mode))) return "ahead";
  return units.some((u) => u.next) ? "planned" : "past";
}

/** Gruppe nur aus Aufgaben und Mails (gemerkt bzw. aus dem Auszug) – Termine rechnet `personalGroup` dazu */
export function personalGroupBase(s: State, projectId: ID): PersonalGroup {
  return personalBaseWhy(s, projectId).group;
}

function personalBaseWhy(s: State, projectId: ID): GroupWhy {
  const early = fromDigest<PersonalGroup>(s, digestKey.personalGroup(projectId));
  if (early) return WHY_START.get(early) ?? WHY_START.get("active")!;
  const day = localDay(new Date());
  return remember(s, projectId, `personal|${day}`, () => personalWhyRaw(s, projectId, day));
}

/**
 * Zählt die Aufgabe für mich unter „Meine“? Zugewiesen bzw. über die Rolle (`countsFor`) – und eine heute selbst
 * angelegte ohne Zuständige (Board „Neue Aufgabe“, Rückmeldung 23.11.2026). Ältere selbst angelegte ohne Zuständige zählen
 * nicht mehr: Seit Planner `createdBy` liefert (0.1.21), wären das alle Aufgaben, die das eigene Gerät je angelegt hat,
 * auch die aus Vorlagen – das Projekt bliebe nach dem Abhaken der einzigen eigenen Aufgabe aktiv (Rückmeldung 24.11.2026).
 * Fremde ohne Zuständige zählen weiter nur über die Rolle (Rückmeldung 12.11.: opt-in).
 */
export function ownTask(s: State, t: Task, userId: ID = s.me, day = localDay(new Date())): boolean {
  return countsFor(s, t, userId) || newUnassigned(t, userId, day);
}

function newUnassigned(t: Task, userId: ID, day: string): boolean {
  return isUnassigned(t) && (t.createdBy ?? t.history?.[0]?.by) === userId && !!t.createdAt && localDay(new Date(t.createdAt)) === day;
}

function personalWhyRaw(s: State, projectId: ID, day: string): GroupWhy {
  const tasks = liveTasks(s, projectId);
  const assigned: Task[] = [];
  const fresh: Task[] = [];
  for (const t of tasks) {
    if (countsFor(s, t)) assigned.push(t);
    else if (newUnassigned(t, s.me, day)) fresh.push(t);
  }
  const box = personalMailboxId(s);
  const share = shareBoxId(projectId);
  const myMails = projectMails(s, projectId).filter((m) => m.mailboxId === box || (m.mailboxId === share && showsCopy(s, m)));
  if (!assigned.length && !fresh.length && !myMails.length) return { group: "none", why: "none" };
  const now = new Date();
  const doing = assigned.filter((t) => isActionable(s, t, now));
  if (doing.length) return { group: "active", why: "tasks", n: doing.length, taskId: doing[0]!.id };
  const freshOpen = fresh.filter((t) => isActionable(s, t, now));
  if (freshOpen.length) return { group: "active", why: "new", n: freshOpen.length, taskId: freshOpen[0]!.id };
  if (mailsCountAsOpen(s)) {
    const open = myMails.filter((m) => isOpenMail(m, s));
    if (open.length) return { group: "active", why: "mails", n: openMailCount(s, open), conversationId: open[0]!.conversationId };
  }
  const open = [...assigned, ...fresh].filter((t) => isOpenTask(s, t));
  if (allParked(s, open)) return { group: "waiting", why: "parked", n: open.length, bucketId: open[0]!.bucketId };
  if (open.length) return { group: "active", why: "open", n: open.length, taskId: open[0]!.id };
  return { group: "done", why: "nothing" };
}

/** Läuft im Projekt gerade Zeit (Stempeluhr)? Mit `userId` nur die dieser Person, sonst die von irgendwem im Team */
export function timeRunsIn(s: State, projectId: ID, userId?: ID): boolean {
  if (openActivity(s, userId ?? s.me)?.projectId === projectId) return true;
  if (userId) return false;
  const ix = activityIndex(s);
  if (ix) {
    for (const a of ix.open.values()) if (a.projectId === projectId) return true;
    return false;
  }
  return s.activities.some((a) => !a.end && a.projectId === projectId);
}

// ---------------------------------------------------------------- Gruppen für „Alle“ und eine Person

/**
 * Gruppe in der Projektleiste unter „Alle“ bzw. einer Person – wie „Meine“ (aktiv, geplant, wartet, nichts offen), dazu
 * „Erledigt“ als Eigenschaft des Projekts (alle Aufgaben erledigt oder von Hand erledigt) und das Archiv. „Nichts
 * offen“ = im Kreis hat gerade keiner etwas offen; ein Projekt ohne Aufgaben ist nie „Erledigt“ (Rückmeldung 24.11.2026:
 * die Rechnung hat vielleicht nie jemand als Aufgabe angelegt). Unter „Alle“ hat jedes Projekt einen Platz, unter einer
 * Person nur die, an denen sie beteiligt ist („none“ wie unter „Meine“). Laufende Zeit im Kreis: immer aktiv.
 */
export type CircleGroup = "active" | "planned" | "waiting" | "nothing" | "done" | "none" | "archived";

export function circleGroup(s: State, p: Project, scope: Exclude<Circle, "personal">, now = new Date()): CircleGroup {
  if (p.archived) return "archived";
  const who = circlePerson(scope);
  if (timeRunsIn(s, p.id, who ?? undefined)) return "active";
  const base = circleGroupBase(s, p.id, scope);
  const events = circleEventsState(s, p.id, scope, now);
  if (projectFinished(s, p)) return who && base === "none" && events === "none" ? "none" : "done";
  if (base === "active" || base === "waiting") return base;
  if (events === "ahead") return "active";
  if (events === "planned") return "planned";
  return base === "none" && who && events === "none" ? "none" : "nothing";
}

/** Erledigt als Eigenschaft des Projekts: von Hand (#141) oder Aufgaben vorhanden und alle erledigt */
function projectFinished(s: State, p: Project): boolean {
  return !!p.manualDone?.on || remember(s, p.id, `company|${localDay(new Date())}`, () => companyGroupRaw(s, p)) === "done";
}

/** Termine eines Kreises (wie `myEventsState`; „Alle“ beim Start aus dem Auszug) */
export function circleEventsState(s: State, projectId: ID, scope: Exclude<Circle, "personal">, now = new Date()): MyEvents {
  const early = scope === "company" ? fromDigest<MyEvents>(s, digestKey.allEvents(projectId), "events") : undefined;
  if (early) return early;
  // gemerkt bis zur nächsten Änderung durch die Uhr (Ende eines Termins, Mitternacht): die Leiste fragt bei jedem
  // Zeichnen alle Projekte, „Alle“ mit den Terminen des ganzen Teams samt Serien
  // nur übernommene Zustände (Indexe vorhanden) – Entwürfe und Tests ändern Termine an Ort und Stelle
  if (!taskIndex(s)) return circleEventsRaw(s, projectId, scope, now);
  const memo = eventStateMemo(s, now);
  const key = `${scope}|${projectId}`;
  const hit = memo.get(key);
  if (hit) return hit;
  const value = circleEventsRaw(s, projectId, scope, now);
  memo.set(key, value);
  return value;
}

const eventStateRoot = new WeakMap<readonly CalendarEvent[], { people: unknown; setup: unknown; from: number; until: number; map: Map<string, MyEvents> }>();
function eventStateMemo(s: State, now: Date): Map<string, MyEvents> {
  const list = s.events ?? NONE;
  const t = now.getTime();
  const e = eventStateRoot.get(list);
  if (e && e.people === s.people && e.setup === s.personalSetup && t >= e.from && t < e.until) return e.map;
  const fresh = { people: s.people, setup: s.personalSetup, from: t, until: nextEventCountChange(s, now), map: new Map<string, MyEvents>() };
  eventStateRoot.set(list, fresh);
  return fresh.map;
}

function circleEventsRaw(s: State, projectId: ID, scope: Exclude<Circle, "personal">, now: Date): MyEvents {
  const list = circleEvents(s, projectId, scope);
  if (!list.length) return "none";
  const mode = eventCountMode(s, circlePerson(scope) ?? s.me);
  const units = eventUnits(list, now);
  if (units.some((u) => unitCounts(u, now, mode))) return "ahead";
  return units.some((u) => u.next) ? "planned" : "past";
}

/** Gruppe eines Kreises nur aus Aufgaben und Mails (gemerkt; „Alle“ beim Start aus dem Auszug) */
export function circleGroupBase(s: State, projectId: ID, scope: Exclude<Circle, "personal">): "active" | "waiting" | "nothing" | "none" {
  const early = scope === "company" ? fromDigest<"active" | "waiting" | "nothing" | "none">(s, digestKey.allGroup(projectId)) : undefined;
  if (early) return early;
  return remember(s, projectId, `circle|${scope}|${localDay(new Date())}`, () => circleGroupRaw(s, projectId, scope));
}

function circleGroupRaw(s: State, projectId: ID, scope: Exclude<Circle, "personal">): "active" | "waiting" | "nothing" | "none" {
  const who = circlePerson(scope);
  // eine Person: dieselben Aufgaben wie unter ihrem „Meine“ (zugewiesen bzw. über die Rolle, heute selbst angelegte ohne
  // Zuständige); alle: jede Aufgabe des Projekts
  const tasks = who ? liveTasks(s, projectId).filter((t) => ownTask(s, t, who)) : liveTasks(s, projectId);
  const boxes = who ? null : new Set([...ownBoxes(s), shareBoxId(projectId)]);
  const mails = who ? sharedMailsOf(s, projectId, who) : projectMails(s, projectId).filter((m) => boxes!.has(m.mailboxId) && showsCopy(s, m));
  if (!tasks.length && !mails.length) return "none";
  const openMail = (m: MailMessage) => (who ? isOpenFor(s, m, who) : isOpenMail(m, s));
  if (tasks.some((t) => isActionable(s, t)) || (mailsCountAsOpen(s) && mails.some(openMail))) return "active";
  const open = tasks.filter((t) => isOpenTask(s, t));
  if (allParked(s, open)) return "waiting";
  return open.length ? "active" : "nothing";
}

/** Projekt gilt im Unternehmen als wartend, wenn alles Offene in Status mit „Projekt wartet“ liegt */
export function companyGroup(s: State, p: Project): "active" | "waiting" | "done" | "archived" {
  if (p.archived) return "archived";
  // von Hand erledigt (domain/project-done.ts): bleibt erledigt, bis jemand es zurücknimmt – außer es läuft Zeit
  const g = p.manualDone?.on ? "done" : remember(s, p.id, `company|${localDay(new Date())}`, () => companyGroupRaw(s, p));
  // laufende Zeit: nie „Erledigt“
  return g === "done" && timeRunsIn(s, p.id) ? "active" : g;
}

/**
 * Von Hand erledigt, danach kam Neues und Offenes dazu: offene Aufgaben, die nach dem Häkchen angelegt wurden, und
 * offene Mails (sofern Mails als offen zählen), die danach kamen. 0 = nichts Neues bzw. nicht von Hand erledigt.
 */
export function newSinceDone(s: State, p: Project): number {
  const done = p.manualDone?.on ? p.manualDone : undefined;
  if (!done) return 0;
  const tasks = liveTasks(s, p.id).filter((t) => t.createdAt > done.at && isOpenTask(s, t)).length;
  const mails = mailsCountAsOpen(s) ? projectMails(s, p.id).filter((m) => m.date > done.at && !m.isDraft && showsCopy(s, m) && isOpenMail(m, s)).length : 0;
  return tasks + mails;
}

function companyGroupRaw(s: State, p: Project): "active" | "waiting" | "done" {
  const tasks = liveTasks(s, p.id);
  const open = tasks.filter((t) => isOpenTask(s, t));
  if (tasks.length && !open.length) return "done";
  if (allParked(s, open)) return "waiting";
  return "active";
}

/**
 * Name der Gruppe „Wartet“ in der Projektleiste: immer der Name der Grundart „wartet“ (Unternehmenseinstellung,
 * z. B. „Wartet extern“). Nicht der Statusname eines Projekts – sonst wechselt die Überschrift, sobald sich ein
 * Projekt bewegt, und passt nicht mehr zu den anderen Projekten der Gruppe.
 */
export function waitingGroupLabel(s: State, _projectIds: ID[], _personal: boolean): string {
  return kindLabel("waiting", s);
}

export function visibleProjects(s: State): Project[] {
  return s.projects.filter((p) => !p.archived).sort(compareProjects(s));
}

/** Reihenfolge der Projektlisten: nach angezeigtem Titel – Projekte ohne Nummer reihen sich nach ihrem Namen ein */
export const compareProjects = (s: Pick<State, "setup" | "templates">) => compareTitles(s);

/** Kontakte eines Projekts (Zuordnung oder Rolle) */
export function projectContacts(s: State, projectId: ID) {
  const p = project(s, projectId);
  const roleIds = new Set(p?.roles.flatMap((r) => r.contactIds) ?? []);
  return s.contacts.filter((c) => c.projectIds.includes(projectId) || roleIds.has(c.id));
}

export function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0]!.toUpperCase())
    .join("");
}

