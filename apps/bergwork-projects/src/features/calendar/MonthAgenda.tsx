// Monatsraster (Chips + Tages-Arbeitssumme) und Agenda (Liste nach Tagen).

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { Briefcase, Clock3 } from "../../ui/icons";
import type { ID, Person, Project, State } from "../../domain/types";
import { addDays, dayKey, fromDayKey, fmtDate, fmtDuration, fmtTime, sameDay, startOfDay, weekdayLabels, weekdayShort } from "../../domain/dates";
import { project as projectOf } from "../../domain/selectors";
import { Avatar, AvatarStack, Empty, ProjectIcon, useMobile } from "../../ui/primitives";
import { usePopover } from "../tasks/pickers";
import { setPasteSlot } from "./pasteSlot";
import { blockColor, colorStyle } from "./colors";
import { boundsOf, isFreeBusy, overlapMs, type Block } from "./model";
import { freeBusyClass, freeBusyTip, freeBusyTitle } from "./freebusy";
import { daySegment, segmentTime } from "./segment";
import { packBars } from "./layout";
import { activityById } from "../../domain/indexes";
import type { Draft } from "./TimeGrid";
import { eventById } from "../../domain/calendar-series";
import { dropDone, startDrag, swallowNextClick, useDropZone } from "../../ui/dnd";
import { mutate } from "../../store/store";
import { canMoveEvents } from "./commands";
import { pasteEvents } from "../../domain/clipboard";
import { calendarLabel, toCalendar } from "../dnd/targets";
import { t as tr } from "../../i18n";
import "../../i18n/planung";
import { personCalendarColor } from "../../domain/calendar-colors";


function Who({ s, b, size }: { s: State; b: Block; size: number }) {
  const people = b.userIds.map((id) => s.people.find((p) => p.id === id)).filter((p): p is Person => !!p);
  return people.length > 1 ? <AvatarStack people={people} size={size} max={2} /> : <Avatar person={people[0]} size={size} title={false} color={people[0] ? personCalendarColor(s, people[0].id) : undefined} />;
}

function workMs(blocks: Block[], day: Date) {
  return blocks.filter((b) => b.kind === "work").reduce((sum, b) => sum + overlapMs(b, day), 0);
}

/** Termin über mehrere Tage (auch über Mitternacht): im Monat ein Balken über seine Tage */
const multiDay = (b: Block) => b.kind === "event" && daySegment(b, new Date(b.start)).count > 1;

/** Balken je Woche (Zeile des Monatsrasters) auf Plätze verteilen; Ergebnis je Tag: Platz → Termin */
function weekSlots(days: Date[], blocks: Block[]): Map<string, Block[]> {
  const out = new Map<string, Block[]>();
  for (let w = 0; w < days.length; w += 7) {
    const week = days.slice(w, w + 7);
    const items = blocks.filter(multiDay).flatMap((b) => {
      const hit = week.map((d) => overlapMs(b, d) > 0);
      const first = hit.indexOf(true);
      return first < 0 ? [] : [{ b, first, last: hit.lastIndexOf(true) }];
    });
    for (const it of packBars(items)) for (let i = it.first; i <= it.last; i += 1) {
      const key = dayKey(week[i]!);
      const slots = out.get(key) ?? out.set(key, []).get(key)!;
      slots[it.row] = it.b;
    }
  }
  return out;
}

function label(s: State, b: Block): { title: string; project?: Project; sub?: string } {
  if (b.kind === "event") {
    const e = eventById(s, b.id);
    return { title: e?.title ?? "", project: e?.projectId ? projectOf(s, e.projectId) : undefined };
  }
  const a = s.activities.find((x) => x.id === b.id);
  const p = a ? projectOf(s, a.projectId) : undefined;
  const t = a?.taskId ? s.tasks.find((x) => x.id === a.taskId)?.title : undefined;
  return { title: p?.name ?? "", project: p, sub: t };
}

export function MonthGrid(props: { s: State; days: Date[]; month: Date; blocks: Block[]; now: Date; selectedId: ID | null; onSelect: (id: ID) => void; onDay: (d: Date) => void; onDraft: (d: Draft) => void; multiUser: boolean }) {
  // Aufgaben, Mails, Kontakte auf einen Tag: Termin um 9 Uhr
  const zone = useDropZone<HTMLDivElement>({
    resolve: (target, p) => {
      const cell = target.closest<HTMLElement>("[data-day]");
      if (cell && p.kind === "event" && p.items.length === 1) {
        // Termin auf einen anderen Tag (Uhrzeit bleibt); Strg/Alt = Kopie
        const ev = eventById(props.s, p.items[0]!.id);
        if (!ev) return null;
        const start = fromDayKey(cell.dataset.day!);
        const from = new Date(ev.start);
        start.setHours(from.getHours(), from.getMinutes(), 0, 0);
        if (sameDay(start, from)) return null;
        return {
          key: `day:${cell.dataset.day}`,
          el: cell,
          label: p.copy ? tr("calendar.copyHere") : tr("calendar.moveHere"),
          run: (q) => {
            if (!q.copy && !canMoveEvents([ev.id])) return;
            mutate(q.copy ? tr("calendar.eventCopied") : tr("calendar.eventMoved"), (d) => void pasteEvents(d, [ev.id], start, q.copy ? "copy" : "cut"));
            dropDone(q.copy ? tr("calendar.eventCopied") : tr("calendar.moved", { title: ev.title }));
          },
        };
      }
      const label = calendarLabel(p);
      if (!cell || !label) return null;
      const start = fromDayKey(cell.dataset.day!);
      start.setHours(9, 0, 0, 0);
      return { key: `day:${cell.dataset.day}`, el: cell, label, effect: "copy", run: (q) => toCalendar(q, start) };
    },
  });
  const { s, days, blocks } = props;
  const pick = usePickDays(props.onDraft, s.me);
  // Wie viele ganze Zeilen passen in eine Zelle (Outlook/Google): Rest als „+n weitere“, Klick zeigt die Tagesliste
  const grid = useRef<HTMLDivElement>(null);
  const [cellH, setCellH] = useState(0);
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => {
      const cell = el.querySelector<HTMLElement>(".cal-mcell");
      if (cell) setCellH(cell.clientHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const mobile = useMobile();
  const capacity = cellH ? Math.max(0, Math.floor((cellH - (mobile ? 4 : 10) - CELL_HEAD) / CHIP_ROW)) : 3;
  const pop = usePopover<string>();
  const chip = (b: Block, ms: number | undefined, running: boolean, day?: Date) => {
    if (isFreeBusy(b)) {
      const tip = freeBusyTip(s, b);
      return (
        <span key={b.id} className={`cal-mchip ${freeBusyClass(b)}`} style={colorStyle(blockColor(s, b, true))} data-tip={tip} aria-label={tip}>
          {props.multiUser && <Who s={s} b={b} size={14} />}
          {!b.allDay && <span className="cal-mchip-time app-num">{fmtTime(new Date(b.start))}</span>}
          <span className="app-ellipsis">{freeBusyTitle(b)}</span>
        </span>
      );
    }
    const l = label(s, b);
    // Balkenstück eines mehrtägigen Termins: Titel nur am ersten Tag bzw. am Wochenanfang, Kanten zum Nachbartag offen
    const seg = day ? daySegment(b, day) : null;
    const bar = seg && seg.count > 1 ? seg : null;
    const lead = !bar || bar.index === 1 || day!.getDay() === 1;
    const cls = bar ? `${bar.index > 1 ? " is-cont-left" : ""}${bar.index < bar.count ? " is-cont-right" : ""}` : "";
    return (
      <button key={b.id} type="button" className={`cal-mchip is-${b.kind}${b.allDay ? " is-allday" : ""}${bar ? " is-bar" : ""}${cls}${running ? " is-running" : ""}${props.selectedId && b.ids.includes(props.selectedId) ? " is-selected" : ""}`} style={colorStyle(blockColor(s, b, props.multiUser))} data-clip-kind={b.kind === "event" ? "event" : undefined} data-clip-id={b.kind === "event" ? b.id : undefined} aria-label={bar && !lead ? `${l.title} · ${tr("planung.dayOf", { index: bar.index, count: bar.count })}` : undefined} onClick={() => props.onSelect(b.id)} onPointerDown={(e) => b.kind === "event" && startDrag(e, () => ({ kind: "event", items: [{ kind: "event", id: b.id, title: eventById(s, b.id)?.title ?? tr("common.event") }] }), { allowInteractive: true })}>
        {lead && props.multiUser && <Who s={s} b={b} size={14} />}
        {b.kind === "activity" ? l.project ? <ProjectIcon project={l.project} size={12} /> : <Clock3 size={11} /> : !b.allDay && lead && !seg?.fromBefore && <span className="cal-mchip-time app-num">{fmtTime(new Date(b.start))}</span>}
        {lead && <span className="app-ellipsis">{l.title}</span>}
        {ms !== undefined && <span className="cal-mchip-time app-num">{fmtDuration(ms)}</span>}
      </button>
    );
  };
  const slots = weekSlots(days, blocks);
  return (
    <div className="cal-month" ref={zone}>
      <div className="cal-month-head">
        {weekdayLabels().map((w) => (
          <span key={w}>{w}</span>
        ))}
      </div>
      <div className="cal-month-grid" ref={grid}>
        {days.map((d) => {
          // zuerst die Plätze der Balken (gleiche Höhe in der ganzen Woche, leere Plätze als Lücke), dann der Rest des Tages
          const barSlots = slots.get(dayKey(d)) ?? [];
          const items: Item[] = [...Array.from(barSlots, (b) => (b ? { b, running: false, day: d } : null)), ...dayItems(s, blocks, d).filter((x) => !multiDay(x.b))];
          const work = workMs(blocks, d);
          const max = items.length <= capacity ? items.length : Math.max(0, capacity - 1);
          const hidden = items.slice(max).filter(Boolean).length;
          return (
            <div
              key={dayKey(d)}
              data-day={dayKey(d)}
              className={`cal-mcell${d.getMonth() !== props.month.getMonth() ? " is-out" : ""}${sameDay(d, props.now) ? " is-today" : ""}${pick.has(d) ? " is-picked" : ""}`}
              onPointerDown={(e) => pick.down(e, d)}
              onPointerMove={() => setPasteSlot({ at: startOfDay(d), dayOnly: true, userId: null })}
              onPointerLeave={() => setPasteSlot(null)}
              onDoubleClick={(e) => {
                if ((e.target as Element).closest("button")) return;
                const start = startOfDay(d);
                start.setHours(9);
                props.onDraft({ start, end: new Date(start.getTime() + 3600_000), userId: s.me });
              }}
            >
              <div className="cal-mcell-head">
                <button type="button" className="cal-mcell-num" onClick={() => props.onDay(d)} data-tip={tr("calendar.dayView")}>
                  {d.getDate()}
                </button>
                {work > 0 && (
                  <span className="cal-mcell-sum app-num" data-tip={tr("common.workingTime")}>
                    {fmtDuration(work)}
                  </span>
                )}
              </div>
              {items.slice(0, max).map((x, i) => (x ? chip(x.b, x.ms, x.running, x.day) : <span key={`slot${i}`} className="cal-mslot" aria-hidden />))}
              {hidden > 0 && (
                <button type="button" className="cal-mmore" aria-expanded={pop.openKey === dayKey(d)} onClick={(e) => pop.open(e.currentTarget.closest<HTMLElement>(".cal-mcell") ?? e.currentTarget, dayKey(d), fmtDate(d, { weekday: true }), 260)}>
                  +{hidden}
                  <span className="cal-mmore-word"> {tr("common.more")}</span>
                </button>
              )}
            </div>
          );
        })}
      </div>
      {pop.render((key) => {
        const d = fromDayKey(key);
        return (
          <div className="cal-daylist">
            <button type="button" className={`cal-daylist-head${sameDay(d, props.now) ? " is-today" : ""}`} data-tip={tr("calendar.dayView")} onClick={() => (pop.close(), props.onDay(d))}>
              <span className="cal-daylist-wd">{weekdayShort(d)}</span>
              <span className="cal-daylist-num app-num">{d.getDate()}</span>
            </button>
            <div className="cal-daylist-items" onClick={() => pop.close()}>{dayItems(s, blocks, d).map(({ b, ms, running }) => chip(b, ms, running))}</div>
          </div>
        );
      })}
    </div>
  );
}

/** Monat: über mehrere Tage aufziehen (Outlook) = ganztägiger Entwurf über diese Tage; ein Tag bleibt beim Doppelklick */
function usePickDays(onDraft: (d: Draft) => void, me: ID) {
  const [range, setRange] = useState<[string, string] | null>(null);
  const down = (e: ReactPointerEvent, d: Date) => {
    if (e.button !== 0 || e.pointerType === "touch" || (e.target as Element).closest("button")) return;
    e.preventDefault();
    const a = dayKey(d);
    let z = a;
    const move = (ev: PointerEvent) => {
      const k = document.elementFromPoint(ev.clientX, ev.clientY)?.closest<HTMLElement>(".cal-mcell[data-day]")?.dataset.day;
      if (k && k !== z) setRange([a, (z = k)].sort() as [string, string]);
    };
    const end = (commit: boolean) => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setRange(null);
      if (!commit || z === a) return;
      swallowNextClick();
      const [from, to] = [a, z].sort();
      onDraft({ start: fromDayKey(from!), end: addDays(fromDayKey(to!), 1), userId: me, allDay: true });
    };
    const up = () => end(true);
    const cancel = () => end(false);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  const has = (d: Date) => !!range && dayKey(d) >= range[0] && dayKey(d) <= range[1];
  return { down, has };
}

const CELL_HEAD = 28;
const CHIP_ROW = 24;

/** Einträge eines Tages: Termine einzeln (ganztägige zuerst), Tätigkeiten je Projekt (und Person) zusammengefasst */
type Item = { b: Block; ms?: number; running: boolean; day?: Date } | null;

function dayItems(s: State, blocks: Block[], d: Date): { b: Block; ms?: number; running: boolean }[] {
  const [d0, d1] = boundsOf(d);
  const inDay = blocks.filter((b) => b.end > d0 && b.start < d1);
  const events = inDay.filter((b) => b.kind === "event" || isFreeBusy(b)).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start);
  const groups = new Map<string, { first: Block; ms: number; running: boolean }>();
  for (const b of inDay) {
    if (b.kind !== "activity") continue;
    const a = activityById(s, b.id);
    const key = `${a?.projectId}|${b.userId}`;
    const ms = overlapMs(b, d);
    const g = groups.get(key);
    if (g) {
      g.ms += ms;
      g.running ||= b.running;
    } else groups.set(key, { first: b, ms, running: b.running });
  }
  return [...events.map((b) => ({ b, running: false })), ...[...groups.values()].map((g) => ({ b: g.first, ms: g.ms, running: g.running }))];
}

export function Agenda(props: { s: State; days: Date[]; blocks: Block[]; now: Date; selectedId: ID | null; onSelect: (id: ID) => void; onDay: (d: Date) => void; multiUser: boolean }) {
  const { s, days, blocks } = props;
  const groups = days
    .map((d) => ({ d, items: blocks.filter((b) => overlapMs(b, d) > 0).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start || (a.kind === "work" ? -1 : 1)) }))
    .filter((g) => g.items.length);
  if (!groups.length) return <Empty laden="calendar">{tr("calendar.nothingInThisPeriod")}</Empty>;
  return (
    <div className="cal-agenda">
      {groups.map(({ d, items }) => (
        <section key={dayKey(d)} className="cal-agenda-day">
          <button type="button" className={`cal-agenda-date${sameDay(d, props.now) ? " is-today" : ""}`} onClick={() => props.onDay(d)}>
            <span className="cal-agenda-num">{d.getDate()}</span>
            <span>
              {weekdayShort(d)}, {fmtDate(d)}
              {sameDay(d, props.now) && <span className="app-muted"> {tr("calendar.today")}</span>}
              {sameDay(d, addDays(props.now, 1)) && <span className="app-muted"> {tr("calendar.tomorrow")}</span>}
            </span>
          </button>
          <ul>
            {items.map((b) => {
              if (isFreeBusy(b)) {
                const tip = freeBusyTip(s, b);
                return (
                  <li key={b.id}>
                    <div className={`cal-agenda-row ${freeBusyClass(b)}`} style={colorStyle(blockColor(s, b, true))} data-tip={tip} aria-label={tip}>
                      <span className="cal-agenda-time app-num">{segmentTime(b, d)}</span>
                      <span className="cal-agenda-kind">
                        <span className="cal-dot" />
                      </span>
                      {props.multiUser && <Who s={s} b={b} size={18} />}
                      <span className="cal-agenda-title app-ellipsis">
                        {freeBusyTitle(b)}
                        {b.fb?.location && <span className="app-muted"> · {b.fb.location}</span>}
                      </span>
                    </div>
                  </li>
                );
              }
              const l = b.kind === "work" ? { title: tr("common.workingTime"), project: undefined, sub: undefined } : label(s, b);
              const ev = b.kind === "event" ? eventById(s, b.id) : undefined;
              const seg = daySegment(b, d);
              return (
                <li key={b.id}>
                  <button type="button" className={`cal-agenda-row is-${b.kind}${b.running ? " is-running" : ""}${props.selectedId && b.ids.includes(props.selectedId) ? " is-selected" : ""}`} style={colorStyle(blockColor(s, b, props.multiUser))} data-clip-kind={b.kind === "event" ? "event" : undefined} data-clip-id={b.kind === "event" ? b.id : undefined} onClick={() => props.onSelect(b.id)}>
                    <span className="cal-agenda-time app-num">{segmentTime(b, d)}</span>
                    <span className="cal-agenda-kind">{b.kind === "event" ? <span className="cal-dot" /> : b.kind === "work" ? <Briefcase size={13} /> : <Clock3 size={13} />}</span>
                    {props.multiUser && <Who s={s} b={b} size={18} />}
                    {l.project && <ProjectIcon project={l.project} size={14} />}
                    <span className="cal-agenda-title app-ellipsis">
                      {l.title}
                      {l.sub && <span className="app-muted"> · {l.sub}</span>}
                      {seg.count > 1 && b.kind === "event" && <span className="app-muted"> · {tr("planung.dayOf", { index: seg.index, count: seg.count })}</span>}
                      {ev?.location && <span className="app-muted"> · {ev.location}</span>}
                    </span>
                    {b.kind !== "event" && <span className="app-muted app-num">{fmtDuration(b.end - b.start)}</span>}
                  </button>
                </li>
              );
            })}
          </ul>
        </section>
      ))}
    </div>
  );
}
