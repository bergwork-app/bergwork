// Kopfdaten eingebetteter Nachrichten: Adresslisten („Muster, Max <max@x.de>; Eva <eva@y.de>“), Felder eines
// Kopfblocks (Von/Gesendet/An/Cc/Betreff) und Zitatköpfe („On Mon, Nov 23, 2026 at 10:02 AM Max <max@x.de> wrote:“).
// Regel: Was nicht sicher erkannt ist, bleibt leer – kein Name aus einer halben Zeile, keine erfundene Adresse.

import type { Address } from "../types";
import type { KopfFeld } from "./muster";
import type { Stil, ZitatZeit } from "./types";
import { parseZeit } from "./zeit";

export interface Kopf {
  from?: Address;
  to: Address[];
  cc: Address[];
  date?: ZitatZeit;
  subject?: string;
}

export interface KopfZeile {
  feld: KopfFeld;
  wort: string;
  wert: string;
}

const EMAIL = /[^\s<>()"',;:[\]]+@[^\s<>()"',;:[\]]+/;
const emailGueltig = (e: string) => /^[^\s@<>()]+@[^\s@<>()]+$/.test(e);

/** eine Adresse aus einem Listenstück */
export function parseAdresse(roh: string): Address | null {
  let s = roh.replace(/\s+/g, " ").trim();
  if (!s || s.length > 300) return s.length > 300 ? { name: s.slice(0, 300), email: "" } : null;
  // Exchange/Lotus: X.500-Adressen („</O=ENRON/OU=NA/CN=…>“) und angehängte Domänen („x@y.com@ENRON“) sind keine Adressen
  s = s.replace(/<\s*\/O=[^>]*>/gi, "").replace(/(\S@[\w.-]+\.[a-z]{2,})@[A-Z][\w-]*\b/g, "$1").trim();
  if (!s) return null;
  if (/^undisclosed[- ]recipients:?;?$/i.test(s) || s === ":;") return null;
  let email = "";
  let m = /<\s*(?:mailto:)?([^<>\s]+@[^<>\s]+?)\s*>/i.exec(s);
  if (m) {
    email = m[1]!;
    s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
  } else if ((m = /\[\s*(?:mailto|smtp):([^\]\s]+)\s*\]/i.exec(s))) {
    email = m[1]!;
    s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
  } else if ((m = /\(\s*([^()\s<>]+@[^()\s<>]+?)\s*\)/.exec(s))) {
    email = m[1]!;
    s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
  } else if ((m = EMAIL.exec(s)) && /\.[a-z]{2,}$/i.test(m[0].replace(/[.>]+$/, ""))) {
    email = m[0].replace(/[.>]+$/, "");
    s = (s.slice(0, m.index) + s.slice(m.index + m[0].length)).trim();
  }
  // Rest des Exchange-Umschlags („@ENRON [mailto:IMCEANOTES-…]“) gehört nicht zum Namen
  if (email) s = s.replace(/\[\s*(?:mailto|smtp):[^\]]*\]/gi, "").replace(/<[^>]*>/g, "").replace(/(?:^|\s|["'])@[A-Z][\w-]*\b/g, " ").replace(/@[A-Za-z][\w-]{0,40}$/, "").trim();
  if (email && !emailGueltig(email)) {
    s = `${s} ${email}`.trim();
    email = "";
  }
  // Lotus Notes: „Name @ DOMÄNE“, „Name@DOMÄNE“, „Name/OU/O@DOMÄNE“ – Notes-Domänen haben keinen Punkt, sind keine Adresse
  if (!email) {
    const notes = /^([^@<>]{2,120}?)\s*@\s*[A-Za-z][\w-]{0,40}$/.exec(s);
    if (notes) s = notes[1]!.replace(/(?:\/[\w&.-]{1,40}){1,6}$/, "").trim();
  }
  let name = s
    .replace(/^["'“”„‚‘’`\s]+|["'“”„‚‘’`\s]+$/g, "")
    .replace(/^[,;:\s]+|[,;:\s]+$/g, "")
    .replace(/\s*\(\s*\)\s*$/, "")
    .trim();
  name = name.replace(/^["'“”„]+|["'“”„]+$/g, "").trim();
  if (email && name.toLowerCase() === email.toLowerCase()) name = "";
  if (!name && !email) return null;
  return { name, email };
}

/** Adressliste eines Kopffelds (Outlook trennt mit „;“, andere mit „,“) */
export function parseAdressen(wert: string): Address[] {
  let v = (wert.length > 6000 ? wert.slice(0, 6000) : wert).trim();
  if (!v) return [];
  // „max@x.de<mailto:max@x.de>“ (Klartext aus Outlook/Exchange), „[mailto:…]“
  v = v
    .replace(/\[\s*mailto:IMCEA[^\]]*\]/gi, "")
    .replace(/([^\s<>]+@[^\s<>]+)\s*<mailto:[^>]*>/gi, "$1")
    .replace(/<mailto:([^>]+)>/gi, "<$1>")
    .replace(/\[\s*(?:mailto|smtp):([^\]\s]+)\s*\]/gi, "<$1>");
  const teile: string[] = [];
  const trenner = v.includes(";") ? ";" : ",";
  let tiefe = 0;
  let quote = false;
  let von = 0;
  for (let i = 0; i < v.length; i++) {
    const c = v[i]!;
    if (c === '"') quote = !quote;
    else if (!quote && (c === "<" || c === "(" || c === "[")) tiefe++;
    else if (!quote && (c === ">" || c === ")" || c === "]")) tiefe = Math.max(0, tiefe - 1);
    else if (!quote && tiefe === 0 && c === trenner) {
      teile.push(v.slice(von, i));
      von = i + 1;
    }
  }
  teile.push(v.slice(von));
  let stuecke = teile.map((t) => t.trim()).filter(Boolean);
  if (trenner === ",") {
    const adr = (t: string) => t.includes("@") || /<[^>]+>/.test(t);
    if (!stuecke.some(adr)) stuecke = [v];
    else {
      // „Muster, Max <max@x.de>“: Stück ohne Adresse gehört zum folgenden (wenn dort ein Name vor <…> steht)
      const zus: string[] = [];
      let offen = "";
      for (const t of stuecke) {
        if (!adr(t)) {
          offen = offen ? `${offen}, ${t}` : t;
          continue;
        }
        if (offen) {
          if (t.includes("<") && !EMAIL.test(t.split("<")[0]!)) zus.push(`${offen}, ${t}`);
          else zus.push(offen, t);
          offen = "";
        } else zus.push(t);
      }
      if (offen) zus.push(offen);
      stuecke = zus;
    }
  }
  const out: Address[] = [];
  for (const t of stuecke) {
    const a = parseAdresse(t);
    if (a) out.push(a);
    if (out.length >= 500) break;
  }
  return out;
}

/** Felder eines Kopfblocks (erste Nennung zählt) */
export function kopfAusZeilen(zeilen: KopfZeile[]): Kopf {
  const k: Kopf = { to: [], cc: [] };
  const seen = new Set<KopfFeld>();
  for (const z of zeilen) {
    if (seen.has(z.feld)) continue;
    seen.add(z.feld);
    const w = z.wert.trim();
    if (z.feld === "von") {
      // Lotus/Enron: „Max Muster on 10/16/2000 01:42 PM“, „Max <max@x.de> am 23.11.2026 10:02“
      // „Liste [mailto:…] Im Auftrag von Max Muster“, „Assistenz On Behalf Of Chef“: Absender ist, in wessen Auftrag gesendet wurde
      const auftrag = /^(.{1,200}?)\s+(?:im auftrag von|on behalf of|au nom de|per conto di|en nombre de|namens)\s+(.{1,200})$/i.exec(w);
      if (auftrag) {
        k.from = parseAdressen(auftrag[2]!)[0];
        continue;
      }
      const on = /^(.{1,120}?)\s+(?:on|am)\s+(\d{1,4}[./-]\d{1,2}[./-]\d{1,4}.*)$/i.exec(w) ?? /^(.{1,120}?)\s+(\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)$/i.exec(w);
      if (on && !seen.has("datum")) {
        k.from = parseAdresse(on[1]!) ?? undefined;
        k.date = parseZeit(on[2]!);
      } else k.from = parseAdressen(w)[0];
    } else if (z.feld === "an") k.to = parseAdressen(w);
    else if (z.feld === "cc") k.cc = parseAdressen(w);
    else if (z.feld === "datum") k.date = parseZeit(w);
    else if (z.feld === "betreff") k.subject = w || undefined;
  }
  return k;
}

/** Lotus Notes: „Name“ + „Datum“ in eigenen Zeilen bzw. „Name <x@y> 03/20/2001 01:19 PM“ / „Name on 10/16/2000 03:48:54 PM“ */
export function lotusVon(zeilen: string[]): { from?: Address; date?: ZitatZeit } {
  const z = zeilen.map((x) => x.trim()).filter(Boolean);
  if (!z.length || z.length > 3) return {};
  const DATUM = /(\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?)\s*$/i;
  const letzte = z[z.length - 1]!;
  const d = DATUM.exec(letzte);
  if (!d) return {};
  const vorDatum = letzte.slice(0, d.index).replace(/\s+on\s*$/i, "").replace(/^.*?(?:^|\s)From:\s+/, "").trim();
  const name = vorDatum || (z.length >= 2 ? z[z.length - 2]! : "");
  const out: { from?: Address; date?: ZitatZeit } = { date: parseZeit(d[1]!) };
  if (name && name.length <= 120 && !/\d{1,2}:\d{2}/.test(name)) out.from = parseAdresse(name) ?? undefined;
  return out;
}

// i18n-ignore-start (Wörter fremder Mail-Programme, kein UI-Text)
const VERB_ENDE =
  /\s*,?\s*(?:wrote|writes|sent|a écrit|ha scritto|scrisse|escribió|escribio|escreveu|napisał\(a\)|napisała|napisał|napisal|pisze|napsal\(a\)|napsala|napsal|kirjoitti|írta|написал\(а\)|написала|написал|написав\(ла\)|написав|пише|писал|đã viết|viết|skrev følgende|(?:het volgende )?geschreven|geschrieben|schrieb|schreibt|schreef|skrev|kirjoitti)\s*$/iu;
const ZEIT_TOKEN =
  /\d{1,2}[:.h]\d{2}(?:[:.]\d{2})?(?:\s?(?:am|pm|a\.\s?m\.|p\.\s?m\.|vorm\.|nachm\.))?(?:\s?(?:\(?(?:gmt|utc)\s?[+\-−]?\s?\d{0,2}(?::?\d{2})?\)?|cet|cest|mez|mesz|est|edt|pst|pdt|cst|cdt|mst|mdt|bst|wet|west|eet|eest|[+-]\d{4}))?(?:\s?uhr)?/gi;
// i18n-ignore-end

function nameAus(roh: string): Address | null {
  const s = roh.replace(/^[\s,;:]+|[\s,;:]+$/g, "").trim();
  if (!s) return null;
  const a = parseAdresse(s);
  if (!a) return null;
  // Name mit Uhrzeit/Datum ist kein sicherer Name
  if (a.name && (a.name.length > 80 || /\d{1,2}[:.]\d{2}|\d{4}/.test(a.name))) a.name = "";
  if (!a.name && !a.email) return null;
  return a;
}

// Zitatköpfe dieser Sprachen schreiben Zahlendaten immer Tag/Monat
const DM = /(?:^(?:am|le|il|el|em|op|den|dne|dnia|w dniu)\s)|(?:schrieb|a écrit|ha scritto|escribió|escreveu|schreef|skrev|napisał|napsal|kirjoitti|írta|yazdı)/i;

/** Absender und Zeit aus einem Zitatkopf */
export function kopfAusZitatkopf(roh: string): Kopf {
  const kz = kopfAusZitatkopf0(roh);
  // mehrdeutiges Zahlendatum: in diesen Sprachen ist es Tag/Monat
  if (kz.date && !kz.date.iso && DM.test(roh)) {
    const neu = parseZeit(kz.date.text, "dm");
    if (neu?.iso) kz.date = neu;
  }
  return kz;
}

function kopfAusZitatkopf0(roh: string): Kopf {
  const k: Kopf = { to: [], cc: [] };
  let s = roh.replace(/\s+/g, " ").trim();
  if (s.length > 500) return k;
  s = s.replace(/\s*[:：]\s*$/, "").trim();
  // GroupWise: „>>> "Name" <x@y> 02/07/01 06:41AM >>>“
  let gw = /^>>>\s*(.+?)\s+(\d{1,2}\/\d{1,2}(?:\/\d{2,4})?\s+\d{1,2}:\d{2}\s*(?:am|pm)?)\s*>>>$/i.exec(s);
  if (gw) {
    k.from = nameAus(gw[1]!) ?? undefined;
    k.date = parseZeit(gw[2]!);
    return k;
  }
  // Gmail (alt): „2013/10/13 Stefan Beispiel <stefan@example.com>“
  gw = /^(\d{4}\/\d{1,2}\/\d{1,2})\s+(.{1,80}<[^<>\s@]+@[^<>\s]+>)$/.exec(s);
  if (gw) {
    k.from = nameAus(gw[2]!) ?? undefined;
    k.date = parseZeit(gw[1]!);
    return k;
  }
  // chinesisch (Thunderbird, 163): „在 2019/6/5 下午6:49, Name 写道“, „在 2023-11-06 21:04:11，"Name" <x@y> 写道“
  gw = /^在\s*(.+?\d{1,2}:\d{2}(?::\d{2})?)\s*[,，]\s*(.+?)\s*(?:写道|寫道)$/u.exec(s);
  if (gw) {
    k.date = parseZeit(gw[1]!);
    k.from = nameAus(gw[2]!) ?? undefined;
    return k;
  }
  // chinesisch (Gmail): „Name <x@y> 于2023年11月7日周二 22:02写道“
  gw = /^(.{1,80}?<[^<>\s@]+@[^<>\s]+>)\s*[于於]\s*(.+?)\s*(?:写道|寫道)$/u.exec(s);
  if (gw) {
    k.from = nameAus(gw[1]!) ?? undefined;
    k.date = parseZeit(gw[2]!);
    return k;
  }
  // mutt: „* Max <max@x.de> [2026-11-23 10:02]“
  let m = /^\*\s*(.+?)\s*\[([^\]]{4,60})\]$/.exec(s);
  if (m) {
    k.from = nameAus(m[1]!) ?? undefined;
    k.date = parseZeit(m[2]!);
    return k;
  }
  m = /^(?:quoting|zitat von|citando|cytowanie|citation de)\s+(.+)$/i.exec(s);
  if (m) {
    k.from = nameAus(m[1]!) ?? undefined;
    return k;
  }
  // Yahoo (deutsch): „Am <Datum> hat <Name> Folgendes geschrieben“
  m = /^am\s+(.+?)\s+hat\s+(.+?)\s+folgendes geschrieben$/i.exec(s);
  if (m) {
    k.date = parseZeit(m[1]!.replace(/,\s*$/, ""));
    k.from = nameAus(m[2]!) ?? undefined;
    return k;
  }
  // Verb in der Mitte: „Am <Datum> schrieb <Name>“, „Op <Datum> schreef <Name>“, „Den <Datum> skrev <Name>“
  m = /^(?:am|op|den|på|on)\s+(.+?),?\s+(?:schrieb|schreibt|schreef|skrev|kirjoitti|írta)\s+(.+)$/i.exec(s);
  if (m) {
    k.date = parseZeit(m[1]!);
    k.from = nameAus(m[2]!) ?? undefined;
    return k;
  }
  // „Max <max@x.de> hat geschrieben“
  m = /^(.+?)\s+hat\s+geschrieben$/i.exec(s);
  if (m) {
    k.from = nameAus(m[1]!) ?? undefined;
    return k;
  }
  // Name zuerst: „Max schrieb am <Datum>“, „Max wrote on <Datum>“, „Max hat am <Datum> geschrieben“
  m = /^(.+?)\s+(?:schrieb am|schrieb|wrote on|hat am|a écrit le|ha scritto il)\s+(.+?)(?:\s+geschrieben)?$/i.exec(s);
  if (m && /\d/.test(m[2]!)) {
    k.from = nameAus(m[1]!) ?? undefined;
    k.date = parseZeit(m[2]!);
    return k;
  }
  // türkisch (Gmail): „Max <max@x.de>, 23 Kas 2026 Pzt, 10:02 tarihinde şunu yazdı“
  m = /^(.+?),\s*(.+?)\s+tarihinde(?:\s+şunu)?\s+yazdı$/i.exec(s);
  if (m) {
    k.from = nameAus(m[1]!) ?? undefined;
    k.date = parseZeit(m[2]!);
    return k;
  }
  // tschechisch (Gmail): „po 23. 11. 2026 v 10:02 odesílatel Max <max@x.de> napsal“
  m = /^(.+?)\s+odesílatel\s+(.+?)\s+napsal(?:\(a\)|a)?$/i.exec(s);
  if (m) {
    k.date = parseZeit(m[1]!);
    k.from = nameAus(m[2]!) ?? undefined;
    return k;
  }
  // Datum zuerst, Absender mit Adresse am Ende, ohne Verb: „26.06.2014, 14:41, "X" <x@y>“, „… +0400 от X <x@y>“
  const de = /^(.*\d{1,2}[:.]\d{2}(?::\d{2})?(?:\s?(?:am|pm))?(?:\s?(?:gmt|utc)?[+-]\d{2}:?\d{2}|\s?(?:gmt|utc))?)[\s,]+(?:от\s+|пользователь\s+)?(.{0,80}?<[^<>\s@]+@[^<>\s]+>)$/iu.exec(s);
  if (de && !VERB_ENDE.test(s)) {
    k.date = parseZeit(de[1]!);
    k.from = nameAus(de[2]!) ?? undefined;
    return k;
  }
  // Verb am Ende: „On <Datum>, <Name> wrote“, „Le <Datum>, <Name> a écrit“ …
  const v = VERB_ENDE.exec(s);
  if (!v) return k;
  let mitte = s.slice(0, v.index).trim();
  mitte = mitte.replace(/^(?:on|le|il giorno|il|el|em|w dniu|dne|den|op|vào)\s+/i, "").replace(/\s+heeft$/i, "").trim();
  // „Op <Datum> heeft <Name> het volgende geschreven“: Name nach „heeft“
  const heeft = /^(.+?),?\s+heeft\s+(.+)$/i.exec(mitte);
  if (heeft) {
    k.date = parseZeit(heeft[1]!);
    k.from = nameAus(heeft[2]!) ?? undefined;
    return k;
  }
  if (!mitte) return k;
  // Adresse am Ende abtrennen
  let email = "";
  const br = /\s*(?:\(\s*)?<\s*(?:mailto:)?([^<>\s]+@[^<>\s]+)\s*>(?:\s*\))?\s*$|\s*\[\s*mailto:([^\]\s]+)\s*\]\s*$|\s*\(\s*([^()\s]+@[^()\s]+)\s*\)\s*$/i.exec(mitte);
  let vorn = mitte;
  if (br) {
    email = br[1] ?? br[2] ?? br[3] ?? "";
    vorn = mitte.slice(0, br.index).trim();
  }
  // Datum und Name am letzten Uhrzeit-Token trennen, sonst am letzten Komma
  let ende = -1;
  ZEIT_TOKEN.lastIndex = 0;
  for (let t = ZEIT_TOKEN.exec(vorn); t; t = ZEIT_TOKEN.exec(vorn)) ende = t.index + t[0].length;
  let datum = "";
  let name = "";
  if (ende > 0) {
    datum = vorn.slice(0, ende);
    name = vorn.slice(ende);
  } else {
    const komma = vorn.lastIndexOf(", ");
    if (komma > 0 && /\d/.test(vorn.slice(0, komma))) {
      datum = vorn.slice(0, komma);
      name = vorn.slice(komma + 2);
    } else if (!/\d/.test(vorn)) name = vorn;
  }
  if (datum) k.date = parseZeit(datum.replace(/[,\s]+$/, ""));
  const n = nameAus(`${name.replace(/^[\s,]+/, "")}${email ? ` <${email}>` : ""}`);
  if (n) k.from = n;
  return k;
}

// ---------------------------------------------------------------- Stil

// i18n-ignore-start (Schlüsselwörter fremder Programme)
const DE_WORTE = new Set(["von", "an", "betreff", "datum", "gesendet", "gesendet am", "kopie", "blindkopie", "wichtigkeit", "anlagen"]);
const EN_WORTE = new Set(["from", "to", "subject", "date", "sent", "importance", "attachments"]);
// i18n-ignore-end

/** Stil eines Kopfblocks nach Schlüsseln und Reihenfolge */
export function stilAusKopf(zeilen: KopfZeile[], outlook: boolean): Stil {
  if (!zeilen.length) return outlook ? "outlook-andere" : "unbekannt"; // i18n-ignore (Kennung, kein UI-Text)
  const worte = zeilen.map((z) => z.wort);
  const felder = zeilen.map((z) => z.feld);
  if (!felder.includes("von") && felder.includes("an") && felder.includes("betreff")) return "lotus"; // i18n-ignore (Kennung, kein UI-Text)
  // GMX/web.de: „Gesendet:“/„Sent:“ als erste Zeile (Outlook beginnt immer mit „Von:“)
  if (felder[0] === "datum" && (worte[0] === "gesendet" || worte[0] === "sent") && felder.includes("von")) return "gmx-webde"; // i18n-ignore (Kennung, kein UI-Text)
  if (worte.includes("gesendet") || worte.includes("gesendet am")) return "outlook-de"; // i18n-ignore (Kennung, kein UI-Text)
  if (worte.includes("sent")) return "outlook-en";
  if (!outlook) {
    if (felder[0] === "betreff" && felder.includes("datum")) return "thunderbird";
    if (felder[0] === "von" && felder[1] === "betreff" && felder[2] === "datum") return "apple";
  }
  const de = worte.filter((w) => DE_WORTE.has(w)).length;
  const en = worte.filter((w) => EN_WORTE.has(w)).length;
  if (de > en) return "outlook-de";
  if (en > de) return "outlook-en";
  if (de) return "outlook-de";
  return "outlook-andere";
}

/** Stil eines Zitatkopfs („Am … schrieb …:“, „On … wrote:“) */
export function stilAusZitatkopf(t: string): Stil {
  const s = t.replace(/\s+/g, " ").trim();
  if (/^am \S+\.?, \d{1,2}\. \S+\.? \d{4} um \d{1,2}:\d{2} uhr schrieb/i.test(s)) return "gmail";
  if (/^on \w{3}, \w{3} \d{1,2}, \d{4} at \d{1,2}:\d{2} [ap]m /i.test(s) || /^on \w{3}, \d{1,2} \w{3} \d{4} at \d{1,2}:\d{2},? [^,]/i.test(s)) return "gmail";
  if (/^le \S+\.? \d{1,2} \S+\.? \d{4} à \d{1,2}:\d{2}/i.test(s) || /^il giorno \S+ \d{1,2} \S+ \d{4} alle ore/i.test(s) || /^el \S+, \d{1,2} \S+ \d{4} a las/i.test(s) || /^op \S+ \d{1,2} \S+ \d{4} om \d/i.test(s) || /^em \S+, \d{1,2} de \S+ de \d{4}/i.test(s))
    return "gmail";
  if (/tarihinde şunu yazdı|odesílatel .* napsal|^\S{2,4}\.?,? \d{1,2} \S{3,4} \d{4} o \d{1,2}:\d{2} .* napisał/i.test(s)) return "gmail";
  if (/^on \w+day, \w+ \d{1,2}, \d{4},? \d{1,2}:\d{2}:\d{2} [ap]m (?:gmt|utc)/i.test(s) || /^am \S+, \d{1,2}\. \S+ \d{4}, \d{1,2}:\d{2}:\d{2} \S+ hat .* folgendes geschrieben:$/i.test(s)) return "yahoo";
  if (/^am \d{1,2}\.\d{1,2}\.\d{2} um \d{1,2}:\d{2} schrieb/i.test(s) || /^on \d{1,2}\/\d{1,2}\/\d{2,4},? \d{1,2}:\d{2}/i.test(s) || /^am \d{1,2}\.\d{1,2}\.\d{4} um \d{1,2}:\d{2} schrieb [^<]*:$/i.test(s)) return "thunderbird";
  if (/^am \d{1,2}\.\d{1,2}\.\d{4} um \d{1,2}:\d{2} schrieb .*<.*@.*>/i.test(s) || /^on \w{3} \d{1,2}, \d{4}, at \d/i.test(s) || /^on \d{1,2}\.? \w{3,} \d{4}, at \d/i.test(s) || /^le \d{1,2} \S+ \d{4} à \d{1,2}:\d{2}, .* a écrit/i.test(s))
    return "apple";
  if (/\bwrote on \d|\bschrieb am \d/i.test(s) && /\/[A-Z]{2,}/.test(t)) return "lotus";
  return "unbekannt"; // i18n-ignore (Kennung, kein UI-Text)
}

/** Stil einer Trennzeile (nach Zahl der Striche und Wortlaut) */
export function stilAusTrenner(zeile: string, art: string, kopf: KopfZeile[]): Stil {
  const s = zeile.trim().replace(/\s+/g, " ");
  if (art === "lotus") return "lotus";
  if (art === "unterstrich") return stilAusKopf(kopf, true);
  const datum = kopf.find((k) => k.feld === "datum")?.wert ?? "";
  if (/^-{10} \S/.test(s) && /forwarded message|weitergeleitete nachricht/i.test(s)) return "gmail";
  if (/^(?:begin forwarded message|anfang der weitergeleiteten nachricht)/i.test(s)) return "apple";
  if (/^-{5} (?:forwarded message|weitergeleitete nachricht) -{5}$/i.test(s)) return "yahoo";
  // Samsung/Android: „-------- Original message --------“ (kleines m), „-------- Ursprüngliche Nachricht --------“, „(GMT+01:00)“
  if (/^-{8} Original message -{8}$/.test(s) || /^-{8} Ursprüngliche Nachricht -{8}$/i.test(s) || /\((?:gmt|utc)[+-]\d{2}:\d{2}\)/i.test(datum)) return "android";
  if (/^-{8} (?:forwarded message|weitergeleitete nachricht|original message|original-nachricht) -{8}$/i.test(s)) return "thunderbird";
  if (/^-{2,}\s*original-nachricht\s*-{2,}$/i.test(s)) return "gmx-webde";
  if (art === "original") return "exchange-alt";
  return "unbekannt"; // i18n-ignore (Kennung, kein UI-Text)
}
