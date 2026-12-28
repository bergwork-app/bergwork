// Mail-Befehle über der Kernlogik (mail.ts): Ansichten nach Kontext, Konversationsliste,
// gelesen/erledigt/gekennzeichnet, Verschieben/Archivieren/Löschen, Entwürfe und Versand,
// Antworten/Weiterleiten, Anhänge in die Projektablage, Aufgabe aus Mail, simulierte Antworten.

import { konversationFuer, lokaleKennung } from "./kennung-umzug";
import { type Kenntnis, unbekannt, zusammen } from "./entwurf-kennt";
import { mailText } from "./mail-text";
import type { Address, Attachment, ID, MailMessage, State } from "./types";
import { uid } from "./id";
import { dayKey, fmtDate, fmtTime } from "./dates";
import { assignConversation, attachmentFolder, ensureProjectFolder, folderId, moveMail, receiveMail, shownAttachments } from "./mail";
import { isOpenMail, mailsCountAsOpen, openMailCount, personalMailboxId, projectMailsFor, projectTitle } from "./selectors";
import { behaviorOn, HIDE_ASSIGNED_IN_INBOX } from "./behavior";
import { mailIndex, projectIndex } from "./indexes";
import { isPrivateConversation, isShareBox, mirrorDone, ownBoxes, replyHeaders, seesShares, setPrivate, shareBoxId, shareNewMessage, showsCopy, withSharer } from "./mail-share";
import { visibleCompanyMailbox } from "./mailbox-access";
import { COMPANY_INBOX, companyInboxAddress, toCompanyAddress } from "./company-inbox";
import { companyInboxCount, unsortedMailCount } from "./intake";
import { t as tr } from "../i18n";
import { findIn, rawItems, where } from "./draft";
import { digestKey, fromDigest } from "./digest";

// ---------------------------------------------------------------- Kontext und Ordner

export interface MailContext {
  scope: "personal" | "company";
  projectId: ID | null;
}

/**
 * Postfächer einer Ansicht: persönlich = eigenes, Unternehmen = Firmenpostfach (sofern freigegeben), Projekt = beide
 * und die mit dem Projektteam geteilten Mails (`share:<Projekt>`, domain/mail-share.ts)
 */
export function contextMailboxes(s: State, ctx: MailContext): ID[] {
  if (ctx.projectId) return [...ownBoxes(s), ...(seesShares(s, ctx.projectId) ? [shareBoxId(ctx.projectId)] : [])];
  if (ctx.scope === "company") {
    const box = visibleCompanyMailbox(s);
    if (box) return [box];
    // Variante Weiterleitung/Verteiler: Firmen-Eingang = Filter auf das eigene Postfach (domain/company-inbox.ts)
    return companyInboxAddress(s) ? [personalMailboxId(s)] : [];
  }
  return [personalMailboxId(s)];
}

/** Nachricht steht in einem der Postfächer der Ansicht (geteilte Kopien nur, wenn man das Original nicht selbst hat) */
const inBoxes = (s: State, m: MailMessage, mailboxIds: ID[]) => mailboxIds.includes(m.mailboxId) && showsCopy(s, m);

/** Virtuelle Ordner der Projektansicht */
export const PROJECT_FOLDERS = ["project:all", "project:inbox", "project:drafts", "project:sent", "project:trash"] as const;
export type ProjectFolderKey = (typeof PROJECT_FOLDERS)[number];

export const isTrash = (m: MailMessage) => m.folderId.endsWith(":trash");
export const isArchived = (m: MailMessage) => m.folderId.endsWith(":archive");
const isProjectFolder = (fid: ID) => fid.includes(":p:");

/** Projektentwürfe (z. B. aus der Vorlage) sieht jedes Projektmitglied, egal in welchem Postfach sie liegen */
const visibleIn = (s: State, m: MailMessage, mailboxIds: ID[], folder: ID) => inBoxes(s, m, mailboxIds) || (folder === "project:drafts" && !!m.isDraft);

/** Konversation ist einem (noch vorhandenen) Projekt zugeordnet – sie lebt dann im Projekt, nicht im Posteingang */
export function isAssigned(s: State, conversationId: ID): boolean {
  const projectId = s.conversations[conversationId];
  if (!projectId) return false;
  const ix = projectIndex(s);
  return ix ? ix.has(projectId) : s.projects.some((p) => p.id === projectId);
}

/** Inbox Zero (Einstellung „Zugeordnete Mails im Posteingang ausblenden“, Voreinstellung an) */
export const hideAssignedInInbox = (s: State) => behaviorOn(s, HIDE_ASSIGNED_IN_INBOX);

/**
 * Gehört eine Nachricht in den gewählten Ordner? Inbox Zero: der Posteingang zeigt nur Unzugeordnetes,
 * zugeordnete Konversationen leben im Projekt. Ohne Inbox Zero zeigt er zusätzlich die eingegangenen Mails der
 * Outlook-Projektordner (in Outlook liegen sie unverändert dort – die Zuordnung ist der Ordner).
 * `<postfach>:all` = „Alle Mails“ (alle Ordner außer Entwürfe/Papierkorb).
 */
export function inFolder(s: State, m: MailMessage, folder: ID, projectId: ID | null): boolean {
  if (folder.startsWith("project:")) {
    if (s.conversations[m.conversationId] !== projectId) return false;
    switch (folder as ProjectFolderKey) {
      case "project:all":
        return !isTrash(m) && !m.isDraft;
      case "project:inbox":
        return !isTrash(m) && !m.isDraft && m.direction === "in";
      case "project:drafts":
        return !!m.isDraft && !isTrash(m);
      case "project:sent":
        return !isTrash(m) && !m.isDraft && m.direction === "out";
      case "project:trash":
        return isTrash(m);
    }
  }
  const [box, kind] = folder.split(":");
  if (m.mailboxId !== box) return false;
  // Suche in allen Ordnern des Postfachs (ohne Entwürfe und Papierkorb)
  if (kind === "all") return !isTrash(m) && !m.isDraft;
  if (kind === "inbox") {
    if (!hideAssignedInInbox(s)) return m.folderId === folder || (isProjectFolder(m.folderId) && m.direction === "in" && !m.isDraft);
    return m.folderId === folder && !isAssigned(s, m.conversationId);
  }
  // Firmen-Eingang: Mails an die Firmenadresse im eigenen Posteingang (Inbox Zero wie der Posteingang)
  if (kind === COMPANY_INBOX) {
    const address = companyInboxAddress(s);
    if (!address || m.folderId !== `${box}:inbox` || !toCompanyAddress(m, address)) return false;
    return !hideAssignedInInbox(s) || !isAssigned(s, m.conversationId);
  }
  if (kind === "projects") return isProjectFolder(m.folderId);
  return m.folderId === folder;
}

/**
 * Mails, die für einen Ordner überhaupt in Frage kommen (Obermenge der Treffer von `inFolder`): über die Indexe nur
 * der Ordner, das Postfach bzw. das Projekt statt aller Mails; Entwürfe/Kopien ohne Index: alle.
 */
function candidates(s: State, folder: ID, projectId: ID | null): readonly MailMessage[] {
  const ix = mailIndex(s);
  if (!ix) return s.mails;
  if (folder.startsWith("project:")) return (projectId ? ix.byProject.get(projectId) : undefined) ?? [];
  const [box, kind] = folder.split(":");
  if (kind === "all" || kind === "projects" || (kind === "inbox" && !hideAssignedInInbox(s))) return ix.byMailbox.get(box!) ?? [];
  if (kind === COMPANY_INBOX) return ix.byFolder.get(`${box}:inbox`) ?? [];
  return ix.byFolder.get(folder) ?? [];
}

/** Mails einer Konversation (Index, sonst alle durchsuchen) */
export function inConversation(s: State, conversationId: ID): readonly MailMessage[] {
  return mailIndex(s)?.byConversation.get(conversationId) ?? (mailIndex(s) ? [] : where(s.mails, (m) => m.conversationId === conversationId));
}

export interface Conversation {
  id: ID;
  /** Nachrichten im gewählten Ordner, chronologisch */
  mails: MailMessage[];
  latest: MailMessage;
  subject: string;
  projectId?: ID;
  unread: number;
  open: number;
  flagged: boolean;
  attachments: number;
  mailboxIds: ID[];
  draftOnly: boolean;
}

/** Konversationen eines Ordners (nach Konversation gruppiert, neueste zuerst) */
export function listConversations(s: State, mailboxIds: ID[], folder: ID, projectId: ID | null): Conversation[] {
  const groups = new Map<ID, MailMessage[]>();
  for (const m of candidates(s, folder, projectId)) {
    if (!visibleIn(s, m, mailboxIds, folder) || !inFolder(s, m, folder, projectId)) continue;
    const list = groups.get(m.conversationId) ?? [];
    list.push(m);
    groups.set(m.conversationId, list);
  }
  const out: Conversation[] = [];
  for (const [id, list] of groups) {
    list.sort((a, b) => a.date.localeCompare(b.date));
    const latest = list[list.length - 1]!;
    out.push({
      id,
      mails: list,
      latest,
      subject: stripPrefix(list[0]!.subject) || tr("common.noSubject"),
      projectId: s.conversations[id],
      unread: list.filter((m) => m.direction === "in" && !m.read).length,
      // ein offener Punkt je Konversation (Weiterleitungen/Antworten zählen nicht einzeln, eigene Absender nie) –
      // außer Nachrichten, die eigener Punkt sind (Zählregel Schritt 4–5)
      open: openMailCount(s, list),
      flagged: list.some((m) => m.flagged),
      attachments: list.reduce((n, m) => n + shownAttachments(m).length, 0),
      mailboxIds: Array.from(new Set(list.map((m) => m.mailboxId))),
      draftOnly: list.every((m) => m.isDraft),
    });
  }
  return out.sort((a, b) => b.latest.date.localeCompare(a.latest.date));
}

/** Verlauf einer Konversation in den Postfächern der Ansicht (Papierkorb nur, wenn man dort ist) */
export function conversationThread(s: State, conversationId: ID, mailboxIds: ID[], includeTrash = false): MailMessage[] {
  return inConversation(s, conversationId)
    .filter((m) => m.conversationId === conversationId && inBoxes(s, m, mailboxIds) && !m.isDraft && (includeTrash || !isTrash(m)))
    .sort((a, b) => a.date.localeCompare(b.date));
}

/** Offener Antwortentwurf einer Konversation */
export function conversationDraft(s: State, conversationId: ID, mailboxIds: ID[]): MailMessage | undefined {
  return inConversation(s, conversationId).find((m) => m.conversationId === conversationId && m.isDraft && !isTrash(m) && mailboxIds.includes(m.mailboxId));
}

/** Ungelesene eingehende Nachrichten eines Ordners */
export function unreadIn(s: State, mailboxIds: ID[], folder: ID, projectId: ID | null): number {
  return candidates(s, folder, projectId).filter((m) => inBoxes(s, m, mailboxIds) && m.direction === "in" && !m.read && !m.isDraft && inFolder(s, m, folder, projectId)).length;
}

export function countIn(s: State, mailboxIds: ID[], folder: ID, projectId: ID | null): number {
  return candidates(s, folder, projectId).filter((m) => visibleIn(s, m, mailboxIds, folder) && inFolder(s, m, folder, projectId)).length;
}

/**
 * Konversationen im Posteingang – Ziel: 0. Inbox Zero: das Unsortierte (keinem Projekt zugeordnet; gleiche Zahl wie am
 * eigenen Namen, domain/intake.ts). Ohne Inbox Zero: ungelesene wie in Outlook.
 */
export function inboxCount(s: State, mailboxId: ID): number {
  const folder = folderId(mailboxId, "inbox");
  if (hideAssignedInInbox(s)) return unsortedMailCount(s, mailboxId);
  return inboxUnreadItems(s, mailboxId).size;
}

/** Ungelesene Konversationen im Posteingang (ohne „Zugeordnete ausblenden“) – Quelle von `inboxCount` */
export function inboxUnreadItems(s: State, mailboxId: ID): Map<string, MailMessage[]> {
  const folder = folderId(mailboxId, "inbox");
  const out = new Map<string, MailMessage[]>();
  for (const m of candidates(s, folder, null)) {
    if (m.mailboxId !== mailboxId || m.isDraft || m.direction !== "in" || m.read || !inFolder(s, m, folder, null)) continue;
    const list = out.get(m.conversationId);
    if (list) list.push(m);
    else out.set(m.conversationId, [m]);
  }
  return out;
}

/**
 * Zahl am Reiter Mail: persönlich/Unternehmen = Posteingang (Unzugeordnetes bzw. Ungelesenes), Projekt = offene
 * Projektmails (zählen Mails nicht als offene Arbeit: ungelesene). Im Projekt dieselbe Zahl wie in der Projektleiste
 * und unter „Meine“ (`openCountOf(...).mails`, Auswahl `projectMailsFor`): bis 0.1.21 zählte der Reiter unter „Meine“
 * auch das Firmenpostfach, die Projektleiste nur das eigene Postfach.
 */
export function mailTabCount(s: State, ctx: MailContext): number {
  // Start: Mails noch nicht geparst – gespeicherter Auszug (domain/digest.ts)
  const early = fromDigest<number>(s, digestKey.mailTab(ctx.scope, ctx.projectId));
  if (early !== undefined) return early;
  if (ctx.projectId) {
    const mails = projectMailsFor(s, ctx.projectId, ctx.scope);
    if (mailsCountAsOpen(s)) return openMailCount(s, mails);
    return mails.filter((m) => m.direction === "in" && !m.read && !m.isDraft && !isTrash(m)).length;
  }
  const box = contextMailboxes(s, ctx)[0];
  if (ctx.scope === "company" && box && !visibleCompanyMailbox(s)) return companyInboxCount(s);
  return box ? inboxCount(s, box) : 0;
}

export function stripPrefix(subject: string): string {
  return subject.replace(/^((AW|WG|RE|FW|FWD|Antw)\s*:\s*)+/i, "").trim();
}

// ---------------------------------------------------------------- Status

const convMails = (s: State, conversationId: ID, mailboxIds: ID[]) => inConversation(s, conversationId).filter((m) => m.conversationId === conversationId && mailboxIds.includes(m.mailboxId) && !m.isDraft);
/** Nur echte Nachrichten (keine geteilten Kopien): Verschieben, Archiv, Papierkorb betreffen das eigene Postfach */
const ownConvMails = (s: State, conversationId: ID, mailboxIds: ID[]) => convMails(s, conversationId, mailboxIds).filter((m) => !m.shared);

export function setRead(s: State, mailIds: ID[], read: boolean) {
  for (const m of s.mails) if (mailIds.includes(m.id)) m.read = read;
}

/** Ganze Konversation gelesen/ungelesen (ungelesen = nur die neueste eingehende) */
export function setConversationRead(s: State, conversationId: ID, mailboxIds: ID[], read: boolean) {
  const incoming = convMails(s, conversationId, mailboxIds).filter((m) => m.direction === "in" && !isTrash(m));
  if (read) for (const m of incoming) m.read = true;
  else {
    const last = incoming.sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    if (last) last.read = false;
  }
}

/** Erledigt-Haken: wirkt nur auf die derzeit vorhandenen eingehenden Nachrichten; gilt pro Projekt (Kopie ↔ Original) */
export function setConversationDone(s: State, conversationId: ID, mailboxIds: ID[], done: boolean) {
  for (const m of convMails(s, conversationId, mailboxIds))
    if (m.direction === "in") {
      m.done = done;
      mirrorDone(s, m);
    }
}

export function setMailDone(s: State, mailId: ID, done: boolean) {
  const m = findIn(s.mails, (x) => x.id === mailId);
  if (m && m.direction === "in") {
    m.done = done;
    mirrorDone(s, m);
  }
}

export function setConversationFlag(s: State, conversationId: ID, mailboxIds: ID[], flagged: boolean) {
  const mails = convMails(s, conversationId, mailboxIds);
  if (flagged) {
    const last = mails.sort((a, b) => a.date.localeCompare(b.date)).at(-1);
    if (last) last.flagged = true;
  } else
    for (const m of mails) {
      m.flagged = false;
      delete m.flagDue;
    }
}

// ---------------------------------------------------------------- Verschieben, Archiv, Papierkorb

/** Konversation (nur die Nachrichten im Postfach des Zielordners) in einen Ordner verschieben */
export function moveConversation(s: State, conversationId: ID, mailboxIds: ID[], targetFolderId: ID) {
  const [box, p, projectId] = targetFolderId.split(":");
  if (p === "p" && box && projectId) ensureProjectFolder(s, box, projectId);
  const target = findIn(s.mailFolders, (f) => f.id === targetFolderId);
  if (!target) return;
  const mails = ownConvMails(s, conversationId, mailboxIds).filter((m) => m.mailboxId === target.mailboxId && !isTrash(m));
  if (target.kind === "project" && target.projectId) {
    assignConversation(s, conversationId, target.projectId);
    for (const m of mails) if (m.direction === "in") m.folderId = target.id;
    return;
  }
  for (const m of mails) {
    if (m.direction === "out" && target.kind === "inbox") continue;
    moveMail(s, m.id, target.id);
  }
}

export function archiveConversation(s: State, conversationId: ID, mailboxIds: ID[]) {
  for (const m of ownConvMails(s, conversationId, mailboxIds)) if (m.direction === "in" && !isTrash(m)) m.folderId = folderId(m.mailboxId, "archive");
}

/** Aus dem Archiv zurück in den Posteingang bzw. Projektordner */
export function unarchiveConversation(s: State, conversationId: ID, mailboxIds: ID[]) {
  for (const m of ownConvMails(s, conversationId, mailboxIds)) if (isArchived(m)) m.folderId = restoreTarget(s, m);
}

/** In „Gelöschte Elemente“ (Drafts eingeschlossen) */
export function trashMails(s: State, mailIds: ID[]) {
  for (const m of s.mails) if (mailIds.includes(m.id) && !isTrash(m)) m.folderId = folderId(m.mailboxId, "trash");
}

export function trashConversation(s: State, conversationId: ID, mailboxIds: ID[]) {
  trashMails(s, where(s.mails, (m) => m.conversationId === conversationId && mailboxIds.includes(m.mailboxId) && !m.shared).map((m) => m.id));
}

/** Ursprünglicher Ort einer gelöschten Nachricht */
export function restoreTarget(s: State, m: MailMessage): ID {
  if (m.isDraft) return folderId(m.mailboxId, "drafts");
  if (m.direction === "out") return folderId(m.mailboxId, "sent");
  const projectId = s.conversations[m.conversationId];
  return projectId ? ensureProjectFolder(s, m.mailboxId, projectId) : folderId(m.mailboxId, "inbox");
}

export function restoreMails(s: State, mailIds: ID[]) {
  for (const m of s.mails) if (mailIds.includes(m.id) && isTrash(m)) m.folderId = restoreTarget(s, m);
}

/** Endgültig löschen (nur aus dem Papierkorb) */
export function purgeMails(s: State, mailIds: ID[]) {
  s.mails = rawItems(s.mails).filter((m) => !(mailIds.includes(m.id) && isTrash(m)));
}

// ---------------------------------------------------------------- Entwürfe und Versand

export interface DraftInput {
  /** bestehender Entwurf */
  id?: ID;
  mailboxId: ID;
  to: Address[];
  cc: Address[];
  bcc: Address[];
  subject: string;
  body: string;
  /** Eigener Teil als HTML (Editor mit Bildern, #177); fehlt bei Vorlagen-Entwürfen (Klartext mit f{}) */
  html?: string;
  /** Verlauf von `inReplyTo` hängt darunter (zitiert wie Outlook) */
  quoted?: boolean;
  attachments: Attachment[];
  conversationId?: ID;
  inReplyTo?: ID;
  /** Neue Konversation gleich an dieses Projekt binden */
  projectId?: ID | null;
  templateSource?: MailMessage["templateSource"];
  /** Stand der gespeicherten Mail, den das Schreibfenster kennt (domain/entwurf-kennt.ts) */
  kennt?: Kenntnis;
}

export function senderOf(s: State, mailboxId: ID): Address {
  const box = s.mailboxes.find((m) => m.id === mailboxId)!;
  if (box.kind === "shared") return { name: s.company.name, email: box.address };
  const owner = s.people.find((p) => p.id === box.ownerId);
  return { name: owner?.name ?? box.name, email: box.address };
}

function upsert(s: State, input: DraftInput, now: Date): MailMessage {
  let m = input.id ? findIn(s.mails, (x) => x.id === input.id) : undefined;
  if (m?.isDraft && input.kennt) {
    const beide = zusammen(input.kennt, input, m);
    if (beide) input = beide;
    else {
      // Text auf beiden Seiten geändert: Die Mail behält die Outlook-Fassung, das Fenster schreibt ab hier in einen eigenen Entwurf
      const eigene = m.graph?.entwurf?.eigeneFassung;
      const zweite = eigene ? findIn(s.mails, (x) => x.id === eigene && !!x.isDraft) : undefined;
      input = { ...input, id: undefined, conversationId: input.conversationId ?? m.conversationId, inReplyTo: input.inReplyTo ?? m.inReplyTo };
      const erste = m;
      m = zweite;
      if (!zweite) {
        const neu = upsert(s, { ...input, kennt: undefined }, now);
        if (erste.graph?.entwurf) erste.graph.entwurf.eigeneFassung = neu.id;
        const da = s.graph?.notices?.find((n) => n.kind === "draft")?.items ?? [];
        if (s.graph) s.graph.notices = [...(s.graph.notices ?? []).filter((n) => n.kind !== "draft"), { id: `draft-${now.getTime().toString(36)}`, at: now.toISOString(), kind: "draft", items: [...new Set([...da, input.subject || tr("common.noSubject")])] }];
        return neu;
      }
    }
  }
  const conversationId = konversationFuer(s, input, m) ?? uid("conv");
  if (!m) {
    m = {
      id: uid("m"),
      mailboxId: input.mailboxId,
      folderId: folderId(input.mailboxId, "drafts"),
      conversationId,
      direction: "out",
      from: senderOf(s, input.mailboxId),
      to: [],
      cc: [],
      subject: "",
      body: "",
      date: now.toISOString(),
      read: true,
      done: true,
      flagged: false,
      attachments: [],
      isDraft: true,
    };
    s.mails.push(m);
  }
  // Absenderwechsel verschiebt den Entwurf ins andere Postfach
  if (m.mailboxId !== input.mailboxId) {
    // Outlook verschiebt nicht zwischen Postfächern: dort entsteht ein neuer Entwurf, der bisherige bleibt bis dahin vermerkt
    // (auch beim Zurückwechseln, nie der alte wieder)
    if (m.graph) {
      m.alteEntwuerfe = [...(m.alteEntwuerfe ?? []), { mailboxId: m.mailboxId, graph: m.graph }];
      delete m.graph;
      delete m.internetMessageId;
    }
    m.mailboxId = input.mailboxId;
    m.folderId = folderId(input.mailboxId, "drafts");
  }
  m.from = senderOf(s, input.mailboxId);
  m.to = input.to;
  m.cc = input.cc;
  m.bcc = input.bcc;
  m.subject = input.subject;
  m.body = input.body;
  if (input.html !== undefined) m.html = input.html;
  else delete m.html;
  if (input.quoted) m.quoted = true;
  else delete m.quoted;
  // Kennung am Outlook-Entwurf behalten: das Schreibfenster kennt sie nicht
  const verknuepft = new Map(m.attachments.map((a) => [a.id, a.graph]));
  m.attachments = input.attachments.map((a) => (verknuepft.get(a.id) ? { ...a, graph: verknuepft.get(a.id)! } : a));
  m.conversationId = conversationId;
  m.inReplyTo = input.inReplyTo ?? m.inReplyTo;
  // Antwort-Header (In-Reply-To/References), auch wenn das Original nur als geteilte Kopie vorliegt
  const parent = m.inReplyTo ? findIn(s.mails, (x) => x.id === m!.inReplyTo) : undefined;
  if (parent) m.references = replyHeaders(s, parent).references;
  if (input.templateSource !== undefined) m.templateSource = input.templateSource;
  m.date = now.toISOString();
  if (input.projectId && !s.conversations[conversationId]) s.conversations[conversationId] = input.projectId;
  return m;
}

export function saveDraft(s: State, input: DraftInput, now = new Date()): ID {
  const m = upsert(s, input, now);
  if (isTrash(m)) m.folderId = folderId(m.mailboxId, "drafts");
  return m.id;
}

export function discardDraft(s: State, draftId: ID) {
  const c = findIn(s.mails, (m) => m.id === draftId && !!m.isDraft)?.conversationId;
  s.mails = rawItems(s.mails).filter((m) => !(m.id === draftId && m.isDraft));
  // nie abgeglichene Unterhaltung ist damit weg: ihre Wahl „nur für mich“ auch, sonst hielten andere Geräte Mails zurück
  if (c && lokaleKennung(c) && !rawItems(s.mails).some((m) => m.conversationId === c) && isPrivateConversation(s, c)) setPrivate(s, c, false, s.me);
}

export function validateDraft(input: Pick<DraftInput, "to" | "cc" | "bcc" | "subject">): string[] {
  const errors: string[] = [];
  const all = [...input.to, ...input.cc, ...input.bcc];
  if (!all.length) errors.push(tr("mail.noRecipient"));
  for (const a of all) if (!isEmail(a.email)) errors.push(tr("mail.invalidAddress", { email: a.email }));
  return errors;
}

export const isEmail = (v: string) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v.trim());

/** Senden: Nachricht landet in „Gesendet“, Konversation behält ihr Projekt */
export function sendMail(s: State, input: DraftInput, now = new Date()): ID {
  const gespeichert = input.id && input.kennt ? findIn(s.mails, (x) => x.id === input.id) : undefined;
  const ungezeigt = gespeichert?.isDraft ? unbekannt(input.kennt!, gespeichert) : [];
  const m = upsert(s, input, now);
  if (ungezeigt.length) {
    // In Outlook kam etwas dazu, das das Schreibfenster nicht zeigt: nicht senden, erst ansehen
    const NAME = { attachments: tr("sync.draftAttachments"), recipients: tr("sync.draftRecipients"), subject: tr("sync.draftSubject"), text: tr("sync.draftText") };
    m.sendError = { at: now.toISOString(), text: tr("sync.draftChangedInOutlook", { items: ungezeigt.map((x) => NAME[x]).join(", ") }), pruefen: true };
    m.done = false;
    return m.id;
  }
  m.isDraft = false;
  // „Nicht gesendet“ erneut gesendet: der Abgleich prüft vorher, ob die Mail schon gesendet in Outlook liegt (graph/exec.ts)
  if (m.sendError) m.sendRetry = m.sendError.at;
  delete m.sendError;
  m.folderId = folderId(m.mailboxId, "sent");
  m.read = true;
  m.done = true;
  delete m.templateSource;
  m.internetMessageId ??= `<${m.id}@${s.company.domain || "bergwork.local"}>`;
  const projectId = s.conversations[m.conversationId];
  if (projectId) {
    const p = s.projects.find((x) => x.id === projectId);
    if (p) p.lastActivity = m.date;
    // geteilte Konversation: die eigene Antwort sieht das Projektteam ebenfalls
    shareNewMessage(s, m, now);
  }
  s.sync.push({ id: uid("sync"), at: now.toISOString(), direction: "to-outlook", text: tr("mail.sentTo", { value: m.subject || tr("common.noSubject"), join: m.to.map((a) => a.name || a.email).join(", ") }) });
  return m.id;
}

/**
 * „Trotzdem senden“ nach „Nicht sicher, ob gesendet“ (Nutzer hat es bestätigt): wie Senden, der Abgleich sucht noch einmal
 * die gesendete Kopie und sendet sonst mit derselben Message-ID (graph/exec.ts „mail.send“)
 */
export function sendAnyway(s: State, input: DraftInput, now = new Date()): ID {
  const id = sendMail(s, input, now);
  const m = findIn(s.mails, (x) => x.id === id);
  if (m) m.sendTrotzdem = true;
  return id;
}

/**
 * Senden abbrechen (solange es noch wartet): Mail wieder als Entwurf, noch nicht abgelegte Projektkopie weg.
 * Ob es noch wartet, entscheidet der Aufrufer (Warteschlange); gibt zurück, ob etwas geändert wurde.
 */
export function unsendMail(s: State, id: ID): boolean {
  const m = findIn(s.mails, (x) => x.id === id);
  if (!m || m.isDraft || m.direction !== "out") return false;
  m.isDraft = true;
  m.done = false;
  m.folderId = folderId(m.mailboxId, "drafts");
  s.mails = where(s.mails, (x) => !(x.shared?.sourceMailId === id && !x.graph));
  return true;
}

const prefixed = (prefix: "AW" | "WG", subject: string) => `${prefix}: ${stripPrefix(subject)}`;

/** Zitierter Verlauf als Text (Kopf wie Outlook, Zeilen mit „> “) – hängt an `body` von Antworten/Weiterleitungen */
export function quote(m: MailMessage): string {
  const head = tr("mail.fromSentToSubject", { name: m.from.name, email: m.from.email, date: fmtDate(m.date, { weekday: true, year: true }), time: fmtTime(m.date), join: m.to.map((a) => a.name || a.email).join("; "), subject: m.subject });
  // „[cid:…]“ (eingebettetes Bild im Textabgleich) nicht zitieren: das Bild geht im Klartext nicht mit (#279)
  return `\n\n\n${head}\n\n${mailText(m.body).split("\n").map((l) => `> ${l}`).join("\n")}`;
}

/** Antwort/Allen antworten/Weiterleiten als Entwurfsvorlage (verändert nichts) */
export function replyInput(s: State, m: MailMessage, mode: "reply" | "replyAll" | "forward", mailboxId?: ID): DraftInput {
  // geteilte Kopie: Antwort aus dem eigenen Postfach (der Zuordner bekommt bei „Antworten“ eine Kopie)
  if (m.shared) return withSharer(s, m, replyBase(s, m, mode, !mailboxId || isShareBox(mailboxId) ? personalMailboxId(s) : mailboxId), mode);
  return replyBase(s, m, mode, mailboxId);
}

function replyBase(s: State, m: MailMessage, mode: "reply" | "replyAll" | "forward", mailboxId?: ID): DraftInput {
  const box = mailboxId ?? m.mailboxId;
  const own = senderOf(s, box).email.toLowerCase();
  const base = { mailboxId: box, bcc: [], conversationId: m.conversationId, inReplyTo: m.id };
  // Weiterleiten wie Outlook (#187): echte Anhänge gehen mit, eingebettete Bilder bleiben im zitierten Text (cid)
  if (mode === "forward") return { ...base, quoted: true, to: [], cc: [], subject: prefixed("WG", m.subject), body: quote(m), attachments: m.attachments.filter((a) => !a.inline).map((a) => ({ ...a, id: uid("att") })) };
  const targets = m.replyTo?.length ? m.replyTo : [m.from];
  // Antwortadresse ist nur das eigene Postfach: wie Outlook dorthin, statt das Feld leer zu lassen
  const others = targets.filter((a) => a.email.toLowerCase() !== own);
  const first = m.direction === "in" ? dedupe(others.length ? others : targets) : m.to.slice(0, 1);
  const all = mode === "replyAll" ? dedupe([...first, ...(m.direction === "in" ? m.to : m.to.slice(1))].filter((a) => a.email.toLowerCase() !== own)) : [];
  const to = all.length ? all : first;
  const cc = mode === "replyAll" ? dedupe(m.cc.filter((a) => a.email.toLowerCase() !== own && !to.some((t) => t.email.toLowerCase() === a.email.toLowerCase()))) : [];
  return { ...base, quoted: true, to, cc, subject: prefixed("AW", m.subject), body: quote(m), attachments: [] };
}

function dedupe(list: Address[]): Address[] {
  const seen = new Set<string>();
  return list.filter((a) => {
    const key = a.email.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// ---------------------------------------------------------------- Antwort von außen (Outlook-Rückrichtung)

/** Externe Empfänger (nicht die eigene Firmendomain) */
export function externalRecipients(s: State, m: MailMessage): Address[] {
  const domain = s.company.domain.toLowerCase();
  return [...m.to, ...m.cc].filter((a) => !a.email.toLowerCase().endsWith(`@${domain}`));
}

/** Plausible Antwort des ersten externen Empfängers in derselben Konversation */
export function simulatedReply(s: State, sent: MailMessage, now = new Date()): MailMessage | null {
  const to = externalRecipients(s, sent)[0];
  if (!to) return null;
  const contact = findIn(s.contacts, (c) => c.emails.some((e) => e.toLowerCase() === to.email.toLowerCase()));
  const name = contact?.name ?? to.name ?? to.email;
  const shared = s.mailboxes.find((b) => b.id === sent.mailboxId)?.kind === "shared";
  const greeting = shared ? "" : senderOf(s, sent.mailboxId).name;
  const text = `${sent.subject} ${sent.body}`.toLowerCase();
  let core = tr("mail.thankYouForYourMessage");
  if (/termin|uhr|dienstag|donnerstag|montag|mittwoch|freitag/.test(text)) core = tr("mail.theMeetingTimeWorksFor");
  else if (/rechnung|honorar|zahlung/.test(text)) core = tr("mail.thanksTheInvoiceGoesTo");
  else if (/plan|unterlagen|anbei|anhang|daten/.test(text)) core = tr("mail.thanksForTheDocumentsWe");
  else if (/angebot/.test(text)) core = tr("mail.thanksForTheQuoteWe");
  const reply: MailMessage = {
    id: uid("m"),
    mailboxId: sent.mailboxId,
    folderId: folderId(sent.mailboxId, "inbox"),
    conversationId: sent.conversationId,
    direction: "in",
    from: { name, email: to.email },
    to: [sent.from],
    cc: [],
    subject: prefixed("AW", sent.subject),
    body: tr("mail.helloBestRegards", { value: greeting ? ` ${greeting}` : "", core, name }),
    date: now.toISOString(),
    read: false,
    done: false,
    flagged: false,
    attachments: [],
    inReplyTo: sent.id,
  };
  return reply;
}

/** Nimmt eine Nachricht aus Outlook entgegen (Projektzuordnung wird geerbt) */
export function receiveFromOutlook(s: State, mail: MailMessage) {
  if (rawItems(s.mails).some((m) => m.id === mail.id)) return;
  receiveMail(s, mail);
  const projectId = s.conversations[mail.conversationId];
  const p = s.projects.find((x) => x.id === projectId);
  s.sync.push({
    id: uid("sync"),
    at: mail.date,
    direction: "from-outlook",
    text: p ? tr("mail.newEmailFromFiled", { subject: mail.subject, name: mail.from.name, project: projectTitle(p, s) }) : tr("mail.newEmailFrom", { subject: mail.subject, name: mail.from.name }),
  });
}

// ---------------------------------------------------------------- Anhänge in die Ablage, Aufgabe aus Mail

/**
 * Legt einen Anhang von Hand in der Projektablage ab – nach der Anhangsregel des Projekts (auch wenn die
 * automatische Ablage aus ist): eingehend z. B. im Eingangsordner unter `<Datum> - <Absender>`, gesendet im
 * Ausgangsordner unter `<Datum> - <Empfänger>`. Gibt die Datei-ID zurück (idempotent).
 */
export function fileAttachment(s: State, mailId: ID, attachmentId: ID, projectId: ID, now = new Date()): ID | null {
  const mail = findIn(s.mails, (m) => m.id === mailId);
  const att = mail?.attachments.find((a) => a.id === attachmentId);
  const rootId = `root:${projectId}`;
  if (!mail || !att || !s.fileRoots.some((r) => r.id === rootId)) return null;
  const existing = findIn(s.files, (f) => f.rootId === rootId && f.sourceMailId === mail.id && f.kind === "file" && f.name === att.name && !f.trashedAt);
  if (existing) return existing.id;
  const folder = attachmentFolder(s, projectId, mail);
  if (folder === undefined) return null;
  const nowIso = now.toISOString();
  const file = { id: uid("f"), rootId, parentId: folder, name: att.name, kind: "file" as const, mime: att.mime, size: att.size, createdAt: nowIso, modifiedAt: nowIso, modifiedBy: s.me, content: att.content, sourceMailId: mail.id };
  s.files.push(file);
  return file.id;
}

/** Abgelegte Datei eines Anhangs, falls vorhanden */
export function filedAttachment(s: State, mail: MailMessage, att: Attachment) {
  return findIn(s.files, (f) => f.sourceMailId === mail.id && f.kind === "file" && f.name === att.name && !f.trashedAt);
}

// ---------------------------------------------------------------- Adressbuch

export interface AddressEntry extends Address {
  /** „recent“: nur aus gesendeten Mails bekannt (kein Kontakt) */
  kind: "contact" | "person" | "mailbox" | "recent";
  id: ID;
  hint?: string;
  /** Projektkontakt (Rolle) – wird zuerst vorgeschlagen */
  rank: number;
}

/** Empfängervorschläge: Kontakte (Projektkontakte zuerst), Mitarbeiter, Firmenpostfach */
export function addressBook(s: State, projectId: ID | null): AddressEntry[] {
  const project = s.projects.find((p) => p.id === projectId);
  const roleOf = (contactId: ID) => project?.roles.find((r) => r.contactIds.includes(contactId))?.label;
  const out: AddressEntry[] = [];
  for (const c of s.contacts) {
    if (c.ownerId && c.ownerId !== s.me) continue;
    const role = roleOf(c.id);
    const inProject = !!projectId && (c.projectIds.includes(projectId) || !!role);
    for (const email of c.emails) out.push({ kind: "contact", id: c.id, name: c.name, email, hint: role ?? c.organization, rank: inProject ? 0 : 2 });
  }
  for (const p of s.people) if (p.id !== s.me) out.push({ kind: "person", id: p.id, name: p.name, email: p.email, hint: p.title, rank: project?.memberIds.includes(p.id) ? 1 : 3 });
  const shared = s.mailboxes.find((m) => m.kind === "shared");
  if (shared) out.push({ kind: "mailbox", id: shared.id, name: s.company.name, email: shared.address, hint: tr("common.companyMailbox"), rank: 4 });
  return out;
}

// ---------------------------------------------------------------- Aufräumen: erfundene Demo-Antworten im echten Zustand

/**
 * Kernsätze der Demo-Antwort (`simulatedReply`, Katalogtexte de/en). Fest hinterlegt, damit das Aufräumen unabhängig
 * von der gerade eingestellten Sprache erkennt, was 0.1.8 im echten Betrieb erfunden hat (Test prüft den Abgleich).
 */
// i18n-ignore-start (Daten: Erkennungsmerkmale, keine Anzeige)
export const SIMULATED_REPLY_CORES = [
  "vielen Dank für Ihre Nachricht. Ich habe alles erhalten und melde mich, falls noch etwas offen ist.",
  "der Termin passt bei mir. Ich bin pünktlich vor Ort.",
  "danke, die Rechnung geht heute an unsere Buchhaltung.",
  "danke für die Unterlagen. Wir schauen sie uns bis Ende der Woche an und geben Bescheid.",
  "danke für das Angebot. Wir besprechen es intern und melden uns zeitnah.",
  "thank you for your message. I've received everything and will get back to you if anything is still open.",
  "the meeting time works for me. I'll be there on time.",
  "thanks, the invoice goes to our accounting team today.",
  "thanks for the documents. We'll review them by the end of the week and get back to you.",
  "thanks for the quote. We'll discuss it internally and get back to you shortly.",
] as const;
// i18n-ignore-end

const looksSimulated = (body: string) => SIMULATED_REPLY_CORES.some((core) => body.includes(core));

/**
 * Erfundene eingehende Antwort? Nur lokal entstanden (keine Graph-ID, also nie aus Microsoft 365 gelesen), eingehend,
 * kein Entwurf, Antwort auf eine andere Mail und mit einem Kernsatz der Demo-Antwort.
 */
export function isSimulatedReply(m: MailMessage): boolean {
  return !m.graph && !m.isDraft && m.direction === "in" && !m.shared && !!m.inReplyTo && looksSimulated(m.body);
}

export interface SimulatedPlan {
  /** erfundene Antworten (nie in Microsoft 365) – nur lokal entfernen */
  local: ID[];
  /** eigene geteilte Kopien davon, noch nicht übertragen – lokal entfernen, Warteschlange abbrechen */
  sharedLocal: ID[];
  /** eigene geteilte Kopien davon, schon als .eml im Projektordner – über den normalen Abgleich entfernen */
  sharedUploaded: ID[];
}

/** Was im (echten) Zustand erfunden ist – nur lesen, schnell auch bei vielen Mails (vor jedem Entwurf aufrufen) */
export function findSimulatedReplies(s: State): SimulatedPlan {
  const mails = rawItems(s.mails);
  const fake = new Set<ID>();
  for (const m of mails) if (isSimulatedReply(m)) fake.add(m.id);
  const sharedLocal: ID[] = [];
  const sharedUploaded: ID[] = [];
  for (const m of mails) {
    if (!m.shared || m.shared.by !== s.me || m.direction !== "in" || !m.inReplyTo) continue;
    const src = m.shared.sourceMailId;
    // Kopie einer erfundenen Antwort (Original noch da oder schon gelöscht, aber nie aus Microsoft 365 gelesen)
    const fromFake = src ? fake.has(src) || (!mails.some((o) => o.id === src && o.graph) && looksSimulated(m.body)) : looksSimulated(m.body);
    if (!fromFake) continue;
    (m.graph ? sharedUploaded : sharedLocal).push(m.id);
  }
  return { local: [...fake], sharedLocal, sharedUploaded };
}

export const simulatedCount = (p: SimulatedPlan) => p.local.length + p.sharedLocal.length + p.sharedUploaded.length;

/**
 * Entfernt erfundene Antworten und ihre noch nicht übertragenen Kopien samt Protokollzeile „Neue Mail …“ (ohne
 * Abgleich anwenden – `applyExternal`). Gibt die Zahl entfernter Protokollzeilen zurück.
 */
export function dropSimulatedLocal(s: State, plan: SimulatedPlan): number {
  const drop = new Set([...plan.local, ...plan.sharedLocal]);
  if (!drop.size) return 0;
  const fake = rawItems(s.mails).filter((m) => plan.local.includes(m.id));
  const before = s.sync.length;
  s.sync = s.sync.filter((e) => !(e.direction === "from-outlook" && fake.some((m) => m.date === e.at && e.text.includes(m.subject))));
  s.mails = where(s.mails, (m) => !drop.has(m.id));
  return before - s.sync.length;
}

/** Schon übertragene eigene Kopien erfundener Antworten entfernen (über den Abgleich: .eml im Projektordner weg) */
export function dropSimulatedShared(s: State, plan: SimulatedPlan) {
  const drop = new Set(plan.sharedUploaded);
  if (drop.size) s.mails = where(s.mails, (m) => !drop.has(m.id));
}
