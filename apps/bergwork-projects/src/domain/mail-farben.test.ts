// Mails im Dunkelmodus (Rückmeldung 27.11.2026: fast alle Mails sind im dunklen Design weiß hinterlegt): Farben der
// Mail werden angepasst – helle Gründe dunkel, Schrift mit mindestens AA gegen ihren tatsächlichen Grund, Links in
// Stahlblau, Bilder unverändert. Hell bleibt alles, wie es ist.

import { describe, expect, it } from "vitest";
import { contrast, farbAnpassung, grundSchrift, luminance, parseColor, type RGB } from "./mail-farben";
import { mailDocument, sanitizeMailHtml } from "./mail-html";

const DUNKEL = { bg: "rgb(37, 36, 34)", fg: "rgb(242, 241, 237)", link: "rgb(140, 180, 245)" };
const f = farbAnpassung(DUNKEL);
const rgb = (c: string) => parseColor(c)!;

/** alle Paare (Schrift, Grund) aus dem bereinigten HTML: style/color/bgcolor je Element, Grund von außen geerbt */
function pairs(html: string): { text: RGB; bg: RGB }[] {
  const out: { text: RGB; bg: RGB }[] = [];
  const stack: RGB[] = [rgb(DUNKEL.bg)];
  for (const m of html.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>/gi)) {
    if (m[1]) {
      stack.pop();
      continue;
    }
    const attrs = m[3] ?? "";
    const style = /style="([^"]*)"/.exec(attrs)?.[1] ?? "";
    const bg = /background(?:-color)?\s*:\s*(#[0-9a-f]{6})/i.exec(style)?.[1] ?? /bgcolor="(#[0-9a-f]{6})"/i.exec(attrs)?.[1];
    const cur = bg ? rgb(bg) : stack.at(-1)!;
    const text = /(?:^|;)\s*color\s*:\s*(#[0-9a-f]{6})/i.exec(style)?.[1] ?? /\scolor="(#[0-9a-f]{6})"/i.exec(attrs)?.[1];
    if (text) out.push({ text: rgb(text), bg: cur });
    if (!/^(br|img|hr|col|wbr)$/i.test(m[2]!)) stack.push(cur);
  }
  return out;
}

describe("Mail-Farben im Dunkelmodus", () => {
  it("Outlook: schwarze bzw. windowtext-Schrift, dunkelblaue Signatur, weißer Grund – alles lesbar auf dunkel", () => {
    const html = `<html><head><style>p.MsoNormal{margin:0cm;font-size:11.0pt;font-family:"Aptos",sans-serif;color:windowtext}span.EmailStyle17{color:#1F497D}</style></head><body lang="DE" style="background:white"><div class="WordSection1"><p class="MsoNormal" style="color:black">Hallo zusammen,</p><p class="MsoNormal"><span style="color:#1F497D">Mit freundlichen Grüßen<br>Jonas Ruf</span></p><p class="MsoNormal" style="font-size:8pt;color:#7F7F7F">Diese E-Mail kann vertrauliche Informationen enthalten.</p><p><a href="https://statik-ruf.example" style="color:#0563C1">statik-ruf.example</a></p></div></body></html>`;
    const out = sanitizeMailHtml(html, { farben: f }).html;
    for (const p of pairs(out)) expect(contrast(p.text, p.bg)).toBeGreaterThanOrEqual(4.5);
    // weißer Grund wird der Grund der Fläche, keine weiße Fläche
    expect(out).not.toMatch(/background:\s*(white|#fff\b|#ffffff)/i);
    // Klassen im <style> angepasst, keine dunkle Schrift mehr
    expect(out).not.toMatch(/color:\s*(windowtext|#1F497D)/i);
    // Link in Stahlblau
    expect(out).toContain(`color:${f.link(f.base)}`);
    // Schwarz wird die Schrift der Fläche (nicht ein mittleres Grau), die dunkelblaue Signatur hellblau
    expect(out).toContain(`style="color:${grundSchrift(DUNKEL)}">Hallo`);
    const sig = rgb(/color:(#[0-9a-f]{6})">Mit freundlichen/i.exec(out)![1]!);
    expect(sig[2]).toBeGreaterThan(sig[0]);
    expect(luminance(sig)).toBeGreaterThan(0.3);
  });

  it("Gmail: rgb(34,34,34) auf rgb(255,255,255), Zitatlinie bleibt, Zitattext lesbar", () => {
    const html = `<div dir="ltr" style="color:rgb(34,34,34);background-color:rgb(255,255,255)">Passt Ihnen Donnerstag?</div><blockquote class="gmail_quote" style="margin:0px 0px 0px 0.8ex;border-left:1px solid rgb(204,204,204);padding-left:1ex"><span style="color:rgb(80,0,80)">Am Mi. schrieb Alex</span></blockquote>`;
    const out = sanitizeMailHtml(html, { farben: f }).html;
    for (const p of pairs(out)) expect(contrast(p.text, p.bg)).toBeGreaterThanOrEqual(4.5);
    expect(out).toContain("border-left:1px solid rgb(204,204,204)");
  });

  it("Newsletter: hellgraue Tabelle wird dunkel, farbiger Knopf bleibt farbig und lesbar, Bilder unverändert", () => {
    const html = `<table bgcolor="#f4f4f4" width="600"><tr><td style="background-color:#ffffff;color:#333333">Neu: Praxishandbuch</td></tr><tr><td><a href="https://x.example" style="background:#0070C0;color:#ffffff;padding:8px">Jetzt bestellen</a></td></tr><tr><td style="background-color:#FFF2CC;color:#7F6000">Hinweis gelb</td></tr></table><img src="data:image/png;base64,iVBORw0KGgo=" width="40">`;
    const out = sanitizeMailHtml(html, { farben: f }).html;
    for (const p of pairs(out)) expect(contrast(p.text, p.bg)).toBeGreaterThanOrEqual(4.5);
    expect(out).not.toMatch(/bgcolor="#f4f4f4"/i);
    // der blaue Knopf bleibt blau (dunkel genug), der gelbe Kasten bleibt gelblich (Farbton erhalten)
    const knopf = /background:(#[0-9a-f]{6})/i.exec(out)?.[1];
    expect(knopf).toBeTruthy();
    const [r, g, b] = rgb(knopf!);
    expect(b).toBeGreaterThan(r);
    // Knopf mit eigenem Grund: weiße Schrift bleibt (hält AA), kein Stahlblau
    expect(out).toMatch(/background:#0070c0;color:#ffffff/i);
    const gelb = /background-color:(#[0-9a-f]{6});color:#[0-9a-f]{6}">Hinweis/i.exec(out)?.[1];
    expect(gelb).not.toBe(f.base);
    const [gr, gg, gb] = rgb(gelb!);
    expect(gr - gb).toBeGreaterThan(20);
    expect(gg - gb).toBeGreaterThan(20);
    // fast neutrale Kästen (#ffffff, #f4f4f4) werden der Grund der Fläche
    expect(out).toContain(`bgcolor="${f.base}"`);
    expect(out).toContain('src="data:image/png;base64,iVBORw0KGgo="');
  });

  it("Hellmodus (ohne farben): Mail unverändert wie bisher, weißes Dokument", () => {
    const html = `<p style="color:black;background:white">Text</p>`;
    expect(sanitizeMailHtml(html).html).toBe('<p style="color:black;background:white">Text</p>');
    expect(mailDocument(sanitizeMailHtml(html))).toContain("background:#fff");
  });

  it("Dunkelmodus: Dokument mit Grund und Schrift der Fläche, kein weißes Blatt", () => {
    const doc = mailDocument(sanitizeMailHtml("<p>Hallo</p>", { farben: f }), { farben: DUNKEL });
    expect(doc).not.toContain("background:#fff");
    expect(doc).toContain(`background:${DUNKEL.bg}`);
    expect(doc).toContain("color-scheme:dark");
  });

  it("unbekannte Farbwerte bleiben, wie sie sind (nichts geraten)", () => {
    expect(sanitizeMailHtml(`<p style="color:currentColor;background:inherit">x</p>`, { farben: f }).html).toBe('<p style="color:currentColor;background:inherit">x</p>');
  });
});
