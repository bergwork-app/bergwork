import { describe, expect, it } from "vitest";
import { produce } from "immer";
import { seed } from "./seed";
import type { MailMessage, State } from "./types";
import { assignConversation } from "./mail";
import { contextMailboxes, conversationThread, listConversations, receiveFromOutlook, replyInput, sendMail, setConversationDone } from "./mail-actions";
import { copiesOf, hiddenCopies, isPrivateConversation, setConversationSharing, shareBoxId, sharesProjectMails } from "./mail-share";
import { defaultSetup } from "./workspace";
import { openCountOf } from "./selectors";

const D = (s: State) => s.company.domain;

/** Mail im Postfach des Chefs (Tobias), noch keinem Projekt zugeordnet */
function chefMail(s: State, extra: Partial<MailMessage> = {}): MailMessage {
  const m: MailMessage = {
    id: `m-chef-${s.mails.length}`,
    mailboxId: "mb-tobias",
    folderId: "mb-tobias:inbox",
    conversationId: "conv-chef-grenze",
    direction: "in",
    from: { name: "Erika Sommer", email: "erika.sommer@example.org" },
    to: [{ name: "Tobias Kerbler", email: `tobias.kerbler@${D(s)}` }],
    cc: [],
    subject: "Grenzstein am Uferbogen",
    body: "Guten Tag, der Grenzstein im Süden fehlt seit den Bauarbeiten.",
    date: "2026-11-10T09:00:00.000Z",
    read: false,
    done: false,
    flagged: false,
    attachments: [],
    internetMessageId: "<grenze-1@example.org>",
    ...extra,
  };
  s.mails.push(m);
  return m;
}

/** Als andere Person handeln (Zuordnen „im Postfach des Chefs“) */
const as = (s: State, userId: string, fn: (d: State) => void) => {
  const me = s.me;
  s.me = userId;
  fn(s);
  s.me = me;
};

describe("Geteilte Projektmails", () => {
  it("Zuordnung durch den Chef legt eine Kopie im Projekt an – das Projektteam sieht sie, der Chef sein Original", () => {
    const s = seed();
    chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    const copies = copiesOf(s, "conv-chef-grenze");
    expect(copies).toHaveLength(1);
    expect(copies[0]!).toMatchObject({ mailboxId: shareBoxId("p-uferbogen"), shared: { by: "u-tobias", projectId: "p-uferbogen", sourceMailId: "m-chef-" + (s.mails.length - 2) }, internetMessageId: "<grenze-1@example.org>" });
    // Alex (Projektleitung) sieht die Mail im Mail-Reiter des Projekts
    const boxes = contextMailboxes(s, { scope: "personal", projectId: "p-uferbogen" });
    expect(boxes).toContain(shareBoxId("p-uferbogen"));
    const conv = listConversations(s, boxes, "project:all", "p-uferbogen").find((c) => c.id === "conv-chef-grenze");
    expect(conv?.mails.map((m) => m.id)).toEqual([copies[0]!.id]);
    // … und sie zählt als offene Projektmail
    const before = produce(s, (d) => void delete d.conversations["conv-chef-grenze"]);
    expect(openCountOf(s, "p-uferbogen", "personal").mails).toBe(openCountOf(before, "p-uferbogen", "personal").mails + 1);
    // Tobias sieht stattdessen sein Original, keine doppelte Nachricht
    as(s, "u-tobias", (d) => {
      const own = listConversations(d, contextMailboxes(d, { scope: "personal", projectId: "p-uferbogen" }), "project:all", "p-uferbogen").find((c) => c.id === "conv-chef-grenze");
      expect(own?.mails.map((m) => m.mailboxId)).toEqual(["mb-tobias"]);
    });
  });

  it("Wer nicht im Projektteam ist, sieht die Kopie nicht", () => {
    const s = seed();
    chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    const copy = copiesOf(s, "conv-chef-grenze")[0]!;
    as(s, "u-lukas", (d) => {
      expect(contextMailboxes(d, { scope: "personal", projectId: "p-uferbogen" })).not.toContain(shareBoxId("p-uferbogen"));
      expect(hiddenCopies(d).has(copy.id)).toBe(true);
    });
    expect(hiddenCopies(s).has(copy.id)).toBe(false);
  });

  it("Erledigt gilt pro Projekt: Haken an der Kopie erledigt auch das Original (und umgekehrt)", () => {
    const s = seed();
    const original = chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    const boxes = contextMailboxes(s, { scope: "personal", projectId: "p-uferbogen" });
    setConversationDone(s, "conv-chef-grenze", boxes, true);
    expect(s.mails.find((m) => m.id === original.id)!.done).toBe(true);
    as(s, "u-tobias", (d) => setConversationDone(d, "conv-chef-grenze", ["mb-tobias"], false));
    expect(copiesOf(s, "conv-chef-grenze")[0]!.done).toBe(false);
  });

  it("Antworten auf die Kopie: aus dem eigenen Postfach, Zuordner in CC, Header für den Thread, Antwort wird geteilt", () => {
    const s = seed();
    chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    const copy = copiesOf(s, "conv-chef-grenze")[0]!;
    const input = replyInput(s, copy, "reply");
    expect(input.mailboxId).toBe("mb-alex");
    expect(input.to.map((a) => a.email)).toEqual(["erika.sommer@example.org"]);
    expect(input.cc.map((a) => a.email)).toEqual([`tobias.kerbler@${D(s)}`]);
    const all = replyInput(s, copy, "replyAll");
    expect(all.to.map((a) => a.email)).toEqual(["erika.sommer@example.org", `tobias.kerbler@${D(s)}`]);
    const id = sendMail(s, { ...input, body: "Wir kommen nächste Woche vorbei." });
    const sent = s.mails.find((m) => m.id === id)!;
    expect(sent).toMatchObject({ mailboxId: "mb-alex", inReplyTo: copy.id, references: ["<grenze-1@example.org>"], conversationId: "conv-chef-grenze" });
    expect(sent.internetMessageId).toMatch(/^<.+@.+>$/);
    // die Antwort sieht das Projektteam ebenfalls (Tobias über die Kopie)
    const replyCopy = copiesOf(s, "conv-chef-grenze").find((c) => c.shared!.sourceMailId === id);
    expect(replyCopy?.shared?.by).toBe("u-alex");
    as(s, "u-tobias", (d) => {
      const thread = conversationThread(d, "conv-chef-grenze", contextMailboxes(d, { scope: "personal", projectId: "p-uferbogen" }));
      expect(thread.map((m) => m.mailboxId)).toEqual(["mb-tobias", shareBoxId("p-uferbogen")]);
    });
  });

  it("„Nur für mich“: keine Kopie, und spätere Antworten bleiben privat", () => {
    const s = seed();
    chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen", "bergwork", false));
    expect(copiesOf(s, "conv-chef-grenze")).toHaveLength(0);
    expect(isPrivateConversation(s, "conv-chef-grenze", "u-tobias")).toBe(true);
    receiveFromOutlook(s, { ...s.mails.at(-1)!, id: "m-chef-2", folderId: "mb-tobias:inbox", date: "2026-11-11T09:00:00.000Z", internetMessageId: "<grenze-2@example.org>" });
    expect(copiesOf(s, "conv-chef-grenze")).toHaveLength(0);
    // nachträglich teilen: alle Nachrichten der Konversation
    as(s, "u-tobias", (d) => setConversationSharing(d, "conv-chef-grenze", true));
    expect(copiesOf(s, "conv-chef-grenze")).toHaveLength(2);
    expect(isPrivateConversation(s, "conv-chef-grenze", "u-tobias")).toBe(false);
  });

  it("Neue Nachrichten einer geteilten Konversation werden mitgeteilt; Lösen nimmt die eigenen Kopien heraus", () => {
    const s = seed();
    const first = chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    as(s, "u-tobias", (d) => receiveFromOutlook(d, { ...d.mails.find((m) => m.id === first.id)!, id: "m-chef-new", folderId: "mb-tobias:inbox", date: "2026-11-11T10:00:00.000Z", internetMessageId: "<grenze-3@example.org>" }));
    expect(copiesOf(s, "conv-chef-grenze")).toHaveLength(2);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", null));
    expect(copiesOf(s, "conv-chef-grenze")).toHaveLength(0);
  });

  it("Unternehmenseinstellung aus: nichts wird geteilt", () => {
    const s = seed();
    s.setup!.shareProjectMails = false;
    chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    expect(copiesOf(s, "conv-chef-grenze")).toHaveLength(0);
  });

  it("Verschieben/Archivieren/Löschen im Projekt betrifft nur echte Nachrichten, nie die geteilte Kopie", async () => {
    const { archiveConversation, trashConversation } = await import("./mail-actions");
    const s = seed();
    chefMail(s);
    as(s, "u-tobias", (d) => assignConversation(d, "conv-chef-grenze", "p-uferbogen"));
    const boxes = contextMailboxes(s, { scope: "personal", projectId: "p-uferbogen" });
    archiveConversation(s, "conv-chef-grenze", boxes);
    trashConversation(s, "conv-chef-grenze", boxes);
    expect(copiesOf(s, "conv-chef-grenze")[0]!.folderId).toBe(`${shareBoxId("p-uferbogen")}:inbox`);
  });
});

describe("Geteilte Projektmails in der Suche (Strg K)", () => {
  it("das Projektteam findet die geteilte Mail, andere nicht", async () => {
    const { searchAll } = await import("./search");
    const s = seed();
    const hits = (d: State) => searchAll(d, "Grenzstein an der Südecke").filter((h) => h.kind === "mail");
    expect(hits(s).map((h) => h.projectId)).toEqual(["p-uferbogen"]);
    const me = s.me;
    s.me = "u-lukas";
    expect(hits(s)).toEqual([]);
    s.me = me;
  });
});

describe("Teilen aus", () => {
  it("vermerkt beim Zuordnen auch keine Wahl „nur für mich“", () => {
    const s = seed();
    s.setup!.shareProjectMails = false;
    assignConversation(s, "conv-maier-anfrage", "p-muehlenhof");
    expect(isPrivateConversation(s, "conv-maier-anfrage")).toBe(false);
    expect(s.personalSetup?.["u-alex"]?.privateMail).toBeUndefined();
  });
});

describe("Projektmails teilen: Vorgabe", () => {
  it("neue Büros: aus (bis extern geteilte Ordner erkannt werden), ohne Einrichtung ebenso", () => {
    const s = seed();
    expect(defaultSetup(s).shareProjectMails).toBe(false);
    expect(sharesProjectMails({ setup: defaultSetup(s) })).toBe(false);
    expect(sharesProjectMails({ setup: undefined })).toBe(false);
  });
  it("bestehende Einrichtung ohne Feld (vor 0.1.18) bleibt an, ausdrücklich gewählt zählt", () => {
    const s = seed();
    const { shareProjectMails: _, ...old } = defaultSetup(s);
    expect(sharesProjectMails({ setup: old })).toBe(true);
    expect(sharesProjectMails({ setup: { ...old, shareProjectMails: true } })).toBe(true);
    expect(sharesProjectMails({ setup: { ...old, shareProjectMails: false } })).toBe(false);
  });
});
