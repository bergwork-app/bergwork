// Intl-Formatierer für die aktuelle Sprache, je Kennung und Optionen zwischengespeichert (Listen formatieren oft).

import { localeTag } from "./index";

const cache = new Map<string, Intl.DateTimeFormat | Intl.NumberFormat | Intl.RelativeTimeFormat | Intl.ListFormat | Intl.Collator>();

function cached<T>(kind: string, opts: object, make: (tag: string) => T): T {
  const key = `${kind}|${localeTag()}|${JSON.stringify(opts)}`;
  let f = cache.get(key) as T | undefined;
  if (!f) {
    f = make(localeTag());
    cache.set(key, f as never);
  }
  return f;
}

export function dateFormat(opts: Intl.DateTimeFormatOptions): Intl.DateTimeFormat {
  return cached("d", opts, (tag) => new Intl.DateTimeFormat(tag, opts));
}

export function numberFormat(opts: Intl.NumberFormatOptions = {}): Intl.NumberFormat {
  return cached("n", opts, (tag) => new Intl.NumberFormat(tag, opts));
}

export function fmtNumber(n: number, opts: Intl.NumberFormatOptions = {}): string {
  return numberFormat(opts).format(n);
}

export function fmtCurrency(n: number, currency = "EUR", opts: Intl.NumberFormatOptions = {}): string {
  return numberFormat({ style: "currency", currency, ...opts }).format(n);
}

/** Dateigröße in der Sprache der Oberfläche: „2,1 MB“ bzw. „2.1 MB“ (Binärpräfixe wie Explorer/Finder, Kurzzeichen KB/MB/GB) */
export function fmtBytes(bytes?: number): string {
  if (bytes === undefined || !Number.isFinite(bytes)) return "";
  if (bytes < 1024) return `${fmtNumber(bytes)} B`;
  if (bytes < 1024 ** 2) return `${fmtNumber(Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${fmtNumber(bytes / 1024 ** 2, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} MB`;
  return `${fmtNumber(bytes / 1024 ** 3, { minimumFractionDigits: 2, maximumFractionDigits: 2 })} GB`;
}

/** 0.42 → „42 %“ bzw. „42%“ */
export function fmtPercent(ratio: number, digits = 0): string {
  return numberFormat({ style: "percent", maximumFractionDigits: digits }).format(ratio);
}

export function fmtRelativeUnit(value: number, unit: Intl.RelativeTimeFormatUnit, numeric: "auto" | "always" = "auto"): string {
  return cached("r", { numeric }, (tag) => new Intl.RelativeTimeFormat(tag, { numeric })).format(value, unit);
}

/** „Anna, Ben und Carla“ / „Anna, Ben, and Carla“ */
export function fmtList(items: string[], type: "conjunction" | "disjunction" = "conjunction"): string {
  return cached("l", { type }, (tag) => new Intl.ListFormat(tag, { type })).format(items);
}

/** Sortierung nach Sprache (Umlaute, Zahlen natürlich). */
export function collator(opts: Intl.CollatorOptions = { numeric: true, sensitivity: "base" }): Intl.Collator {
  return cached("c", opts, (tag) => new Intl.Collator(tag, opts));
}

export function capitalize(s: string): string {
  return s ? s[0]!.toLocaleUpperCase(localeTag()) + s.slice(1) : s;
}
