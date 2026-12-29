// Schnittstelle › Mail (Ausbau 21.11.2026): alles, was der Mail-Reiter ändert – gelesen, Markierung, Archiv,
// Papierkorb, verschieben, senden/zurückholen, Entwurf verwerfen, Anhang ablegen, mit dem Projektteam teilen,
// Outlook-Ordner, Signatur. Senden ist erlaubt (Rückmeldung 20.11.: die Schnittstelle darf alles, was die
// Microsoft-Verwaltung der App erlaubt) – Recht `mail.send`, nicht rückgängig zu machen.

import { filesHere } from "../../../domain/mail-filer";
import { appLog, kurz } from "../../../platform/applog";
import { backToInbox, keepInInbox, retryProjectMove } from "../../../domain/mail-ort";
import type { AttachmentRule, FileContent, FileNode, ID, MailMessage, State } from "../../../domain/types";
import { storedBytes } from "../../../domain/stored-content";
import { archiveConversation, discardDraft, fileAttachment, moveConversation, purgeMails, restoreMails, sendMail, setConversationFlag, setConversationRead, setMailDone, trashConversation, unarchiveConversation, unsendMail, type DraftInput } from "../../../domain/mail-actions";
import { clearConversationCategories, emptyTrashFolder, flagConversation, markFolderRead, saveAttachmentTo, unflagConversation } from "../../../domain/mail-tools";
import { archiveIncoming, attachmentFolder, fileMailCopy, filedState, linkOutlookFolder, mailCopyName, numberedAttachmentName, setCountAnyway, setMailFolderHidden, unlinkOutlookFolder, type ResumeAdopt } from "../../../domain/mail";
import { produce } from "immer";
import { sameBytes } from "../../../domain/resume";
import { setConversationSharing } from "../../../domain/mail-share";
import { setSignature } from "../../../domain/signature-draft";
import { defaultRule, isInlineImage, normalizeRulePath, ruleOf, safeName, setOutlookFolder } from "../../../domain/workspace";
import { myMailboxIds, personalMailboxId } from "../../../domain/selectors";
import { mailView } from "../../../domain/api-views";
import { awaitingReplies, markNoReplyDone } from "../../../domain/no-reply";
import { listConversations } from "../../../domain/mail-actions";
import { arr, bool, obj, str } from "../schema";
import { ApiError, P, bytesOf, change, defineOp, fileRoot, folderAt, listed, locations, needMail, needProject, projectRef, type OpContext, type Where } from "../core";
import { t as tr } from "../../../i18n";

const mailId = str(P("mailId"), { minLength: 1 });
const view = (s: State, m: MailMessage) => mailView(s, m);
const folderOf = (s: State, ref: string) => s.mailFolders.find((f) => f.id === ref || f.graph?.id === ref || f.name.toLowerCase() === ref.toLowerCase());

function needFolder(s: State, ref: string) {
  const f = folderOf(s, ref);
  if (!f) throw new ApiError(404, tr("ops.p.folderId") + `: ${ref}`);
  return f;
}

/**
 * Ein Pfad-Auflöser für beide Ablage-Operationen (Rückmeldung 23.11.2026: Anhänge liefen, .eml scheiterte): Pfad aus dem
 * Aufruf, sonst die Regel des Projekts; leer = Regel des Projekts. Unbekannte `{…}` sind Ordnernamen, kein Fehler.
 */
function filingRule(base: { path: string }, path: string | undefined) {
  const own = normalizeRulePath(path ?? "");
  return { enabled: true, path: own || normalizeRulePath(base.path) || defaultRule().path };
}

/** Was beim Ablegen abgeleitet wurde (Ordner angelegt, Rolle gesetzt, `*`-Treffer) – die Engine schreibt es ins Protokoll */
const withNotes = (notes: string[]) => (notes.length ? { notes: [...new Set(notes)] } : {});

export const MAIL_OPS = [
  defineOp<{ mailId: string; read?: boolean }>({
    name: "mail_read",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/read",
    tag: "Mail",
    input: obj({ mailId, read: bool(P("read")) }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_read.t"), (d) => setConversationRead(d, m.conversationId, myMailboxIds(d), a.read !== false));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ mailId: string; flagged?: boolean; due?: string }>({
    name: "mail_flag",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/flag",
    tag: "Mail",
    input: obj({ mailId, flagged: bool(P("flagged")), due: str(P("due"), { format: "date" }) }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_flag.t"), (d) => {
        const boxes = myMailboxIds(d);
        if (a.flagged === false) unflagConversation(d, m.conversationId, boxes);
        else if (a.due) flagConversation(d, m.conversationId, boxes, a.due);
        else setConversationFlag(d, m.conversationId, boxes, true);
      });
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ mailId: string; archived?: boolean }>({
    name: "mail_archive",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/archive",
    tag: "Mail",
    input: obj({ mailId, archived: bool(P("archived")) }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_archive.t"), (d) => {
        if (a.archived === false) unarchiveConversation(d, m.conversationId, myMailboxIds(d));
        else archiveConversation(d, m.conversationId, myMailboxIds(d));
      });
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ mailId: string; folderId: string }>({
    name: "mail_move",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/move",
    tag: "Mail",
    input: obj({ mailId, folderId: str(P("folderId"), { minLength: 1 }) }, ["mailId", "folderId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      const f = needFolder(s, a.folderId);
      change(ctx, tr("ops.mail_move.t"), (d) => moveConversation(d, m.conversationId, myMailboxIds(d), f.id));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ mailId: string }>({
    name: "mail_trash",
    permission: "mail.write",
    scope: "write",
    destructive: true,
    method: "POST",
    path: "/mails/{mailId}/trash",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    describe: (s, a) => `${tr("ops.mail_trash.t")}: ${s.mails.find((m) => m.id === a.mailId)?.subject ?? a.mailId}`,
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_trash.t"), (d) => trashConversation(d, m.conversationId, myMailboxIds(d)));
      return { trashed: m.conversationId };
    },
  }),
  defineOp<{ mailIds: string[] }>({
    name: "mails_restore",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/restore",
    tag: "Mail",
    input: obj({ mailIds: arr(P("mailIds"), mailId) }, ["mailIds"]),
    run: (ctx, a) => {
      a.mailIds.forEach((id) => needMail(ctx.state(), id));
      change(ctx, tr("ops.mails_restore.t"), (d) => restoreMails(d, a.mailIds));
      return { restored: a.mailIds };
    },
  }),
  defineOp<{ mailIds: string[] }>({
    name: "mails_purge",
    permission: "mail.write",
    scope: "write",
    destructive: true,
    irreversible: true,
    method: "POST",
    path: "/mails/purge",
    tag: "Mail",
    input: obj({ mailIds: arr(P("mailIds"), mailId) }, ["mailIds"]),
    run: (ctx, a) => {
      a.mailIds.forEach((id) => needMail(ctx.state(), id));
      change(ctx, tr("ops.mails_purge.t"), (d) => purgeMails(d, a.mailIds));
      return { purged: a.mailIds };
    },
  }),
  defineOp<{ projectId?: string }>({
    name: "mail_trash_empty",
    permission: "mail.write",
    scope: "write",
    destructive: true,
    irreversible: true,
    method: "POST",
    path: "/mails/trash/empty",
    tag: "Mail",
    input: obj({ projectId: projectRef }),
    run: (ctx, a) => {
      const pid = a.projectId ? needProject(ctx.state(), a.projectId).id : null;
      let n = 0;
      change(ctx, tr("ops.mail_trash_empty.t"), (d) => void (n = emptyTrashFolder(d, myMailboxIds(d), pid)));
      return { purged: n };
    },
  }),
  defineOp<{ folder: string; projectId?: string }>({
    name: "mail_folder_read",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/folders/read",
    tag: "Mail",
    input: obj({ folder: str(P("mailFolderKind"), { minLength: 1 }), projectId: projectRef }, ["folder"]),
    run: (ctx, a) => {
      const pid = a.projectId ? needProject(ctx.state(), a.projectId).id : null;
      let n = 0;
      change(ctx, tr("ops.mail_folder_read.t"), (d) => void (n = markFolderRead(d, myMailboxIds(d), a.folder, pid)));
      return { marked: n };
    },
  }),
  defineOp<{ mailId: string }>({
    name: "mail_categories_clear",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/categories/clear",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_categories_clear.t"), (d) => clearConversationCategories(d, m.conversationId, myMailboxIds(d)));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ mailId: string; done?: boolean }>({
    name: "mail_message_done",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/message-done",
    tag: "Mail",
    input: obj({ mailId, done: bool(P("done")) }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_message_done.t"), (d) => setMailDone(d, m.id, a.done !== false));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ draftId: string }>({
    name: "mail_send",
    aussen: true,
    permission: "mail.send",
    scope: "write",
    irreversible: true,
    method: "POST",
    path: "/mails/drafts/{draftId}/send",
    tag: "Mail",
    input: obj({ draftId: str(P("draftId"), { minLength: 1 }) }, ["draftId"]),
    describe: (s, a) => {
      const m = s.mails.find((x) => x.id === a.draftId);
      return `${tr("ops.mail_send.t")}: ${m?.subject ?? a.draftId} → ${m?.to.map((x) => x.email).join(", ") ?? ""}`;
    },
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.draftId);
      if (!m.isDraft) throw new ApiError(409, tr("ops.p.draftOnly"));
      if (!m.to.length && !m.cc.length && !(m.bcc ?? []).length) throw new ApiError(400, tr("ops.p.noRecipients"));
      // HTML und Zitat des Entwurfs mitnehmen – ohne sie ginge er als reiner Text hinaus (Bilder, Größen, Links weg; #266)
      const input: DraftInput = { id: m.id, mailboxId: m.mailboxId, to: m.to, cc: m.cc, bcc: m.bcc ?? [], subject: m.subject, body: m.body, html: m.html, quoted: m.quoted, attachments: m.attachments, conversationId: m.conversationId, inReplyTo: m.inReplyTo };
      const id = change(ctx, tr("ops.mail_send.t"), (d) => sendMail(d, input, ctx.now()));
      return view(ctx.state(), needMail(ctx.state(), id));
    },
  }),
  defineOp<{ mailId: string }>({
    name: "mail_unsend",
    permission: "mail.send",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/unsend",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      let ok = false;
      change(ctx, tr("ops.mail_unsend.t"), (d) => void (ok = unsendMail(d, m.id)));
      if (!ok) throw new ApiError(409, tr("ops.mail_unsend.d"));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ draftId: string }>({
    name: "mail_draft_discard",
    permission: "mail.draft",
    scope: "write",
    destructive: true,
    method: "POST",
    path: "/mails/drafts/{draftId}/discard",
    tag: "Mail",
    input: obj({ draftId: str(P("draftId"), { minLength: 1 }) }, ["draftId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.draftId);
      if (!m.isDraft) throw new ApiError(409, tr("ops.p.draftOnly"));
      change(ctx, tr("ops.mail_draft_discard.t"), (d) => discardDraft(d, m.id));
      return { discarded: m.id };
    },
  }),
  defineOp<Where & { mailId: string; attachmentId: string; path?: string; byRule?: boolean }>({
    name: "mail_attachment_save",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/attachments/{attachmentId}/save",
    tag: "Mail",
    input: obj({ mailId, attachmentId: str(P("attachmentId"), { minLength: 1 }), projectId: projectRef, area: str(P("area"), { enum: ["personal", "company"] }), path: str(P("toFolder")), byRule: bool(P("byRule")) }, ["mailId", "attachmentId"]),
    access: (s, a) => [{ permission: "mail.read" }, { permission: "files.write", where: locations(s, a, a.path ?? "") }],
    run: async (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      if (!m.attachments.some((x) => x.id === a.attachmentId)) throw new ApiError(404, a.attachmentId);
      // nach der Anhangsregel des Projekts (wie „In Projekt ablegen“) oder in einen bestimmten Ordner
      if (a.byRule || (a.projectId && a.path === undefined)) {
        const pid = needProject(s, a.projectId ?? s.conversations[m.conversationId] ?? "").id;
        const id = change(ctx, tr("ops.mail_attachment_save.t"), (d) => fileAttachment(d, m.id, a.attachmentId, pid, ctx.now()));
        if (!id) throw new ApiError(409, tr("ops.mail_attachment_save.t"));
        return { id };
      }
      const rootId = fileRoot(s, a);
      const parentId = await folderAt(ctx, rootId, a.path ?? "", true);
      const node = change(ctx, tr("ops.mail_attachment_save.t"), (d) => saveAttachmentTo(d, m.id, a.attachmentId, { rootId, parentId }, ctx.now()));
      if (!node) throw new ApiError(409, tr("ops.mail_attachment_save.t"));
      return { id: node.id, name: node.name };
    },
  }),
  // Etappe 7: die Anhang-Regel ist eine Automation – sie ruft diese Operation (mitgeliefert: „Mailanhänge ablegen“)
  defineOp<{ mailId: string; path?: string; skipInlineImages?: boolean; emptyFolders?: boolean }>({
    name: "mail_attachments_file",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/attachments/file",
    tag: "Mail",
    input: obj({ mailId, path: str(P("attachmentPath")), skipInlineImages: bool(P("skipInline")), emptyFolders: bool(P("emptyFolders")) }, ["mailId"]),
    access: (s, a) => {
      const m = s.mails.find((x) => x.id === a.mailId);
      const projectId = m ? s.conversations[m.conversationId] : undefined;
      return [{ permission: "mail.read" }, { permission: "files.write", where: projectId ? locations(s, { projectId }, (a.path ?? ruleOf(s, projectId).path).split("/")[0]!.replace(/^\{.*\}$/, "")) : ["project"] }];
    },
    run: async (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      const projectId = s.conversations[m.conversationId];
      if (!projectId) throw new ApiError(409, tr("ops.mail_attachments_file.noProject"));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      const filed = filedState(s, m, projectId);
      if (filed === "yes") {
        // „schon abgelegt“ nur mit Beleg (#339): jeder abgelegte Anhang liegt auf der Platte (Inhalt ist die eigene Datei)
        // oder in Microsoft 365 (Graph-ID). Sonst erneut ablegen – lokal nicht sicher: online –, ohne zweiten Knoten
        const offen = s.files.filter((f) => f.kind === "file" && f.sourceMailId === m.id && !f.mailCopy && !f.trashedAt && f.rootId === `root:${projectId}` && !f.graph && !(f.content?.type === "blob" && f.content.key === `local:${f.id}`) && !(f.content?.type === "blob" && f.content.key.startsWith(`local:${f.id}@`)));
        if (!offen.length) {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          appLog("info", "ablage", `Anhänge Mail ${kurz(m.id)}: schon abgelegt (${kurz(m.archivedFolderId)})`);
          return { folderId: m.archivedFolderId, files: 0, already: true };
        }
        const alle = s.files.filter((f) => f.kind === "file" && f.sourceMailId === m.id && !f.mailCopy && !f.trashedAt && f.rootId === `root:${projectId}`).length;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        const online = ctx.files ? (await import("../../../platform/filesync")).anhaengeNachholen(offen.map((f) => f.id), "erneut zugeordnet") : 0;
        const ohneInhalt = offen.filter((f) => !f.content).length;
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "ablage", `Anhänge Mail ${kurz(m.id)}: schon abgelegt, ${offen.length} von ${alle} nicht am Ziel – erneut abgelegt: ${online} online, ${ohneInhalt} warten auf den Inhalt aus Outlook`);
        return { folderId: m.archivedFolderId, files: online, already: false };
      }
      // früher abgelegt, Ordner hier unbekannt (gelöscht bzw. Bestand neu): kein „schon abgelegt“ ohne Beleg, kein Doppel (#293)
      if (filed === "unknown") {
        // i18n-ignore (Protokoll, nicht für Nutzer)
        appLog("warn", "ablage", `Anhänge Mail ${kurz(m.id)}: Ordner der früheren Ablage (${kurz(m.archivedFolderId)}) unbekannt – nicht abgelegt, nicht als abgelegt gemeldet`);
        throw new ApiError(409, tr("mail.filedFolderUnknown"));
      }
      // dieselbe Mail im Team: ein anderer legt ab (domain/mail-filer.ts)
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (s.mailLinks && !filesHere(s, m)) return (appLog("info", "ablage", `Anhänge Mail ${kurz(m.id)}: nicht hier, ein Kollege legt ab`), { folderId: null, files: 0, already: true });
      const base = ruleOf(s, projectId);
      const rule = { ...filingRule(base, a.path), skipInlineImages: a.skipInlineImages ?? base.skipInlineImages, ...(a.emptyFolders ?? base.emptyFolders) !== undefined ? { emptyFolders: a.emptyFolders ?? base.emptyFolders } : {} };
      // Wiederholung nach Absturz: schon Abgelegtes (gleicher Name, gleicher Inhalt) übernehmen statt „(2)“
      const adopt = ctx.resume ? await resumeAdopt(ctx, projectId, m, rule, withNumbers(m.attachments.filter((x) => !(rule.skipInlineImages && isInlineImage(x)))).map(({ x, name }) => ({ name, size: x.size, bytes: async () => (x.content ? bytesOf({ id: x.id, rootId: "", parentId: null, name: x.name, kind: "file", mime: x.mime, size: x.size, content: x.content, createdAt: m.date, modifiedAt: m.date, modifiedBy: "" }) : null) }))) : undefined;
      const before = ctx.state().files.length;
      const notes: string[] = [];
      change(ctx, tr("ops.mail_attachments_file.t"), (d) => {
        const mail = d.mails.find((x) => x.id === m.id);
        if (mail) archiveIncoming(d, mail, rule, notes, adopt);
      });
      const files = Math.max(0, ctx.state().files.length - before);
      // Rückmeldung 25.11.2026 (es kam nur die .eml an, Anhänge fehlten): was die Mail mitbrachte und was davon abgelegt wurde
      const known = m.attachments.length;
      const skipped = m.attachments.filter((x) => rule.skipInlineImages && isInlineImage(x)).length;
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "ablage", `Anhänge Mail ${kurz(m.id)} (${m.direction === "in" ? "eingegangen" : "gesendet"}): ${known} bekannt, ${skipped} als Bild im Text übersprungen, ${files} neu im Ordner (inkl. Ordner), ${notes.length} Hinweise, Pfad ${rule.path.split("/").length} Teile${m.graph && known && !m.attachments.some((x) => x.graph) ? ", Anhänge ohne Outlook-ID" : ""}`);
      return { folderId: ctx.state().mails.find((x) => x.id === m.id)?.archivedFolderId ?? null, files, ...withNotes(notes) };
    },
  }),
  // Rückmeldung 22.11.2026: die Automation „Mailanhänge ablegen“ legt auf Wunsch die Mail selbst mit ab. Microsoft liefert
  // über Graph nur MIME (.eml), kein .msg; Outlook öffnet .eml per Doppelklick (interne Notiz decision-mail-eml-filing).
  defineOp<{ mailId: string; path?: string; fileName?: string }>({
    name: "mail_file_eml",
    permission: "files.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/eml/file",
    tag: "Mail",
    input: obj({ mailId, path: str(P("attachmentPath")), fileName: str(P("emlName")) }, ["mailId"]),
    access: (s, a) => {
      const m = s.mails.find((x) => x.id === a.mailId);
      const projectId = m ? s.conversations[m.conversationId] : undefined;
      return [{ permission: "mail.read" }, { permission: "files.write", where: projectId ? locations(s, { projectId }, (a.path ?? ruleOf(s, projectId).path).split("/")[0]!.replace(/^\{.*\}$/, "")) : ["project"] }];
    },
    run: async (ctx, a) => {
      const s = ctx.state();
      const m = needMail(s, a.mailId);
      const projectId = s.conversations[m.conversationId];
      if (!projectId) throw new ApiError(409, tr("ops.mail_attachments_file.noProject"));
      if (m.isDraft) throw new ApiError(409, tr("ops.mail_file_eml.draft"));
      // geteilte Kopie eines Kollegen: liegt schon als .eml im Projekt (.bergwork/mails), seine Ablage gilt
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (m.shared || (s.mailLinks && !filesHere(s, m))) return (appLog("info", "ablage", `.eml Mail ${kurz(m.id)}: nicht hier (${m.shared ? "geteilte Kopie" : "ein Kollege legt ab"})`), { id: null, name: null, already: true });
      const base = ruleOf(s, projectId);
      const rule = { ...base, ...filingRule(base, a.path) };
      const done = s.files.find((f) => f.kind === "file" && f.mailCopy && f.sourceMailId === m.id && f.rootId === `root:${projectId}`);
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (done) return (appLog("info", "ablage", `.eml Mail ${kurz(m.id)}: liegt schon als ${kurz(done.id)}`), { id: done.id, name: done.name, already: true });
      // Original-MIME lädt der Abgleich aus Outlook nach (Bytes unverändert als Blob); ohne Outlook aus der Mail gebaut
      let content: FileContent | undefined;
      let size: number | undefined;
      if (!m.graph) {
        const bytes = new TextEncoder().encode((await import("../../../graph/mime")).buildMime({ ...m, messageId: m.internetMessageId }));
        content = await storedBytes(bytes, false, "message/rfc822");
        size = bytes.length;
      }
      // Wiederholung nach Absturz: dieselbe .eml übernehmen (Inhalt aus Outlook kommt erst später: dann der Name, der
      // aus Datum und Betreff besteht und im Ordner dieser Mail liegt)
      const eml = content;
      const adopt = ctx.resume ? await resumeAdopt(ctx, projectId, m, rule, [{ name: mailCopyName(m, a.fileName?.trim() || undefined), bytes: async () => (eml ? bytesOf({ id: "eml", rootId: "", parentId: null, name: "", kind: "file", content: eml, createdAt: m.date, modifiedAt: m.date, modifiedBy: "" }) : null) }]) : undefined;
      const notes: string[] = [];
      const out = change(ctx, tr("ops.mail_file_eml.t"), (d) => {
        const mail = d.mails.find((x) => x.id === m.id);
        const r = mail ? fileMailCopy(d, mail, rule, { name: a.fileName?.trim() || undefined, content, size, notes, adopt }) : null;
        return r ? { id: r.node.id, name: r.node.name, already: r.already } : null;
      });
      if (!out) throw new ApiError(409, tr("ops.mail_file_eml.noStorage"));
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "ablage", `.eml Mail ${kurz(m.id)}: ${out.already ? "schon abgelegt" : `abgelegt als ${kurz(out.id)}`}${m.graph ? ", Inhalt kommt aus Outlook" : ""}`);
      return { ...out, ...withNotes(notes) };
    },
  }),
  defineOp<{ mailId: string; share: boolean }>({
    name: "mail_share",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/share",
    tag: "Mail",
    input: obj({ mailId, share: bool(P("shareTeam")) }, ["mailId", "share"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_share.t"), (d) => setConversationSharing(d, m.conversationId, a.share, d.me, ctx.now()));
      return { conversationId: m.conversationId, shared: a.share };
    },
  }),
  // Ort in Outlook (domain/mail-ort.ts, Rückmeldung 24.11.2026): wie im Mail-Reader
  defineOp<{ mailId: string }>({
    name: "mail_back_to_inbox",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/back-to-inbox",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      let moved = 0;
      change(ctx, tr("ops.mail_back_to_inbox.t"), (d) => void (moved = backToInbox(d, m.id)));
      return { moved };
    },
  }),
  defineOp<{ mailId: string }>({
    name: "mail_move_retry",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/move-retry",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      if (!ctx.state().conversations[m.conversationId]) throw new ApiError(409, tr("ops.mail_attachments_file.noProject"));
      change(ctx, tr("ops.mail_move_retry.t"), (d) => void retryProjectMove(d, m.id));
      return { mailId: m.id };
    },
  }),
  defineOp<{ mailId: string }>({
    name: "mail_keep_in_inbox",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/keep-in-inbox",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_keep_in_inbox.t"), (d) => keepInInbox(d, m.id));
      return { mailId: m.id };
    },
  }),
  defineOp<Record<string, never>>({
    name: "mail_folders_list",
    permission: "mail.read",
    scope: "read",
    method: "GET",
    path: "/mail/folders",
    tag: "Mail",
    input: obj({}),
    run: (ctx) => {
      const s = ctx.state();
      const boxes = new Set(myMailboxIds(s));
      return { folders: s.mailFolders.filter((f) => boxes.has(f.mailboxId)).map((f) => ({ id: f.id, name: f.name, kind: f.kind, mailboxId: f.mailboxId, parentId: f.parentId, projectId: f.projectId })) };
    },
  }),
  // Filter „Ohne Antwort“ (domain/no-reply.ts): eigene Mails an Externe ohne Antwort seit N Tagen
  defineOp<Record<string, never>>({
    name: "mail_no_reply_list",
    permission: "mail.read",
    scope: "read",
    method: "GET",
    path: "/mail/no-reply",
    tag: "Mail",
    input: obj({}),
    run: (ctx) => {
      const s = ctx.state();
      const box = personalMailboxId(s);
      const ids = listConversations(s, [box], `${box}:all`, null).map((c) => c.id);
      return { mails: [...awaitingReplies(s, ids, [box], ctx.now()).values()].map((m) => view(s, m)) };
    },
  }),
  defineOp<{ mailId: string }>({
    name: "mail_no_reply_done",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/no-reply-done",
    tag: "Mail",
    input: obj({ mailId }, ["mailId"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_no_reply_done.t"), (d) => markNoReplyDone(d, [m], ctx.now()));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ mailId: string; on: boolean }>({
    name: "mail_count_anyway",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mails/{mailId}/count-anyway",
    tag: "Mail",
    input: obj({ mailId, on: bool(P("countAnyway")) }, ["mailId", "on"]),
    run: (ctx, a) => {
      const m = needMail(ctx.state(), a.mailId);
      change(ctx, tr("ops.mail_count_anyway.t"), (d) => setCountAnyway(d, m.conversationId, a.on));
      return view(ctx.state(), needMail(ctx.state(), m.id));
    },
  }),
  defineOp<{ folderId: string; projectId?: string | null; hidden?: boolean }>({
    name: "mail_folder_update",
    permission: "mail.write",
    scope: "write",
    method: "PATCH",
    path: "/mail/folders/{folderId}",
    tag: "Mail",
    input: obj({ folderId: str(P("folderId"), { minLength: 1 }), projectId: str(P("folderProject"), { nullable: true }), hidden: bool(P("hidden")) }, ["folderId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const f = needFolder(s, a.folderId);
      const pid = a.projectId ? needProject(s, a.projectId).id : a.projectId;
      change(ctx, tr("ops.mail_folder_update.t"), (d) => {
        if (pid) linkOutlookFolder(d, f.id, pid);
        else if (pid === null) unlinkOutlookFolder(d, f.id);
        if (a.hidden !== undefined) setMailFolderHidden(d, f.id, a.hidden);
      });
      return { ok: true };
    },
  }),
  defineOp<{ projectId: string; mailbox?: "personal" | "company"; on: boolean }>({
    name: "project_outlook_folder",
    permission: "projects.write",
    scope: "write",
    method: "POST",
    path: "/projects/{projectId}/outlook-folder",
    tag: "Mail",
    input: obj({ projectId: projectRef, mailbox: str(P("mailbox"), { enum: ["personal", "company"] }), on: bool(P("outlookOn")) }, ["projectId", "on"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const p = needProject(s, a.projectId);
      const box = a.mailbox === "company" ? s.company.sharedMailboxId : personalMailboxId(s);
      change(ctx, tr("ops.project_outlook_folder.t"), (d) => setOutlookFolder(d, p.id, box, a.on));
      return { ok: true };
    },
  }),
  defineOp<{ mailbox?: "personal" | "company"; text: string | null }>({
    name: "mail_signature_set",
    permission: "mail.write",
    scope: "write",
    method: "POST",
    path: "/mail/signature",
    tag: "Mail",
    input: obj({ mailbox: str(P("mailbox"), { enum: ["personal", "company"] }), text: str(P("signature"), { nullable: true }) }, ["text"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const box = a.mailbox === "company" ? s.company.sharedMailboxId : personalMailboxId(s);
      change(ctx, tr("ops.mail_signature_set.t"), (d) => setSignature(d, box, a.text));
      return { ok: true };
    },
  }),
];

/**
 * Wiederholung eines durch einen Absturz unterbrochenen Laufs (domain/resume.ts): Zielordner der Ablage von der Platte
 * einlesen (der Zustand spiegelt nur geöffnete Ordner) und Dateien gleichen Namens finden, deren Inhalt dem neu
 * Abzulegenden gleicht. `bytes` null = Inhalt noch nicht geladen (Mail aus Outlook): dann Name und, wenn bekannt, Größe
 * (der Ordner gehört ohnehin dieser Mail).
 */
async function resumeAdopt(ctx: OpContext, projectId: ID, mail: MailMessage, rule: AttachmentRule, wanted: { name: string; size?: number; bytes: () => Promise<Uint8Array | null> }[]): Promise<ResumeAdopt> {
  ctx.flush?.();
  const rootId = `root:${projectId}`;
  // Pfad zum Zielordner (wie die Ablage ihn auflöst, ohne etwas zu ändern) Ebene für Ebene einlesen; zweimal, weil
  // Muster wie `*Eingang*` erst nach dem Einlesen der oberen Ebene treffen
  let target: FileNode | undefined;
  const own = (f: FileNode) => f.sourceMailId === mail.id;
  for (let pass = 0; pass < 2; pass += 1) {
    const chain = folderChain(ctx.state(), projectId, mail, rule);
    let parent: ID | null = null;
    target = undefined;
    for (const name of chain) {
      await listed(rootId, parent);
      const lower = name.toLowerCase();
      const at: ID | null = parent;
      const next: FileNode | undefined = ctx.state().files.find((f) => f.rootId === rootId && f.parentId === at && f.kind === "folder" && !f.trashedAt && f.name.toLowerCase() === lower);
      if (!next) break;
      parent = next.id;
      target = next;
    }
    if (target && chain.length && target.name.toLowerCase() === chain[chain.length - 1]!.toLowerCase()) break;
    target = undefined;
  }
  const files = new Set<ID>();
  if (!target) return { files };
  await listed(rootId, target.id);
  const inside = ctx.state().files.filter((f) => f.rootId === rootId && f.parentId === target!.id && !f.trashedAt);
  const there = inside.filter((f) => f.kind === "file" && (!f.sourceMailId || f.sourceMailId === mail.id));
  for (const w of wanted) {
    const same = there.find((f) => f.name.toLowerCase() === w.name.toLowerCase());
    if (!same) continue;
    try {
      const mine = await w.bytes();
      if (mine === null ? w.size === undefined || same.size === undefined || same.size === w.size : sameBytes(mine, await bytesOf(same))) files.add(same.id);
    } catch {
      // Inhalt nicht lesbar (z. B. nur online): nicht übernehmen, die Ablage legt dann daneben ab
    }
  }
  // Ordner je Mail als ihren übernehmen, wenn er ihr gehört, leer ist oder genau ihre Dateien enthält. Einen
  // gleichnamigen Ordner einer anderen Mail (gleicher Absender, gleicher Tag) teilt sie seit #346 ohnehin – ihre Dateien
  // kommen hinein, dessen Dateien werden nicht übernommen
  const folder = own(target) || !inside.length || files.size > 0 ? target.id : undefined;
  return { files, ...(folder ? { folder } : {}) };
}

/** Anhänge mit dem Namen, unter dem sie abgelegt werden („a.pdf“, „a (2).pdf“ bei gleichnamigen in einer Mail) */
function withNumbers<T extends { name: string }>(list: T[]): { x: T; name: string }[] {
  const used = new Set<string>();
  return list.map((x) => {
    const clean = safeName(x.name);
    let name = clean;
    for (let n = 2; used.has(name.toLowerCase()); n += 1) name = numberedAttachmentName(clean, n);
    used.add(name.toLowerCase());
    return { x, name };
  });
}

/** Namen der Ordner vom Projektordner bis zum Zielordner der Ablage (aufgelöst wie beim Ablegen, ohne Änderung) */
function folderChain(s: State, projectId: ID, mail: MailMessage, rule: AttachmentRule): string[] {
  const names: string[] = [];
  produce(s, (d) => {
    const draftMail = d.mails.find((x) => x.id === mail.id);
    if (!draftMail) return;
    const id = attachmentFolder(d as State, projectId, draftMail, rule, [], { folder: "any", files: new Set() });
    const byId = new Map(d.files.map((f) => [f.id, f] as const));
    for (let cur = id ? byId.get(id) : undefined; cur; cur = cur.parentId ? byId.get(cur.parentId) : undefined) names.unshift(cur.name);
  });
  return names;
}
