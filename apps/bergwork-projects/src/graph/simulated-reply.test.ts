// 0.1.8 erfand im echten Betrieb nach dem Senden an Externe eine Kundenantwort („AW: … vielen Dank für Ihre Nachricht“).
// Hier: Erkennen und Aufräumen beim Start (nichts nach Microsoft 365 schreiben), Kernsätze passend zu den Katalogen.

import { describe, expect, it } from "vitest";
import type { MailMessage, State } from "../domain/types";
import { de } from "../i18n/de";
import { en } from "../i18n/en";
import { findSimulatedReplies, isSimulatedReply, SIMULATED_REPLY_CORES, dropSimulatedLocal } from "../domain/mail-actions";
import { harness } from "./testing";

const CORE_KEYS = ["mail.thankYouForYourMessage", "mail.theMeetingTimeWorksFor", "mail.thanksTheInvoiceGoesTo", "mail.thanksForTheDocumentsWe", "mail.thanksForTheQuoteWe"] as const;

function fakeReply(s: State, over: Partial<MailMessage> = {}): MailMessage {
  const box = s.mailboxes.find((b) => b.kind === "personal")!;
  return {
    id: "m-fake-1",
    mailboxId: box.id,
    folderId: `${box.id}:inbox`,
    conversationId: "conv-x",
    direction: "in",
    from: { name: "Kunde", email: "kunde@extern.example" },
    to: [{ name: "Ich", email: box.address }],
    cc: [],
    subject: "AW: Pläne",
    body: `Guten Tag,\n\n${de["mail.thankYouForYourMessage"]}\n\nFreundliche Grüße\nKunde`,
    date: "2026-11-20T10:00:15.000Z",
    read: false,
    done: false,
    flagged: false,
    attachments: [],
    inReplyTo: "m-sent-1",
    ...over,
  };
}

describe("Kernsätze der Demo-Antwort", () => {
  it("decken alle Katalogtexte (de/en) ab", () => {
    for (const key of CORE_KEYS) {
      expect(SIMULATED_REPLY_CORES).toContain(de[key]);
      expect(SIMULATED_REPLY_CORES).toContain(en[key]);
    }
  });
});

describe("Erkennen", () => {
  it("nur lokal entstandene eingehende Antworten mit Demo-Text", async () => {
    const h = await harness();
    const s = h.store.getState();
    expect(isSimulatedReply(fakeReply(s))).toBe(true);
    // aus Microsoft 365 gelesen (Graph-ID) → echt, auch wenn ein Kunde zufällig denselben Satz schreibt
    expect(isSimulatedReply(fakeReply(s, { graph: { id: "AAMk" } }))).toBe(false);
    expect(isSimulatedReply(fakeReply(s, { direction: "out" }))).toBe(false);
    expect(isSimulatedReply(fakeReply(s, { isDraft: true }))).toBe(false);
    expect(isSimulatedReply(fakeReply(s, { body: "Hallo, passt so." }))).toBe(false);
  });

  it("findet wartende und schon abgelegte eigene Projektkopien", async () => {
    const h = await harness();
    const s = h.store.getState();
    const fake = fakeReply(s);
    const copyLocal = fakeReply(s, { id: "m-copy-1", shared: { projectId: "p1", by: s.me, sourceMailId: fake.id } as MailMessage["shared"] });
    const copyUp = fakeReply(s, { id: "m-copy-2", graph: { id: "drive-item" }, shared: { projectId: "p1", by: s.me, sourceMailId: "m-gone" } as MailMessage["shared"] });
    const foreign = fakeReply(s, { id: "m-copy-3", graph: { id: "drive-item-2" }, shared: { projectId: "p1", by: "u-other", sourceMailId: "m-gone" } as MailMessage["shared"] });
    const plan = findSimulatedReplies({ ...s, mails: [...s.mails, fake, copyLocal, copyUp, foreign] });
    expect(plan).toEqual({ local: [fake.id], sharedLocal: [copyLocal.id], sharedUploaded: [copyUp.id] });
  });

  it("entfernt die Protokollzeile „Neue Mail …“ der erfundenen Antwort, andere bleiben", async () => {
    const h = await harness();
    const s = structuredClone(h.store.getState());
    const fake = fakeReply(s);
    s.mails.push(fake);
    s.sync.push({ id: "sy-1", at: fake.date, direction: "from-outlook", text: `Neue Mail „${fake.subject}“ von Kunde` });
    s.sync.push({ id: "sy-2", at: fake.date, direction: "from-outlook", text: "Neue Mail „Anderes“ von X" });
    const removed = dropSimulatedLocal(s, findSimulatedReplies(s));
    expect(removed).toBe(1);
    expect(s.sync.map((e) => e.id)).toEqual(expect.arrayContaining(["sy-2"]));
    expect(s.sync.some((e) => e.id === "sy-1")).toBe(false);
    expect(s.mails.some((m) => m.id === fake.id)).toBe(false);
  });
});

describe("Aufräumen beim Start (echter Modus)", () => {
  it("entfernt erfundene Antworten lokal und schreibt nichts nach Microsoft 365", async () => {
    const h = await harness();
    const s = h.store.getState();
    const fake = fakeReply(s);
    const real = fakeReply(s, { id: "m-real", body: "Hallo, danke, passt.", inReplyTo: undefined });
    // Stand wie nach 0.1.8: erfundene Antwort (und eine Kopie in die Warteschlange) im Zustand
    h.store.applyExternal((d) => void d.mails.push(fake, real));
    const writesBefore = h.mock.allRequests().filter((r) => r.method !== "GET").length;
    const account = h.sync.status().account!;
    await h.sync.adopt(account);
    await h.sync.flush();
    const after = h.store.getState();
    expect(after.mails.some((m) => m.id === fake.id)).toBe(false);
    expect(after.mails.some((m) => m.id === real.id)).toBe(true);
    const writes = h.mock.allRequests().filter((r) => r.method !== "GET").slice(writesBefore);
    expect(writes.filter((r) => /messages/.test(r.path))).toEqual([]);
  });
});
