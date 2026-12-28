// #287 (Rückmeldung 30.11.2026: ohne sichtbare Signatur ist unklar, was beim Empfänger ankommt): Die Signatur steht im Antwortfeld wie bei Outlook unter dem eigenen Text, und genau das geht raus. Geprüft im
// Postfach des Empfängers (Mock wie Exchange): Signatur genau einmal und gleich der Anzeige (Text, Link, Bild als cid),
// vor dem Verlauf; im Editor gelöscht = beim Empfänger nicht vorhanden; Klartext-Versand ohne Bild; gespeicherter
// Entwurf trägt sie einmal und bekommt beim Senden keine zweite. Eingaben wie die Oberfläche (Antwortfeld: `signedDraft`
// → Editor → `composed`).

import { describe, expect, it } from "vitest";
import type { MailMessage, State } from "../domain/types";
import { quote, replyInput, saveDraft, sendMail, type DraftInput } from "../domain/mail-actions";
import { cidsOf, htmlToText } from "../domain/mail-compose";
import { cidKey } from "../domain/mail-html";
import type { RichSignature } from "../domain/signature";
import { findSignatureBlock, setSignature, signedDraft, withoutSignature } from "../domain/signature-draft";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SIG: RichSignature = {
  html: '<div><b>Max Beispiel</b></div><div>Vermessung &amp; Geodäsie</div><div><a href="https://beispiel.example/">beispiel.example</a></div><div><img src="cid:image001.png@01DB" width="120"></div>',
  images: [{ contentId: "image001.png@01DB", name: "image001.png", mime: "image/png", data: PNG_B64 }],
};

type H = Awaited<ReturnType<typeof harness>>;
type Box = { _attachments?: { name: string; isInline?: boolean; contentId?: string; _content: string }[]; body: { contentType: string; content: string } };

const count = (text: string, part: string) => text.split(part).length - 1;
const inbox = (h: H, address: string, subject: string) => [...h.mock.mailbox(address).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Box | undefined;
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!.id;

async function setup(plain = false) {
  const h = await harness({ plainMail: () => plain });
  const me = h.sync.status().account!.email;
  await h.change((d) => setSignature(d, ownBox(d), SIG));
  const msg = h.mock.receive(me, { subject: "Höhenbezug Sonnenhain", from: JANA, to: [me] });
  msg.from = { emailAddress: { address: JANA, name: "Jana Hoffmann" } };
  msg.body = { contentType: "html", content: "<html><body><p>Hallo Alex,</p><p>die Höhe über NHN beträgt 512,80&nbsp;m.</p><p>Jana</p></body></html>" };
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  const mira = h.store.getState().people.find((p) => p.email && p.email.toLowerCase() !== me.toLowerCase() && p.email.toLowerCase() !== JANA)!.email;
  return { h, original, mira };
}

/** Wie das Antwortfeld: Signatur im Editor, eigene Zeilen in die erste Leerzeile getippt, gesendet wird der Editor */
function typed(h: H, original: MailMessage, art: "reply" | "replyAll" | "forward", lines: string[], plain = false) {
  const s = h.store.getState();
  const shown = signedDraft(s, replyInput(s, original, art), plain);
  const html = shown.html.replace("<div><br></div>", lines.map((l) => `<div>${l}</div>`).join(""));
  return { shown, input: composed(s, shown.input, html) };
}

/** `composed` des Antwortfelds: Editor-HTML, Klartext + Verlauf, nur verwiesene eingebettete Bilder */
function composed(s: State, input: DraftInput, html: string): DraftInput {
  const parent = input.quoted && input.inReplyTo ? s.mails.find((m) => m.id === input.inReplyTo) : undefined;
  const refs = cidsOf(html);
  return { ...input, html, body: `${htmlToText(html)}${parent ? quote(parent) : ""}`, attachments: input.attachments.filter((a) => !a.inline || (a.contentId && refs.has(cidKey(a.contentId)))) };
}

const block = (html: string) => {
  const at = findSignatureBlock(html);
  return at ? html.slice(at.start, at.end) : "";
};

describe("#287 Signatur im Editor = Signatur beim Empfänger", () => {
  for (const art of ["reply", "replyAll", "forward"] as const) {
    it(`${art}: Signatur einmal, gleich der Anzeige (Text, Fett, Link, Bild als cid), unter dem eigenen Text, vor dem Verlauf`, async () => {
      const { h, original, mira } = await setup();
      const { shown, input } = typed(h, original, art, ["Hallo Jana,", "passt so."]);
      if (art === "forward") input.to = [{ name: "Mira", email: mira }];
      // im Editor: Signaturblock samt Bild, Bild als eingebetteter Anhang
      const sigShown = block(shown.html);
      expect(sigShown).toContain("<b>Max Beispiel</b>");
      const [cid] = [...cidsOf(sigShown)];
      expect(cid).toBeTruthy();
      expect(shown.input.attachments.filter((a) => a.inline && a.contentId && cidKey(a.contentId) === cid)).toHaveLength(1);

      await h.change((d: State) => void sendMail(d, input));
      const got = inbox(h, art === "forward" ? mira : JANA, input.subject)!;
      const html = got.body.content;
      expect(got.body.contentType).toBe("html");
      // genau einmal, gleich der Anzeige
      expect(count(html, 'id="Signature"')).toBe(1);
      expect(count(html, "Max Beispiel")).toBe(1);
      expect(count(html, "Vermessung &amp; Geodäsie")).toBe(1);
      expect(htmlToText(block(html)).trim()).toBe(htmlToText(sigShown).trim());
      expect(block(html)).toContain('href="https://beispiel.example/"');
      expect(block(html)).toContain("<b>Max Beispiel</b>");
      // Bild: dieselbe cid wie im Editor, einmal im Text, einmal als eingebetteter Anhang mit Inhalt
      const sent = (got._attachments ?? []).filter((a) => a.isInline && cidKey(a.contentId ?? "") === cid);
      expect(sent).toHaveLength(1);
      expect(sent[0]!._content).toBe(PNG_B64);
      expect(count(html.toLowerCase(), `cid:${cid}`)).toBe(1);
      // Reihenfolge: eigener Text, Signatur, Verlauf
      expect(html.indexOf("passt so.")).toBeLessThan(html.indexOf('id="Signature"'));
      expect(html.indexOf('id="Signature"')).toBeLessThan(html.indexOf("die Höhe über NHN"));
      expect(count(html, "die Höhe über NHN")).toBe(1);
    });
  }

  it("im Editor gelöscht: beim Empfänger keine Signatur und kein Signaturbild", async () => {
    const { h, original } = await setup();
    const { shown } = typed(h, original, "reply", []);
    const s = h.store.getState();
    const input = composed(s, shown.input, `<div>Danke!</div>${withoutSignature(shown.html)}`);
    expect(input.attachments.filter((a) => a.inline)).toEqual([]);
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject)!;
    expect(got.body.content).toContain("Danke!");
    expect(got.body.content).not.toContain("Max Beispiel");
    expect(got.body.content).not.toContain('id="Signature"');
    expect((got._attachments ?? []).filter((a) => a.isInline)).toEqual([]);
  });

  it("im Editor geändert: geht so raus, wie es dasteht", async () => {
    const { h, original } = await setup();
    const { shown } = typed(h, original, "reply", ["Hallo Jana,"]);
    const s = h.store.getState();
    const html = shown.html.replace("<b>Max Beispiel</b>", "<b>Max Beispiel</b> (heute mobil)");
    const input = composed(s, shown.input, html);
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject)!;
    expect(count(got.body.content, "Max Beispiel</b> (heute mobil)")).toBe(1);
    expect(count(got.body.content, "Max Beispiel")).toBe(1);
  });

  it("Klartext-Versand (Schalter „Mails mit Formatierung“ aus): Editor zeigt die Signatur ohne Bild, Empfänger bekommt sie einmal als Text", async () => {
    const { h, original } = await setup(true);
    const { shown, input } = typed(h, original, "reply", ["Hallo Jana,"], true);
    expect(block(shown.html)).not.toMatch(/<img\b/i);
    expect(shown.input.attachments.filter((a) => a.inline)).toEqual([]);
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject)!;
    expect(got.body.contentType).toBe("text");
    expect(count(got.body.content, "Max Beispiel")).toBe(1);
    expect(count(got.body.content, "beispiel.example")).toBe(1);
    expect(got.body.content.indexOf("Hallo Jana,")).toBeLessThan(got.body.content.indexOf("Max Beispiel"));
    expect((got._attachments ?? []).filter((a) => a.isInline)).toEqual([]);
  });

  it("Entwurf: gespeichert mit Signatur, wieder geöffnet und gesendet – beim Empfänger einmal", async () => {
    const { h, original } = await setup();
    const { input } = typed(h, original, "reply", ["Entwurf von vorhin"]);
    let id = "";
    await h.change((d: State) => void (id = saveDraft(d, input)));
    const draft = h.store.getState().mails.find((m) => m.id === id)!;
    expect(count(draft.html ?? "", 'id="Signature"')).toBe(1);
    // wieder geöffnet (Antwortfeld `start`): so wie gespeichert, nichts angehängt
    const reopened = composed(h.store.getState(), { id, mailboxId: draft.mailboxId, to: draft.to, cc: draft.cc, bcc: draft.bcc ?? [], subject: draft.subject, body: draft.body, quoted: draft.quoted, attachments: draft.attachments, conversationId: draft.conversationId, inReplyTo: draft.inReplyTo }, draft.html!);
    await h.change((d: State) => void sendMail(d, reopened));
    const got = inbox(h, JANA, input.subject)!;
    expect(count(got.body.content, 'id="Signature"')).toBe(1);
    expect(count(got.body.content, "Max Beispiel")).toBe(1);
    expect((got._attachments ?? []).filter((a) => a.isInline)).toHaveLength(1);
  });
});
