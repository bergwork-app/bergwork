// Rückmeldung 26.11.2026 (Wache zu exec.ts): Welche Marken Exchange in createReply/createForward-Entwürfe schreibt, ist
// nicht belegt (kein Mitschnitt mit Inhalt, Microsoft-Doku zeigt den Körper nicht). Senden muss darum auch ohne
// `appendonsend`/`divRplyFwdMsg` stimmen: Verlauf genau einmal, eingebettete Bilder des Verlaufs vorhanden – für frische
// Entwürfe, erneutes Speichern, Exchange ohne `id`-Attribute und den Neubau des Verlaufs, wenn nichts erkennbar ist.
// Dazu: kopierte Bilder tragen die cid aus dem Text; kein verwiesener eingebetteter Anhang wird gelöscht (Groß/klein, <>).

import { describe, expect, it } from "vitest";
import type { Attachment, State } from "../domain/types";
import { quote, replyInput, saveDraft, sendMail, type DraftInput } from "../domain/mail-actions";
import { toRich } from "../domain/mail-compose";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
type H = Awaited<ReturnType<typeof harness>>;
type Att = { id?: string; name: string; contentType?: string; size?: number; isInline?: boolean; contentId?: string | null; _content: string };
type Msg = { subject: string; isDraft?: boolean; body: { contentType: string; content: string }; _attachments: Att[] };

const ORIGINAL = '<html><head><meta charset="utf-8"></head><body><p>Hallo Alex,</p><p>die Höhe über NHN beträgt 512,80&nbsp;m.</p><p><img src="cid:foto1@01DA"></p><p>Jana</p></body></html>';
const SENTENCE = "die Höhe über NHN beträgt 512,80&nbsp;m.";
const count = (text: string, part: string) => text.split(part).length - 1;

async function setup(opts: { style?: "outlook" | "ohne-ids" | "ohne-kopf"; strip?: boolean; html?: string; atts?: Att[] } = {}) {
  const h = await harness();
  h.mock.tenant.replyDraftHtml = opts.style;
  h.mock.tenant.stripBodyIds = opts.strip;
  const me = h.sync.status().account!.email;
  const mira = h.store.getState().people.find((p) => p.email && p.email.toLowerCase() !== me.toLowerCase() && p.email.toLowerCase() !== JANA)!.email;
  const msg = h.mock.receive(me, { subject: "Höhenbezug", from: JANA, to: [me] });
  msg.body = { contentType: "html", content: opts.html ?? ORIGINAL };
  msg.hasAttachments = true;
  msg._attachments.push(...(opts.atts ?? [{ id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") }]));
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, me, mira, original };
}

/** wie die Oberfläche: Vorlage → Editor ohne Verlauf → eigener Text */
function ui(h: H, input: DraftInput, own: string, extra: Partial<DraftInput> = {}): DraftInput {
  const parent = h.store.getState().mails.find((m) => m.id === input.inReplyTo)!;
  const rich = toRich(input, quote(parent));
  return { ...rich, html: own, ...extra };
}
const inbox = (h: H, address: string, subject: string) => [...h.mock.mailbox(address).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Msg | undefined;
const draftIn = (h: H, me: string, subject: string) => [...h.mock.mailbox(me).messages.values()].find((m) => m.subject === subject && m.isDraft) as Msg;
const inline = (m: Msg) => m._attachments.filter((a) => a.isInline);
const regular = (m: Msg) => m._attachments.filter((a) => !a.isInline).map((a) => a.name);

/** Verlauf einmal, eigener Text davor, cid-Bild des Verlaufs mit passendem Anhang, kein normaler Bildanhang */
function once(got: Msg, ownText: string, cid = "foto1@01DA") {
  const html = got.body.content;
  expect(got.body.contentType).toBe("html");
  expect(count(html, SENTENCE)).toBe(1);
  expect(count(html, ownText)).toBe(1);
  expect(html.indexOf(ownText)).toBeLessThan(html.indexOf(SENTENCE));
  expect(count(html.toLowerCase(), "<body")).toBe(1);
  expect(count(html, `src="cid:${cid}"`)).toBe(1);
  expect(inline(got).filter((a) => a.contentId === cid)).toHaveLength(1);
  expect(regular(got)).toEqual([]);
}

describe("Verlauf ohne Outlook-Marken im Entwurf", () => {
  for (const style of ["ohne-ids", "ohne-kopf"] as const)
    for (const mode of ["reply", "forward"] as const)
      it(`${style}, ${mode === "reply" ? "Antworten" : "Weiterleiten"}: Verlauf einmal, Bild des Verlaufs vorhanden`, async () => {
        const { h, mira, original } = await setup({ style });
        const input = ui(h, replyInput(h.store.getState(), original, mode), "<div>Danke, übernommen.</div>", mode === "forward" ? { to: [{ name: "Mira", email: mira }] } : {});
        await h.change((d: State) => void sendMail(d, input));
        const got = inbox(h, mode === "reply" ? JANA : mira, input.subject)!;
        once(got, "<div>Danke, übernommen.</div>");
        // genau ein Kopf über dem Verlauf (Exchanges „From:“ oder, wenn er fehlt, Outlooks „Von:“ – nie beide)
        expect(count(got.body.content, "From:") + count(got.body.content, "Von: ")).toBe(1);
      });

  it("ohne Kopf, ohne ids beim Speichern, Original selbst eine Weiterleitung: zweimal gespeichert, dann gesendet – nichts doppelt, nichts weg", async () => {
    const nested =
      '<html><body><div>Zur Info, Foto anbei:</div><p><img src="cid:foto1@01DA"></p><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>Von:</b> Bauherr &lt;bauherr@extern.example&gt;</div><p>die Höhe über NHN beträgt 512,80&nbsp;m.</p><p><img src="cid:logo@01CC"></p></body></html>';
    const { h, me, mira, original } = await setup({
      style: "ohne-kopf",
      strip: true,
      html: nested,
      atts: [
        { id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") },
        { id: "AAMkAD-att-logo", name: "logo.png", contentType: "image/png", size: 4, isInline: true, contentId: "logo@01CC", _content: btoa("LOGO") },
      ],
    });
    const base = ui(h, replyInput(h.store.getState(), original, "forward"), "<div>Erster Stand</div>", { to: [{ name: "Mira", email: mira }] });
    let id = "";
    await h.change((d: State) => void (id = saveDraft(d, base)));
    // Exchange hat die ids entfernt: der Verlauf ist nur noch an Trennlinie + Kopf erkennbar
    expect(draftIn(h, me, base.subject).body.content).not.toContain('id="');
    await h.change((d: State) => void saveDraft(d, { ...base, id, html: "<div>Zweiter Stand</div>" }));
    await h.change((d: State) => void sendMail(d, { ...base, id, html: "<div>Endgültig</div>" }));
    const got = inbox(h, mira, base.subject)!;
    const html = got.body.content;
    expect(html).not.toContain("Erster Stand");
    expect(html).not.toContain("Zweiter Stand");
    expect(count(html, "Endgültig")).toBe(1);
    expect(count(html, "Zur Info, Foto anbei:")).toBe(1);
    expect(count(html, SENTENCE)).toBe(1);
    expect(count(html, 'src="cid:foto1@01DA"')).toBe(1);
    expect(count(html, 'src="cid:logo@01CC"')).toBe(1);
    expect(inline(got).map((a) => a.contentId).sort()).toEqual(["foto1@01DA", "logo@01CC"]);
    expect(regular(got)).toEqual([]);
  });

  for (const mode of ["reply", "forward"] as const)
    it(`gespeicherter Entwurf ohne erkennbaren Verlauf (${mode === "reply" ? "Antwort" : "Weiterleitung"}): Verlauf neu aus dem Original – einmal, mit Bild`, async () => {
      const { h, me, mira, original } = await setup();
      const input = ui(h, replyInput(h.store.getState(), original, mode), "<div>Stand eins</div>", mode === "forward" ? { to: [{ name: "Mira", email: mira }] } : {});
      let id = "";
      await h.change((d: State) => void (id = saveDraft(d, input)));
      // jemand (Outlook, anderes Programm) hat den Entwurf umgeschrieben: Verlauf ohne Marke, Trennlinie und Kopf
      const draft = draftIn(h, me, input.subject);
      draft.body = { contentType: "html", content: `<html><body><div>Stand eins</div><p>${SENTENCE}</p><p><img src="cid:foto1@01DA"></p></body></html>` };
      // Entwurf ohne gemerkten Outlook-Stand (graph/entwurf.ts): sonst hielte das Senden schon am fremden Text an
      h.store.applyExternal((d) => void delete d.mails.find((m) => m.id === id)!.graph!.entwurf);
      h.mock.clearRequests();
      await h.change((d: State) => void sendMail(d, { ...input, id, html: "<div>Stand zwei</div>" }));
      // Neubau aus dem echten HTML des Originals (nicht aus dessen Text: das Bild bliebe sonst ohne Verweis)
      expect(h.mock.requests.some((r) => r.method === "GET" && r.path.includes(original.graph!.id) && /\$select=body/.test(r.path))).toBe(true);
      const got = inbox(h, mode === "reply" ? JANA : mira, input.subject)!;
      expect(got.body.content).not.toContain("Stand eins");
      once(got, "<div>Stand zwei</div>");
    });
});

describe("eingebettete Anhänge: cid wie im Text, nichts Verwiesenes gelöscht", () => {
  it("Antwort: Bild des Verlaufs nur über den Dateinamen zuzuordnen (contentId weicht ab) – Kopie trägt die cid aus dem Text", async () => {
    const html = '<html><body><p>die Höhe über NHN beträgt 512,80&nbsp;m.</p><img src="cid:image001.png@01DB1234.ABCD"></body></html>';
    const { h, original } = await setup({ html, atts: [{ id: "AAMkAD-att-x", name: "image001.png", contentType: "image/png", size: 3, isInline: true, contentId: "ganz-anders@x", _content: btoa("PNG") }] });
    const input = ui(h, replyInput(h.store.getState(), original, "reply"), "<div>Ok</div>");
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, JANA, input.subject)!;
    expect(got.body.content).toContain('src="cid:image001.png@01DB1234.ABCD"');
    expect(inline(got).map((a) => a.contentId)).toEqual(["image001.png@01DB1234.ABCD"]);
    expect(atob(inline(got)[0]!._content)).toBe("PNG");
  });

  it("Weiterleiten: Verweis in anderer Schreibweise und contentId mit <> – Bild bleibt (einmal), auch nach erneutem Speichern", async () => {
    const html = '<html><body><p>die Höhe über NHN beträgt 512,80&nbsp;m.</p><img src="cid:Image002.PNG@01DA"></body></html>';
    const { h, me, mira, original } = await setup({ html, atts: [{ id: "AAMkAD-att-y", name: "image002.png", contentType: "image/png", size: 3, isInline: true, contentId: "<image002.png@01da>", _content: btoa("IMG2") }] });
    const own: Attachment = { id: "att-own", name: "skizze.png", mime: "image/png", size: 3, inline: true, contentId: "<Skizze@01EF>", content: { type: "text", text: "SKZ" } };
    const input = ui(h, replyInput(h.store.getState(), original, "forward"), '<div>Bitte ansehen</div><img src="cid:skizze@01ef">', { to: [{ name: "Mira", email: mira }] });
    input.attachments = [...input.attachments, own];
    let id = "";
    await h.change((d: State) => void (id = saveDraft(d, input)));
    expect(inline(draftIn(h, me, input.subject)).map((a) => a.contentId).sort()).toEqual(["<Skizze@01EF>", "<image002.png@01da>"]);
    await h.change((d: State) => void saveDraft(d, { ...input, id }));
    await h.change((d: State) => void sendMail(d, { ...input, id }));
    const got = inbox(h, mira, input.subject)!;
    expect(inline(got).map((a) => a.contentId).sort()).toEqual(["<Skizze@01EF>", "<image002.png@01da>"]);
    expect(got.body.content).toContain('src="cid:Image002.PNG@01DA"');
    expect(got.body.content).toContain('src="cid:skizze@01ef"');
    expect(regular(got)).toEqual([]);
  });
});
