// Tages-/Wochenraster (Outlook/Notion Calendar): Zeitachse, Ganztagszeile, Jetzt-Linie, Arbeitszeit als
// schmaler Streifen am linken Rand mit dezent getöntem Hintergrund, Tätigkeiten und Termine als Blöcke
// (Anordnung siehe layout.ts). Ziehen verschiebt, Ränder ändern Beginn/Ende, Aufziehen im
// leeren Bereich legt einen Entwurf an. Touch: langes Drücken zum Ziehen, Tippen wählt bzw. legt an.

import { SyncMark } from "../../shell/SyncMark";
import { memo, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { MapPin, Repeat, Video } from "../../ui/icons";
import type { ID, Person, State } from "../../domain/types";
import { snap } from "../../domain/calendar";
import { eventById } from "../../domain/calendar-series";
import { DAY, addDays, dayKey, fmtTime, sameDay, startOfDay, weekdayShort, fmtHour } from "../../domain/dates";
import { project as projectOf } from "../../domain/selectors";
import { Avatar, AvatarStack, ProjectIcon } from "../../ui/primitives";
import { personCalendarColor } from "../../domain/calendar-colors";
import { blockColor, colorStyle } from "./colors";
import { clipToDay, isFreeBusy, type Block } from "./model";
import { AllDayRow } from "./AllDayRow";
import { daySegment, segmentTime } from "./segment";
import { commitTimes } from "./commands";
import { BLOCK_MIN, coveredAt, hourHeight, layoutDay, unionRanges, visibleHours } from "./layout";
import { scheduleOf } from "../../domain/regional";
import { setPasteSlot } from "./pasteSlot";
import { pasteEvents } from "../../domain/clipboard";
import { mutate, undoThis } from "../../store/store";
import { toast } from "../../store/ui";
import { adoptDrag, swallowNextClick, useDropZone } from "../../ui/dnd";
import { calendarLabel, toCalendar } from "../dnd/targets";
import { t as tr } from "../../i18n";
import { useNoticeRefs } from "../../shell/noticeBadge";
import { NoticeDot } from "../../shell/NoticeFlag";
import { flaggedIds } from "../../domain/notice-flags";
import "../../i18n/planung";
import { freeBusyClass, freeBusyTip, freeBusyTitle } from "./freebusy";
import { activityById, taskById } from "../../domain/indexes";
import { onActivate } from "../../ui/keys";
import { LONG_PRESS_MS } from "@bergwork/schliff/touch/longPress";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";

/** Stundenhöhe ohne gemessenen Platz; sonst füllt 6–20 Uhr (bzw. Arbeitszeit) die Höhe, siehe layout.ts `hourHeight` */
export const HOUR_H = 48;

export interface Lane {
  key: string;
  day: Date;
  /** null = alle sichtbaren Personen überlagert */
  userId: ID | null;
}

export interface Draft {
  start: Date;
  end: Date;
  userId: ID;
  allDay?: boolean;
  kind?: "event" | "time";
  projectId?: ID;
}

interface Op {
  block: Block | null;
  mode: "move" | "start" | "end" | "create";
  lane: number;
  startY: number;
  anchor: number;
  preview: { start: number; end: number; lane: number };
}

export interface TimeGridProps {
  s: State;
  lanes: Lane[];
  blocks: Block[];
  now: Date;
  selectedId: ID | null;
  draft: Draft | null;
  split: boolean;
  onSelect: (id: ID | null) => void;
  onDraft: (d: Draft) => void;
  onDay: (d: Date) => void;
  daySum?: (day: Date) => string | null;
  /** wechselt bei Ansichts-/Zeitraumwechsel → Startscrollposition neu setzen */
  scrollKey: string;
  /** Projektkalender: Blöcke zeigen Aufgabe statt Projekt */
  inProject?: boolean;
  /**
   * Handy (Google Kalender): langes Drücken hebt den Block an, nach dem Loslassen bleibt er angehoben und zeigt zwei
   * runde Griffe; ziehen verschiebt, Griffe ändern Beginn/Ende, daneben tippen beendet. Ohne: wie am Desktop.
   */
  liftable?: boolean;
  /** Text der Pille beim Ziehen/Anheben (Sprache der App, nur mit `liftable`) */
  liftText?: { move: string; resize: string; lifted: string; done: string };
}

const isAllDay = (b: Block) => b.allDay || b.end - b.start >= DAY;
const isSel = (b: Block, id: ID | null) => !!id && b.ids.includes(id);
/** linker Rand: Arbeitszeitstreifen bzw. Luft; rechts Platz zum Aufziehen neuer Termine */
const PAD_WORK = 8;
const PAD = 3;
const RIGHT = 6;
const INDENT = 12;

export function TimeGrid(props: TimeGridProps) {
  const { s, lanes, blocks, now } = props;
  const bodyRef = useRef<HTMLDivElement>(null);
  const laneRefs = useRef<(HTMLDivElement | null)[]>([]);
  const [op, setOp] = useState<Op | null>(null);
  const opRef = useRef<Op | null>(null);
  const last = useRef({ x: 0, y: 0 });
  const propsRef = useRef(props);
  propsRef.current = props;
  const cleanup = useRef<() => void>(() => {});
  const [laneW, setLaneW] = useState(0);
  // Handy: angehobener Block (nach langem Druck); Zurück-Taste bzw. -Geste setzt ihn ab
  const [lifted, setLifted] = useState<ID | null>(null);
  const liftedRef = useRef<ID | null>(null);
  liftedRef.current = lifted;
  useBackLayer(!!props.liftable && !!lifted, () => setLifted(null));
  useEffect(() => {
    if (lifted && !blocks.some((b) => b.id === lifted)) setLifted(null);
  }, [blocks, lifted]);
  // Sichtbar 6–20 Uhr (mit Arbeitszeit aus Outlook erweitert), Rest per Scrollen
  const work = scheduleOf(s);
  const range = visibleHours(work.start, work.end);
  const [bodyH, setBodyH] = useState(0);
  const hourH = hourHeight(bodyH, range);
  const MIN_PX = hourH / 60;

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const measure = () => {
      setLaneW(Math.round(laneRefs.current[0]?.getBoundingClientRect().width ?? 0));
      setBodyH(body.clientHeight);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(body);
    return () => ro.disconnect();
  }, [lanes.length]);

  const setOpBoth = (o: Op | null) => {
    opRef.current = o;
    setOp(o);
  };

  // Startposition: Beginn des sichtbaren Bereichs (6 Uhr bzw. eine Stunde vor Arbeitsbeginn) – wie Outlook
  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    body.scrollTop = range.from * hourH;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.scrollKey, hourH, range.from]);

  const laneAt = (x: number, sameUserAs?: number): number => {
    let found = -1;
    laneRefs.current.forEach((el, i) => {
      if (!el) return;
      if (sameUserAs !== undefined && lanes[i]!.userId !== lanes[sameUserAs]!.userId) return;
      const r = el.getBoundingClientRect();
      if (x >= r.left && x < r.right) found = i;
    });
    return found;
  };
  const minuteAt = (y: number, lane: number) => {
    const r = laneRefs.current[lane]!.getBoundingClientRect();
    return Math.max(0, Math.min(24 * 60, (y - r.top) / MIN_PX));
  };
  const at = (lane: number, minutes: number) => {
    const d = startOfDay(lanes[lane]!.day);
    d.setMinutes(minutes);
    return d.getTime();
  };

  const recompute = () => {
    const o = opRef.current;
    if (!o) return;
    const { x, y } = last.current;
    const step = o.block?.kind === "event" || o.mode === "create" ? 15 : 5;
    const sn = (ms: number) => snap(new Date(ms), step).getTime();
    let next = o.preview;
    // Spur unter dem Zeiger (nebeneinander je Person: nur Spuren derselben Person) – Aufziehen und Ränder gehen über Tage
    const li = laneAt(x, o.lane);
    const lane = li < 0 ? o.preview.lane : li;
    if (o.mode === "create") {
      const a = at(o.lane, o.anchor);
      const m = at(lane, Math.round(minuteAt(y, lane) / 15) * 15);
      next = m >= a ? { start: a, end: Math.max(a + 15 * 60_000, m), lane } : { start: m, end: a, lane };
    } else if (o.block) {
      const b = o.block;
      const dy = ((y - o.startY) / MIN_PX) * 60_000;
      const pointer = sn(at(lane, minuteAt(y, lane)));
      if (o.mode === "move" && !b.running) {
        const shift = Math.round((startOfDay(lanes[lane]!.day).getTime() - startOfDay(lanes[o.lane]!.day).getTime()) / DAY);
        const start = sn(addDays(new Date(b.start + dy), shift).getTime());
        next = { start, end: start + (b.end - b.start), lane };
      } else if (o.mode === "end") {
        next = { start: b.start, end: Math.max(b.start + step * 60_000, pointer), lane };
      } else {
        // Beginn ändern (bei laufenden Blöcken auch beim Ziehen des ganzen Blocks)
        next = { start: Math.min(b.end - step * 60_000, b.running ? sn(b.start + dy) : pointer), end: b.end, lane };
      }
    }
    if (next.start !== o.preview.start || next.end !== o.preview.end || next.lane !== o.preview.lane) setOpBoth({ ...o, preview: next });
  };

  // Touch: Nach dem langen Druck darf der Finger das Raster nicht mehr scrollen, sonst bricht der Browser das Ziehen
  // mit `pointercancel` ab. Chromium entscheidet schon beim Aufsetzen des Fingers, ob ein Touch-Handler das Scrollen
  // verhindern darf – ein erst beim Ziehen angehängter Handler kommt zu spät. Darum hängt er dauerhaft (nicht passiv)
  // am Raster und greift nur, solange ein Touch-Ziehen läuft; die Geste darf vorher normal als Scrollen beginnen.
  const touchLock = useRef(false);
  useEffect(() => {
    const body = bodyRef.current;
    if (!body) return;
    const block = (e: TouchEvent) => {
      if (touchLock.current && e.cancelable) e.preventDefault();
    };
    body.addEventListener("touchmove", block, { passive: false });
    return () => body.removeEventListener("touchmove", block);
  }, []);

  // Autoscroll + Esc während einer Aktion
  useEffect(() => {
    if (!op) return;
    let raf = 0;
    const tick = () => {
      const body = bodyRef.current;
      if (body) {
        const r = body.getBoundingClientRect();
        const { y } = last.current;
        const dy = y < r.top + 40 ? -Math.ceil((r.top + 40 - y) / 3) : y > r.bottom - 40 ? Math.ceil((y - r.bottom + 40) / 3) : 0;
        if (dy) {
          const before = body.scrollTop;
          body.scrollTop += dy;
          if (body.scrollTop !== before) recompute();
        }
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        cleanup.current();
        setOpBoth(null);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", key, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!op]);

  const listen = (pointerType: string, startX: number, startY: number, begin: () => void, onTap: () => void, pressed?: Element, immediate = false) => {
    const touch = pointerType === "touch";
    let started = false;
    const go = () => {
      started = true;
      document.body.classList.add("cal-dragging");
      if (touch) navigator.vibrate?.(8);
      begin();
      // nur sperren, wenn wirklich etwas gezogen wird (langer Druck auf einen leeren Slot legt am Handy nichts an)
      touchLock.current = touch && !!opRef.current;
      // Handy: schon beim Anheben Griffe und alte Lage zeigen (Google Kalender)
      const lifting = opRef.current?.block;
      if (touch && propsRef.current.liftable && lifting) setLifted(lifting.id);
    };
    const timer = touch && !immediate ? setTimeout(go, LONG_PRESS_MS) : undefined;
    const move = (e: PointerEvent) => {
      last.current = { x: e.clientX, y: e.clientY };
      if (!started) {
        const dist = Math.hypot(e.clientX - startX, e.clientY - startY);
        if (touch ? dist > 8 : dist > 3) {
          if (touch) return end(false);
          go();
        } else return;
      }
      recompute();
      // Termin aus dem Raster gezogen (Reiter, Seitenleiste): an das gemeinsame Ziehen übergeben
      const o = opRef.current;
      const box = rootRef.current?.getBoundingClientRect();
      if (!touch && o?.mode === "move" && o.block?.kind === "event" && box && (e.clientX < box.left || e.clientX > box.right || e.clientY < box.top || e.clientY > box.bottom)) {
        const b = o.block;
        cleanup.current();
        setOpBoth(null);
        adoptDrag({ kind: "event", items: [{ kind: "event", id: b.id, title: eventById(propsRef.current.s, b.id)?.title ?? tr("common.event") }] }, { x: e.clientX, y: e.clientY });
      }
    };
    let alt = false;
    const up = (e: PointerEvent) => {
      alt = e.altKey;
      end(true);
    };
    const cancel = () => {
      cleanup.current();
      setOpBoth(null);
    };
    const end = (commit: boolean) => {
      const o = opRef.current;
      const wasStarted = started;
      cleanup.current();
      if (!wasStarted) {
        if (commit) {
          if (touch) swallowNextClick();
          onTap();
        }
        return;
      }
      setOpBoth(null);
      if (!commit || !o) return;
      const p = propsRef.current;
      if (o.mode === "create") {
        swallowNextClick();
        const lane = lanes[o.preview.lane]!;
        p.onDraft({ start: new Date(o.preview.start), end: new Date(o.preview.end), userId: lane.userId ?? s.me });
        return;
      }
      const b = o.block!;
      // Gezogen ist gezogen: Loslassen öffnet nichts, auch nicht der Klick, den der Browser danach schickt
      swallowNextClick();
      // Handy: angehoben bleiben statt das Detail zu öffnen – mit den Griffen nachfassen, daneben tippen beendet.
      // Ein Tipp auf den schon angehobenen Block (ohne Bewegung) öffnet ihn.
      if (touch && p.liftable) {
        const same = o.preview.start === b.start && o.preview.end === b.end && o.preview.lane === o.lane;
        if (same && immediate) {
          setLifted(null);
          return p.onSelect(b.id);
        }
        if (!same) commitTimes(b.kind, b.id, new Date(o.preview.start), b.running ? new Date() : new Date(o.preview.end), b.ids);
        setLifted(b.id);
        return;
      }
      // Alt-Ziehen: Kopie an der neuen Stelle, das Original bleibt
      if (alt && o.mode === "move" && b.kind === "event") {
        if (o.preview.start === b.start && o.preview.lane === o.lane) return;
        mutate(tr("calendar.eventCopied"), (d) => void pasteEvents(d, [b.id], new Date(o.preview.start), "copy", { ownerId: lanes[o.preview.lane]!.userId ?? undefined }));
        toast(tr("calendar.eventCopied"), { label: tr("common.undo"), run: undoThis() });
        return;
      }
      if (o.preview.start === b.start && o.preview.end === b.end) return;
      commitTimes(b.kind, b.id, new Date(o.preview.start), b.running ? new Date() : new Date(o.preview.end), b.ids);
    };
    const blockMenu = (e: Event) => started && e.preventDefault();
    // Der gedrückte Block wird beim Ziehen durch die Vorschau ersetzt und fliegt aus dem DOM; die Touch-Ereignisse
    // gehen danach nur noch an ihn (nicht mehr ans Raster) – darum der Riegel auch direkt am Block.
    const blockTouch = (e: TouchEvent) => touchLock.current && e.cancelable && e.preventDefault();
    if (touch) pressed?.addEventListener("touchmove", blockTouch as EventListener, { passive: false });
    if (immediate) go();
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    document.addEventListener("contextmenu", blockMenu, true);
    cleanup.current = () => {
      clearTimeout(timer);
      touchLock.current = false;
      pressed?.removeEventListener("touchmove", blockTouch as EventListener);
      document.body.classList.remove("cal-dragging");
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      setTimeout(() => document.removeEventListener("contextmenu", blockMenu, true), 50);
      cleanup.current = () => {};
    };
  };

  const onBlockDown = (e: ReactPointerEvent, b: Block, lane: number) => {
    if (e.button !== 0) return;
    e.stopPropagation();
    const handle = (e.target as Element).closest(".cal-handle");
    let mode: Op["mode"] = handle ? (handle.classList.contains("is-top") ? "start" : "end") : "move";
    if (b.running && mode === "move") mode = "start";
    last.current = { x: e.clientX, y: e.clientY };
    const touch = e.pointerType === "touch" && !!props.liftable;
    // angehobener Block: Ziehen beginnt sofort (kein zweites langes Drücken); ein anderer Block setzt ihn ab
    const now = touch && liftedRef.current === b.id;
    if (touch && liftedRef.current && !now) setLifted(null);
    listen(
      e.pointerType,
      e.clientX,
      e.clientY,
      () => setOpBoth({ block: b, mode, lane, startY: e.clientY, anchor: 0, preview: { start: b.start, end: b.end, lane } }),
      () => propsRef.current.onSelect(b.id),
      e.currentTarget,
      now,
    );
  };

  const onLaneDown = (e: ReactPointerEvent, lane: number) => {
    if (e.button !== 0 || (e.target as Element).closest(".cal-block")) return;
    const y = e.clientY;
    last.current = { x: e.clientX, y };
    const m = Math.floor(minuteAt(y, lane) / 30) * 30;
    const userId = lanes[lane]!.userId ?? s.me;
    const tap = () => propsRef.current.onDraft({ start: new Date(at(lane, m)), end: new Date(at(lane, Math.min(24 * 60, m + 60))), userId });
    // daneben tippen setzt einen angehobenen Block ab (legt nichts an)
    if (e.pointerType === "touch" && liftedRef.current) return listen(e.pointerType, e.clientX, y, () => {}, () => setLifted(null));
    if (e.pointerType === "touch") return listen(e.pointerType, e.clientX, y, () => {}, tap);
    e.preventDefault();
    const anchor = Math.floor(minuteAt(y, lane) / 15) * 15;
    listen(e.pointerType, e.clientX, y, () => setOpBoth({ block: null, mode: "create", lane, startY: y, anchor, preview: { start: at(lane, anchor), end: at(lane, anchor + 30), lane } }), tap);
  };

  // Aufgaben, Mails, Kontakte auf das Raster: Termin zur Uhrzeit unter dem Zeiger
  const rootRef = useRef<HTMLDivElement | null>(null);
  const zone = useDropZone<HTMLDivElement>({
    resolve: (_t, p, pt) => {
      const label = calendarLabel(p);
      const lane = label ? laneAt(pt.x) : -1;
      if (lane < 0 || !laneRefs.current[lane]) return null;
      const r = laneRefs.current[lane]!.getBoundingClientRect();
      if (pt.y < r.top) return null;
      const start = new Date(at(lane, Math.floor(minuteAt(pt.y, lane) / 15) * 15));
      return { key: `lane:${lane}`, el: laneRefs.current[lane], label: `${label} · ${fmtTime(start)}`, effect: "copy", run: (q) => toCalendar(q, start) };
    },
  });
  const setRoot = (el: HTMLDivElement | null) => {
    rootRef.current = el;
    zone(el);
  };

  const cols = `var(--cal-gutter) repeat(${lanes.length}, minmax(0, 1fr))`;
  const people = new Map(s.people.map((p) => [p.id, p]));
  const multiUser = new Set(blocks.flatMap((b) => b.userIds)).size > 1;
  const hasWork = blocks.some((b) => b.kind === "work");
  const dayStarts = lanes.map((l, i) => i === 0 || !sameDay(lanes[i - 1]!.day, l.day));
  const allDay = blocks.filter(isAllDay);

  return (
    <div className={`cal-grid${op ? " is-busy" : ""}`} ref={setRoot} data-own-longpress="">
      <div className="cal-grid-in" style={lanes.length > 7 ? { minWidth: `calc(var(--cal-gutter) + ${lanes.length * 64}px)` } : undefined}>
      <div className="cal-head" style={{ gridTemplateColumns: cols }}>
        <span className="cal-gutter-head" />
        {lanes.map((l, i) =>
          dayStarts[i] ? (
            <button
              key={l.key}
              type="button"
              className={`cal-dayhead${sameDay(l.day, now) ? " is-today" : ""}`}
              style={{ gridColumn: `span ${lanes.filter((x) => sameDay(x.day, l.day)).length}` }}
              onClick={() => props.onDay(l.day)}
              data-tip={tr("calendar.dayView")}
            >
              <span className="cal-dayhead-wd">{weekdayShort(l.day)}</span>
              <span className="cal-dayhead-num">{l.day.getDate()}</span>
              {props.daySum?.(l.day) && <span className="cal-dayhead-sum app-num">{props.daySum(l.day)}</span>}
            </button>
          ) : null,
        )}
      </div>
      {props.split && (
        <div className="cal-head cal-head-people" style={{ gridTemplateColumns: cols }}>
          <span />
          {lanes.map((l, i) => {
            const p = l.userId ? people.get(l.userId) : undefined;
            return (
              <span key={l.key} className={`cal-personhead${dayStarts[i] ? " is-day-start" : ""}`} data-tip={p?.name}>
                <Avatar person={p} size={20} title={false} color={p ? personCalendarColor(s, p.id) : undefined} />
                {lanes.length <= 7 && <span className="app-ellipsis">{p?.name.split(" ")[0]}</span>}
              </span>
            );
          })}
        </div>
      )}
      <AllDayRow s={s} lanes={lanes} cols={cols} blocks={allDay} dayStarts={dayStarts} multiUser={multiUser} people={people} selectedId={props.selectedId} draft={props.draft} onSelect={props.onSelect} onDraft={props.onDraft} />
      <div className="cal-body" ref={bodyRef}>
        <div className="cal-body-in" style={{ gridTemplateColumns: cols, height: 24 * hourH, "--cal-hour": `${hourH}px` } as React.CSSProperties}>
          <div className="cal-gutter" aria-hidden>
            {Array.from({ length: 23 }, (_, h) => (
              <span key={h} style={{ top: (h + 1) * hourH }}>
                {fmtHour(h + 1)}
              </span>
            ))}
          </div>
          {lanes.map((lane, li) => (
            <div
              key={lane.key}
              ref={(el) => {
                laneRefs.current[li] = el;
              }}
              data-day={dayKey(lane.day)}
              className={`cal-lane${dayStarts[li] ? " is-day-start" : ""}${sameDay(lane.day, now) ? " is-today" : ""}${[0, 6].includes(lane.day.getDay()) ? " is-weekend" : ""}`}
              onPointerDown={(e) => onLaneDown(e, li)}
              onPointerMove={(e) => setPasteSlot({ at: new Date(at(li, Math.floor(minuteAt(e.clientY, li) / 15) * 15)), dayOnly: false, userId: lane.userId })}
              onPointerLeave={() => setPasteSlot(null)}
            >
              <LaneContent {...props} lane={lane} li={li} op={op} opUser={op ? lanes[op.preview.lane]?.userId ?? null : null} onBlockDown={onBlockDown} people={people} multiUser={multiUser} laneW={laneW} hasWork={hasWork} minPx={MIN_PX} lifted={props.liftable ? lifted : null} />
              {sameDay(lane.day, now) && <span className="cal-now" style={{ top: (now.getHours() * 60 + now.getMinutes()) * MIN_PX }} />}
            </div>
          ))}
        </div>
      </div>
      </div>
      {props.liftable && props.liftText && (lifted || (op?.block && document.body.classList.contains("cal-dragging"))) && (
        <LiftPill op={op} block={op?.block ?? blocks.find((b) => b.id === lifted) ?? null} text={props.liftText} onDone={() => setLifted(null)} />
      )}
    </div>
  );
}

/** Pille unten (Google Kalender): Zeit beim Ziehen bzw. Hinweis am angehobenen Block, „Fertig“ setzt ihn ab */
function LiftPill({ op, block, text, onDone }: { op: Op | null; block: Block | null; text: NonNullable<TimeGridProps["liftText"]>; onDone: () => void }) {
  if (!block) return null;
  const a = new Date(op?.preview.start ?? block.start);
  const b = new Date(op?.preview.end ?? block.end);
  const when = `${weekdayShort(a)} ${fmtTime(a)} – ${sameDay(a, new Date(b.getTime() - 1)) ? "" : `${weekdayShort(b)} `}${fmtTime(b)}`;
  return (
    <div className="cal-liftpill" role="status" aria-live="polite">
      <strong className="app-num">{when}</strong>
      <span className="cal-liftpill-hint">· {op ? (op.mode === "move" ? text.move : text.resize) : text.lifted}</span>
      {!op && (
        <button type="button" onClick={onDone}>
          {text.done}
        </button>
      )}
    </div>
  );
}

function Stack({ people, ids, size = 16, s }: { people: Map<ID, Person>; ids: ID[]; size?: number; s: State }) {
  const list = ids.map((id) => people.get(id)).filter((p): p is Person => !!p);
  return list.length > 1 ? <AvatarStack people={list} size={size} max={3} /> : <Avatar person={list[0]} size={size} title={false} color={list[0] ? personCalendarColor(s, list[0].id) : undefined} />;
}

const LaneContent = memo(function LaneContent(
  props: TimeGridProps & {
    lane: Lane;
    li: number;
    op: Op | null;
    onBlockDown: (e: ReactPointerEvent, b: Block, lane: number) => void;
    people: Map<ID, Person>;
    multiUser: boolean;
    laneW: number;
    hasWork: boolean;
    /** Pixel je Minute (Stundenhöhe / 60) */
    minPx: number;
    /** angehobener Block (Handy) */
    lifted: ID | null;
    /** Person der Spur, in der gerade gezogen wird (nebeneinander je Person); die Vorschau erscheint an jedem Tag, den sie berührt */
    opUser: ID | null;
  },
) {
  const { s, lane, li, op, blocks } = props;
  // ! am Termin, zu dem eine offene Benachrichtigung führt (#262); bleibt bis zum Haken (#278)
  const noticeEvents = flaggedIds(useNoticeRefs(), "event");
  const MIN_PX = props.minPx;
  const mine = blocks.filter((b) => !isAllDay(b) && (lane.userId === null || b.userIds.includes(lane.userId)) && clipToDay(b, lane.day));
  const work = mine.filter((b) => b.kind === "work");
  const main = mine.filter((b) => b.kind !== "work");
  const pad = props.hasWork ? PAD_WORK : PAD;
  const placed = layoutDay(
    main.map((b) => {
      const c = clipToDay(b, lane.day)!;
      return { item: b, start: c.top, end: Math.max(c.bottom, c.top + 20) };
    }),
    { width: props.laneW ? props.laneW - pad - RIGHT : undefined, minCol: 56, indentPx: INDENT },
  );
  const tint = unionRanges(work.map((b) => clipToDay(b, lane.day)!).map((c) => ({ start: c.top, end: c.bottom })));
  const moving = op?.block?.id;
  // Avatare nur, wenn mehrere Personen in derselben Spur liegen
  const avatars = props.multiUser && lane.userId === null;

  const workEl = (b: Block, top: number, bottom: number, preview = false) => {
    const range = `${fmtTime(new Date(b.start))} – ${b.running && !preview ? tr("calendar.now") : fmtTime(new Date(b.end))}`;
    return (
      <div
        key={preview ? `p-${b.id}` : b.id}
        className={`cal-block is-work${b.running ? " is-running" : ""}${isSel(b, props.selectedId) ? " is-selected" : ""}${preview ? " is-preview" : ""}`}
        style={{ top: top * MIN_PX, height: Math.max(4, (bottom - top) * MIN_PX) }}
        onPointerDown={(e) => props.onBlockDown(e, b, li)}
        data-tip={tr("calendar.workingTime", { range, value: props.multiUser ? ` · ${props.people.get(b.userId)?.name}` : "" })}
        role="button"
        tabIndex={0}
        aria-label={tr("calendar.workingTime2", { range })}
        onKeyDown={onActivate(() => props.onSelect(b.id))}
      >
        <span className="cal-handle is-top" />
        {!b.running && <span className="cal-handle is-bottom" />}
      </div>
    );
  };

  const blockEl = (b: Block, top: number, bottom: number, geo: { col: number; span: number; cols: number; indent: number; z: number }, preview = false, cover?: number): React.ReactNode => {
    if (isFreeBusy(b)) return freeBusyEl(b, top, bottom, geo);
    const h = Math.max(BLOCK_MIN, (bottom - top) * MIN_PX - 1);
    // sichtbare Höhe bis zum darüberliegenden Block: nur ganze Zeilen zeigen
    const visible = cover === undefined ? h : Math.max(BLOCK_MIN, (cover - top) * MIN_PX - 2);
    const avail = `(100% - ${pad + RIGHT}px)`;
    const inset = geo.indent * INDENT;
    const gap = geo.col + geo.span < geo.cols ? 2 : 0;
    const style: React.CSSProperties & Record<string, string | number> = {
      top: top * MIN_PX,
      height: h,
      left: `calc(${pad}px + ${avail} * ${geo.col / geo.cols} + ${inset}px)`,
      width: `calc(${avail} * ${geo.span / geo.cols} - ${inset + gap}px)`,
    };
    if (!preview) style.zIndex = 2 + Math.min(geo.z, 16);
    Object.assign(style, colorStyle(blockColor(s, b, avatars)));
    // Zeilen für den Titel: Blockhöhe minus Rand und Zeitzeile (bei Tätigkeiten ggf. Aufgabenzeile)
    const rows = Math.floor((visible - 4 - 14) / 16);
    const short = rows < 1;
    const sub = b.kind === "activity" && !props.inProject && rows >= 3;
    style["--lines"] = short ? 1 : Math.max(1, Math.min(4, rows - (sub ? 1 : 0)));
    // über Mitternacht: Stück je Tag, gestrichelter Rand dort, wo es am Vortag bzw. Folgetag weitergeht
    const seg = daySegment(b, lane.day);
    const cont = seg.fromBefore || seg.intoNext;
    const range = cont ? { start: segmentTime(b, lane.day), end: "" } : { start: fmtTime(new Date(b.start)), end: b.running && !preview ? tr("calendar.now") : fmtTime(new Date(b.end)) };
    const blockEv = b.kind === "event" ? eventById(s, b.id) : undefined;
    const showAs = blockEv?.showAs;
    // lokaler Entwurf (domain/aussen.ts): noch nicht in Outlook – gestrichelt
    const unsent = !!blockEv?.draft;
    const lift = props.lifted === b.id;
    const el = (
      <div
        key={preview ? `p-${b.id}` : b.id}
        className={`cal-block is-${b.kind}${showAs ? ` is-show-${showAs}` : ""}${b.running ? " is-running" : ""}${isSel(b, props.selectedId) ? " is-selected" : ""}${preview ? " is-preview" : ""}${short ? " is-short" : ""}${geo.indent || geo.z ? " is-over" : ""}${lift ? " is-lifted" : ""}${unsent ? " is-unsent" : ""}${seg.fromBefore ? " is-cont-top" : ""}${seg.intoNext ? " is-cont-bottom" : ""}`}
        data-tip={cont && !preview ? [seg.fromBefore && tr("planung.continuedFrom"), seg.intoNext && tr("planung.continuesNext")].filter(Boolean).join(" · ") : undefined}
        style={style}
        onPointerDown={(e) => props.onBlockDown(e, b, li)}
        role="button"
        tabIndex={0}
        data-clip-kind={b.kind === "event" && !preview ? "event" : undefined}
        data-clip-id={b.kind === "event" && !preview ? b.id : undefined}
        onKeyDown={onActivate(() => props.onSelect(b.id))}
      >
        <BlockBody s={s} b={b} range={range} preview={preview} inProject={props.inProject} sub={sub} avatars={avatars ? props.people : undefined} />
        {b.kind === "event" && !preview && noticeEvents.has(b.id.split("@")[0]!) && <NoticeDot kind="event" id={b.id.split("@")[0]!} className="cal-block-notice" />}
        {!seg.fromBefore && <span className="cal-handle is-top" />}
        {!b.running && !seg.intoNext && <span className="cal-handle is-bottom" />}
      </div>
    );
    if (!lift) return el;
    // Angehoben: zwei runde Griffe (44 px Trefferfläche) auf den Rändern; sie liegen in einem gleich großen Rahmen
    // neben dem Block, weil der Block seinen Inhalt abschneidet
    const pos = { top: style.top, height: style.height, left: style.left, width: style.width };
    return [
      el,
      <div key={`lift-${preview ? "p" : "s"}-${b.id}`} className="cal-lift" style={pos} aria-hidden>
        {!seg.fromBefore && <span className="cal-handle is-top cal-knob" onPointerDown={(e) => props.onBlockDown(e, b, li)} />}
        {!b.running && !seg.intoNext && <span className="cal-handle is-bottom cal-knob" onPointerDown={(e) => props.onBlockDown(e, b, li)} />}
      </div>,
    ];
  };

  // Frei/Gebucht eines Kollegen: nur anzeigen (kein Öffnen, Ziehen, Kopieren); ein Druck darauf legt auch nichts an
  const freeBusyEl = (b: Block, top: number, bottom: number, geo: { col: number; span: number; cols: number; indent: number; z: number }) => {
    const h = Math.max(BLOCK_MIN, (bottom - top) * MIN_PX - 1);
    const avail = `(100% - ${pad + RIGHT}px)`;
    const inset = geo.indent * INDENT;
    const gap = geo.col + geo.span < geo.cols ? 2 : 0;
    const seg = daySegment(b, lane.day);
    const range = seg.fromBefore || seg.intoNext ? { start: segmentTime(b, lane.day), end: "" } : { start: fmtTime(new Date(b.start)), end: fmtTime(new Date(b.end)) };
    const style: React.CSSProperties & Record<string, string | number> = {
      top: top * MIN_PX,
      height: h,
      left: `calc(${pad}px + ${avail} * ${geo.col / geo.cols} + ${inset}px)`,
      width: `calc(${avail} * ${geo.span / geo.cols} - ${inset + gap}px)`,
      zIndex: 2 + Math.min(geo.z, 16),
      "--lines": 1,
      ...colorStyle(blockColor(s, b, true)),
    };
    const tip = freeBusyTip(s, b);
    return (
      <div key={b.id} className={`cal-block ${freeBusyClass(b)}${h < 34 ? " is-short" : ""}${seg.fromBefore ? " is-cont-top" : ""}${seg.intoNext ? " is-cont-bottom" : ""}`} style={style} data-tip={tip} aria-label={tip} onPointerDown={(e) => e.button === 0 && e.stopPropagation()}>
        <span className="cal-block-title">
          {avatars && <Stack people={props.people} ids={b.userIds} s={s} />}
          <span>{freeBusyTitle(b)}</span>
        </span>
        <Time range={range} />
      </div>
    );
  };

  const preview = op && (lane.userId === null || lane.userId === props.opUser) ? clipToDay(op.preview, lane.day) : null;
  const draft = props.draft && !props.draft.allDay && (lane.userId === null || lane.userId === props.draft.userId) ? clipToDay({ start: props.draft.start.getTime(), end: props.draft.end.getTime() }, lane.day) : null;
  const full = { col: 0, span: 1, cols: 1, indent: 0, z: 0 };
  const draftStyle = (top: number, bottom: number, min = 0) => ({ top: top * MIN_PX, height: Math.max(min, (bottom - top) * MIN_PX - 1), left: pad, right: RIGHT });

  return (
    <>
      {tint.map((r) => (
        <span key={`t${r.start}`} className="cal-worktint" style={{ top: r.start * MIN_PX, height: (r.end - r.start) * MIN_PX }} aria-hidden />
      ))}
      {work.filter((b) => b.id !== moving).map((b) => {
        const c = clipToDay(b, lane.day)!;
        return workEl(b, c.top, c.bottom);
      })}
      {placed.filter((p) => p.item.id !== moving).map((p) => blockEl(p.item, p.start, Math.min(p.end, clipToDay(p.item, lane.day)!.bottom), p, false, coveredAt(placed, p)))}
      {props.lifted && op?.block?.id === props.lifted && op.lane === li && (() => {
        const c = clipToDay(op.block, lane.day);
        return c ? <div className="cal-block is-ghost" style={draftStyle(c.top, c.bottom, BLOCK_MIN)} aria-hidden /> : null;
      })()}
      {preview && op?.block && (op.block.kind === "work" ? workEl({ ...op.block, start: op.preview.start, end: op.preview.end }, preview.top, preview.bottom, true) : blockEl({ ...op.block, start: op.preview.start, end: op.preview.end }, preview.top, preview.bottom, full, true))}
      {preview && op?.mode === "create" && (
        <div className="cal-block is-draft" style={draftStyle(preview.top, preview.bottom)}>
          <span className="cal-block-time">{segmentTime(op.preview, lane.day)}</span>
        </div>
      )}
      {draft && !op && (
        <div className="cal-block is-draft is-selected" style={draftStyle(draft.top, draft.bottom, BLOCK_MIN)}>
          <span className="cal-block-title">{tr("common.new")}</span>
          <span className="cal-block-time">{segmentTime({ start: props.draft!.start.getTime(), end: props.draft!.end.getTime() }, lane.day)}</span>
        </div>
      )}
    </>
  );
});

function Time({ range, children }: { range: { start: string; end: string }; children?: React.ReactNode }) {
  return (
    <span className="cal-block-time">
      <span>{range.start}</span>
      {range.end && <span className="cal-block-end">– {range.end}</span>}
      {children}
    </span>
  );
}

function BlockBody({ s, b, range, preview, avatars, inProject, sub }: { s: State; b: Block; range: { start: string; end: string }; preview: boolean; avatars?: Map<ID, Person>; inProject?: boolean; sub: boolean }) {
  const who = avatars && <Stack people={avatars} ids={b.userIds} s={s} />;
  if (b.kind === "event") {
    const ev = eventById(s, b.id);
    if (!ev) return null;
    const p = ev.projectId ? projectOf(s, ev.projectId) : undefined;
    return (
      <>
        <span className="cal-block-title" data-tip={ev.title}>
          {who}
          {p && !inProject && <ProjectIcon project={p} size={12} />}
          <span>{ev.title}</span>
          {!preview && <SyncMark collection="events" id={ev.id} />}
        </span>
        <Time range={range}>
          {ev.recurrence && <Repeat size={11} className="cal-block-meta" aria-label={tr("calendar.series")} />}
          {ev.online && <Video size={11} className="cal-block-meta" />}
          {ev.location && !preview && (
            <>
              <MapPin size={11} className="cal-block-meta" />
              <span className="cal-block-meta app-ellipsis">{ev.location}</span>
            </>
          )}
        </Time>
      </>
    );
  }
  const a = activityById(s, b.id);
  const p = a ? projectOf(s, a.projectId) : undefined;
  const t = a?.taskId ? taskById(s, a.taskId) : undefined;
  if (inProject)
    return (
      <>
        <span className="cal-block-title" data-tip-overflow>
          {who}
          <span>{t?.title ?? tr("common.projectGeneral")}</span>
        </span>
        <Time range={range} />
      </>
    );
  return (
    <>
      <span className="cal-block-title" data-tip={t ? `${p?.name} › ${t.title}` : p?.name}>
        {who}
        {p && <ProjectIcon project={p} size={12} />}
        <span>{p?.name ?? tr("common.project")}</span>
      </span>
      {t && sub && <span className="cal-block-sub app-ellipsis">{t.title}</span>}
      <Time range={range} />
    </>
  );
}
