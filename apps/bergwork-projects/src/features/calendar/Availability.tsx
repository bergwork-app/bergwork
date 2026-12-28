// Terminplanung (Outlook „Planungs-Assistent“ kompakt): Belegung der Teilnehmer am Termintag und
// die nächste Zeit, in der alle frei sind. Wessen Kalender Bergwork nicht liest (keine Freigabe, nicht eingebunden),
// dessen Frei/Gebucht kommt im echten Modus aus Outlook (getSchedule); ohne Antwort steht „unbekannt“ da.

import { useEffect, useState } from "react";
import { Sparkles } from "../../ui/icons";
import type { CalendarEvent, ID, Person, State } from "../../domain/types";
import { busyOf, findFreeSlot } from "../../domain/calendar-series";
import { addDays, fmtDate, fmtTime, startOfDay } from "../../domain/dates";
import { getMode } from "../../store/store";
import { graphSync } from "../../graph/boot";
import type { ScheduleBusy } from "../../graph/schedule";
import { Avatar, Btn } from "../../ui/primitives";
import { t as tr } from "../../i18n";
import { resolvePersonIds } from "../../domain/person-ref";
import { Loading } from "../../ui/Loading";

const FROM = 7;
const TO = 19;
const HORIZON_DAYS = 15;

/** Personen, deren Kalender Bergwork liest (eigener + eingebundene, sofern freigegeben) */
export function loadedCalendars(s: State): Set<ID> {
  const ids = new Set<ID>([s.me, ...resolvePersonIds(s, s.personalSetup?.[s.me]?.calendarIds ?? [])]);
  for (const [id, access] of Object.entries(s.graph?.calendarAccess ?? {})) if (access === "denied") ids.delete(id);
  return ids;
}

type Schedules = Record<string, ScheduleBusy[] | "unknown" | "loading">;

/** Frei/Gebucht aus Outlook für die übrigen (nur echter Modus) */
function useSchedules(s: State, people: Person[], ev: CalendarEvent): Schedules {
  const loaded = loadedCalendars(s);
  const wanted = getMode() === "demo" ? [] : people.filter((p) => !loaded.has(p.id) && p.email).map((p) => p.email.toLowerCase());
  const key = `${wanted.sort().join(",")}|${dayKeyOf(ev.start)}`;
  const [state, setState] = useState<{ key: string; value: Schedules }>({ key: "", value: {} });
  useEffect(() => {
    const transport = graphSync()?.transport;
    if (!wanted.length || !transport) return;
    let live = true;
    setState({ key, value: Object.fromEntries(wanted.map((e) => [e, "loading" as const])) });
    const from = startOfDay(new Date(ev.start));
    void import("../../graph/schedule")
      .then(({ getSchedule }) => getSchedule(transport, wanted, from, addDays(from, HORIZON_DAYS)))
      .then((list) => live && setState({ key, value: Object.fromEntries(list.map((r) => [r.email.toLowerCase(), r.busy ?? ("unknown" as const)])) }))
      .catch(() => live && setState({ key, value: Object.fromEntries(wanted.map((e) => [e, "unknown" as const])) }));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return state.key === key ? state.value : {};
}

const dayKeyOf = (iso: string) => iso.slice(0, 10);

export function Availability({ s, ev, people, onMove }: { s: State; ev: CalendarEvent; people: Person[]; onMove: (start: Date, end: Date) => void }) {
  const day = startOfDay(new Date(ev.start));
  const from = new Date(day).setHours(FROM, 0, 0, 0);
  const to = new Date(day).setHours(TO, 0, 0, 0);
  const span = to - from;
  const start = new Date(ev.start).getTime();
  const end = new Date(ev.end).getTime();
  const pct = (t: number) => `${(Math.max(0, Math.min(span, t - from)) / span) * 100}%`;
  const schedules = useSchedules(s, people, ev);
  // der gerade geplante Termin steht bei Eingeladenen schon als belegt in Outlook
  const notThis = (b: { start: number; end: number }) => !(b.start === start && b.end === end);
  const rows = people.map((p) => {
    const outside = schedules[p.email?.toLowerCase() ?? ""];
    const busy = Array.isArray(outside)
      ? outside.filter(notThis).filter((b) => b.end > from && b.start < to).map((b, i) => ({ ...b, eventId: `sched-${i}` }))
      : busyOf(s, p.id, new Date(from), new Date(to), ev);
    const unknown = outside === "unknown" || outside === "loading";
    return { p, busy, unknown, loading: outside === "loading", conflict: !unknown && busy.some((b) => b.start < end && b.end > start) };
  });
  const conflicts = rows.filter((r) => r.conflict);
  const extraBusy = Object.values(schedules).flatMap((x) => (Array.isArray(x) ? x.filter(notThis) : []));
  const slot = conflicts.length ? findFreeSlot(s, people.map((p) => p.id), end - start, new Date(Math.max(start, Date.now())), { ignore: ev, extraBusy }) : null;
  const unknown = rows.filter((r) => r.unknown && !r.loading);
  return (
    <div className="cal-avail">
      <div className="cal-avail-scale" aria-hidden>
        {[8, 10, 12, 14, 16, 18].map((h) => (
          <span key={h} style={{ left: pct(new Date(day).setHours(h)) }}>
            {h}
          </span>
        ))}
      </div>
      {rows.map(({ p, busy, conflict, unknown: u, loading }) => (
        <div key={p.id} className={`cal-avail-row${conflict ? " is-conflict" : ""}${u ? " is-unknown" : ""}`}>
          <span className="cal-avail-who">
            <Avatar person={p} size={18} title={false} />
            <span className="app-ellipsis">{p.name.split(" ")[0]}</span>
            {/* Frei/Gebucht aus Outlook kommt noch (ui/Loading.tsx, erst nach 300 ms) */}
            {loading && <Loading inline />}
          </span>
          <span className="cal-avail-bar" role="img" aria-label={u ? tr("termine.availabilityUnknown", { name: p.name }) : conflict ? tr("calendar.busy", { name: p.name }) : tr("calendar.free", { name: p.name })}>
            <span className="cal-avail-slot" style={{ left: pct(start), width: `calc(${pct(end)} - ${pct(start)})` }} />
            {busy.map((b) => (
              <span key={b.eventId} className={`cal-avail-busy is-${b.showAs}`} style={{ left: pct(b.start), width: `calc(${pct(b.end)} - ${pct(b.start)})` }} />
            ))}
          </span>
        </div>
      ))}
      {unknown.length > 0 && <div className="cal-avail-hint app-muted">{tr("termine.availabilityUnknownHint", { names: unknown.map((r) => r.p.name).join(", ") })}</div>}
      {conflicts.length > 0 && (
        <div className="cal-avail-hint">
          <span className="app-muted">{conflicts.length === 1 ? tr("calendar.isBusy", { name: conflicts[0]!.p.name }) : tr("calendar.attendeesBusy", { count: conflicts.length })}</span>
          {slot && (
            <Btn variant="ghost" icon={<Sparkles size={14} />} onClick={() => onMove(slot.start, slot.end)}>
              {fmtDate(slot.start, { weekday: true })}, {fmtTime(slot.start)}
            </Btn>
          )}
        </div>
      )}
    </div>
  );
}
