// Feldumwandlungen Graph ↔ Bergwork, in beide Richtungen (map.ts liest, ops.ts schreibt).

import { safeAddress } from "../domain/address-list";
import type { Address, CalendarEvent, Recurrence, Task, TaskColor } from "../domain/types";
import { addDays, dayKey, fromDayKey } from "../domain/dates";
import { expandEvent } from "../domain/calendar-series";
import type { GEmail, GRecurrence } from "./pull";

// ---------------------------------------------------------------- Adressen

export const addressOf = (e: GEmail | undefined): Address => safeAddress({ name: e?.emailAddress?.name ?? e?.emailAddress?.address ?? "", email: e?.emailAddress?.address ?? "" });
export const toRecipient = (a: Address) => ({ emailAddress: { name: a.name || a.email, address: a.email } });
export const sameMail = (a: string | undefined | null, b: string | undefined | null) => !!a && !!b && a.toLowerCase() === b.toLowerCase();

// ---------------------------------------------------------------- Zeiten

/** Graph-Zeit (mit `Prefer: outlook.timezone="UTC"` ohne Zone) → ISO UTC */
export function fromGraphTime(t: { dateTime: string; timeZone?: string } | undefined | null): string {
  if (!t?.dateTime) return new Date(0).toISOString();
  const raw = t.dateTime;
  const hasZone = /[zZ]|[+-]\d\d:\d\d$/.test(raw);
  return new Date(hasZone ? raw : `${raw.replace(/(\.\d{3})\d*$/, "$1")}Z`).toISOString();
}

export const toGraphTime = (iso: string) => ({ dateTime: new Date(iso).toISOString().replace(/Z$/, ""), timeZone: "UTC" });

export type GTime = { dateTime: string; timeZone?: string };

/** Tag eines ganztägigen Outlook-Termins: Datum der Mitternacht, auch wenn Graph sie in UTC umgerechnet liefert (23:00 am Vortag) */
function allDayKey(t: GTime | undefined | null): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(t?.dateTime ?? "");
  if (!m) return (t?.dateTime ?? "").slice(0, 10);
  const nearest = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]! + 12, +m[5]!));
  return nearest.toISOString().slice(0, 10);
}

/**
 * Serienausnahmen behalten auch nach einer Verschiebung den ursprünglichen Kalendertag als Schlüssel. `originalStart` ist
 * der Beginn des Vorkommens in der Serie: ob er eine Mitternacht ist, sagt der Stamm (`stammGanztags`), nicht die
 * Ausnahme. Eine auf ganztägig umgestellte Nachmittags-Ausnahme bekam sonst den Folgetag (#424 Fund 4).
 */
export function originalDay(g: { start: GTime; originalStart?: string; isAllDay?: boolean }, stammGanztags?: boolean) {
  if (!g.originalStart) return g.isAllDay ? allDayKey(g.start) : dayKey(fromGraphTime(g.start));
  const start = { dateTime: g.originalStart };
  return (stammGanztags ?? g.isAllDay) ? allDayKey(start) : dayKey(fromGraphTime(start));
}

/** Beginn und Ende eines Outlook-Termins (ISO); ganztägig lokal 0:00 bis 0:00 nach dem letzten Tag, mindestens ein Tag */
export function eventTimesFromGraph(g: { start?: GTime | null; end?: GTime | null; isAllDay?: boolean | null }): { start: string; end: string } {
  if (!g.isAllDay) return { start: fromGraphTime(g.start), end: fromGraphTime(g.end) };
  const start = fromDayKey(allDayKey(g.start));
  let end = fromDayKey(allDayKey(g.end));
  if (end <= start) end = addDays(start, 1);
  return { start: start.toISOString(), end: end.toISOString() };
}

// ---------------------------------------------------------------- Serien

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const NTH: Record<number, string> = { 1: "first", 2: "second", 3: "third", 4: "fourth", [-1]: "last" };

export function recurrenceFromGraph(r: GRecurrence | null | undefined, masterStart: string): Recurrence | undefined {
  if (!r) return undefined;
  const p = r.pattern;
  const interval = Math.max(1, p.interval || 1);
  let freq: Recurrence["freq"];
  const dows = (p.daysOfWeek ?? []).map((d) => WEEKDAYS.indexOf(d.toLowerCase())).filter((d) => d >= 0);
  const startDow = new Date(masterStart).getDay();
  let days: number[] | undefined;
  let nth: Recurrence["nth"];
  let foreign = false;
  if (p.type === "daily") freq = "daily";
  else if (p.type === "weekly") {
    const set = new Set(dows);
    freq = interval === 1 && set.size === 5 && [1, 2, 3, 4, 5].every((d) => set.has(d)) ? "weekdays" : "weekly";
    // Mo + Mi o. ä. bzw. ein anderer Tag als der des Beginns: Tage mitführen (sonst fehlen Vorkommen)
    if (freq === "weekly" && (set.size > 1 || (set.size === 1 && !set.has(startDow)))) days = [...set].sort();
  } else if (p.type === "absoluteMonthly") freq = "monthly";
  else if (p.type === "relativeMonthly" || p.type === "relativeYearly") {
    freq = p.type === "relativeMonthly" ? "monthly" : "yearly";
    const index = ({ first: 1, second: 2, third: 3, fourth: 4, last: -1 } as Record<string, number>)[(p.index ?? "first").toLowerCase()];
    if (dows.length === 1 && index) nth = { index, weekday: dows[0]! };
    else foreign = true; // z. B. „jeden ersten Wochentag“ (mehrere Tage): anzeigen wie Outlook es liefert, nie zurückschreiben
  } else if (p.type === "absoluteYearly") freq = "yearly";
  else {
    freq = "yearly";
    foreign = true;
  }
  const out: Recurrence = { freq, interval: freq === "weekdays" ? 1 : interval };
  if (days) out.days = days;
  if (nth) out.nth = nth;
  if (foreign) out.foreign = true;
  if (r.range.type === "endDate" && r.range.endDate) out.until = r.range.endDate;
  if (r.range.type === "numbered" && r.range.numberOfOccurrences) {
    // letztes Vorkommen ausrechnen (Bergwork kennt nur „bis“)
    const probe: CalendarEvent = { id: "x", ownerId: "", title: "", start: masterStart, end: new Date(new Date(masterStart).getTime() + 60_000).toISOString(), attendeeIds: [], recurrence: out };
    // in Abschnitten unter der Tagesgrenze von `expandEvent` (800), bis die Anzahl erreicht ist (#424; vorher nach ~2,2
    // Jahren abgeschnitten). Schutz: höchstens 50 Jahre
    const n = r.range.numberOfOccurrences;
    let gezaehlt = 0;
    let letztes: string | undefined;
    for (let from = new Date(masterStart), i = 0; gezaehlt < n && i < 25; i += 1, from = addDays(from, 730)) {
      for (const o of expandEvent(probe, from, addDays(from, 730))) {
        if (gezaehlt >= n) break;
        gezaehlt += 1;
        letztes = o.start;
      }
    }
    if (letztes) out.until = dayKey(letztes);
  }
  return out;
}

export function recurrenceToGraph(r: Recurrence, start: string): GRecurrence {
  const first = new Date(start);
  const startDate = dayKey(first);
  const range = r.until ? { type: "endDate" as const, startDate, endDate: r.until } : { type: "noEnd" as const, startDate };
  const interval = Math.max(1, r.interval || 1);
  switch (r.freq) {
    case "daily":
      return { pattern: { type: "daily", interval }, range };
    case "weekdays":
      return { pattern: { type: "weekly", interval: 1, daysOfWeek: ["monday", "tuesday", "wednesday", "thursday", "friday"], firstDayOfWeek: "monday" }, range };
    case "weekly":
      return { pattern: { type: "weekly", interval, daysOfWeek: (r.days?.length ? r.days : [first.getDay()]).map((d) => WEEKDAYS[d]!), firstDayOfWeek: "monday" }, range };
    case "monthly":
      if (r.nth) return { pattern: { type: "relativeMonthly", interval, daysOfWeek: [WEEKDAYS[r.nth.weekday]!], index: NTH[r.nth.index] ?? "first" }, range };
      return { pattern: { type: "absoluteMonthly", interval, dayOfMonth: first.getDate() }, range };
    case "yearly":
      if (r.nth) return { pattern: { type: "relativeYearly", interval, daysOfWeek: [WEEKDAYS[r.nth.weekday]!], index: NTH[r.nth.index] ?? "first", month: first.getMonth() + 1 }, range };
      return { pattern: { type: "absoluteYearly", interval, dayOfMonth: first.getDate(), month: first.getMonth() + 1 }, range };
  }
}

/** Tage, an denen eine Serie im Zeitraum ein Vorkommen hätte (ohne Ausnahmen) */
export function expectedDays(master: CalendarEvent, from: string, to: string): string[] {
  const plain: CalendarEvent = { ...master, recurrence: master.recurrence ? { ...master.recurrence, exceptions: [] } : undefined };
  return expandEvent(plain, new Date(from), new Date(to)).map((e) => dayKey(e.start));
}

export const dayStart = (day: string) => fromDayKey(day).toISOString();

// ---------------------------------------------------------------- Termine

export const SHOW_AS_FROM: Record<string, CalendarEvent["showAs"]> = { free: "free", tentative: "tentative", busy: "busy", oof: "oof", workingElsewhere: "elsewhere", unknown: "busy" };
export const SHOW_AS_TO: Record<NonNullable<CalendarEvent["showAs"]>, string> = { free: "free", tentative: "tentative", busy: "busy", oof: "oof", elsewhere: "workingElsewhere" };

export function responseFromGraph(r: string | undefined): CalendarEvent["response"] {
  switch (r) {
    case "accepted":
    case "organizer":
      return "accepted";
    case "tentativelyAccepted":
      return "tentative";
    case "declined":
      return "declined";
    case "notResponded":
      return "none";
    default:
      return undefined;
  }
}

export const RESPONSE_ACTION: Record<"accepted" | "tentative" | "declined", string> = { accepted: "accept", tentative: "tentativelyAccept", declined: "decline" };

// ---------------------------------------------------------------- Planner

/** Notion-Farben ↔ Planner-Bezeichnungen (category1 … category25) */
export const COLOR_TO_CATEGORY: Partial<Record<TaskColor, string>> = {
  pink: "category1",
  red: "category2",
  yellow: "category3",
  green: "category4",
  blue: "category5",
  purple: "category6",
  grey: "category10",
  brown: "category12",
  orange: "category14",
};
const CATEGORY_TO_COLOR = Object.fromEntries(Object.entries(COLOR_TO_CATEGORY).map(([c, k]) => [k, c])) as Record<string, TaskColor>;

/** `bekannt`: trägt die Aufgabe mehrere Kategorien, gilt die erste davon, die noch gesetzt ist (nicht irgendeine) */
export function colorFromCategories(cats: Record<string, boolean> | undefined, bekannt: readonly (TaskColor | undefined)[] = []): TaskColor {
  for (const c of bekannt) if (c && COLOR_TO_CATEGORY[c] && cats?.[COLOR_TO_CATEGORY[c]!]) return c;
  for (const [k, on] of Object.entries(cats ?? {})) if (on && CATEGORY_TO_COLOR[k]) return CATEGORY_TO_COLOR[k]!;
  return "default";
}

/** `vorher`: meine bisherige Farbe – nur ihre Kategorie wird abgewählt, weitere (vom Kollegen gesetzte) bleiben (#417) */
export function categoriesFromColor(color: TaskColor, before?: Record<string, boolean>, vorher?: TaskColor): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const [c, k] of Object.entries(COLOR_TO_CATEGORY)) if (before?.[k!] && (vorher === undefined || c === vorher)) out[k!] = false;
  const want = COLOR_TO_CATEGORY[color];
  if (want) out[want] = true;
  return out;
}

type GKontakt = { displayName?: string; companyName?: string; jobTitle?: string; emailAddresses?: { address?: string }[]; businessPhones?: string[]; mobilePhone?: string | null; homePhones?: string[]; businessAddress?: { street?: string; postalCode?: string; city?: string }; personalNotes?: string };
/** Felder eines Outlook-Kontakts, wie die App sie zeigt (Lesen: graph/map.ts; Vergleich vor dem Schreiben: graph/exec.ts) */
export function kontaktFelder(g: GKontakt) {
  const a = g.businessAddress;
  return {
    name: g.displayName ?? "",
    organization: g.companyName || undefined,
    jobTitle: g.jobTitle || undefined,
    emails: (g.emailAddresses ?? []).map((e) => e.address ?? "").filter(Boolean),
    phones: [...(g.businessPhones ?? []), ...(g.mobilePhone ? [g.mobilePhone] : []), ...(g.homePhones ?? [])],
    address: a && (a.street || a.city) ? [a.street, [a.postalCode, a.city].filter(Boolean).join(" ")].filter(Boolean).join(", ") : undefined,
    notes: g.personalNotes || undefined,
  };
}

export function priorityFromGraph(p: number | undefined): Task["priority"] {
  if (p === undefined) return undefined;
  if (p <= 1) return "urgent";
  if (p <= 4) return "important";
  if (p <= 7) return undefined;
  return "low";
}

export const PRIORITY_TO_GRAPH: Record<NonNullable<Task["priority"]>, number> = { urgent: 1, important: 3, medium: 5, low: 9 };

/**
 * Planner-orderHint zwischen zwei Nachbarn (Format laut Graph-Doku: `<vorher> <nachher>!`).
 * Graph erzeugt daraus den endgültigen Hinweis. Planner lehnt mit 400 ab, wenn `vorher` nicht kleiner als `nachher` ist
 * (Vergleich Zeichen für Zeichen nach Ordinalwert). Die lokale Reihenfolge kann davon abweichen (veraltete Hinweise,
 * gleichzeitig verschobene Nachbarn): dann zählt der Vorgänger, Nachfolger ist der nächstgrößere bekannte Hinweis
 * (`known`), sonst das Ende der Liste.
 */
export function orderHintBetween(prev: string | undefined, next: string | undefined, known: readonly (string | undefined)[] = []): string {
  const p = prev || "";
  let n = next || "";
  if (p && n && !(p < n)) n = known.filter((h): h is string => !!h && h > p).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))[0] ?? "";
  return `${p} ${n}!`;
}

// ---------------------------------------------------------------- Teams

export const REACTION_TO_EMOJI: Record<string, string> = { like: "👍", heart: "❤️", laugh: "😆", surprised: "😮", sad: "😢", angry: "😡" };
export const EMOJI_TO_REACTION: Record<string, string> = Object.fromEntries(Object.entries(REACTION_TO_EMOJI).map(([k, v]) => [v, k]));
