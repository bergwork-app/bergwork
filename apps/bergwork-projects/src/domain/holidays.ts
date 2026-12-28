// Gesetzliche Feiertage je Bundesland (VERALLGEMEINERUNG.md Z5): an diesen Tagen ist die Sollzeit 0, ohne dass jemand
// sie als Abwesenheit einträgt. Alles berechnet (Ostern nach Gauß/Meeus), keine Netzabfrage. Bundesland: selbst
// gewählt in den Unternehmenseinstellungen, sonst erkannt aus der Firmenadresse (Microsoft 365 `/organization`).
// 24. und 31.12. als halbe Tage sind eine Firmeneinstellung (keine gesetzlichen Feiertage).

import type { CompanyAddress, HolidayRegion, State } from "./types";
import { addDays, dayKey } from "./dates";
import { regionOf } from "./regional";
import { t as tr } from "../i18n";

export const HOLIDAY_REGIONS: HolidayRegion[] = ["BW", "BY", "BE", "BB", "HB", "HH", "HE", "MV", "NI", "NW", "RP", "SL", "SN", "ST", "SH", "TH"];

/** Kennung des Feiertags (Name über `holiday.<id>` im Katalog `i18n/einstellungen.ts`) */
export type HolidayId =
  | "newYear"
  | "epiphany"
  | "womensDay"
  | "goodFriday"
  | "easterSunday"
  | "easterMonday"
  | "labourDay"
  | "liberationDay"
  | "ascension"
  | "whitSunday"
  | "whitMonday"
  | "corpusChristi"
  | "assumption"
  | "childrensDay"
  | "unityDay"
  | "reformationDay"
  | "allSaints"
  | "repentanceDay"
  | "christmas1"
  | "christmas2";

/** Ostersonntag (gregorianisch, anonymer Algorithmus nach Meeus/Jones/Butcher) */
export function easterSunday(year: number): Date {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return new Date(year, month - 1, day);
}

const ALL: readonly HolidayRegion[] = HOLIDAY_REGIONS;
const has = (list: readonly HolidayRegion[], r: HolidayRegion) => list.includes(r);

/** Gesetzliche Feiertage eines Jahres in einem Bundesland: Tagesschlüssel (JJJJ-MM-TT) → Kennung */
export function holidaysOf(region: HolidayRegion, year: number): Map<string, HolidayId> {
  const out = new Map<string, HolidayId>();
  const on = (d: Date, id: HolidayId, where: readonly HolidayRegion[] = ALL) => has(where, region) && out.set(dayKey(d), id);
  const fixed = (month: number, day: number, id: HolidayId, where?: readonly HolidayRegion[]) => on(new Date(year, month - 1, day), id, where);
  const easter = easterSunday(year);
  const fromEaster = (n: number, id: HolidayId, where?: readonly HolidayRegion[]) => on(addDays(easter, n), id, where);

  fixed(1, 1, "newYear");
  fixed(1, 6, "epiphany", ["BW", "BY", "ST"]);
  // Internationaler Frauentag: Berlin seit 2019, Mecklenburg-Vorpommern seit 2023
  fixed(3, 8, "womensDay", [...(year >= 2019 ? (["BE"] as const) : []), ...(year >= 2023 ? (["MV"] as const) : [])]);
  fromEaster(-2, "goodFriday");
  fromEaster(0, "easterSunday", ["BB"]);
  fromEaster(1, "easterMonday");
  fixed(5, 1, "labourDay");
  // Tag der Befreiung: in Berlin einmalig 2020 und 2025
  if (year === 2020 || year === 2025) fixed(5, 8, "liberationDay", ["BE"]);
  fromEaster(39, "ascension");
  fromEaster(49, "whitSunday", ["BB"]);
  fromEaster(50, "whitMonday");
  fromEaster(60, "corpusChristi", ["BW", "BY", "HE", "NW", "RP", "SL"]);
  // Mariä Himmelfahrt: Saarland; in Bayern in den Gemeinden mit überwiegend katholischer Bevölkerung (die meisten)
  fixed(8, 15, "assumption", ["BY", "SL"]);
  // Weltkindertag: Thüringen seit 2019
  if (year >= 2019) fixed(9, 20, "childrensDay", ["TH"]);
  fixed(10, 3, "unityDay");
  // Reformationstag: ostdeutsche Länder; 2017 bundesweit; seit 2018 auch HB, HH, NI, SH
  fixed(10, 31, "reformationDay", year === 2017 ? ALL : year >= 2018 ? ["BB", "HB", "HH", "MV", "NI", "SN", "ST", "SH", "TH"] : ["BB", "MV", "SN", "ST", "TH"]);
  fixed(11, 1, "allSaints", ["BW", "BY", "NW", "RP", "SL"]);
  // Buß- und Bettag (Sachsen): Mittwoch vor dem 23. November
  const nov22 = new Date(year, 10, 22);
  on(addDays(nov22, -((nov22.getDay() - 3 + 7) % 7)), "repentanceDay", ["SN"]);
  fixed(12, 25, "christmas1");
  fixed(12, 26, "christmas2");
  return out;
}

const cache = new Map<string, Map<string, HolidayId>>();
/** Feiertag an einem Tag (Ortszeit) oder undefined */
export function holidayOn(region: HolidayRegion, day: Date): HolidayId | undefined {
  const year = day.getFullYear();
  const key = `${region}:${year}`;
  let map = cache.get(key);
  if (!map) cache.set(key, (map = holidaysOf(region, year)));
  return map.get(dayKey(day));
}

/** 24. oder 31.12. (halber Arbeitstag, wenn das Unternehmen es so eingestellt hat) */
export const isHalfDay = (day: Date) => day.getMonth() === 11 && (day.getDate() === 24 || day.getDate() === 31);

/** Name des Feiertags in Nutzersprache (Katalog `i18n/einstellungen.ts`, geladen mit Auswertung und Einstellungen) */
export const holidayName = (id: HolidayId) => tr(`holiday.name.${id}`);
/** „Baden-Württemberg“ / „Bavaria“ */
export const holidayRegionLabel = (code: HolidayRegion) => tr(`holiday.state.${code}`);

// ---------------------------------------------------------------- Bundesland aus der Adresse

/** Namen und Kürzel der Länder, wie sie in einer Adresse stehen (deutsch/englisch), klein geschrieben */
const STATE_NAMES: Record<string, HolidayRegion> = {
  "baden-württemberg": "BW",
  "baden-wuerttemberg": "BW",
  bayern: "BY",
  bavaria: "BY",
  berlin: "BE",
  brandenburg: "BB",
  bremen: "HB",
  hamburg: "HH",
  hessen: "HE",
  hesse: "HE",
  "mecklenburg-vorpommern": "MV",
  "mecklenburg-western pomerania": "MV",
  niedersachsen: "NI",
  "lower saxony": "NI",
  "nordrhein-westfalen": "NW",
  "north rhine-westphalia": "NW",
  "rheinland-pfalz": "RP",
  "rhineland-palatinate": "RP",
  saarland: "SL",
  sachsen: "SN",
  saxony: "SN",
  "sachsen-anhalt": "ST",
  "saxony-anhalt": "ST",
  "schleswig-holstein": "SH",
  thüringen: "TH",
  thueringen: "TH",
  thuringia: "TH",
};

/**
 * Postleitzahlbereiche → Land nach den ersten drei Ziffern (bis einschließlich `to`, aufsteigend). Grob genug für eine
 * Vorauswahl; Grenzorte können abweichen – darum sichtbar und änderbar.
 */
const PLZ: [to: number, region: HolidayRegion][] = [
  [29, "SN"], [39, "BB"], [48, "SN"], [49, "BB"], [69, "ST"], [79, "TH"], [99, "SN"],
  [141, "BE"], [169, "BB"], [192, "MV"], [193, "BB"], [199, "MV"],
  [211, "HH"], [214, "NI"], [215, "SH"], [219, "NI"], [227, "HH"], [238, "SH"], [239, "MV"], [259, "SH"],
  [274, "NI"], [275, "HB"], [279, "NI"], [287, "HB"], [319, "NI"], [339, "NW"], [349, "HE"], [363, "HE"], [369, "TH"],
  [371, "NI"], [372, "HE"], [373, "TH"], [387, "NI"], [399, "ST"], [489, "NW"], [499, "NI"],
  [533, "NW"], [535, "RP"], [539, "NW"], [569, "RP"], [574, "NW"], [576, "RP"], [599, "NW"],
  [636, "HE"], [639, "BY"], [659, "HE"], [667, "SL"], [679, "RP"], [684, "BW"], [686, "HE"], [766, "BW"], [768, "RP"],
  [799, "BW"], [879, "BY"], [880, "BW"], [881, "BY"], [891, "BW"], [894, "BY"], [899, "BW"], [978, "BY"], [979, "BW"],
  [999, "TH"],
];

/** Bundesland aus einer Adresse: zuerst das Land als Text, sonst die Postleitzahl; nur für Deutschland */
export function regionFromAddress(a: CompanyAddress | undefined): HolidayRegion | undefined {
  if (!a) return undefined;
  const country = (a.country ?? "").trim().toUpperCase();
  if (country && country !== "DE" && country !== "DEU" && country !== "DEUTSCHLAND" && country !== "GERMANY") return undefined;
  const st = (a.state ?? "").trim();
  if (st) {
    const code = st.toUpperCase().replace(/^DE-/, "") as HolidayRegion;
    if (HOLIDAY_REGIONS.includes(code)) return code;
    const named = STATE_NAMES[st.toLowerCase()];
    if (named) return named;
  }
  const code = (a.postalCode ?? "").trim().replace(/^D-/i, "");
  if (!/^\d{5}$/.test(code) || code < "01000") return undefined;
  const lead = Number(code.slice(0, 3));
  return PLZ.find(([to]) => lead <= to)?.[1];
}

/** „88212 Talheim“ (für „erkannt aus der Firmenadresse …“) */
export function addressShort(a: CompanyAddress | undefined): string {
  if (!a) return "";
  return [a.postalCode, a.city].filter(Boolean).join(" ") || a.state || a.street || "";
}

// ---------------------------------------------------------------- Einstellung des Unternehmens

export interface HolidaySetting {
  /** wirksames Bundesland; null = keine gesetzlichen Feiertage */
  region: HolidayRegion | null;
  /** selbst gewählt, aus der Firmenadresse erkannt oder nicht erkannt */
  source: "chosen" | "address" | "none";
  /** aus der Firmenadresse erkanntes Land (auch wenn selbst gewählt, für „wieder aus der Adresse“) */
  detected?: HolidayRegion;
  halfDays: boolean;
}

/** Wirksame Feiertagsregel: selbst gewählt vor Firmenadresse; nur bei deutschem (oder eigenem) Landesprofil erkannt */
export function holidaySetting(s: Pick<State, "setup" | "company">): HolidaySetting {
  const h = s.setup?.holidays;
  const country = regionOf(s).country;
  const detected = country === "DE" || country === "custom" ? regionFromAddress(s.company?.address) : undefined;
  const halfDays = !!h?.halfDays;
  if (h?.region === "none") return { region: null, source: "chosen", detected, halfDays };
  if (h?.region) return { region: h.region, source: "chosen", detected, halfDays };
  return detected ? { region: detected, source: "address", detected, halfDays } : { region: null, source: "none", halfDays };
}

/** Sollzeit-Anteil eines Tages: 0 an Feiertagen, 0,5 an 24./31.12. (wenn eingestellt), sonst 1 – samt Feiertag */
export function dayShare(setting: HolidaySetting, day: Date): { share: number; holiday?: HolidayId } {
  const holiday = setting.region ? holidayOn(setting.region, day) : undefined;
  if (holiday) return { share: 0, holiday };
  if (setting.halfDays && isHalfDay(day)) return { share: 0.5 };
  return { share: 1 };
}
