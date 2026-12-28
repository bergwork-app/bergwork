// Rückmeldung 27.11.2026: Der Empfängerweg der HTML-Mails (#177/#187) ist nur am Mock belegt. Erkennt berg:work den
// Verlauf im Outlook-Entwurf nicht sicher – leerer createReply-Entwurf, keine Marke und kein Original-HTML zum Neubau
// (Antwort auf eine geteilte Kollegenmail: Verlauf aus dem Text des Originals, seit #371 HTML) –, geht kein halbes HTML hinaus, sondern der geprüfte Weg
// von vor #177: Klartext mit eigenem Text und Zitat „> …“. Dazu eine Protokollzeile (Grund, Kurz-ID, keine Inhalte).

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { quote, replyInput, saveDraft, sendMail, type DraftInput } from "../domain/mail-actions";
import { htmlToText, toRich } from "../domain/mail-compose";
import { recentLog } from "../platform/applog";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
const ORIGINAL = '<html><head><meta charset="utf-8"></head><body><p>Hallo Alex,</p><p>die Höhe beträgt 512,80 m.</p><p><img src="cid:foto1@01DA"></p></body></html>';
type H = Awaited<ReturnType<typeof harness>>;
type Msg = { subject: string; isDraft?: boolean; body: { contentType: string; content: string } };
const count = (text: string, part: string) => text.split(part).length - 1;
const inbox = (h: H, subject: string) => [...h.mock.mailbox(JANA).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Msg | undefined;
const fellBack = () => recentLog().filter((l) => /nicht sicher erkannt .*Mail geht als Klartext mit Zitat/.test(l));

async function setup(style?: "leer") {
  const h = await harness();
  h.mock.tenant.replyDraftHtml = style;
  const me = h.sync.status().account!.email;
  const msg = h.mock.receive(me, { subject: "Höhe Rückfall", from: JANA, to: [me] });
  msg.from = { emailAddress: { address: JANA, name: "Jana Hoffmann" } };
  msg.body = { contentType: "html", content: ORIGINAL };
  msg.hasAttachments = true;
  msg._attachments.push({ id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") });
  await h.pull();
  const original = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
  return { h, me, msg, original };
}

/** wie der Verfasser: eigener Teil als HTML, Klartext = eigener Text + Zitat (Composer `editHtml`) */
function ui(h: H, input: DraftInput, own: string): DraftInput {
  const parent = h.store.getState().mails.find((m) => m.id === input.inReplyTo)!;
  const rich = toRich(input, quote(parent));
  return { ...rich, html: own, body: `${htmlToText(own)}${quote(parent)}` };
}

/** Klartext wie vor #177: eigener Text oben, Original einmal als Zitat, kein HTML-Rest */
function plain(got: Msg | undefined) {
  expect(got, "zugestellt").toBeTruthy();
  expect(got!.body.contentType).toBe("text");
  const text = got!.body.content;
  expect(text.startsWith("Danke, passt.")).toBe(true);
  expect(count(text, "die Höhe beträgt 512,80 m.")).toBe(1);
  expect(text).toContain("> die Höhe beträgt 512,80 m.");
  expect(text).not.toMatch(/<(div|html|body)\b|appendonsend/);
}

describe("Verlauf nicht sicher erkannt: Mail geht als Klartext mit Zitat", () => {
  it("createReply liefert einen leeren Entwurf", async () => {
    const { h, original } = await setup("leer");
    const before = fellBack().length;
    const input = ui(h, replyInput(h.store.getState(), original, "reply"), "<div>Danke, passt.</div>");
    await h.change((d: State) => void sendMail(d, input));
    plain(inbox(h, input.subject));
    const lines = fellBack().slice(before);
    expect(lines.some((l) => l.includes("fresh draft without history"))).toBe(true);
    // Protokoll ohne Inhalte, Namen oder Adressen
    for (const l of lines) expect(l).not.toMatch(/Jana|Höhe|@/);
  });

  it("gespeicherter Entwurf ohne Marke (in Outlook umgeschrieben), Original nicht mehr lesbar: kein Neubau ins Blaue", async () => {
    const { h, me, msg, original } = await setup();
    const input = ui(h, replyInput(h.store.getState(), original, "reply"), "<div>Danke, passt.</div>");
    let id = "";
    await h.change((d: State) => void (id = saveDraft(d, input)));
    const draft = [...h.mock.mailbox(me).messages.values()].find((m) => m.subject === input.subject && m.isDraft)!;
    expect(draft.body.contentType).toBe("html");
    // Outlook hat den Verlauf entfernt, das Original ist gelöscht
    draft.body = { contentType: "html", content: "<html><body><div>Danke, passt.</div></body></html>" };
    h.mock.mailbox(me).messages.delete(msg.id);
    // Entwurf ohne gemerkten Outlook-Stand (graph/entwurf.ts): sonst hielte das Senden schon am fremden Text an
    h.store.applyExternal((d) => void delete d.mails.find((m) => m.id === id)!.graph!.entwurf);
    const before = fellBack().length;
    await h.change((d: State) => void sendMail(d, { ...input, id }));
    plain(inbox(h, input.subject));
    expect(fellBack().slice(before).some((l) => l.includes("no history mark, no original html"))).toBe(true);
  });

  it("Gegenstück: Verlauf erkannt – bleibt HTML, keine Rückfall-Zeile", async () => {
    const { h, original } = await setup();
    const before = fellBack().length;
    const input = ui(h, replyInput(h.store.getState(), original, "reply"), "<div>Danke, passt.</div>");
    await h.change((d: State) => void sendMail(d, input));
    const got = inbox(h, input.subject)!;
    expect(got.body.contentType).toBe("html");
    expect(count(got.body.content, "die Höhe beträgt 512,80 m.")).toBe(1);
    expect(fellBack().slice(before)).toEqual([]);
  });
});
