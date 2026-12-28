// Schnittstelle › Kontakte, Chat, Notizen (Ausbau 21.11.2026).
// Kontakte: ändern, löschen, bestätigen/verwerfen (Vorschläge), zusammenführen, duplizieren, Projekt und Rolle,
// kopieren/verschieben, aus Text und vCard. Chat: Kanäle/Chats und Nachrichten lesen, senden (nicht rückgängig),
// bearbeiten, löschen, Reaktion, anheften, weiterleiten, Chat anlegen/umbenennen, Anhang ablegen, Aufgabe aus
// Nachricht. Notizen: Notizbücher/Seiten lesen, Seite anlegen (mit Text), ändern, kopieren.

import type { Block, State } from "../../../domain/types";
import { assignToProject, confirmContact, deleteContact, dismissSuggestion, mergeContacts, removeFromProject, setContactRole, updateContact, type ContactPatch } from "../../../domain/contacts";
import { contactFromText, copyPage, duplicateContact, pasteContacts } from "../../../domain/clipboard";
import { importVCards } from "../../../domain/vcard";
import { createChat, deleteChat, editChat, renameChat, resendChat, retryCreateChat, sendChat } from "../../../domain/chat";
import { createTaskFromChat, forwardChat, saveChatAttachmentTo, setPinned } from "../../../domain/chat-tools";
import { toggleReaction } from "../../../domain/chat";
import { createPage, pagesOf, pageText, sectionsOf } from "../../../domain/notes";
import { contactView } from "../../../domain/api-views";
import { uid } from "../../../domain/id";
import { arr, bool, int, obj, str } from "../schema";
import { ApiError, P, change, defineOp, fileRoot, folderAt, locations, needProject, people, projectRef, type Where } from "../core";
import { t as tr } from "../../../i18n";

const contactId = str(P("contactId"), { minLength: 1 });
const messageId = str(P("messageId"), { minLength: 1 });
const channelId = str(P("channelId"), { minLength: 1 });

function needContact(s: State, id: string) {
  const c = s.contacts.find((x) => x.id === id);
  if (!c) throw new ApiError(404, `${tr("ops.p.contactId")}: ${id}`);
  return c;
}
function needMessage(s: State, id: string) {
  const m = s.chat.find((x) => x.id === id);
  if (!m) throw new ApiError(404, `${tr("ops.p.messageId")}: ${id}`);
  return m;
}
function needChannel(s: State, ref: string) {
  const c = s.channels.find((x) => x.id === ref || x.name.toLowerCase() === ref.toLowerCase());
  if (!c) throw new ApiError(404, `${tr("ops.p.channelId")}: ${ref}`);
  return c;
}
const messageView = (s: State, id: string) => {
  const m = s.chat.find((x) => x.id === id);
  return m ? { id: m.id, channelId: m.channelId, authorId: m.authorId, author: s.people.find((p) => p.id === m.authorId)?.name, text: m.text, at: m.at, parentId: m.parentId, replyTo: m.replyTo, reactions: m.reactions, pinned: !!m.pinned, edited: !!m.edited, deleted: !!m.deleted, sent: !!m.graph, ...(m.sendError ? { sendError: m.sendError.text } : {}), attachments: (m.attachments ?? []).map((a) => ({ id: a.id, name: a.name, size: a.size })) } : { id };
};

/** Text → Absätze (Überschrift „# “, Aufzählung „- “, Aufgabe „[ ] “/„[x] “) */
function blocksOf(text: string): Block[] {
  return text.split(/\r?\n/).filter((l, i, all) => l.trim() || (i > 0 && all[i - 1]!.trim())).map((line) => {
    const m = /^(#{1,3}) (.*)$/.exec(line);
    if (m) return { id: uid("b"), type: (`h${m[1]!.length}` as Block["type"]), text: m[2]! };
    const todo = /^\[( |x)\] (.*)$/i.exec(line);
    if (todo) return { id: uid("b"), type: "todo" as const, text: todo[2]!, checked: todo[1]!.toLowerCase() === "x" };
    if (/^[-*] /.test(line)) return { id: uid("b"), type: "bullet" as const, text: line.slice(2) };
    return { id: uid("b"), type: "p" as const, text: line };
  });
}

export const PEOPLE_OPS = [
  // ------------------------------------------------ Kontakte
  defineOp<ContactPatch & { contactId: string; projectId?: string; removeProject?: string; role?: string; confirm?: boolean; dismiss?: boolean; company?: boolean }>({
    name: "contact_update",
    permission: "contacts.write",
    scope: "write",
    method: "PATCH",
    path: "/contacts/{contactId}",
    get tag() { return tr("ops.tag.contacts"); },
    input: obj(
      {
        contactId,
        name: str(P("name")),
        organization: str(P("organization")),
        jobTitle: str(P("jobTitle")),
        emails: arr(P("emails"), str(P("email"))),
        phones: arr(P("phones"), str(P("phone"))),
        address: str(P("postalAddress")),
        notes: str(P("description")),
        projectId: projectRef,
        role: str(P("contactRole")),
        removeProject: str(P("removeProject")),
        confirm: bool(P("confirmSuggestion")),
        dismiss: bool(P("dismissSuggestion")),
      },
      ["contactId"],
    ),
    run: (ctx, a) => {
      const s = ctx.state();
      const c = needContact(s, a.contactId);
      const patch: ContactPatch = {};
      for (const k of ["name", "organization", "jobTitle", "emails", "phones", "address", "notes"] as const) if (a[k] !== undefined) (patch as Record<string, unknown>)[k] = a[k];
      const pid = a.projectId ? needProject(s, a.projectId).id : undefined;
      const drop = a.removeProject ? needProject(s, a.removeProject).id : undefined;
      change(ctx, tr("ops.contact_update.t"), (d) => {
        if (a.dismiss) return dismissSuggestion(d, c.id);
        if (Object.keys(patch).length) updateContact(d, c.id, patch);
        if (a.confirm) confirmContact(d, c.id);
        if (pid) assignToProject(d, c.id, pid, a.role);
        if (pid && a.role) setContactRole(d, pid, c.id, a.role);
        if (drop) removeFromProject(d, c.id, drop);
      });
      const after = ctx.state().contacts.find((x) => x.id === c.id);
      return after ? contactView(ctx.state(), after) : { dismissed: c.id };
    },
  }),
  defineOp<{ contactId: string }>({
    name: "contact_delete",
    permission: "contacts.write",
    scope: "write",
    destructive: true,
    method: "DELETE",
    path: "/contacts/{contactId}",
    get tag() { return tr("ops.tag.contacts"); },
    input: obj({ contactId }, ["contactId"]),
    run: (ctx, a) => {
      const c = needContact(ctx.state(), a.contactId);
      change(ctx, tr("ops.contact_delete.t"), (d) => deleteContact(d, c.id));
      return { deleted: c.id };
    },
  }),
  defineOp<{ keepId: string; dropId: string }>({
    name: "contacts_merge",
    permission: "contacts.write",
    scope: "write",
    destructive: true,
    method: "POST",
    path: "/contacts/merge",
    get tag() { return tr("ops.tag.contacts"); },
    input: obj({ keepId: contactId, dropId: contactId }, ["keepId", "dropId"]),
    run: (ctx, a) => {
      needContact(ctx.state(), a.keepId);
      needContact(ctx.state(), a.dropId);
      change(ctx, tr("ops.contacts_merge.t"), (d) => mergeContacts(d, a.keepId, a.dropId));
      return contactView(ctx.state(), needContact(ctx.state(), a.keepId));
    },
  }),
  defineOp<{ contactIds: string[]; projectId?: string | null; fromProjectId?: string; move?: boolean; duplicate?: boolean }>({
    name: "contacts_copy",
    permission: "contacts.write",
    scope: "write",
    method: "POST",
    path: "/contacts/copy",
    get tag() { return tr("ops.tag.contacts"); },
    input: obj({ contactIds: arr(P("contactIds"), contactId), projectId: str(P("targetProject"), { nullable: true }), fromProjectId: str(P("fromProject")), move: bool(P("cut")), duplicate: bool(P("duplicateContact")) }, ["contactIds"]),
    run: (ctx, a) => {
      const s = ctx.state();
      a.contactIds.forEach((id) => needContact(s, id));
      const pid = a.projectId ? needProject(s, a.projectId).id : null;
      const from = a.fromProjectId ? needProject(s, a.fromProjectId).id : null;
      const ids = change(ctx, tr("ops.contacts_copy.t"), (d) => (a.duplicate ? a.contactIds.map((id) => duplicateContact(d, id, ctx.now())).filter((x): x is string => !!x) : pasteContacts(d, a.contactIds, pid, a.move ? "cut" : "copy", from, ctx.now())));
      return { contacts: ids.map((id) => contactView(ctx.state(), needContact(ctx.state(), id))) };
    },
  }),
  defineOp<{ text: string; projectId?: string; personal?: boolean; vcard?: boolean }>({
    name: "contacts_import",
    permission: "contacts.write",
    scope: "write",
    method: "POST",
    path: "/contacts/import",
    get tag() { return tr("ops.tag.contacts"); },
    input: obj({ text: str(P("contactText"), { minLength: 1 }), projectId: projectRef, personal: bool(P("personalContact")), vcard: bool(P("vcard")) }, ["text"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const opts = { ...(a.projectId ? { projectId: needProject(s, a.projectId).id } : {}), ...(a.personal ? { ownerId: s.me } : {}) };
      const isCard = a.vcard ?? /BEGIN:VCARD/i.test(a.text);
      const r = change(ctx, tr("ops.contacts_import.t"), (d) => (isCard ? importVCards(d, a.text, opts, ctx.now()) : { created: [contactFromText(d, a.text, opts, ctx.now())].filter((x): x is string => !!x), updated: [] }));
      return r;
    },
  }),
  // ------------------------------------------------ Chat
  defineOp<{ projectId?: string }>({
    name: "chats_list",
    permission: "chat.read",
    module: "chat",
    scope: "read",
    method: "GET",
    path: "/chats",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ projectId: projectRef }),
    run: (ctx, a) => {
      const s = ctx.state();
      const pid = a.projectId ? needProject(s, a.projectId).id : undefined;
      return { chats: s.channels.filter((c) => !pid || c.projectId === pid).map((c) => ({ id: c.id, kind: c.kind, name: c.name, projectId: c.projectId, memberIds: c.memberIds })) };
    },
  }),
  defineOp<{ channelId: string; limit?: number }>({
    name: "chat_messages",
    permission: "chat.read",
    module: "chat",
    scope: "read",
    method: "GET",
    path: "/chats/{channelId}/messages",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ channelId, limit: int(P("limit"), { minimum: 1, maximum: 500 }) }, ["channelId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const c = needChannel(s, a.channelId);
      const list = s.chat.filter((m) => m.channelId === c.id).sort((x, y) => x.at.localeCompare(y.at));
      return { messages: list.slice(-(a.limit ?? 50)).map((m) => messageView(s, m.id)) };
    },
  }),
  defineOp<{ channelId: string; text: string; parentId?: string; replyTo?: string }>({
    name: "chat_send",
    aussen: true,
    permission: "chat.write",
    module: "chat",
    scope: "write",
    irreversible: true,
    method: "POST",
    path: "/chats/{channelId}/messages",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ channelId, text: str(P("chatText"), { minLength: 1 }), parentId: str(P("threadParent")), replyTo: str(P("replyTo")) }, ["channelId", "text"]),
    describe: (s, a) => `${tr("ops.chat_send.t")} (${s.channels.find((c) => c.id === a.channelId)?.name ?? a.channelId}): ${a.text.slice(0, 80)}`,
    run: (ctx, a) => {
      const c = needChannel(ctx.state(), a.channelId);
      const id = change(ctx, tr("ops.chat_send.t"), (d) => sendChat(d, c.id, a.text, { parentId: a.parentId, replyTo: a.replyTo, now: ctx.now() }));
      if (!id) throw new ApiError(409, tr("ops.chat_send.t"));
      return messageView(ctx.state(), id);
    },
  }),
  defineOp<{ messageId: string; text?: string; remove?: boolean; react?: string; pinned?: boolean }>({
    name: "chat_message_update",
    permission: "chat.write",
    module: "chat",
    scope: "write",
    method: "PATCH",
    path: "/chats/messages/{messageId}",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ messageId, text: str(P("chatText")), remove: bool(P("remove")), react: str(P("emoji")), pinned: bool(P("pinned")) }, ["messageId"]),
    run: (ctx, a) => {
      const m = needMessage(ctx.state(), a.messageId);
      let ok = true;
      change(ctx, tr("ops.chat_message_update.t"), (d) => {
        if (a.remove) ok = deleteChat(d, m.id);
        else if (a.text) ok = editChat(d, m.id, a.text);
        if (a.react) toggleReaction(d, m.id, a.react);
        if (a.pinned !== undefined) setPinned(d, m.id, a.pinned, ctx.now());
      });
      if (!ok) throw new ApiError(403, tr("ops.p.ownMessages"));
      return messageView(ctx.state(), m.id);
    },
  }),
  defineOp<{ messageId: string }>({
    name: "chat_resend",
    aussen: true,
    permission: "chat.write",
    module: "chat",
    scope: "write",
    irreversible: true,
    method: "POST",
    path: "/chats/messages/{messageId}/resend",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ messageId }, ["messageId"]),
    run: (ctx, a) => {
      const m = needMessage(ctx.state(), a.messageId);
      const id = change(ctx, tr("ops.chat_resend.t"), (d) => resendChat(d, m.id, ctx.now()));
      if (!id) throw new ApiError(409, tr("ops.chat_resend.t"));
      return messageView(ctx.state(), id);
    },
  }),
  defineOp<{ channelId: string }>({
    name: "chat_create_retry",
    permission: "chat.write",
    module: "chat",
    scope: "write",
    method: "POST",
    path: "/chats/{channelId}/create-retry",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ channelId: str(P("channelId")) }, ["channelId"]),
    run: (ctx, a) => {
      const c = needChannel(ctx.state(), a.channelId);
      // #261: nur ein Gruppenchat mit „Gruppenchat nicht angelegt“; der Abgleich sucht zuerst und legt erst dann an
      let ok = false;
      change(ctx, tr("ops.chat_create_retry.t"), (d) => void (ok = retryCreateChat(d, c.id)));
      if (!ok) throw new ApiError(409, tr("ops.chat_create_retry.t"));
      return { id: c.id };
    },
  }),
  defineOp<{ messageId: string; channelId: string; comment?: string }>({
    name: "chat_forward",
    aussen: true,
    permission: "chat.write",
    module: "chat",
    scope: "write",
    irreversible: true,
    method: "POST",
    path: "/chats/messages/{messageId}/forward",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ messageId, channelId, comment: str(P("comment")) }, ["messageId", "channelId"]),
    run: (ctx, a) => {
      const m = needMessage(ctx.state(), a.messageId);
      const c = needChannel(ctx.state(), a.channelId);
      const id = change(ctx, tr("ops.chat_forward.t"), (d) => forwardChat(d, m.id, c.id, a.comment ?? "", ctx.now()));
      if (!id) throw new ApiError(409, tr("ops.chat_forward.t"));
      return messageView(ctx.state(), id);
    },
  }),
  defineOp<{ members: string[]; name?: string; channelId?: string; rename?: string }>({
    name: "chat_create",
    permission: "chat.write",
    module: "chat",
    scope: "write",
    method: "POST",
    path: "/chats",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ members: arr(P("people"), str(P("person"))), name: str(P("chatName")), channelId: str(P("channelId")), rename: str(P("chatName")) }),
    run: (ctx, a) => {
      const s = ctx.state();
      if (a.channelId && a.rename) {
        const c = needChannel(s, a.channelId);
        change(ctx, tr("ops.chat_create.renamed"), (d) => renameChat(d, c.id, a.rename!));
        return { id: c.id };
      }
      const ids = people(s, a.members ?? []);
      if (!ids.length) throw new ApiError(400, tr("ops.p.people"));
      const id = change(ctx, tr("ops.chat_create.t"), (d) => createChat(d, ids, a.name));
      return { id };
    },
  }),
  defineOp<Where & { messageId: string; attachmentId: string; path?: string }>({
    name: "chat_attachment_save",
    permission: "files.write",
    module: "chat",
    scope: "write",
    method: "POST",
    path: "/chats/messages/{messageId}/attachments/{attachmentId}/save",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ messageId, attachmentId: str(P("attachmentId"), { minLength: 1 }), projectId: projectRef, area: str(P("area"), { enum: ["personal", "company"] }), path: str(P("toFolder")) }, ["messageId", "attachmentId"]),
    access: (s, a) => [{ permission: "chat.read" }, { permission: "files.write", where: locations(s, a, a.path ?? "") }],
    run: async (ctx, a) => {
      const m = needMessage(ctx.state(), a.messageId);
      const rootId = fileRoot(ctx.state(), a);
      const parentId = await folderAt(ctx, rootId, a.path ?? "", true);
      const node = change(ctx, tr("ops.chat_attachment_save.t"), (d) => saveChatAttachmentTo(d, m.id, a.attachmentId, { rootId, parentId }, ctx.now()));
      if (!node) throw new ApiError(404, a.attachmentId);
      return { id: node.id, name: node.name };
    },
  }),
  defineOp<{ messageId: string; projectId: string }>({
    name: "chat_task_create",
    permission: "tasks.write",
    module: "chat",
    scope: "write",
    method: "POST",
    path: "/chats/messages/{messageId}/task",
    get tag() { return tr("ops.tag.chat"); },
    input: obj({ messageId, projectId: projectRef }, ["messageId", "projectId"]),
    run: (ctx, a) => {
      const m = needMessage(ctx.state(), a.messageId);
      const p = needProject(ctx.state(), a.projectId);
      const id = change(ctx, tr("ops.chat_task_create.t"), (d) => createTaskFromChat(d, m.id, p.id, ctx.now()));
      if (!id) throw new ApiError(409, tr("ops.chat_task_create.t"));
      return { taskId: id };
    },
  }),
  // ------------------------------------------------ Notizen
  defineOp<{ projectId?: string; sectionId?: string }>({
    name: "notes_list",
    permission: "notes.read",
    module: "notes",
    scope: "read",
    method: "GET",
    path: "/notes",
    get tag() { return tr("ops.tag.notes"); },
    input: obj({ projectId: projectRef, sectionId: str(P("sectionId")) }),
    run: (ctx, a) => {
      const s = ctx.state();
      if (a.sectionId) return { pages: pagesOf(s, a.sectionId).map((p) => ({ id: p.id, title: p.title, text: pageText(p.blocks) })) };
      const pid = a.projectId ? needProject(s, a.projectId).id : undefined;
      const books = s.notebooks.filter((n) => !pid || n.projectId === pid || s.projects.find((p) => p.id === pid)?.notebookId === n.id);
      return { notebooks: books.map((n) => ({ id: n.id, name: n.name, scope: n.scope, projectId: n.projectId, sections: sectionsOf(s, n.id).map((x) => ({ id: x.id, name: x.name, pages: pagesOf(s, x.id).map((p) => ({ id: p.id, title: p.title })) })) })) };
    },
  }),
  defineOp<{ sectionId: string; title?: string; text?: string; pageId?: string; copyTo?: string }>({
    name: "note_page_save",
    permission: "notes.write",
    module: "notes",
    scope: "write",
    method: "POST",
    path: "/notes/pages",
    get tag() { return tr("ops.tag.notes"); },
    input: obj({ sectionId: str(P("sectionId")), pageId: str(P("pageId")), title: str(P("pageTitle")), text: str(P("pageText")), copyTo: str(P("copyTo")) }),
    run: (ctx, a) => {
      const s = ctx.state();
      if (a.pageId && a.copyTo !== undefined) {
        const id = change(ctx, tr("ops.note_page_save.copied"), (d) => copyPage(d, a.pageId!, a.copyTo || undefined, ctx.now()));
        if (!id) throw new ApiError(404, a.pageId);
        return { id };
      }
      if (a.pageId) {
        if (!s.pages.some((p) => p.id === a.pageId)) throw new ApiError(404, a.pageId);
        change(ctx, tr("ops.note_page_save.t"), (d) => {
          const page = d.pages.find((p) => p.id === a.pageId)!;
          if (a.title !== undefined) page.title = a.title;
          if (a.text !== undefined) page.blocks = blocksOf(a.text);
          page.updatedAt = ctx.now().toISOString();
        });
        return { id: a.pageId };
      }
      if (!a.sectionId || !s.sections.some((x) => x.id === a.sectionId)) throw new ApiError(404, a.sectionId ?? tr("ops.p.sectionId"));
      const id = change(ctx, tr("ops.note_page_save.t"), (d) => {
        const page = createPage(d, a.sectionId!, a.title ?? "", ctx.now());
        if (a.text) page.blocks = blocksOf(a.text);
        return page.id;
      });
      return { id };
    },
  }),
];
