// Mail-Kernlogik: Konversation ↔ Projekt (bidirektional mit Outlook-Projektordnern),
// idempotente Ablage der Anhänge nach der Regel des Projekts (Standard {Eingang}/{Datum} - {Absender}), Kontaktvorschläge.

import { projectTitle } from "./selectors";
import { nameFor } from "./naming";
import type { Address, AttachmentRule, ContactSuggestions, FileNode, FolderRole, ID, MailFolder, MailMessage, State } from "./types";
import { uid } from "./id";
import { isInTrash } from "./files";
import { ensureProjectsParent, legacyFilingOff, isInlineImage, isPerMailPath, resolveRulePath, rolePattern, rolePatterns, ruleLiterals, ruleOf, ruleRole, token, withInboxToken, withRuleRole } from "./workspace";
import { t, unknownName } from "../i18n";
import { findIn, rawItems, where } from "./draft";
import { isShareBox, nichtVonSelbst, ownChoice, setOwnAssigned, setPrivate, shareAfterAssign, shareNewMessage } from "./mail-share";
import { filesHere } from "./mail-filer";

/** Abgleichsfenster für Mail in Tagen (Mail #7): am Handy 30 (Speicher, schneller erster Abgleich), sonst 120 – ältere
 * Mails auf Abruf (features/mail/olderFolder.ts) bzw. über die Suche in Microsoft 365 */
export const mailWindowDays = (mobile: boolean) => (mobile ? 30 : 120);

export const folderId = (mailboxId: ID, kind: "inbox" | "sent" | "drafts" | "archive" | "trash") => `${mailboxId}:${kind}`;
export const projectFolderId = (mailboxId: ID, projectId: ID) => `${mailboxId}:p:${projectId}`;

/** Anzeigename: Outlook-Standardordner (über die Art, nicht den Namen) in Nutzersprache wie in Outlook, eigene Ordner wie benannt */
export function mailFolderName(f: Pick<MailFolder, "kind" | "name">): string {
  switch (f.kind) {
    case "inbox":
      return t("common.inbox");
    case "sent":
      return t("common.sent");
    case "drafts":
      return t("common.drafts");
    case "archive":
      return t("common.archive");
    case "trash":
      return t("common.deletedItems");
    default:
      return f.name;
  }
}

function log(s: State, direction: State["sync"][number]["direction"], text: string) {
  s.sync.push({ id: uid("sync"), at: new Date().toISOString(), direction, text });
  if (s.sync.length > 200) s.sync.splice(0, s.sync.length - 200);
}

/**
 * Ordnet die ganze Konversation einem Projekt zu (oder löst sie mit `null`).
 * Eingehende Nachrichten wandern in den Outlook-Projektordner jedes beteiligten Postfachs,
 * Anhänge werden abgelegt. `origin = "outlook"`: Änderung kam aus Outlook (Ordner verschoben).
 * `share`: mit dem Projektteam teilen (true) bzw. nur für mich (false); fehlt = Unternehmenseinstellung.
 */
export function assignConversation(s: State, conversationId: ID, projectId: ID | null, origin: "bergwork" | "outlook" = "bergwork", share?: boolean) {
  const before = s.conversations[conversationId];
  ownChoice(s, conversationId);
  if (before === (projectId ?? undefined)) {
    // Wahl im Zuordnen-Dialog für eine schon zugeordnete Unterhaltung: ausdrücklich in der App
    if (projectId && share !== undefined) {
      if (origin === "bergwork") setOwnAssigned(s, conversationId, true);
      shareAfterAssign(s, conversationId, projectId, share, s.me, new Date(), origin === "bergwork");
    }
    return;
  }
  // Firmenpostfach teilt nur, wer in der App selbst zuordnet (FUND 89); Outlook-Ordner und Lösen zählen nicht
  setOwnAssigned(s, conversationId, !!projectId && origin === "bergwork");
  if (projectId) s.conversations[conversationId] = projectId;
  else delete s.conversations[conversationId];
  const project = s.projects.find((p) => p.id === projectId);
  // geteilte Kopien anderer bleiben, wie sie sind (sie gehören zum Projektordner, nicht zu einem Postfach)
  const mails = where(s.mails, (m) => m.conversationId === conversationId && !m.shared);
  for (const m of mails) {
    if (m.isDraft || m.direction === "out") continue;
    const inProjectFolder = m.folderId.includes(":p:");
    if (projectId) {
      if (m.folderId === folderId(m.mailboxId, "inbox") || inProjectFolder) m.folderId = ensureProjectFolder(s, m.mailboxId, projectId);
    } else if (inProjectFolder) m.folderId = folderId(m.mailboxId, "inbox");
  }
  if (project) {
    if (share !== false) for (const m of mails) archiveIncoming(s, m);
    for (const m of mails) if (m.direction === "in") suggestContact(s, m.from, project.id, m.mailboxId);
    project.lastActivity = new Date().toISOString();
  }
  shareAfterAssign(s, conversationId, project ? project.id : null, share, s.me, new Date(), origin === "bergwork");
  // fürs ganze Team (domain/mail-links.ts): die Zuordnung schreibt der Abgleich in die Projektdaten; „nur für mich“
  // bleibt draußen, auch wenn das Unternehmen Projektmails nicht teilt. Eine ausdrückliche Wahl löst Widersprüche.
  if (share === false && project) setPrivate(s, conversationId, true, s.me);
  if (s.mailLinkApplied?.[conversationId] !== undefined) delete s.mailLinkApplied[conversationId];
  for (const m of mails) {
    delete m.linkedBy;
    delete m.projectConflict;
  }
  const subject = mails[0]?.subject ?? t("mail.conversation2");
  if (origin === "bergwork")
    log(s, "to-outlook", project ? t("mail.outlookFolder", { subject, project: projectTitle(project, s) }) : t("mail.inbox", { subject }));
  else log(s, "from-outlook", project ? t("mail.outlookMovedToAssignedTo", { subject, number: project.number }) : t("mail.outlookRemovedFromProjectFolder", { subject }));
}

// ---------------------------------------------------------------- Ordnerreihenfolge (Audit Mail P3 #14)

/** Wie Outlook: Posteingang, Entwürfe, Gesendet, Archiv, Gelöscht zuerst, dann eigene Ordner alphabetisch */
const STANDARD_FOLDERS = ["inbox", "drafts", "sent", "archive", "trash"];

export function compareMailFolders(a: Pick<MailFolder, "kind" | "name">, b: Pick<MailFolder, "kind" | "name">): number {
  const ia = STANDARD_FOLDERS.indexOf(a.kind);
  const ib = STANDARD_FOLDERS.indexOf(b.kind);
  if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  return a.name.localeCompare(b.name, "de", { sensitivity: "base", numeric: true });
}

/** Persönlich ausgeblendete Outlook-Ordner (z. B. RSS-Feeds): stehen am Ende unter „Ausgeblendete Ordner“ */
export const hiddenMailFolders = (s: State): ID[] => s.personalSetup?.[s.me]?.hiddenMailFolders ?? [];

export function setMailFolderHidden(s: State, folderId: ID, hidden: boolean) {
  const own = s.personalSetup?.[s.me];
  if (!own) return;
  const list = (own.hiddenMailFolders ?? []).filter((x) => x !== folderId);
  if (hidden) list.push(folderId);
  if (list.length) own.hiddenMailFolders = list;
  else delete own.hiddenMailFolders;
}

/**
 * Ausweg „Trotzdem zählen“: Konversation zählt offen, obwohl sie älter als die Frist bzw. vor dem Beginn mit berg:work
 * eingegangen ist (domain/selectors.ts `settledWhy`). Persönlich, wie die Einstellungen selbst.
 */
export function setCountAnyway(s: State, conversationId: ID, on: boolean) {
  const own = s.personalSetup?.[s.me];
  if (!own) return;
  const list = (own.countMails ?? []).filter((x) => x !== conversationId);
  if (on) list.push(conversationId);
  if (list.length) own.countMails = list;
  else delete own.countMails;
}

/** Beginn mit berg:work von Hand setzen (ISO; null = wieder automatisch) – persönlich, folgt dem Konto */
export function setBergworkStart(s: State, at: string | null) {
  const own = s.personalSetup?.[s.me];
  if (!own) return;
  if (at && Number.isFinite(Date.parse(at))) own.startOverride = new Date(at).toISOString();
  else delete own.startOverride;
}

/** Outlook-Standardordner und der Sammelordner „Projekte“ lassen sich keinem Projekt zuordnen */
export const linkableFolder = (f: Pick<MailFolder, "kind">) => f.kind === "project" || f.kind === "custom";

/**
 * Vorhandenen Outlook-Ordner selbst einem Projekt zuordnen (Audit Mail #10; Rückmeldung 20.11.: schon vorhandene
 * Outlook-Ordner anzeigen und ganz einem Projekt zuordnen können) – egal wo er in Outlook liegt: er bleibt dort und heißt weiter so, alle Mails darin und künftige gehören
 * zum Projekt. Die Wahl gilt vor jeder Erkennung (Ordner-ID in der Projektdatei, graph/docs.ts `outlookFolders`, und am
 * Ordner selbst) und wird beim nächsten Abgleich nicht zurückgedreht (graph/map.ts).
 */
export function linkOutlookFolder(s: State, folderId: ID, projectId: ID): boolean {
  const folder = findIn(s.mailFolders, (f) => f.id === folderId);
  const project = findIn(s.projects, (p) => p.id === projectId);
  if (!folder || !project || !linkableFolder(folder)) return false;
  const old = folder.projectId ? findIn(s.projects, (p) => p.id === folder.projectId) : undefined;
  if (old && old.id !== project.id) {
    old.outlookFolderIds = old.outlookFolderIds.filter((x) => x !== folder.id);
    for (const [conv, pid] of Object.entries(s.conversations)) if (pid === old.id && s.mails.some((m) => m.folderId === folder.id && m.conversationId === conv)) delete s.conversations[conv];
  }
  // gemerkte Zuordnung aus den Projektdateien (graph/map.ts bindProjectFolders) gleich mitziehen
  const gid = folder.graph?.id;
  const address = s.mailboxes.find((m) => m.id === folder.mailboxId)?.address.toLowerCase();
  if (gid && address) {
    for (const p of s.projects) if (p.graph?.extra?.[`outlook:${address}`] === gid && p.id !== project.id) delete p.graph.extra[`outlook:${address}`];
    if (project.graph) project.graph.extra = { ...(project.graph.extra ?? {}), [`outlook:${address}`]: gid };
  }
  folder.projectId = project.id;
  folder.kind = "project";
  if (!project.outlookFolderIds.includes(folder.id)) project.outlookFolderIds.push(folder.id);
  for (const m of s.mails) {
    if (m.folderId !== folder.id || m.isDraft) continue;
    s.conversations[m.conversationId] = project.id;
    delete m.aufAbruf;
  }
  log(s, "from-outlook", t("mail.folderLinked", { folder: folder.name, project: projectTitle(project, s) }));
  return true;
}

/**
 * Zuordnung eines Outlook-Ordners lösen: der Ordner bleibt in Outlook unverändert, seine Mails gehören keinem Projekt
 * mehr (außer sie sind anders zugeordnet). Die Projektdatei vergisst die Ordner-ID.
 */
export function unlinkOutlookFolder(s: State, folderId: ID): boolean {
  const folder = findIn(s.mailFolders, (f) => f.id === folderId);
  if (!folder?.projectId) return false;
  const project = findIn(s.projects, (p) => p.id === folder.projectId);
  const address = s.mailboxes.find((m) => m.id === folder.mailboxId)?.address.toLowerCase();
  if (project) {
    project.outlookFolderIds = project.outlookFolderIds.filter((x) => x !== folder.id);
    if (address && project.graph?.extra?.[`outlook:${address}`] && project.graph.extra[`outlook:${address}`] === folder.graph?.id) delete project.graph.extra[`outlook:${address}`];
    for (const m of s.mails) if (m.folderId === folder.id && s.conversations[m.conversationId] === project.id) delete s.conversations[m.conversationId];
  }
  delete folder.projectId;
  // Lage entscheidet wieder (unter „Projekte“ bleibt es ein Projektordner ohne Projekt)
  const parent = folder.parentId ? s.mailFolders.find((f) => f.id === folder.parentId) : undefined;
  folder.kind = parent?.kind === "projects" ? "project" : "custom";
  if (project) log(s, "from-outlook", t("mailview.folderUnlinked", { folder: folder.name, project: projectTitle(project, s) }));
  return true;
}

/**
 * Vorschlag (nie still, Audit Mail #10): Ordner ohne Projekt, dessen Name genau einer Projekt-Bezeichnung entspricht
 * (Bezeichnung, Outlook-Namensmuster oder „<Nummer> …“). Nur eindeutige Treffer; der Mensch bestätigt per Menü.
 */
export function folderSuggestion(s: State, folder: MailFolder) {
  if (folder.projectId || !linkableFolder(folder)) return undefined;
  const name = folder.name.trim().toLowerCase();
  const hits = s.projects.filter((p) => !p.archived && (p.name.trim().toLowerCase() === name || projectTitle(p, s).trim().toLowerCase() === name || nameFor(s, "outlook", p).trim().toLowerCase() === name || (!!p.number && name.startsWith(`${p.number.toLowerCase()} `))));
  return hits.length === 1 ? hits[0] : undefined;
}

/** Outlook-Projektordner eines Postfachs (legt ihn bei Bedarf an) */
export function ensureProjectFolder(s: State, mailboxId: ID, projectId: ID): ID {
  // geteilte Kopien liegen in einem gedachten Postfach je Projekt (`share:<Projekt>`, domain/mail-share.ts): dort gibt
  // es keinen Outlook-Ordner – sonst reihte der Abgleich `mailFolder.create` für ein Postfach ein, das Outlook nicht
  // kennt (Rückmeldung 24.11.2026: 51× „Postfach share:pf-… unbekannt“). Die Kopie bleibt in ihrem Eingang.
  if (isShareBox(mailboxId)) return folderId(mailboxId, "inbox");
  const id = projectFolderId(mailboxId, projectId);
  if (!rawItems(s.mailFolders).some((f) => f.id === id)) {
    const p = s.projects.find((x) => x.id === projectId)!;
    const parent = ensureProjectsParent(s, mailboxId);
    s.mailFolders.push({ id, mailboxId, parentId: parent, name: nameFor(s, "outlook", p), kind: "project", projectId });
    if (!p.outlookFolderIds.includes(id)) p.outlookFolderIds.push(id);
  }
  return id;
}

/**
 * Verschiebt eine Mail in einen Ordner. Projektordner sind an Projekte gebunden:
 * hineinschieben ordnet die Konversation zu, herausschieben in den Posteingang löst sie.
 */
export function moveMail(s: State, mailId: ID, targetFolderId: ID, origin: "bergwork" | "outlook" = "bergwork") {
  const mail = findIn(s.mails, (m) => m.id === mailId);
  const target = findIn(s.mailFolders, (f) => f.id === targetFolderId);
  if (!mail || !target) return;
  if (target.kind === "project" && target.projectId) {
    assignConversation(s, mail.conversationId, target.projectId, origin);
    mail.folderId = target.id;
    return;
  }
  if (mail.folderId.includes(":p:") && target.kind === "inbox") {
    assignConversation(s, mail.conversationId, null, origin);
  }
  mail.folderId = target.id;
}

/**
 * Zielordner für Anhänge einer Mail nach der Regel des Projekts: `{Eingang}` am Anfang des Pfads steht für den
 * Eingangsordner nach dem Muster des Unternehmens (gesendete Mails: Ausgangsordner, `*Ausgang*`), sonst beginnt der
 * Pfad an der Projektwurzel. Endet er mit einem Platzhalter, bekommt jede Mail ihren Ordner (über `sourceMailId`
 * wiedergefunden); ergibt der Platzhalter denselben Namen (gleicher Absender, gleicher Tag), teilen sie ihn (#346). Scheitert nie am Pfad (Rückmeldung 23.11.2026): fehlende Ordner werden angelegt, `{…}`
 * ohne Bedeutung ist ein Ordnername, `*` trifft einen vorhandenen Ordner (`*_Eingang`: 01_ oder 03_).
 * Was dabei abgeleitet wurde, kommt in `notes` (Protokoll). null = Projekt ohne Ablage.
 */
/**
 * Wiederholung eines durch einen Absturz unterbrochenen Laufs (domain/resume.ts): was der erste Versuch schon angelegt
 * hat, übernehmen statt „Name (2)“ – nur, was der Aufrufer vorab geprüft hat: `folder` = Ordner dieser Mail (gleicher
 * Name, leer oder mit genau ihren Dateien; `"any"` nur zum Auflösen des Pfads), `files` = gleicher Name und Inhalt.
 */
export interface ResumeAdopt {
  folder?: ID | "any";
  files: ReadonlySet<ID>;
}

/** „Plan.pdf“ → „Plan (2).pdf“ wie beim Ablegen (Ordner/Dateien ohne Endung: „Name (2)“) */
export function numberedAttachmentName(clean: string, n: number): string {
  const dot = clean.lastIndexOf(".");
  return dot > 0 ? `${clean.slice(0, dot)} (${n})${clean.slice(dot)}` : `${clean} (${n})`;
}

/** Vorhandener Knoten gleichen Namens, den ein wiederholter Lauf für diese Mail übernehmen darf */
function adoptable(s: State, rootId: ID, parentId: ID | null, name: string, kind: FileNode["kind"], mail: MailMessage): FileNode | undefined {
  const lower = name.toLowerCase();
  return findIn(s.files, (f) => f.rootId === rootId && f.parentId === parentId && f.kind === kind && !f.trashedAt && f.name.toLowerCase() === lower && (!f.sourceMailId || f.sourceMailId === mail.id));
}

export function attachmentFolder(s: State, projectId: ID, mail: MailMessage, rule: AttachmentRule = ruleOf(s, projectId), notes: string[] = [], adopt?: ResumeAdopt): ID | null | undefined {
  const rootId = `root:${projectId}`;
  if (!s.fileRoots.some((r) => r.id === rootId)) return undefined;
  const incoming = mail.direction === "in";
  const perMail = isPerMailPath(rule.path);
  // Gesendetes: gleiche Regel im Ausgangsordner, der Empfänger steht für {Absender}
  const path = incoming ? withInboxToken(rule.path) : withRuleRole(perMail ? rule.path.split("/").pop()! : "", "outgoing");
  const role = ruleRole(path);
  const who = incoming ? mail.from : mail.to[0] ?? { name: unknownName(), email: "" };
  const segments = resolveRulePath(path, { ...mail, from: who });
  for (const name of ruleLiterals(path)) notes.push(t("setup.pathLiteral", { name }));
  const nowIso = new Date().toISOString();
  const findFolder = (parentId: ID | null, name: string) => matchFolder(s, projectId, parentId, name, notes);
  const plain = plainFolderName;
  // `{Eingang}`: der vorhandene Eingangsordner (Muster des Unternehmens), sonst wird er nach dem Muster angelegt
  let parentId: ID | null = role ? roleFolderId(s, projectId, role, notes) : null;
  const head = role && !parentId ? rolePattern(s, role).split("/") : [];
  for (const name of [...head, ...(perMail ? segments.slice(0, -1) : segments)]) {
    let node = findFolder(parentId, name);
    if (!node) {
      node = { id: uid("f"), rootId, parentId, name: plain(name), kind: "folder", createdAt: nowIso, modifiedAt: nowIso, modifiedBy: s.me };
      s.files.push(node);
      notes.push(t("setup.pathCreated", { name: node.name }));
    }
    parentId = node.id;
  }
  if (!perMail || !segments.length) return parentId;
  const own = findIn(s.files, (f) => f.rootId === rootId && f.parentId === parentId && f.kind === "folder" && f.sourceMailId === mail.id && !f.trashedAt);
  if (own) return own.id;
  const base = plain(segments[segments.length - 1]!);
  if (adopt?.folder) {
    const again = adoptable(s, rootId, parentId, base, "folder", mail);
    if (again && (adopt.folder === "any" || adopt.folder === again.id)) {
      if (adopt.folder !== "any") again.sourceMailId = mail.id;
      return again.id;
    }
  }
  // Gleicher Zielname: den vorhandenen Ordner nehmen (#346, Windows-Abnahme 0.1.78: die zweite Mail desselben Absenders
  // am selben Tag landete in „<Datum> - <Absender> (3)“). Wie online „anlegen mit fail, bei 409 übernehmen“; „(n)“ gibt
  // es nur noch für gleichnamige Dateien darin
  const there = findFolder(parentId, base);
  if (there) return there.id;
  const folder = { id: uid("f"), rootId, parentId, name: base, kind: "folder" as const, createdAt: mail.date, modifiedAt: mail.date, modifiedBy: s.me, sourceMailId: mail.id };
  s.files.push(folder);
  return folder.id;
}

/**
 * Anhänge einer eingegangenen Projektmail nach der Regel des Projekts ablegen – genau einmal pro Nachricht.
 * Regel z. B. `{Eingang}/{Datum} - {Absender}`: endet der Pfad mit einem Platzhalter, bekommt jede Mail
 * einen eigenen Ordner (ohne Anhänge nur, wenn „Ordner auch ohne Anhänge“ an ist), sonst landen alle Anhänge im
 * selben Ordner. Abgeschaltete Regel: nichts ablegen.
 */
/**
 * Schon in diesem Projekt abgelegt? Die Kennung an der Mail zeigt auf den Ordner der Ablage; liegt er in einem anderen
 * Projekt (Unterhaltung seither umgezogen), wird im neuen Projekt abgelegt (#276).
 */
export function filedIn(s: Pick<State, "files">, mail: Pick<MailMessage, "archivedFolderId">, projectId: ID | undefined): boolean {
  return filedState(s, mail, projectId) === "yes";
}

/**
 * Wie `filedIn`, dreiwertig (#293): `unknown` = die Kennung zeigt auf einen Ordner, den dieser Stand nicht (mehr) kennt
 * (gelöscht, Bestand neu aufgebaut) – dann ist weder „abgelegt“ belegt noch sicher, dass nichts abgelegt ist. Wer ablegt,
 * tut dann nichts und meldet es, statt „schon abgelegt“ zu sagen oder doppelt abzulegen.
 */
export function filedState(s: Pick<State, "files">, mail: Pick<MailMessage, "archivedFolderId">, projectId: ID | undefined): "yes" | "no" | "unknown" {
  const at = mail.archivedFolderId;
  if (!at) return "no";
  if (!projectId) return "yes";
  if (at.startsWith("root:")) return at === `root:${projectId}` ? "yes" : "no";
  const node = s.files.find((f) => f.id === at);
  if (!node) return "unknown";
  return node.rootId === `root:${projectId}` ? "yes" : "no";
}

export function archiveIncoming(s: State, mail: MailMessage, byAutomation?: AttachmentRule, notes?: string[], adopt?: ResumeAdopt) {
  // umgezogen (Etappe 7): ablegen nur noch durch die Automation „Mailanhänge ablegen“ (mail_attachments_file);
  // Ergebnis steht in `mail.archivedFolderId`
  // „nur für mich“: nur von Hand bzw. über die Schnittstelle ablegen
  if (!byAutomation && (legacyFilingOff(s) || nichtVonSelbst(s)(mail.conversationId))) return;
  // geteilte Kopien: die Anhänge hat der Zuordner schon in denselben Projektordner gelegt
  // von einem Kollegen übernommene Zuordnung (mail-links.ts): er hat die Anhänge schon abgelegt
  // gesendete Mails ebenso – in den Ausgangsordner (attachmentFolder; Rückmeldung 24.11.2026: gesendete Mail ins Projekt
  // gezogen, Anhang landete im Eingang)
  if (mail.isDraft || mail.shared) return;
  // abgelegt nur mit Beleg; Ordner der früheren Ablage unbekannt: nichts tun (weder „abgelegt“ noch doppelt, #293)
  const filed = filedState(s, mail, s.conversations[mail.conversationId]);
  if (filed === "yes") return;
  if (filed === "unknown") {
    notes?.push(t("mail.filedFolderUnknown"));
    return;
  }
  // dieselbe Mail im Team: genau einer legt ab (domain/mail-filer.ts)
  if (s.mailLinks && !filesHere(s, mail)) return;
  const projectId = s.conversations[mail.conversationId];
  if (!projectId) return;
  const rule = byAutomation ?? ruleOf(s, projectId);
  if (!rule.enabled) return;
  const rootId = `root:${projectId}`;
  const attachments = mail.attachments.filter((a) => !(rule.skipInlineImages && isInlineImage(a)));
  if (!attachments.length && rule.emptyFolders === false) {
    // nichts abzulegen und kein leerer Ordner gewünscht – trotzdem als erledigt merken (Idempotenz)
    if (s.fileRoots.some((r) => r.id === rootId)) mail.archivedFolderId = rootId;
    return;
  }
  const target = attachmentFolder(s, projectId, mail, rule, notes, adopt);
  if (target === undefined) return;
  const siblings = where(s.files, (f) => f.rootId === rootId && f.parentId === target && !f.trashedAt);
  // Wiederholung nach Absturz: vom ersten Versuch schon abgelegt (gleicher Name, gleicher Inhalt) → übernehmen; die
  // Namen zählen dabei wie beim ersten Versuch („a.pdf“, „a (2).pdf“ bei zwei gleichnamigen Anhängen)
  const pool = new Map(siblings.filter((f) => f.kind === "file" && adopt?.files.has(f.id)).map((f) => [f.name.toLowerCase(), f] as const));
  const used = new Set(siblings.filter((f) => !pool.has(f.name.toLowerCase())).map((f) => f.name.toLowerCase()));
  for (const a of attachments) {
    const clean = safeName(a.name);
    let fileName = clean;
    for (let n = 2; used.has(fileName.toLowerCase()); n += 1) fileName = numberedAttachmentName(clean, n);
    used.add(fileName.toLowerCase());
    const again = pool.get(fileName.toLowerCase());
    if (again) {
      again.sourceMailId = mail.id;
      pool.delete(fileName.toLowerCase());
      continue;
    }
    s.files.push({
      id: uid("f"),
      rootId,
      parentId: target,
      name: fileName,
      kind: "file",
      mime: a.mime,
      size: a.size,
      createdAt: mail.date,
      modifiedAt: mail.date,
      modifiedBy: s.me,
      content: a.content,
      sourceMailId: mail.id,
    });
  }
  // Wurzel als Ziel: Mail trotzdem als abgelegt markieren (Idempotenz)
  mail.archivedFolderId = target ?? rootId;
}

/** Dateiname der abgelegten Mail: „{Datum} {Betreff}.eml“ (Platzhalter wie im Regelpfad, unzulässige Zeichen ersetzt) */
export function mailCopyName(mail: Pick<MailMessage, "date" | "from" | "subject">, pattern = `${token("date")} ${token("subject")}`): string {
  const base = resolveRulePath(pattern.replace(/\.eml$/i, "").replace(/[/*]/g, " "), mail)[0] ?? t("common.message");
  return `${base.slice(0, 120).trim()}.eml`;
}

/**
 * Die Mail selbst als .eml in den Ordner, in den ihre Anhänge kommen (gleiche Regel, gleicher Ordner je Mail) –
 * genau einmal je Mail (auch eine gelöschte Kopie zählt). Ohne `content` kommt der Inhalt aus Outlook
 * (`GET …/messages/{id}/$value`, graph/sync.ts `fillAttachments`); bis dahin wird nichts geschrieben.
 */
export function fileMailCopy(s: State, mail: MailMessage, rule: AttachmentRule, opts: { name?: string; content?: FileNode["content"]; size?: number; notes?: string[]; adopt?: ResumeAdopt } = {}): { node: FileNode; already: boolean } | null {
  const projectId = s.conversations[mail.conversationId];
  if (!projectId || mail.isDraft || mail.shared) return null;
  const rootId = `root:${projectId}`;
  const existing = findIn(s.files, (f) => f.rootId === rootId && f.kind === "file" && f.mailCopy === true && f.sourceMailId === mail.id);
  if (existing) return { node: existing, already: true };
  const target = attachmentFolder(s, projectId, mail, rule, opts.notes, opts.adopt);
  if (target === undefined) return null;
  const clean = mailCopyName(mail, opts.name);
  // Wiederholung nach Absturz: dieselbe .eml (Name aus Datum und Betreff, gleicher Inhalt vorab geprüft) übernehmen
  const again = opts.adopt && adoptable(s, rootId, target, clean, "file", mail);
  if (again && opts.adopt!.files.has(again.id)) {
    again.sourceMailId = mail.id;
    again.mailCopy = true;
    return { node: again, already: true };
  }
  const used = new Set(where(s.files, (f) => f.rootId === rootId && f.parentId === target && !f.trashedAt).map((f) => f.name.toLowerCase()));
  const stem = clean.slice(0, -4);
  let name = clean;
  for (let n = 2; used.has(name.toLowerCase()); n += 1) name = `${stem} (${n}).eml`;
  const node: FileNode = {
    id: uid("f"),
    rootId,
    parentId: target,
    name,
    kind: "file",
    mime: "message/rfc822",
    ...(opts.size !== undefined ? { size: opts.size } : {}),
    createdAt: mail.date,
    modifiedAt: mail.date,
    modifiedBy: s.me,
    ...(opts.content ? { content: opts.content } : {}),
    sourceMailId: mail.id,
    mailCopy: true,
  };
  s.files.push(node);
  return { node, already: false };
}

/**
 * Ordner unter `parentId`, der zu `name` passt (ohne Änderung am Stand): `*` = beliebige Zeichen, sonst gleicher Name
 * (ohne Groß-/Kleinschreibung). Mehrere Treffer: der erste nach Name (steht in `notes`). Auch für Eingangs- und
 * Ausgangsordner (domain/folder-roles.ts `roleFolderId`).
 */
export function matchFolder(s: State, projectId: ID, parentId: ID | null, name: string, notes: string[] = []): FileNode | undefined {
  const rootId = `root:${projectId}`;
  const folders = where(s.files, (f) => f.rootId === rootId && f.parentId === parentId && f.kind === "folder" && !f.trashedAt);
  if (!name.includes("*")) return folders.find((f) => f.name.toLowerCase() === name.toLowerCase());
  const re = new RegExp(`^${name.split("*").map(escapeRe).join(".*")}$`, "i");
  const hits = folders.filter((f) => re.test(f.name)).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
  if (hits.length > 1) notes.push(t("setup.pathWildcard", { pattern: name, count: hits.length, name: hits[0]!.name }));
  return hits[0];
}

/**
 * Vorhandener Eingangs- bzw. Ausgangsordner eines Projekts nach dem Muster des Unternehmens (ändert nichts); null =
 * keiner passt. Ohne eingestelltes Muster zählt die Vorgabe in beiden Sprachen. Mehrere Treffer: der erste nach Name.
 */
export function roleFolderId(s: State, projectId: ID, role: FolderRole, notes: string[] = []): ID | null {
  const rootId = `root:${projectId}`;
  for (const pattern of rolePatterns(s, role)) {
    let parentId: ID | null = null;
    for (const name of pattern.split("/")) {
      parentId = matchFolder(s, projectId, parentId, name, notes)?.id ?? null;
      if (!parentId) break;
    }
    const node = parentId ? findIn(s.files, (f) => f.id === parentId) : undefined;
    if (node && node.rootId === rootId && node.kind === "folder" && !isInTrash(s, node)) return node.id;
  }
  return null;
}

/** Name eines neu angelegten Ordners zu einem Muster: kein Treffer für `*_Eingang` → „Eingang“ */
export const plainFolderName = (name: string) => (name.includes("*") ? name.replace(/\*+/g, "").replace(/^[\s_.-]+|[\s_.-]+$/g, "") || name.replace(/\*+/g, "") : name);

const escapeRe = (x: string) => x.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

function safeName(name: string) {
  return name.replace(/[\\/:*?"<>|]+/g, " ").replace(/\s+/g, " ").trim() || t("common.unknown");
}

/** Kontaktvorschläge des Unternehmens (fehlt = an, keine ausgeschlossenen Domains) */
export function contactSuggestionsOf(s: State): ContactSuggestions {
  return s.setup?.contactSuggestions ?? { enabled: true, excludeDomains: [] };
}

/** Werden Absender (einer Mail dieses Projekts) als Kontakt vorgeschlagen? Projekt vor Unternehmen; Domain-Ausnahmen gelten immer */
export function suggestsContact(s: State, email: string, projectId: ID | undefined): boolean {
  const setup = contactSuggestionsOf(s);
  const project = s.projects.find((p) => p.id === projectId);
  if (!(project?.contactSuggestions ?? setup.enabled)) return false;
  const domain = email.split("@")[1]?.toLowerCase() ?? "";
  return !setup.excludeDomains.some((d) => {
    const x = d.trim().toLowerCase().replace(/^@/, "");
    return !!x && (domain === x || domain.endsWith(`.${x}`));
  });
}

/** Domains aus einer Eingabe (Komma, Leerzeichen, Zeilen; „@“ und Adressen werden zur Domain) */
export function parseDomains(text: string): string[] {
  const out: string[] = [];
  for (const raw of text.split(/[\s,;]+/)) {
    const d = raw.trim().toLowerCase().replace(/^.*@/, "");
    if (d && !out.includes(d)) out.push(d);
  }
  return out;
}

/** Kontaktvorschlag aus Absender (eindeutig über die Mailadresse, nie Mitarbeiter) */
export function suggestContact(s: State, from: Address, projectId: ID | undefined, mailboxId: ID) {
  const email = from.email.trim().toLowerCase();
  if (!email || s.people.some((p) => p.email.toLowerCase() === email)) return;
  const existing = findIn(s.contacts, (c) => c.emails.some((e) => e.toLowerCase() === email));
  if (existing) {
    if (projectId && !existing.projectIds.includes(projectId)) existing.projectIds.push(projectId);
    return;
  }
  if (!suggestsContact(s, email, projectId)) return;
  const box = s.mailboxes.find((m) => m.id === mailboxId);
  s.contacts.push({
    id: uid("c"),
    name: from.name || email,
    emails: [email],
    phones: [],
    status: "suggested",
    ownerId: box?.kind === "personal" ? box.ownerId : undefined,
    projectIds: projectId ? [projectId] : [],
    source: "mail",
    createdAt: new Date().toISOString(),
    // keine Firma aus der Mail-Domain raten („gmail.com“ ist keine Firma) – trägt man beim Bestätigen ein
  });
}

/** Neue eingehende Mail: erbt die Projektzuordnung der Konversation, wird abgelegt */
export function receiveMail(s: State, mail: MailMessage) {
  const bound = s.conversations[mail.conversationId];
  const projectId = bound && s.projects.some((p) => p.id === bound) ? bound : undefined;
  if (projectId) mail.folderId = ensureProjectFolder(s, mail.mailboxId, projectId);
  s.mails.push(mail);
  archiveIncoming(s, mail);
  suggestContact(s, mail.from, projectId, mail.mailboxId);
  if (projectId) {
    const p = s.projects.find((x) => x.id === projectId);
    if (p) p.lastActivity = mail.date;
    shareNewMessage(s, findIn(s.mails, (m) => m.id === mail.id) ?? mail);
  }
}

/** Thread einer Mail (chronologisch) im selben Postfach */
/** Anhänge, wie Outlook sie zeigt: ohne im Text eingebettete (Signatur-Logos) */
export const shownAttachments = (m: Pick<MailMessage, "attachments">) => m.attachments.filter((a) => !a.inline);

export function threadOf(s: State, mail: MailMessage): MailMessage[] {
  return s.mails
    .filter((m) => m.conversationId === mail.conversationId && m.mailboxId === mail.mailboxId && !m.isDraft)
    .sort((a, b) => a.date.localeCompare(b.date));
}

export function newMessageId() {
  return uid("m");
}
