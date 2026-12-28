// Datumsangaben aus Zitatköpfen („Montag, 23. November 2026 10:02“, „Mon, Nov 23, 2026 at 10:02 AM“, „23.11.26 um
// 10:02“, „11/23/26 10:02 (GMT+01:00)“ …) in allen gängigen Sprachen. Regel: nie raten. Ohne Zeitzone bleibt es eine
// Wanduhrzeit ohne Offset; mehrdeutige Tag/Monat-Angaben ohne Hinweis (AM/PM, Wochentag) bekommen kein `iso`.
// Alle Muster laufen auf höchstens 200 Zeichen.

import type { ZitatZeit } from "./types";

// i18n-ignore-start (Monats- und Wochentagsnamen fremder Sprachen, Daten)
const MONATE: Record<string, number> = {};
const monate = (n: number, ...w: string[]) => w.forEach((x) => (MONATE[x] = n));
monate(1, "januar", "jan", "jänner", "january", "janvier", "janv", "gennaio", "gen", "enero", "ene", "janeiro", "januari", "stycznia", "styczeń", "sty", "ocak", "oca", "ledna", "leden", "led", "tammikuuta", "tammikuu", "tammi", "január", "января", "янв", "январь");
monate(2, "februar", "feb", "febr", "february", "février", "févr", "fevrier", "fev", "fév", "febbraio", "febrero", "fevereiro", "februari", "lutego", "luty", "lut", "şubat", "şub", "subat", "února", "únor", "úno", "helmikuuta", "helmikuu", "helmi", "február", "февраля", "фев", "февр", "февраль");
monate(3, "märz", "mär", "mrz", "maerz", "march", "mar", "mars", "marzo", "março", "marco", "maart", "mrt", "marca", "marzec", "mart", "března", "březen", "bře", "maaliskuuta", "maaliskuu", "maalis", "marts", "március", "márc", "марта", "мар", "март");
monate(4, "april", "apr", "avril", "avr", "aprile", "abril", "abr", "kwietnia", "kwiecień", "kwi", "nisan", "nis", "dubna", "duben", "dub", "huhtikuuta", "huhtikuu", "huhti", "április", "ápr", "апреля", "апр", "апрель");
monate(5, "mai", "may", "maggio", "mag", "mayo", "maio", "mei", "maja", "maj", "mayıs", "mayis", "května", "květen", "kvě", "toukokuuta", "toukokuu", "touko", "május", "máj", "мая", "май");
monate(6, "juni", "jun", "june", "juin", "giugno", "giu", "junio", "junho", "czerwca", "czerwiec", "cze", "haziran", "haz", "června", "červen", "čvn", "kesäkuuta", "kesäkuu", "kesä", "június", "jún", "июня", "июн", "июнь");
monate(7, "juli", "jul", "july", "juillet", "juil", "luglio", "lug", "julio", "julho", "lipca", "lipiec", "lip", "temmuz", "tem", "července", "červenec", "čvc", "heinäkuuta", "heinäkuu", "heinä", "július", "júl", "июля", "июл", "июль");
monate(8, "august", "aug", "août", "aout", "agosto", "ago", "augustus", "sierpnia", "sierpień", "sie", "ağustos", "ağu", "agustos", "srpna", "srpen", "srp", "elokuuta", "elokuu", "elo", "augusti", "augusztus", "августа", "авг", "август");
monate(9, "september", "sep", "sept", "septembre", "settembre", "set", "septiembre", "setiembre", "setembro", "września", "wrzesień", "wrz", "eylül", "eyl", "eylul", "září", "zář", "syyskuuta", "syyskuu", "syys", "szeptember", "szept", "сентября", "сен", "сент", "сентябрь");
monate(10, "oktober", "okt", "october", "oct", "octobre", "ottobre", "ott", "octubre", "outubro", "out", "października", "październik", "paź", "ekim", "eki", "října", "říjen", "říj", "lokakuuta", "lokakuu", "loka", "október", "октября", "окт", "октябрь");
monate(11, "november", "nov", "novembre", "noviembre", "novembro", "listopada", "listopad", "lis", "kasım", "kas", "kasim", "listopadu", "marraskuuta", "marraskuu", "marras", "ноября", "ноя", "нояб", "ноябрь");
monate(12, "dezember", "dez", "december", "dec", "décembre", "decembre", "déc", "dicembre", "dic", "diciembre", "dezembro", "grudnia", "grudzień", "gru", "aralık", "ara", "aralik", "prosince", "prosinec", "pro", "joulukuuta", "joulukuu", "joulu", "декабря", "дек", "декабрь");

const TAGE: Record<string, number> = {};
const tage = (n: number, ...w: string[]) => w.forEach((x) => (TAGE[x] = n));
tage(1, "montag", "mo", "monday", "mon", "lundi", "lun", "lunedì", "lunedi", "lunes", "segunda", "segunda-feira", "seg", "maandag", "ma", "poniedziałek", "pon", "pazartesi", "pzt", "pondělí", "po", "måndag", "mån", "mandag", "man", "maanantai", "hétfő", "понедельник", "пн");
tage(2, "dienstag", "di", "tuesday", "tue", "tues", "mardi", "mar", "martedì", "martedi", "martes", "terça", "terça-feira", "ter", "dinsdag", "wtorek", "wt", "salı", "sal", "úterý", "út", "tisdag", "tis", "tirsdag", "tir", "tiistai", "kedd", "вторник", "вт");
tage(3, "mittwoch", "mi", "wednesday", "wed", "mercredi", "mer", "mercoledì", "mercoledi", "miércoles", "miercoles", "mié", "quarta", "quarta-feira", "qua", "woensdag", "wo", "środa", "śr", "çarşamba", "çar", "středa", "st", "onsdag", "ons", "keskiviikko", "szerda", "среда", "ср");
tage(4, "donnerstag", "do", "thursday", "thu", "thur", "thurs", "jeudi", "jeu", "giovedì", "giovedi", "gio", "jueves", "jue", "quinta", "quinta-feira", "qui", "donderdag", "czwartek", "czw", "perşembe", "per", "čtvrtek", "čt", "torsdag", "tors", "tor", "torstai", "csütörtök", "четверг", "чт");
tage(5, "freitag", "fr", "friday", "fri", "vendredi", "ven", "venerdì", "venerdi", "viernes", "vie", "sexta", "sexta-feira", "sex", "vrijdag", "vr", "piątek", "pt", "cuma", "cum", "pátek", "pá", "fredag", "fre", "perjantai", "péntek", "пятница", "пт");
tage(6, "samstag", "sa", "sonnabend", "saturday", "sat", "samedi", "sam", "sabato", "sab", "sábado", "sáb", "zaterdag", "za", "sobota", "sob", "cumartesi", "cmt", "lördag", "lör", "lørdag", "lør", "lauantai", "szombat", "суббота", "сб");
tage(0, "sonntag", "so", "sunday", "sun", "dimanche", "dim", "domenica", "dom", "domingo", "zondag", "zo", "niedziela", "niedz", "nd", "pazar", "paz", "neděle", "ne", "söndag", "sön", "søndag", "søn", "sunnuntai", "vasárnap", "воскресенье", "вс");

/** Abkürzungen von Zeitzonen mit festem Offset (Minuten); mehrdeutige (IST …) fehlen bewusst */
const ZONEN: Record<string, number> = {
  utc: 0, gmt: 0, ut: 0, z: 0, wez: 0, wet: 0, mez: 60, cet: 60, met: 60, wesz: 60, west: 60, bst: 60, mesz: 120, cest: 120, mest: 120, oez: 120, eet: 120, oesz: 180, eest: 180, msk: 180,
  est: -300, edt: -240, cst: -360, cdt: -300, mst: -420, mdt: -360, pst: -480, pdt: -420, akst: -540, akdt: -480, hst: -600, jst: 540, kst: 540, aest: 600, aedt: 660, nzst: 720, nzdt: 780,
};
const ZONEN_LANG: [RegExp, number][] = [
  [/mitteleuropäische sommerzeit|central european summer time|heure d'été d'europe centrale/, 120],
  [/mitteleuropäische (?:normal)?zeit|central european (?:standard )?time|heure normale d'europe centrale|ora standard dell'europa centrale/, 60],
  [/westeuropäische sommerzeit|british summer time/, 60],
  [/koordinierte weltzeit|coordinated universal time|greenwich mean time/, 0],
];
const ZWISCHEN = new Set(["de", "del", "of", "den", "le", "il", "o", "the", "am", "um", "à", "a", "em", "kl", "kl.", "klo", "v", "w", "dne", "g.", "г."]);
// i18n-ignore-end

const pad = (n: number, w = 2) => String(n).padStart(w, "0");
const tageImMonat = (y: number, m: number) => [31, (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]!;
const jahr = (y: number, ziffern: number) => (ziffern <= 2 ? (y < 70 ? 2000 + y : 1900 + y) : y);
const wochentag = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).getUTCDay();

interface Datum {
  y: number;
  m: number;
  d: number;
  von: number;
  bis: number;
}

function zoneVon(s: string): { min: number; von: number; bis: number } | null {
  let m = /\(?(?:gmt|utc)\s?([+\-−])\s?(\d{1,2})(?::?(\d{2}))?\)?/.exec(s);
  if (m) {
    const h = +m[2]!;
    const mi = m[3] ? +m[3] : 0;
    if (h <= 14 && mi < 60) return { min: (m[1] === "+" ? 1 : -1) * (h * 60 + mi), von: m.index, bis: m.index + m[0].length };
  }
  m = /(?:\d|\s)([+-])(\d{2}):?(\d{2})(?!\d)/.exec(s);
  if (m) {
    const h = +m[2]!;
    const mi = +m[3]!;
    if (h <= 14 && mi < 60 && /\d{1,2}:\d{2}/.test(s.slice(0, m.index + 1))) return { min: (m[1] === "+" ? 1 : -1) * (h * 60 + mi), von: m.index + 1, bis: m.index + m[0].length };
  }
  m = /\d{2}:\d{2}(?::\d{2})?(?:\.\d+)?(z)\b/.exec(s);
  if (m) return { min: 0, von: m.index + m[0].length - 1, bis: m.index + m[0].length };
  for (const [re, min] of ZONEN_LANG) {
    const l = re.exec(s);
    if (l) return { min, von: l.index, bis: l.index + l[0].length };
  }
  const re = /(?:^|[\s(,])([a-z]{2,5})(?=$|[\s),.])/g;
  for (let w = re.exec(s); w; w = re.exec(s)) {
    const k = w[1]!;
    if (k in ZONEN && k !== "z" && k !== "ut") return { min: ZONEN[k]!, von: w.index + w[0].length - k.length, bis: w.index + w[0].length };
  }
  return null;
}

/** Tokens mit Stelle (Wörter, Zahlen) */
function tokens(s: string): { t: string; von: number; bis: number }[] {
  const out: { t: string; von: number; bis: number }[] = [];
  const re = /[\p{L}]+\.?|\d+\.?/gu;
  for (let m = re.exec(s); m && out.length < 60; m = re.exec(s)) out.push({ t: m[0], von: m.index, bis: m.index + m[0].length });
  return out;
}

function datumVon(s: string, wt: number | null, ordnung?: "dm" | "md"): Datum | "mehrdeutig" | null {
  let m = /(\d{4})-(\d{1,2})-(\d{1,2})(?!\d)/.exec(s);
  if (m) return { y: +m[1]!, m: +m[2]!, d: +m[3]!, von: m.index, bis: m.index + m[0].length };
  m = /(\d{4})年\s?(\d{1,2})月\s?(\d{1,2})日/.exec(s);
  if (m) return { y: +m[1]!, m: +m[2]!, d: +m[3]!, von: m.index, bis: m.index + m[0].length };
  m = /(\d{4})\s?[./]\s?(\d{1,2})\s?[./]\s?(\d{1,2})\.?(?!\d)/.exec(s);
  if (m) return { y: +m[1]!, m: +m[2]!, d: +m[3]!, von: m.index, bis: m.index + m[0].length };
  m = /(?<![\d.])(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4}|\d{2})(?![\d:])/.exec(s);
  if (m) return { y: jahr(+m[3]!, m[3]!.length), m: +m[2]!, d: +m[1]!, von: m.index, bis: m.index + m[0].length };
  m = /(?<![\d/])(\d{1,2})\/(\d{1,2})\/(\d{4}|\d{2})(?![\d/])/.exec(s);
  if (m) {
    const a = +m[1]!;
    const b = +m[2]!;
    const y = jahr(+m[3]!, m[3]!.length);
    const bereich = { von: m.index, bis: m.index + m[0].length };
    if (a > 12 && b <= 12) return { y, m: b, d: a, ...bereich };
    if (b > 12 && a <= 12) return { y, m: a, d: b, ...bereich };
    if (a === b) return { y, m: a, d: b, ...bereich };
    // mehrdeutig: Wochentag entscheidet, sonst AM/PM (US-Schreibweise)
    if (wt !== null) {
      const us = a <= 12 && b <= tageImMonat(y, a) && wochentag(y, a, b) === wt;
      const eu = b <= 12 && a <= tageImMonat(y, b) && wochentag(y, b, a) === wt;
      if (us && !eu) return { y, m: a, d: b, ...bereich };
      if (eu && !us) return { y, m: b, d: a, ...bereich };
    }
    if (ordnung === "dm") return { y, m: b, d: a, ...bereich };
    if (/\d\s?(?:am|pm|a\.m\.|p\.m\.)\b/.test(s)) return { y, m: a, d: b, ...bereich };
    return "mehrdeutig";
  }
  m = /(?<!\d)(\d{1,2})-(\d{1,2})-(\d{4})(?!\d)/.exec(s);
  if (m) return { y: +m[3]!, m: +m[2]!, d: +m[1]!, von: m.index, bis: m.index + m[0].length };
  // Monatsname
  const tk = tokens(s);
  for (let i = 0; i < tk.length; i++) {
    const w = tk[i]!.t.replace(/\.$/, "");
    const mon = MONATE[w];
    if (!mon || /^\d/.test(w)) continue;
    const zahl = (j: number) => (j >= 0 && j < tk.length && /^\d+\.?$/.test(tk[j]!.t) ? +tk[j]!.t.replace(".", "") : null);
    const ziffern = (j: number) => tk[j]!.t.replace(".", "").length;
    // Tag vor dem Monat (ggf. über „de“/„of“), Jahr danach
    let dj = i - 1;
    while (dj >= 0 && ZWISCHEN.has(tk[dj]!.t) && i - dj <= 2) dj--;
    let yj = i + 1;
    while (yj < tk.length && ZWISCHEN.has(tk[yj]!.t) && yj - i <= 2) yj++;
    const d1 = zahl(dj);
    const y1 = zahl(yj);
    if (d1 !== null && d1 >= 1 && d1 <= 31 && ziffern(dj) <= 2 && y1 !== null && ziffern(yj) === 4) return { y: y1, m: mon, d: d1, von: tk[dj]!.von, bis: tk[yj]!.bis };
    // Monat Tag, Jahr (englisch)
    const d2 = zahl(i + 1);
    const y2 = zahl(i + 2);
    if (d2 !== null && d2 <= 31 && ziffern(i + 1) <= 2 && y2 !== null && ziffern(i + 2) === 4) return { y: y2, m: mon, d: d2, von: tk[i]!.von, bis: tk[i + 2]!.bis };
    // Jahr. Monat Tag (ungarisch)
    const y3 = zahl(i - 1);
    if (y3 !== null && ziffern(i - 1) === 4 && d2 !== null && d2 <= 31 && ziffern(i + 1) <= 2) return { y: y3, m: mon, d: d2, von: tk[i - 1]!.von, bis: tk[i + 1]!.bis };
    // Tag Monat ohne Jahr: zu unsicher
  }
  return null;
}

/** Zeit des Zitatkopfs; `undefined`, wenn der Text leer ist */
/**
 * `ordnung`: Tag/Monat-Reihenfolge aus der Sprache des Zitatkopfs („dm“ bei Deutsch, Französisch …), nur für
 * Zahlendaten mit Schrägstrich, die sonst mehrdeutig wären.
 */
export function parseZeit(roh: string, ordnung?: "dm" | "md"): ZitatZeit | undefined {
  const text = roh.replace(/\s+/g, " ").trim();
  if (!text) return undefined;
  const unsicher: ZitatZeit = { text, genau: "unbekannt", zone: false }; // i18n-ignore (Kennung, kein UI-Text)
  const s = text
    .slice(0, 200)
    .toLowerCase()
    .replace(/[\u00a0\u202f\u2009]/g, " ")
    .replace(/[\u200e\u200f]/g, "")
    // CJK: 上午/下午, 오전/오후, 午前/午後 vor der Uhrzeit
    .replace(/(?:上午|오전|午前)\s?(\d{1,2}:\d{2}(?::\d{2})?)/g, " $1 am") // i18n-ignore (Kennung, kein UI-Text)
    .replace(/(?:下午|오후|午後)\s?(\d{1,2}:\d{2}(?::\d{2})?)/g, " $1 pm")
    // ctime/BlackBerry: „Tue Feb 12 14:45:29 2002“ → Monat Tag Jahr Uhrzeit
    .replace(/\b([a-z]{3,9}\.?) +(\d{1,2}) +(\d{1,2}:\d{2}(?::\d{2})?) +(\d{4})\b/, "$1 $2, $4 $3");
  // Wochentag nur vor der ersten Ziffer (sonst könnte ein Name wie „Sam“ als Wochentag gelten)
  const ersteZiffer = s.search(/\d/);
  const tk = tokens(ersteZiffer < 0 ? s : s.slice(0, ersteZiffer));
  let wt: number | null = null;
  for (const t of tk) {
    const w = t.t.replace(/[.,]$/, "");
    if (w in TAGE && w.length >= 2 && !/^\d/.test(w)) {
      wt = TAGE[w]!;
      break;
    }
  }
  const zone = zoneVon(s);
  const d = datumVon(zone ? s.slice(0, zone.von) + " ".repeat(zone.bis - zone.von) + s.slice(zone.bis) : s, wt, ordnung);
  if (d === "mehrdeutig" || d === null) return unsicher;
  if (d.m < 1 || d.m > 12 || d.d < 1 || d.d > tageImMonat(d.y, d.m) || d.y < 1970 || d.y > 2100) return unsicher;
  // Uhrzeit (ohne den Datumsteil)
  const rest = s.slice(0, d.von) + " ".repeat(d.bis - d.von) + s.slice(d.bis);
  const ohneZone = zone ? rest.slice(0, zone.von) + " ".repeat(zone.bis - zone.von) + rest.slice(zone.bis) : rest;
  let t = /(?<![\d:.])(\d{1,2})(?::|h)(\d{2})(?::(\d{2}))?(?:\.\d+)?(?:\s?(am|pm|a\.\s?m\.|p\.\s?m\.|vorm\.|nachm\.))?(?![\d])/.exec(ohneZone);
  if (!t) t = /(?:klo|kl\.?|um|à|at|o|v|alle ore|a las|às|om|в)\s(\d{1,2})\.(\d{2})(?:\.(\d{2}))?(?![\d])/.exec(ohneZone);
  if (!t) t = /(?<![\d.])(\d{1,2})\.(\d{2})(?:\.(\d{2}))?(?![\d.])/.exec(ohneZone);
  const datum = `${pad(d.y, 4)}-${pad(d.m)}-${pad(d.d)}`;
  if (!t) return { text, iso: datum, genau: "tag", zone: false };
  let h = +t[1]!;
  const mi = +t[2]!;
  const sec = t[3] !== undefined ? +t[3] : null;
  const ap = (t[4] ?? "").replace(/\s/g, "");
  if (ap) {
    if (h < 1 || h > 12) return unsicher;
    const pm = ap === "pm" || ap === "p.m." || ap === "nachm.";
    if (pm && h < 12) h += 12;
    if (!pm && h === 12) h = 0;
  }
  if (h > 23 || mi > 59 || (sec !== null && sec > 59)) return unsicher;
  const uhr = `${pad(h)}:${pad(mi)}${sec !== null ? `:${pad(sec)}` : ""}`;
  const off = zone ? `${zone.min < 0 ? "-" : "+"}${pad(Math.floor(Math.abs(zone.min) / 60))}:${pad(Math.abs(zone.min) % 60)}` : "";
  return { text, iso: `${datum}T${uhr}${off}`, genau: sec !== null ? "sekunde" : "minute", zone: !!zone };
}

/** Zeitpunkt in ms (nur mit Zone sicher); ohne Zone als UTC gelesen – nur für Vergleiche mit Toleranz */
export function zeitMs(z: ZitatZeit | undefined): number | null {
  if (!z?.iso) return null;
  const iso = z.iso.length === 10 ? `${z.iso}T12:00` : z.iso;
  const ms = Date.parse(z.zone ? iso : `${iso}Z`);
  return Number.isFinite(ms) ? ms : null;
}
