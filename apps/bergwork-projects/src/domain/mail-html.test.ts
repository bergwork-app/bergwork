// Mail-Vorschau: HTML-Bereinigung (Positivliste), eingebettete und externe Bilder, Teams-Link.

import { describe, expect, it } from "vitest";
import { ONENOTE_ALL } from "../testing/onenote-links";
import { cidKey, cidRefs, mailDocument, sanitizeMailHtml, teamsJoinUrl } from "./mail-html";

const clean = (html: string, opts = {}) => sanitizeMailHtml(html, opts).html;

describe("sanitizeMailHtml", () => {
  it("entfernt Skripte, Ereignis-Attribute, Formulare und fremde Einbettungen samt Inhalt", () => {
    const out = clean(`<p onclick="x()">Hallo<script>alert(1)</script></p><iframe src="https://evil"></iframe><object data="x">o</object><form action="https://x"><input value="a"><button>Senden</button></form><svg><script>1</script></svg>`);
    expect(out).toBe("<p>Hallo</p>");
  });

  it("lässt nur sichere Links zu und öffnet sie außerhalb", () => {
    expect(clean(`<a href="javascript:alert(1)">a</a>`)).toBe(`<a target="_blank" rel="noopener noreferrer">a</a>`);
    expect(clean(`<a href="jav&#x61;script:alert(1)">a</a>`)).not.toContain("script");
    expect(clean(`<a href=" java\tscript:alert(1)">a</a>`)).not.toContain("script");
    expect(clean(`<a href="https://bergwork.app/?a=1&amp;b=2" onmouseover="x">b</a>`)).toBe(`<a href="https://bergwork.app/?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">b</a>`);
    expect(clean(`<a href="mailto:info@example.org">m</a>`)).toContain(`href="mailto:info@example.org"`);
    // OneNote-App (#282): Ziel bleibt, sonst stand nur der Linktext da
    expect(clean(`<a href="onenote:https://x.sharepoint.com/sites/A/N/S.one#P&amp;section-id={1}&amp;end">n</a>`)).toContain(`href="onenote:https://x.sharepoint.com/sites/A/N/S.one#P&amp;section-id={1}&amp;end"`);
    expect(clean(`<a href="ms-onenote:https://x/S.one">n</a>`)).toContain(`href="ms-onenote:https://x/S.one"`);
    expect(clean(`<a href="onenote-x:alert(1)">n</a>`)).not.toContain("href");
  });

  // #297: OneNote-Seitenlinks byte-gleich (vorher wurde ein Leerzeichen zu %20), Office-Schemata wie beim Öffnen
  it.each(ONENOTE_ALL.map((l) => [l.slice(0, 50), l]))("OneNote-Link bleibt genau gleich: %s…", (_, l) => {
    const attr = l.replace(/&/g, "&amp;");
    expect(clean(`<a href="${attr}">Seite</a>`)).toContain(`href="${attr}"`);
  });
  // Rückmeldung 03.12. (Sicherheit): ein fremder Absender startet nie per Klick Word mit fremder Datei oder den
  // OneDrive-Abgleich – Office-, Teams- und OneDrive-Schemata sind in empfangenen Mails kein Link
  it.each(["ms-word:ofe|u|https://fremd.example/x.docm", "ms-excel:ofv|u|https://fremd.example/x.xlsm", "ms-powerpoint:ofe|u|https://fremd.example/x.pptm", "msteams:/l/chat/0/0?users=x@fremd.example", "odopen://sync/?siteId=1&amp;webUrl=https://fremd.example"])("kein Link: %s", (href) => {
    expect(clean(`<a href="${href}">Rechnung</a>`)).not.toContain("href");
  });
  it("file: und javascript: nie, OneNote und https weiter", () => {
    expect(clean(`<a href="onenote:https://x/S.one#P&amp;end">n</a>`)).toContain('href="onenote:');
    expect(clean(`<a href="https://example.org/a">w</a>`)).toContain('href="https://example.org/a"');
    expect(clean(`<a href="file:///C:/x.exe">f</a>`)).not.toContain("href");
    expect(clean(`<a href="java&#10;script:alert(1)">j</a>`)).not.toContain("href");
  });

  it("kaputtes Markup schmuggelt nichts durch (Attribute werden neu geschrieben)", () => {
    const out = clean(`<img src="x" alt='"><script>alert(1)</script>'><p title="a" "onclick=1">t</p><<script>s</script>b`);
    expect(out).not.toMatch(/<script/i);
    // kein echtes Attribut (unlesbares Tag bleibt sichtbarer, maskierter Text)
    expect(out).not.toMatch(/<[a-z]+[^>]*\sonclick=/i);
    expect(clean(`a < b > c`)).toBe("a &lt; b &gt; c");
  });

  it("Outlook-Bedingungskommentare und Kopf fallen weg, Stile bleiben (entschärft)", () => {
    const out = clean(`<html><head><title>T</title><meta http-equiv="refresh" content="0;url=https://x"><style>p{color:red;background:url(https://track.example/p.gif)}@import url(https://x/a.css);</style></head><body><!--[if mso]><p>MSO</p><![endif]--><p class="MsoNormal">Text<o:p></o:p></p></body></html>`);
    expect(out).toContain("<style>p{color:red;background:none}</style>");
    expect(out).not.toContain("MSO</p>");
    expect(out).not.toContain("refresh");
    expect(out).not.toContain("@import");
    expect(out).toContain(`<p class="MsoNormal">Text</p>`);
  });

  it("CSS: expression/behavior/javascript werden unschädlich", () => {
    const out = clean(`<div style="width:expression(alert(1));background:url(javascript:alert(1));-moz-binding:url(x)">x</div>`);
    expect(out).not.toMatch(/expression\(|javascript:|-moz-binding:/i);
  });

  it("eingebettete Bilder: cid wird zur data:-URL, fehlende werden gemeldet", () => {
    const html = `<img src="cid:image001.png@01DA1234.ABCDEF00" width="120"><img src="cid:logo2">`;
    expect(cidRefs(html)).toEqual(["image001.png@01da1234.abcdef00", "logo2"]);
    const r = sanitizeMailHtml(html, { inline: new Map([["image001.png@01da1234.abcdef00", "data:image/png;base64,iVBORw0KGgo="]]) });
    expect(r.html).toContain(`<img src="data:image/png;base64,iVBORw0KGgo=" width="120">`);
    expect(r.missing).toEqual(["logo2"]);
    expect(cidKey("<Image001.PNG@x>")).toBe("image001.png@x");
  });

  it("externe Bilder: standardmäßig blockiert und gezählt, auf Wunsch geladen", () => {
    const html = `<img src="https://news.example/a.png"><td background="http://x/b.jpg">c</td><p style="background-image:url('https://x/c.png')">p</p><img src="data:image/gif;base64,R0lGOD==">`;
    const blocked = sanitizeMailHtml(html);
    expect(blocked.blocked).toBe(3);
    expect(blocked.html).not.toContain("news.example");
    expect(blocked.html).toContain("data:image/gif;base64,R0lGOD==");
    const allowed = sanitizeMailHtml(html, { allowRemote: true });
    expect(allowed.blocked).toBe(0);
    expect(allowed.html).toContain(`src="https://news.example/a.png"`);
    // data:-URLs anderer Typen (HTML, SVG mit Skript) nie
    expect(clean(`<img src="data:text/html;base64,PHNjcmlwdD4=">`)).toBe("<img>");
    expect(clean(`<img src="data:image/svg+xml;base64,PHN2Zz4=">`)).toBe("<img>");
  });

  it("Dokument: strenge CSP, externe Bilder nur mit Erlaubnis", () => {
    const doc = mailDocument(sanitizeMailHtml("<p>x</p>"));
    expect(doc).toContain("script-src 'none'");
    expect(doc).toContain("img-src data:;");
    expect(mailDocument(sanitizeMailHtml("<p>x</p>"), { allowRemote: true })).toContain("img-src data: https:;");
  });
});

describe("teamsJoinUrl", () => {
  it("findet den Besprechungslink in HTML und Text", () => {
    const url = "https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc%40thread.v2/0?context=%7b%22Tid%22%3a%22x%22%7d";
    expect(teamsJoinUrl(undefined, `<a href="${url.replace(/&/g, "&amp;")}">Jetzt an der Besprechung teilnehmen</a>`)).toBe(url);
    expect(teamsJoinUrl("Link: https://teams.live.com/meet/9876 bis gleich")).toBe("https://teams.live.com/meet/9876");
    expect(teamsJoinUrl("keine Besprechung")).toBeUndefined();
  });
});
