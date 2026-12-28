// Geteilte Projektmails (Kern-Paket A, Rückmeldung 12.11.: das ist ein Kernpunkt): Zuordnen verschiebt eine Mail nur im
// EIGENEN Postfach in den Outlook-Projektordner – Kollegen sehen sie dort nicht. Ohne Admin-Rechte legt Bergwork
// deshalb beim Zuordnen eine Kopie als .eml (Graph `GET /me/messages/{id}/$value`) mit einem kleinen Index in den
// Projektordner (`.bergwork/mails/`). Alle mit Zugriff auf den Projektordner, die im Projektteam sind, sehen sie im
// Mail-Reiter des Projekts („von <Person> zugeordnet“), können sie erledigen und aus dem eigenen Postfach beantworten.
//
// Im Zustand ist eine Kopie eine normale Nachricht in einem gedachten Postfach je Projekt (`share:<Projekt>`) mit
// `shared` (wer, wann, Quelle). Der Zuordner sieht statt der Kopie sein Original (gleiche Quelle bzw. Message-ID);
// ebenso wer dieselbe Mail selbst bekommen hat. Erledigt gilt pro Projekt: Haken an Kopie oder Original setzt beide
// (der Zuordner übernimmt ihn beim Abgleich in sein Postfach). Gelesen bleibt persönlich (nur lokal).

import type { Address, ID, MailMessage, State } from "./types";
import { uid, stableId } from "./id";
import { findIn, rawItems, where } from "./draft";
import { mailIndex, markDerived, memoOn, projectIndex } from "./indexes";
import { seesMailbox, visibleCompanyMailbox } from "./mailbox-access";
import { msId } from "./ms-pruefung";
import { ensurePersonalSetup } from "./personal-setup";
import { isClaim, knownLocks } from "./link-claim";
import { vielleichtPrivat } from "./kennung-umzug";

/** Empfängerteil eines Entwurfs (`DraftInput` aus mail-actions) */
export interface DraftInputLike {
  to: Address[];
  cc: Address[];
}

const SHARE = "share:";
/** Gedachtes Postfach der geteilten Mails eines Projekts */
export const shareBoxId = (projectId: ID) => `${SHARE}${projectId}`;
export const isShareBox = (mailboxId: ID) => mailboxId.startsWith(SHARE);
export const projectOfShareBox = (mailboxId: ID): ID | undefined => (isShareBox(mailboxId) ? mailboxId.slice(SHARE.length) : undefined);

const isTrash = (m: MailMessage) => m.folderId.endsWith(":trash");

/** Unternehmenseinstellung „Projektmails mit dem Projektteam teilen“. Neue Büros bekommen ausdrücklich `false`
 *  (`defaultSetup`, Rückmeldung 22.11.2026: aus, bis extern geteilte Projektordner erkannt werden); in einer
 *  bestehenden Einrichtung ohne Feld (Büros von vor 0.1.18) bleibt es an. Ohne Einrichtung: aus. */
export const sharesProjectMails = (s: Pick<State, "setup">) => !!s.setup && s.setup.shareProjectMails !== false;

/** Konversation bleibt für diese Person „nur für mich“ (bei der Zuordnung gewählt) */
export function isPrivateConversation(s: State, conversationId: ID, userId: ID = s.me): boolean {
  return !!s.personalSetup?.[userId]?.privateMail?.includes(conversationId);
}

/** Unterhaltungen, aus denen die App nichts von selbst ins Projekt legt: „nur für mich“ oder hier nicht sicher bekannt */
export function nichtVonSelbst(s: State): (conversationId: ID) => boolean {
  const unklar = vielleichtPrivat(s);
  return (c) => isPrivateConversation(s, c) || unklar(c);
}

/**
 * Sieht diese Person die geteilten Mails eines Projekts? Projektteam (Leitung + Mitglieder). Gespeichert sind sie im
 * Projektordner – wer keinen Zugriff darauf hat, bekommt sie in Microsoft 365 ohnehin nicht.
 */
export function seesShares(s: State, projectId: ID, userId: ID = s.me): boolean {
  const p = projectIndex(s)?.get(projectId) ?? s.projects.find((x) => x.id === projectId);
  return !!p && (p.ownerId === userId || p.memberIds.includes(userId));
}

/**
 * Nur eigene persönliche Quellen oder das eingerichtete Firmenpostfach, das diese Person in der App sieht (wie der
 * Abruf, graph/pull.ts) und dessen letzte Prüfung nicht gescheitert ist – kein anderes, nur noch bekanntes Postfach,
 * keine neuen Rechte. Exchange prüft die MIME-Anfrage zusätzlich.
 */
export function readableShareSource(s: State, m: MailMessage, userId: ID = s.me): boolean {
  const box = s.mailboxes.find((b) => b.id === m.mailboxId);
  if (m.shared || !box) return false;
  if (box.kind === "personal") return box.ownerId === userId;
  if (visibleCompanyMailbox(s, userId) !== box.id) return false;
  const check = s.graph?.msChecks?.[msId("postfach", box.address)];
  return !check || check.ok || !!check.temp;
}

/**
 * In der App ausdrücklich selbst zugeordnet bzw. geteilt (ab 0.1.65, folgt dem Konto über die persönlichen Einstellungen)
 */
export function isOwnAssigned(s: State, conversationId: ID, userId: ID = s.me): boolean {
  return !!s.personalSetup?.[userId]?.assignedMail?.includes(conversationId);
}

/**
 * Team-Zuordnung der Unterhaltung (`.bergwork/mails.json` ihres Projekts, Schlüssel = Message-ID der Nachrichten oder
 * ihrer Antwort-Header): `by` der frühesten Zuordnung – auch ein Gerät, das sie aus dem Outlook-Ordner nachgetragen hat
 * (seit 0.1.20) – und ob jemand „nur für mich“ gewählt hat (FUND 91).
 */
export function teamAssignment(s: State, conversationId: ID): { by?: ID; private: boolean } {
  const projectId = s.conversations[conversationId];
  const cache = projectId ? s.mailLinks?.[projectId] : undefined;
  const locks = knownLocks(s.mailLinks);
  let best: { by: ID; at: string } | undefined;
  let priv = false;
  for (const m of inConversation(s, conversationId)) {
    if (m.shared) continue;
    for (const k of [m.internetMessageId, ...(m.references ?? [])]) {
      if (!k) continue;
      // gesperrt in irgendeinem Projekt, das dieses Gerät kennt (FUND 94)
      if (locks.has(k)) priv = true;
      const e = cache?.entries[k];
      if (isClaim(locks, k, e) && (!best || e.at < best.at)) best = { by: e.by, at: e.at };
    }
  }
  return { by: best?.by, private: priv };
}

/**
 * Teilt dieses Konto die Firmenpostfach-Mails der Unterhaltung (FUND 89–91)? Nur das Gerät der Person in `by` bzw. wer
 * sie in der App selbst zugeordnet oder geteilt hat; andere Leser des Firmenpostfachs nie. „Nur für mich“ (eigene Wahl
 * oder im Team vermerkt) schlägt alles.
 */
export function sharesCompanyConversation(s: State, conversationId: ID, userId: ID = s.me): boolean {
  if (isPrivateConversation(s, conversationId, userId)) return false;
  const team = teamAssignment(s, conversationId);
  return !team.private && (isOwnAssigned(s, conversationId, userId) || team.by === userId);
}

export function setOwnAssigned(s: State, conversationId: ID, on: boolean, userId: ID = s.me) {
  const own = s.personalSetup?.[userId];
  if (!own && !on) return;
  const list = (own?.assignedMail ?? []).filter((x) => x !== conversationId);
  if (on) list.push(conversationId);
  const target = own ?? ensurePersonalSetup(s, userId);
  if (list.length) target.assignedMail = list;
  else delete target.assignedMail;
}

const isCompanySource = (s: State, m: MailMessage) => s.mailboxes.find((b) => b.id === m.mailboxId)?.kind === "shared";
/** Exemplar im eigenen persönlichen Postfach */
const ownPersonal = (s: State, m: MailMessage, userId: ID = s.me) => { const b = s.mailboxes.find((x) => x.id === m.mailboxId); return b?.kind === "personal" && b.ownerId === userId; };

/** Darf diese Person die Nachricht teilen? Eigenes Postfach immer, Firmenpostfach nur aus selbst zugeordneten Unterhaltungen */
function shareableSource(s: State, m: MailMessage, userId: ID, company?: boolean): boolean {
  if (!readableShareSource(s, m, userId)) return false;
  return !isCompanySource(s, m) || (company ?? sharesCompanyConversation(s, m.conversationId, userId));
}

/** Message-ID einer Nachricht (Graph liefert sie; lokal entstandene bekommen eine stabile eigene) */
export function messageIdOf(s: Pick<State, "company">, m: Pick<MailMessage, "id" | "internetMessageId">): string {
  return m.internetMessageId ?? `<${m.id}@${s.company.domain || "bergwork.local"}>`;
}

/** Nachrichten einer Konversation (Index, sonst Rohsuche – im Entwurf als bearbeitbare Einträge) */
function inConversation(s: State, conversationId: ID): MailMessage[] {
  const ix = mailIndex(s);
  if (ix) return (ix.byConversation.get(conversationId) ?? []).slice();
  return where(s.mails, (m) => m.conversationId === conversationId);
}

/** Geteilte Kopien einer Konversation */
export function copiesOf(s: State, conversationId: ID): MailMessage[] {
  return inConversation(s, conversationId).filter((m) => !!m.shared);
}

/** Ist die Konversation (von irgendwem) mit dem Projektteam geteilt? */
export function isShared(s: State, conversationId: ID, by?: ID): boolean {
  return copiesOf(s, conversationId).some((m) => !by || m.shared!.by === by);
}

/** Kopie einer Nachricht für den Projektordner (`id`: feste ID für erzeugte Beispieldaten) */
export function copyOf(s: State, m: MailMessage, projectId: ID, by: ID, now: Date, id = uid("m")): MailMessage {
  const box = shareBoxId(projectId);
  return {
    id,
    mailboxId: box,
    folderId: `${box}:${m.direction === "in" ? "inbox" : "sent"}`,
    conversationId: m.conversationId,
    direction: m.direction,
    from: m.from,
    replyTo: m.replyTo,
    to: m.to,
    cc: m.cc,
    subject: m.subject,
    body: m.body,
    date: m.date,
    // gelesen ist persönlich: für die anderen ist die Kopie neu
    read: m.direction === "out",
    done: m.done,
    flagged: false,
    attachments: m.attachments.map((a) => ({ id: a.id, name: a.name, mime: a.mime, size: a.size, content: a.content })),
    internetMessageId: messageIdOf(s, m),
    references: m.references,
    // Anhänge legt die Anhangsregel beim Zuordner ab (gleicher Projektordner); Kopien legen nie selbst ab (mail.ts)
    archivedFolderId: m.archivedFolderId,
    shared: { projectId, by, at: now.toISOString(), sourceMailId: m.id, file: `${id}.eml` },
  };
}

/**
 * Message-IDs, die im Projekt schon als Kopie liegen – von wem und aus welcher Unterhaltung auch immer: Exchange vergibt
 * je Postfach eigene Unterhaltungen, dieselbe Mail (An/CC an mehrere im Team) wird nur einmal geteilt
 */
function imProjekt(s: State, projectId: ID): Set<string> {
  const box = shareBoxId(projectId);
  const list = mailIndex(s)?.byMailbox.get(box) ?? where(s.mails, (m) => m.mailboxId === box);
  return new Set(list.filter((m) => m.shared && m.internetMessageId).map((m) => m.internetMessageId!));
}

/**
 * Teilt alle Nachrichten der Konversation aus dem eigenen Postfach (idempotent). Gibt die Zahl neuer Kopien zurück.
 * `company = false`: Firmenpostfach-Mails nicht (die zieht der angekündigte Nachzug nach)
 */
export function shareConversation(s: State, conversationId: ID, userId: ID = s.me, now = new Date(), company = true, after?: string, explicit = false): number {
  const projectId = s.conversations[conversationId];
  if (!projectId || !sharesProjectMails(s) || isPrivateConversation(s, conversationId, userId) || !s.projects.some((p) => p.id === projectId)) return 0;
  let added = 0;
  for (const m of toShare(s, conversationId, projectId, userId, company, undefined, explicit)) {
    if (after && !(m.date > after)) continue;
    m.internetMessageId ??= messageIdOf(s, m);
    s.mails.push(copyOf(s, m, projectId, userId, now, stableId("m-share", `${projectId}|${m.internetMessageId}`)));
    added += 1;
  }
  return added;
}

/** Nachrichten der Konversation, die `shareConversation` kopieren würde (ohne etwas zu ändern) */
function toShare(s: State, conversationId: ID, projectId: ID, userId: ID, withCompany = true, known?: { company: boolean; schon: Set<string> }, explicit = false): MailMessage[] {
  const existing = copiesOf(s, conversationId);
  const schon = known?.schon ?? imProjekt(s, projectId);
  const company = withCompany && (known ? known.company : sharesCompanyConversation(s, conversationId, userId));
  const locks = knownLocks(s.mailLinks);
  const out: MailMessage[] = [];
  for (const m of inConversation(s, conversationId)) {
    // „nur für mich“ gesperrte Nachricht: nie automatisch teilen, nie aus dem Firmenpostfach (FUND 94); das eigene
    // persönliche Exemplar ausdrücklich in der App zugeordnet bzw. geteilt schon – die Entscheidung über die eigene Mail
    // (FUND 95)
    if (locks.has(messageIdOf(s, m)) && !(explicit && ownPersonal(s, m, userId))) continue;
    if (!shareableSource(s, m, userId, company) || m.isDraft || m.aufAbruf || isTrash(m)) continue;
    const msgId = messageIdOf(s, m);
    if (schon.has(msgId) || existing.some((c) => c.shared!.projectId === projectId && c.shared!.sourceMailId === m.id)) continue;
    schon.add(msgId);
    out.push(m);
  }
  return out;
}

/** Nimmt die eigenen Kopien einer Konversation aus dem Projekt (Kopien anderer bleiben) */
export function unshareConversation(s: State, conversationId: ID, userId: ID = s.me): number {
  const mine = new Set(copiesOf(s, conversationId).filter((m) => m.shared!.by === userId).map((m) => m.id));
  if (mine.size) s.mails = rawItems(s.mails).filter((m) => !mine.has(m.id)) as MailMessage[];
  return mine.size;
}

export function setPrivate(s: State, conversationId: ID, on: boolean, userId: ID) {
  s.personalSetup ??= {};
  const own = s.personalSetup[userId];
  const list = (own?.privateMail ?? []).filter((x) => x !== conversationId);
  if (on) list.push(conversationId);
  if (!own) {
    if (!on) return;
    ensurePersonalSetup(s, userId).privateMail = list;
    return;
  }
  if (list.length) own.privateMail = list;
  else delete own.privateMail;
}

/** Selbst zugeordnet bzw. geteilt: auf Abruf geladene ältere Nachrichten gehören ab jetzt ganz dazu (#409) */
export function ownChoice(s: State, conversationId: ID) {
  for (const m of where(s.mails, (x) => x.conversationId === conversationId && !!x.aufAbruf)) delete m.aufAbruf;
}

/** „Mit Projektteam teilen“ / „Nur für mich“ für eine zugeordnete Konversation */
export function setConversationSharing(s: State, conversationId: ID, share: boolean, userId: ID = s.me, now = new Date()) {
  setPrivate(s, conversationId, !share, userId);
  // ausdrückliche Wahl in der App: gilt wie eigenes Zuordnen, auch für Firmenpostfach-Mails darin
  if (share) setOwnAssigned(s, conversationId, true, userId);
  if (share) ownChoice(s, conversationId);
  if (share) shareConversation(s, conversationId, userId, now, true, undefined, true);
  else unshareConversation(s, conversationId, userId);
}

/**
 * Nach einer Zuordnung (`assignConversation`): eigene Kopien folgen dem Projekt. `share` = Wahl bei der Zuordnung,
 * sonst Unternehmenseinstellung (und eine frühere Wahl „nur für mich“ bleibt).
 */
export function shareAfterAssign(s: State, conversationId: ID, projectId: ID | null, share?: boolean, userId: ID = s.me, now = new Date(), explicit = false) {
  const had = isShared(s, conversationId, userId);
  unshareConversation(s, conversationId, userId);
  if (!projectId) {
    setPrivate(s, conversationId, false, userId);
    return;
  }
  // Teilen im Unternehmen aus: nichts kopieren und keine Wahl vermerken
  if (!sharesProjectMails(s)) return;
  const want = share ?? (had || !isPrivateConversation(s, conversationId, userId));
  if (share !== undefined || !want) setPrivate(s, conversationId, !want, userId);
  if (want) shareConversation(s, conversationId, userId, now, true, undefined, explicit);
}

/**
 * Zuordnung aus den Projektdaten (ein Kollege hat die Unterhaltung zugeordnet, domain/mail-links.ts): die eigenen
 * Nachrichten darin teilen wie nach eigenem Zuordnen – außer „nur für mich“ (#276: aus dem Firmenpostfach zugeordnet,
 * die Antwort eines Kollegen liegt nur in dessen „Gesendeten Elementen“ und kam nie ins Projekt).
 */
export function shareLinkedConversation(s: State, conversationId: ID, now = new Date(), company = true, after?: string, unklar = vielleichtPrivat(s)): number {
  if (!sharesProjectMails(s) || isPrivateConversation(s, conversationId) || unklar(conversationId)) return 0;
  // umgezogen: eigene Kopien im bisherigen Projekt gehen mit
  const projectId = s.conversations[conversationId];
  const stale = new Set(copiesOf(s, conversationId).filter((m) => m.shared!.by === s.me && m.shared!.projectId !== projectId).map((m) => m.id));
  if (stale.size) s.mails = rawItems(s.mails).filter((m) => !stale.has(m.id)) as MailMessage[];
  return shareConversation(s, conversationId, s.me, now, company, after);
}

/**
 * Neue Nachricht in einer geteilten Konversation (empfangen oder gesendet, auch die Antwort einer Kollegin auf eine
 * geteilte Kopie): wird ebenfalls geteilt – außer der Besitzer des Postfachs hat „nur für mich“ gewählt.
 */
export function shareNewMessage(s: State, m: MailMessage, now = new Date()) {
  if (m.shared || m.isDraft || !sharesProjectMails(s)) return;
  const projectId = s.conversations[m.conversationId];
  const userId = shareableSource(s, m, s.me) && !knownLocks(s.mailLinks).has(messageIdOf(s, m)) ? s.me : undefined;
  if (!projectId || !userId || isPrivateConversation(s, m.conversationId, userId)) return;
  const copies = copiesOf(s, m.conversationId);
  if (!copies.length || vielleichtPrivat(s)(m.conversationId)) return;
  m.internetMessageId ??= messageIdOf(s, m);
  if (copies.some((c) => c.shared!.sourceMailId === m.id || c.internetMessageId === m.internetMessageId) || imProjekt(s, projectId).has(m.internetMessageId)) return;
  s.mails.push(copyOf(s, m, projectId, userId, now, stableId("m-share", `${projectId}|${m.internetMessageId}`)));
}

/** Erledigt gilt pro Projekt: Kopie ↔ Original (und alle Kopien derselben Nachricht) gleichziehen */
export function mirrorDone(s: State, m: MailMessage) {
  if (m.direction !== "in") return;
  const key = m.shared?.sourceMailId ?? m.id;
  const msgId = m.internetMessageId;
  const projectId = m.shared?.projectId ?? s.conversations[m.conversationId];
  const related = msgId ? where(s.mails, (x) => x.conversationId === m.conversationId ||
    (x.internetMessageId === msgId && (x.shared?.projectId ?? s.conversations[x.conversationId]) === projectId)) : inConversation(s, m.conversationId);
  for (const x of related) {
    if (x === m || x.direction !== "in") continue;
    const same = x.id === key || x.shared?.sourceMailId === key || (!!msgId && x.internetMessageId === msgId && (!!x.shared || !!m.shared));
    if (same && x.done !== m.done) x.done = m.done;
  }
}

/**
 * Kopien, die diese Person nicht braucht, weil sie das Original selbst sieht (eigenes Postfach/Firmenpostfach: gleiche
 * Quelle oder Message-ID) – oder die sie nicht sehen darf (nicht im Projektteam). Je Version der Mails gemerkt.
 */
const hiddenRoot = new WeakMap<object, unknown>();
export function hiddenCopies(s: State): Set<ID> {
  const make = () => {
    const out = new Set<ID>();
    const ix = mailIndex(s);
    const all = ix ? null : rawItems(s.mails);
    const copies: MailMessage[] = [];
    // Kopien liegen in den gedachten Postfächern der Projekte (`share:…`): mit Index nur diese Gruppen
    if (ix) {
      for (const [box, list] of ix.byMailbox) if (isShareBox(box)) for (const m of list) if (m.shared) copies.push(m);
    } else for (const m of all!) if (m.shared) copies.push(m);
    if (!copies.length) return out;
    const boxes = new Set(ownBoxes(s));
    const seenIds = new Set<ID>();
    const seenMsg = new Set<string>();
    const see = (m: MailMessage) => {
      if (m.shared || !boxes.has(m.mailboxId)) return;
      seenIds.add(m.id);
      if (m.internetMessageId) seenMsg.add(`${s.conversations[m.conversationId]}|${m.internetMessageId}`);
    };
    // Exchange vergibt je Postfach andere Conversation-IDs. Message-ID und Projekt entscheiden, nicht der Thread.
    if (ix) for (const box of boxes) for (const m of ix.byMailbox.get(box) ?? []) see(m);
    else for (const m of all!) see(m);
    const sees = new Map<ID, boolean>();
    for (const c of copies) {
      const pid = c.shared!.projectId;
      if (!sees.has(pid)) sees.set(pid, seesShares(s, pid));
      if (!sees.get(pid)) out.add(c.id);
      else if ((c.shared!.sourceMailId && seenIds.has(c.shared!.sourceMailId)) || (c.internetMessageId && seenMsg.has(`${pid}|${c.internetMessageId}`))) out.add(c.id);
    }
    return out;
  };
  // gleiche Menge wie beim letzten Mal: dasselbe Objekt (Kennzahlen je Projekt hängen daran und bleiben gültig)
  const shared = () => {
    const next = make();
    if (lastHidden && lastHidden.size === next.size && [...next].every((id) => lastHidden!.has(id))) return lastHidden;
    return (lastHidden = markDerived(next));
  };
  return memoOn(hiddenRoot, [s.mails, s.mailboxes, s.projects, s.setup, s.conversations], s.me, shared) ?? make();
}
let lastHidden: Set<ID> | undefined;

/** Echte Postfächer, die diese Person in Bergwork sieht: eigenes + freigegebene Firmenpostfächer */
export function ownBoxes(s: State, userId: ID = s.me): ID[] {
  return s.mailboxes.filter((m) => (m.kind === "personal" && m.ownerId === userId) || (m.kind === "shared" && seesMailbox(s, m.id, userId))).map((m) => m.id);
}

/** Kopie für diese Person sichtbar (im Projektteam, Original nicht selbst vorhanden)? */
export const showsCopy = (s: State, m: MailMessage) => !m.shared || !hiddenCopies(s).has(m.id);


/** Antwort-Header für eine Nachricht, die auf `parent` antwortet (Thread beim Empfänger korrekt) */
export function replyHeaders(s: Pick<State, "company">, parent: MailMessage): { inReplyTo: string; references: string[] } {
  const id = messageIdOf(s, parent);
  return { inReplyTo: id, references: [...(parent.references ?? []).filter((r) => r !== id), id] };
}

/** Antworten auf eine geteilte Kopie: aus dem eigenen Postfach; „Antworten“ setzt den Zuordner in CC (entfernbar) */
export function withSharer<T extends DraftInputLike>(s: State, parent: MailMessage, input: T, mode: "reply" | "replyAll" | "forward"): T {
  if (!parent.shared || mode !== "reply") return input;
  const sharer = s.people.find((p) => p.id === parent.shared!.by);
  const own = s.people.find((p) => p.id === s.me)?.email.toLowerCase();
  if (!sharer || sharer.id === s.me) return input;
  const all = [...input.to, ...input.cc].map((a) => a.email.toLowerCase());
  if (all.includes(sharer.email.toLowerCase()) || sharer.email.toLowerCase() === own) return input;
  return { ...input, cc: [...input.cc, { name: sharer.name, email: sharer.email }] };
}

/** Quelle (Original) einer Kopie, falls in diesem Zustand bekannt */
export function sourceOf(s: State, copy: MailMessage): MailMessage | undefined {
  const id = copy.shared?.sourceMailId;
  if (!id) return undefined;
  return mailIndex(s)?.byId.get(id) ?? findIn(s.mails, (m) => m.id === id);
}

/**
 * Nach dem Abgleich mit Microsoft 365: Erledigt zwischen eigenen Kopien und Originalen gleichziehen (`remoteDone` =
 * Kopien, deren Haken ein Kollege gesetzt hat – dann folgt das Original, sonst folgt die Kopie dem Original, z. B.
 * in Outlook erledigt) und neue eigene Nachrichten geteilter Konversationen mitteilen.
 */
export function syncSharedMails(s: State, remoteDone: Set<ID> = new Set(), now = new Date(), ready?: Set<ID>, live?: Set<ID>) {
  const copies = where(s.mails, (m) => !!m.shared);
  for (const c of copies) {
    if ((c.shared!.by !== s.me && !remoteDone.has(c.id)) || c.direction !== "in") continue;
    const src = sourceOf(s, c) ?? where(s.mails, m => !m.shared && !!c.internetMessageId && m.internetMessageId === c.internetMessageId &&
      s.conversations[m.conversationId] === c.shared!.projectId && readableShareSource(s,m))[0];
    if (!src || src.done === c.done) continue;
    if (remoteDone.has(c.id)) src.done = c.done;
    else c.done = src.done;
  }
  // „nur für mich“ gesperrt (mails.json `private`, FUND 91–93): eigene Kopien gesperrter Nachrichten zurückziehen – auch
  // eine, die vor der Sperre entstand (z. B. eine Zuordnung in einem zweiten Projekt)
  const known = knownLocks(s.mailLinks);
  // ausgenommen: das eigene persönliche Exemplar, ausdrücklich zugeordnet (FUND 95)
  const explicitOwn = (c: MailMessage) => { const src = sourceOf(s, c); return !!src && ownPersonal(s, src) && isOwnAssigned(s, src.conversationId); };
  const locked = new Set(where(s.mails, (m) => !!m.shared && m.shared.by === s.me && !!m.internetMessageId && known.has(m.internetMessageId) && !explicitOwn(m)).map((m) => m.id));
  if (locked.size) s.mails = rawItems(s.mails).filter((m) => !locked.has(m.id)) as MailMessage[];
  // Nachzug nach `shareCatchUpPlan`; `ready`: nur diese (graph/sync.ts: im vorigen Abgleich angekündigt); `live`: schon
  // geteilte Unterhaltungen, daraus ohne Ankündigung nur, was nach der jüngsten Kopie eingegangen ist
  const unklar = vielleichtPrivat(s);
  for (const c of shareCatchUpPlan(s, unklar).conversations) {
    if (!ready || ready.has(c)) shareLinkedConversation(s, c, now, true, undefined, unklar);
    else if (live?.has(c)) {
      const newest = copiesOf(s, c).reduce((max, m) => (m.date > max ? m.date : max), "");
      if (newest) shareLinkedConversation(s, c, now, true, newest, unklar);
    }
  }
}

export type CatchUpSkip = "privat" | "fremd zugeordnet" | "nur Outlook-Ordner";

/**
 * Was der Nachzug in `syncSharedMails` teilen würde, ohne etwas zu ändern (Protokollzeile vor dem Schreiben):
 * - Firmenpostfach: Unterhaltungen mit mir in `by` (mails.json, auch Nachtrag aus dem Outlook-Ordner) oder eigener Wahl
 *   in der App, mit allem Altbestand, je Nachricht einmal (Message-ID); nicht „nur für mich“ (eigene Wahl oder im Team
 *   vermerkt), nicht fremd zugeordnet, nicht ohne Eintrag (FUND 90/91, Rückmeldung 02.12.: das Gruppenpostfach (info@) muss funktionieren);
 * - eigenes Postfach wie bis 0.1.64: Unterhaltungen mit geteilten Kopien und aus den Projektdaten übernommene.
 */
export function shareCatchUpPlan(s: State, unklar = vielleichtPrivat(s)): { off: boolean; conversations: ID[]; messages: number; skipped: Record<CatchUpSkip, number> } {
  const skipped: Record<CatchUpSkip, number> = { privat: 0, "fremd zugeordnet": 0, "nur Outlook-Ordner": 0 };
  if (!sharesProjectMails(s)) return { off: true, conversations: [], messages: 0, skipped };
  const withCopies = new Set(where(s.mails, (m) => !!m.shared).map((m) => m.conversationId));
  const applied = s.mailLinkApplied ?? {};
  const projects = new Set(s.projects.map((p) => p.id));
  // je Projekt einmal: schon geteilte Message-IDs (läuft bei jedem Abgleich über alle zugeordneten Unterhaltungen)
  const schon = new Map<ID, Set<string>>();
  const conversations: ID[] = [];
  let messages = 0;
  for (const [c, projectId] of Object.entries(s.conversations)) {
    if (!projectId || !projects.has(projectId)) continue;
    const privat = isPrivateConversation(s, c) || unklar(c);
    const company = inConversation(s, c).some((m) => !m.shared && isCompanySource(s, m) && readableShareSource(s, m));
    const team = company ? teamAssignment(s, c) : undefined;
    const mine = !!team && !privat && !team.private && (isOwnAssigned(s, c) || team.by === s.me);
    if (team) {
      if (privat || team.private) skipped.privat += 1;
      // i18n-ignore (Protokoll-Schlüssel, nicht für Nutzer)
      else if (!mine) skipped[team.by ? "fremd zugeordnet" : "nur Outlook-Ordner"] += 1;
    }
    if (privat) continue;
    if (!mine && !withCopies.has(c) && applied[c] !== projectId) continue;
    if (!schon.has(projectId)) schon.set(projectId, imProjekt(s, projectId));
    const n = toShare(s, c, projectId, s.me, true, { company: mine, schon: schon.get(projectId)! }).length;
    if (!n) continue;
    conversations.push(c);
    messages += n;
  }
  return { off: false, conversations, messages, skipped };
}
