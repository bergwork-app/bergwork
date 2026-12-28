// Unverrückbare Eigenschaften (zerleger-brief.md): nie Verlust, nie werfen, nie hängen (linear), HTML-Teile sind
// Stücke der Quelle. Zufällige und bösartige Eingaben; 5-MB-Mails.

import { describe, expect, it } from "vitest";
import { parseHtml } from "./html";
import { splitQuoted, zerlege } from "./index";
import { htmlStuecke, nieVerlust } from "./pruef/pruefen";
import { schnellster, starte, tempoIt } from "../../testing/tempo";

/** kleiner, fester Zufall (mulberry32) */
function zufall(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const STUECKE = [
  "<div>", "</div>", "<p>", "</p>", "<br>", "<br/>", "<blockquote type=\"cite\">", "</blockquote>", "<blockquote>", '<div class="gmail_quote">', '<div class="gmail_attr">',
  '<div id="divRplyFwdMsg">', '<div id="appendonsend">', "<hr>", '<div style="border:none;border-top:solid #E1E1E1 1.0pt">', '<div class="moz-cite-prefix">', '<div name="quote">',
  '<div class="yahoo_quoted">', '<div id="Signature">', '<div class="gmail_signature">', "<style>p{x:1}</style>", "<script>alert(1)</script>", "<!-- c -->", "<!--", "-->", "<![if !mso]>",
  "<pre>", "</pre>", "<table><tr><td>", "</td><td>", "</td></tr></table>", "&nbsp;", "&amp;", "&lt;", "&gt;", "&#x1F600;", "&#0;", "&bogus;", "&", "<", ">", '"', "'", "<a href=\"x",
  "<a title='a>b'>", "</a>", "<b>", "</b>", "<span>", "</span>", "<o:p>", "</o:p>", "<head>", "</head>", "<body>", "</body>", "<svg><text>x</text>", "</svg>", "<textarea>",
  "Von: Max Muster <max@example.com>", "Gesendet: Montag, 23. November 2026 10:02", "An: Eva <eva@example.org>", "Betreff: AW: Test", "From: A", "Sent: Monday", "Subject: x",
  "-----Original Message-----", "---------- Forwarded message ---------", "Am 23.11.2026 um 10:02 schrieb Max <max@example.com>:", "On Mon, Nov 23, 2026 at 10:02 AM Max <m@x.de> wrote:",
  "> zitiert", ">> tief", "-- ", "Mit freundlichen Grüßen", "Tel. +49 89 1234567", "www.example.com", "Muster GmbH", "Von meinem iPhone gesendet", "Hallo", "Text", "ä", "\u200b", "\t", " ",
  "\n", "\r\n", "\n\n", "Diese E-Mail enthält vertrauliche Informationen. Wenn Sie nicht der richtige Adressat sind, informieren Sie bitte sofort den Absender und vernichten Sie diese Mail.",
];

function zufallsEingabe(r: () => number, n: number): string {
  let s = "";
  for (let i = 0; i < n; i++) s += STUECKE[Math.floor(r() * STUECKE.length)]!;
  return s;
}

function pruefe(e: { html?: string; text?: string }) {
  const z = zerlege(e);
  const v = nieVerlust(e, z);
  expect(v, JSON.stringify(e).slice(0, 400)).toEqual({ fehlt: "", zuviel: "" });
  if (e.html) for (const h of htmlStuecke(z)) expect(e.html.includes(h)).toBe(true);
  expect(() => splitQuoted(e)).not.toThrow();
  return z;
}

describe("Eigenschaften", () => {
  it("zufälliges HTML und zufälliger Text: nie werfen, nie Verlust", () => {
    const r = zufall(42);
    for (let i = 0; i < 1500; i++) {
      const s = zufallsEingabe(r, 1 + Math.floor(r() * 60));
      pruefe({ html: s });
      pruefe({ text: s });
    }
  });

  tempoIt("bösartige Eingaben bleiben linear", (t) => {
    const faelle: [string, string][] = [
      ["offene Tags", "<a ".repeat(200_000)],
      ["offene Attribute", '<div class="'.repeat(100_000)],
      ["tiefe Verschachtelung", "<div>".repeat(100_000) + "x"],
      ["tiefe Inline-Verschachtelung", "<span>".repeat(100_000) + "x"],
      ["Rohtext ohne Ende", "<script>".repeat(50_000) + "</a>".repeat(50_000)],
      ["tiefe Zitate", "<blockquote type=\"cite\">".repeat(3000) + "x"],
      ["Entitäten", "&".repeat(500_000) + "&amp".repeat(100_000)],
      ["Kommentare", "<!--".repeat(100_000)],
      ["Kleiner-Zeichen", "<".repeat(500_000)],
      ["Kopfzeilen", "Von: Max Muster <max@example.com>\nGesendet: Montag, 23. November 2026 10:02\n".repeat(20_000)],
      ["Zitatköpfe", "On Mon, Nov 23, 2026 at 10:02 AM Max <m@x.de> wrote:\n> a\n".repeat(20_000)],
      ["Zitatzeichen", ">".repeat(200_000) + "\n" + "> ".repeat(100_000)],
      ["lange Zeile", "x".repeat(2_000_000)],
      ["Leerzeichen", " ".repeat(1_000_000) + "x:" + " ".repeat(100_000)],
      ["Signaturtrenner", "-- \nx\n".repeat(50_000)],
    ];
    for (const [name, s] of faelle) {
      for (const e of [{ html: s }, { text: s }]) {
        t.unter(`${name} (${e.html ? "html" : "text"})`, schnellster(() => pruefe(e), 1), 3000);
      }
    }
  });

  tempoIt("5-MB-Mail (HTML mit Bildern und tiefer Kette) in vertretbarer Zeit", (t) => {
    const bild = `<img src="data:image/png;base64,${"A".repeat(1_000_000)}">`;
    let html = "<div>Neu</div>";
    for (let i = 0; i < 20; i++) html += `<div class="gmail_quote"><div class="gmail_attr">Am Mo., 23. Nov. 2026 um 10:${String(i).padStart(2, "0")} Uhr schrieb P${i} &lt;p${i}@example.com&gt;:<br></div><blockquote class="gmail_quote"><div>Text ${i}</div>${i % 5 === 0 ? bild : ""}`;
    html += "</blockquote></div>".repeat(20);
    html += "<p>Zeile mit Inhalt</p>".repeat(40_000);
    expect(html.length).toBeGreaterThan(4_000_000);
    const ende = starte();
    const z = zerlege({ html });
    t.unter("zerlege 5 MB", ende(), 2000);
    expect(z.diag.tiefe).toBeGreaterThanOrEqual(1);
    expect(nieVerlust({ html }, z)).toEqual({ fehlt: "", zuviel: "" });
  });

  it("Zierzeichen nach dem Zitat gehen nicht verloren (Korpusfund ubuntu-de 2014-10)", () => {
    const text = "\nZitat von Max Muster <max@example.com>:\n\n> Bitte ignorieren, nur ein Test.\n\n...\n\n";
    const z = pruefe({ text });
    expect(z.eingebettet?.stil).toBe("gt-zitat");
    expect(z.signatur?.text).toBe("...");
  });

  it("Zeichen, die kleingeschrieben länger werden, verschieben keine Tag-Grenzen", () => {
    // „İ“.toLowerCase() hat zwei Zeichen; eine Suche im kleingeschriebenen Text träfe danach die falsche Stelle
    const html = `${"İ".repeat(20)}<STYLE>x</Style>Sichtbar<b>!</b><HEAD>k</HEAD><p>Ende</p>`;
    expect(parseHtml(html).text.trimEnd()).toBe(`${"İ".repeat(20)}Sichtbar!\nEnde`);
    expect(nieVerlust({ html }, pruefe({ html }))).toEqual({ fehlt: "", zuviel: "" });
  });

  it("leere und seltsame Eingaben", () => {
    for (const e of [{}, { text: "" }, { html: "" }, { html: "<html></html>" }, { text: "\n\n\n" }, { html: "<<<>>>" }, { text: ">" }, { text: "> " }, { text: "-- " }, { text: "Von:" }]) {
      const z = pruefe(e);
      expect(["struktur", "muster", "keine"]).toContain(z.basis);
    }
    expect(zerlege(null as never).basis).toBe("keine");
    expect(zerlege({ text: 5 as never }).basis).toBe("keine");
  });
});
