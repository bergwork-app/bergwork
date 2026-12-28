// Rückmeldung 27.11.2026: Rückweg ohne Update. Schalter „Mails mit Formatierung und Bildern senden“ aus (je Gerät) = Versand
// wie 0.1.41: Klartext mit Signatur als Text und „> “-Zitat, keine eingebetteten Anhänge, kein HTML-Körper aus
// createReply/createForward gelesen. Eingaben wie die Oberfläche (Editor mit Bildern, Signatur mit Logo) – der Editor
// bleibt Rich, beim Senden wird Text daraus. Geprüft am Graph-Aufrufweg und beim Empfänger; Protokollzeile je Senden.

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { quote, replyInput, sendMail, type DraftInput } from "../domain/mail-actions";
import { htmlToText, toRich } from "../domain/mail-compose";
import { mailSignature, type RichSignature } from "../domain/signature";
import { setSignature, withRichSignature } from "../domain/signature-draft";
import { recentLog } from "../platform/applog";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SIG: RichSignature = {
  html: '<div><b>Max Beispiel</b></div><div><a href="https://beispiel.example/">beispiel.example</a></div><div><img src="cid:image001.png@01DB"></div>',
  images: [{ contentId: "image001.png@01DB", name: "image001.png", mime: "image/png", data: PNG_B64 }],
};
const ORIGINAL = '<html><body><p>Hallo Max,</p><p>anbei das Foto.</p><p><img src="cid:foto1@01DA"></p></body></html>';
type H = Awaited<ReturnType<typeof harness>>;
type Box = { isDraft?: boolean; subject: string; body: { contentType: string; content: string }; _attachments?: { isInline?: boolean; name: string }[] };
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!.id;
const inbox = (h: H, subject: string) => [...h.mock.mailbox(JANA).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Box | undefined;

async function setup(richSend: boolean) {
  const h = await harness({ plainMail: () => !richSend });
  await h.change((d) => setSignature(d, ownBox(d), SIG));
  const me = h.sync.status().account!.email;
  const msg = h.mock.receive(me, { subject: "Foto Schalter", from: JANA, to: [me] });
  msg.from = { emailAddress: { address: JANA, name: "Jana Hoffmann" } };
  msg.body = { contentType: "html", content: ORIGINAL };
  msg.hasAttachments = true;
  msg._attachments.push({ id: "AAMkAD-att-foto", name: "foto1.jpg", contentType: "image/jpeg", size: 3, isInline: true, contentId: "foto1@01DA", _content: btoa("JPG") });
  await h.pull();
  return { h, original: h.store.getState().mails.find((m) => m.graph?.id === msg.id)! };
}

/** wie der Verfasser: Editor-HTML mit Signaturblock, eigener Text, eingefügtes Bild; Klartext daneben wie `editHtml` */
function ui(h: H, input: DraftInput): DraftInput {
  const s = h.store.getState();
  const parent = input.inReplyTo ? s.mails.find((m) => m.id === input.inReplyTo) : undefined;
  const q = parent ? quote(parent) : "";
  const rich = withRichSignature(s, toRich({ ...input, body: `\n\n${mailSignature(s, input.mailboxId)}${input.body}` }, q));
  const html = `<div>Danke, passt.</div><div><img src="cid:skizze@01DC"></div>${rich.html}`;
  return { ...rich, html, body: `${htmlToText(html)}${q}`, attachments: [...rich.attachments, { id: "att-skizze", name: "skizze.png", mime: "image/png", size: 3, inline: true, contentId: "skizze@01DC", content: { type: "text", text: "SKZ" } }] };
}

/** Graph-Aufrufweg wie 0.1.41: kein HTML gelesen oder geschrieben, kein eingebetteter Anhang hochgeladen */
function oldPath(h: H) {
  const reqs = h.mock.requests;
  expect(reqs.some((r) => r.method === "GET" && /outlook\.body-content-type="html"/.test(String(r.headers?.prefer ?? "")))).toBe(false);
  const bodies = reqs.filter((r) => (r.method === "PATCH" || r.method === "POST") && /\/messages/.test(r.path)).map((r) => r.body as { body?: { contentType?: string } } | undefined);
  expect(bodies.every((b) => !b?.body || b.body.contentType === "text")).toBe(true);
  expect(reqs.some((r) => r.method === "POST" && /\/attachments$/.test(r.path) && (r.body as { isInline?: boolean })?.isInline)).toBe(false);
}

/** beim Empfänger: Text, Signatur als Text, eigener Text, kein eigenes oder Signaturbild */
function plainAtRecipient(got: Box | undefined) {
  expect(got).toBeTruthy();
  expect(got!.body.contentType).toBe("text");
  const text = got!.body.content;
  expect(text.startsWith("Danke, passt.")).toBe(true);
  expect(text).toContain("Max Beispiel\nbeispiel.example");
  expect(text).not.toMatch(/<(div|img|html)\b|cid:/);
  expect((got!._attachments ?? []).filter((a) => a.name === "skizze.png" || a.name === "image001.png")).toEqual([]);
}

const lastSendLine = () => recentLog().filter((l) => /Senden #\S+: /.test(l)).at(-1) ?? "";

describe("Schalter „Mails mit Formatierung und Bildern senden“", () => {
  it("aus, neue Mail: Klartext mit Signatur als Text, keine eingebetteten Anhänge, Protokoll nennt den Weg", async () => {
    const { h } = await setup(false);
    h.mock.clearRequests();
    const input = ui(h, { mailboxId: ownBox(h.store.getState()), to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Schalter neu", body: "", attachments: [] });
    await h.change((d) => void sendMail(d, input));
    oldPath(h);
    const got = inbox(h, "Schalter neu");
    plainAtRecipient(got);
    expect(got!._attachments ?? []).toEqual([]);
    expect(lastSendLine()).toContain("Klartext wie 0.1.41 (Schalter aus)");
  });

  it("aus, Antwort und Weiterleitung: createReply/createForward, „> “-Zitat, kein HTML-Verlauf", async () => {
    for (const mode of ["reply", "forward"] as const) {
      const { h, original } = await setup(false);
      h.mock.clearRequests();
      const input = { ...ui(h, replyInput(h.store.getState(), original, mode)), to: [{ name: "Jana", email: JANA }] };
      await h.change((d) => void sendMail(d, input));
      expect(h.mock.requests.some((r) => r.path.endsWith(mode === "reply" ? "/createReply" : "/createForward"))).toBe(true);
      oldPath(h);
      const got = inbox(h, input.subject);
      plainAtRecipient(got);
      expect(got!.body.content).toContain("> anbei das Foto.");
      expect(got!.body.content).not.toContain("appendonsend");
    }
  });

  it("an (Standard): dieselbe Eingabe geht als HTML mit eingebetteten Bildern – Gegenstück", async () => {
    const { h } = await setup(true);
    const input = ui(h, { mailboxId: ownBox(h.store.getState()), to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Schalter an", body: "", attachments: [] });
    await h.change((d) => void sendMail(d, input));
    const got = inbox(h, "Schalter an")!;
    expect(got.body.contentType).toBe("html");
    expect((got._attachments ?? []).filter((a) => a.isInline)).toHaveLength(2);
    expect(lastSendLine()).toContain("HTML mit eingebetteten Bildern");
  });
});
