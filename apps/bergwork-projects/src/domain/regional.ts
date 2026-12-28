// Land & Zeit (VERALLGEMEINERUNG.md Z1–Z4): Pausenregel je Landesprofil, Währung, Abwesenheit, Arbeitszeiten.
// Unternehmen (`einrichtung.json`): Landesprofil, Währung, Abwesenheitskategorien. Arbeitszeiten: persönliche
// Einrichtung (`einstellungen.json`) vor Outlook (`mailboxSettings.workingHours`) vor Rückfall 40 h Mo–Fr.

import type { BreakRule, CalendarEvent, ID, RegionCode, RegionSetup, State, WorkingHours } from "./types";
import { ensureSetup, personalSetupOf } from "./onboarding";
import { localeTag, t as tr } from "../i18n";

// ---------------------------------------------------------------- Landesprofil (Pausen)

/** Gesetzliche Mindestpausen: ab mehr als `afterHours` Arbeit mindestens `minutes` (höchste passende Stufe gilt) */
export const REGION_BREAKS: Record<"DE" | "AT" | "CH", BreakRule[]> = {
  // ArbZG § 4
  DE: [
    { afterHours: 6, minutes: 30 },
    { afterHours: 9, minutes: 45 },
  ],
  // AZG § 11
  AT: [{ afterHours: 6, minutes: 30 }],
  // ArG Art. 15
  CH: [
    { afterHours: 5.5, minutes: 15 },
    { afterHours: 7, minutes: 30 },
    { afterHours: 9, minutes: 60 },
  ],
};

export const REGION_CODES: RegionCode[] = ["DE", "AT", "CH", "none", "custom"];

/** Landesprofil des Unternehmens (Voreinstellung Deutschland) */
export function regionOf(s: Pick<State, "setup">): RegionSetup {
  return s.setup?.region ?? { country: "DE" };
}

/** Pausenstufen des Unternehmens, aufsteigend; leer = keine Prüfung */
export function breakRules(s: Pick<State, "setup">): BreakRule[] {
  const r = regionOf(s);
  if (r.country === "none") return [];
  const list = r.country === "custom" ? (r.breaks ?? REGION_BREAKS.DE) : REGION_BREAKS[r.country];
  return [...list].filter((b) => b.afterHours > 0 && b.minutes > 0).sort((a, b) => a.afterHours - b.afterHours);
}

/** Mindestpause in Minuten für eine Arbeitsdauer */
export function requiredBreak(rules: BreakRule[], workMs: number): number {
  let need = 0;
  for (const b of rules) if (workMs > b.afterHours * 3_600_000) need = Math.max(need, b.minutes);
  return need;
}

export function regionLabel(code: RegionCode): string {
  switch (code) {
    case "DE":
      return tr("region.germany");
    case "AT":
      return tr("region.austria");
    case "CH":
      return tr("region.switzerland");
    case "none":
      return tr("region.none");
    case "custom":
      return tr("region.custom");
  }
}

/** „> 6 h: 30 min · > 9 h: 45 min“ */
export function breaksText(rules: BreakRule[]): string {
  if (!rules.length) return tr("region.noCheck");
  const n = (h: number) => new Intl.NumberFormat(localeTag(), { maximumFractionDigits: 1 }).format(h);
  return rules.map((b) => tr("region.breakStep", { hours: n(b.afterHours), minutes: b.minutes })).join(" · ");
}

/** Landesprofil setzen; „custom“ übernimmt die bisherigen Stufen als Ausgangspunkt */
export function setRegion(s: State, country: RegionCode) {
  const before = breakRules(s);
  ensureSetup(s).region = country === "custom" ? { country, breaks: before.length ? before.map((b) => ({ ...b })) : REGION_BREAKS.DE.map((b) => ({ ...b })) } : { country };
}

// ---------------------------------------------------------------- Währung

export const CURRENCIES = ["EUR", "CHF", "USD", "GBP", "SEK", "NOK", "DKK", "PLN", "CZK"];

/** Währung des Unternehmens (ISO 4217, Voreinstellung EUR) */
export function currencyOf(s: Pick<State, "setup">): string {
  return s.setup?.currency || "EUR";
}

/** „Euro (€)“ in Nutzersprache */
export function currencyLabel(code: string): string {
  let name = code;
  try {
    name = new Intl.DisplayNames(localeTag(), { type: "currency" }).of(code) ?? code;
  } catch {
    /* ältere Laufzeit */
  }
  const symbol = currencySymbol(code);
  return symbol && symbol !== code ? `${name} (${symbol})` : `${name} (${code})`;
}

/** „€“, „CHF“, „$“ */
export function currencySymbol(code: string): string {
  try {
    return new Intl.NumberFormat(localeTag(), { style: "currency", currency: code, currencyDisplay: "narrowSymbol" }).formatToParts(0).find((p) => p.type === "currency")?.value ?? code;
  } catch {
    return code;
  }
}

// ---------------------------------------------------------------- Abwesenheit

/** Outlook-Kategorien, die einen ganztägigen Termin zur Abwesenheit machen (Unternehmen) */
export function absenceCategories(s: Pick<State, "setup">): string[] {
  return s.setup?.absenceCategories ?? [];
}

/** Abwesenheit = ganztägig und in Outlook „Abwesend“ oder mit einer Abwesenheitskategorie – nie am Titel */
export function isAbsence(s: Pick<State, "setup">, e: Pick<CalendarEvent, "allDay" | "showAs" | "categories">): boolean {
  if (!e.allDay) return false;
  if (e.showAs === "oof") return true;
  const cats = absenceCategories(s).map((c) => c.toLowerCase());
  return !!e.categories?.some((c) => cats.includes(c.toLowerCase()));
}

/**
 * Vorschlag: eigene ganztägige Termine, die nach Abwesenheit klingen (deutsch/englisch), aber nicht als abwesend
 * zählen. Wird nie automatisch übernommen – „Als abwesend zählen“ setzt in Outlook „Anzeigen als: Abwesend“.
 */
const ABSENCE_WORDS = new RegExp("\\b(urlaub|krank|feiertag|abwesend|vacation|holiday|sick|leave|out of office)", "i"); // overfit-ok: nur Vorschlag, den jemand bestätigt (Z2)

export function absenceSuggestions(s: State, userId: ID = s.me, now = new Date()): CalendarEvent[] {
  const re = ABSENCE_WORDS;
  const from = now.getTime() - 90 * 86_400_000;
  const to = now.getTime() + 365 * 86_400_000;
  return s.events.filter((e) => e.ownerId === userId && e.allDay && !isAbsence(s, e) && re.test(e.title) && new Date(e.end).getTime() > from && new Date(e.start).getTime() < to);
}

// ---------------------------------------------------------------- Arbeitszeiten

/** Rückfall ohne Outlook-Angabe und ohne persönliche Einrichtung */
export const FALLBACK_DAYS = [1, 2, 3, 4, 5];
export const FALLBACK_WEEK_HOURS = 40;
/** Rahmen für „nächste freie Zeit“, wenn Outlook keine Arbeitszeiten kennt */
export const FALLBACK_WINDOW = { start: "08:00", end: "17:00" };

/** Arbeitszeiten aus Outlook (eigenes Postfach der Person) */
export function outlookHours(s: State, userId: ID = s.me): WorkingHours | undefined {
  return s.mailboxes.find((m) => m.kind === "personal" && m.ownerId === userId)?.workingHours;
}

const minutes = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return (h ?? 0) * 60 + (m ?? 0);
};

/** Tägliche Sollzeit aus einem Arbeitszeitrahmen: Spanne minus Mindestpause des Landesprofils */
export function dayHoursOf(s: Pick<State, "setup">, wh: WorkingHours): number {
  const span = Math.max(0, minutes(wh.end) - minutes(wh.start)) * 60_000;
  return Math.max(0, span - requiredBreak(breakRules(s), span) * 60_000) / 3_600_000;
}

export interface Schedule {
  days: number[];
  weekHours: number;
  /** Arbeitsbeginn/-ende für Terminvorschläge */
  start: string;
  end: string;
  /** woher Tage und Sollzeit kommen */
  source: "personal" | "outlook" | "fallback";
}

/** Wirksame Arbeitszeit einer Person: persönliche Einrichtung vor Outlook vor 40 h Mo–Fr */
export function scheduleOf(s: State, userId: ID = s.me): Schedule {
  const ps = personalSetupOf(s, userId);
  const wh = outlookHours(s, userId);
  const days = ps.workDays ?? wh?.days ?? FALLBACK_DAYS;
  const weekHours = ps.weekHours ?? (wh ? Math.round(dayHoursOf(s, wh) * days.length * 100) / 100 : FALLBACK_WEEK_HOURS);
  const source = ps.weekHours !== undefined || ps.workDays !== undefined ? "personal" : wh ? "outlook" : "fallback";
  return { days, weekHours, start: wh?.start ?? FALLBACK_WINDOW.start, end: wh?.end ?? FALLBACK_WINDOW.end, source };
}

// ---------------------------------------------------------------- Migration

/**
 * Früher galt ein ganztägiger Termin auch am Titel als Abwesenheit (Urlaub/Krank/Feiertag/frei). Für lokal gespeicherte
 * Termine (Beispieldaten, nie in Outlook) wird das einmal als „Abwesend“ festgeschrieben, damit Soll/Ist gleich
 * bleiben; Termine aus Outlook bleiben unverändert und erscheinen als Vorschlag. Einmalig: danach steht
 * `setup.absenceCategories` (auch leer) fest.
 */
export function migrateAbsence(s: State) {
  if (!s.setup || s.setup.absenceCategories) return;
  const old = new RegExp("urlaub|krank|feiertag|frei\\b", "i"); // overfit-ok: Migration der früheren Titelregel (Paket 6)
  for (const e of s.events ?? []) if (e.allDay && !e.graph && e.showAs !== "oof" && old.test(e.title)) e.showAs = "oof";
  s.setup.absenceCategories = [];
}
