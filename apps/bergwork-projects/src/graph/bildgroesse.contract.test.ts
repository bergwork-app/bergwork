// @vitest-environment happy-dom
// Bildgröße beim Empfänger (#266; Rückmeldung 27.11.2026: die Bildgröße lässt sich nicht ändern, vor allem in der Signatur).
// Eingabe wie die Oberfläche: Bild im Editor, Größe über `setImageWidth` (Anfasser, Rechtsklick, + / −), HTML aus
// `serializeEditor` – einmal als Signatur gespeichert, einmal als eigener Mailtext. Geprüft wird die zugestellte
// Nachricht im Postfach des Empfängers (Mock wie Exchange, `POST …/send`): `width`/`height` als Attribut und im Stil,
// Bilddaten unverändert (nur die Anzeigegröße ändert sich).

import { describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import { sendMail, type DraftInput } from "../domain/mail-actions";
import { toRich } from "../domain/mail-compose";
import { mailSignature, type RichSignature } from "../domain/signature";
import { richSignature, setSignature, withRichSignature } from "../domain/signature-draft";
import { serializeEditor } from "../features/mail/RichEditor";
import { setImageWidth } from "../features/mail/imageResize";
import { harness } from "./testing";

const JANA = "jana.hoffmann@kerbler-vermessung.example";
const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const CID = "image001.png@01DB0266";

type H = Awaited<ReturnType<typeof harness>>;
type Box = { _attachments?: { isInline?: boolean; contentId?: string; _content: string }[]; body: { contentType: string; content: string } };
const inbox = (h: H, subject: string) => [...h.mock.mailbox(JANA).messages.values()].find((m) => m.subject === subject && !m.isDraft) as Box | undefined;
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;

/** Editor mit einem Bild (Bilddaten 400 × 200), Größe wie per Anfasser auf `width` gezogen → HTML wie onChange */
function editorHtml(width: number): string {
  const root = document.createElement("div");
  root.innerHTML = `<div>Max Beispiel</div><div><img data-cid="${CID}" src="blob:vorschau" alt="Logo"></div>`;
  const img = root.querySelector("img")!;
  Object.defineProperty(img, "naturalWidth", { value: 400 });
  Object.defineProperty(img, "naturalHeight", { value: 200 });
  setImageWidth(img, width);
  return serializeEditor(root);
}

/** Bild im zugestellten HTML: Attribute und Stil */
function sizeOf(html: string) {
  const tag = /<img\b[^>]*src="cid:[^"]+"[^>]*>/i.exec(html)?.[0] ?? "";
  const attr = (n: string) => new RegExp(`\\s${n}="?(\\d+)`, "i").exec(tag)?.[1];
  const style = /style="([^"]*)"/i.exec(tag)?.[1] ?? "";
  return { width: attr("width"), height: attr("height"), style: style.replace(/\s/g, "") };
}

describe("Bildgröße beim Empfänger (#266)", () => {
  it("Signatur: verkleinertes Bild kommt mit width/height als Attribut und im Stil an, Daten unverändert", async () => {
    const h = await harness();
    const sig: RichSignature = { html: editorHtml(150), images: [{ contentId: CID, name: "image001.png", mime: "image/png", data: PNG_B64 }] };
    await h.change((d) => setSignature(d, ownBox(d).id, sig));
    // gespeichert: Größe bleibt (Neustart liest dieselbe Signatur)
    const stored = richSignature(h.store.getState(), ownBox(h.store.getState()).id);
    expect(sizeOf(stored?.html ?? "")).toEqual({ width: "150", height: "75", style: "width:150px;height:75px;" });

    const s = h.store.getState();
    const input: DraftInput = { mailboxId: ownBox(s).id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Signatur klein", body: "", attachments: [] };
    const rich = withRichSignature(s, toRich({ ...input, body: `\n\n${mailSignature(s, input.mailboxId)}` }, ""));
    await h.change((d) => void sendMail(d, { ...rich, html: `<div>Hallo</div>${rich.html}` }));
    const got = inbox(h, "Signatur klein");
    expect(got, "zugestellt").toBeTruthy();
    expect(sizeOf(got!.body.content)).toEqual({ width: "150", height: "75", style: "width:150px;height:75px;" });
    expect((got!._attachments ?? []).filter((a) => a.isInline).map((a) => a._content)).toEqual([PNG_B64]);
  });

  it("Mailtext: vergrößertes Bild kommt mit width/height an", async () => {
    const h = await harness();
    const s = h.store.getState();
    const input: DraftInput = { mailboxId: ownBox(s).id, to: [{ name: "Jana", email: JANA }], cc: [], bcc: [], subject: "Bild groß", body: "", attachments: [{ id: "att-266", name: "image001.png", mime: "image/png", size: 3, inline: true, contentId: CID, content: { type: "text", text: "PNG" } }] };
    await h.change((d) => void sendMail(d, { ...input, html: editorHtml(600) }));
    const got = inbox(h, "Bild groß");
    expect(got, "zugestellt").toBeTruthy();
    expect(sizeOf(got!.body.content)).toEqual({ width: "600", height: "300", style: "width:600px;height:300px;" });
  });
});
