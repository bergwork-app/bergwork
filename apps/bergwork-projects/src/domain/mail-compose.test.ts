// Verlauf erkennen und eigenen Teil vor den Outlook-Verlauf setzen (#169, #177, #187).

import { describe, expect, it } from "vitest";
import { htmlToText, quotedFrom, spliceOwn, splitQuotedHtml, splitQuotedText, textToHtml, resolveHtmlText } from "./mail-compose";

const OUTLOOK = '<html><head><style>p.MsoNormal{margin:0}</style></head><body><div id="appendonsend"></div><hr><div id="divRplyFwdMsg"><b>Von:</b> Clara Lenz &lt;clara@example.com&gt;<br><b>Gesendet:</b> Montag, 23. November 2026 09:02<br></div><p>Genau, Deckel KD 1003.</p><img src="cid:image001.png@01DA"></body></html>';

describe("mail-compose", () => {
  it("Klartext ↔ HTML: Zeilen und Leerzeilen bleiben", () => {
    const html = textToHtml("\n\nViele Grüße\nAlex <Weber>");
    expect(html).toBe("<div><br></div><div><br></div><div>Viele Grüße</div><div>Alex &lt;Weber&gt;</div>");
    expect(htmlToText(html)).toBe("Viele Grüße\nAlex <Weber>");
  });

  it("eigener Teil kommt vor Outlooks Verlauf, beim zweiten Speichern ersetzt statt doppelt", () => {
    const once = spliceOwn(OUTLOOK, "<div>Danke!</div>");
    expect(once.indexOf("Danke!")).toBeLessThan(once.indexOf("appendonsend"));
    expect(once).toContain('src="cid:image001.png@01DA"');
    expect(once).toContain("p.MsoNormal");
    const twice = spliceOwn(once, "<div>Neu</div>");
    expect(twice).not.toContain("Danke!");
    expect(twice.match(/divRplyFwdMsg/g)).toHaveLength(1);
  });

  it("Antwort mit Verlauf: eigener Teil und Verlauf getrennt; reine Weiterleitung ohne eigenen Text bleibt ganz", () => {
    const reply = splitQuotedHtml(spliceOwn(OUTLOOK, "<p>Passt.</p>"));
    expect(htmlToText(reply.own)).toBe("Passt.");
    expect(reply.quoted).toContain("divRplyFwdMsg");
    expect(splitQuotedHtml(OUTLOOK).quoted).toBe("");
    // Outlook Desktop ohne Marke: Trennlinie mit „From:“
    const desktop = splitQuotedHtml('<body><p>Ok</p><div style="border:none;border-top:solid #E1E1E1 1.0pt"><p><b>From:</b> A</p></div><p>alt</p></body>');
    expect(htmlToText(desktop.own)).toBe("Ok");
    expect(splitQuotedHtml('<body><p>Hi</p><div class="gmail_quote">Am … schrieb B:</div></body>').quoted).toContain("gmail_quote");
  });

  it("Absender der weitergeleiteten Nachricht aus dem Kopf", () => {
    expect(quotedFrom(splitQuotedHtml(spliceOwn(OUTLOOK, "<p>FYI</p>")).quoted)).toEqual({ name: "Clara Lenz", date: "Montag, 23. November 2026 09:02" });
    expect(quotedFrom("Von: Max Muster <max@example.com>\nGesendet: heute")?.name).toBe("Max Muster");
    expect(splitQuotedText("Hallo\n\n\nVon: A <a@x>\nBetreff: B\n\n> alt")).toEqual({ own: "Hallo", quoted: "Von: A <a@x>\nBetreff: B\n\n> alt" });
  });

  it("Platzhalter nur im Text, Werte maskiert", () => {
    expect(resolveHtmlText('<a href="f{x}">f{p.name}</a>', (t) => t.replace("f{p.name}", "A & B <C>"))).toBe('<a href="f{x}">A &amp; B &lt;C&gt;</a>');
  });
});
