// Befehle für mehrere Konversationen auf einmal (Mehrfachauswahl, Ziehen mehrerer Mails): ein Rückgängig-Schritt, ein Hinweis.

import type { ID, MailFolder, State } from "../../domain/types";
import { assignConversation, mailFolderName } from "../../domain/mail";
import { archiveConversation, moveConversation, setConversationDone, setConversationRead, trashConversation } from "../../domain/mail-actions";
import { getState, mutate, undo, undoThis } from "../../store/store";
import { toast } from "../../store/ui";
import { t } from "../../i18n";
import { isShared, setConversationSharing } from "../../domain/mail-share";

const label = (n: number) => (n === 1 ? t("mail.conversation2") : t("mail.conversations", { count: n }));

/** Konversationen einem Projekt zuordnen (Ziehen auf die Projektzeile) */
export function assignConversations(ids: ID[], projectId: ID | null) {
  const s = getState();
  const before = new Map(ids.map((id) => [id, s.conversations[id] ?? null] as const));
  const changed = ids.filter((id) => before.get(id) !== projectId);
  const p = s.projects.find((x) => x.id === projectId);
  if (!changed.length) {
    toast(p ? t("common.alreadyIn", { name: p.name }) : t("mail.noChange"));
    return 0;
  }
  mutate(changed.length === 1 ? t("common.emailAssigned") : t("mail.conversationsAssigned", { count: changed.length }), (d) => {
    for (const id of changed) assignConversation(d, id, projectId);
  });
  const undoIt = {
    label: t("common.undo"),
    run: () =>
      mutate(t("mail.assignmentReverted"), (d) => {
        for (const id of changed) assignConversation(d, id, before.get(id) ?? null);
      }),
  };
  // Beim Zuordnen sichtbar: geteilt mit dem Projektteam – mit „Nur für mich“ direkt im Hinweis
  const shared = changed.filter((id) => isShared(getState(), id, getState().me));
  if (p && shared.length) toast(t("share.assignedShared", { label: label(changed.length), project: p.name }), undoIt, { label: t("share.onlyMe"), run: () => keepPrivate(shared) });
  else toast(p ? `${label(changed.length)} → ${p.name}` : t("mail.assignmentRemoved"), undoIt);
  return changed.length;
}

/** „Nur für mich“: Kopien aus dem Projekt nehmen, Konversation bleibt zugeordnet */
export function keepPrivate(ids: ID[]) {
  mutate(t("share.madePrivate"), (d) => {
    for (const id of ids) setConversationSharing(d, id, false);
  });
  toast(t("share.madePrivate"));
}

type Op = "archive" | "trash" | "read" | "unread" | "done";

const OPS: Record<Op, { undo: string; done: (n: number) => string; run: (d: State, id: ID, boxes: ID[]) => void }> = {
  archive: { get undo() { return t("common.archived"); }, done: (n) => t("mail.archived", { label: label(n) }), run: (d, id, b) => archiveConversation(d, id, b) },
  trash: { get undo() { return t("common.deleted"); }, done: (n) => t("mail.movedToDeletedItems2", { label: label(n) }), run: (d, id, b) => trashConversation(d, id, b) },
  read: { get undo() { return t("mail.markedAsRead2"); }, done: (n) => t("mail.markedAsRead3", { label: label(n) }), run: (d, id, b) => setConversationRead(d, id, b, true) },
  unread: { get undo() { return t("common.markedAsUnread"); }, done: (n) => t("mail.markedAsUnread", { label: label(n) }), run: (d, id, b) => setConversationRead(d, id, b, false) },
  done: { get undo() { return t("mail.markedAsDone"); }, done: (n) => t("mail.done", { label: label(n) }), run: (d, id, b) => setConversationDone(d, id, b, true) },
};

export function bulk(op: Op, ids: ID[], boxes: ID[]) {
  if (!ids.length) return;
  const o = OPS[op];
  mutate(o.undo, (d) => {
    for (const id of ids) o.run(d, id, boxes);
  });
  toast(o.done(ids.length), { label: t("common.undo"), run: undoThis() });
}

export function moveConversations(ids: ID[], boxes: ID[], folder: MailFolder) {
  if (!ids.length) return;
  mutate(t("mail.movedTo", { name: mailFolderName(folder) }), (d) => {
    for (const id of ids) moveConversation(d, id, boxes, folder.id);
  });
  toast(`${label(ids.length)} → ${folder.name}`, { label: t("common.undo"), run: undoThis() });
}
