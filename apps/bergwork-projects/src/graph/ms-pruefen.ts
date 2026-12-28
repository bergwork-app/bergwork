// Live-Prüfungen der Microsoft-Voraussetzungen (domain/ms-pruefung.ts): eine Anfrage je Voraussetzung, sofort, mit
// Microsoft-Code. Aufgerufen von „Neu prüfen“ (features/voraussetzungen/NeuPruefen.tsx), beim Öffnen einer betroffenen
// Ansicht für fällige Fehlschläge (gedrosselt) und von der Einrichtung. Nur lesend; was danach wieder geht, holt der
// Abgleich (`syncNow`, wenn etwas von „fehlt“ auf „ok“ springt).
// Nicht im Startpfad: wird erst beim ersten Prüfen geladen.

import type { State } from "../domain/types";
import type { GraphAccountInfo, GraphTransport } from "./types";
import { msArgOf, msArtOf, msId, msPruefung, setMsPruefung, type MsPruefung } from "../domain/ms-pruefung";
import { accessReport } from "../domain/access";
import { companyTeam } from "../domain/voraussetzungen";
import { companySetup } from "../domain/workspace";
import { scopeGranted } from "./capabilities";
import { appLog } from "../platform/applog";

export interface MsHost {
  t: GraphTransport;
  getState: () => State;
  apply: (fn: (d: State) => void) => void;
  account: () => Pick<GraphAccountInfo, "scopes" | "tenantId"> | null;
  /** Berechtigungen still neu lesen (und Lizenz-Proben); liefert das Konto danach */
  refreshAccess?: () => Promise<Pick<GraphAccountInfo, "scopes" | "tenantId"> | null>;
  /** Dienste ohne Lizenz nach dem Neu-Lesen („mail“, „teams“) */
  ohneLizenz?: () => string[];
  /** Abgleich anstoßen (wenn etwas wieder geht) */
  syncNow?: () => void;
  /** ausgelassenen Bereich wieder lesen (Kollegenkalender nach 403, #219) */
  resumeArea?: (name: string) => void;
  now?: () => number;
}

type Antwort = { status: number; code?: string; body?: unknown };

async function get(t: GraphTransport, path: string, method: "GET" | "POST" = "GET", body?: unknown): Promise<Antwort> {
  try {
    const res = await t.request({ method, path, ...(body ? { body } : {}) });
    const b = res.body as { error?: { code?: string } } | null;
    return { status: res.status, code: typeof b === "object" && b ? b.error?.code : undefined, body: res.body };
  } catch (error) {
    const e = error as { status?: number; code?: string };
    return { status: typeof e?.status === "number" ? e.status : 0, code: e?.code };
  }
}

const iso = (ms: number) => new Date(ms).toISOString();
const ok2 = (status: number) => status >= 200 && status < 300;
/** Antwort ohne Aussage (Netz, Drosselung, Störung) */
const temp = (a: Antwort) => a.status === 0 || a.status === 429 || a.status >= 500;
const urteil = (a: Antwort, at: string): MsPruefung => (ok2(a.status) ? { ok: true, at, status: a.status } : { ok: false, at, status: a.status, ...(a.code ? { code: a.code } : {}), ...(temp(a) ? { temp: true } : {}) });

/**
 * Kalender eines Kollegen: Details lesbar? Sonst, was Microsoft stattdessen zeigt (Frei/Gebucht bzw. nur Titel), damit
 * die Meldung sagt, welche Freigabe in Outlook fehlt („Kann alle Details anzeigen“).
 */
export async function pruefeKalender(t: GraphTransport, email: string, now: number): Promise<MsPruefung> {
  const at = iso(now);
  const from = iso(now);
  const to = iso(now + 86_400_000);
  const a = await get(t, `/users/${encodeURIComponent(email)}/calendar/calendarView?startDateTime=${from}&endDateTime=${to}&$top=1&$select=id`);
  const r = urteil(a, at);
  if (r.ok || r.temp || a.status === 401 || /ErrorInvalidUser|ResourceNotFound|RecipientNotFound|ErrorGroupIsUsedInNonGroupURI|MailboxNotEnabledForRESTAPI/i.test(a.code ?? "")) return r;
  // Frei/Gebucht geht in Microsoft 365 meist für alle in der Firma (Outlook zeigt den Kalender dann grau)
  const week = await get(t, "/me/calendar/getSchedule", "POST", { schedules: [email], startTime: { dateTime: from.slice(0, 19), timeZone: "UTC" }, endTime: { dateTime: iso(now + 14 * 86_400_000).slice(0, 19), timeZone: "UTC" }, availabilityViewInterval: 60 });
  const g = ok2(week.status) ? (week.body as { value?: { error?: unknown; scheduleItems?: { subject?: string; location?: string }[] }[] })?.value?.[0] : undefined;
  if (g && !g.error) return { ...r, teil: (g.scheduleItems ?? []).some((x) => x.subject || x.location) ? "limited" : "freeBusy" };
  // auch Frei/Gebucht verweigert (Fehler je Eintrag, z. B. ErrorNoFreeBusyAccess): wirklich nicht freigegeben
  if (g?.error) return { ...r, teil: "none" };
  return r;
}

/** Firmenpostfach mit Vollzugriff lesbar? */
export async function pruefePostfach(t: GraphTransport, address: string, now: number): Promise<MsPruefung> {
  return urteil(await get(t, `/users/${encodeURIComponent(address.trim())}/mailFolders/inbox?$select=id`), iso(now));
}

async function pruefeFirmenteam(t: GraphTransport, s: State, now: number): Promise<MsPruefung> {
  const team = companyTeam(s);
  const a = await get(t, "/me/joinedTeams");
  const r = urteil(a, iso(now));
  if (!r.ok) return r;
  const list = (a.body as { value?: { id: string }[] })?.value ?? [];
  return list.some((x) => x.id === team.id) ? r : { ok: false, at: r.at, status: 403, code: "notMember" };
}

async function pruefeAblage(t: GraphTransport, s: State, now: number): Promise<MsPruefung> {
  const main = companySetup(s).projectsStorage;
  if (main?.driveId && main.itemId) return urteil(await get(t, `/drives/${encodeURIComponent(main.driveId)}/items/${encodeURIComponent(main.itemId)}?$select=id`), iso(now));
  if (!main?.url) return { ok: false, at: iso(now), status: 404, code: "itemNotFound" };
  const share = `u!${btoa(unescape(encodeURIComponent(main.url))).replace(/=+$/, "").replace(/\//g, "_").replace(/\+/g, "-")}`;
  return urteil(await get(t, `/shares/${share}/driveItem?$select=id`), iso(now));
}

async function pruefePlanner(t: GraphTransport, s: State, now: number): Promise<MsPruefung> {
  const at = iso(now);
  const missing = (s.graph?.tasksAccess?.missingPlans ?? []).map((id) => s.projects.find((p) => p.id === id)?.graph?.extra?.planId).filter((x): x is string => typeof x === "string").slice(0, 5);
  for (const plan of missing) {
    const r = urteil(await get(t, `/planner/plans/${encodeURIComponent(plan)}?$select=id`), at);
    if (!r.ok) return r;
  }
  const team = companyTeam(s);
  if (!team.id) return { ok: true, at };
  return urteil(await get(t, `/groups/${encodeURIComponent(team.id)}/planner/plans?$select=id`), at);
}

const SHARED = ["Calendars.ReadWrite.Shared", "Calendars.Read.Shared", "Mail.ReadWrite.Shared", "Mail.Read.Shared"];

/** Eine Prüfung sofort, Ergebnis gemerkt; springt etwas von „fehlt“ auf „ok“, gleicht die App gleich ab */
export async function pruefe(host: MsHost, id: string): Promise<MsPruefung> {
  const now = (host.now ?? Date.now)();
  const s = host.getState();
  const art = msArtOf(id);
  const arg = msArgOf(id);
  const before = msPruefung(s, id);
  let r: MsPruefung;
  const shared = (kind: "Calendars" | "Mail") => SHARED.filter((x) => x.startsWith(kind)).some((x) => scopeGranted(host.account(), x));
  switch (art) {
    case "zugriff": {
      const account = (await host.refreshAccess?.().catch(() => null)) ?? host.account();
      const kind = account?.tenantId === "9188040d-6c67-4c5b-b112-36a304b66dad" ? "personal" : "work";
      const report = accessReport(host.getState(), account?.scopes ?? [], kind);
      const admin = report.some((x) => x.state === "admin");
      const user = report.some((x) => x.state === "user");
      const lizenz = host.ohneLizenz?.() ?? [];
      r = arg === "lizenz" ? { ok: !lizenz.length, at: iso(now), ...(lizenz.length ? { code: "lizenz" } : {}) } : { ok: !admin && !user, at: iso(now), ...(user ? { code: "scope" } : admin ? { code: "admin" } : {}) };
      break;
    }
    case "kalender":
      r = !shared("Calendars") ? { ok: false, at: iso(now), code: "scope" } : await pruefeKalender(host.t, arg ?? "", now);
      break;
    case "postfach":
      r = !shared("Mail") ? { ok: false, at: iso(now), code: "scope" } : await pruefePostfach(host.t, arg ?? "", now);
      break;
    case "firmenteam":
      r = await pruefeFirmenteam(host.t, s, now);
      break;
    case "ablage":
      r = await pruefeAblage(host.t, s, now);
      break;
    case "planner":
      r = await pruefePlanner(host.t, s, now);
      break;
  }
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog(r.ok || r.teil ? "info" : "warn", "einrichtung", `Prüfung ${art}: ${r.ok ? "ok" : `fehlt (HTTP ${r.status ?? "-"} ${r.code ?? ""}${r.teil ? ` ${r.teil}` : ""})`}`);
  host.apply((d) => {
    setMsPruefung(d, id, r);
    if (!r.ok || r.temp) return;
    // gleich sichtbar, nicht erst nach dem Abgleich
    if (art === "kalender" && arg) {
      const p = d.people.find((x) => x.email?.toLowerCase() === arg);
      if (p && d.graph?.calendarAccess?.[p.id] === "denied") d.graph = { ...d.graph, calendarAccess: { ...d.graph.calendarAccess, [p.id]: "read" } };
    }
    if (art === "ablage" && d.graph?.storageDenied) {
      d.graph = { ...d.graph };
      delete d.graph.storageDenied;
    }
  });
  // freigegeben: die 15-min-Pause nach 403 (pull.ts, #219) gleich aufheben, sonst läse der Abgleich den Kalender nicht
  if (art === "kalender" && arg && r.ok && !r.temp) host.resumeArea?.(`calendar:${arg}`);
  if (r.ok && !r.temp && before && !before.ok) host.syncNow?.();
  return r;
}

/** Ids, die gerade fällig sind (gedrosselt: je Id höchstens einmal je Minute; nur im Speicher dieser Sitzung) */
const lastRun = new Map<string, number>();
export const MS_THROTTLE_MS = 60_000;

export function gedrosselt(id: string, now = Date.now()): boolean {
  const at = lastRun.get(id);
  if (at !== undefined && now - at < MS_THROTTLE_MS) return true;
  lastRun.set(id, now);
  return false;
}

export const resetDrossel = () => lastRun.clear();

/** Kennung des Kalenders bzw. Postfachs (für Aufrufer ohne domain-Import) */
export { msId };
