// Eingefügte Empfängerlisten zerlegen (Rückmeldung 22.11.: Nice-to-have #4). Formen aus Outlook, Excel, Signaturen:
//   Anna Berg <anna@x.de>; "Roth, Daniel" <daniel@x.de>
//   Roth, Daniel <daniel@x.de>; Müller, Eva <eva@x.de>      (Outlook, Name „Nachname, Vorname“ ohne Anführungszeichen)
//   anna@x.de, daniel@x.de                                     (Komma, Semikolon, Zeilen, Tabulator in Excel-Zeilen)
//   daniel@x.de (Daniel Roth) · mailto:daniel@x.de · 'Daniel Roth' <daniel@x.de>
// Semikolon und Zeilenende trennen immer; ein Komma nur, wenn das Stück davor schon eine Adresse enthält – so bleibt
// „Roth, Daniel <…>“ ein Empfänger. Doppelte (Groß/Klein egal) fallen weg, die erste Schreibweise bleibt.

import type { Address } from "./types";

// i18n-ignore-start (Muster, keine Anzeige)
const EMAIL = /[^\s@<>()",;:]+@[^\s@<>()"',;:]+\.[^\s@<>()"',;:]+/;
// i18n-ignore-end

/** Ein fremder Adressname darf das eigentliche Ziel nicht verdecken. */
export function addressName(a: Address): string {
  const name = a.name?.trim();
  return !name || EMAIL.test(name) ? a.email : name;
}

export function safeAddress(a: Address): Address {
  return a.name && a.name !== a.email && addressName(a) === a.email ? { ...a, name: a.email } : a;
}

/** Liste in Stücke teilen: `;` und Zeilenende immer, `,` erst nach einer Adresse; nie in "…", <…> oder (…) */
function chunks(text: string): string[] {
  const out: string[] = [];
  let cur = "";
  let quote = false;
  let angle = 0;
  let paren = 0;
  const flush = () => {
    if (cur.trim()) out.push(cur);
    cur = "";
  };
  for (const ch of text) {
    if (ch === '"') quote = !quote;
    else if (!quote && ch === "<") angle++;
    else if (!quote && ch === ">") angle = Math.max(0, angle - 1);
    else if (!quote && ch === "(") paren++;
    else if (!quote && ch === ")") paren = Math.max(0, paren - 1);
    const open = quote || angle > 0 || paren > 0;
    if (!open && (ch === ";" || ch === "\n" || ch === "\r")) {
      flush();
      continue;
    }
    // Komma nur nach einer Adresse in derselben Spalte (Excel: „Roth, Daniel⇥d@x.de⇥Berg, Anna⇥…“)
    if (!open && ch === "," && EMAIL.test(cur.slice(cur.lastIndexOf("\t") + 1))) {
      flush();
      continue;
    }
    cur += ch;
  }
  flush();
  return out;
}

const cleanName = (raw: string) =>
  raw
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'„“”‚‘’]+|["'„“”‚‘’]+$/g, "")
    .replace(/^\((.*)\)$/, "$1")
    .trim();

/** Ein Stück: Name und Adresse; ohne erkennbare Adresse bleibt der Text als (ungültige) Adresse stehen */
export function parseAddress(raw: string): Address | null {
  const text = raw.replace(/\t/g, " ").replace(/mailto:/gi, "").trim().replace(/[,;]+$/, "").trim();
  if (!text) return null;
  const angle = text.match(/^(.*)<\s*([^>]*)\s*>(.*)$/);
  if (angle) {
    const email = angle[2]!.trim();
    const name = cleanName(`${angle[1]} ${angle[3]}`);
    return safeAddress({ name: name || email, email });
  }
  if (!/\s/.test(text) && text.indexOf("@") !== text.lastIndexOf("@")) return { name: text, email: text };
  const m = text.match(EMAIL);
  if (!m) return { name: text, email: text };
  // Outlook kopiert nackte Adressen gern als 'daniel@x.de'; ein Apostroph mitten in der Adresse (o'brien@…) gehört dazu
  const email = m[0].replace(/^'+/, "").replace(/[.]+$/, "");
  const name = cleanName(text.slice(0, m.index) + " " + text.slice(m.index! + m[0].length));
  return safeAddress({ name: name || email, email });
}

/**
 * Excel-Zeile mit mehreren Adressen in Spalten („a@x.de⇥b@x.de“ oder „Name⇥a@x.de⇥Name⇥b@x.de“): je Adresse ein
 * Stück, Namensspalten davor gehören dazu. Eine Zeile mit nur einer Adresse bleibt ganz („Daniel Roth⇥d@x.de“).
 */
function splitColumns(chunk: string): string[] {
  const cells = chunk.split("\t").flatMap((cell) => {
    const words = cell.trim().split(/\s+/);
    if (words.length < 2 || /[<>"()]/.test(cell)) return [cell];
    const parts: string[] = [];
    let start = 0;
    for (let i = 1; i < words.length; i++) {
      if (!words[i - 1]!.includes("@") || !words[i]!.includes("@")) continue;
      parts.push(words.slice(start, i).join(" "));
      start = i;
    }
    return start ? [...parts, words.slice(start).join(" ")] : [cell];
  });
  if (cells.filter((c) => c.includes("@")).length < 2) return [chunk];
  const out: string[] = [];
  let cur: string[] = [];
  for (const c of cells) {
    cur.push(c);
    if (c.includes("@")) {
      out.push(cur.join("\t"));
      cur = [];
    }
  }
  if (cur.length) out[out.length - 1] += `\t${cur.join("\t")}`;
  return out;
}

/** Ganze eingefügte Liste; `known` (schon im Feld) und Doppelte fallen weg */
export function parseAddressList(text: string, known: string[] = []): Address[] {
  const seen = new Set(known.map((e) => e.toLowerCase()));
  const out: Address[] = [];
  for (const c of chunks(text).flatMap(splitColumns)) {
    const a = parseAddress(c);
    if (!a) continue;
    const key = a.email.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(a);
  }
  return out;
}

/** Sieht der eingefügte Text nach mehr als einer nackten Adresse aus (dann selbst zerlegen statt einfügen)? */
export function looksLikeAddressList(text: string): boolean {
  return EMAIL.test(text) && (/[,;\n<\t]/.test(text.trim()) || splitColumns(text).length > 1);
}

/**
 * Adresse als Text wie in Outlook (#301): „Name <adresse>“, Name mit Komma oder Semikolon in Anführungszeichen
 * („"Roth, Daniel" <…>“), ohne eigenen Namen nur die Adresse. `parseAddressList` liest es wieder zurück.
 */
export function formatAddress(a: Address): string {
  const name = addressName(a).replace(/\s+/g, " ").trim();
  if (!name || name.toLowerCase() === a.email.toLowerCase()) return a.email;
  return `${/[,;<>"]/.test(name) ? `"${name.replace(/"/g, "'")}"` : name} <${a.email}>`;
}

/** Mehrere Adressen wie in Outlook: durch „; “ getrennt */
export const formatAddressList = (list: readonly Address[]): string => list.map(formatAddress).join("; ");
