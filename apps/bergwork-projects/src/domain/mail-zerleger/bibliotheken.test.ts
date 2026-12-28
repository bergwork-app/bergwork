// Testfälle bekannter Bibliotheken als Wahrheit (pruef/fixtures, Herkunft und Lizenzen in pruef/fixtures/LIZENZEN.md):
// mailgun/talon (Apache-2.0), closeio/quotequail (MIT), github/email_reply_parser (MIT). Gemessen wird die Quote je
// Bibliothek; bewusste Abweichungen (der Zerleger trennt im Zweifel nicht) sind in der Notiz als Klassen benannt.

import { describe, expect, it } from "vitest";
import { parseHtml } from "./html";
import { leseEml } from "./eml";
import { parseAdressen } from "./kopf";
import { kette, zerlege } from "./index";
import type { Zerlegung } from "./types";
import talonText from "./pruef/fixtures/talon-text.json";
import talonHtml from "./pruef/fixtures/talon-html.json";
import quotequail from "./pruef/fixtures/quotequail.json";
import githubErp from "./pruef/fixtures/github-erp.json";
import crisp from "./pruef/fixtures/crisp.json";

interface Fall {
  name: string;
  text?: string;
  html?: string;
  eml?: string;
  eigen?: string;
  eigenHtml?: string;
  zitat?: boolean;
  kopf?: Record<string, string | null>;
  quelle: string;
}

const ohneLeer = (s: string | undefined | null) => (s ?? "").replace(/[\s ​]+/g, "");
const sichtbar = (z: Zerlegung) => [z.eigen.text, z.signatur?.text ?? "", z.hinweis?.text ?? ""].join("\n");

export interface Ergebnis {
  n: number;
  ok: number;
  abw: { name: string; ist: string; soll: string }[];
}

function eingabe(f: Fall): { html?: string; text?: string } {
  if (f.eml) {
    const m = leseEml(f.eml);
    return { text: m.text ?? "" };
  }
  return f.html !== undefined ? { html: f.html } : { text: f.text ?? "" };
}

/** Trennstelle: eigener Teil (mit oder ohne Signatur) entspricht der Erwartung der Bibliothek */
export function trennQuote(faelle: Fall[], ohneSignatur = false): Ergebnis {
  const r: Ergebnis = { n: 0, ok: 0, abw: [] };
  for (const f of faelle) {
    if (f.eigen === undefined && f.eigenHtml === undefined) continue;
    const z = zerlege(eingabe(f));
    const soll = f.eigenHtml !== undefined ? ohneLeer(parseHtml(f.eigenHtml).text) : ohneLeer(f.eigen);
    const ist = ohneLeer(sichtbar(z));
    r.n++;
    if (ist === soll || (ohneSignatur && ohneLeer(z.eigen.text) === soll)) r.ok++;
    else r.abw.push({ name: `${f.quelle} ${f.name}`, ist: sichtbar(z).slice(0, 240), soll: (f.eigen ?? f.eigenHtml ?? "").slice(0, 240) });
  }
  return r;
}

/** quotequail unwrap: eigener Text oben, Art, Kopffelder, Text der eingebetteten Nachricht */
export function kopfQuote(faelle: Fall[]): Record<string, Ergebnis> {
  const out: Record<string, Ergebnis> = {};
  const zaehle = (feld: string, ok: boolean, name: string, ist: string, soll: string) => {
    const r = (out[feld] ??= { n: 0, ok: 0, abw: [] });
    r.n++;
    if (ok) r.ok++;
    else r.abw.push({ name, ist: ist.slice(0, 200), soll: soll.slice(0, 200) });
  };
  for (const f of faelle) {
    const k = f.kopf;
    if (!k) continue;
    const z = zerlege(eingabe(f));
    const e = kette(z)[0];
    const name = `${f.quelle} ${f.name}`;
    // Text vor dem Zitat: eigener Teil (eine Signatur nach dem Zitat zählt quotequail als text_bottom)
    if (k.text_top !== undefined) zaehle("oben", ohneLeer(sichtbar(z)) === ohneLeer(k.text_top) || ohneLeer(z.eigen.text) === ohneLeer(k.text_top), name, sichtbar(z), k.text_top ?? "");
    // quotequail nennt jeden Kopfblock „forward“; vergleichbar ist die Art nur bei ausdrücklicher Einleitung
    const einleitung = /forwarded message|begin forwarded|message transféré|weitergeleitete nachricht|original message/i.test(f.text ?? f.html ?? "");
    if (k.type && (k.type !== "forward" || einleitung)) zaehle("art", !!e && (k.type === "forward") === (e.art === "weiterleitung" || /original message/i.test(f.text ?? f.html ?? "")), name, e?.art ?? "∅", k.type);
    if (k.from) {
      const soll = parseAdressen(k.from)[0];
      zaehle("von", !!e?.kopf.from && (soll?.email ? e.kopf.from.email.toLowerCase() === soll.email.toLowerCase() : ohneLeer(e.kopf.from.name) === ohneLeer(soll?.name)), name, JSON.stringify(e?.kopf.from ?? null), k.from);
    }
    if (k.to) zaehle("an", !!e && parseAdressen(k.to).every((a) => e.kopf.to.some((b) => (a.email ? b.email.toLowerCase() === a.email.toLowerCase() : ohneLeer(b.name) === ohneLeer(a.name)))), name, JSON.stringify(e?.kopf.to ?? []), k.to);
    if (k.cc) zaehle("cc", !!e && parseAdressen(k.cc).every((a) => e.kopf.cc.some((b) => b.email.toLowerCase() === a.email.toLowerCase())), name, JSON.stringify(e?.kopf.cc ?? []), k.cc);
    if (k.date) zaehle("datum", ohneLeer(e?.kopf.date?.text) === ohneLeer(k.date), name, e?.kopf.date?.text ?? "∅", k.date);
    if (k.subject) zaehle("betreff", ohneLeer(e?.kopf.subject) === ohneLeer(k.subject), name, e?.kopf.subject ?? "∅", k.subject);
    if (k.text !== undefined && k.text !== null) zaehle("text", !!e && ohneLeer(sichtbar(e.inhalt)).startsWith(ohneLeer(k.text).slice(0, 200)), name, e ? sichtbar(e.inhalt) : "∅", k.text);
  }
  return out;
}

const zeige = (titel: string, r: Ergebnis, max = 30) => {
  console.log(`${titel}: ${r.ok}/${r.n} = ${((100 * r.ok) / Math.max(1, r.n)).toFixed(1)} %`);
  for (const a of r.abw.slice(0, max)) console.log(`  ✗ ${a.name}\n    ist:  ${JSON.stringify(a.ist)}\n    soll: ${JSON.stringify(a.soll)}`);
};

describe("Bibliotheks-Fixtures", () => {
  it("talon (Klartext und Standard-Antworten)", () => {
    const r = trennQuote(talonText as Fall[]);
    zeige("talon-text", r);
    expect(r.n).toBeGreaterThan(50);
  });
  it("talon (HTML)", () => {
    const r = trennQuote(talonHtml as Fall[]);
    zeige("talon-html", r);
    expect(r.n).toBeGreaterThan(20);
  });
  it("quotequail (quote und unwrap)", () => {
    const r = trennQuote(quotequail as Fall[]);
    zeige("quotequail-quote", r);
    for (const [feld, e] of Object.entries(kopfQuote(quotequail as Fall[]))) zeige(`quotequail-unwrap ${feld}`, e, 8);
  });
  it("crisp-oss/email-reply-parser (mehrsprachige Zitatköpfe, Zeilen, die keine Köpfe sind, Fixtures)", () => {
    const alle = crisp as Fall[];
    for (const teil of ["SAMPLE_HEADERS", "NOT_HEADERS", "headers", "test.js"]) {
      const r = trennQuote(alle.filter((f) => f.quelle.endsWith(teil)), true);
      zeige(`crisp ${teil}`, r);
    }
    // Zeilen, die wie Zitatköpfe aussehen, dürfen nie trennen
    expect(trennQuote(alle.filter((f) => f.quelle.endsWith("NOT_HEADERS"))).ok).toBe(alle.filter((f) => f.quelle.endsWith("NOT_HEADERS")).length);
  });
  it("github/email_reply_parser", () => {
    const r = trennQuote(githubErp as Fall[], true);
    zeige("github-erp", r);
  });
});
