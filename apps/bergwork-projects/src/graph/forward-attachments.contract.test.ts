// Mail #3 (Audit 0.1.8): Beim Weiterleiten kamen entfernte Anhänge trotzdem mit, hineingezogene Anhänge anderer Mails
// wurden nie hochgeladen, ein Betreff ohne „WG:“ wurde zur Antwort ohne Anhänge.
// Jede Anfrage geprüft: `…/attachments/{id}/$value` fehlt in den OpenAPI-Metadaten und steht mit Beleg in
// mock/openapi-documented.ts.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { replyInput, sendMail } from "../domain/mail-actions";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";

async function setup() {
  const h = await harness();
  const address = h.sync.status().account!.email;
  const msg = h.mock.receive(address, { subject: "Unterlagen", from: "kunde@extern.example" });
  msg.hasAttachments = true;
  msg._attachments.push(
    { id: "AAMkAD-att-a", name: "A.pdf", contentType: "application/pdf", size: 3, isInline: false, _content: btoa("AAA") },
    { id: "AAMkAD-att-b", name: "B.pdf", contentType: "application/pdf", size: 3, isInline: false, _content: btoa("BBB") },
    { id: "AAMkAD-att-logo", name: "image001.png", contentType: "image/png", size: 3, isInline: true, _content: btoa("PNG") },
  );
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, original };
}

const received = (h: Awaited<ReturnType<typeof harness>>, subject: string) => [...h.mock.mailbox(JANA).messages.values()].find((m) => m.subject === subject);
const names = (m: { _attachments?: { name: string; isInline?: boolean }[] } | undefined) => (m?._attachments ?? []).filter((a) => !a.isInline).map((a) => a.name).sort();

describe("Weiterleiten mit Anhängen", () => {
  it("entfernter Anhang geht nicht mit", async () => {
    const { h, original } = await setup();
    const s = h.store.getState();
    const fwd = replyInput(s, original, "forward");
    h.mock.clearRequests();
    await h.change((d: State) => void sendMail(d, { ...fwd, to: [{ name: "Jana", email: JANA }], attachments: fwd.attachments.filter((a) => a.name !== "B.pdf") }));
    expect(h.mock.requests.some((r) => /createForward$/.test(r.path))).toBe(true);
    expect(names(received(h, fwd.subject))).toEqual(["A.pdf"]);
  });

  it("Betreff ohne „WG:“: trotzdem Weiterleitung mit Anhängen", async () => {
    const { h, original } = await setup();
    const fwd = replyInput(h.store.getState(), original, "forward");
    await h.change((d: State) => void sendMail(d, { ...fwd, subject: "Bitte prüfen", to: [{ name: "Jana", email: JANA }] }));
    expect(names(received(h, "Bitte prüfen"))).toEqual(["A.pdf", "B.pdf"]);
  });

  it("Anhang einer anderen Mail in eine neue Mail gezogen: wird aus Outlook geholt und hochgeladen", async () => {
    const { h, original } = await setup();
    const s = h.store.getState();
    const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
    const dragged = { ...original.attachments.find((a) => a.name === "B.pdf")!, id: "att-dragged" };
    expect(dragged.content).toBeUndefined();
    await h.change((d: State) => void sendMail(d, { mailboxId: box.id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Neu mit Anhang", body: "anbei", attachments: [dragged] }));
    const got = received(h, "Neu mit Anhang");
    expect(names(got)).toEqual(["B.pdf"]);
    expect(atob(got!._attachments[0]._content)).toBe("BBB");
  });
});
