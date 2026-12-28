import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { isOpenMail, openCountOf } from "./selectors";
import {
  archiveConversation,
  contextMailboxes,
  conversationDraft,
  conversationThread,
  fileAttachment,
  listConversations,
  moveConversation,
  purgeMails,
  receiveFromOutlook,
  replyInput,
  restoreMails,
  saveDraft,
  sendMail,
  setConversationDone,
  setConversationRead,
  simulatedReply,
  trashConversation,
  unarchiveConversation,
  validateDraft,
  inboxCount,
  mailTabCount,
  isAssigned,
} from "./mail-actions";
import { assignConversation } from "./mail";
import { taskFromMail } from "./dnd";
import { searchAddresses } from "./recipients";

describe("Mail-Ansichten", () => {
  it("Posteingang zeigt nur Unzugeordnetes (Inbox Zero), „Alle Mails“ zeigt alles", () => {
    const s = seed();
    const boxes = contextMailboxes(s, { scope: "personal", projectId: null });
    expect(boxes).toEqual(["mb-alex"]);
    const convs = listConversations(s, boxes, "mb-alex:inbox", null);
    const ids = convs.map((c) => c.id);
    expect(ids).toContain("conv-maier-anfrage");
    expect(ids).not.toContain("conv-lenz-abstand");
    expect(convs.every((c) => !c.projectId)).toBe(true);
    // nach Konversation gruppiert, neueste zuerst
    expect(new Set(ids).size).toBe(ids.length);
    expect(convs[0]!.latest.date >= convs[1]!.latest.date).toBe(true);
    const all = listConversations(s, boxes, "mb-alex:all", null).map((c) => c.id);
    expect(all).toContain("conv-lenz-abstand");
    expect(all).toContain("conv-maier-anfrage");
  });

  it("Projekt sieht eigenes Postfach und Firmenpostfach, dedupliziert pro Konversation", () => {
    const s = seed();
    const boxes = contextMailboxes(s, { scope: "personal", projectId: "p-waldterrassen" });
    const convs = listConversations(s, boxes, "project:all", "p-waldterrassen");
    const feld = convs.filter((c) => c.id === "conv-feld-ba2");
    expect(feld).toHaveLength(1);
    expect(feld[0]!.mailboxIds.sort()).toEqual(["mb-alex", "mb-info"]);
  });

  it("Projektentwürfe erscheinen im Projekt", () => {
    const s = seed();
    const boxes = contextMailboxes(s, { scope: "personal", projectId: "p-muehlenhof" });
    expect(listConversations(s, boxes, "project:drafts", "p-muehlenhof").length).toBeGreaterThan(0);
  });
});

describe("Gelesen und erledigt", () => {
  it("Lesen erledigt nicht; der Haken schon; neue Antwort ist wieder offen", () => {
    const s = seed();
    const boxes = ["mb-alex"];
    setConversationRead(s, "conv-maier-anfrage", boxes, true);
    const mail = s.mails.find((m) => m.conversationId === "conv-maier-anfrage")!;
    expect(mail.read).toBe(true);
    expect(isOpenMail(mail)).toBe(true);
    setConversationDone(s, "conv-maier-anfrage", boxes, true);
    expect(isOpenMail(mail)).toBe(false);
    const reply = { ...mail, id: "m-new", date: new Date().toISOString(), read: false, done: false, archivedFolderId: undefined, attachments: [] };
    receiveFromOutlook(s, reply);
    expect(isOpenMail(s.mails.find((m) => m.id === "m-new")!)).toBe(true);
  });
});

describe("Verschieben, Archiv, Papierkorb", () => {
  it("Projektordner ordnet zu, Posteingang löst wieder", () => {
    const s = seed();
    moveConversation(s, "conv-maier-anfrage", ["mb-alex"], "mb-alex:p:p-muehlenhof");
    expect(s.conversations["conv-maier-anfrage"]).toBe("p-muehlenhof");
    expect(openCountOf(s, "p-muehlenhof", "personal").mails).toBe(1);
    moveConversation(s, "conv-maier-anfrage", ["mb-alex"], "mb-alex:inbox");
    expect(s.conversations["conv-maier-anfrage"]).toBeUndefined();
  });

  it("Archivieren behält die Zuordnung, Löschen und Wiederherstellen kehren an den Ursprung zurück", () => {
    const s = seed();
    archiveConversation(s, "conv-lenz-abstand", ["mb-alex"]);
    const lenz = s.mails.filter((m) => m.conversationId === "conv-lenz-abstand" && m.direction === "in");
    expect(lenz.every((m) => m.folderId === "mb-alex:archive")).toBe(true);
    expect(s.conversations["conv-lenz-abstand"]).toBe("p-sonnenhain");
    unarchiveConversation(s, "conv-lenz-abstand", ["mb-alex"]);
    expect(s.mails.filter((m) => m.conversationId === "conv-lenz-abstand" && m.direction === "in").every((m) => m.folderId === "mb-alex:p:p-sonnenhain")).toBe(true);

    trashConversation(s, "conv-sommer-termin", ["mb-alex"]);
    const sommer = s.mails.filter((m) => m.conversationId === "conv-sommer-termin");
    expect(sommer.every((m) => m.folderId === "mb-alex:trash")).toBe(true);
    restoreMails(s, sommer.map((m) => m.id));
    expect(s.mails.find((m) => m.conversationId === "conv-sommer-termin" && m.direction === "in")!.folderId).toBe("mb-alex:p:p-uferbogen");
    expect(s.mails.find((m) => m.conversationId === "conv-sommer-termin" && m.isDraft)!.folderId).toBe("mb-alex:drafts");

    trashConversation(s, "conv-newsletter", ["mb-alex"]);
    const ids = s.mails.filter((m) => m.conversationId === "conv-newsletter").map((m) => m.id);
    purgeMails(s, ids);
    expect(s.mails.some((m) => m.conversationId === "conv-newsletter")).toBe(false);
  });
});

describe("Entwürfe und Versand", () => {
  it("Antwort bleibt in der Konversation und damit im Projekt", () => {
    const s = seed();
    const original = s.mails.find((m) => m.conversationId === "conv-lenz-abstand" && m.direction === "in")!;
    const input = replyInput(s, original, "reply");
    expect(input.subject.startsWith("AW: ")).toBe(true);
    expect(input.to[0]!.email).toBe("c.lenz@studio-lenz.example");
    const id = sendMail(s, { ...input, body: "Danke!" + input.body });
    const sent = s.mails.find((m) => m.id === id)!;
    expect(sent.folderId).toBe("mb-alex:sent");
    expect(sent.isDraft).toBe(false);
    expect(s.conversations[sent.conversationId]).toBe("p-sonnenhain");
    expect(conversationThread(s, "conv-lenz-abstand", ["mb-alex"]).at(-1)!.id).toBe(id);
  });

  it("Entwurf speichern, wieder öffnen, Absender wechseln", () => {
    const s = seed();
    const id = saveDraft(s, { mailboxId: "mb-alex", to: [{ name: "X", email: "x@y.example" }], cc: [], bcc: [], subject: "Test", body: "", attachments: [], projectId: "p-uferbogen" });
    const draft = s.mails.find((m) => m.id === id)!;
    expect(draft.folderId).toBe("mb-alex:drafts");
    expect(s.conversations[draft.conversationId]).toBe("p-uferbogen");
    saveDraft(s, { id, mailboxId: "mb-info", to: draft.to, cc: [], bcc: [], subject: "Test 2", body: "", attachments: [] });
    expect(s.mails.find((m) => m.id === id)!.folderId).toBe("mb-info:drafts");
    expect(s.mails.filter((m) => m.id === id)).toHaveLength(1);
  });

  it("Antwortentwurf gehört zur Konversation", () => {
    const s = seed();
    expect(conversationDraft(s, "conv-sommer-termin", ["mb-alex"])).toBeTruthy();
  });

  it("prüft Empfänger", () => {
    expect(validateDraft({ to: [], cc: [], bcc: [], subject: "" })).toContain("Kein Empfänger");
    expect(validateDraft({ to: [{ name: "a", email: "kaputt" }], cc: [], bcc: [], subject: "" })[0]).toMatch(/Ungültige/);
  });

  it("externe Antwort kommt in derselben Konversation an und wird abgelegt", () => {
    const s = seed();
    const original = s.mails.find((m) => m.conversationId === "conv-lenz-abstand" && m.direction === "in")!;
    const id = sendMail(s, { ...replyInput(s, original, "reply"), body: "Anbei der Plan.", attachments: [] });
    const reply = simulatedReply(s, s.mails.find((m) => m.id === id)!)!;
    expect(reply.conversationId).toBe("conv-lenz-abstand");
    const files = s.files.length;
    receiveFromOutlook(s, reply);
    const received = s.mails.find((m) => m.id === reply.id)!;
    expect(received.folderId).toBe("mb-alex:p:p-sonnenhain");
    expect(received.archivedFolderId).toBeTruthy();
    // Ordner je Mail; schon einer mit gleichem Namen (gleicher Absender, gleicher Tag) wird genommen, nie „(2)“ (#346)
    const ordner = s.files.find((f) => f.id === received.archivedFolderId)!;
    expect(ordner.kind).toBe("folder");
    expect(s.files.length).toBe(files + (ordner.sourceMailId === reply.id ? 1 : 0));
    expect(s.files.some((f) => f.parentId === ordner.parentId && f.rootId === ordner.rootId && f.name === `${ordner.name} (2)`)).toBe(false);
    expect(s.sync.at(-1)!.direction).toBe("from-outlook");
    // interne Empfänger antworten nicht automatisch
    const internal = sendMail(s, { mailboxId: "mb-alex", to: [{ name: "Jana", email: "jana.hoffmann@kerbler-vermessung.example" }], cc: [], bcc: [], subject: "Intern", body: "", attachments: [] });
    expect(simulatedReply(s, s.mails.find((m) => m.id === internal)!)).toBeNull();
  });
});

describe("Ablage und Aufgaben", () => {
  it("legt Anhänge idempotent in der Projektablage ab", () => {
    const s = seed();
    const mail = s.mails.find((m) => m.conversationId === "conv-sauter")!;
    const att = mail.attachments[0]!;
    const a = fileAttachment(s, mail.id, att.id, "p-sonnenhain")!;
    const b = fileAttachment(s, mail.id, att.id, "p-sonnenhain")!;
    expect(a).toBe(b);
    const file = s.files.find((f) => f.id === a)!;
    const parent = s.files.find((f) => f.id === file.parentId)!;
    expect(parent.name).toMatch(/^\d{4}-\d{2}-\d{2} - Nina Sauter$/);
  });

  it("erstellt Aufgabe aus Mail und ordnet die Konversation zu", () => {
    const s = seed();
    const mail = s.mails.find((m) => m.conversationId === "conv-maier-anfrage")!;
    const id = taskFromMail(s, mail.id, "p-muehlenhof")!;
    const task = s.tasks.find((t) => t.id === id)!;
    expect(task.title).toBe("Neue Halle – wo genau abstecken?");
    expect(task.assigneeIds).toEqual([s.me]);
    expect(s.conversations["conv-maier-anfrage"]).toBe("p-muehlenhof");
    // Standard: die Arbeit läuft in der Aufgabe weiter, die Mail gilt als erledigt (wie beim Ziehen)
    expect(isOpenMail(s.mails.find((m) => m.id === mail.id)!)).toBe(false);
  });

  it("schlägt Projektkontakte zuerst vor", () => {
    const s = seed();
    const list = searchAddresses(s, "p-sonnenhain", "");
    expect(["c-roth", "c-lenz", "c-amt"]).toContain(list[0]!.id);
    expect(searchAddresses(s, null, "lenz")[0]!.email).toBe("c.lenz@studio-lenz.example");
  });
});

describe("Inbox Zero", () => {
  const inbox = (s: ReturnType<typeof seed>) => listConversations(s, ["mb-alex"], "mb-alex:inbox", null).map((c) => c.id);

  it("Zuordnen nimmt die Konversation aus dem Posteingang, Zähler sinkt; Lösen bringt sie zurück", () => {
    const s = seed();
    const before = inboxCount(s, "mb-alex");
    expect(mailTabCount(s, { scope: "personal", projectId: null })).toBe(before);
    expect(inbox(s)).toContain("conv-maier-anfrage");
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    expect(inbox(s)).not.toContain("conv-maier-anfrage");
    expect(inboxCount(s, "mb-alex")).toBe(before - 1);
    // lebt im Projekt und zählt dort als offen
    const project = listConversations(s, contextMailboxes(s, { scope: "personal", projectId: "p-muehlenhof" }), "project:all", "p-muehlenhof").map((c) => c.id);
    expect(project).toContain("conv-maier-anfrage");
    expect(mailTabCount(s, { scope: "personal", projectId: "p-muehlenhof" })).toBeGreaterThan(0);
    assignConversation(s, "conv-maier-anfrage", null);
    expect(inbox(s)).toContain("conv-maier-anfrage");
    expect(inboxCount(s, "mb-alex")).toBe(before);
  });

  it("Neue Antwort zu einer zugeordneten Konversation landet direkt im Projekt, nicht im Posteingang", () => {
    const s = seed();
    const last = s.mails.filter((m) => m.conversationId === "conv-lenz-abstand" && m.direction === "in").at(-1)!;
    // Zählregel 0.1.12: ein Punkt je Konversation – abgehakt, damit die neue Antwort sie wieder öffnet
    setConversationDone(s, "conv-lenz-abstand", ["mb-alex"], true);
    const openBefore = openCountOf(s, "p-sonnenhain", "personal").mails;
    const countBefore = inboxCount(s, "mb-alex");
    receiveFromOutlook(s, { ...last, id: "m-reply-zero", folderId: "mb-alex:inbox", date: new Date().toISOString(), read: false, done: false, archivedFolderId: undefined, attachments: [] });
    const reply = s.mails.find((m) => m.id === "m-reply-zero")!;
    expect(reply.folderId).toBe("mb-alex:p:p-sonnenhain");
    expect(inbox(s)).not.toContain("conv-lenz-abstand");
    expect(inboxCount(s, "mb-alex")).toBe(countBefore);
    expect(openCountOf(s, "p-sonnenhain", "personal").mails).toBe(openBefore + 1);
  });

  it("Firmenpostfach: zugeordnete Konversationen verschwinden ebenfalls aus dem Eingang", () => {
    const s = seed();
    const box = s.company.sharedMailboxId;
    const convs = listConversations(s, [box], `${box}:inbox`, null);
    expect(convs.every((c) => !isAssigned(s, c.id))).toBe(true);
    const first = convs[0];
    if (!first) return;
    assignConversation(s, first.id, "p-sonnenhain");
    expect(listConversations(s, [box], `${box}:inbox`, null).some((c) => c.id === first.id)).toBe(false);
    expect(mailTabCount(s, { scope: "company", projectId: null })).toBe(inboxCount(s, box));
  });

  it("Zuordnung zu einem gelöschten Projekt zählt nicht – Mail erscheint wieder im Posteingang", () => {
    const s = seed();
    const m = s.mails.find((x) => x.conversationId === "conv-maier-anfrage")!;
    s.conversations["conv-maier-anfrage"] = "p-gibt-es-nicht";
    expect(isAssigned(s, "conv-maier-anfrage")).toBe(false);
    expect(m.folderId).toBe("mb-alex:inbox");
    expect(inbox(s)).toContain("conv-maier-anfrage");
    // neue Antwort darf nicht abstürzen und bleibt im Posteingang
    receiveFromOutlook(s, { ...m, id: "m-orphan", date: new Date().toISOString(), read: false, done: false, archivedFolderId: undefined, attachments: [] });
    expect(s.mails.find((x) => x.id === "m-orphan")!.folderId).toBe("mb-alex:inbox");
  });

  it("Leerer Posteingang: alles zugeordnet → 0", () => {
    const s = seed();
    for (const id of inbox(s)) assignConversation(s, id, "p-sonnenhain");
    expect(inboxCount(s, "mb-alex")).toBe(0);
    expect(mailTabCount(s, { scope: "personal", projectId: null })).toBe(0);
  });
});
