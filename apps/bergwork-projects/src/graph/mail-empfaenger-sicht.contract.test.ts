// Rückmeldung 26.11.2026 zu #177/#187: was beim Empfänger ankommt. Jede Nachricht wird im Postfach des Empfängers (Mock,
// so wie Exchange sie zustellt) geprüft: Verlauf genau einmal (nicht eigenes Zitat + createReply-Verlauf), nicht
// verstümmelt (Umlaute, Zeilen, HTML-Struktur), eingebettete Bilder als cid mit passendem contentId-Anhang, kein Bild
// zusätzlich als normaler Anhang – für Antworten, Allen antworten, Weiterleiten und das Weiterleiten einer Mail, die
// selbst schon eine Weiterleitung mit eingebetteten Bildern ist. Eingaben wie die Oberfläche (replyInput → Signatur →
// Editor `toRich`), dazu der Klartext-Weg (Vorlagen, API).

import { describe, expect, it } from "vitest";
import type { Attachment, State } from "../domain/types";
import { quote, replyInput, sendMail, type DraftInput } from "../domain/mail-actions";
import { toRich } from "../domain/mail-compose";
import { mailSignature } from "../domain/signature";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;
type Box = { _attachments?: { name: string; isInline?: boolean; contentId?: string; _content: string }[]; body: { contentType: string; content: string }; toRecipients?: { emailAddress: { address: string } }[]; ccRecipients?: { emailAddress: { address: string } }[] };

const ORIGINAL_HTML =
  '<html><head><meta charset="utf-8"><style>p.MsoNormal{margin:0}</style></head><body><p class="MsoNormal">Hallo Alex,</p><p class="MsoNormal">die Höhe über NHN beträgt 512,80&nbsp;m.<br>Bitte prüfen – Grüße aus Überlingen</p><p><img src="cid:foto1@01DA" width="200"></p><p class="MsoNormal">Jana</p></body></html>';

const count = (text: string, part: string) => text.split(part).length - 1;
const inbox = (h: H, address: string, subject: string) => [...h.mock.mailbox(address).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Box | undefined;
const inlineIds = (m: Box) => (m._attachments ?? []).filter((a) => a.isInline).map((a) => a.contentId ?? "").sort();
const regular = (m: Box) => (m._attachments ?? []).filter((a) => !a.isInline).map((a) => a.name).sort();

async function setup(html = ORIGINAL_HTML, atts: Box["_attachments"] = []) {
  const h = await harness();
  const me = h.sync.status().account!.email;
  const mira = h.store.getState().people.find((p) => p.email && p.email.toLowerCase() !== me.toLowerCase() && p.email.toLowerCase() !== JANA)!.email;
  const msg = h.mock.receive(me, { subject: "Höhenbezug Sonnenhain", from: JANA, to: [me], cc: [mira] });
  msg.from = { emailAddress: { address: JANA, name: "Jana Hoffmann" } };
  msg.body = { contentType: "html", content: html };
  msg.hasAttachments = true;
  msg._attachments.push({ id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") }, ...(atts ?? []));
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, me, mira, original };
}

/** Wie die Oberfläche: Antwortvorlage, Signatur davor (Reader), Editor-HTML ohne Verlauf (Composer), eigener Text */
function asUi(h: H, input: DraftInput, ownLines: string[], extra: Partial<DraftInput> = {}): DraftInput {
  const s = h.store.getState();
  const parent = s.mails.find((m) => m.id === input.inReplyTo)!;
  const rich = toRich({ ...input, body: `\n\n${mailSignature(s, input.mailboxId)}${input.body}` }, quote(parent));
  // Verlauf steckt nicht im Editor (sonst käme er doppelt: eigenes Zitat + createReply-Verlauf)
  expect(rich.html).not.toContain("Höhe über NHN");
  const own = ownLines.map((l) => `<div>${l}</div>`).join("");
  return { ...rich, html: `${own}${rich.html}`, ...extra };
}

/** Gemeinsame Prüfungen am zugestellten HTML */
function checkBody(html: string, ownLines: string[]) {
  // ein Dokument, nicht verschachtelt
  expect(count(html.toLowerCase(), "<html")).toBe(1);
  expect(count(html.toLowerCase(), "<body")).toBe(1);
  // eigener Text unverstümmelt, Zeilen als eigene Blöcke, vor dem Verlauf
  for (const l of ownLines) expect(count(html, `<div>${l}</div>`)).toBe(1);
  expect(html.indexOf(ownLines[0]!)).toBeLessThan(html.indexOf("appendonsend"));
  // Verlauf genau einmal: ein Outlook-Kopf des neuen Verlaufs, Originaltext einmal, kein Klartext-Zitat dazu
  expect(count(html, 'id="appendonsend"')).toBe(1);
  expect(count(html, "die Höhe über NHN beträgt 512,80&nbsp;m.<br>Bitte prüfen – Grüße aus Überlingen")).toBe(1);
  expect(html).not.toContain("&gt; die Höhe");
  expect(html).not.toContain("> die Höhe");
  // eingebettetes Bild des Originals bleibt im Text (einmal)
  expect(count(html, 'src="cid:foto1@01DA"')).toBe(1);
}

describe("beim Empfänger", () => {
  it("Antworten: Verlauf einmal, Umlaute/Zeilen heil, Bild des Verlaufs als cid mit Anhang, kein normaler Anhang", async () => {
    const { h, mira, original } = await setup();
    const lines = ["Hallo Jana,", "danke – passt. Grüße zurück: ä ö ü ß Ä Ö Ü €"];
    const input = asUi(h, replyInput(h.store.getState(), original, "reply"), lines);
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject)!;
    expect(got.body.contentType).toBe("html");
    checkBody(got.body.content, lines);
    expect(inlineIds(got)).toEqual(["foto1@01DA"]);
    expect(atob((got._attachments ?? []).find((a) => a.isInline)!._content)).toBe("JPG");
    expect(regular(got)).toEqual([]);
    // nur an Jana
    expect(inbox(h, mira, input.subject)).toBeUndefined();
  });

  it("Allen antworten: An und Cc wie im Original, beide bekommen denselben heilen Inhalt", async () => {
    const { h, mira, original } = await setup();
    const lines = ["Hallo zusammen,", "die Höhe übernehme ich."];
    const input = asUi(h, replyInput(h.store.getState(), original, "replyAll"), lines);
    expect(input.to.map((a) => a.email)).toEqual([JANA]);
    expect(input.cc.map((a) => a.email.toLowerCase())).toEqual([mira.toLowerCase()]);
    await h.change((d: State) => void sendMail(d, input));
    for (const who of [JANA, mira]) {
      const got = inbox(h, who, input.subject)!;
      checkBody(got.body.content, lines);
      expect(inlineIds(got)).toEqual(["foto1@01DA"]);
      expect(regular(got)).toEqual([]);
    }
  });

  it("Weiterleiten: echter Anhang einmal, eingebettetes Bild nur eingebettet, eigenes eingefügtes Bild dazu", async () => {
    const { h, mira, original } = await setup(ORIGINAL_HTML, [{ name: "Plan.pdf", isInline: false, _content: btoa("PDF"), ...({ id: "AAMkAD-att-plan", contentType: "application/pdf", size: 3 } as object) }]);
    const own: Attachment = { id: "att-own", name: "skizze.png", mime: "image/png", size: 3, inline: true, contentId: "image001.png@01DB0003", content: { type: "text", text: "SKZ" } };
    const lines = ["Hallo Mira,", "zur Info – siehe Skizze:"];
    const fwd = replyInput(h.store.getState(), original, "forward");
    const input = asUi(h, fwd, lines, { to: [{ name: "Mira", email: mira }] });
    input.html = `${input.html}<div><img src="cid:image001.png@01DB0003"></div>`;
    input.attachments = [...input.attachments, own];
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, mira, input.subject)!;
    checkBody(got.body.content, lines);
    expect(count(got.body.content, 'src="cid:image001.png@01DB0003"')).toBe(1);
    expect(inlineIds(got)).toEqual(["foto1@01DA", "image001.png@01DB0003"]);
    expect(regular(got)).toEqual(["Plan.pdf"]);
    expect(atob((got._attachments ?? []).find((a) => a.name === "Plan.pdf")!._content)).toBe("PDF");
  });

  it("Weiterleiten einer Mail, die selbst eine Weiterleitung mit eingebetteten Bildern ist: beide Verläufe einmal, alle Bilder eingebettet", async () => {
    // Jana hat eine Mail des Bauherrn (mit Logo) weitergeleitet und ein Foto dazugelegt
    const nested =
      '<html><head><meta charset="utf-8"></head><body><div>Zur Info, Foto anbei:</div><p><img src="cid:foto1@01DA"></p><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>Von:</b> Bauherr Groß &lt;bauherr@extern.example&gt;<br><b>Betreff:</b> Höhe</div><p>die Höhe über NHN beträgt 512,80&nbsp;m.<br>Bitte prüfen – Grüße aus Überlingen</p><p><img src="cid:logo@01CC"></p></body></html>';
    const { h, mira, original } = await setup(nested, [{ name: "logo.png", isInline: true, contentId: "logo@01CC", _content: btoa("LOGO"), ...({ id: "AAMkAD-att-logo", contentType: "image/png", size: 4 } as object) }]);
    const lines = ["Hallo Mira,", "bitte übernehmen."];
    const fwd = replyInput(h.store.getState(), original, "forward");
    expect(fwd.attachments).toEqual([]);
    const input = asUi(h, fwd, lines, { to: [{ name: "Mira", email: mira }] });
    await h.change((d: State) => void sendMail(d, input));
    const html = inbox(h, mira, input.subject)!.body.content;
    // eigener Text vor dem neuen Verlauf; neuer Verlauf + der schon enthaltene: je einmal
    for (const l of lines) expect(count(html, `<div>${l}</div>`)).toBe(1);
    expect(html.indexOf("bitte übernehmen.")).toBeLessThan(html.indexOf("appendonsend"));
    expect(count(html, 'id="appendonsend"')).toBe(2);
    expect(count(html, 'id="divRplyFwdMsg"')).toBe(2);
    expect(count(html, "Zur Info, Foto anbei:")).toBe(1);
    expect(count(html, "Bauherr Groß")).toBe(1);
    expect(count(html, "die Höhe über NHN beträgt 512,80&nbsp;m.")).toBe(1);
    expect(count(html, 'src="cid:foto1@01DA"')).toBe(1);
    expect(count(html, 'src="cid:logo@01CC"')).toBe(1);
    const got = inbox(h, mira, input.subject)!;
    expect(inlineIds(got)).toEqual(["foto1@01DA", "logo@01CC"]);
    expect(regular(got)).toEqual([]);
  });

  it("Klartext-Weg (Vorlage, API): Antwort trägt nur das eigene Zitat, kein zweiter Verlauf aus createReply", async () => {
    const { h, original } = await setup();
    const input = replyInput(h.store.getState(), original, "reply");
    await h.change((d: State) => void sendMail(d, { ...input, body: `Hallo Jana,\nÜbernommen – Grüße\n${input.body}` }));
    const got = inbox(h, JANA, input.subject)!;
    expect(got.body.contentType).toBe("text");
    const text = got.body.content;
    expect(text.startsWith("Hallo Jana,\nÜbernommen – Grüße\n")).toBe(true);
    expect(count(text, "Von: Jana Hoffmann")).toBe(1);
    expect(text).not.toContain("divRplyFwdMsg");
    expect(count(text, "Höhe über NHN")).toBe(1);
  });
});
