// Signatur mit Bild und Link beim Empfänger (#158; Rückmeldung 27.11.2026: in die Signatur lassen sich keine Bilder
// einfügen). Eingaben wie die Oberfläche: Aufrufer setzen die Signatur als Text (`mailSignature`), der Verfasser
// macht daraus Editor-HTML (`toRich`) und setzt den Signaturblock samt Bildern ein (`withRichSignature`). Geprüft wird die
// zugestellte Nachricht im Postfach des Empfängers (Mock wie Exchange): Bild genau einmal, `cid:` ↔ `contentId` des
// eingebetteten Anhangs, kein normaler Anhang dazu, Link erhalten – für neue Mail, Antwort und Weiterleitung. Das Bild
// kommt aus der Einrichtung (einstellungen.json), nicht aus dem Gerätespeicher (`blob` fehlt im Test absichtlich).
// Dazu die Klartext-Weiterleitung (Vorlage/Schnittstelle) einer Mail mit eingebetteten Bildern (#187).

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { quote, replyInput, sendMail, type DraftInput } from "../domain/mail-actions";
import { toRich } from "../domain/mail-compose";
import { mailSignature, type RichSignature } from "../domain/signature";
import { setSignature, withRichSignature } from "../domain/signature-draft";
import { updatePersonalSetup } from "../domain/onboarding";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const LINK = "https://beispiel-vermessung.example/";
const SIG: RichSignature = {
  html: `<div><b>Max Beispiel</b></div><div><a href="${LINK}">beispiel-vermessung.example</a></div><div><img src="cid:image001.png@01DB0001" width="120" alt="Logo"></div>`,
  images: [{ contentId: "image001.png@01DB0001", name: "image001.png", mime: "image/png", data: PNG_B64 }],
};
const ORIGINAL_HTML = '<html><head><meta charset="utf-8"></head><body><p>Hallo Max,</p><p>anbei das Foto.</p><p><img src="cid:foto1@01DA" width="200"></p><p>Jana</p></body></html>';

type H = Awaited<ReturnType<typeof harness>>;
type Box = { _attachments?: { name: string; isInline?: boolean; contentId?: string; _content: string }[]; body: { contentType: string; content: string } };

const count = (text: string, part: string) => text.split(part).length - 1;
const inbox = (h: H, address: string, subject: string) => [...h.mock.mailbox(address).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Box | undefined;
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;

/** Wie der Verfasser: Signatur als Text vom Aufrufer, Editor-HTML, Signaturblock, eigener Text davor */
function asUi(h: H, input: DraftInput, own: string): DraftInput {
  const s = h.store.getState();
  const parent = input.inReplyTo ? s.mails.find((m) => m.id === input.inReplyTo) : undefined;
  const rich = withRichSignature(s, toRich({ ...input, body: `\n\n${mailSignature(s, input.mailboxId)}${input.body}` }, parent ? quote(parent) : ""));
  return { ...rich, html: `<div>${own}</div>${rich.html}` };
}

/** Signatur beim Empfänger: Bild einmal als cid mit passendem eingebettetem Anhang (Inhalt stimmt), Link, Fett */
function checkSignature(got: Box | undefined) {
  expect(got, "zugestellt").toBeTruthy();
  const html = got!.body.content;
  expect(got!.body.contentType).toBe("html");
  expect(html).not.toContain("data:image");
  expect(count(html, `href="${LINK}"`)).toBe(1);
  expect(count(html, "<b>Max Beispiel</b>")).toBe(1);
  const logo = (got!._attachments ?? []).filter((a) => a._content === PNG_B64);
  expect(logo, "Signaturbild genau einmal").toHaveLength(1);
  expect(logo[0]!.isInline).toBe(true);
  expect(logo[0]!.contentId).toBeTruthy();
  expect(count(html, `src="cid:${logo[0]!.contentId}"`)).toBe(1);
  return logo[0]!.contentId!;
}

async function setup() {
  const h = await harness();
  await h.change((d) => setSignature(d, ownBox(d).id, SIG));
  const me = h.sync.status().account!.email;
  const msg = h.mock.receive(me, { subject: "Foto Sonnenhain", from: JANA, to: [me] });
  msg.from = { emailAddress: { address: JANA, name: "Jana Hoffmann" } };
  msg.body = { contentType: "html", content: ORIGINAL_HTML };
  msg.hasAttachments = true;
  msg._attachments.push({ id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") });
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, me, original };
}

describe("Signatur mit Bild und Link beim Empfänger", () => {
  it("neue Mail: Bild einmal eingebettet, Link erhalten, kein normaler Anhang", async () => {
    const { h } = await setup();
    const s = h.store.getState();
    const input = asUi(h, { mailboxId: ownBox(s).id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Neue Mail mit Signatur", body: "", attachments: [] }, "Hallo Jana,");
    await h.change((d) => void sendMail(d, input));
    const got = inbox(h, JANA, "Neue Mail mit Signatur");
    checkSignature(got);
    expect((got!._attachments ?? []).filter((a) => !a.isInline)).toEqual([]);
    expect(got!.body.content.indexOf("Hallo Jana,")).toBeLessThan(got!.body.content.indexOf("Max Beispiel"));
  });

  it("Antwort: Signatur vor dem Verlauf, Bild der Signatur und Bild des Verlaufs je einmal, verschiedene cid", async () => {
    const { h, original } = await setup();
    const input = asUi(h, replyInput(h.store.getState(), original, "reply"), "Danke!");
    await h.change((d) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject);
    const cid = checkSignature(got);
    const html = got!.body.content;
    expect(html.indexOf("Max Beispiel")).toBeLessThan(html.indexOf("anbei das Foto"));
    expect(count(html, 'src="cid:foto1@01DA"')).toBe(1);
    expect(cid).not.toBe("foto1@01DA");
    expect((got!._attachments ?? []).filter((a) => a.isInline).map((a) => a.contentId).sort()).toEqual([cid, "foto1@01DA"].sort());
    expect((got!._attachments ?? []).filter((a) => !a.isInline)).toEqual([]);
  });

  it("Weiterleitung: Signatur gleich, Bilder eingebettet, nichts als normaler Anhang", async () => {
    const { h, original } = await setup();
    const fwd = replyInput(h.store.getState(), original, "forward");
    const input = { ...asUi(h, fwd, "Zur Info."), to: [{ name: "Jana", email: JANA }] };
    await h.change((d) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject);
    checkSignature(got);
    expect(count(got!.body.content, 'src="cid:foto1@01DA"')).toBe(1);
    expect((got!._attachments ?? []).filter((a) => !a.isInline)).toEqual([]);
  });

  it("alte Klartext-Signatur: kommt als HTML ohne Bild, Text heil", async () => {
    const h = await harness();
    const box = ownBox(h.store.getState()).id;
    await h.change((d) => updatePersonalSetup(d, { signatures: { [box]: "Viele Grüße\nMax & Co" } }));
    const input = asUi(h, { mailboxId: box, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Alte Signatur", body: "", attachments: [] }, "Hallo");
    await h.change((d) => void sendMail(d, input));
    const got = inbox(h, JANA, "Alte Signatur")!;
    expect(got.body.content).toContain('<div id="Signature"><div>Viele Grüße</div><div>Max &amp; Co</div></div>');
    expect(got._attachments ?? []).toEqual([]);
  });
});

describe("Klartext-Weiterleitung einer Mail mit eingebetteten Bildern (Vorlage, Schnittstelle)", () => {
  it("geht als HTML: Bild des Originals im Verlauf eingebettet, kein normaler Anhang, eigener Text davor", async () => {
    const { h, original } = await setup();
    const fwd = replyInput(h.store.getState(), original, "forward");
    await h.change((d) => void sendMail(d, { ...fwd, to: [{ name: "Jana", email: JANA }], body: `Bitte ansehen – Grüße\n${fwd.body}` }));
    const got = inbox(h, JANA, fwd.subject)!;
    expect(got.body.contentType).toBe("html");
    const html = got.body.content;
    expect(count(html, "<div>Bitte ansehen – Grüße</div>")).toBe(1);
    expect(html.indexOf("Bitte ansehen")).toBeLessThan(html.indexOf("anbei das Foto"));
    expect(count(html, "anbei das Foto")).toBe(1);
    expect(html).not.toContain("&gt; ");
    expect(count(html, 'src="cid:foto1@01DA"')).toBe(1);
    expect((got._attachments ?? []).map((a) => [a.contentId, a.isInline])).toEqual([["foto1@01DA", true]]);
  });

  it("Klartext-Antwort bleibt Klartext (nur das eigene Zitat)", async () => {
    const { h, original } = await setup();
    const input = replyInput(h.store.getState(), original, "reply");
    await h.change((d) => void sendMail(d, { ...input, body: `Ok.\n${input.body}` }));
    expect(inbox(h, JANA, input.subject)!.body.contentType).toBe("text");
  });
});
