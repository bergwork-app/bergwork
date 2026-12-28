// Frei/Gebucht von Kollegen, deren Kalender Bergwork nicht liest (keine Freigabe oder nicht eingebunden):
// `POST /me/calendar/getSchedule` (reicht Calendars.ReadWrite, keine neue Berechtigung). Liefert nur Zeiten und
// Status, keine Inhalte – wie der Planungs-Assistent in Outlook.

import type { GraphTransport } from "./types";
import { fromGraphTime, toGraphTime } from "./convert";
import { addDays, startOfWeek } from "../domain/dates";

export interface ScheduleBusy {
  start: number;
  end: number;
  showAs: "busy" | "tentative" | "oof" | "elsewhere";
  /** nur bei Freigabe „Titel und Orte“ (Exchange liefert sie dann mit) */
  subject?: string;
  location?: string;
}

/** Ergebnis je Adresse: belegte Zeiten oder Grund, warum Outlook keine liefert */
export interface ScheduleResult {
  email: string;
  busy?: ScheduleBusy[];
  error?: string;
}

interface GScheduleItem {
  status?: string;
  subject?: string;
  location?: string;
  start: { dateTime: string; timeZone?: string };
  end: { dateTime: string; timeZone?: string };
}
interface GSchedule {
  scheduleId: string;
  scheduleItems?: GScheduleItem[];
  error?: { message?: string; responseCode?: string };
}

const STATUS: Record<string, ScheduleBusy["showAs"] | undefined> = { busy: "busy", tentative: "tentative", oof: "oof", workingElsewhere: "elsewhere" };

/** Höchstens 20 Adressen je Anfrage (Graph-Grenze), Zeitraum höchstens 62 Tage */
export const SCHEDULE_CHUNK = 20;
export const SCHEDULE_MAX_DAYS = 62;

/**
 * Zeitraum für Frei/Gebucht im Abgleich (Kollegen, deren Kalender nur Frei/Gebucht freigegeben ist): ab Montag der
 * Vorwoche acht volle Wochen – deckt Tag/Woche/Monat rund um heute und bleibt unter der 62-Tage-Grenze.
 */
export function freeBusyWindow(now: number): { from: Date; to: Date } {
  const from = startOfWeek(addDays(new Date(now), -7));
  return { from, to: addDays(from, 56) };
}

/** Intervall der `availabilityView` im Abgleich: eine Stunde (8 Wochen × 24 Zeichen je Person, die Einträge sind minutengenau) */
export const FREEBUSY_INTERVAL = 60;

/**
 * Frei/Gebucht je Adresse. `interval` (Minuten) gilt nur für `availabilityView`; berg:work liest die Einträge
 * (`scheduleItems`), daher genügt das Standardintervall. Status „free“ und „unknown“ fallen weg (wie Outlook: leer).
 */
export async function getSchedule(t: GraphTransport, emails: string[], from: Date, to: Date, interval = 30): Promise<ScheduleResult[]> {
  const out: ScheduleResult[] = [];
  for (let i = 0; i < emails.length; i += SCHEDULE_CHUNK) {
    const chunk = emails.slice(i, i + SCHEDULE_CHUNK);
    const res = await t.request<{ value: GSchedule[] }>({
      method: "POST",
      path: "/me/calendar/getSchedule",
      headers: { prefer: 'outlook.timezone="UTC"' },
      body: { schedules: chunk, startTime: toGraphTime(from.toISOString()), endTime: toGraphTime(to.toISOString()), availabilityViewInterval: interval },
    });
    for (const email of chunk) {
      const g = res.body.value.find((x) => x.scheduleId.toLowerCase() === email.toLowerCase());
      if (!g) out.push({ email, error: "missing" });
      else if (g.error) out.push({ email, error: g.error.responseCode ?? g.error.message ?? "error" });
      else
        out.push({
          email,
          busy: (g.scheduleItems ?? [])
            .map((x) => ({ start: new Date(fromGraphTime(x.start)).getTime(), end: new Date(fromGraphTime(x.end)).getTime(), showAs: STATUS[x.status ?? "busy"], ...(x.subject ? { subject: x.subject } : {}), ...(x.location ? { location: x.location } : {}) }))
            .filter((x): x is ScheduleBusy => !!x.showAs)
            .sort((a, b) => a.start - b.start),
        });
    }
  }
  return out;
}
