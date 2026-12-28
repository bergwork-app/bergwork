// Prüfwerkzeuge für Tests und Korpusläufe (nicht im App-Bündel): „nie Verlust“ über alle Teile einer Zerlegung.

import { parseHtml } from "../html";
import type { Zerlegung } from "../types";

const LEER = /[\s\u200b-\u200d\u2060\ufeff\u00ad>]/;

function zaehle(s: string, into: Map<number, number>, sign: 1 | -1) {
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    if (c < 0x80 ? c <= 32 || c === 62 : LEER.test(s[i]!)) continue;
    into.set(c, (into.get(c) ?? 0) + sign);
  }
}

/** alle Texte einer Zerlegung (eigen, signatur, hinweis, kopfRoh, Inhalt rekursiv, Anlagen ausgenommen) */
export function alleTexte(z: Zerlegung, out: string[] = [], tiefe = 0): string[] {
  out.push(z.eigen.text);
  if (z.signatur) out.push(z.signatur.text);
  if (z.hinweis) out.push(z.hinweis.text);
  const e = z.eingebettet;
  if (e && e.art !== "anlage" && tiefe < 2000) {
    out.push(e.kopfRoh);
    alleTexte(e.inhalt, out, tiefe + 1);
  }
  return out;
}

/** Vergleichstext der Eingabe: bei HTML der Klartext des Lesers, sonst der Text */
export function eingabeText(e: { html?: string; text?: string }): string {
  return typeof e.html === "string" && e.html.length ? parseHtml(e.html).text : e.text ?? "";
}

/**
 * Nie Verlust: jedes Nicht-Leerzeichen der Eingabe steht in genau einem Teil (Zitatzeichen „>“ zählen wie Leerraum,
 * sie sind Markup). Ergebnis: fehlende bzw. überzählige Zeichen (leer = in Ordnung).
 */
export function nieVerlust(eingabe: { html?: string; text?: string }, z: Zerlegung): { fehlt: string; zuviel: string } {
  const m = new Map<number, number>();
  zaehle(eingabeText(eingabe), m, 1);
  for (const t of alleTexte(z)) zaehle(t, m, -1);
  let fehlt = "";
  let zuviel = "";
  for (const [c, n] of m) {
    if (n > 0) fehlt += String.fromCharCode(c).repeat(Math.min(n, 5));
    else if (n < 0) zuviel += String.fromCharCode(c).repeat(Math.min(-n, 5));
  }
  return { fehlt, zuviel };
}

/** HTML-Teile sind Stücke der Quelle: jedes Stück kommt in der Quelle vor */
export function htmlStuecke(z: Zerlegung, out: string[] = []): string[] {
  for (const t of [z.eigen, z.signatur, z.hinweis]) if (t?.html) out.push(t.html);
  if (z.eingebettet && z.eingebettet.art !== "anlage") htmlStuecke(z.eingebettet.inhalt, out);
  return out;
}
