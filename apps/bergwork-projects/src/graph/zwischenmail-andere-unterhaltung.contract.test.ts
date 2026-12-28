// #277 (Rückmeldung 30.11.2026): Kunde schreibt, ich antworte aus Outlook, beim Kunden antwortet die Abwesenheitsnotiz. Exchange
// legt die automatische Antwort (Betreff „Automatische Antwort: AW: …“) in eine eigene Unterhaltung – andere
// conversationId, In-Reply-To/References nennen meine Antwort. Im Verlauf der automatischen Antwort fehlte meine Antwort
// (nur die Herkunft-Zeile zur anderen Unterhaltung); jetzt steht sie als Karte davor.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { conversationThread } from "../domain/mail-actions";
import { verlaufVon } from "../features/mail/verlauf/zerlegt";
import type { State } from "../domain/types";

const ownBox = (s: State) => s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;

describe("Antwort, auf die eine automatische Antwort in eigener Unterhaltung kam", () => {
  it("Verlauf der automatischen Antwort zeigt meine Antwort als Karte, die Unterhaltung des Kunden bleibt wie sie ist", async () => {
    const h = await harness();
    await h.pull();
    const me = h.sync.status().account!.email;
    const kunde = "kunde@extern.example";
    const box = h.mock.mailbox(me);
    const zeit = (m: Record<string, unknown>, iso: string) => ((m.receivedDateTime = iso), (m.sentDateTime = iso));

    // 1. Kundenmail
    const anfrage = h.mock.receive(me, { subject: "Anfrage Angebot", from: kunde, body: "Bitte um ein Angebot.", conversationId: "AAQkAD-conv-kunde", internetMessageId: "<anfrage@extern.example>" });
    zeit(anfrage, "2026-11-28T08:00:00Z");
    // 2. meine Antwort aus Outlook: gleiche Unterhaltung, Antwort-Header auf die Kundenmail
    const antwort = h.mock.sent(me, { subject: "AW: Anfrage Angebot", to: [kunde], body: "Angebot kommt morgen.", conversationId: "AAQkAD-conv-kunde" });
    Object.assign(box.messages.get(antwort.id)!, { internetMessageId: "<antwort@mock.outlook>", _inReplyTo: "<anfrage@extern.example>", _references: ["<anfrage@extern.example>"] });
    zeit(antwort, "2026-11-28T09:00:00Z");
    // 3. automatische Antwort des Kunden: Exchange vergibt eine eigene Unterhaltung
    const auto = h.mock.receive(me, { subject: "Automatische Antwort: AW: Anfrage Angebot", from: kunde, body: "Ich bin bis Montag nicht im Büro.", conversationId: "AAQkAD-conv-auto", inReplyTo: "<antwort@mock.outlook>", references: ["<anfrage@extern.example>", "<antwort@mock.outlook>"] });
    zeit(auto, "2026-11-28T09:01:00Z");
    await h.pull();

    const s = h.store.getState();
    const boxes = [ownBox(s)];
    const mail = (id: string) => s.mails.find((m) => m.graph?.id === id)!;
    const [a, b, c] = [mail(anfrage.id), mail(antwort.id), mail(auto.id)];
    // Ausgangslage wie bei Microsoft: zwei Unterhaltungen, die automatische Antwort allein in ihrer
    expect(c.conversationId).not.toBe(b.conversationId);
    expect(conversationThread(s, c.conversationId, boxes).map((m) => m.id)).toEqual([c.id]);
    expect(c.references).toEqual(["<anfrage@extern.example>", "<antwort@mock.outlook>"]);

    // Verlauf der automatischen Antwort: meine Antwort als Karte davor, Herkunft-Zeile zur Unterhaltung des Kunden
    const { eintraege } = verlaufVon(s, c.conversationId, boxes);
    const karten = eintraege.filter((e) => e.art === "nachricht").map((e) => (e.art === "nachricht" ? e.mail.id : ""));
    expect(karten).toEqual([b.id, c.id]);
    const herkunft = eintraege.filter((e) => e.art === "sprung" && e.richtung === "herkunft");
    expect(herkunft).toHaveLength(1);
    expect(herkunft[0]!.art === "sprung" && herkunft[0]!.nachThread).toBe(a.conversationId);

    // Unterhaltung des Kunden unverändert: Anfrage und Antwort, dazu der Abzweig zur automatischen Antwort
    const kundeVerlauf = verlaufVon(s, a.conversationId, boxes).eintraege;
    expect(kundeVerlauf.filter((e) => e.art === "nachricht").map((e) => (e.art === "nachricht" ? e.mail.id : ""))).toEqual([a.id, b.id]);
    expect(kundeVerlauf.some((e) => e.art === "sprung" && e.richtung === "abzweig" && e.nachThread === c.conversationId)).toBe(true);
    expect(h.mock.violations).toEqual([]);
  });
});
