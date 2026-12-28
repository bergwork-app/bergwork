// Ganztagszeile im Tages-/Wochenraster (Outlook): ganztägige und mindestens 24 Stunden lange Termine als durchgehende
// Balken über ihre Tage, Fortsetzungsmarke am Rand, wenn sie vor bzw. nach dem sichtbaren Zeitraum weiterlaufen.
// Aufziehen über mehrere Tage legt einen ganztägigen Entwurf an; Balken verschieben bzw. an den Enden verlängern.

import { useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { ID, Person, State } from "../../domain/types";
import { eventById } from "../../domain/calendar-series";
import { addDays, dayKey, daysBetween, fmtTime, lastDayOf, startOfDay } from "../../domain/dates";
import { AvatarStack, Avatar } from "../../ui/primitives";
import { personCalendarColor } from "../../domain/calendar-colors";
import { t as tr } from "../../i18n";
import "../../i18n/planung";
import { blockColor, colorStyle } from "./colors";
import { boundsOf, isFreeBusy, type Block } from "./model";
import { freeBusyClass, freeBusyTip, freeBusyTitle } from "./freebusy";
import { packBars } from "./layout";
import { commitTimes } from "./commands";
import { swallowNextClick } from "../../ui/dnd";
import type { Draft, Lane } from "./TimeGrid";

interface Bar {
  b: Block | null;
  /** erste und letzte Spalte (Index in `lanes`) */
  first: number;
  last: number;
  row: number;
  contLeft: boolean;
  contRight: boolean;
}

/** Spalten, die ein Zeitraum berührt (Spuren nach Tag sortiert; ausgeblendete Wochenendtage dazwischen fehlen einfach) */
function spanOf(lanes: Lane[], start: number, end: number, userId: ID | null): { first: number; last: number } | null {
  let first = -1;
  let last = -1;
  lanes.forEach((l, i) => {
    if (userId !== null && l.userId !== userId) return;
    const [d0, d1] = boundsOf(l.day);
    if (end > d0 && start < d1) {
      if (first < 0) first = i;
      last = i;
    }
  });
  return first < 0 ? null : { first, last };
}

type Drag = { mode: "create" | "move" | "start" | "end"; block: Block | null; from: number; at: number; moved: boolean };

export function AllDayRow(props: {
  s: State;
  lanes: Lane[];
  cols: string;
  blocks: Block[];
  dayStarts: boolean[];
  multiUser: boolean;
  people: Map<ID, Person>;
  selectedId: ID | null;
  draft: Draft | null;
  onSelect: (id: ID) => void;
  onDraft: (d: Draft) => void;
}) {
  const { s, lanes } = props;
  const cells = useRef<(HTMLDivElement | null)[]>([]);
  const [drag, setDrag] = useState<Drag | null>(null);
  const split = lanes.some((l) => l.userId !== null);

  const bars: Bar[] = [];
  for (const b of props.blocks) {
    // nebeneinander je Person: ein Stück je Spalte dieser Person (Tage liegen nicht nebeneinander)
    const users = split ? b.userIds : [null];
    for (const u of users) {
      const span = spanOf(lanes, b.start, b.end, u);
      if (!span) continue;
      const pieces = split ? lanes.map((l, i) => i).filter((i) => i >= span.first && i <= span.last && lanes[i]!.userId === u).map((i) => ({ first: i, last: i })) : [span];
      for (const p of pieces) bars.push({ b, ...p, row: 0, contLeft: b.start < boundsOf(lanes[p.first]!.day)[0], contRight: b.end > boundsOf(lanes[p.last]!.day)[1] });
    }
  }

  // Vorschau beim Ziehen bzw. offener ganztägiger Entwurf
  const laneAt = (x: number, user?: ID | null) => cells.current.findIndex((el, i) => {
    if (!el || (user !== undefined && split && lanes[i]!.userId !== user)) return false;
    const r = el.getBoundingClientRect();
    return x >= r.left && x < r.right;
  });
  // Zeitraum beim Ziehen: Aufziehen = ganze Tage; Verschieben/Ränder um ganze Tage (Uhrzeiten bleiben)
  const rangeFor = (d: Drag): { start: Date; end: Date } => {
    if (d.mode === "create") return { start: startOfDay(lanes[Math.min(d.from, d.at)]!.day), end: addDays(startOfDay(lanes[Math.max(d.from, d.at)]!.day), 1) };
    const b = d.block!;
    const n = daysBetween(lanes[d.from]!.day, lanes[d.at]!.day);
    const start = new Date(b.start);
    const end = new Date(b.end);
    const firstDay = startOfDay(start);
    const lastDay = lastDayOf(start, end);
    if (d.mode === "move") return { start: addDays(start, n), end: addDays(end, n) };
    if (d.mode === "end") {
      const day = addDays(lastDay, n) < firstDay ? firstDay : addDays(lastDay, n);
      return { start, end: b.allDay ? addDays(day, 1) : addDays(end, daysBetween(lastDay, day)) };
    }
    const day = addDays(firstDay, n) > lastDay ? lastDay : addDays(firstDay, n);
    return { start: b.allDay ? day : addDays(start, daysBetween(firstDay, day)), end };
  };
  const preview = drag?.moved ? { ...rangeFor(drag), userId: lanes[drag.from]!.userId } : null;
  const draftRange = preview ?? (props.draft?.allDay ? { start: props.draft.start, end: props.draft.end, userId: split ? props.draft.userId : null } : null);
  const ghost = draftRange ? spanOf(lanes, draftRange.start.getTime(), draftRange.end.getTime(), split ? draftRange.userId : null) : null;
  const moving = drag?.moved && drag.block ? drag.block.id : null;

  const packed = packBars([...bars.filter((x) => x.b?.id !== moving), ...(ghost ? [{ b: drag?.block ?? null, ...ghost, row: 0, contLeft: false, contRight: false }] : [])]);
  const rows = Math.max(1, ...packed.map((x) => x.row + 1));

  const begin = (e: ReactPointerEvent, mode: Drag["mode"], block: Block | null, lane: number) => {
    if (e.button !== 0 || e.pointerType === "touch") return;
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    let cur: Drag = { mode, block, from: lane, at: lane, moved: false };
    setDrag(cur);
    const user = lanes[lane]!.userId;
    const move = (ev: PointerEvent) => {
      const at = laneAt(ev.clientX, split ? user : undefined);
      const moved = cur.moved || Math.abs(ev.clientX - startX) > 4;
      const next = { ...cur, at: at < 0 ? cur.at : at, moved };
      if (next.at !== cur.at || next.moved !== cur.moved) setDrag((cur = next));
    };
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      document.body.classList.remove("cal-dragging");
      const r = cur.moved ? rangeFor(cur) : null;
      setDrag(null);
      // ohne Bewegung: Klick (wählt den Termin über onClick); gezogen öffnet nichts
      if (!r) return;
      swallowNextClick();
      if (cur.mode === "create") return props.onDraft({ start: r.start, end: r.end, userId: user ?? s.me, allDay: true });
      if (r.start.getTime() !== block!.start || r.end.getTime() !== block!.end) commitTimes("event", block!.id, r.start, r.end, block!.ids);
    };
    const cancel = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      document.body.classList.remove("cal-dragging");
      setDrag(null);
    };
    document.body.classList.add("cal-dragging");
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
  };
  return (
    <div className="cal-head cal-allday" style={{ gridTemplateColumns: props.cols, gridTemplateRows: `repeat(${rows}, 24px)` }}>
      <span className="cal-gutter-head cal-allday-label" style={{ gridRow: `1 / span ${rows}` }}>
        {tr("common.allDay")}
      </span>
      {lanes.map((l, i) => (
        <div
          key={l.key}
          ref={(el) => {
            cells.current[i] = el;
          }}
          data-day={dayKey(l.day)}
          className={`cal-allday-cell${props.dayStarts[i] ? " is-day-start" : ""}`}
          style={{ gridColumn: i + 2, gridRow: `1 / span ${rows}` }}
          onPointerDown={(e) => begin(e, "create", null, i)}
          onDoubleClick={() => props.onDraft({ start: startOfDay(l.day), end: addDays(startOfDay(l.day), 1), userId: l.userId ?? s.me, allDay: true })}
        />
      ))}
      {packed.map((x) => {
        const style = { gridColumn: `${x.first + 2} / ${x.last + 3}`, gridRow: x.row + 1 };
        if (!x.b || x.b.id === moving) {
          // Entwurf bzw. gezogener Balken an der neuen Stelle
          const label = x.b ? eventById(s, x.b.id)?.title : tr("common.new");
          return (
            <span key="ghost" className={`cal-bar is-ghost${x.b ? "" : " is-draft"}`} style={{ ...style, ...(x.b ? colorStyle(blockColor(s, x.b, false)) : {}) }} aria-hidden>
              <span className="app-ellipsis">{label}</span>
            </span>
          );
        }
        const b = x.b;
        if (isFreeBusy(b)) {
          // Frei/Gebucht eines Kollegen (z. B. mehrtägig abwesend): nur anzeigen
          const tip = freeBusyTip(s, b);
          return (
            <div key={`${b.id}:${x.first}`} className={`cal-bar ${freeBusyClass(b)}${x.contLeft ? " is-cont-left" : ""}${x.contRight ? " is-cont-right" : ""}`} style={{ ...style, ...colorStyle(blockColor(s, b, true)) }} data-tip={tip} aria-label={tip} onPointerDown={(e) => e.button === 0 && e.stopPropagation()}>
              {props.multiUser && !split && props.people.get(b.userId) && <Avatar person={props.people.get(b.userId)} size={16} title={false} color={personCalendarColor(s, b.userId)} />}
              <span className="app-ellipsis">{freeBusyTitle(b)}</span>
            </div>
          );
        }
        const ev = eventById(s, b.id);
        const byPerson = props.multiUser && !split;
        const people = byPerson ? b.userIds.map((id) => props.people.get(id)).filter((p): p is Person => !!p) : [];
        const sel = !!props.selectedId && b.ids.includes(props.selectedId);
        const locked = !!ev?.readOnly || ev?.isOrganizer === false;
        return (
          <div
            key={`${b.id}:${x.first}`}
            role="button"
            tabIndex={0}
            className={`cal-bar${sel ? " is-selected" : ""}${x.contLeft ? " is-cont-left" : ""}${x.contRight ? " is-cont-right" : ""}`}
            style={{ ...style, ...colorStyle(blockColor(s, b, byPerson)) }}
            data-clip-kind="event"
            data-clip-id={b.id}
            data-tip={[x.contLeft && tr("planung.continuedFrom"), x.contRight && tr("planung.continuesNext")].filter(Boolean).join(" · ") || undefined}
            onPointerDown={(e) => {
              const handle = (e.target as Element).closest(".cal-bar-handle");
              if (locked) return void (e.button === 0 && e.stopPropagation());
              const lane = laneAt(e.clientX, split ? lanes[x.first]!.userId : undefined);
              begin(e, handle ? (handle.classList.contains("is-start") ? "start" : "end") : "move", b, lane < 0 ? x.first : lane);
            }}
            onClick={() => props.onSelect(b.id)}
            onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), props.onSelect(b.id))}
          >
            {people.length > 1 ? <AvatarStack people={people} size={16} max={3} /> : people[0] ? <Avatar person={people[0]} size={16} title={false} color={personCalendarColor(s, people[0].id)} /> : null}
            {!b.allDay && !x.contLeft && <span className="cal-bar-time app-num">{fmtTime(new Date(b.start))}</span>}
            <span className="app-ellipsis">{ev?.title}</span>
            {!b.allDay && !x.contRight && <span className="cal-bar-time is-end app-num">{tr("planung.untilTime", { time: fmtTime(new Date(b.end)) })}</span>}
            {!locked && !x.contLeft && <span className="cal-bar-handle is-start" />}
            {!locked && !x.contRight && <span className="cal-bar-handle is-end" />}
          </div>
        );
      })}
    </div>
  );
}
