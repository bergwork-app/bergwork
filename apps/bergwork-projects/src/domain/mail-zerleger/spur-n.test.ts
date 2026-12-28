// Gleichwertigkeit zum einfachen Zitat-Splitter aus Spur N (domain/mail-compose.ts auf feat/projects-signatur-bilder:
// quoteStart, splitQuotedHtml, splitQuotedText, quotedFrom). Alle Fälle aus deren mail-compose.test.ts, hier gegen
// splitQuoted bzw. den Kopf der eingebetteten Nachricht – der spätere Wechsel ist dann eine Zeile.

import { describe, expect, it } from "vitest";
import { splitQuoted, zerlege } from "./index";

const OUTLOOK = '<html><head><style>p.MsoNormal{margin:0}</style></head><body><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>Von:</b> Clara Lenz &lt;clara@example.com&gt;<br><b>Gesendet:</b> Montag, 23. November 2026 09:02<br></div><p>Genau, Deckel KD 1003.</p><img src="cid:image001.png@01DA"></body></html>';
/** spliceOwn(OUTLOOK, own) aus Spur N: eigener Teil vor dem Verlauf */
const splice = (own: string) => OUTLOOK.replace("<body>", `<body>${own}`);
const text = (html: string) => zerlege({ html }).eigen.text;

describe("Spur-N-Fälle", () => {
  it("Antwort mit Verlauf: eigener Teil und Verlauf getrennt; reine Weiterleitung ohne eigenen Text bleibt ganz", () => {
    const reply = splitQuoted({ html: splice("<p>Passt.</p>") });
    expect(text(reply.own)).toBe("Passt.");
    expect(reply.quoted).toContain("divRplyFwdMsg");
    expect(splitQuoted({ html: OUTLOOK }).quoted).toBe("");
    const desktop = splitQuoted({ html: '<body><p>Ok</p><div style="border:none;border-top:solid #E1E1E1 1.0pt"><p><b>From:</b> A</p></div><p>alt</p></body>' });
    expect(text(desktop.own)).toBe("Ok");
    expect(splitQuoted({ html: '<body><p>Hi</p><div class="gmail_quote">Am … schrieb B:</div></body>' }).quoted).toContain("gmail_quote");
  });

  it("eigener Teil liegt vor appendonsend, Verlauf mit cid-Bildern bleibt im Zitat", () => {
    const r = splitQuoted({ html: splice("<div>Danke!</div>") });
    expect(r.own).toBe("<div>Danke!</div>");
    expect(r.quoted.startsWith('<div id="appendonsend">')).toBe(true);
    expect(r.quoted).toContain('src="cid:image001.png@01DA"');
  });

  it("Absender der weitergeleiteten Nachricht aus dem Kopf (quotedFrom)", () => {
    const z = zerlege({ html: splice("<p>FYI</p>") });
    expect(z.eingebettet?.kopf.from).toEqual({ name: "Clara Lenz", email: "clara@example.com" });
    expect(z.eingebettet?.kopf.date?.text).toBe("Montag, 23. November 2026 09:02");
    const t = zerlege({ text: "Hallo\n\n\nVon: Max Muster <max@example.com>\nGesendet: heute\nBetreff: x\n\nalt" });
    expect(t.eingebettet?.kopf.from?.name).toBe("Max Muster");
    expect(t.eingebettet?.kopf.date).toEqual({ text: "heute", genau: "unbekannt", zone: false });
  });

  it("Klartext: „Von:“ nach einer Leerzeile", () => {
    expect(splitQuoted({ text: "Hallo\n\n\nVon: A <a@x>\nBetreff: B\n\n> alt" })).toEqual({ own: "Hallo", quoted: "Von: A <a@x>\nBetreff: B\n\n> alt" });
    expect(splitQuoted({ text: "Nur Text ohne Verlauf" })).toEqual({ own: "Nur Text ohne Verlauf", quoted: "" });
  });

  it("weitere Marken aus quoteStart: blockquote type=cite, mail-editor-reference-message-container, x_divRplyFwdMsg", () => {
    expect(splitQuoted({ html: '<body><div>Ja.</div><blockquote type="cite"><div>alt</div></blockquote></body>' }).quoted).toContain("blockquote");
    expect(splitQuoted({ html: '<body><div>Ja.</div><div id="mail-editor-reference-message-container"><div><b>Von:</b> A<br><b>Datum:</b> x</div>alt</div></body>' }).own).toBe("<div>Ja.</div>");
    expect(splitQuoted({ html: '<body><p>Ja.</p><div id="x_divRplyFwdMsg"><b>From:</b> A</div><p>alt</p></body>' }).own).toBe("<p>Ja.</p>");
  });
});
