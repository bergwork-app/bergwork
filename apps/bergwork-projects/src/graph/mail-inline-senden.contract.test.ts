// #177/#187 (Rückmeldung 25.11.2026): in Mails ließ sich außer Text nichts einfügen, etwa Bilder, und
// eingebettete Bilder sollen eingebettet bleiben – Mails aus dem Editor gehen als HTML mit eingebetteten Bildern
// (fileAttachment `isInline` + `contentId`, `<img src="cid:…">`); Weiterleiten/Antworten behält den Verlauf aus
// createForward/createReply samt eingebetteter Bilder, wie Outlook (kein Umwandeln in normale Anhänge).

import { describe, expect, it } from "vitest";
import type { Attachment, State } from "../domain/types";
import { replyInput, sendMail } from "../domain/mail-actions";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;

const received = (h: H, subject: string) => [...h.mock.mailbox(JANA).messages.values()].find((m) => m.subject === subject);
const inlineOf = (m: { _attachments?: { isInline?: boolean; contentId?: string; name: string; _content: string }[] } | undefined) => (m?._attachments ?? []).filter((a) => a.isInline);
const regular = (m: { _attachments?: { isInline?: boolean; name: string }[] } | undefined) => (m?._attachments ?? []).filter((a) => !a.isInline).map((a) => a.name).sort();

async function withInlineMail() {
  const h = await harness();
  const address = h.sync.status().account!.email;
  const msg = h.mock.receive(address, { subject: "Fotos Baustelle", from: "kunde@extern.example" });
  msg.body = { contentType: "html", content: '<html><body><p>Siehe Foto:</p><img src="cid:foto1@01DA"><p>Gruß</p></body></html>' };
  msg.hasAttachments = true;
  msg._attachments.push(
    { id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") },
    { id: "AAMkAD-att-plan", name: "Plan.pdf", contentType: "application/pdf", size: 3, isInline: false, _content: btoa("PDF") },
  );
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, original };
}

describe("Mail mit eingebetteten Bildern", () => {
  it("neue Mail: Bild aus dem Editor geht als Inline-Anhang mit cid, kein normaler Anhang", async () => {
    const h = await harness();
    const s = h.store.getState();
    const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
    const img: Attachment = { id: "att-img", name: "screenshot.png", mime: "image/png", size: 3, inline: true, contentId: "image001.png@01DB0001", content: { type: "text", text: "PNG" } };
    h.mock.clearRequests();
    await h.change((d: State) => void sendMail(d, { mailboxId: box.id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Mit Bild", body: "Hier:", html: '<p>Hier:</p><p><img src="cid:image001.png@01DB0001" alt=""></p>', attachments: [img] }));
    const got = received(h, "Mit Bild")!;
    expect(got.body.contentType).toBe("html");
    expect(got.body.content).toContain('src="cid:image001.png@01DB0001"');
    expect(inlineOf(got).map((a) => a.contentId)).toEqual(["image001.png@01DB0001"]);
    expect(atob(inlineOf(got)[0]!._content)).toBe("PNG");
    expect(regular(got)).toEqual([]);
    // Anfrage wie Graph: fileAttachment mit isInline + contentId
    const post = h.mock.requests.find((r) => r.method === "POST" && /\/attachments$/.test(r.path));
    expect(post?.body).toMatchObject({ "@odata.type": "#microsoft.graph.fileAttachment", isInline: true, contentId: "image001.png@01DB0001" });
  });

  it("Weiterleiten: Verlauf aus createForward bleibt HTML, eingebettetes Bild bleibt eingebettet, eigener Text davor", async () => {
    const { h, original } = await withInlineMail();
    const fwd = replyInput(h.store.getState(), original, "forward");
    // eingebettete Bilder gehören zum Verlauf, nicht in die Anhangsliste
    expect(fwd.attachments.map((a) => a.name)).toEqual(["Plan.pdf"]);
    h.mock.clearRequests();
    await h.change((d: State) => void sendMail(d, { ...fwd, to: [{ name: "Jana", email: JANA }], html: "<p>Zur Info</p>" }));
    expect(h.mock.requests.some((r) => /createForward$/.test(r.path))).toBe(true);
    // Entwurfskörper als HTML gelesen (sonst lieferte Graph Text ohne cid)
    expect(h.mock.requests.some((r) => r.method === "GET" && /\$select=body/.test(r.path))).toBe(true);
    const got = received(h, fwd.subject)!;
    expect(got.body.contentType).toBe("html");
    const html = String(got.body.content);
    expect(html.indexOf("Zur Info")).toBeGreaterThan(-1);
    expect(html.indexOf("Zur Info")).toBeLessThan(html.indexOf("divRplyFwdMsg"));
    expect(html).toContain('src="cid:foto1@01DA"');
    expect(inlineOf(got).map((a) => a.contentId)).toEqual(["foto1@01DA"]);
    // nicht zusätzlich als normaler Anhang (#187: kein „inline → normaler Anhang“)
    expect(regular(got)).toEqual(["Plan.pdf"]);
  });

  it("Antworten: createReply bringt keine Bilder mit – die des Verlaufs werden nachgetragen (gleiche cid)", async () => {
    const { h, original } = await withInlineMail();
    const re = replyInput(h.store.getState(), original, "reply");
    await h.change((d: State) => void sendMail(d, { ...re, to: [{ name: "Jana", email: JANA }], html: "<p>Danke</p>" }));
    const got = received(h, re.subject)!;
    expect(String(got.body.content)).toContain('src="cid:foto1@01DA"');
    expect(inlineOf(got).map((a) => a.contentId)).toEqual(["foto1@01DA"]);
    expect(atob(inlineOf(got)[0]!._content)).toBe("JPG");
    expect(regular(got)).toEqual([]);
  });

  it("gespeicherter Entwurf erneut gespeichert: eigener Teil ersetzt, Verlauf nur einmal, entferntes Bild weg", async () => {
    const { h, original } = await withInlineMail();
    const fwd = replyInput(h.store.getState(), original, "forward");
    const img: Attachment = { id: "att-own", name: "skizze.png", mime: "image/png", size: 3, inline: true, contentId: "image001.png@01DB0002", content: { type: "text", text: "SKZ" } };
    const { saveDraft } = await import("../domain/mail-actions");
    let id = "";
    await h.change((d: State) => void (id = saveDraft(d, { ...fwd, html: '<p>Erst</p><img src="cid:image001.png@01DB0002">', attachments: [...fwd.attachments, img] })));
    const draftOf = () => [...h.mock.mailbox(h.sync.status().account!.email).messages.values()].find((m) => m.isDraft && m.subject === fwd.subject)!;
    expect(inlineOf(draftOf()).map((a) => a.contentId).sort()).toEqual(["foto1@01DA", "image001.png@01DB0002"]);
    await h.change((d: State) => void saveDraft(d, { ...fwd, id, html: "<p>Zweit</p>", attachments: fwd.attachments }));
    const html = String(draftOf().body.content);
    expect(html).toContain("Zweit");
    expect(html).not.toContain("Erst");
    expect(html.match(/divRplyFwdMsg/g)?.length).toBe(1);
    expect(inlineOf(draftOf()).map((a) => a.contentId)).toEqual(["foto1@01DA"]);
  });

  it("Klartext-Mail (Vorlage) bleibt Text wie bisher", async () => {
    const h = await harness();
    const s = h.store.getState();
    const box = s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!;
    await h.change((d: State) => void sendMail(d, { mailboxId: box.id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Nur Text", body: "Hallo", attachments: [] }));
    expect(received(h, "Nur Text")!.body).toEqual({ contentType: "text", content: "Hallo" });
  });
});
