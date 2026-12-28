// iCalendar (.ics) aus Mailanhängen lesen – „In Kalender übernehmen“ (Rückmeldung 20.11.: in der Mailvorschau fehlen
// Termine, Teams-Links und Kontakte). Bewusst klein: VEVENT mit Titel, Beginn/Ende (UTC, mit TZID oder
// ganztägig), Ort, Beschreibung, Organisator und Teams-Link. Serienregeln werden nicht ausgewertet, nur angezeigt.

import { zonedToIso } from "./zones";

export interface IcsEvent {
  uid?: string;
  title: string;
  /** ISO (UTC) */
  start: string;
  end: string;
  allDay: boolean;
  location?: string;
  description?: string;
  organizer?: { name: string; email: string };
  /** RRULE vorhanden: Serie (wird als einzelner erster Termin übernommen) */
  recurring: boolean;
  /** METHOD:CANCEL bzw. STATUS:CANCELLED */
  cancelled: boolean;
}

function parseTime(value: string, params: Record<string, string>): { iso: string; allDay: boolean } | null {
  const date = /^(\d{4})(\d{2})(\d{2})$/.exec(value);
  if (date || params.VALUE === "DATE") {
    const m = date ?? /^(\d{4})(\d{2})(\d{2})/.exec(value);
    if (!m) return null;
    // Ganztägig: Tagesbeginn in Ortszeit (wie die übrigen ganztägigen Termine im Kalender)
    return { iso: new Date(+m[1]!, +m[2]! - 1, +m[3]!).toISOString(), allDay: true };
  }
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})?(Z)?$/.exec(value);
  if (!m) return null;
  const parts = [+m[1]!, +m[2]!, +m[3]!, +m[4]!, +m[5]!, +(m[6] ?? 0)] as const;
  if (m[7]) return { iso: new Date(Date.UTC(parts[0], parts[1] - 1, parts[2], parts[3], parts[4], parts[5])).toISOString(), allDay: false };
  return { iso: zonedToIso(...parts, params.TZID?.replace(/^"|"$/g, "")), allDay: false };
}

const unescapeText = (v: string) => v.replace(/\\n/gi, "\n").replace(/\\([,;\\])/g, "$1");

/** Alle VEVENTs einer .ics-Datei */
export function parseIcs(text: string): IcsEvent[] {
  // Zeilen entfalten (RFC 5545: Fortsetzung beginnt mit Leerzeichen/Tab)
  const lines = text.replace(/\r\n|\r/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const out: IcsEvent[] = [];
  let method = "";
  let cur: (Partial<IcsEvent> & { endRaw?: { iso: string; allDay: boolean }; duration?: string }) | null = null;
  let depth = 0;
  for (const line of lines) {
    const colon = line.indexOf(":");
    if (colon < 0) continue;
    const head = line.slice(0, colon);
    const value = line.slice(colon + 1);
    const [rawName, ...rawParams] = head.split(";");
    const name = rawName!.toUpperCase();
    const params: Record<string, string> = {};
    for (const p of rawParams) {
      const eq = p.indexOf("=");
      if (eq > 0) params[p.slice(0, eq).toUpperCase()] = p.slice(eq + 1);
    }
    if (name === "METHOD") method = value.trim().toUpperCase();
    if (name === "BEGIN" && value.trim().toUpperCase() === "VEVENT") {
      cur = { recurring: false, cancelled: false };
      depth = 0;
      continue;
    }
    if (!cur) continue;
    // Unterkomponenten (VALARM) überspringen
    if (name === "BEGIN") {
      depth += 1;
      continue;
    }
    if (name === "END" && value.trim().toUpperCase() !== "VEVENT") {
      depth = Math.max(0, depth - 1);
      continue;
    }
    if (depth > 0) continue;
    if (name === "END") {
      if (cur.start) {
        let end = cur.endRaw?.iso;
        if (!end) {
          const d = cur.duration ? durationMs(cur.duration) : cur.allDay ? 86_400_000 : 3_600_000;
          end = new Date(new Date(cur.start).getTime() + d).toISOString();
        }
        out.push({ uid: cur.uid, title: cur.title || "", start: cur.start, end, allDay: !!cur.allDay, location: cur.location, description: cur.description, organizer: cur.organizer, recurring: !!cur.recurring, cancelled: !!cur.cancelled || method === "CANCEL" });
      }
      cur = null;
      continue;
    }
    switch (name) {
      case "UID":
        cur.uid = value.trim();
        break;
      case "SUMMARY":
        cur.title = unescapeText(value).trim();
        break;
      case "LOCATION":
        cur.location = unescapeText(value).trim() || undefined;
        break;
      case "DESCRIPTION":
        cur.description = unescapeText(value).trim() || undefined;
        break;
      case "DTSTART": {
        const t = parseTime(value.trim(), params);
        if (t) (cur.start = t.iso), (cur.allDay = t.allDay);
        break;
      }
      case "DTEND": {
        const t = parseTime(value.trim(), params);
        if (t) cur.endRaw = t;
        break;
      }
      case "DURATION":
        cur.duration = value.trim();
        break;
      case "RRULE":
        cur.recurring = true;
        break;
      case "STATUS":
        if (value.trim().toUpperCase() === "CANCELLED") cur.cancelled = true;
        break;
      case "ORGANIZER":
        cur.organizer = { name: (params.CN ?? "").replace(/^"|"$/g, ""), email: value.replace(/^mailto:/i, "").trim() };
        break;
    }
  }
  return out;
}

/** ISO-8601-Dauer (P1D, PT1H30M) → ms */
function durationMs(v: string): number {
  const m = /^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/.exec(v);
  if (!m) return 3_600_000;
  const [, , w, d, h, mi, s] = m;
  return ((+(w ?? 0) * 7 + +(d ?? 0)) * 24 * 3600 + +(h ?? 0) * 3600 + +(mi ?? 0) * 60 + +(s ?? 0)) * 1000;
}

export const isIcsName = (name: string, mime?: string) => /\.ics$/i.test(name) || /text\/calendar/i.test(mime ?? "");
export const isVcfName = (name: string, mime?: string) => /\.vcf$/i.test(name) || /text\/(x-)?vcard/i.test(mime ?? "");
