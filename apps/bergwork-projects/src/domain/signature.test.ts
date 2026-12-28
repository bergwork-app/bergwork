import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { defaultSignature, mailSignature, signatureBlobKey, signatureImageData, swapSignature, type RichSignature } from "./signature";
import { appendSignature, editorSignature, findSignatureBlock, hasSignature, withoutBlankSignature, ownSignature, replaceSignatureBlock, richSignature, setSignature, signatureUntouched, signedDraft, swapRichSignature, withoutSignature, withRichSignature } from "./signature-draft";
import { htmlToText, toRich } from "./mail-compose";
import { quote, replyInput } from "./mail-actions";
import { updatePersonalSetup } from "./onboarding";
import type { State } from "./types";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const SIG: RichSignature = {
  html: '<div><b>Max Beispiel</b></div><div><a href="https://beispiel.example/">beispiel.example</a></div><div><img src="cid:image001.png@01DB" width="120"></div>',
  images: [{ contentId: "image001.png@01DB", name: "image001.png", mime: "image/png", data: PNG_B64 }],
};
const ownBox = (s: State) => s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === s.me)!;

// Audit Mail #12 (20.11.2026): Outlook-Signatur nicht lesbar (Graph) – eigene je Postfach; ohne Position kein „ · Firma“
describe("Mail-Signatur", () => {
  it("Vorschlag ohne leere Teile", () => {
    const s = seed();
    const box = ownBox(s);
    const me = s.people.find((p) => p.id === s.me)!;
    me.title = "";
    me.phone = undefined;
    const sig = defaultSignature(s, box.id);
    expect(sig).not.toMatch(/^ · /m);
    expect(sig.split("\n")).toEqual([expect.any(String), me.name, s.company.name]);
  });

  it("eigene Signatur je Postfach gilt vor dem Vorschlag, null setzt zurück", () => {
    const s = seed();
    const box = ownBox(s);
    setSignature(s, box.id, "Gruß\nFlo\nVermessung   \n");
    expect(mailSignature(s, box.id)).toBe("Gruß\nFlo\nVermessung");
    expect(s.personalSetup?.[s.me]?.signatures?.[box.id]).toBe("Gruß\nFlo\nVermessung");
    setSignature(s, box.id, null);
    expect(mailSignature(s, box.id)).toBe(defaultSignature(s, box.id));
  });

  it("alte Klartext-Signatur (bis 0.1.3x) wird gelesen und als HTML übernommen", () => {
    const s = seed();
    const box = ownBox(s);
    updatePersonalSetup(s, { signatures: { [box.id]: "Gruß\n\nFlo & Co" } });
    expect(mailSignature(s, box.id)).toBe("Gruß\n\nFlo & Co");
    expect(ownSignature(s, box.id)).toEqual({ html: "<div>Gruß</div><div><br></div><div>Flo &amp; Co</div>", images: [], text: "Gruß\n\nFlo & Co" });
  });

  it("HTML mit Bildern: nur verwiesene Bilder bleiben, Leerzeilen am Rand weg, Bild per Schlüssel auf jedem Gerät lesbar", () => {
    const s = seed();
    const box = ownBox(s);
    const stray = { contentId: "weg@01", name: "weg.png", mime: "image/png", data: "AAAA" };
    setSignature(s, box.id, { html: `<div><br></div>${SIG.html}<div><br></div>`, images: [...SIG.images, stray] });
    const saved = ownSignature(s, box.id)!;
    expect(saved.html).toBe(SIG.html);
    expect(saved.images.map((i) => i.contentId)).toEqual(["image001.png@01DB"]);
    expect(mailSignature(s, box.id)).toBe("Max Beispiel\nbeispiel.example");
    expect(signatureImageData(s, signatureBlobKey(SIG.images[0]!))).toEqual({ data: PNG_B64, mime: "image/png" });
  });

  it("Speicher: Klartext bleibt unter signatures (lesbar für 0.1.41), HTML mit Bildern daneben; ändert ein alter Stand den Text, gilt der Text", () => {
    const s = seed();
    const box = ownBox(s);
    setSignature(s, box.id, SIG);
    const setup = s.personalSetup![s.me]!;
    expect(setup.signatures?.[box.id]).toBe("Max Beispiel\nbeispiel.example");
    expect(setup.signaturesRich?.[box.id]?.text).toBe("Max Beispiel\nbeispiel.example");
    expect(ownSignature(s, box.id)!.images).toHaveLength(1);
    // älterer Stand schreibt nur den Text: HTML-Fassung ist veraltet und gilt nicht mehr (kein altes Logo)
    updatePersonalSetup(s, { signatures: { ...setup.signatures, [box.id]: "Gruß vom Laptop" } });
    expect(ownSignature(s, box.id)).toEqual({ html: "<div>Gruß vom Laptop</div>", images: [], text: "Gruß vom Laptop" });
    expect(mailSignature(s, box.id)).toBe("Gruß vom Laptop");
    // älterer Stand setzt zurück: Vorschlag, nicht die HTML-Fassung
    const texts = { ...s.personalSetup![s.me]!.signatures };
    delete texts[box.id];
    updatePersonalSetup(s, { signatures: texts });
    expect(ownSignature(s, box.id)).toBeUndefined();
    // zurück zum Vorschlag räumt beide
    setSignature(s, box.id, SIG);
    setSignature(s, box.id, null);
    expect(s.personalSetup![s.me]!.signaturesRich?.[box.id]).toBeUndefined();
  });

  it("neue Mail und Antwort: Signaturblock statt Klartext, Bild mit eigener cid je Entwurf als eingebetteter Anhang", () => {
    const s = seed();
    const box = ownBox(s);
    setSignature(s, box.id, SIG);
    const fresh = withRichSignature(s, toRich({ mailboxId: box.id, to: [], cc: [], bcc: [], subject: "", body: `\n\n${mailSignature(s, box.id)}`, attachments: [] }, ""));
    expect(fresh.html).toMatch(/^<div><br><\/div><div><br><\/div><div id="Signature"><div><b>Max Beispiel<\/b><\/div><div><a href="https:\/\/beispiel\.example\/">/);
    expect(fresh.attachments).toHaveLength(1);
    const att = fresh.attachments[0]!;
    expect(att).toMatchObject({ inline: true, mime: "image/png", content: { type: "blob", key: signatureBlobKey(SIG.images[0]!) } });
    expect(att.contentId).not.toBe("image001.png@01DB");
    expect(fresh.html).toContain(`src="cid:${att.contentId}"`);
    // Antwort: dieselbe Signatur vor dem Verlauf, Verlauf bleibt draußen
    const original = s.mails.find((m) => m.mailboxId === box.id && m.direction === "in")!;
    const input = replyInput(s, original, "reply");
    const reply = withRichSignature(s, toRich({ ...input, body: `\n\n${mailSignature(s, input.mailboxId)}${input.body}` }, quote(original)));
    expect(findSignatureBlock(reply.html!)).toBeTruthy();
    expect(reply.attachments.filter((a) => a.inline)).toHaveLength(1);
    expect(reply.attachments[0]!.contentId).not.toBe(att.contentId);
    // gespeicherte Entwürfe bleiben unberührt
    expect(withRichSignature(s, { ...fresh, id: "m-1" })).toEqual({ ...fresh, id: "m-1" });
  });

  it("Signatur nur aus einem Bild kommt in einen leeren Entwurf; fremder Text bekommt keine", () => {
    const s = seed();
    const box = ownBox(s);
    setSignature(s, box.id, { html: '<img src="cid:image001.png@01DB">', images: SIG.images });
    const empty = withRichSignature(s, toRich({ mailboxId: box.id, to: [], cc: [], bcc: [], subject: "", body: `\n\n${mailSignature(s, box.id)}`, attachments: [] }, ""));
    expect(empty.attachments).toHaveLength(1);
    const other = withRichSignature(s, toRich({ mailboxId: box.id, to: [], cc: [], bcc: [], subject: "", body: "Bericht", attachments: [] }, ""));
    expect(other.attachments).toHaveLength(0);
  });

  it("Signatur im Entwurf tauschen: Block mit verschachtelten <div> ersetzt, Text davor und danach bleibt", () => {
    const html = '<div>Hallo</div><div id="Signature"><div><div>Alt</div></div><div>x</div></div><div>danach</div>';
    expect(findSignatureBlock(html)).toEqual({ start: 16, end: html.indexOf("<div>danach") });
    const next = swapRichSignature(html, "Alt\nx", { html: "<div>Neu</div>", images: [] })!;
    expect(next.html).toBe('<div>Hallo</div><div id="Signature"><div>Neu</div></div><div>danach</div>');
    // Entwurf von vor dem Block: Klartext-Signatur als HTML gefunden
    expect(swapRichSignature("<div>Hi</div><div>Gruß</div><div>A</div>", "Gruß\nA", SIG)!.attachments).toHaveLength(1);
    expect(swapRichSignature("<div>Hi</div>", "Gruß\nA", SIG)).toBeNull();
  });

  it("Entwurf: alte Signatur am Ende wird ersetzt, eigener Text bleibt", () => {
    expect(swapSignature("Hallo\n\nGruß\nA", "Gruß\nA", "Viele Grüße\nB")).toBe("Hallo\n\nViele Grüße\nB");
    expect(swapSignature("Hallo", "Gruß\nA", "X")).toBe("Hallo");
  });

  it("Vorschlag bleibt Vorschlag (ohne eigene Signatur)", () => {
    const s = seed();
    const box = ownBox(s);
    expect(richSignature(s, box.id).images).toEqual([]);
    expect(mailSignature(s, box.id)).toBe(defaultSignature(s, box.id));
  });
  // #287: Signatur im Antwortfeld – Absenderwechsel tauscht sie nur, solange sie unverändert ist
  it("Absenderwechsel: unveränderte Signatur wird getauscht (samt Bild), bearbeitete oder gelöschte bleibt", () => {
    const s = seed();
    const box = ownBox(s);
    const shared = s.mailboxes.find((m) => m.kind === "shared")!;
    setSignature(s, box.id, SIG);
    setSignature(s, shared.id, "Ihr Büro-Team\ninfo@");
    const start = signedDraft(s, { mailboxId: box.id, to: [], cc: [], bcc: [], subject: "", body: "", attachments: [] }, false);
    expect(start.input.attachments).toHaveLength(1);
    const typed = start.html.replace("<div><br></div>", "<div>Hallo</div>");
    // Editor schreibt anders (cid, Anführungszeichen) – zählt nicht als Änderung
    const asEditor = typed.replace(/"/g, "'");
    expect(signatureUntouched(asEditor, editorSignature(s, box.id, false).html)).toBe(true);
    const next = replaceSignatureBlock(typed, editorSignature(s, shared.id, false).html)!;
    expect(htmlToText(next.html)).toContain("Ihr Büro-Team");
    expect(next.html).not.toContain("Max Beispiel");
    expect(next.html.startsWith("<div>Hallo</div>")).toBe(true);
    expect(next.removedCids.size).toBe(1);
    // bearbeitet: bleibt
    expect(signatureUntouched(typed.replace("Max Beispiel", "Max B."), editorSignature(s, box.id, false).html)).toBe(false);
    // gelöscht: nichts zu tauschen
    expect(signatureUntouched(withoutSignature(typed), editorSignature(s, box.id, false).html)).toBe(false);
    expect(replaceSignatureBlock(withoutSignature(typed), "<div id=\"Signature\">x</div>")).toBeNull();
  });

  it("bisheriger Absender ohne Signatur: unverändert, solange kein eigener Block drinsteht; neue kommt unter den Text", () => {
    expect(signatureUntouched("<div>Hallo</div>", "")).toBe(true);
    expect(signatureUntouched("", "")).toBe(true);
    expect(signatureUntouched('<div>Hallo</div><div id="Signature"><div><br></div></div>', "")).toBe(true);
    expect(signatureUntouched('<div>Hallo</div><div id="Signature"><div>Eigene</div></div>', "")).toBe(false);
    const block = '<div id="Signature"><div>Gruß</div></div>';
    expect(appendSignature("", block)).toBe(`<div><br></div><div><br></div>${block}`);
    expect(appendSignature("<div>Hallo</div>", block)).toBe(`<div>Hallo</div><div><br></div>${block}`);
    expect(appendSignature("<div>Hallo</div><div><br></div>", block)).toBe(`<div>Hallo</div><div><br></div>${block}`);
    expect(swapRichSignature("<div>Hallo</div>", "", { html: "<div>Gruß</div>", images: [] })!.html).toBe(`<div>Hallo</div><div><br></div>${block}`);
  });

  it("leer gelöschter Signaturblock zählt nicht und geht nicht mit", () => {
    const html = '<div>Hallo</div><div id="Signature"><div><br></div></div>';
    expect(hasSignature(html)).toBe(false);
    expect(withoutBlankSignature(html)).toBe("<div>Hallo</div>");
    const full = '<div>Hallo</div><div id="Signature"><div>Gruß</div></div>';
    expect(hasSignature(full)).toBe(true);
    expect(withoutBlankSignature(full)).toBe(full);
  });

  it("Klartext-Versand: Signatur im Editor ohne Bilder (so kommt sie an)", () => {
    const s = seed();
    const box = ownBox(s);
    setSignature(s, box.id, SIG);
    const plain = signedDraft(s, { mailboxId: box.id, to: [], cc: [], bcc: [], subject: "", body: "", attachments: [] }, true);
    expect(plain.html).not.toMatch(/<img\b/i);
    expect(plain.input.attachments).toEqual([]);
    expect(htmlToText(plain.html).trim()).toBe(mailSignature(s, box.id));
  });
});
