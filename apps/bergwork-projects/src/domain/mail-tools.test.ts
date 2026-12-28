import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import {
  conversationCategories, conversationDue, dueState, emptyTrashFolder, flagConversation, flagDueFor, forwardAsAttachmentInput, mailAsEml, markFolderRead, printableHtml,
  saveAttachmentTo, setConversationCategory, unflagConversation,
} from "./mail-tools";
import { formToQuery, matchesMail, parseMailQuery, queryToForm, EMPTY_FORM } from "./mail-search";
import { folderId } from "./mail";
import { personalMailboxId } from "./selectors";
import { setConversationFlag, trashConversation, unreadIn } from "./mail-actions";
import { projectRootId } from "./files";
import type { MailMessage } from "./types";

const boxesOf = (s: ReturnType<typeof seed>) => [personalMailboxId(s)];
const incoming = (s: ReturnType<typeof seed>) => s.mails.find((m) => m.direction === "in" && m.mailboxId === personalMailboxId(s) && !m.isDraft)!;

describe("Kennzeichnen mit Fälligkeit", () => {
  it("rechnet Outlook-Vorgaben aus", () => {
    const wed = new Date(2026, 10, 11, 9); // Mittwoch
    expect(flagDueFor("today", wed)).toBe("2026-11-11");
    expect(flagDueFor("tomorrow", wed)).toBe("2026-11-12");
    expect(flagDueFor("thisWeek", wed)).toBe("2026-11-13");
    expect(flagDueFor("nextWeek", wed)).toBe("2026-11-16");
    expect(flagDueFor("thisWeek", new Date(2026, 10, 14))).toBe("2026-11-14");
    expect(flagDueFor("none", wed)).toBeUndefined();
  });

  it("setzt, liest und entfernt die Fälligkeit", () => {
    const s = seed();
    const m = incoming(s);
    flagConversation(s, m.conversationId, boxesOf(s), "2026-11-13");
    const conv = s.mails.filter((x) => x.conversationId === m.conversationId);
    expect(conv.filter((x) => x.flagged)).toHaveLength(1);
    expect(conversationDue(conv)).toBe("2026-11-13");
    expect(dueState("2026-11-13", new Date(2026, 10, 14))).toBe("overdue");
    expect(dueState("2026-11-13", new Date(2026, 10, 13))).toBe("today");
    unflagConversation(s, m.conversationId, boxesOf(s));
    expect(conv.some((x) => x.flagged || x.flagDue)).toBe(false);
    flagConversation(s, m.conversationId, boxesOf(s), "2026-11-20");
    setConversationFlag(s, m.conversationId, boxesOf(s), false);
    expect(conv.some((x) => x.flagDue)).toBe(false);
  });
});

describe("Kategorien", () => {
  it("setzt Kategorien auf die ganze Konversation", () => {
    const s = seed();
    const m = incoming(s);
    setConversationCategory(s, m.conversationId, boxesOf(s), "Rechnung", true);
    setConversationCategory(s, m.conversationId, boxesOf(s), "Wichtig", true);
    const conv = s.mails.filter((x) => x.conversationId === m.conversationId && !x.isDraft && x.mailboxId === personalMailboxId(s));
    expect(conversationCategories(conv)).toEqual(["Rechnung", "Wichtig"]);
    setConversationCategory(s, m.conversationId, boxesOf(s), "Rechnung", false);
    expect(conversationCategories(conv)).toEqual(["Wichtig"]);
  });
});

describe("Ordner-Befehle", () => {
  it("markiert alle als gelesen und leert den Papierkorb", () => {
    const s = seed();
    const box = personalMailboxId(s);
    const inbox = folderId(box, "inbox");
    expect(unreadIn(s, [box], inbox, null)).toBeGreaterThan(0);
    expect(markFolderRead(s, [box], inbox, null)).toBeGreaterThan(0);
    expect(unreadIn(s, [box], inbox, null)).toBe(0);
    const m = incoming(s);
    trashConversation(s, m.conversationId, [box]);
    const removed = emptyTrashFolder(s, [box]);
    expect(removed).toBeGreaterThan(0);
    expect(s.mails.some((x) => x.mailboxId === box && x.folderId.endsWith(":trash"))).toBe(false);
  });
});

describe("Weiterleiten als Anlage und Drucken", () => {
  it("hängt die Nachricht als .eml an", () => {
    const s = seed();
    const m = incoming(s);
    const eml = mailAsEml(m);
    expect(eml.name).toMatch(/\.eml$/);
    expect(eml.mime).toBe("message/rfc822");
    expect(eml.content?.type === "text" && eml.content.text).toContain(`Subject: ${m.subject}`);
    const input = forwardAsAttachmentInput(s, m);
    expect(input.subject).toMatch(/^WG: /);
    expect(input.attachments).toHaveLength(1);
    expect(input.conversationId).toBeUndefined();
  });

  it("baut eine Druckansicht ohne HTML-Einschleusung", () => {
    const s = seed();
    const m: MailMessage = { ...incoming(s), subject: "<b>Test</b>", body: "Zeile 1\nZeile 2\n\nAbsatz" };
    const html = printableHtml(s, [m]);
    expect(html).toContain("&lt;b&gt;Test&lt;/b&gt;");
    expect(html).toContain("Zeile 1<br>Zeile 2");
  });
});

describe("Anhänge speichern unter", () => {
  it("speichert in einen gewählten Ordner mit eindeutigem Namen", () => {
    const s = seed();
    const m = s.mails.find((x) => x.attachments.length > 0)!;
    const att = m.attachments[0]!;
    const target = { rootId: projectRootId("p-sonnenhain"), parentId: null };
    const a = saveAttachmentTo(s, m.id, att.id, target)!;
    const b = saveAttachmentTo(s, m.id, att.id, target)!;
    expect(a.name).toBe(att.name);
    expect(b.name).not.toBe(att.name);
    expect(a.sourceMailId).toBe(m.id);
    expect(saveAttachmentTo(s, m.id, att.id, { rootId: "root:gibtsnicht", parentId: null })).toBeNull();
  });
});

describe("Mail-Suche", () => {
  const now = new Date(2026, 10, 11);
  const m = (patch: Partial<MailMessage>): MailMessage => ({
    id: "m",
    mailboxId: "mb",
    folderId: "mb:inbox",
    conversationId: "c",
    direction: "in",
    from: { name: "Clara Lenz", email: "clara@lenz-architektur.example" },
    to: [{ name: "Alex Weber", email: "alex@kerbler.example" }],
    cc: [],
    subject: "Abstandsflächen Sonnenhain",
    body: "Bitte den Lageplan prüfen",
    date: "2026-11-05T09:00:00.000Z",
    read: false,
    done: false,
    flagged: false,
    attachments: [],
    ...patch,
  });

  it("versteht Filter auf Deutsch und Englisch, mit Phrasen", () => {
    const q = parseMailQuery('von:clara betreff:"Abstandsflächen Sonnenhain" hat:anhang is:unread nach:1.11. vor:2026-11-30 lageplan', now);
    expect(q.from).toEqual(["clara"]);
    expect(q.subject).toEqual(["abstandsflächen sonnenhain"]);
    expect(q.hasAttachment).toBe(true);
    expect(q.unread).toBe(true);
    expect(q.after).toBe("2026-11-01");
    expect(q.before).toBe("2026-11-30");
    expect(q.words).toEqual(["lageplan"]);
  });

  it("filtert Nachrichten", () => {
    const q = (t: string) => parseMailQuery(t, now);
    expect(matchesMail(m({}), q("von:clara lageplan"))).toBe(true);
    expect(matchesMail(m({}), q("von:tobias"))).toBe(false);
    expect(matchesMail(m({}), q("an:weber"))).toBe(true);
    expect(matchesMail(m({}), q("hat:anhang"))).toBe(false);
    expect(matchesMail(m({ attachments: [{ id: "a", name: "Plan.pdf", mime: "application/pdf", size: 1 }] }), q("hat:anhang plan.pdf"))).toBe(true);
    expect(matchesMail(m({}), q("nach:6.11."))).toBe(false);
    expect(matchesMail(m({}), q("vor:5.11.2026"))).toBe(true);
    expect(matchesMail(m({ read: true }), q("ist:ungelesen"))).toBe(false);
    expect(matchesMail(m({ categories: ["Rechnung"] }), q("kategorie:rechnung"))).toBe(true);
    expect(matchesMail(m({}), q("ist:gekennzeichnet"))).toBe(false);
  });

  it("überträgt das Suchformular in Suchtext und zurück", () => {
    const text = formToQuery({ ...EMPTY_FORM, from: "Clara Lenz", hasAttachment: true, after: "2026-11-01", words: "plan" });
    expect(text).toBe('plan von:"Clara Lenz" hat:anhang nach:2026-11-01');
    const back = queryToForm(text, now);
    expect(back.from).toBe("clara lenz");
    expect(back.hasAttachment).toBe(true);
    expect(back.after).toBe("2026-11-01");
  });
});
