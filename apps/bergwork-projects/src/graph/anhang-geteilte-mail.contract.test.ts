// Rückmeldung 24.11.2026: eine aus einer Mail abgelegte Datei erscheint nur in der App, nicht im Explorer.
// Protokoll: „Anhang ohne Inhalt #…: ohne Outlook-ID – nicht geschrieben“, danach beim Öffnen „os error 1223“ (Windows
// fand die Datei nicht). Ursache: Der Anhang stammte aus einer geteilten Projektmail (Kopie, die ein Kollege
// zugeordnet hat). Deren Anhänge haben keine Outlook-ID, der Inhalt steht nur in der .eml im Projektordner
// (`.bergwork/mails/`). Die Ablage legte den Knoten ohne Inhalt an. Der wurde nie geschrieben (localfs `materialize`
// schreibt keine leeren Mailanhänge), und `fillAttachments` konnte ihn nicht füllen.
// Jetzt: Inhalt aus der geteilten .eml, danach schreibt die Ablage die Datei wie jede andere.

import { describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { assignConversation } from "../domain/mail";
import { fileAttachment } from "../domain/mail-actions";
import { mimeAttachments } from "./mime";
import { harness, type Harness } from "./testing";

const P = "p-uferbogen";
const people = seed().people;
const FLORIAN = people.find((p) => p.id === "u-tobias")!.email;
const MARTIN = people.find((p) => p.id === "u-alex")!.email;

const flushAll = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

const enc = new TextEncoder();
const b64 = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes));
/** PDF-Bytes mit Zeichen über 127 (darf nicht über Text laufen) */
const PDF = Uint8Array.from([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x0a, 0xe4, 0xf6, 0xfc, 0x00, 0xff, 0x80]);

/** Mail mit Anhang, wie Exchange sie als MIME liefert (Name UTF-8 nach RFC 2231) */
function mimeWithAttachment(subject: string, msgId: string, fileName = "Lagepläne Uferbogen.pdf"): string {
  const raw = [
    `From: Erika Sommer <erika.sommer@example.org>`,
    `To: ${MARTIN}`,
    `Subject: ${subject}`,
    `Message-ID: ${msgId}`,
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="b1"',
    "",
    "--b1",
    'Content-Type: multipart/alternative; boundary="b2"',
    "",
    "--b2",
    'Content-Type: text/plain; charset="utf-8"',
    "",
    "Anbei der Plan.",
    "--b2--",
    "--b1",
    'Content-Type: application/pdf; name="Lageplan Uferbogen.pdf"',
    `Content-Disposition: attachment; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    "Content-Transfer-Encoding: base64",
    "",
    b64(PDF),
    "--b1--",
    "",
  ].join("\r\n");
  return b64(enc.encode(raw));
}

async function team(): Promise<{ florian: Harness; martin: Harness }> {
  const florian = await harness({ user: FLORIAN });
  const martin = await harness({ mock: florian.mock, user: MARTIN });
  const meM = martin.store.getState().me;
  await florian.change((d) => {
    d.setup!.shareProjectMails = true;
    const p = d.projects.find((x) => x.id === P)!;
    for (const who of [d.me, meM]) if (!p.memberIds.includes(who)) p.memberIds.push(who);
  });
  await flushAll(florian);
  await martin.pull();
  return { florian, martin };
}

describe("MIME: Anhänge aus einer .eml", () => {
  it("findet den Anhang in verschachtelten Teilen, Bytes unverändert, Name nach RFC 2231", () => {
    const raw = Uint8Array.from(atob(mimeWithAttachment("x", "<x@example.org>")), (c) => c.charCodeAt(0));
    const atts = mimeAttachments(raw);
    expect(atts.map((a) => a.name)).toEqual(["Lagepläne Uferbogen.pdf"]);
    expect([...atts[0]!.bytes]).toEqual([...PDF]);
    expect(atts[0]!.mime).toBe("application/pdf");
  });

  it("8bit-Teil und quoted-printable bleiben Byte für Byte", () => {
    const raw = enc.encode(
      ['Content-Type: multipart/mixed; boundary="z"', "", "--z", "Content-Type: text/plain", "", "Text", "--z", 'Content-Type: text/plain; name="a.txt"', "Content-Disposition: attachment; filename=\"a.txt\"", "Content-Transfer-Encoding: quoted-printable", "", "Gr=C3=BC=C3=9Fe=\r\nweiter", "--z--", ""].join("\r\n"),
    );
    const atts = mimeAttachments(raw);
    expect(atts.length).toBe(1);
    expect(new TextDecoder().decode(atts[0]!.bytes)).toBe("Grüßeweiter");
  });
});

describe("Anhang aus geteilter Projektmail ablegen", () => {
  it("Kollege ordnet Mail mit Anhang zu → Florian legt den Anhang aus der geteilten Kopie ab → Datei bekommt den Inhalt", async () => {
    const { florian, martin } = await team();
    const msgId = "<plan-geteilt@example.org>";
    const msg = martin.mock.receive(MARTIN, { subject: "Lageplan Uferbogen", from: "erika.sommer@example.org", internetMessageId: msgId });
    msg.hasAttachments = true;
    msg._attachments.push({ id: "AAMkAD-att-lp", name: "Lagepläne Uferbogen.pdf", contentType: "application/pdf", size: PDF.length, isInline: false, _content: b64(PDF) });
    msg._mime = mimeWithAttachment("Lageplan Uferbogen", msgId);
    await martin.pull();
    await martin.change((d) => assignConversation(d, d.mails.find((m) => m.graph?.id === msg.id)!.conversationId, P));
    await flushAll(martin);
    await florian.pull();
    await flushAll(florian);

    const copy = florian.store.getState().mails.find((m) => m.shared && m.internetMessageId === msgId);
    expect(copy, "Florian sieht die geteilte Kopie").toBeTruthy();
    const att = copy!.attachments[0]!;
    expect(att.graph).toBeUndefined();

    let fileId: string | null = null;
    await florian.change((d) => void (fileId = fileAttachment(d, copy!.id, att.id, P)));
    expect(fileId).toBeTruthy();
    // vorher: blieb ohne Inhalt („ohne Outlook-ID – nicht geschrieben“)
    await florian.pull();
    const f = florian.store.getState().files.find((x) => x.id === fileId)!;
    expect(f.content?.type).toBe("blob");
    expect(f.size).toBe(PDF.length);
    expect(florian.mock.violations ?? []).toEqual([]);
  });
});

describe("Anhang ablegen: Inhalt gleich, nicht erst am Ende des nächsten Abgleichs", () => {
  // Rückmeldung 24.11.2026 14:07: Abgleich hing 211 s an Zeitüberschreitungen, „7 Anhänge nachgeladen“ erst danach – Florian
  // öffnete die eben abgelegte Datei vorher, Windows: „konnte nicht gefunden werden“ (os error 1223), dreimal
  it("eigene Mail: fillAttachmentsNow lädt sofort aus Outlook, ohne Abgleich", async () => {
    const h = await harness({ user: FLORIAN });
    const msg = h.mock.receive(FLORIAN, { subject: "Eingabeplanung", from: "info@example.org" });
    msg.hasAttachments = true;
    msg._attachments.push({ id: "AAMkAD-att-eg", name: "Erdgeschoss.pdf", contentType: "application/pdf", size: PDF.length, isInline: false, _content: b64(PDF) });
    await h.pull();
    const mail = h.store.getState().mails.find((m) => m.graph?.id === msg.id)!;
    let fileId: string | null = null;
    await h.change((d) => void (fileId = fileAttachment(d, mail.id, mail.attachments[0]!.id, P)));
    expect(h.store.getState().files.find((x) => x.id === fileId)!.content).toBeUndefined();
    await h.sync.fillAttachmentsNow!();
    const f = h.store.getState().files.find((x) => x.id === fileId)!;
    expect(f.content?.type).toBe("blob");
    expect(h.mock.violations ?? []).toEqual([]);
  });

  it("Ablegen, während das Nachfüllen im Hintergrund läuft: die neue Datei bekommt ihren Inhalt trotzdem gleich", async () => {
    // Nachfüllen läuft seit 24.11. ohne await im Abgleich (Einrichtung, Büro-Tag); #168 darf daran nicht hängen:
    // ein laufender Durchgang kennt die eben abgelegte Datei nicht
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let held = false;
    const h = await harness({
      user: FLORIAN,
      wrapFetch: (f) => async (input, init) => {
        const url = String(input instanceof Request ? input.url : input);
        if (!held && /attachments\/AAMkAD-att-1/.test(url)) {
          held = true;
          await gate;
        }
        return f(input, init);
      },
    });
    const mails = ["Erste Mail", "Zweite Mail"].map((subject, i) => {
      const m = h.mock.receive(FLORIAN, { subject, from: "info@example.org" });
      m.hasAttachments = true;
      m._attachments.push({ id: `AAMkAD-att-${i + 1}`, name: `Plan-${i + 1}.pdf`, contentType: "application/pdf", size: PDF.length, isInline: false, _content: b64(PDF) });
      return m;
    });
    await h.pull();
    const local = (gid: string) => h.store.getState().mails.find((m) => m.graph?.id === gid)!;
    let first: string | null = null;
    let second: string | null = null;
    await h.change((d) => void (first = fileAttachment(d, local(mails[0]!.id).id, local(mails[0]!.id).attachments[0]!.id, P)));
    const running = h.sync.fillAttachmentsNow!();
    // der erste Durchgang hängt am Anhang der ersten Mail; jetzt legt Florian den zweiten ab und öffnet ihn
    await h.change((d) => void (second = fileAttachment(d, local(mails[1]!.id).id, local(mails[1]!.id).attachments[0]!.id, P)));
    const open = h.sync.fillAttachmentsNow!();
    release();
    await Promise.all([running, open]);
    for (const id of [first, second]) expect(h.store.getState().files.find((x) => x.id === id)!.content?.type).toBe("blob");
  });
});
