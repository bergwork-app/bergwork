// Kern des Zerlegers: findet in einem Bereich (Zeilen einer Tiefe, bei HTML dazu ein Stück der Quelle) die früheste
// sichere Stelle, an der eine eingebettete Nachricht beginnt – über Struktur-Marker der Mail-Programme oder über
// Textmuster – und zerlegt den Rest rekursiv. Danach werden Signatur und Rechtshinweis am Ende des eigenen Teils
// getrennt, nur wenn sie sicher erkannt sind.
//
// Unverrückbar: Jede Zeile landet in genau einem Teil (eigen, signatur, hinweis, kopfRoh, inhalt …) – die Teile sind
// lückenlose Zeilenbereiche, HTML-Teile lückenlose Stücke der Quelle. Im Zweifel wird nicht getrennt.

import type { Dok, El } from "./html";
import { parseHtml, srcVor, textPos } from "./html";
import { kopfAusZeilen, kopfAusZitatkopf, lotusVon, parseAdresse, stilAusKopf, stilAusTrenner, stilAusZitatkopf, type Kopf, type KopfZeile } from "./kopf";
import { beginntWieZitatkopf, endetWieZitatkopf, istGruss, istGrussMitName, istHinweis, istListenFuss, kontaktSignal, kopfSchluessel, signalZahl, starkerZitatkopf, zitatkopfMittenInZeile } from "./muster";
import type { Eingebettet, Stil, Teil, Zerlegung } from "./types";
import { F_ATTR, F_GRUSS, F_KOPF, F_MOBIL, F_SIG, F_TRENN, F_ZIER, feldVon, inhalt, leer, trennVon, zeileAb, zeilen, zeilenText, type Zeilen } from "./zeilen";

const MAX_TIEFE = 40;

interface Ctx {
  z: Zeilen;
  dok: Dok | null;
  verbraucht: Set<number>;
}

interface Bereich {
  von: number;
  bis: number;
  k: number;
  html: boolean;
  sVon: number;
  sBis: number;
}

type RestArt = "leer" | "signatur" | "hinweis" | "inhalt";

interface Kand {
  zeile: number;
  sCut: number;
  kopfBis: number;
  /** Tiefe, in der der Kopftext steht (iOS: Zitatkopf innerhalb der „>“-Zeilen) */
  kopfK?: number;
  inhalt: Bereich;
  rest?: Bereich;
  restArt?: RestArt;
  art: "antwort" | "weiterleitung";
  stil: Stil;
  basis: "struktur" | "muster";
  kopf: Kopf;
  verbraucht?: number[];
}

/** Ergebnis mit Schnittstelle (für splitQuoted) */
export interface Intern {
  z: Zerlegung;
  /** Schnitt vor der direkt eingebetteten Nachricht: Quelle (HTML) bzw. Textstelle (Klartext) */
  schnitt: number | null;
  dok: Dok | null;
  text: string;
}

// ---------------------------------------------------------------- kleine Helfer

const istWeiterBetreff = (s: string | undefined) => !!s && /^\s*(?:wg|fw|fwd|tr|i|rv|enc|doorst|pd|ilt|i̇lt|vs|vl|vb|wtr|weiterl|weiterleitung|fwd?\[\d+\])\s*:/i.test(s);

function nachsteNichtLeer(z: Zeilen, von: number, bis: number): number {
  for (let i = von; i < bis; i++) if (!leer(z, i)) return i;
  return -1;
}
function vorigeNichtLeer(z: Zeilen, vor: number, von: number): number {
  for (let i = vor - 1; i >= von; i--) if (!leer(z, i)) return i;
  return -1;
}
/** Inhalt der Zeilen [von, bis) als eine Zeile (für Zitatköpfe und Absätze) */
function verbunden(z: Zeilen, von: number, bis: number, max = 800): string {
  let s = "";
  for (let i = von; i < bis && s.length < max; i++) if (!leer(z, i)) s += (s ? " " : "") + inhalt(z, i);
  return s.length > max ? s.slice(0, max) : s;
}
function wortVon(z: Zeilen, i: number): string {
  return kopfSchluessel(inhalt(z, i))?.wort ?? "";
}

/** Quelle für einen Schnitt vor Zeile L im Bereich */
function lineSrc(c: Ctx, b: Bereich, L: number): number {
  if (!b.html || !c.dok) return 0;
  if (L <= b.von) return b.sVon;
  if (L >= b.bis) return b.sBis;
  const s = srcVor(c.dok, c.z.start[L]!);
  return Math.min(Math.max(s, b.sVon), b.sBis);
}

function elZeilen(c: Ctx, el: El): [number, number] {
  const d = c.dok!;
  return [zeileAb(c.z, textPos(d, el.start)), zeileAb(c.z, textPos(d, el.end))];
}

function ersterEl(els: El[], off: number): number {
  let lo = 0;
  let hi = els.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (els[mid]!.start < off) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

// ---------------------------------------------------------------- Kopfblöcke

interface KB {
  bis: number;
  zeilen: KopfZeile[];
}

/** Kopfzeilen ab Zeile i (Tiefe k); einzelne Leerzeilen und umbrochene Werte zwischen zwei Schlüsseln erlaubt */
/** Zeile aus Adressen („x@y>, Name <a@b>,“ / „"n a x.org" <n@x.org>“): ohne Adressen und Anführungen höchstens Namen */
function nurAdressZeile(s: string): boolean {
  if (s.length > 300 || !s.includes("@")) return false;
  const rest = s.replace(/"[^"]{0,120}"|<[^<>]{0,200}>|[\w.+-]+@[\w-]+(?:\.[\w-]+)+>?/g, " ").replace(/[,;]/g, " ").trim();
  return rest === "" || (rest.split(/\s+/).length <= 4 && /^[\p{L}\p{M}.' -]+$/u.test(rest));
}

function kopfBlock(c: Ctx, i: number, bis: number, k: number): KB | null {
  const z = c.z;
  const out: KopfZeile[] = [];
  let last = -1;
  let blank = 0;
  let j = i;
  // höchstens 40 Kopfzeilen; Fortsetzungen langer Empfängerlisten zählen nicht mit (bis 300 Zeilen)
  while (j < bis && j - i < 300 && out.length < 40) {
    if (leer(z, j)) {
      if (last < 0) return null;
      blank++;
      if (blank > 2) break;
      if (blank === 2) {
        const n = nachsteNichtLeer(z, j + 1, Math.min(bis, j + 2));
        if (n < 0 || z.q[n] !== k || !(z.flags[n]! & F_KOPF)) break;
      }
      j++;
      continue;
    }
    if (z.q[j] !== k) break;
    if (z.flags[j]! & F_KOPF) {
      out.push({ feld: feldVon(z, j)!, wort: wortVon(z, j), wert: z.text.slice(z.wert[j]!, Math.min(z.end[j]!, z.wert[j]! + 6000)) });
      last = j;
      blank = 0;
      j++;
      continue;
    }
    if (last >= 0 && blank === 0 && out.length) {
      let n = j + 1;
      let ok = false;
      // umbrochene Adressliste („To: a@x; b@y;“ / „c@z; …“): bis zu 40 Zeilen, solange es nach Adressen aussieht
      const liste = out[out.length - 1]!.feld === "an" || out[out.length - 1]!.feld === "cc" || out[out.length - 1]!.feld === "bcc";
      const weit = liste ? 260 : 2;
      while (n < bis && n <= j + weit && !leer(z, n) && z.q[n] === k) {
        if (liste && !(z.flags[n]! & F_KOPF) && !/[@;,/]/.test(inhalt(z, n))) break;
        if (z.flags[n]! & F_KOPF) {
          ok = true;
          break;
        }
        n++;
      }
      if (ok && (!liste || /[@;,/]/.test(inhalt(z, j)) || n - j <= 2)) {
        for (let x = j; x < n; x++) out[out.length - 1]!.wert += ` ${inhalt(z, x)}`;
        j = n;
        continue;
      }
      // Adressliste als letztes Feld (Gmail-Weiterleitung: „To:“ zuletzt): Folgezeilen bis zur Leerzeile, wenn jede
      // nur aus Adressen besteht
      if (liste && !ok && n > j && (n >= bis || leer(z, n))) {
        let nurAdressen = true;
        for (let x = j; x < n && nurAdressen; x++) nurAdressen = nurAdressZeile(inhalt(z, x));
        if (nurAdressen) {
          for (let x = j; x < n; x++) out[out.length - 1]!.wert += ` ${inhalt(z, x)}`;
          last = n - 1;
          j = n;
          continue;
        }
      }
    }
    break;
  }
  return out.length ? { bis: last + 1, zeilen: out } : null;
}

const felder = (kb: KB) => {
  const f = new Set(kb.zeilen.map((z) => z.feld));
  f.delete("sonst"); // i18n-ignore (Kennung, kein UI-Text)
  return f;
};
const hatEmail = (s: string) => /<[^<>\s]+@[^<>\s]+>|\S@\S/.test(s);

/** Kopfblock ohne Trennzeile: Von + Datum + (An oder Betreff), sonst mehr Felder */
function kopfFrei(kb: KB, leerDavor: boolean): boolean {
  const f = felder(kb);
  if (!f.has("von")) { // i18n-ignore (Kennung, kein UI-Text)
    // „Date: Wed, 16 May 2012 00:15:02 -0600“ / „To: x@y“ (ohne From): nur mit Uhrzeit, Adresse und Leerzeile davor
    const d = kb.zeilen.find((z) => z.feld === "datum")?.wert ?? "";
    const an = kb.zeilen.find((z) => z.feld === "an")?.wert ?? "";
    return leerDavor && kb.zeilen[0]!.feld === "datum" && /\d{1,2}:\d{2}/.test(d) && /\d{4}/.test(d) && hatEmail(an);
  }
  const von = kb.zeilen.find((z) => z.feld === "von")!.wert;
  const vonDatum = /\b(?:on|am)\s+\d{1,4}[./-]\d{1,2}[./-]\d{1,4}/i.test(von) || /\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}/.test(von);
  if ((f.has("datum") || vonDatum) && (f.has("an") || f.has("betreff"))) return true;
  if (f.size >= 4) return true;
  return leerDavor && hatEmail(von) && f.size >= 2;
}
/** Kopfblock nach einem Struktur-Marker oder einer Trennzeile */
function kopfLocker(kb: KB): boolean {
  const f = felder(kb);
  if (f.has("von")) return f.size >= 2; // i18n-ignore (Kennung, kein UI-Text)
  return f.has("datum") && (f.has("an") || f.has("betreff")) && f.size >= 3;
}

// ---------------------------------------------------------------- Rest nach einem Zitat

const ANHANG = /^(?:-\s\S.{0,90}\.[a-z0-9]{2,5}|<<.{1,100}>>|\(see attached file: .{1,100}\)|\[(?:cid|image|attachment):.{1,100}\])$/i;
const PROSA = (s: string) => s.split(/\s+/).length >= 10 && /[.!?]$/.test(s) && signalZahl(s) === 0;

function restArt(c: Ctx, r: Bereich): RestArt {
  const z = c.z;
  const zeilenIdx: number[] = [];
  for (let x = r.von; x < r.bis; x++) {
    if (leer(z, x)) continue;
    if (z.q[x] !== r.k) return "inhalt";
    zeilenIdx.push(x);
    if (zeilenIdx.length > 40) return "inhalt";
  }
  if (!zeilenIdx.length) return "leer"; // i18n-ignore (Kennung, kein UI-Text)
  // Listenfuß am Ende („____“ / „… mailing list“ bzw. „------“ / „To unsubscribe …“): zählt nur, was davor steht
  for (let y = zeilenIdx.length - 1; y > 0 && y >= zeilenIdx.length - 8; y--) {
    const x = zeilenIdx[y]!;
    if (z.flags[x]! & F_ZIER && istListenFuss(verbunden(z, x, r.bis, 700))) {
      const davor = restArt(c, { ...r, bis: x });
      return davor === "leer" ? "hinweis" : davor;
    }
  }
  const first = zeilenIdx[0]!;
  if (z.flags[first]! & F_SIG) return zeilenIdx.length <= 30 ? "signatur" : "inhalt";
  if (zeilenIdx.every((x) => z.flags[x]! & F_MOBIL)) return "signatur";
  // Absätze
  const absaetze: string[] = [];
  let cur = "";
  let prev = -2;
  for (const x of zeilenIdx) {
    if (x !== prev + 1 && cur) {
      absaetze.push(cur);
      cur = "";
    }
    cur += (cur ? " " : "") + inhalt(z, x);
    prev = x;
  }
  if (cur) absaetze.push(cur);
  // nur Zierzeichen („...“, „----“): gehören zur Antwort (Signatur-Platz), nie „leer“ – sonst gingen Zeichen verloren
  if (absaetze.every((a) => istHinweis(a) || /^[-_*=~#. ]+$/.test(a))) return absaetze.some((a) => istHinweis(a)) ? "hinweis" : "signatur";
  // „Regards, Roman“ bzw. Gruß + Name nach dem Zitat (gehört zur Antwort, nicht zum Zitat)
  if (zeilenIdx.length <= 4) {
    const t0 = inhalt(z, first);
    if ((istGruss(t0) || istGrussMitName(t0)) && zeilenIdx.slice(1).every((x) => inhalt(z, x).length <= 40 && !/[.!?]$/.test(inhalt(z, x)))) return "signatur";
  }
  if (absaetze.every((a) => istListenFuss(a) || istHinweis(a))) return "hinweis";
  if (z.flags[first]! & F_ZIER && zeilenIdx.length <= 8 && absaetze.some((a) => /mailing ?list|mailingliste|unsubscribe|abbestellen|abmelden|listinfo|https?:\/\//i.test(a))) return "hinweis";
  if (zeilenIdx.length <= 12) {
    // Kontaktblock: jede Zeile ist eine Kontaktzeile (Telefon, Adresse, Rechtsform …) oder kurz (Name, Titel);
    // eine Antwort unter dem Zitat (Sätze, Fragen, nur Verweise) ist kein Kontaktblock
    let kontakt = 0;
    let fremd = false;
    for (const x of zeilenIdx) {
      const s = inhalt(z, x);
      if (kontaktSignal(s)) kontakt++;
      else if (s.split(/\s+/).length > 4 || /[?!]$/.test(s) || /[.]$/.test(s) && s.split(/\s+/).length > 2) fremd = true;
    }
    if (kontakt >= 2 && !fremd) return "signatur";
  }
  return "inhalt";
}

// ---------------------------------------------------------------- Struktur-Marker (HTML)

function markerArt(el: El): string | null {
  const id = el.id.toLowerCase();
  const cls = el.cls.toLowerCase();
  if (/^(?:x_)*appendonsend$/.test(id)) return "anfang";
  if (/^(?:x_)*divrplyfwdmsg$/.test(id) || /(?:^|\s)(?:x_)?outlookmessageheader(?:\s|$)/.test(cls)) return "okopf";
  if (/^(?:x_)*mail-editor-reference-message-container$/.test(id) || /(?:^|\s)(?:x_)?ms-outlook-mobile-reference-message(?:\s|$)/.test(cls)) return "anfang";
  if (el.tag === "div" && /(?:^|\s)(?:x_)?gmail_quote(?:_container)?(?:\s|$)/.test(cls)) return "gmail";
  if (/(?:^|\s)(?:x_)?moz-cite-prefix(?:\s|$)/.test(cls)) return "mozprefix";
  if (/(?:^|\s)(?:x_)?moz-forward-container(?:\s|$)/.test(cls)) return "mozfwd";
  if (cls.includes("yahoo_quoted") || id.includes("yahoo_quoted")) return "yahoo";
  if (el.tag === "div" && el.name.toLowerCase() === "quote") return "gmx";
  if (id === "zwchr" || el.marker === "__QUOTED_TEXT__" || el.marker === "__HEADERS__") return "zimbra";
  if (el.tag === "blockquote") return el.type === "cite" ? "cite" : "bq";
  if (el.tag === "hr") return "hr";
  if (el.tag === "div" || el.tag === "p") {
    const st = el.style.toLowerCase().replace(/\s+/g, "");
    if (/border-top:[^;]*solid/.test(st) || st.includes("border-style:solidnonenone") || (/border-top-style:solid/.test(st) && /border-(?:left|right|bottom)(?:-style)?:none/.test(st))) return "rand";
  }
  return null;
}

function istSigEl(el: El): boolean {
  const id = el.id.toLowerCase();
  const cls = el.cls.toLowerCase();
  return (
    /^(?:x_)*(?:signature|applemailsignature|ms-outlook-mobile-signature|composer_signature|signature_compose|divsignature)$/.test(id) ||
    /(?:^|\s)(?:x_)?(?:gmail_signature|moz-signature|signature)(?:\s|$)/.test(cls) ||
    /ydp[0-9a-f]*signature/.test(cls) ||
    /^ydp[0-9a-f]*signature$/.test(id)
  );
}

interface Fuehrung {
  bis: number;
  zeilen: KopfZeile[];
  zitatkopf: string;
  trenn: string;
  weiter: boolean;
}

/** Kopf am Anfang eines Containers: Weiterleitungs-Einleitung + Kopfblock, Zitatkopf oder Kopfblock */
function fuehrung(c: Ctx, L: number, E: number, k: number): Fuehrung | null {
  const z = c.z;
  const j = nachsteNichtLeer(z, L, Math.min(E, L + 4));
  if (j < 0 || z.q[j] !== k) return null;
  if (z.flags[j]! & F_TRENN) {
    const art = trennVon(z, j)!;
    const n = nachsteNichtLeer(z, j + 1, Math.min(E, j + 4));
    const kb = n >= 0 && z.q[n] === k && z.flags[n]! & F_KOPF ? kopfBlock(c, n, E, k) : null;
    if (art === "unterstrich" && !(kb && kopfLocker(kb))) return null;
    return { bis: kb ? kb.bis : j + 1, zeilen: kb?.zeilen ?? [], zitatkopf: "", trenn: inhalt(z, j), weiter: art === "weiter" || art === "lotus" };
  }
  // Zitatkopf über bis zu drei Zeilen
  for (let a = j; a < Math.min(E, j + 3); a++) {
    if (leer(z, a) || z.q[a] !== k) break;
    if (z.flags[a]! & F_ATTR) {
      // eigener Text vor dem Zitatkopf im selben Container: kein führender Kopf
      if (zitatkopfAnfang(c, a, j, k) !== j) return null;
      const t = verbunden(z, j, a + 1);
      if (t.length <= 400) return { bis: a + 1, zeilen: [], zitatkopf: t, trenn: "", weiter: false };
    }
  }
  if (z.flags[j]! & F_KOPF) {
    const kb = kopfBlock(c, j, E, k);
    if (kb && kopfLocker(kb)) return { bis: kb.bis, zeilen: kb.zeilen, zitatkopf: "", trenn: "", weiter: false };
  }
  return null;
}

/** Kopf als Zeilenbereich [von, bis) auswerten (Kopfblock, Weiterleitungs-Einleitung oder Zitatkopf) */
function kopfAusZeilenbereich(c: Ctx, von: number, bis: number, k: number): KopfInfo {
  const z = c.z;
  let trenn = "";
  let trennArt = "";
  let weiter = false;
  for (let i = von; i < bis; i++) {
    if (leer(z, i)) continue;
    if (z.flags[i]! & F_TRENN) {
      trenn = inhalt(z, i);
      const a = trennVon(z, i);
      trennArt = a ?? "";
      weiter = a === "weiter" || a === "lotus";
    }
    if (z.flags[i]! & F_KOPF) {
      const kb = kopfBlock(c, i, bis, k);
      if (kb) return { kopf: kopfAusZeilen(kb.zeilen), zeilen: kb.zeilen, text: "", weiter, trenn, trennArt };
    }
  }
  const t = verbunden(z, von, bis, 500);
  return { kopf: t && !trenn ? kopfAusZitatkopf(t) : { to: [], cc: [] }, zeilen: [], text: t, weiter, trenn, trennArt };
}

interface KopfInfo {
  kopf: Kopf;
  zeilen: KopfZeile[];
  text: string;
  weiter: boolean;
  trenn: string;
  trennArt: string;
}

function stilFuer(k: KopfInfo, outlook: boolean, rest: Stil): Stil {
  if (k.trenn) return stilAusTrenner(k.trenn, k.trennArt, k.zeilen);
  if (k.zeilen.length) return stilAusKopf(k.zeilen, outlook);
  if (k.text) {
    const s = stilAusZitatkopf(k.text);
    if (s !== "unbekannt") return s;
  }
  return rest;
}

function strukturKandidat(c: Ctx, b: Bereich, betreff: string | undefined): Kand | null {
  const d = c.dok!;
  const els = d.els;
  for (let i = ersterEl(els, b.sVon); i < els.length; i++) {
    const el = els[i]!;
    if (el.start >= b.sBis) break;
    if (c.verbraucht.has(i)) continue;
    const art = markerArt(el);
    if (!art) continue;
    const [L0, E0] = elZeilen(c, el);
    const L = Math.max(L0, b.von);
    const E = Math.min(E0, b.bis);
    if (L >= b.bis) continue;
    const r = pruefe(c, b, i, el, art, L, E, betreff);
    if (r) return r;
  }
  return null;
}

const MOBIL_OUTLOOK = /^(?:get outlook for (?:ios|android)|outlook für (?:ios|android) (?:beziehen|herunterladen)|holen sie sich outlook für (?:ios|android))$/i;

/** Outlook iOS/Android: Signatur bzw. Marken im eigenen Teil vor dem Schnitt (nicht in tieferen Zitaten) */
function mobil(c: Ctx, b: Bereich, zeile: number, sCut: number, stil: Stil): Stil {
  if (!stil.startsWith("outlook")) return stil;
  const z = c.z;
  for (let x = zeile - 1, n = 0; x >= b.von && n < 12; x--) {
    if (leer(z, x)) continue;
    n++;
    if (MOBIL_OUTLOOK.test(inhalt(z, x))) return "outlook-mobil";
  }
  if (b.html && c.dok) {
    const els = c.dok.els;
    for (let i = ersterEl(els, b.sVon); i < els.length && els[i]!.start <= sCut; i++) if (/ms-outlook-mobile/i.test(els[i]!.id) || /ms-outlook-mobile/i.test(els[i]!.cls)) return "outlook-mobil";
  }
  return stil;
}

/** Kandidat: Kopf als Zeilen [zeile, kopfBis), Inhalt bis zum Ende des Bereichs (Outlook-Art) */
function kopfTyp(c: Ctx, b: Bereich, zeile: number, sCut: number, kopfBis: number, sInhalt: number | null, basis: "struktur" | "muster", outlook: boolean, betreff: string | undefined, rest: Stil): Kand {
  const k = kopfAusZeilenbereich(c, zeile, kopfBis, b.k);
  const sVon = sInhalt ?? lineSrc(c, b, kopfBis);
  return {
    zeile,
    sCut,
    kopfBis,
    inhalt: { von: kopfBis, bis: b.bis, k: b.k, html: b.html, sVon: Math.min(Math.max(sVon, b.sVon), b.sBis), sBis: b.sBis },
    art: k.weiter || istWeiterBetreff(betreff) ? "weiterleitung" : "antwort", // i18n-ignore (Kennung, kein UI-Text)
    stil: mobil(c, b, zeile, sCut, stilFuer(k, outlook, rest)),
    basis,
    kopf: k.kopf,
  };
}

/** Kandidat mit Container: Inhalt endet mit dem Container, danach darf nur noch Signatur/Hinweis/Leere stehen */
function containerTyp(
  c: Ctx,
  b: Bereich,
  zeile: number,
  sCut: number,
  kopfBis: number,
  sInhalt: number,
  container: El,
  verbraucht: number[],
  kopfInfo: KopfInfo,
  rest: Stil,
): Kand | null {
  const d = c.dok!;
  const E = Math.min(b.bis, zeileAb(c.z, textPos(d, container.end)));
  const sEnde = Math.min(container.closeStart, b.sBis);
  const r: Bereich = { von: E, bis: b.bis, k: 0, html: true, sVon: Math.min(container.end, b.sBis), sBis: b.sBis };
  const ra = restArt(c, r);
  if (ra === "inhalt") return null;
  return {
    zeile,
    sCut,
    kopfBis,
    inhalt: { von: Math.min(kopfBis, E), bis: E, k: 0, html: true, sVon: Math.min(sInhalt, sEnde), sBis: sEnde },
    rest: ra === "leer" ? undefined : r,
    restArt: ra,
    art: kopfInfo.weiter ? "weiterleitung" : "antwort", // i18n-ignore (Kennung, kein UI-Text)
    stil: mobil(c, b, zeile, sCut, stilFuer(kopfInfo, false, rest)),
    basis: "struktur",
    kopf: kopfInfo.kopf,
    verbraucht,
  };
}

/** Zitatkopf vor Zeile L (bis zu drei Zeilen, höchstens eine Leerzeile dazwischen) */
function zitatkopfVor(c: Ctx, L: number, von: number, k: number): number {
  const z = c.z;
  const p = vorigeNichtLeer(z, L, Math.max(von, L - 3));
  if (p < 0 || z.q[p] !== k || !(z.flags[p]! & F_ATTR)) return -1;
  return zitatkopfAnfang(c, p, von, k);
}

/** erste Zeile eines (ggf. umbrochenen) Zitatkopfs, der in Zeile i endet */
function zitatkopfAnfang(c: Ctx, i: number, von: number, k: number): number {
  const z = c.z;
  let a = i;
  const ich = inhalt(z, i);
  // Zeile allein ist kein Zitatkopf (umbrochen, z. B. mitten im Datum) oder nur das Verb („geschrieben:“): die
  // Vorzeile(n) gehören dazu
  const nurVerb = /^(?:geschrieben|schrieb|wrote|a écrit|ha scritto|escribió|schreef|skrev|napisał)\s*:?\s*$/i.test(ich); // i18n-ignore (Muster, kein UI-Text)
  if ((!endetWieZitatkopf(ich) || nurVerb) && i - 1 >= von && !leer(z, i - 1) && z.q[i - 1] === k) {
    const zwei = `${inhalt(z, i - 1)} ${ich}`;
    if (endetWieZitatkopf(zwei)) return i - 2 >= von && !leer(z, i - 2) && z.q[i - 2] === k && beginntWieZitatkopf(inhalt(z, i - 2)) && !beginntWieZitatkopf(inhalt(z, i - 1)) ? i - 2 : i - 1;
    if (i - 2 >= von && !leer(z, i - 2) && z.q[i - 2] === k) return i - 2;
  }
  for (let x = i - 1; x >= von && x >= i - 2; x--) {
    if (leer(z, x) || z.q[x] !== k) break;
    const s = inhalt(z, x);
    if (s.length > 200) break;
    if (beginntWieZitatkopf(s)) {
      a = x;
      continue;
    }
    // „Hans Muster“ / „<hans@example.de> schrieb:“: Name allein in der Vorzeile
    if (x === i - 1 && /^<[^>]+@/.test(ich) && s.length <= 60 && /^[\p{L}][\p{L} .'-]*$/u.test(s)) {
      a = x;
      break;
    }
    // Umbruch mitten im Namen/in der Adresse („… Max Mustermann <“ / „max@x.de> wrote:“)
    if (x === i - 1 && /[<(,]$|^[^\s]+@/.test(s) && beginntWieZitatkopf(inhalt(z, Math.max(von, x - 1)))) continue;
    break;
  }
  return a;
}

function pruefe(c: Ctx, b: Bereich, i: number, el: El, art: string, L: number, E: number, betreff: string | undefined): Kand | null {
  const d = c.dok!;
  const z = c.z;
  const els = d.els;
  // Trennlinie direkt davor (Outlook: <hr> vor divRplyFwdMsg bzw. dem Rahmen)
  const cutVor = (s: number) => {
    const p = els[i - 1];
    if (p && p.tag === "hr" && p.start >= b.sVon && textPos(d, p.end) >= textPos(d, el.start)) return p.start;
    return s;
  };
  switch (art) {
    case "anfang": {
      const j = nachsteNichtLeer(z, L, Math.min(b.bis, L + 4));
      let kopfBis = L;
      if (j >= 0 && z.flags[j]! & (F_KOPF | F_TRENN)) {
        const f = fuehrung(c, j, b.bis, 0);
        if (f) kopfBis = f.bis;
      }
      return kopfTyp(c, b, L, el.start, kopfBis, null, "struktur", true, betreff, "outlook-andere");
    }
    case "okopf": {
      const kopfBis = Math.max(E, L);
      return kopfTyp(c, b, L, cutVor(el.start), kopfBis, kopfBis === E ? el.end : null, "struktur", true, betreff, "outlook-andere");
    }
    case "rand": {
      const j = nachsteNichtLeer(z, L, Math.min(E, L + 3));
      if (j < 0 || !(z.flags[j]! & F_KOPF) || z.q[j] !== 0) return null;
      const kb = kopfBlock(c, j, Math.max(E, j + 1), 0);
      if (!kb) return null;
      let kopfBis = kb.bis;
      if (nachsteNichtLeer(z, kb.bis, E) < 0) kopfBis = E;
      return kopfTyp(c, b, L, cutVor(el.start), kopfBis, kopfBis === E ? el.end : null, "struktur", true, betreff, "outlook-andere");
    }
    case "hr":
    case "zimbra": {
      const j = nachsteNichtLeer(z, art === "hr" ? E : L, Math.min(b.bis, (art === "hr" ? E : L) + 3));
      if (j < 0 || !(z.flags[j]! & F_KOPF) || z.q[j] !== 0) return null;
      const kb = kopfBlock(c, j, b.bis, 0);
      if (!kb || !kopfLocker(kb)) return null;
      return kopfTyp(c, b, L, el.start, kb.bis, null, "struktur", art === "hr", betreff, "unbekannt"); // i18n-ignore (Kennung, kein UI-Text)
    }
    case "gmail": {
      let attr: El | null = null;
      let bq = -1;
      for (let x = i + 1; x < els.length && els[x]!.start < el.end; x++) {
        const e = els[x]!;
        if (e.parent !== i) continue;
        if (!attr && /(?:^|\s)(?:x_)?gmail_attr(?:\s|$)/.test(e.cls.toLowerCase())) attr = e;
        else if (bq < 0 && e.tag === "blockquote") bq = x;
      }
      let kopfBis: number;
      let sInhalt: number;
      if (attr) {
        kopfBis = Math.max(L, Math.min(E, zeileAb(z, textPos(d, attr.end))));
        sInhalt = attr.end;
      } else {
        const f = fuehrung(c, L, E, 0);
        kopfBis = f ? f.bis : L;
        sInhalt = f ? lineSrc(c, b, kopfBis) : el.openEnd;
      }
      const ki = kopfAusZeilenbereich(c, L, kopfBis, 0);
      return containerTyp(c, b, L, el.start, kopfBis, sInhalt, el, bq >= 0 ? [i, bq] : [i], ki, "gmail");
    }
    case "mozprefix": {
      let next = -1;
      for (let x = i + 1; x < els.length && x < i + 40; x++) {
        const e = els[x]!;
        if (e.start < el.end) continue;
        if (e.tag === "blockquote") {
          if (textPos(d, e.start) <= textPos(d, el.end) + 1 && nachsteNichtLeer(z, E, zeileAb(z, textPos(d, e.start))) < 0) next = x;
          break;
        }
        if (textPos(d, e.start) > textPos(d, el.end) + 1) break;
      }
      if (next < 0) return null;
      const bqEl = els[next]!;
      const ki = kopfAusZeilenbereich(c, L, E, 0);
      return containerTyp(c, b, L, el.start, E, bqEl.openEnd, bqEl, [next], ki, "thunderbird");
    }
    case "mozfwd":
    case "yahoo":
    case "gmx": {
      const f = fuehrung(c, L, E, 0);
      if (art === "gmx" && !f) return null;
      const kopfBis = f ? f.bis : L;
      const ki = kopfAusZeilenbereich(c, L, kopfBis, 0);
      if (art === "mozfwd") ki.weiter = true;
      return containerTyp(c, b, L, el.start, kopfBis, f ? lineSrc(c, b, kopfBis) : el.openEnd, el, [i], ki, art === "mozfwd" ? "thunderbird" : art === "yahoo" ? "yahoo" : "gmx-webde");
    }
    case "cite":
    case "bq": {
      const gmailBq = /(?:^|\s)gmail_quote(?:\s|$)/.test(el.cls.toLowerCase());
      // iOS: erster Blockquote enthält nur den Zitatkopf, der zweite den Inhalt
      if (art === "cite") {
        const nz = [] as number[];
        for (let x = L; x < E && nz.length < 4; x++) if (!leer(z, x)) nz.push(x);
        if (nz.length >= 1 && nz.length <= 3 && z.flags[nz[nz.length - 1]!]! & F_ATTR) {
          for (let x = i + 1; x < els.length && x < i + 30; x++) {
            const e = els[x]!;
            if (e.start < el.end) continue;
            if (e.tag === "blockquote" && e.type === "cite") {
              if (nachsteNichtLeer(z, E, zeileAb(z, textPos(d, e.start))) < 0) {
                const ki = kopfAusZeilenbereich(c, L, E, 0);
                const r = containerTyp(c, b, L, el.start, E, e.openEnd, e, [i, x], ki, "apple");
                if (r) return r;
              }
              break;
            }
            if (textPos(d, e.start) > textPos(d, el.end) + 2) break;
          }
        }
      }
      const a = zitatkopfVor(c, L, b.von, 0);
      if (a >= 0) {
        const ki = kopfAusZeilenbereich(c, a, L, 0);
        return containerTyp(c, b, a, lineSrc(c, b, a), L, el.openEnd, el, [i], ki, gmailBq ? "gmail" : art === "cite" ? "apple" : "unbekannt"); // i18n-ignore (Kennung, kein UI-Text)
      }
      const f = fuehrung(c, L, E, 0);
      if (f) {
        const ki = kopfAusZeilenbereich(c, L, f.bis, 0);
        return containerTyp(c, b, L, el.start, f.bis, lineSrc(c, b, f.bis), el, [i], ki, gmailBq ? "gmail" : art === "cite" ? "apple" : "unbekannt"); // i18n-ignore (Kennung, kein UI-Text)
      }
      if (art === "bq") return null;
      return containerTyp(c, b, L, el.start, L, el.openEnd, el, [i], { kopf: { to: [], cc: [] }, zeilen: [], text: "", weiter: false, trenn: "", trennArt: "" }, "apple");
    }
  }
  return null;
}

// ---------------------------------------------------------------- Textmuster

interface GtBlock {
  end: number;
  zeilen: number;
  tief: boolean;
}

function gtBlock(c: Ctx, b: Bereich, i: number): GtBlock {
  const z = c.z;
  let last = i;
  let n = 0;
  let tief = false;
  for (let j = i; j < b.bis; j++) {
    if (z.q[j]! > b.k) {
      last = j;
      n++;
      if (z.q[j]! > b.k + 1) tief = true;
    } else if (!leer(z, j)) {
      // Fortsetzung eines umbrochenen Verweises („> View ticket (http://x/action“ / „_nonce=3dd518)“): kurz, ohne
      // Leerzeichen, direkt nach einer Zitatzeile und vor einer weiteren
      const s = inhalt(z, j);
      const nachher = nachsteNichtLeer(z, j + 1, Math.min(b.bis, j + 3));
      if (last === j - 1 && s.length <= 80 && !/\s/.test(s) && /[/=_?&)]/.test(s) && (nachher < 0 || z.q[nachher]! > b.k)) {
        last = j;
        continue;
      }
      // Anhangzeilen nach dem Zitat („- AGREEMT.DOC“, „<<AGREEMT.DOC>>“, „(See attached file: x.htm)“): gehören zum Zitat
      if (last >= i) {
        let y = j;
        let nurAnhang = true;
        let zahl = 0;
        for (; y < b.bis && zahl <= 6; y++) {
          if (leer(z, y)) continue;
          zahl++;
          if (!ANHANG.test(inhalt(z, y))) {
            nurAnhang = false;
            break;
          }
        }
        if (nurAnhang && zahl > 0 && zahl <= 6) {
          last = y - 1;
          while (last > j && leer(z, last)) last--;
          break;
        }
      }
      // vom Programm umbrochene lange Zitatzeile: Rest der Zeile ohne „>“, danach geht das Zitat weiter
      const vorLaenge = z.end[j - 1]! - z.inh[j - 1]!;
      if (last === j - 1 && vorLaenge >= 60 && s.length <= 80 && j + 1 < b.bis && z.q[j + 1]! > b.k) {
        last = j;
        continue;
      }
      break;
    }
  }
  return { end: last + 1, zeilen: n, tief };
}

function musterKandidat(c: Ctx, b: Bereich, limit: number, betreff: string | undefined): Kand | null {
  const z = c.z;
  let inline = false;
  for (let i = b.von; i < limit; i++) {
    const f = z.flags[i]!;
    if (z.q[i]! > b.k) {
      const g = gtBlock(c, b, i);
      const rest: Bereich = { von: g.end, bis: b.bis, k: b.k, html: b.html, sVon: lineSrc(c, b, g.end), sBis: b.sBis };
      const ra = restArt(c, rest);
      if (ra === "inhalt") inline = true;
      else if (!inline && (kopfDarueber(c, b, i) >= 0 || g.zeilen >= 2 || g.tief)) {
        const kd = kopfDarueber(c, b, i);
        if (kd >= 0) {
          const ki = kopfAusZeilenbereich(c, kd, i, b.k);
          return {
            zeile: kd,
            sCut: lineSrc(c, b, kd),
            kopfBis: i,
            inhalt: { von: i, bis: g.end, k: b.k + 1, html: false, sVon: 0, sBis: 0 },
            rest: ra === "leer" ? undefined : rest,
            restArt: ra,
            art: "antwort",
            stil: stilFuer(ki, false, "gt-zitat"),
            basis: "muster",
            kopf: ki.kopf,
          };
        }
        const innen = zitatkopfImBlock(c, b, i, g);
        if (innen) return { ...innen, rest: ra === "leer" ? undefined : rest, restArt: ra };
        return {
          zeile: i,
          sCut: lineSrc(c, b, i),
          kopfBis: i,
          inhalt: { von: i, bis: g.end, k: b.k + 1, html: false, sVon: 0, sBis: 0 },
          rest: ra === "leer" ? undefined : rest,
          restArt: ra,
          art: "antwort",
          stil: "gt-zitat",
          basis: "muster",
          kopf: { to: [], cc: [] },
        };
      }
      i = g.end - 1;
      continue;
    }
    if (f & 1 /* leer */ || z.q[i] !== b.k) continue;
    if (f & F_TRENN) {
      const r = trennKandidat(c, b, i, betreff);
      if (r) return r;
    }
    if (f & F_ATTR) {
      const r = attrKandidat(c, b, i, inline);
      if (r) return r;
    }
    if (f & F_KOPF) {
      const r = kopfKandidat(c, b, i, betreff);
      if (r) return r;
    }
  }
  return null;
}

/** Kopfzeilen (Von/Datum, auch eine einzelne „Von:“-Zeile) direkt über einem „>“-Block; -1 = keine */
function kopfDarueber(c: Ctx, b: Bereich, i: number): number {
  const z = c.z;
  let x = i - 1;
  while (x >= b.von && leer(z, x) && x >= i - 2) x--;
  // Fortsetzung der Adresse („From : John Doe“ / „<john@example.com>“)
  if (x >= b.von && !leer(z, x) && z.q[x] === b.k && !(z.flags[x]! & F_KOPF) && /^<?[^\s<>]+@[^\s<>]+>?\]?$/.test(inhalt(z, x))) x--;
  if (x < b.von || leer(z, x) || z.q[x] !== b.k || !(z.flags[x]! & F_KOPF)) return -1;
  let a = x;
  while (a - 1 >= b.von && !leer(z, a - 1) && z.q[a - 1] === b.k && z.flags[a - 1]! & F_KOPF && x - a < 8) a--;
  const kb = kopfBlock(c, a, i, b.k);
  if (!kb) return -1;
  const f = felder(kb);
  if (!f.has("von") && !f.has("datum")) return -1; // i18n-ignore (Kennung, kein UI-Text)
  // eine einzelne Kopfzeile nur mit Adresse bzw. Name in Kopf-Form, davor Leerzeile
  const p = vorigeNichtLeer(z, a, b.von);
  if (p >= 0 && p === a - 1) return -1;
  return a;
}

/** iOS: „> Am … schrieb …:“ – der Zitatkopf steht als erste Zeile im „>“-Block */
function zitatkopfImBlock(c: Ctx, b: Bereich, i: number, g: GtBlock): Kand | null {
  const z = c.z;
  const k1 = b.k + 1;
  const j = nachsteNichtLeer(z, i, g.end);
  if (j < 0 || z.q[j] !== k1) return null;
  if (z.flags[j]! & F_TRENN && trennVon(z, j) !== "unterstrich") {
    // „> Begin forwarded message:“ / „> From: …“: die ganze Weiterleitung steht im Zitat
    const n = nachsteNichtLeer(z, j + 1, Math.min(g.end, j + 4));
    const kb = n >= 0 && z.q[n] === k1 && z.flags[n]! & F_KOPF ? kopfBlock(c, n, g.end, k1) : null;
    const kopfBis = kb ? kb.bis : j + 1;
    const ki = kopfAusZeilenbereich(c, j, kopfBis, k1);
    const art = trennVon(z, j);
    return {
      zeile: i,
      sCut: lineSrc(c, b, i),
      kopfBis,
      kopfK: k1,
      inhalt: { von: kopfBis, bis: g.end, k: k1, html: false, sVon: 0, sBis: 0 },
      art: art === "weiter" || art === "lotus" ? "weiterleitung" : "antwort", // i18n-ignore (Kennung, kein UI-Text)
      stil: stilFuer(ki, false, "unbekannt"), // i18n-ignore (Kennung, kein UI-Text)
      basis: "muster",
      kopf: ki.kopf,
    };
  }
  for (let a = j; a < Math.min(g.end, j + 3); a++) {
    if (leer(z, a) || z.q[a] !== k1) return null;
    if (z.flags[a]! & F_ATTR) {
      const t = verbunden(z, j, a + 1);
      if (t.length > 400 || !(starkerZitatkopf(t) || beginntWieZitatkopf(inhalt(z, j)))) return null;
      const s0 = stilAusZitatkopf(t);
      return {
        zeile: i,
        sCut: lineSrc(c, b, i),
        kopfBis: a + 1,
        kopfK: k1,
        inhalt: { von: a + 1, bis: g.end, k: k1, html: false, sVon: 0, sBis: 0 },
        art: "antwort",
        stil: s0 === "unbekannt" ? "gt-zitat" : s0,
        basis: "muster",
        kopf: kopfAusZitatkopf(t),
      };
    }
  }
  return null;
}

function trennKandidat(c: Ctx, b: Bereich, i: number, betreff: string | undefined): Kand | null {
  const z = c.z;
  const art = trennVon(z, i)!;
  let n = nachsteNichtLeer(z, i + 1, Math.min(b.bis, i + 10));
  let kopfBis = i + 1;
  let ok = art !== "unterstrich";
  if (n >= 0 && z.q[n] === b.k) {
    if (z.flags[n]! & F_KOPF) {
      const kb = kopfBlock(c, n, b.bis, b.k);
      if (kb) {
        kopfBis = kb.bis;
        if (art === "unterstrich") ok = kopfLocker(kb);
      }
    } else if (art !== "unterstrich") {
      // Lotus/Enron: Firmenzeile, Name und Datum in eigenen Zeilen (auch mit Leerzeilen dazwischen), dann To:/cc:/Subject:
      let kurz = 0;
      for (let x = n; x < Math.min(b.bis, n + 8); x++) {
        if (leer(z, x)) continue;
        if (z.q[x] !== b.k) break;
        if (z.flags[x]! & F_KOPF && x > n) {
          const kb = kopfBlock(c, x, b.bis, b.k);
          if (kb && felder(kb).has("betreff")) kopfBis = kb.bis;
          break;
        }
        if (inhalt(z, x).length > 90 || ++kurz > 3) break;
      }
    }
  }
  // umbrochene Lotus-Trennzeile: die Fortsetzung („12:20 PM ------“) gehört zum Kopf
  if (art === "lotus" && kopfBis === i + 1 && i + 1 < b.bis && /^.{0,60}-{3,}$/.test(inhalt(z, i + 1)) && !(z.flags[i + 1]! & F_TRENN)) kopfBis = i + 2;
  if (!ok) return null;
  if (n >= 0 && z.q[n] === b.k + 1 && z.flags[n]! & F_KOPF && art !== "unterstrich") {
    const g = gtBlock(c, b, n);
    const kb = kopfBlock(c, n, g.end, b.k + 1);
    const rest: Bereich = { von: g.end, bis: b.bis, k: b.k, html: b.html, sVon: lineSrc(c, b, g.end), sBis: b.sBis };
    const ra = restArt(c, rest);
    if (kb && ra !== "inhalt") {
      const ki = kopfAusZeilenbereich(c, i, kb.bis, b.k + 1);
      return {
        zeile: i,
        sCut: lineSrc(c, b, i),
        kopfBis: kb.bis,
        kopfK: b.k + 1,
        inhalt: { von: kb.bis, bis: g.end, k: b.k + 1, html: false, sVon: 0, sBis: 0 },
        rest: ra === "leer" ? undefined : rest,
        restArt: ra,
        art: art === "weiter" || art === "lotus" || istWeiterBetreff(betreff) ? "weiterleitung" : "antwort", // i18n-ignore (Kennung, kein UI-Text)
        stil: stilFuer(ki, false, "unbekannt"), // i18n-ignore (Kennung, kein UI-Text)
        basis: "muster",
        kopf: ki.kopf,
      };
    }
    // nur eigener Text unter dem zitierten Verlauf (GMX: Trennzeile, „> Datum:/Von:“, „>“-Zitat, darunter die Antwort),
    // nichts darüber: Untenantwort – nicht trennen, sonst verschwände die ganze Antwort im eingebetteten Teil
    if (kb && ra === "inhalt" && vorigeNichtLeer(z, i, b.von) < 0) return null;
  }
  const k = kopfTyp(c, b, i, lineSrc(c, b, i), kopfBis, null, "muster", art === "unterstrich", betreff, "unbekannt"); // i18n-ignore (Kennung, kein UI-Text)
  if (art === "weiter" || art === "lotus") k.art = "weiterleitung"; // i18n-ignore (Kennung, kein UI-Text)
  if (n >= 0 && z.q[n] === b.k + 1 && z.flags[n]! & F_KOPF && !k.kopf.from) {
    // Einleitung, darunter „> From: …“, danach eigener Text: Kopf auslesen, Zeilen bleiben im Inhalt (nichts doppelt)
    const kb = kopfBlock(c, n, b.bis, b.k + 1);
    if (kb && kopfLocker(kb)) {
      k.kopf = kopfAusZeilen(kb.zeilen);
      k.stil = stilFuer({ kopf: k.kopf, zeilen: kb.zeilen, text: "", weiter: k.art === "weiterleitung", trenn: inhalt(z, i), trennArt: art }, false, "unbekannt"); // i18n-ignore (Kennung, kein UI-Text)
    }
  }
  if (n >= 0 && kopfBis > n + 1 && !(z.flags[n]! & F_KOPF)) {
    // Lotus: Zeilen vor To:/cc:/Subject: – „Name“ + „Datum“ bzw. „Name <x@y> 03/20/2001 01:19 PM“; Firmenzeilen davor
    const kz: string[] = [];
    for (let x = n; x < kopfBis && !(z.flags[x]! & F_KOPF); x++) if (!leer(z, x) && !/^.{0,60}-{3,}$/.test(inhalt(z, x)) && !/^(?:please respond to|sent by:)/i.test(inhalt(z, x))) kz.push(inhalt(z, x));
    const lv = lotusVon(kz.slice(-2));
    if (!k.kopf.from && lv.from) k.kopf.from = lv.from;
    if (!k.kopf.date && lv.date) k.kopf.date = lv.date;
  }
  return k;
}

function attrKandidat(c: Ctx, b: Bereich, i: number, inline: boolean): Kand | null {
  const z = c.z;
  const a = zitatkopfAnfang(c, i, b.von, b.k);
  const t = verbunden(z, a, i + 1);
  if (t.length > 400) return null;
  // eigener Text vor dem Zitatkopf in derselben Zeile: nicht trennen (der Text gehörte sonst zum Kopf)
  if (zitatkopfMittenInZeile(inhalt(z, a))) return null;
  let j = nachsteNichtLeer(z, i + 1, b.bis);
  while (j >= 0 && z.q[j] === b.k && /^\[(?:\.\.\.|…|snip|schnipp|gekürzt|\.\.\. ?)\]$/i.test(inhalt(z, j))) j = nachsteNichtLeer(z, j + 1, b.bis);
  const stil0 = stilAusZitatkopf(t);
  if (j >= 0 && z.q[j]! > b.k) {
    if (inline) return null;
    const g = gtBlock(c, b, j);
    const rest: Bereich = { von: g.end, bis: b.bis, k: b.k, html: b.html, sVon: lineSrc(c, b, g.end), sBis: b.sBis };
    const ra = restArt(c, rest);
    if (ra === "inhalt") return null;
    return {
      zeile: a,
      sCut: lineSrc(c, b, a),
      kopfBis: i + 1,
      inhalt: { von: i + 1, bis: g.end, k: b.k + 1, html: false, sVon: 0, sBis: 0 },
      rest: ra === "leer" ? undefined : rest,
      restArt: ra,
      art: "antwort",
      stil: stil0 === "unbekannt" ? "gt-zitat" : stil0,
      basis: "muster",
      kopf: kopfAusZitatkopf(t),
    };
  }
  if (!starkerZitatkopf(t)) return null;
  // Zitat ohne „>“ und kein eigener Text darüber: wo das Zitat endet, ist nicht bestimmbar (oft Untenantwort mit
  // verlorenen Zitatzeichen) – nicht trennen, sonst verschwände die Antwort im Zitat
  if (vorigeNichtLeer(z, a, b.von) < 0) return null;
  // „[...]“/„[snip]“ vor dem Zitat bzw. Zitat und eigener Text im Wechsel darunter: Inline-Antwort, nicht trennen
  let gtGesehen = false;
  for (let y = i + 1; y < b.bis; y++) {
    if (leer(z, y)) continue;
    if (z.q[y]! > b.k) gtGesehen = true;
    else if (gtGesehen) return null;
  }
  return {
    zeile: a,
    sCut: lineSrc(c, b, a),
    kopfBis: i + 1,
    inhalt: { von: i + 1, bis: b.bis, k: b.k, html: b.html, sVon: lineSrc(c, b, i + 1), sBis: b.sBis },
    art: "antwort",
    stil: stil0,
    basis: "muster",
    kopf: kopfAusZitatkopf(t),
  };
}

function kopfKandidat(c: Ctx, b: Bereich, i: number, betreff: string | undefined): Kand | null {
  const z = c.z;
  const feld = feldVon(z, i);
  if (feld !== "von" && feld !== "datum" && feld !== "betreff" && feld !== "an") return null;
  const kb = kopfBlock(c, i, b.bis, b.k);
  if (!kb) return null;
  const p = vorigeNichtLeer(z, i, b.von);
  const leerDavor = i === b.von || p < 0 || p < i - 1 || !!(z.flags[p]! & (F_ZIER | F_MOBIL | F_SIG));
  if (kopfFrei(kb, leerDavor)) {
    // „------------------------------“ direkt über dem Kopf (Outlook-Klartext) gehört zum Kopf
    const start = p >= 0 && p >= i - 2 && z.flags[p]! & F_ZIER && z.q[p] === b.k ? p : i;
    return kopfTyp(c, b, start, lineSrc(c, b, start), kb.bis, null, "muster", false, betreff, "unbekannt"); // i18n-ignore (Kennung, kein UI-Text)
  }
  // Lotus Notes: „Name“ / „Datum“ in eigenen Zeilen, dann To:/cc:/Subject: (ohne From:)
  const f = felder(kb);
  if (!f.has("von") && f.has("an") && f.has("betreff") && feld === "an") { // i18n-ignore (Kennung, kein UI-Text)
    // Spaltensatz: „Firma  From:  Name   10/23/2001 07:21 PM“ (Datum ggf. in der Folgezeile), dazwischen Leerzeilen
    const oben: number[] = [];
    for (let x = i - 1; x >= b.von && x >= i - 9 && oben.length < 4; x--) {
      if (leer(z, x)) continue;
      if (z.q[x] !== b.k || inhalt(z, x).length > 200) break;
      oben.unshift(x);
    }
    const vonZeile = oben.find((x) => /(?:^|\s)From:\s+\S/.test(inhalt(z, x)));
    if (vonZeile !== undefined) {
      // Firmenzeile direkt darüber gehört dazu, wenn sie wie die Kopfspalten eingerückt ist
      const vor = oben[oben.indexOf(vonZeile) - 1];
      const start = vor !== undefined && /^[ \t]/.test(z.text.slice(z.start[vor]!, z.end[vor]!)) && /^[^:]{2,60}$/.test(inhalt(z, vor)) ? vor : vonZeile;
      const k = kopfTyp(c, b, start, lineSrc(c, b, start), kb.bis, null, "muster", false, betreff, "lotus");
      k.stil = "lotus";
      const fromText = inhalt(z, vonZeile).replace(/^.*?(?:^|\s)From:\s+/, "").trim();
      const datumZeile = oben.find((x) => x > vonZeile && /^\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}/.test(inhalt(z, x)));
      const lv = lotusVon(datumZeile !== undefined ? [fromText, inhalt(z, datumZeile)] : [fromText]);
      k.kopf.from = lv.from ?? parseAdresse(fromText.replace(/\s{2,}.*$/, "")) ?? undefined;
      if (lv.date) k.kopf.date = lv.date;
      // An/Cc/Betreff stehen im To-Block (die „From:“-Zeile darüber ist ein eigener, kurzer Block)
      const tb = kopfAusZeilen(kb.zeilen);
      k.kopf.to = tb.to;
      k.kopf.cc = tb.cc;
      if (tb.subject) k.kopf.subject = tb.subject;
      return k;
    }
  }
  if (!f.has("von") && f.has("an") && f.has("betreff") && (feld === "an" || feld === "datum")) { // i18n-ignore (Kennung, kein UI-Text)
    const dz = vorigeNichtLeer(z, i, Math.max(b.von, i - 2));
    if (dz >= 0 && dz === i - 1 && /\d{1,4}[./-]\d{1,2}[./-]\d{2,4}\s+\d{1,2}:\d{2}/.test(inhalt(z, dz)) && inhalt(z, dz).length <= 140) {
      const allein = /^\d{1,2}\/\d{1,2}\/\d{2,4}\s+\d{1,2}:\d{2}(?::\d{2})?\s*(?:AM|PM)?$/i.test(inhalt(z, dz));
      const nz = allein && dz - 1 >= b.von && !leer(z, dz - 1) && inhalt(z, dz - 1).length <= 80 ? dz - 1 : dz;
      const k = kopfTyp(c, b, nz, lineSrc(c, b, nz), kb.bis, null, "muster", false, betreff, "lotus");
      k.stil = "lotus";
      const lv = lotusVon(nz < dz ? [inhalt(z, nz), inhalt(z, dz)] : [inhalt(z, dz)]);
      if (lv.from) k.kopf.from = lv.from;
      if (lv.date) k.kopf.date = lv.date;
      return k;
    }
  }
  return null;
}

// ---------------------------------------------------------------- Signatur und Hinweis

function findeHinweis(c: Ctx, ab: number, bis: number, k: number): number {
  const z = c.z;
  let x = bis;
  let start = -1;
  let echt = false;
  let zeilenZahl = 0;
  while (x > ab) {
    let p = x;
    while (p > ab && !leer(z, p - 1) && z.q[p - 1] === k) p--;
    if (p === x) break;
    const text = verbunden(z, p, x, 700);
    const zier = /^[-_*=~#. ]+$/.test(text);
    if (istListenFuss(text)) {
      zeilenZahl += x - p;
      start = p;
      // Signatur/Gruß und Listenfuß im selben Absatz: der Fuß beginnt an seiner Zier- bzw. Trennzeile („--“ vor
      // „View this message in context“); was davor im Absatz steht, gehört nicht zum Hinweis
      for (let y = p + 1; y < x; y++) if (z.flags[y]! & (F_ZIER | F_SIG) && istListenFuss(verbunden(z, y, x, 700))) start = y;
      echt = true;
      if (start > p) break;
      x = p;
      while (x > ab && leer(z, x - 1)) x--;
      continue;
    }
    // ein Absatz mit Grußformel, Signaturtrenner oder Handy-Signatur ist nie ein Rechtshinweis
    // Signatur und Hinweis im selben Absatz, getrennt durch „--“: der Hinweis beginnt an diesem Trenner
    let teilung = -1;
    for (let y = Math.max(p + 1, x - 60); y < x - 1; y++) if (z.flags[y]! & F_SIG && istHinweis(verbunden(z, y + 1, x, 700))) teilung = y;
    if (teilung >= 0) {
      start = teilung;
      echt = true;
      break;
    }
    let fremd = false;
    // „--“ als erste Zeile trennt nur den Hinweis ab; sonst gehört ein Absatz mit Gruß/Trenner nie zum Hinweis
    for (let y = p; y < x; y++) if (z.flags[y]! & (F_GRUSS | F_SIG | F_MOBIL) && !(y === p && z.flags[y]! & F_SIG && x - p > 1)) fremd = true;
    if (fremd || (!zier && !istHinweis(text.slice(0, 400)))) break;
    if (!zier) {
      // eigener Text mit „vertraulich“ ist kein Hinweis: nur am Ende nach Signatur/Gruß/Zierzeile oder eindeutig
      const davor = vorigeNichtLeer(z, p, ab);
      const eindeutig = /^(?:disclaimer|haftungsausschluss|vertraulichkeitshinweis|confidentiality notice|datenschutzhinweis|legal notice|rechtlicher hinweis)/i.test(text) || (text.match(/vertraulich|confidential|intended recipient|empfänger|adressat|privileged|prohibited|unbefugt|irrtümlich|in error|disclos|weitergabe/gi)?.length ?? 0) >= 2;
      let nachSig = false;
      for (let y = davor, n = 0; y >= ab && n < 15; y--) {
        if (leer(z, y)) continue;
        n++;
        if (z.flags[y]! & (F_GRUSS | F_SIG | F_ZIER | F_MOBIL) || signalZahl(inhalt(z, y)) > 0) {
          nachSig = true;
          break;
        }
      }
      if (!eindeutig && !nachSig) break;
      echt = true;
    }
    zeilenZahl += x - p;
    if (zeilenZahl > 80) break;
    start = p;
    // Kontaktzeilen und Hinweis im selben Absatz, getrennt durch eine Zierzeile: der Hinweis beginnt danach
    for (let y = p; y < x - 1; y++) {
      if (z.flags[y]! & F_ZIER && !istHinweis(verbunden(z, p, y, 700)) && istHinweis(verbunden(z, y + 1, x, 700))) {
        start = y;
        break;
      }
    }
    x = p;
    while (x > ab && leer(z, x - 1)) x--;
  }
  return echt ? start : -1;
}

function findeSigTrenner(c: Ctx, ab: number, ende: number, k: number, eigenVon: number): number {
  const z = c.z;
  for (let x = ende - 1; x >= ab; x--) {
    if (!(z.flags[x]! & F_SIG) || z.q[x] !== k) continue;
    let n = 0;
    for (let y = x + 1; y < ende; y++) if (!leer(z, y)) n++;
    if (n === 0) continue;
    if (n > 25) return -1;
    const roh = z.text.slice(z.inh[x]!, z.end[x]!);
    const vorher = vorigeNichtLeer(z, x, eigenVon) >= 0;
    if (!roh.startsWith("-- ") && (!vorher || n > 12)) return -1;
    return x;
  }
  return -1;
}

function grussSignatur(c: Ctx, ab: number, ende: number, k: number): number {
  const z = c.z;
  let g = -1;
  for (let x = ende - 1, n = 0; x >= ab; x--) {
    if (leer(z, x)) continue;
    if (z.q[x] !== k) break;
    if (++n > 25) break;
    if (z.flags[x]! & F_GRUSS) {
      g = x;
      break;
    }
  }
  if (g < 0) return -1;
  const nz: number[] = [];
  for (let x = g + 1; x < ende; x++) if (!leer(z, x)) nz.push(x);
  if (nz.length < 2 || nz.length > 20) return -1;
  let sig = 0;
  let kontakt = 0;
  for (const x of nz) {
    const s = inhalt(z, x);
    if (PROSA(s)) return -1;
    sig += signalZahl(s);
    if (kontaktSignal(s)) kontakt++;
  }
  // Verweise allein („[1] - https://…“) machen keinen Signaturblock: mindestens eine Kontaktzeile
  if (sig < 2 || kontakt < 1) return -1;
  // Vorname allein nach dem Gruß, dann Leerzeile, dann der Signaturblock: der Vorname bleibt im eigenen Text
  const s = nz[0]!;
  let p = s;
  while (p < ende && !leer(z, p)) p++;
  const erster = nz.filter((x) => x < p);
  if (erster.length <= 2 && erster.every((x) => signalZahl(inhalt(z, x)) === 0 && inhalt(z, x).length <= 40)) {
    const s2 = nachsteNichtLeer(z, p, ende);
    if (s2 >= 0) {
      let rest = 0;
      for (const x of nz) if (x >= s2) rest += signalZahl(inhalt(z, x));
      if (rest >= 2) return s2;
    }
  }
  return s;
}

function sigElement(c: Ctx, e: Bereich, ab: number, ende: number): { zeile: number; src: number } | null {
  const d = c.dok!;
  const z = c.z;
  const els = d.els;
  for (let i = ersterEl(els, e.sVon); i < els.length; i++) {
    const el = els[i]!;
    if (el.start >= e.sBis) break;
    if (!istSigEl(el)) continue;
    const [L, E] = elZeilen(c, el);
    if (L < ab || L >= ende) continue;
    if (nachsteNichtLeer(z, Math.max(E, L + 1), ende) >= 0) continue;
    return { zeile: L, src: el.start };
  }
  return null;
}

function teil(c: Ctx, von: number, bis: number, k: number, html: boolean, sVon: number, sBis: number): Teil {
  const t: Teil = { text: zeilenText(c.z, von, bis, k) };
  if (html && c.dok) t.html = c.dok.src.slice(sVon, Math.max(sVon, sBis));
  return t;
}

interface Endteile {
  eigen: Teil;
  signatur?: Teil;
  hinweis?: Teil;
  sigStruktur: boolean;
}

function endteile(c: Ctx, e: Bereich, kand: Kand | null): Endteile {
  const z = c.z;
  const k = e.k;
  let bis = e.bis;
  while (bis > e.von && leer(z, bis - 1)) bis--;
  let ab = e.von;
  for (let x = e.von; x < bis; x++) if (z.q[x]! > k) ab = x + 1;
  const restSig = kand?.restArt === "signatur";
  const restHin = kand?.restArt === "hinweis";
  const hinVon = restHin ? -1 : findeHinweis(c, ab, bis, k);
  const sigEnde = hinVon >= 0 ? hinVon : bis;
  let sigVon = -1;
  let sigSrc = -1;
  let sigStruktur = false;
  if (!restSig) {
    if (e.html && c.dok && k === 0) {
      const s = sigElement(c, e, ab, sigEnde);
      if (s) {
        sigVon = s.zeile;
        sigSrc = s.src;
        sigStruktur = true;
      }
    }
    const t = findeSigTrenner(c, ab, sigEnde, k, e.von);
    if (t >= 0 && (sigVon < 0 || t <= sigVon)) {
      sigVon = t;
      sigSrc = -1;
      sigStruktur = false;
    }
    if (sigVon < 0) {
      const m = vorigeNichtLeer(z, sigEnde, ab);
      if (m >= 0 && z.flags[m]! & F_MOBIL && z.q[m] === k) {
        sigVon = m;
        const m2 = vorigeNichtLeer(z, m, ab);
        if (m2 >= 0 && z.flags[m2]! & F_MOBIL) sigVon = m2;
        // Strichzeile direkt über der Handy-Signatur („-----“ / „Sent from my BlackBerry …“)
        if (sigVon > ab && z.q[sigVon - 1] === k && /^-{3,80}$/.test(inhalt(z, sigVon - 1))) sigVon--;
      }
    }
    if (sigVon < 0 && hinVon > ab && !leer(z, hinVon - 1)) {
      // Forums-Signatur („-----“ + Gruß/Motto) im selben Absatz direkt vor dem abgetrennten Fuß (Nabble u. ä.)
      let y = hinVon - 1;
      while (y > ab && !leer(z, y - 1) && hinVon - y < 8) y--;
      if (y < hinVon - 1 && z.q[y] === k && /^-{3,6}$/.test(inhalt(z, y)) && (y === ab || leer(z, y - 1))) sigVon = y;
    }
    // Strichzeile als Absatzanfang direkt vor „-- “ gehört zur Signatur
    if (sigVon > ab && !sigStruktur && /^-{3,6}$/.test(inhalt(z, sigVon - 1)) && z.q[sigVon - 1] === k && (sigVon - 1 === ab || leer(z, sigVon - 2))) sigVon--;
    if (sigVon < 0) sigVon = grussSignatur(c, ab, sigEnde, k);
    if (sigVon < 0) {
      // PGP-Signaturblock am Ende („-----BEGIN PGP SIGNATURE-----“ … „-----END PGP SIGNATURE-----“)
      const l = vorigeNichtLeer(z, sigEnde, ab);
      if (l >= 0 && /^-----END PGP SIGNATURE-----$/.test(inhalt(z, l))) {
        for (let y = l - 1; y >= ab && y >= l - 40; y--) {
          if (/^-----BEGIN PGP SIGNATURE-----$/.test(inhalt(z, y))) {
            sigVon = y;
            break;
          }
        }
      }
    }
  }
  const html = e.html && !!c.dok;
  const eigenEnde = sigVon >= 0 ? sigVon : hinVon >= 0 ? hinVon : e.bis;
  const sEigenEnde = sigVon >= 0 ? (sigSrc >= 0 ? sigSrc : lineSrc(c, e, sigVon)) : hinVon >= 0 ? lineSrc(c, e, hinVon) : e.sBis;
  const sHin = hinVon >= 0 ? lineSrc(c, e, hinVon) : e.sBis;
  const out: Endteile = { eigen: teil(c, e.von, eigenEnde, k, html, e.sVon, sEigenEnde), sigStruktur };
  if (sigVon >= 0) out.signatur = teil(c, sigVon, hinVon >= 0 ? hinVon : e.bis, k, html, sEigenEnde, sHin);
  if (hinVon >= 0) out.hinweis = teil(c, hinVon, e.bis, k, html, sHin, e.sBis);
  if (kand?.rest && (restSig || restHin)) {
    const r = kand.rest;
    const t = teil(c, r.von, r.bis, r.k, r.html && !!c.dok, r.sVon, r.sBis);
    if (restSig) out.signatur = t;
    else out.hinweis = t;
  }
  return out;
}

// ---------------------------------------------------------------- Zerlegen

function zerlegeBereich(c: Ctx, b: Bereich, tiefe: number, betreff: string | undefined, schnitt?: { v: number | null }): Zerlegung {
  let kand: Kand | null = null;
  if (tiefe < MAX_TIEFE && b.von < b.bis) {
    const s = b.html && c.dok && b.k === 0 ? strukturKandidat(c, b, betreff) : null;
    const m = musterKandidat(c, b, s ? s.zeile : b.bis, betreff);
    kand = m ?? s;
  }
  let eingebettet: Eingebettet | null = null;
  let eigenB = b;
  if (kand) {
    for (const v of kand.verbraucht ?? []) c.verbraucht.add(v);
    eigenB = { ...b, bis: kand.zeile, sBis: b.html ? kand.sCut : b.sBis };
    if (schnitt) schnitt.v = b.html ? kand.sCut : c.z.start[kand.zeile]!;
    const inhalt = zerlegeBereich(c, kand.inhalt, tiefe + 1, kand.kopf.subject ?? betreff);
    eingebettet = { art: kand.art, stil: kand.stil, kopf: kand.kopf, kopfRoh: zeilenText(c.z, kand.zeile, kand.kopfBis, kand.kopfK ?? b.k), inhalt };
  }
  const et = endteile(c, eigenB, kand);
  const z: Zerlegung = {
    eigen: et.eigen,
    eingebettet,
    basis: kand ? kand.basis : et.signatur || et.hinweis ? (et.sigStruktur ? "struktur" : "muster") : "keine", // i18n-ignore (Kennung, kein UI-Text)
    diag: { stile: eingebettet ? [eingebettet.stil, ...eingebettet.inhalt.diag.stile] : [], tiefe: eingebettet ? 1 + eingebettet.inhalt.diag.tiefe : 0, ms: 0 },
  };
  if (et.signatur) z.signatur = et.signatur;
  if (et.hinweis) z.hinweis = et.hinweis;
  return z;
}

const jetzt = () => (typeof performance !== "undefined" && performance.now ? performance.now() : Date.now());

/** Zerlegung mit Schnittstelle der direkt eingebetteten Nachricht */
export function zerlegeIntern(e: { html?: string; text?: string; subject?: string }): Intern {
  const t0 = jetzt();
  const html = typeof e.html === "string" && e.html.length ? e.html : null;
  const dok = html !== null ? parseHtml(html) : null;
  const text = dok ? dok.text : typeof e.text === "string" ? e.text : "";
  const z = zeilen(text);
  const c: Ctx = { z, dok, verbraucht: new Set() };
  const b: Bereich = { von: 0, bis: z.n, k: 0, html: !!dok, sVon: 0, sBis: html?.length ?? 0 };
  const schnitt = { v: null as number | null };
  const out = zerlegeBereich(c, b, 0, e.subject, schnitt);
  out.diag.ms = Math.round((jetzt() - t0) * 100) / 100;
  return { z: out, schnitt: schnitt.v, dok, text };
}
