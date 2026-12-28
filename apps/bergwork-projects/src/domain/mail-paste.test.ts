// Einfügen aus Outlook/Word (#158, Rückmeldung 24.11.2026: Links und Bilder kamen per Strg+C/Strg+V nicht mit). Beispiel-HTML
// selbst gebaut nach dem Muster von Outlook klassisch/Word (Windows-Zwischenablage, CF_HTML) und neuem Outlook.

import { describe, expect, it } from "vitest";
import { fragmentOf, imageSources, resolveLocalImages, rtfImages } from "./mail-paste";
import { sanitizeMailHtml } from "./mail-html";

const PNG_B64 = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const PNG_HEX = Array.from(atob(PNG_B64), (c) => c.charCodeAt(0).toString(16).padStart(2, "0")).join("");
const PNG_URL = `data:image/png;base64,${PNG_B64}`;

/** Outlook klassisch / Word: Klassen, mso-CSS, VML-Ersatz, Bild als lokale Datei */
const WORD_HTML = `<html xmlns:v="urn:schemas-microsoft-com:vml"><head><style><!-- p.MsoNormal{margin:0cm} --></style></head><body lang=DE><!--StartFragment--><p class=MsoNormal><b><span style='font-size:10.0pt;color:#1F3864'>Max Beispiel</span></b></p><p class=MsoNormal><a href="mailto:info@beispiel.example">info@beispiel.example</a></p><p class=MsoNormal><a href="https://beispiel.example/">beispiel.example</a></p><p class=MsoNormal><!--[if gte vml 1]><v:shape><v:imagedata src="file:///C:/Users/X/AppData/Local/Temp/msohtmlclip1/01/clip_image001.png"/></v:shape><![endif]--><![if !vml]><img width=240 height=80 src="file:///C:/Users/X/AppData/Local/Temp/msohtmlclip1/01/clip_image002.png" alt="Logo"><![endif]></p><!--EndFragment--></body></html>`;

/** RTF derselben Zwischenablage: Bild als PNG (\shppict) und WMF-Ersatz (\nonshppict) */
const WORD_RTF = `{\\rtf1\\ansi{\\pard Max Beispiel\\par}{\\*\\shppict{\\pict{\\*\\picprop\\shplid1025{\\sp{\\sn shapeType}{\\sv 75}}}\\picscalex100\\picw26\\pich26\\pngblip\\bliptag-1{\\*\\blipuid 0123456789abcdef}${PNG_HEX.replace(/(.{64})/g, "$1\n")}}}{\\nonshppict{\\pict\\wmetafile8\\picw26\\pich26 010009000003}}}`;

describe("Einfügen aus Outlook/Word", () => {
  it("Outlook klassisch: lokale Bilddatei kommt aus dem RTF-Teil, VML-Ersatz zählt nicht, Links bleiben", () => {
    const frag = fragmentOf(WORD_HTML);
    expect(imageSources(frag).map((s) => s.kind)).toEqual(["local"]);
    expect(rtfImages(WORD_RTF)).toEqual([PNG_URL]);
    const { html, dropped } = resolveLocalImages(frag, WORD_RTF);
    expect(dropped).toBe(0);
    const clean = sanitizeMailHtml(html, { allowRemote: true }).html;
    expect(clean).toContain(`src="${PNG_URL}"`);
    expect(clean).toContain('href="mailto:info@beispiel.example"');
    expect(clean).toContain('href="https://beispiel.example/"');
    expect(clean).toContain("<b>");
    expect(clean).toContain("color:#1F3864");
    expect(clean).not.toContain("file:");
    expect(clean).not.toContain("v:imagedata");
  });

  it("ohne RTF (z. B. nur HTML in der Zwischenablage): lokales Bild fällt weg statt leerem Rahmen", () => {
    const { html, dropped } = resolveLocalImages(fragmentOf(WORD_HTML), "");
    expect(dropped).toBe(1);
    expect(html).not.toMatch(/<img/i);
  });

  it("neues Outlook/Outlook im Web: data:- und https-Bilder bleiben unangetastet", () => {
    const owa = `<div>Flo</div><div><img src="${PNG_URL}" width="250"></div><div><img src="https://beispiel.example/logo.png"></div>`;
    expect(resolveLocalImages(owa, "")).toEqual({ html: owa, dropped: 0 });
  });

  it("RTF mit nur EMF/WMF: kein Bild (Browser zeigt es nicht)", () => {
    expect(rtfImages(`{\\rtf1{\\pict\\emfblip\\picw10 0102030405060708090a}}`)).toEqual([null]);
  });
});
