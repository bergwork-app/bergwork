// Antwortfeld der Darstellung „Verlauf“ (docs/MAIL-VERLAUF.md 6, Lehre aus #166): Während des Schreibens geht nichts
// nach außen außer dem stillen Entwurf-Speichern. Empfänger entfernen und wieder setzen, Cc ändern, Art wechseln –
// nichts davon erzeugt eine sendende Anfrage; erst „Senden“ schickt genau eine Mail an die sichtbaren Empfänger.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { saveDraft, sendMail, type DraftInput } from "../domain/mail-actions";
import { antwortEntwurf, eigeneAdressen } from "../features/mail/verlauf/logic";
import { harness } from "./testing";

const KUNDE = "jana.hoffmann@kerbler-vermessung.example";
const KOLLEGE = "lukas.brandt@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;

/** Anfragen, die etwas an Empfänger schicken (Graph: …/send, sendMail, createReply+send, Antwort direkt) */
const sending = (h: H) => h.mock.requests.filter((r) => r.method === "POST" && (/\/send$/.test(r.path) || /\/sendMail$/.test(r.path) || /\/(reply|replyAll|forward)$/.test(r.path)));
const arrived = (h: H, address: string, subject: string) => [...(h.mock.mailbox(address)?.messages.values() ?? [])].filter((m) => m.subject === subject);

async function setup(plain = false) {
  const h = await harness({ plainMail: () => plain });
  const address = h.sync.status().account!.email;
  const msg = h.mock.receive(address, { subject: "Neue Halle", from: KUNDE, cc: [KOLLEGE] });
  await h.pull();
  const s = h.store.getState();
  const original = s.mails.find((m) => m.graph?.id === msg.id)!;
  const boxes = s.mailboxes.filter((b) => b.ownerId === s.me).map((b) => b.id);
  return { h, original, boxes, own: eigeneAdressen(s, boxes) };
}

describe("Verlauf: Antwortfeld", () => {
  it("Empfänger entfernen und neu setzen, Cc leeren und Art wechseln: nur Entwürfe, keine sendende Anfrage", async () => {
    const { h, original, boxes, own } = await setup();
    const all = antwortEntwurf(h.store.getState(), original, "replyAll", boxes, own);
    expect(all.cc.map((a) => a.email)).toEqual([KOLLEGE]);
    h.mock.clearRequests();
    let id: string | undefined;
    const save = async (d: DraftInput) => h.change((x: State) => void (id = saveDraft(x, { ...d, id })));
    // getippt → stilles Speichern (M7)
    await save({ ...all, html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" });
    // Cc entfernt (wie das „ד am Chip), Empfänger „an“ entfernt, wieder gesetzt, Art auf Antworten und zurück
    await save({ ...all, cc: [], html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" });
    await save({ ...all, to: [], cc: [], html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" });
    await save({ ...all, html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" });
    const reply = antwortEntwurf(h.store.getState(), original, "reply", boxes, own);
    await save({ ...reply, html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" });
    await save({ ...all, html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" });
    await h.sync.flush();
    expect(sending(h)).toEqual([]);
    expect(arrived(h, KUNDE, all.subject)).toEqual([]);
    expect(arrived(h, KOLLEGE, all.subject)).toEqual([]);
    // es bleibt ein einziger Entwurf (kein Doppel je Speichern)
    expect(h.store.getState().mails.filter((m) => m.isDraft && m.conversationId === original.conversationId)).toHaveLength(1);

    // erst Senden schickt – genau einmal, an die sichtbaren Empfänger
    await h.change((x: State) => void sendMail(x, { ...all, id, html: "<p>Donnerstag passt</p>", body: "Donnerstag passt" }));
    await h.sync.flush();
    expect(arrived(h, KUNDE, all.subject)).toHaveLength(1);
    expect(arrived(h, KOLLEGE, all.subject)).toHaveLength(1);
  });

  it("Feld nur geöffnet, nichts geschrieben: kein Entwurf, keine Anfrage", async () => {
    const { h, original, boxes, own } = await setup();
    antwortEntwurf(h.store.getState(), original, "replyAll", boxes, own);
    h.mock.clearRequests();
    await h.sync.flush();
    expect(h.mock.requests.filter((r) => r.method !== "GET")).toEqual([]);
    expect(h.store.getState().mails.some((m) => m.isDraft && m.conversationId === original.conversationId)).toBe(false);
  });

  // #232 (Rückmeldung 27.11.2026, Mail geht an Kunden): Schalter aus = Versand wie 0.1.41 – auch aus dem Verlauf. Das
  // Antwortfeld sendet über dieselbe Funktion wie die klassische Darstellung; Editor-HTML mit eingefügtem Bild wird Text
  it("#232 aus: Antwort aus dem Verlauf geht wie 0.1.41 als Klartext, ohne eingebettetes Bild", async () => {
    const { h, original, boxes, own } = await setup(true);
    const reply = antwortEntwurf(h.store.getState(), original, "replyAll", boxes, own);
    h.mock.clearRequests();
    const html = '<div>Donnerstag passt</div><div><img src="cid:skizze@01DC"></div>';
    await h.change((x: State) => void sendMail(x, { ...reply, html, body: "Donnerstag passt", attachments: [{ id: "att-skizze", name: "skizze.png", mime: "image/png", size: 3, inline: true, contentId: "skizze@01DC", content: { type: "text", text: "SKZ" } }] }));
    await h.sync.flush();
    const reqs = h.mock.requests;
    const bodies = reqs.filter((r) => (r.method === "PATCH" || r.method === "POST") && /\/messages/.test(r.path)).map((r) => r.body as { body?: { contentType?: string } } | undefined);
    expect(bodies.every((b) => !b?.body || b.body.contentType === "text")).toBe(true);
    expect(reqs.some((r) => r.method === "POST" && /\/attachments$/.test(r.path) && (r.body as { isInline?: boolean })?.isInline)).toBe(false);
    const got = arrived(h, KUNDE, reply.subject) as unknown as { body: { contentType: string; content: string } }[];
    expect(got).toHaveLength(1);
    expect(got[0]!.body.contentType).toBe("text");
    expect(got[0]!.body.content).toContain("Donnerstag passt");
    expect(got[0]!.body.content).not.toContain("<img");
  });
});
