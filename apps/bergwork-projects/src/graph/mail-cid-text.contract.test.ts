// #279/#294 (30.11.2026, Foto aus dem Büro): „[cid:image002.png@…]“ statt der Bilder. Der Abgleich holt Mails als Text;
// Exchange schreibt dabei jedes eingebettete Bild als „[cid:…]“ (der Mock wie Exchange). Bereinigt wird einmal beim
// Einlesen (domain/mail-text.ts) – danach zeigt keine Anzeige den Platzhalter: Liste, Karte, Verlauf, Suche,
// Schnittstelle, geteilte Kopie, als Anlage weitergeleitete Mail, gespeicherte .eml/.msg, alter gespeicherter Zustand.
// Die Bilder selbst kommen mit der HTML-Fassung – auch für Zwischenmails, die nur als Zitat bekannt sind.

import { describe, expect, it } from "vitest";
import { harness } from "./testing";
import { loadMailView } from "./mail-view";
import { parseMime } from "./mime";
import { indexEntry } from "./mailshare";
import { sanitizeMailHtml } from "../domain/mail-html";
import { hatCidText, mailText, mailTextMigrieren } from "../domain/mail-text";
import { quote } from "../domain/mail-actions";
import { mailView } from "../domain/api-views";
import { searchAll } from "../domain/search";
import { zerlegeEml, zerlegeMail, kette } from "../domain/mail-zerleger";
import { emlData } from "../features/preview/parse/mailfile";
import { gleicheEingebettete, verlaufVon, zerlegtHtml } from "../features/mail/verlauf/zerlegt";
import { sichtbareEintraege } from "../features/mail/verlauf/logic";
import type { State } from "../domain/types";

const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const CID = "image002.png@01DC0000.12345678";
const CID_FEHLT = "image003.png@01DC0000.12345678";
const JANA = "jana.hoffmann@kerbler-vermessung.example";
const EXTERN = "pia.lenz@extern.example";

/** Antwort aus Outlook, die eine nie empfangene Weiterleitung mit eingebettetem Bild zitiert (Outlook-Kopf auf Deutsch) */
const HTML = `<html><body>
<p>Hallo Pia,</p><p>danke, ist angekommen.</p><p>Jana</p>
<div id="divRplyFwdMsg"><hr>
<p><b>Von:</b> Pia Lenz &lt;${EXTERN}&gt;<br><b>Gesendet:</b> Montag, 23. November 2026 16:37<br><b>An:</b> Jana Hoffmann &lt;${JANA}&gt;<br><b>Betreff:</b> WG: Unterlagen zum Antrag</p></div>
<p>Hallo Jana,</p><p>im Nachgang noch die geforderten Unterlagen:</p>
<p><img src="cid:${CID}" width="200"></p>
<p>Grüße – Pia</p>
<p><img src="cid:${CID_FEHLT}"></p>
</body></html>`;

/** Mail nur aus einem Bild (der Abgleich hat dazu nur den Platzhalter) */
const NUR_BILD = `<html><body><img src="cid:foto@x" width="320" height="200"></body></html>`;

/** Textteil einer gespeicherten Outlook-Mail (.eml) mit Platzhaltern */
const EML = [
  `From: Pia Lenz <${EXTERN}>`,
  `To: Jana Hoffmann <${JANA}>`,
  "Subject: Unterlagen",
  "Date: Mon, 23 Nov 2026 16:37:00 +0100",
  "MIME-Version: 1.0",
  'Content-Type: text/plain; charset="utf-8"',
  "",
  "Hallo Jana,",
  "",
  `[cid:${CID}]`,
  "",
  `Grüße – Pia [cid:${CID_FEHLT}]`,
  "",
].join("\r\n");

const ownBox = (s: State) => s.mailboxes.find((b) => b.kind === "personal" && b.ownerId === s.me)!.id;
const sauber = (x: unknown) => expect(JSON.stringify(x)).not.toContain("[cid:");

async function setup() {
  const h = await harness();
  const me = h.sync.status().account!.email;
  const msg = h.mock.receive(me, { subject: "AW: WG: Unterlagen zum Antrag", from: JANA, to: [me] });
  msg.from = { emailAddress: { address: JANA, name: "Jana Hoffmann" } };
  msg.body = { contentType: "html", content: HTML };
  msg.hasAttachments = false;
  msg._attachments.push({ id: "AAMkAD-att-cid", name: "image002.png", contentType: "image/png", size: 68, isInline: true, contentId: CID, _content: PNG });
  const bild = h.mock.receive(me, { subject: "Nur ein Bild", from: EXTERN, to: [me] });
  bild.body = { contentType: "html", content: NUR_BILD };
  bild._attachments.push({ id: "AAMkAD-att-foto", name: "foto.png", contentType: "image/png", size: 68, isInline: true, contentId: "foto@x", _content: PNG });
  await h.pull();
  // der Mock liefert den Text wie Exchange – mit Platzhaltern (sonst prüfte dieser Test nichts)
  const roh = await h.sync.transport.request<{ body: { content: string } }>({ method: "GET", path: `/me/messages/${msg.id}?$select=body` });
  expect(roh.body.body.content).toContain(`[cid:${CID}]`);
  const s = h.store.getState();
  const mail = s.mails.find((m) => m.graph?.id === msg.id)!;
  const nurBild = s.mails.find((m) => m.graph?.id === bild.id)!;
  return { h, s, msg, mail, nurBild };
}

describe("eingebettete Bilder: kein „[cid:…]“ in der App (#279/#294)", () => {
  it("Einlesen aus Microsoft 365: Zustand, Liste, Karte, Verlauf, Suche, Schnittstelle, geteilte Kopie und Zitat ohne Platzhalter", async () => {
    const { h, s, mail, nurBild } = await setup();
    // Zustand: Text aller Mails (Liste, Lesebereich, Karten, Verfasser-Zitat lesen nur ihn)
    sauber(s.mails);
    expect(mail.body).toContain("geforderten Unterlagen");
    // Mail nur aus Bildern: ohne Text – der Lesebereich zeigt die Platzhalter-Zeilen statt einer leeren Fläche
    expect(nurBild.body.trim()).toBe("");
    // Verlauf: Karten, Zwischenmail, Schnipsel aus der Zerlegung
    const { eintraege } = verlaufVon(s, mail.conversationId, [ownBox(s)]);
    sauber(sichtbareEintraege(eintraege).map((e) => (e.art === "nachricht" ? e.z : e.art === "zwischen" ? e.e : e)));
    sauber(kette(zerlegeMail(mail)));
    // Suche und Schnittstelle (Vorschau und voller Text)
    sauber(searchAll(s, "Unterlagen"));
    sauber([mailView(s, mail), mailView(s, mail, true), mailView(s, nurBild)]);
    // geteilte Kopie: Vorschau im Index
    sauber(indexEntry(s, mail, "a.eml"));
    // Antworten/Weiterleiten im Klartext
    sauber(quote(mail));
    // alle Anfragen entsprechen der Graph-Beschreibung (stand so in #279, Wache 18:35)
    expect(h.mock.violations).toEqual([]);
  });

  it("Zwischenmail: Bilder aus dem HTML der zitierenden Nachricht, fehlende fallen weg", async () => {
    const { h, s, msg, mail } = await setup();
    const { eintraege } = verlaufVon(s, mail.conversationId, [ownBox(s)]);
    const zw = eintraege.find((e) => e.art === "zwischen");
    expect(zw?.art, "Zwischenmail aus dem Zitat").toBe("zwischen");
    const view = await loadMailView(h.sync.transport, "me", msg.id);
    const teil = gleicheEingebettete(zw!.art === "zwischen" ? zw!.e : (null as never), zerlegtHtml(mail, view.content));
    expect(teil, "dieselbe Nachricht im HTML gefunden").toBeTruthy();
    const html = `${teil!.inhalt.eigen.html ?? ""}${teil!.inhalt.signatur?.html ?? ""}`;
    const r = sanitizeMailHtml(html, { inline: new Map(Object.entries(view.inline)) });
    expect(r.html).toContain(`src="data:image/png;base64,${PNG}"`);
    expect(r.missing).toEqual([CID_FEHLT.toLowerCase()]);
    expect(r.html).not.toContain("[cid:");
  });

  it("gespeicherte Mails und Anlagen: .eml der geteilten Kopie, als Anlage weitergeleitet, Dateivorschau", async () => {
    sauber(parseMime(EML).body);
    expect(parseMime(EML).body).toContain("Grüße – Pia");
    const anlage = zerlegeEml(EML);
    expect(anlage).toBeTruthy();
    sauber(anlage);
    const datei = await emlData(new TextEncoder().encode(EML));
    sauber(datei.text);
    expect(datei.text).toContain("Hallo Jana");
  });

  it("alter gespeicherter Zustand: Mail einmal bereinigt, sonst unberührt (Laden: platform/persist.test.ts)", () => {
    const alt = { body: `Hallo,\n\n[cid:${CID}]\n\nGrüße [cid:${CID_FEHLT}]` };
    mailTextMigrieren(alt);
    expect(alt.body).toBe("Hallo,\n\n\nGrüße");
    const sauberer = { body: "ohne Platzhalter" };
    mailTextMigrieren(sauberer);
    expect(sauberer.body).toBe("ohne Platzhalter");
  });

  it("mailText: nur Platzhalter-Zeilen fallen weg, Text bleibt; HTML mit „[cid:…]“ im Text zeigt das Bild", () => {
    expect(mailText("a\n[cid:x@y]\nb [cid:x@y] c")).toBe("a\nb  c");
    expect(mailText("ohne")).toBe("ohne");
    expect(hatCidText("[cid:x@y]")).toBe(true);
    expect(hatCidText("[cid:]")).toBe(false);
    const inline = new Map([[CID.toLowerCase(), `data:image/png;base64,${PNG}`]]);
    const r = sanitizeMailHtml(`<p>[cid:${CID}]</p><p>[cid:${CID_FEHLT}]</p><a title="[cid:x@y]" href="https://a.example/">L</a>`, { inline });
    expect(r.html).toContain(`<img src="data:image/png;base64,${PNG}"`);
    expect(r.html).not.toMatch(/\[cid:image/);
    expect(r.html).toContain('title="[cid:x@y]"');
  });
});
