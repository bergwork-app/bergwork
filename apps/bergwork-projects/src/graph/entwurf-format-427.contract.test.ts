// #427 F1/F2 ohne Fehlalarm: Eine neue Fassung in Outlook ohne Änderung am Inhalt (eigener Anhang, Exchange bearbeitet nach,
// Exchange schreibt das HTML um) ist keine fremde Änderung. Danach nur fett: keine Meldung, ein Entwurf, die Formatierung
// kommt in Outlook an.
import { describe, expect, it } from "vitest";
import { saveDraft } from "../domain/mail-actions";
import { harness, type Harness } from "./testing";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
const abarbeiten = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

async function start(umschreiben = false) {
  const h = await harness();
  if (umschreiben) h.mock.exchangeSchreibtUm({ antwortHtml: true });
  const box = h.store.getState().mailboxes.find((m) => m.kind === "personal" && m.ownerId === h.store.getState().me)!;
  const input = { mailboxId: box.id, to: [{ name: "Gast", email: "gast@extern.example" }], cc: [], bcc: [], subject: "Format 427", body: "Saldo +100 laut Angebot", attachments: [] as never[] };
  const html = '<p>Saldo +100 laut <a href="https://intern.example/angebot">Angebot</a></p>';
  let id = "";
  await h.change((d) => void (id = saveDraft(d, { ...input, html })));
  await abarbeiten(h);
  const mail = () => h.store.getState().mails.find((m) => m.id === id)!;
  const g = () => h.mock.mailbox(box.address).messages.get(mail().graph!.id) as Json;
  const fett = () => h.change((d) => void saveDraft(d, { ...input, id, html: '<p><b>Saldo +100</b> laut <a href="https://intern.example/angebot">Angebot</a></p>' }));
  const entwuerfe = () => h.store.getState().mails.filter((m) => m.isDraft && m.subject === "Format 427").length;
  return { h, g, mail, fett, entwuerfe };
}

describe("reine Formatierung nach einer neuen Fassung ohne Inhaltsänderung", () => {
  it("Fassung dort neu, Inhalt gleich: nur fett geht ohne Meldung hinaus", async () => {
    const { h, g, mail, fett, entwuerfe } = await start();
    g().changeKey = "neue-fassung-ohne-inhalt";
    await fett();
    await abarbeiten(h);
    expect(mail().sendError ?? null).toBeNull();
    expect(entwuerfe()).toBe(1);
    expect(String(g().body.content)).toContain("<b>");
    expect(String(g().body.content)).toContain("+100");
  });

  it("eigener Anhang dazwischen: nur fett geht ohne Meldung hinaus", async () => {
    const { h, g, mail, fett, entwuerfe } = await start();
    await h.change((d) => {
      const m = d.mails.find((x) => x.id === mail().id)!;
      m.attachments = [{ id: "a-427", name: "Notiz.txt", mime: "text/plain", size: 5, content: { type: "text", text: "Notiz" } }];
    });
    await abarbeiten(h);
    await fett();
    await abarbeiten(h);
    expect(mail().sendError ?? null).toBeNull();
    expect(entwuerfe()).toBe(1);
    expect(String(g().body.content)).toContain("<b>");
  });

  it("Exchange schreibt das HTML um: nur fett bleibt ruhig", async () => {
    const { h, g, mail, fett, entwuerfe } = await start(true);
    await fett();
    await abarbeiten(h);
    expect(mail().sendError ?? null).toBeNull();
    expect(entwuerfe()).toBe(1);
    expect(String(g().body.content)).toContain("+100");
  });

  it("Signaturlink ohne Schrägstrich, Exchange schreibt die Adresse um: keine Meldung; ein wirklich ersetztes Ziel fällt auf", async () => {
    const { h, g, mail, fett, entwuerfe } = await start();
    const sig = '<p>-- <br><a href="https://Firma.Example">firma.example</a></p>';
    const input = { mailboxId: mail().mailboxId, to: mail().to, cc: [], bcc: [], subject: "Format 427", body: "Saldo +100 laut Angebot\n-- \nfirma.example", attachments: [] as never[] };
    await h.change((d) => void saveDraft(d, { ...input, id: mail().id, html: '<p>Saldo +100 laut <a href="https://intern.example/angebot">Angebot</a></p>' + sig }));
    await abarbeiten(h);
    // Exchange: Host klein, Schrägstrich, Kodierung und &amp; anders
    g().body = { contentType: "html", content: String(g().body.content).replace("https://Firma.Example", "https://firma.example/").replace("https://intern.example/angebot", "https://intern.example/%61ngebot") };
    g().changeKey = "exchange-umgeschrieben";
    await h.change((d) => void saveDraft(d, { ...input, id: mail().id, html: '<p><b>Saldo +100</b> laut <a href="https://intern.example/angebot">Angebot</a></p>' + sig }));
    await abarbeiten(h);
    expect(mail().sendError ?? null).toBeNull();
    expect(entwuerfe()).toBe(1);
    expect(String(g().body.content)).toContain("<b>");
    // Gegenprobe: jemand ersetzt das Ziel wirklich
    g().body = { contentType: "html", content: String(g().body.content).replace("https://intern.example/angebot", "https://intern.example/andere") };
    g().changeKey = "fremd";
    await h.change((d) => void saveDraft(d, { ...input, id: mail().id, html: '<p><i>Saldo +100</i> laut <a href="https://intern.example/angebot">Angebot</a></p>' + sig }));
    await abarbeiten(h);
    expect(String(g().body.content)).toContain("/andere");
    void fett;
  });
});
