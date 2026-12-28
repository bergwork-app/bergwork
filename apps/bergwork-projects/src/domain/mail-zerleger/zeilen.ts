// Zeilenmodell: Der Text (Klartext der Mail bzw. aus dem HTML gewonnen) wird einmal in Zeilen zerlegt und jede Zeile
// einmal eingeordnet (Zitattiefe „>“, Kopfschlüssel, Trennzeile, Zitatkopf, Gruß, Handy-Signatur …). Der Zerleger
// arbeitet danach nur mit Zeilennummern und Tiefen – auch bei tief verschachtelten Ketten wird nichts neu gelesen.

import { GROUPWISE, beginntWieZitatkopf, endetWieZitatkopf, istGruss, istMobilSignatur, istSigTrenner, istZierzeile, kopfSchluessel, trennzeile, type KopfFeld, type TrennArt } from "./muster";

export const F_LEER = 1;
export const F_KOPF = 2;
export const F_TRENN = 4;
export const F_SIG = 8;
export const F_ATTR = 16;
export const F_MOBIL = 32;
export const F_GRUSS = 64;
export const F_ZIER = 128;

const FELDER: KopfFeld[] = ["von", "an", "cc", "bcc", "datum", "betreff", "sonst"]; // i18n-ignore (Kennung, kein UI-Text)
const TRENN: TrennArt[] = ["original", "weiter", "lotus", "unterstrich"];

export interface Zeilen {
  text: string;
  n: number;
  /** Zeile [start, end) ohne Zeilenumbruch und ohne „\r“ am Ende */
  start: Int32Array;
  end: Int32Array;
  /** Zitattiefe (Anzahl „>“ am Anfang) */
  q: Uint16Array;
  /** Beginn des Inhalts nach allen „>“ und Leerzeichen */
  inh: Int32Array;
  flags: Uint16Array;
  /** Kopffeld (Index in FELDER + 1), 0 = keins */
  feld: Uint8Array;
  /** Beginn des Kopfwerts (Textindex) */
  wert: Int32Array;
  trenn: Uint8Array;
}

const istLeer = (c: number) => c === 32 || c === 9 || c === 0xa0 || c === 0x202f || c === 0x200b || c === 0xfeff || c === 13 || c === 12 || c === 0x2007 || c === 0x3000;

/** normalisierter Inhalt einer Zeile ab `von` (höchstens 300 Zeichen, Leerraum vereinheitlicht, rechts gekürzt) */
export function norm(text: string, von: number, bis: number): string {
  const s = text.slice(von, Math.min(bis, von + 300));
  let sonder = false;
  for (let k = 0; k < s.length; k++) {
    const c = s.charCodeAt(k);
    if (c === 9 || (c >= 0xa0 && (c === 0xa0 || c === 0x202f || c === 0x2007 || c === 0x3000 || c === 0x200b || c === 0xfeff))) {
      sonder = true;
      break;
    }
  }
  if (!sonder) return s.trimEnd();
  return s.replace(/[\u00a0\u202f\t\u2007\u3000]/g, " ").replace(/[\u200b\ufeff]/g, "").trimEnd();
}

export function zeilen(text: string): Zeilen {
  let n = 1;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) n++;
  const start = new Int32Array(n);
  const end = new Int32Array(n);
  const q = new Uint16Array(n);
  const inh = new Int32Array(n);
  const flags = new Uint16Array(n);
  const feld = new Uint8Array(n);
  const wert = new Int32Array(n);
  const trenn = new Uint8Array(n);
  let pos = 0;
  for (let li = 0; li < n; li++) {
    let e = text.indexOf("\n", pos);
    if (e < 0) e = text.length;
    const s = pos;
    pos = e + 1;
    while (e > s && text.charCodeAt(e - 1) === 13) e--;
    start[li] = s;
    end[li] = e;
    // Zitatzeichen „>“ (auch „> > “)
    let i = s;
    let sp = 0;
    while (i < e && sp < 4 && istLeer(text.charCodeAt(i))) {
      i++;
      sp++;
    }
    let depth = 0;
    while (i < e && text.charCodeAt(i) === 62 && depth < 1000) {
      depth++;
      i++;
      while (i < e && istLeer(text.charCodeAt(i))) i++;
    }
    if (depth === 0) i = s;
    while (i < e && istLeer(text.charCodeAt(i))) i++;
    // GroupWise-Kopf „>>> X <x@y> 02/07/01 06:41AM >>>“ ist keine Zitatzeile
    if (depth >= 3 && e - s <= 260 && GROUPWISE.test(text.slice(s, e).trim())) {
      depth = 0;
      i = s;
      while (i < e && istLeer(text.charCodeAt(i))) i++;
    }
    // „…<test@example.com“ / „>:“ – umbrochene spitze Klammer, kein Zitatzeichen
    if (depth === 1 && li > 0 && e - i <= 14 && /^(?:[:：]|\p{L}{2,12}\s?[:：])$/u.test(text.slice(i, e).trim())) {
      const vor = text.slice(start[li - 1]!, end[li - 1]!);
      const lt = vor.lastIndexOf("<");
      if (lt >= 0 && vor.indexOf(">", lt) < 0) {
        depth = 0;
        i = s;
        while (i < e && istLeer(text.charCodeAt(i))) i++;
      }
    }
    q[li] = depth;
    inh[li] = i;
    if (i >= e) {
      flags[li] = F_LEER;
      continue;
    }
    const len = e - i;
    const c = norm(text, i, e);
    if (!c) {
      flags[li] = F_LEER;
      continue;
    }
    let f = 0;
    // Kopfschlüssel: Doppelpunkt in den ersten 40 Zeichen
    const colon = c.indexOf(":");
    const colon2 = colon < 0 ? c.indexOf("：") : colon;
    if (colon2 > 0 && colon2 < 40) {
      const k = kopfSchluessel(c);
      if (k) {
        f |= F_KOPF;
        feld[li] = FELDER.indexOf(k.feld) + 1;
        wert[li] = i + k.wert;
      }
    }
    if (len <= 260) {
      const t = trennzeile(c);
      if (t) {
        f |= F_TRENN;
        trenn[li] = TRENN.indexOf(t) + 1;
      }
    }
    if (len <= 8 && istSigTrenner(text.slice(i, e))) f |= F_SIG;
    const lastC = c.charCodeAt(c.length - 1);
    if ((lastC === 58 || lastC === 0xff1a || lastC === 62 || lastC === 45 || c.endsWith("wrote") || (c.charCodeAt(0) >= 48 && c.charCodeAt(0) <= 57 && len <= 100)) && endetWieZitatkopf(c.length >= 300 ? norm(text, Math.max(i, e - 300), e) : c)) f |= F_ATTR;
    if (len <= 120 && istMobilSignatur(c)) f |= F_MOBIL;
    if (len <= 60 && istGruss(c)) f |= F_GRUSS;
    if (len <= 120 && istZierzeile(c)) f |= F_ZIER;
    flags[li] = f;
  }
  // umbrochene Lotus-Trennzeile („---- Forwarded by X on 05/11/2001“ / „12:20 PM ----“)
  for (let li = 0; li + 1 < n; li++) {
    if (flags[li]! & (F_LEER | F_TRENN) || q[li] !== q[li + 1]) continue;
    const a = norm(text, inh[li]!, end[li]!);
    if (!/^-{3,}\s*(?:forwarded by|weitergeleitet von)\s/i.test(a) || /-{3,}$/.test(a)) continue;
    const b = norm(text, inh[li + 1]!, end[li + 1]!);
    if (b.length <= 60 && /-{3,}$/.test(b) && trennzeile(`${a} ${b}`) === "lotus") {
      flags[li] = flags[li]! | F_TRENN;
      trenn[li] = TRENN.indexOf("lotus") + 1;
    }
  }
  // umbrochene Zitatköpfe (Gmail: „… Max Muster <“ / „max@x.de> wrote:“): Zeile mit „:“ am Ende samt Vorzeile prüfen
  for (let li = 1; li < n; li++) {
    if (flags[li]! & (F_LEER | F_ATTR) || flags[li - 1]! & F_LEER || q[li] !== q[li - 1]) continue;
    const e = end[li]!;
    const lc = text.charCodeAt(e - 1);
    if (lc !== 58 && lc !== 0xff1a && lc !== 62 && !(e - 2 >= 0 && text.charCodeAt(e - 2) === 58 && text.charCodeAt(e - 1) === 32)) continue;
    if (e - inh[li]! > 160 || end[li - 1]! - inh[li - 1]! > 300) continue;
    const cur = norm(text, inh[li]!, e);
    const vor = norm(text, inh[li - 1]!, end[li - 1]!);
    const passt = (v: string) => beginntWieZitatkopf(v) || /(?<![\p{L}])(?:schrieb|wrote|schreef|skrev|napisał)(?![\p{L}])/iu.test(v) || /<[^>]*@|@\S+\s*>?$/.test(v);
    if (passt(vor) && endetWieZitatkopf(`${vor} ${cur}`)) flags[li] = flags[li]! | F_ATTR;
    else if (li >= 2 && !(flags[li - 2]! & F_LEER) && q[li - 2] === q[li] && end[li - 2]! - inh[li - 2]! <= 300) {
      // über drei Zeilen („… author name“ / „<long-address@“ / „forum.example.com>:“)
      const vor2 = norm(text, inh[li - 2]!, end[li - 2]!);
      if (beginntWieZitatkopf(vor2) && endetWieZitatkopf(`${vor2} ${vor} ${cur}`.replace(/@ /g, "@"))) flags[li] = flags[li]! | F_ATTR;
    }
  }
  return { text, n, start, end, q, inh, flags, feld, wert, trenn };
}

export const feldVon = (z: Zeilen, i: number): KopfFeld | null => (z.feld[i] ? FELDER[z.feld[i]! - 1]! : null);
export const trennVon = (z: Zeilen, i: number): TrennArt | null => (z.trenn[i] ? TRENN[z.trenn[i]! - 1]! : null);
export const leer = (z: Zeilen, i: number) => (z.flags[i]! & F_LEER) !== 0;

/** Beginn der Zeile `i` nach `k` Zitatzeichen (Zeilen eines Bereichs der Tiefe k haben q ≥ k oder sind leer) */
export function abTiefe(z: Zeilen, i: number, k: number): number {
  if (k <= 0) return z.start[i]!;
  const t = z.text;
  const e = z.end[i]!;
  let p = z.start[i]!;
  let sp = 0;
  while (p < e && sp < 4 && istLeer(t.charCodeAt(p))) {
    p++;
    sp++;
  }
  for (let m = 0; m < k; m++) {
    if (p >= e || t.charCodeAt(p) !== 62) break;
    p++;
    // ein Leerzeichen nach dem letzten Zitatzeichen gehört zum Zeichen; zwischen „> >“ steht Leerraum
    if (m < k - 1) while (p < e && istLeer(t.charCodeAt(p))) p++;
    else if (p < e && t.charCodeAt(p) === 32) p++;
  }
  return p;
}

/** Text der Zeilen [von, bis) in Tiefe `k` (Zitatzeichen bis Tiefe k entfernt), ohne Leerzeilen am Rand */
export function zeilenText(z: Zeilen, von: number, bis: number, k: number): string {
  while (von < bis && leer(z, von)) von++;
  while (bis > von && leer(z, bis - 1)) bis--;
  if (von >= bis) return "";
  if (k === 0) return z.text.slice(z.start[von]!, z.end[bis - 1]!).replace(/\r\n?/g, "\n");
  const out: string[] = [];
  for (let i = von; i < bis; i++) out.push(leer(z, i) ? "" : z.text.slice(abTiefe(z, i, k), z.end[i]!));
  return out.join("\n");
}

/** Inhalt einer Zeile (normalisiert, ohne Zitatzeichen) */
export const inhalt = (z: Zeilen, i: number) => norm(z.text, z.inh[i]!, z.end[i]!);

/** erste Zeile, die bei Textstelle ≥ t beginnt (binäre Suche) */
export function zeileAb(z: Zeilen, t: number): number {
  let lo = 0;
  let hi = z.n;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (z.start[mid]! < t) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}
