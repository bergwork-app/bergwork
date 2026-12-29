// Kalender am Handy (Handy-Etappe 3) – Outlook/Google Kalender mobil: Leiste „November ▾ · Ansicht · Heute · Ebenen“,
// Wochenstreifen (klappt zum Monat auf), Agenda als Start, Tag, 3 Tage, Monat als Punkte-Raster mit Tagesliste.
// Termin antippen öffnet ein Leseblatt mit Zusage unten (statt eines Vollbild-Formulars), „Neu“ ein halbhohes Blatt
// mit Zeitblatt (Beginn/Ende/Dauer). Wer nicht ziehen will, verschiebt über „…“ → „Verschieben…“ (Zeitblatt).
// Nur am Handy; der Desktop-Kalender bleibt unverändert (CalendarView zeigt diese Teile nur bei `mobile`).

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Sheet } from "@bergwork/schliff/touch/Sheet";
import { TargetPicker } from "@bergwork/schliff/touch/TargetPicker";
import { Bell, Briefcase, CalendarDays, ChevronDown, Clock3, Columns3, Grid3x3, Layers, LayoutList, MapPin, MoreHorizontal, Pencil, Plus, Rows3, Users, Video, X } from "../../ui/icons";
import type { CalendarEvent, ID, State } from "../../domain/types";
import { addEvent, respondEvent, toggleAllDay } from "../../domain/calendar";
import { eventById } from "../../domain/calendar-series";
import { addDays, allDayRange, dayKey, fmtDateLong, fmtDuration, fmtEventRange, fmtTime, fromDayKey, hhmm, lastDayOf, sameDay, startOfMonth, startOfWeek, weekdayShort } from "../../domain/dates";
import { dateFormat } from "../../i18n/format";
import { project as projectOf, visibleProjects } from "../../domain/selectors";
import { activityById, taskById } from "../../domain/indexes";
import { getMode, getState, mutate } from "../../store/store";
import { Lesestand, Avatar, Checkbox, ProjectIcon, Segments } from "../../ui/primitives";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { OpenInButton, openAppLink } from "../m365/OpenIn";
import { mapUrl, projectAddress } from "../../domain/places";
import "../../i18n/planung";
import { teamsMeeting } from "../../domain/m365";
import { eventAccess } from "./commands";
import { DateField, TimeField } from "../tasks/datefields";
import { blockColor, colorStyle } from "./colors";
import { boundsOf, isFreeBusy, type Block, type CalView } from "./model";
import { freeBusyClass, freeBusyStatus, freeBusyTip, freeBusyTitle } from "./freebusy";
import { daySegment, segmentTime } from "./segment";
import type { Draft } from "./TimeGrid";
import { reminders } from "./Detail";
import { t as tr } from "../../i18n";
import "../../i18n/ansichten";
import "../../i18n/mobil";
import "../../i18n/mobil3";
import { noteProjectUse, recentProjectIds } from "../../store/recent";
import { targetMatch } from "../../ui/projectPick";
import "./mobile-cal.css";
import { LocLinks } from "../locate/LocLinks";

/** Ansichten am Handy (Woche erst ab 600 px Breite, siehe CalendarView) */
export const MOBILE_VIEWS: CalView[] = ["agenda", "day", "three", "month"];
const VIEW_ICON: Record<string, ReactNode> = {
  agenda: <LayoutList size={18} />,
  day: <Rows3 size={18} />,
  three: <Columns3 size={18} />,
  week: <Columns3 size={18} />,
  month: <Grid3x3 size={18} />,
};
export const mobileViewLabel = (v: CalView): string =>
  v === "agenda" ? tr("mobil3.agenda") : v === "three" ? tr("mobil3.threeDays") : v === "day" ? tr("common.day") : v === "week" ? tr("common.week") : tr("common.month");

const monthName = (d: Date) => dateFormat(d.getFullYear() === new Date().getFullYear() ? { month: "long" } : { month: "long", year: "numeric" }).format(d);

// ---------------------------------------------------------------- Leiste

export function MobileBar(props: {
  cursor: Date;
  now: Date;
  view: CalView;
  views: CalView[];
  monthOpen: boolean;
  onMonth: () => void;
  onView: (v: CalView) => void;
  onToday: () => void;
  onLayers: () => void;
  menuExtra: () => MenuEntry[];
}) {
  const m = useMenu();
  return (
    <div className="cal-mbar">
      <button type="button" className="cal-mbar-month" aria-expanded={props.view === "month" ? undefined : props.monthOpen} aria-label={props.view === "month" ? monthName(props.cursor) : props.monthOpen ? tr("mobil3.closeMonth") : tr("mobil3.openMonth")} onClick={props.onMonth}>
        <span>{monthName(props.cursor)}</span>
        {props.view !== "month" && <ChevronDown size={18} className={props.monthOpen ? "is-open" : undefined} aria-hidden />}
      </button>
      <span className="cal-mbar-gap" />
      <button
        type="button"
        className="cal-mbar-view"
        aria-haspopup="menu"
        aria-label={tr("mobil3.view", { name: mobileViewLabel(props.view) })}
        onClick={(e) =>
          m.openBelow(
            e.currentTarget,
            [...props.views.map((v): MenuEntry => ({ label: mobileViewLabel(v), icon: VIEW_ICON[v], checked: v === props.view ? true : undefined, onSelect: () => props.onView(v) })), ...props.menuExtra()],
            tr("common.view"),
          )
        }
      >
        {VIEW_ICON[props.view]}
        <span>{mobileViewLabel(props.view)}</span>
      </button>
      <button type="button" className="cal-mbar-icon cal-mbar-today" aria-label={tr("mobil3.goToday", { date: fmtDateLong(props.now, { weekday: true, year: false }) })} onClick={props.onToday}>
        <CalendarDays size={22} aria-hidden />
        <span className="cal-mbar-today-num" aria-hidden>
          {props.now.getDate()}
        </span>
      </button>
      <button type="button" className="cal-mbar-icon" aria-label={tr("mobil3.layers")} onClick={props.onLayers}>
        <Layers size={21} aria-hidden />
      </button>
      {m.element}
    </div>
  );
}

// ---------------------------------------------------------------- Wischen (Tage/Wochen blättern)

/** Waagrechtes Wischen über einer Fläche: -1 = zurück (nach rechts gewischt), 1 = weiter. Senkrecht scrollt wie gehabt. */
export function useSwipe(onSwipe: (dir: -1 | 1) => void, enabled = true) {
  const start = useRef<{ x: number; y: number; t: number } | null>(null);
  const live = useRef(onSwipe);
  live.current = onSwipe;
  return enabled
    ? {
        onTouchStart: (e: React.TouchEvent) => {
          const target = e.target as Element;
          // angehobener Termin, Griffe, Eingaben: dort gehört die Geste dem Element
          if (e.touches.length !== 1 || target.closest(".cal-block.is-lifted, input, textarea, .cal-mstrip-month")) return void (start.current = null);
          start.current = { x: e.touches[0]!.clientX, y: e.touches[0]!.clientY, t: performance.now() };
        },
        onTouchEnd: (e: React.TouchEvent) => {
          const s = start.current;
          start.current = null;
          const p = e.changedTouches[0];
          if (!s || !p || document.body.classList.contains("cal-dragging") || document.querySelector(".cal-block.is-lifted")) return;
          const dx = p.clientX - s.x;
          const dy = p.clientY - s.y;
          if (Math.abs(dx) > 64 && Math.abs(dx) > 2 * Math.abs(dy) && performance.now() - s.t < 800) live.current(dx < 0 ? 1 : -1);
        },
      }
    : {};
}

// ---------------------------------------------------------------- Wochenstreifen ↔ Monat

function DayCell({ d, month, now, selected, mark, onPick, wide }: { d: Date; month?: Date; now: Date; selected: Date; mark: boolean; onPick: (d: Date) => void; wide?: boolean }) {
  const cls = ["cal-mday", sameDay(d, now) && "is-today", sameDay(d, selected) && "is-selected", month && d.getMonth() !== month.getMonth() && "is-out", wide && "is-wide"].filter(Boolean).join(" ");
  return (
    <button type="button" className={cls} onClick={() => onPick(d)} aria-label={fmtDateLong(d, { weekday: true, year: false })} aria-current={sameDay(d, selected) ? "date" : undefined}>
      <span className="cal-mday-num">{d.getDate()}</span>
      <span className={`cal-mday-dot${mark ? " is-on" : ""}`} aria-hidden />
    </button>
  );
}

function Weekdays() {
  const from = startOfWeek(new Date());
  return (
    <div className="cal-mstrip-wd" aria-hidden>
      {Array.from({ length: 7 }, (_, i) => (
        <span key={i}>{weekdayShort(addDays(from, i)).slice(0, 2)}</span>
      ))}
    </div>
  );
}

/** Wochen-/Monatsraster mit Punkt je Tag (Apple/Outlook): `month` = sechs Wochen des Monats, sonst die Woche */
export function DayGrid(props: { anchor: Date; month: boolean; now: Date; selected: Date; marks: Set<string>; onPick: (d: Date) => void; wide?: boolean }) {
  const first = props.month ? startOfWeek(startOfMonth(props.anchor)) : startOfWeek(props.anchor);
  const n = props.month ? 42 : 7;
  return (
    <div className="cal-mgrid" role="grid">
      {Array.from({ length: n }, (_, i) => {
        const d = addDays(first, i);
        return <DayCell key={i} d={d} month={props.month ? props.anchor : undefined} now={props.now} selected={props.selected} mark={props.marks.has(dayKey(d))} onPick={props.onPick} wide={props.wide} />;
      })}
    </div>
  );
}

export function WeekStrip(props: { cursor: Date; selected: Date; now: Date; marks: Set<string>; open: boolean; onPick: (d: Date) => void; onStep: (weeks: number) => void; onToggle: () => void; onMonth: (dir: -1 | 1) => void }) {
  const swipe = useSwipe((dir) => (props.open ? props.onMonth(dir) : props.onStep(dir)));
  return (
    <div className={`cal-mstrip${props.open ? " is-open" : ""}`} {...swipe}>
      <Weekdays />
      <DayGrid anchor={props.cursor} month={props.open} now={props.now} selected={props.selected} marks={props.marks} onPick={props.onPick} />
      <button type="button" className="cal-mstrip-grip" onClick={props.onToggle} aria-label={props.open ? tr("mobil3.closeMonth") : tr("mobil3.openMonth")} aria-expanded={props.open} />
    </div>
  );
}

// ---------------------------------------------------------------- Agenda (Fantastical/Outlook)

function dayItems(blocks: Block[], d: Date): Block[] {
  const [d0, d1] = boundsOf(d);
  return blocks.filter((b) => b.end > d0 && b.start < d1).sort((a, b) => Number(b.allDay) - Number(a.allDay) || a.start - b.start || (a.kind === "work" ? -1 : 1));
}

function Row({ s, b, day, now, multiUser, inProject, onSelect }: { s: State; b: Block; day: Date; now: Date; multiUser: boolean; inProject: boolean; onSelect: (id: ID) => void }) {
  const [d0, d1] = boundsOf(day);
  const from = Math.max(b.start, d0);
  const to = Math.min(b.end, d1);
  if (isFreeBusy(b)) return <FreeBusyRow s={s} b={b} day={day} from={from} to={to} multiUser={multiUser} />;
  const ev = b.kind === "event" ? eventById(s, b.id) : undefined;
  const act = b.kind === "activity" ? activityById(s, b.id) : undefined;
  const p = ev?.projectId ? projectOf(s, ev.projectId) : act ? projectOf(s, act.projectId) : undefined;
  const task = act?.taskId ? taskById(s, act.taskId) : undefined;
  // Tätigkeit: Aufgabe als Titel, Projekt darunter (Fantastical/Outlook: Was zuerst, Wo darunter)
  const title = b.kind === "work" ? tr("common.workingTime") : ev ? ev.title : (task?.title ?? (inProject ? tr("common.projectGeneral") : (p?.name ?? tr("common.project"))));
  const meta: ReactNode[] = [];
  if (b.kind === "work") meta.push(<span key="w"><Briefcase size={13} aria-hidden /> {b.running ? `${tr("mobil3.running")} · ${fmtDuration(now.getTime() - b.start)}` : fmtDuration(b.end - b.start)}</span>);
  else {
    if (p && !inProject && !(act && !task)) meta.push(<span key="p" className="cal-mrow-proj"><ProjectIcon project={p} size={13} /> <span className="app-ellipsis">{p.name}</span></span>);
    if (ev?.location) meta.push(<span key="l" className="app-ellipsis">{ev.location}</span>);
    else if (ev?.recurrence) meta.push(<span key="r">{tr("mobil3.series")}</span>);
    if (act) meta.push(<span key="d" className={b.running ? "cal-mrow-running" : undefined}>{b.running ? tr("mobil3.runningFor", { value: fmtDuration(now.getTime() - b.start) }) : fmtDuration(b.end - b.start)}</span>);
  }
  // mehrtägig: welcher Tag (Outlook/Google: „Tag 2/3“)
  const seg = daySegment(b, day);
  if (seg.count > 1 && b.kind === "event") meta.unshift(<span key="n">{tr("planung.dayOf", { index: seg.index, count: seg.count })}</span>);
  const tentative = ev && ev.isOrganizer === false && ev.response === "tentative";
  const people = multiUser ? b.userIds.map((id) => s.people.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x) : [];
  return (
    <button
      type="button"
      className={`cal-mrow is-${b.kind}${b.running ? " is-running" : ""}${ev?.showAs === "tentative" || tentative ? " is-tentative" : ""}`}
      style={colorStyle(blockColor(s, b, multiUser))}
      data-clip-kind={b.kind === "event" ? "event" : undefined}
      data-clip-id={b.kind === "event" ? b.id : undefined}
      onClick={() => onSelect(b.id)}
    >
      <span className="cal-mrow-time app-num">
        {b.allDay || (seg.fromBefore && seg.intoNext) ? (
          <span>{tr("mobil3.allDayShort")}</span>
        ) : seg.fromBefore || seg.intoNext ? (
          // schmale Spalte: Pfeil, wo es am Vortag bzw. Folgetag weitergeht (wie „ab“/„bis“ am Desktop)
          <>
            <span aria-label={segmentTime(b, day)}>{seg.fromBefore ? "→" : fmtTime(new Date(from))}</span>
            <span className="cal-mrow-end" aria-hidden>{seg.intoNext ? "→" : fmtTime(new Date(to))}</span>
          </>
        ) : (
          <>
            <span>{fmtTime(new Date(from))}</span>
            <span className="cal-mrow-end">{b.running ? tr("calendar.now") : fmtTime(new Date(to))}</span>
          </>
        )}
      </span>
      <span className="cal-mrow-bar" aria-hidden />
      <span className="cal-mrow-text">
        <span className="cal-mrow-title app-ellipsis">{title}</span>
        {(meta.length > 0 || tentative) && (
          <span className="cal-mrow-meta">
            {meta.flatMap((x, i) => (i ? [<span key={`s${i}`} aria-hidden>·</span>, x] : [x]))}
            {tentative && <span className="app-tag">{tr("calendar.maybe")}</span>}
          </span>
        )}
      </span>
      {people.length > 0 && (
        <span className="cal-mrow-who">
          {people.slice(0, 2).map((x) => (
            <Avatar key={x.id} person={x} size={20} title={false} />
          ))}
        </span>
      )}
    </button>
  );
}

/** Frei/Gebucht eines Kollegen: Zeile ohne Knopf (nichts zu öffnen), Status statt Titel */
function FreeBusyRow({ s, b, day, from, to, multiUser }: { s: State; b: Block; day: Date; from: number; to: number; multiUser: boolean }) {
  const seg = daySegment(b, day);
  const who = s.people.find((x) => x.id === b.userId);
  const tip = freeBusyTip(s, b);
  return (
    <div className={`cal-mrow ${freeBusyClass(b)}`} style={colorStyle(blockColor(s, b, true))} aria-label={tip}>
      <span className="cal-mrow-time app-num">
        {seg.fromBefore && seg.intoNext ? (
          <span>{tr("mobil3.allDayShort")}</span>
        ) : (
          <>
            <span>{seg.fromBefore ? "→" : fmtTime(new Date(from))}</span>
            <span className="cal-mrow-end">{seg.intoNext ? "→" : fmtTime(new Date(to))}</span>
          </>
        )}
      </span>
      <span className="cal-mrow-bar" aria-hidden />
      <span className="cal-mrow-text">
        <span className="cal-mrow-title app-ellipsis">{freeBusyTitle(b)}</span>
        <span className="cal-mrow-meta">
          {[b.fb?.subject && freeBusyStatus(b), b.fb?.location, who?.name].filter(Boolean).join(" · ")}
        </span>
      </span>
      {multiUser && who && (
        <span className="cal-mrow-who">
          <Avatar person={who} size={20} title={false} />
        </span>
      )}
    </div>
  );
}

function dayHead(d: Date, now: Date): string {
  const date = fmtDateLong(d, { weekday: true, year: d.getFullYear() !== now.getFullYear() });
  if (sameDay(d, now)) return tr("mobil3.todayHead", { date });
  if (sameDay(d, addDays(now, 1))) return tr("mobil3.tomorrowHead", { date });
  return date;
}

export function MobileAgenda(props: { s: State; days: Date[]; blocks: Block[]; now: Date; multiUser: boolean; inProject: boolean; onSelect: (id: ID) => void; daySum: (d: Date) => string | null; scrollTo?: Date | null }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!props.scrollTo || !ref.current) return;
    const el = ref.current.querySelector<HTMLElement>(`[data-day="${dayKey(props.scrollTo)}"]`);
    const box = ref.current.closest<HTMLElement>(".cal-main");
    if (el && box) box.scrollTop = el.offsetTop - (ref.current.offsetTop ?? 0);
  }, [props.scrollTo]);
  return (
    <div className="cal-magenda" ref={ref}>
      {props.days.map((d) => {
        const items = dayItems(props.blocks, d);
        const sum = props.daySum(d);
        return (
          <section key={dayKey(d)} className={`cal-mday-sec${sameDay(d, props.now) ? " is-today" : ""}`} data-day={dayKey(d)} aria-label={fmtDateLong(d, { weekday: true })}>
            <h3 className="cal-mday-head">
              <span className="app-ellipsis">{dayHead(d, props.now)}</span>
              {sum && <span className="app-num">{sum}</span>}
            </h3>
            {items.length ? items.map((b) => <Row key={`${b.kind}:${b.id}`} s={props.s} b={b} day={d} now={props.now} multiUser={props.multiUser} inProject={props.inProject} onSelect={props.onSelect} />) : <p className="cal-mempty"><Lesestand bereich="calendar">{tr("mobil3.noEvents")}</Lesestand></p>}
          </section>
        );
      })}
    </div>
  );
}

/** Monat am Handy (Apple): Punkte-Raster ohne Texte, darunter die Einträge des gewählten Tags */
export function MobileMonth(props: { s: State; cursor: Date; now: Date; blocks: Block[]; marks: Set<string>; multiUser: boolean; inProject: boolean; onPick: (d: Date) => void; onSelect: (id: ID) => void; onMonth: (dir: -1 | 1) => void; daySum: (d: Date) => string | null }) {
  const swipe = useSwipe(props.onMonth);
  return (
    <div className="cal-mmonth">
      <div className="cal-mmonth-grid" {...swipe}>
        <Weekdays />
        <DayGrid anchor={props.cursor} month now={props.now} selected={props.cursor} marks={props.marks} onPick={props.onPick} wide />
      </div>
      <MobileAgenda s={props.s} days={[props.cursor]} blocks={props.blocks} now={props.now} multiUser={props.multiUser} inProject={props.inProject} onSelect={props.onSelect} daySum={props.daySum} />
    </div>
  );
}

// ---------------------------------------------------------------- Leseblatt (Outlook mobil)

const RESP_LABEL = (r: string | undefined) => (r === "accepted" ? tr("mobil3.respAccepted") : r === "tentative" ? tr("mobil3.respTentative") : r === "declined" ? tr("mobil3.respDeclined") : tr("mobil3.respNone"));

export function EventSheet(props: { s: State; ev: CalendarEvent; onClose: () => void; onEdit: () => void; menu: () => MenuEntry[] }) {
  const { s, ev } = props;
  const m = useMenu();
  const owner = s.people.find((p) => p.id === ev.ownerId);
  const p = ev.projectId ? projectOf(s, ev.projectId) : undefined;
  const start = new Date(ev.start);
  const end = new Date(ev.end);
  const { master, readOnly, canRespond } = eventAccess(s, ev);
  const joinUrl = getMode() === "demo" ? teamsMeeting(master?.id ?? ev.id) : (ev.joinUrl ?? master?.joinUrl);
  const responses = ev.responses ?? {};
  const people = ev.attendeeIds.map((id) => s.people.find((x) => x.id === id)).filter((x): x is NonNullable<typeof x> => !!x && x.id !== ev.ownerId);
  const ext = ev.external ?? [];
  const status = (email?: string) => responses[(email ?? "").toLowerCase()] ?? "none";
  const open = [...people.map((x) => status(x.email)), ...ext.map((x) => status(x.email))].filter((r) => r === "none").length;
  const reminder = reminders().find(([v]) => v === (ev.reminderMin ?? -1))?.[1];
  const when = ev.allDay
    ? fmtEventRange(start, end, true)
    : !sameDay(start, new Date(end.getTime() - 1))
    ? `${fmtEventRange(start, end)} · ${fmtDuration(end.getTime() - start.getTime())}`
    : tr("mobil3.whenSentence", {
        date: fmtDateLong(start, { weekday: true, year: start.getFullYear() !== new Date().getFullYear() }),
        range: `${fmtTime(start)} – ${fmtTime(end)}`,
        duration: fmtDuration(end.getTime() - start.getTime()),
      });

  const head = (
    <div className="cal-esheet-head">
      <button type="button" className="cal-esheet-icon" aria-label={tr("common.close")} onClick={props.onClose}>
        <X size={22} />
      </button>
      <span className="cal-mbar-gap" />
      <button type="button" className="cal-esheet-icon" aria-label={tr("mobil3.edit")} onClick={props.onEdit}>
        <Pencil size={20} />
      </button>
      <button type="button" className="cal-esheet-icon" aria-label={tr("common.moreActions")} aria-haspopup="menu" onClick={(e) => m.openBelow(e.currentTarget, props.menu(), ev.title)}>
        <MoreHorizontal size={22} />
      </button>
      {m.element}
    </div>
  );

  return (
    <Sheet label={ev.title} onClose={props.onClose} head={head} className="cal-esheet">
      <h2 className="cal-esheet-title">{ev.title}</h2>
      <p className="cal-esheet-when">{when}</p>
      <div className="cal-esheet-chips">
        {p && (
          <span className="cal-esheet-chip">
            <ProjectIcon project={p} size={14} />
            <span className="app-ellipsis">{p.name}</span>
          </span>
        )}
        {owner && (
          <span className="cal-esheet-chip">
            <Avatar person={owner} size={18} title={false} />
            <span className="app-ellipsis">{owner.name}</span>
          </span>
        )}
      </div>
      {ev.online && joinUrl && (
        <div className="cal-esheet-join">
          <OpenInButton app="teams" url={joinUrl} label={tr("calendar.join")} />
        </div>
      )}
      {ev.location && (
        <div className="cal-esheet-row">
          <MapPin size={20} aria-hidden />
          <span className="cal-esheet-text">{ev.location}</span>
          <button type="button" className="cal-esheet-link" onClick={() => openAppLink(mapUrl(ev.location!))}>
            {tr("mobil3.map")}
          </button>
        </div>
      )}
      {ev.online && !joinUrl && (
        <div className="cal-esheet-row">
          <Video size={20} aria-hidden />
          <span className="cal-esheet-text">{tr("calendar.teamsMeeting")}</span>
        </div>
      )}
      {(people.length > 0 || ext.length > 0) && (
        <div className="cal-esheet-row is-top">
          <Users size={20} aria-hidden />
          <div className="cal-esheet-people">
            <span className="cal-esheet-sub">{tr("mobil3.attendees", { count: people.length + ext.length, open })}</span>
            {people.map((x) => (
              <div key={x.id} className="cal-esheet-person">
                <Avatar person={x} size={24} title={false} />
                <span className="app-ellipsis">{x.name}</span>
                <span className="cal-esheet-status">{RESP_LABEL(status(x.email))}</span>
              </div>
            ))}
            {ext.map((x) => (
              <div key={x.email} className="cal-esheet-person">
                <Avatar person={{ name: x.name || x.email }} size={24} title={false} />
                <span className="app-ellipsis">{x.name || x.email}</span>
                <span className="cal-esheet-status">
                  {tr("mobil3.external")} · {RESP_LABEL(status(x.email))}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
      {reminder && (
        <div className="cal-esheet-row">
          <Bell size={20} aria-hidden />
          <span className="cal-esheet-text">{reminder}</span>
        </div>
      )}
      {ev.description && (
        <p className="cal-esheet-desc">
          <LocLinks text={ev.description} />
        </p>
      )}
      {readOnly && <p className="cal-hint app-muted cal-readonly">{tr("termine.readOnly", { name: owner?.name ?? "" })}</p>}
      {canRespond && (
        <div className="cal-esheet-rsvp" role="group" aria-label={tr("calendar.response")}>
          {(["accepted", "tentative", "declined"] as const).map((r) => (
            <button key={r} type="button" aria-pressed={ev.response === r} className={ev.response === r ? "is-on" : undefined} onClick={() => mutate(tr("calendar.responseSent"), (d) => respondEvent(d, ev.id, r))}>
              {r === "accepted" ? tr("calendar.accept") : r === "tentative" ? tr("calendar.maybe") : tr("calendar.decline")}
            </button>
          ))}
        </div>
      )}
    </Sheet>
  );
}

// ---------------------------------------------------------------- Zeitblatt (Apple: Beginn · Ende · Dauer)

const DURATIONS = [15, 30, 60, 90, 120];
const at = (day: Date, time: string) => {
  const [h, mi] = time.split(":").map(Number);
  const d = new Date(day);
  d.setHours(h ?? 0, mi ?? 0, 0, 0);
  return d;
};

export function TimeSheet(props: { title: string; start: Date; end: Date; allDay?: boolean; withAllDay?: boolean; onDone: (start: Date, end: Date, allDay: boolean) => void; onClose: () => void }) {
  const [start, setStart] = useState(props.start);
  const [end, setEnd] = useState(props.end);
  const [allDay, setAllDay] = useState(!!props.allDay);
  const mins = Math.round((end.getTime() - start.getTime()) / 60_000);
  const setBegin = (d: Date) => {
    // Ende wandert mit gleicher Dauer mit (Apple/Outlook)
    setEnd(new Date(d.getTime() + (end.getTime() - start.getTime())));
    setStart(d);
  };
  // Ende: vor dem Beginn am selben Tag = nächster Tag (über Mitternacht), sonst bleibt die Dauer
  const setFinish = (e: Date, overnight: boolean) => {
    if (e <= start && overnight) e = addDays(e, 1);
    setEnd(e > start ? e : new Date(start.getTime() + Math.max(15 * 60_000, end.getTime() - start.getTime())));
  };
  const lastDay = lastDayOf(start, end);
  const toggle = (on: boolean) => {
    const r = toggleAllDay(getState(), start, end, on);
    setStart(r.start);
    setEnd(r.end);
    setAllDay(on);
  };
  const done = () => {
    props.onClose();
    if (allDay) {
      const r = allDayRange(start, end);
      return props.onDone(r.start, r.end, true);
    }
    props.onDone(start, end, false);
  };
  const head = (
    <div className="bw-asheet-head cal-tsheet-head">
      <h2 className="bw-asheet-title bw-ellipsis">{props.title}</h2>
      <button type="button" className="cal-tsheet-done" onClick={done}>
        {tr("mobil3.done")}
      </button>
    </div>
  );
  return (
    <Sheet label={props.title} onClose={props.onClose} head={head} className="cal-tsheet">
      <div className="cal-tsheet-rows">
        {props.withAllDay && (
          <label className="cal-tsheet-row">
            <span>{tr("calendar.allDay")}</span>
            <Checkbox checked={allDay} label={tr("calendar.allDay")} onChange={toggle} />
          </label>
        )}
        <div className="cal-tsheet-row">
          <span>{allDay ? tr("planung.firstDay") : tr("mobil3.start")}</span>
          <span className="cal-tsheet-when">
            <DateField label={allDay ? tr("planung.firstDay") : tr("planung.startDate")} value={dayKey(start)} onChange={(k) => k && setBegin(at(fromDayKey(k), hhmm(start)))} />
            {!allDay && <TimeField label={tr("mobil3.start")} value={hhmm(start)} onChange={(v) => setBegin(at(start, v))} />}
          </span>
        </div>
        <div className="cal-tsheet-row">
          <span>{allDay ? tr("planung.lastDay") : tr("mobil3.end")}</span>
          <span className="cal-tsheet-when">
            <DateField
              label={allDay ? tr("planung.lastDay") : tr("calendar.endDate")}
              value={dayKey(allDay ? lastDay : end)}
              onChange={(k) => {
                if (!k) return;
                if (allDay) return setFinish(addDays(fromDayKey(k), 1), false);
                setFinish(at(fromDayKey(k), hhmm(end)), false);
              }}
            />
            {!allDay && <TimeField label={tr("mobil3.end")} value={hhmm(end)} onChange={(v) => setFinish(at(end, v), sameDay(start, end))} />}
          </span>
        </div>
        {!allDay && (
          <div className="cal-tsheet-row is-chips">
            <span>{tr("mobil3.duration")}</span>
            <span className="cal-tsheet-chips" role="group" aria-label={tr("mobil3.duration")}>
              {DURATIONS.map((d) => (
                <button key={d} type="button" aria-pressed={mins === d} className={mins === d ? "is-on" : undefined} onClick={() => setEnd(new Date(start.getTime() + d * 60_000))}>
                  {fmtDuration(d * 60_000)}
                </button>
              ))}
            </span>
          </div>
        )}
      </div>
    </Sheet>
  );
}

// ---------------------------------------------------------------- Neu-Blatt (Google: halbhoch, Raster bleibt sichtbar)

export function NewEventSheet(props: { s: State; draft: Draft; ctxProjectId: ID | null; onChange: (d: Draft) => void; onClose: () => void; onCreated: (id: ID) => void; onMore: (d: Draft) => void }) {
  const { s, draft } = props;
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [online, setOnline] = useState(false);
  const [projectId, setProjectId] = useState<ID | undefined>(draft.projectId);
  const [timeOpen, setTimeOpen] = useState(false);
  const [pickOpen, setPickOpen] = useState(false);
  const p = projectId ? projectOf(s, projectId) : undefined;
  const fromCtx = !!projectId && projectId === props.ctxProjectId;
  const targets = useMemo(() => visibleProjects(s).map((x) => ({ id: x.id, label: x.name, code: x.number, icon: <ProjectIcon project={x} size={18} /> })), [s]);
  const create = () => {
    let id: ID | undefined;
    mutate(tr("common.eventCreated"), (d) => {
      id = addEvent(d, { title: title.trim() || tr("calendar.newEvent"), start: draft.start.toISOString(), end: draft.end.toISOString(), allDay: draft.allDay || undefined, location: location.trim() || undefined, projectId, ownerId: draft.userId, attendeeIds: [], online: online || undefined });
    });
    if (id) props.onCreated(id);
  };
  const time = fmtEventRange(draft.start, draft.end, draft.allDay);
  const head = (
    <div className="bw-asheet-head cal-nsheet-head">
      <Segments
        label={tr("common.type")}
        value="event"
        onChange={(k) => k === "time" && props.onMore({ ...draft, kind: "time", projectId })}
        options={[
          { value: "event", label: tr("common.event") },
          { value: "time", label: tr("calendar.trackTime") },
        ]}
      />
    </div>
  );
  return (
    <>
      <Sheet label={tr("mobil3.newEvent")} onClose={props.onClose} head={head} className="cal-nsheet">
        <input className="cal-nsheet-title" placeholder={tr("calendar.newEvent")} aria-label={tr("common.title")} value={title} onChange={(e) => setTitle(e.target.value)} onKeyDown={(e) => e.key === "Enter" && create()} enterKeyHint="done" />
        <button type="button" className="cal-esheet-row is-button" onClick={() => setTimeOpen(true)}>
          <Clock3 size={20} aria-hidden />
          <span className="cal-esheet-text">{time}</span>
          <ChevronDown size={18} className="cal-nsheet-more" aria-hidden />
        </button>
        <label className="cal-esheet-row">
          <MapPin size={20} aria-hidden />
          <input className="cal-nsheet-input" placeholder={tr("calendar.addLocation")} aria-label={tr("common.location")} value={location} onChange={(e) => setLocation(e.target.value)} />
        </label>
        {!location.trim() && projectAddress(s, projectId) && (
          <button type="button" className="cal-place-suggest is-sheet" aria-label={tr("planung.useProjectAddress")} onClick={() => setLocation(projectAddress(s, projectId))}>
            <span className="app-ellipsis">{projectAddress(s, projectId)}</span>
            <span className="cal-place-from">{tr("planung.fromProject")}</span>
          </button>
        )}
        <label className="cal-esheet-row">
          <Video size={20} aria-hidden />
          <span className="cal-esheet-text">{tr("calendar.teamsMeeting")}</span>
          <Checkbox checked={online} label={tr("calendar.teamsMeeting")} onChange={setOnline} />
        </label>
        <div className="cal-esheet-row">
          <span className="cal-nsheet-picon" aria-hidden>
            {p ? <ProjectIcon project={p} size={18} /> : <Plus size={20} />}
          </span>
          {p ? (
            <span className="cal-nsheet-chip">
              <button type="button" className="cal-nsheet-chip-main" onClick={() => setPickOpen(true)}>
                <span className="app-ellipsis">{p.name}</span>
                {fromCtx && <span className="cal-nsheet-from">{tr("mobil3.fromThisProject")}</span>}
              </button>
              <button type="button" className="cal-nsheet-x" aria-label={tr("mobil3.removeProject", { name: p.name })} onClick={() => setProjectId(undefined)}>
                <X size={16} />
              </button>
            </span>
          ) : (
            <button type="button" className="cal-esheet-link is-start" onClick={() => setPickOpen(true)}>
              {tr("mobil3.chooseProject")}
            </button>
          )}
        </div>
        <div className="cal-nsheet-foot">
          <button type="button" className="cal-nsheet-btn" onClick={() => props.onMore({ ...draft, projectId })}>
            {tr("mobil3.moreFields")}
          </button>
          <button type="button" className="cal-nsheet-btn is-primary" onClick={create}>
            {tr("mobil3.create")}
          </button>
        </div>
      </Sheet>
      {timeOpen && <TimeSheet title={tr("mobil3.time")} start={draft.start} end={draft.end} allDay={draft.allDay} withAllDay onClose={() => setTimeOpen(false)} onDone={(a, b, all) => props.onChange({ ...draft, start: a, end: b, allDay: all || undefined })} />}
      {pickOpen && (
        <TargetPicker
          title={tr("mobil3.chooseProject")}
          targets={targets}
          current={projectId ?? null}
          recent={recentProjectIds()}
          match={targetMatch}
          onPick={(id) => (noteProjectUse(id), setProjectId(id))}
          onClose={() => setPickOpen(false)}
          clear={projectId ? { label: tr("mobil3.noProject"), run: () => setProjectId(undefined) } : undefined}
          labels={{ search: tr("mobil.pickSearch"), suggestion: tr("mobil.pickSuggestion"), assign: tr("mobil.pickAssign"), recent: tr("mobil.pickRecent"), all: tr("mobil.pickAll"), none: tr("mobil.pickNone") }}
        />
      )}
    </>
  );
}

// ---------------------------------------------------------------- Plus-Knopf

export function Fab(props: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="cal-fab" aria-label={props.label} onClick={props.onClick}>
      <Plus size={26} aria-hidden />
    </button>
  );
}
