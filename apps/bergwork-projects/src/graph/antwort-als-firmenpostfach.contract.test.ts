// #276/#277 (Rückmeldung 30.11.2026): Eine Kundenmail an info@ ordnet der Chef aus dem Firmenpostfach einem Projekt zu. Ein
// Kollege antwortet in Outlook „als info@“ – die gesendete Mail liegt nur in seinen eigenen „Gesendeten Elementen“, nicht
// im Firmenpostfach. Die automatische Antwort des Kunden kommt an info@. Bisher: die Antwort des Kollegen kam nie ins
// Projekt (aus dem Firmenpostfach entsteht keine geteilte Kopie, und geteilt wurde nur, wo schon Kopien lagen), und im
// Verlauf beim Chef fehlte sie zwischen Kundenmail und automatischer Antwort.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";
import { contextMailboxes, conversationThread } from "../domain/mail-actions";
import { setConversationSharing } from "../domain/mail-share";
import { setMailboxAccess } from "../domain/mailbox-access";
import { ensureSetup } from "../domain/onboarding";
import { verlaufVon } from "../features/mail/verlauf/zerlegt";
import { harness } from "./testing";

const P = "p-uferbogen";
const people = seed().people;
const CHEF = people.find((p) => p.id === "u-tobias")!.email;
const KOLLEGE = people.find((p) => p.id === "u-alex")!.email;
const KUNDE = "kunde@extern.example";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

async function fall(privat = false) {
  const chef = await harness({ user: CHEF });
  await chef.pull();
  const s0 = chef.store.getState();
  const info = s0.mailboxes.find((b) => b.id === s0.company.sharedMailboxId)!.address;

  // 1. Kundenmail an info@, der Chef ordnet sie aus dem Firmenpostfach dem Projekt zu
  const anfrage = chef.mock.receive(info, { subject: "Anfrage Angebot", from: KUNDE, to: [info], body: "Bitte um ein Angebot.", conversationId: "AAQkAD-conv-info", internetMessageId: "<anfrage@extern.example>" });
  Object.assign(anfrage, { receivedDateTime: "2026-11-28T08:00:00Z", sentDateTime: "2026-11-28T08:00:00Z" });
  await chef.pull();
  const conv = chef.store.getState().mails.find((m) => m.graph?.id === anfrage.id)!.conversationId;
  await chef.change((d) => {
    const p = d.projects.find((x) => x.id === P)!;
    if (!p.memberIds.includes(d.me)) p.memberIds.push(d.me);
    assignConversation(d, conv, P);
  });
  const chefId = chef.store.getState().me;
  await flushAll(chef);

  // 2. Kollege (Projektteam) antwortet in Outlook als info@: liegt nur in seinen „Gesendeten Elementen“
  const kollege = await harness({ mock: chef.mock, user: KOLLEGE });
  await kollege.change((d) => {
    d.projects.find((p) => p.id === P)!.memberIds.push(d.me);
    // ohne Zugriff aufs Firmenpostfach (nur „Senden als“): Bergwork liest es für ihn nicht
    ensureSetup(d);
    setMailboxAccess(d, d.company.sharedMailboxId, { policy: "selected", personIds: [chefId] });
  });
  await flushAll(kollege);
  const antwort = kollege.mock.sent(KOLLEGE, { subject: "AW: Anfrage Angebot", from: info, to: [KUNDE], body: "Angebot kommt morgen.", conversationId: "AAQkAD-conv-kollege" });
  Object.assign(kollege.mock.mailbox(KOLLEGE).messages.get(antwort.id)!, { internetMessageId: "<antwort@mock.outlook>", _inReplyTo: "<anfrage@extern.example>", _references: ["<anfrage@extern.example>"], receivedDateTime: "2026-11-28T09:00:00Z", sentDateTime: "2026-11-28T09:00:00Z" });
  // 3. automatische Antwort des Kunden an info@, eigene Unterhaltung
  const auto = chef.mock.receive(info, { subject: "Automatische Antwort: AW: Anfrage Angebot", from: KUNDE, to: [info], body: "Ich bin bis Montag nicht im Büro.", conversationId: "AAQkAD-conv-auto", inReplyTo: "<antwort@mock.outlook>", references: ["<anfrage@extern.example>", "<antwort@mock.outlook>"] });
  Object.assign(auto, { receivedDateTime: "2026-11-28T09:01:00Z", sentDateTime: "2026-11-28T09:01:00Z" });

  await kollege.pull();
  if (privat) {
    const c = kollege.store.getState().mails.find((m) => m.graph?.id === antwort.id)!.conversationId;
    await kollege.change((d) => setConversationSharing(d, c, false));
  }
  await kollege.pull();
  await flushAll(kollege);
  await chef.pull();
  await flushAll(chef);
  return { chef, kollege, antwort, anfrage, auto };
}

describe("Antwort eines Kollegen als Firmenpostfach in einer Projektunterhaltung", () => {
  it("Kollege: Antwort im Projekt; Chef: als geteilte Kopie im Projekt und im Verlauf zwischen Kundenmail und automatischer Antwort", async () => {
    const { chef, kollege, antwort, anfrage, auto } = await fall();

    // Kollege: Zuordnung aus den Projektdaten über die Antwort-Header, die eigene Antwort ist im Projekt und geteilt
    const sk = kollege.store.getState();
    const eigene = sk.mails.find((m) => m.graph?.id === antwort.id)!;
    expect(sk.conversations[eigene.conversationId]).toBe(P);
    expect(sk.mails.some((m) => m.shared?.sourceMailId === eigene.id && m.shared.projectId === P)).toBe(true);

    // Chef: Kopie des Kollegen im Projekt
    const sc = chef.store.getState();
    const kopie = sc.mails.find((m) => m.shared && m.internetMessageId === "<antwort@mock.outlook>")!;
    expect(kopie).toBeTruthy();
    expect(kopie.shared!.projectId).toBe(P);
    expect(sc.people.find((p) => p.id === kopie.shared!.by)?.email).toBe(KOLLEGE);

    // Chef im Projekt: Verlauf der automatischen Antwort (Firmenpostfach) zeigt die Antwort des Kollegen als Karte davor
    const boxes = contextMailboxes(sc, { scope: "company", projectId: P });
    const autoMail = sc.mails.find((m) => m.graph?.id === auto.id)!;
    expect(conversationThread(sc, autoMail.conversationId, boxes).map((m) => m.id)).toEqual([autoMail.id]);
    const karten = verlaufVon(sc, autoMail.conversationId, boxes).eintraege.flatMap((e) => (e.art === "nachricht" ? [e.mail.id] : []));
    expect(karten).toEqual([kopie.id, autoMail.id]);
    // Unterhaltung der Kundenmail bleibt, wie sie ist
    const anfrageMail = sc.mails.find((m) => m.graph?.id === anfrage.id)!;
    expect(sc.conversations[anfrageMail.conversationId]).toBe(P);
    expect(chef.mock.violations).toEqual([]);
    expect(kollege.mock.violations).toEqual([]);
  });

  it("Kollege ohne Zugriff aufs Firmenpostfach sieht im Projekt Kundenmail, eigene Antwort und automatische Antwort", async () => {
    const { chef, kollege, antwort } = await fall();
    // der Chef teilt Kundenmail und automatische Antwort aus dem Firmenpostfach (er selbst sieht die Originale); die
    // über die Antwort-Header erreichte Unterhaltung zieht der Nachzug nach: angekündigt, im nächsten Abgleich (FUND 91)
    for (let i = 0; i < 2; i++) (await chef.pull(), await flushAll(chef));
    await kollege.pull();
    const sk = kollege.store.getState();
    expect(contextMailboxes(sk, { scope: "company", projectId: null })).toEqual([]);
    const boxes = contextMailboxes(sk, { scope: "personal", projectId: P });
    const kopie = (msgId: string) => sk.mails.find((m) => m.shared && m.internetMessageId === msgId);
    const anfrage = kopie("<anfrage@extern.example>")!;
    expect(anfrage).toBeTruthy();
    expect(sk.people.find((p) => p.id === anfrage.shared!.by)?.email).toBe(CHEF);
    const auto = sk.mails.find((m) => m.shared && m.subject.startsWith("Automatische Antwort"))!;
    expect(auto).toBeTruthy();
    const eigene = sk.mails.find((m) => m.graph?.id === antwort.id)!;
    // Verlauf der automatischen Antwort beim Kollegen: seine Antwort als Karte davor
    const karten = verlaufVon(sk, auto.conversationId, boxes).eintraege.flatMap((e) => (e.art === "nachricht" ? [e.mail.id] : []));
    expect(karten).toEqual([eigene.id, auto.id]);
    // beim Chef bleiben die Kopien seiner Firmenpostfach-Mails verborgen (er sieht die Originale), keine doppelten
    const sc = chef.store.getState();
    const sichtbar = conversationThread(sc, sc.mails.find((m) => m.internetMessageId === "<anfrage@extern.example>" && !m.shared)!.conversationId, contextMailboxes(sc, { scope: "company", projectId: P }));
    expect(sichtbar.filter((m) => m.internetMessageId === "<anfrage@extern.example>")).toHaveLength(1);
  });

  it("„nur für mich“ beim Kollegen: nichts geteilt", async () => {
    const { chef, kollege, antwort } = await fall(true);
    const sk = kollege.store.getState();
    const eigene = sk.mails.find((m) => m.graph?.id === antwort.id)!;
    expect(sk.mails.some((m) => m.shared?.sourceMailId === eigene.id)).toBe(false);
    expect(chef.store.getState().mails.some((m) => m.shared && m.internetMessageId === "<antwort@mock.outlook>")).toBe(false);
  });
});
