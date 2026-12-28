// Ampel für Outlook: höchstens vier gleichzeitige Anfragen je App und Postfach (learn.microsoft.com/graph/throttling-limits
// #outlook-service-limits: „Four concurrent requests“, gilt je App-ID und Postfach). Gemeinsam für alle Wege dieser App
// (voller Abgleich, Puls, Warteschlange/Versand, Vorschau): jede Anfrage an Mail, Kalender oder Kontakte eines Postfachs
// wartet hier, bis ein Platz frei ist. SharePoint/OneDrive, Planner, Teams sind nicht betroffen (eigene Grenzen).
//
// $batch (learn.microsoft.com/graph/throttling-limits#outlook-service-limits-for-json-batching): ungeordnet schickt Graph
// bis zu vier Teilanfragen gleichzeitig an Outlook → je Postfach min(4, Anzahl) Plätze; mit `dependsOn`-Kette eine nach
// der anderen → ein Platz.
//
// Rückmeldung 26.11.2026: robuster gegenüber Microsoft 365): vorher schickte der volle Abgleich über `batchGet`
// bis zu drei Pakete gleichzeitig (`BATCH_PARALLEL`) – bis zu zwölf gleichzeitige Outlook-Anfragen auf das eigene
// Postfach.

import { appLog } from "../platform/applog";

export const OUTLOOK_CONCURRENCY = 4;

/** Outlook-Bereiche unter /me, /users/{id} (Mail, Kalender, Kontakte, Postfach-Einstellungen, Kategorien) */
const OUTLOOK = /^(messages|mailfolders|sendmail|events|calendar|calendars|calendarview|calendargroups|contacts|contactfolders|mailboxsettings|outlook|inferenceclassification|findmeetingtimes)$/;
/** Gruppenpostfach (Teams-/Gruppenkalender, Unterhaltungen) */
const GROUP_OUTLOOK = /^(events|calendar|calendarview|conversations|threads)$/;

/** Postfach einer Anfrage (`u:<adresse oder id>`, ohne bekannte eigene Adresse `me`; `g:<gruppe>`) oder nichts (kein Outlook) */
export function mailboxOf(path: string, self?: string): string | undefined {
  const rel = path.replace(/^https?:\/\/[^/]+/, "").replace(/^\/(v1\.0|beta)(?=\/)/, "").split("?")[0]!;
  const m = /^\/?(me|users\/([^/]+)|groups\/([^/]+))\/([^/(]+)/i.exec(rel);
  if (!m) return undefined;
  const area = m[4]!.toLowerCase();
  if (m[3]) return GROUP_OUTLOOK.test(area) ? `g:${decodeURIComponent(m[3]).toLowerCase()}` : undefined;
  if (!OUTLOOK.test(area)) return undefined;
  if (!m[2]) return self ? `u:${self.toLowerCase()}` : "me";
  return `u:${decodeURIComponent(m[2]).toLowerCase()}`;
}

/** Plätze je Postfach, die eine Anfrage belegt (leer = keine Outlook-Anfrage) */
export function outlookSlots(req: { method: string; path: string; body?: unknown }, self?: string): Map<string, number> {
  const out = new Map<string, number>();
  const path = req.path.replace(/^https?:\/\/[^/]+/, "").replace(/^\/(v1\.0|beta)(?=\/)/, "").split("?")[0];
  if (path === "/$batch") {
    const reqs = ((req.body as { requests?: { url?: string; dependsOn?: string[] }[] } | undefined)?.requests ?? []).filter((r) => typeof r.url === "string");
    // vollständig nacheinander: jede außer der ersten hängt an einer anderen
    const sequential = reqs.length > 1 && reqs.slice(1).every((r) => r.dependsOn?.length);
    const count = new Map<string, number>();
    for (const r of reqs) {
      const key = mailboxOf(r.url!.startsWith("/") ? r.url! : `/${r.url}`, self);
      if (key) count.set(key, (count.get(key) ?? 0) + 1);
    }
    for (const [key, n] of count) out.set(key, sequential ? 1 : Math.min(OUTLOOK_CONCURRENCY, n));
    return out;
  }
  const key = mailboxOf(req.path, self);
  if (key) out.set(key, 1);
  return out;
}

interface Waiter {
  slots: Map<string, number>;
  /** vor den Abgleich (#323): wartet vor allen anderen, nur hinter früheren mit Vorrang */
  vorrang?: boolean;
  at: number;
  grant: () => void;
}

export interface GateStats {
  /** Anfragen, die warten mussten */
  waited: number;
  /** zusammen gewartet (ms) */
  waitedMs: number;
  /** längste Wartezeit (ms) */
  maxMs: number;
  /** höchste Belegung eines Postfachs */
  peak: number;
}

/**
 * Gewichtete Ampel je Postfach. Reihenfolge je Postfach wie angefragt (wer früher wartet, kommt früher dran), Anfragen
 * mit Vorrang (was jemand gerade tut, z. B. Mails hinausziehen) vor allen anderen; ein Wartender für Postfach A hält
 * Anfragen an Postfach B nicht auf.
 */
export function createMailboxGate(limit = OUTLOOK_CONCURRENCY, now: () => number = Date.now) {
  const used = new Map<string, number>();
  const waiters: Waiter[] = [];
  let stats: GateStats = { waited: 0, waitedMs: 0, maxMs: 0, peak: 0 };
  let logged = now();

  const fits = (slots: Map<string, number>, blocked: Set<string>) => [...slots].every(([k, n]) => !blocked.has(k) && (used.get(k) ?? 0) + Math.min(n, limit) <= limit);
  const take = (slots: Map<string, number>) => {
    for (const [k, n] of slots) {
      const v = (used.get(k) ?? 0) + Math.min(n, limit);
      used.set(k, v);
      if (v > stats.peak) stats.peak = v;
    }
  };
  const pump = () => {
    const blocked = new Set<string>();
    for (let i = 0; i < waiters.length; ) {
      const w = waiters[i]!;
      if (fits(w.slots, blocked)) {
        waiters.splice(i, 1);
        take(w.slots);
        const ms = now() - w.at;
        stats.waited += 1;
        stats.waitedMs += ms;
        if (ms > stats.maxMs) stats.maxMs = ms;
        w.grant();
        continue;
      }
      for (const k of w.slots.keys()) blocked.add(k);
      i += 1;
    }
  };
  /** Sammelzeile je Minute: wie lange Anfragen an der Ampel warteten */
  const maybeLog = () => {
    const t = now();
    if (t - logged < 60_000) return;
    if (stats.waited) {
      // i18n-ignore (Protokoll, nicht für Nutzer)
      appLog("info", "drossel", `Outlook-Ampel (≤ ${limit} gleichzeitig je Postfach): ${stats.waited} Anfragen warteten in ${Math.round((t - logged) / 1000)} s, zusammen ${Math.round(stats.waitedMs / 100) / 10} s, längstens ${stats.maxMs} ms, Belegung bis ${stats.peak}`);
    }
    stats = { waited: 0, waitedMs: 0, maxMs: 0, peak: 0 };
    logged = t;
  };

  return {
    /** Plätze belegen (wartet, bis frei); liefert das Freigeben (mehrfacher Aufruf harmlos) */
    async enter(slots: Map<string, number>, opts: { vorrang?: boolean } = {}): Promise<() => void> {
      if (!slots.size) return () => undefined;
      maybeLog();
      const vorrang = !!opts.vorrang;
      // Vorrang (#323, Mails hinausziehen, während der Abgleich liest): an der Schlange des Abgleichs vorbei, die Grenze
      // von vier gleichzeitigen Anfragen je Postfach gilt trotzdem
      const davor = (w: Waiter) => (!vorrang || w.vorrang) && [...w.slots.keys()].some((k) => slots.has(k));
      if (!waiters.some(davor) && fits(slots, new Set())) take(slots);
      else
        await new Promise<void>((grant) => {
          const w = { slots, at: now(), grant, vorrang };
          const i = vorrang ? waiters.findIndex((x) => !x.vorrang) : -1;
          if (i < 0) waiters.push(w);
          else waiters.splice(i, 0, w);
        });
      let open = true;
      return () => {
        if (!open) return;
        open = false;
        for (const [k, n] of slots) {
          const v = (used.get(k) ?? 0) - Math.min(n, limit);
          if (v > 0) used.set(k, v);
          else used.delete(k);
        }
        pump();
      };
    },
    /** belegte Plätze je Postfach (Tests, Diagnose) */
    inUse: (key: string) => used.get(key) ?? 0,
    waiting: () => waiters.length,
  };
}

export type MailboxGate = ReturnType<typeof createMailboxGate>;
