// Minimonat (Outlook-Navigator): Monat blättern, Tag wählen, Woche hervorheben, Tage mit Einträgen markieren.

import { ChevronLeft, ChevronRight } from "../../ui/icons";
import { addDays, dayKey, fmtMonth, isoWeek, sameDay, startOfMonth, startOfWeek, weekdayLabels, fmtDateLong } from "../../domain/dates";
import { IconBtn } from "../../ui/primitives";
import "./minimonth.css";
import { t } from "../../i18n";


export function MiniMonth(props: {
  month: Date;
  onMonth: (d: Date) => void;
  selected?: Date | null;
  onPick: (d: Date) => void;
  /** hervorgehobener Bereich (z. B. angezeigte Woche) */
  range?: { from: Date; to: Date } | null;
  marks?: Set<string>;
  weeks?: boolean;
}) {
  const first = startOfWeek(startOfMonth(props.month));
  const today = new Date();
  const days = Array.from({ length: 42 }, (_, i) => addDays(first, i));
  const inRange = (d: Date) => props.range && d >= props.range.from && d < props.range.to;
  return (
    <div className={`mini-month${props.weeks ? " has-weeks" : ""}`}>
      <div className="mini-month-head">
        <span className="mini-month-title">{fmtMonth(props.month)}</span>
        <IconBtn small label={t("calendar.previousMonth")} icon={<ChevronLeft size={14} />} onClick={() => props.onMonth(new Date(props.month.getFullYear(), props.month.getMonth() - 1, 1))} />
        <IconBtn small label={t("calendar.nextMonth")} icon={<ChevronRight size={14} />} onClick={() => props.onMonth(new Date(props.month.getFullYear(), props.month.getMonth() + 1, 1))} />
      </div>
      <div className="mini-month-grid" role="grid" aria-label={fmtMonth(props.month)}>
        {props.weeks && <span className="mini-month-wd" />}
        {weekdayLabels().map((w) => (
          <span key={w} className="mini-month-wd">
            {w}
          </span>
        ))}
        {days.map((d, i) => (
          <MiniDay key={i} d={d} i={i} {...props} today={today} inRange={!!inRange(d)} />
        ))}
      </div>
    </div>
  );
}

function MiniDay({ d, i, today, inRange, ...props }: { d: Date; i: number; today: Date; inRange: boolean; month: Date; selected?: Date | null; onPick: (d: Date) => void; marks?: Set<string>; weeks?: boolean }) {
  const cls = [
    "mini-day",
    d.getMonth() !== props.month.getMonth() && "is-out",
    sameDay(d, today) && "is-today",
    props.selected && sameDay(d, props.selected) && "is-selected",
    inRange && "is-range",
    props.marks?.has(dayKey(d)) && "is-marked",
  ]
    .filter(Boolean)
    .join(" ");
  return (
    <>
      {props.weeks && i % 7 === 0 && <span className="mini-month-kw">{isoWeek(d)}</span>}
      <button type="button" className={cls} onClick={() => props.onPick(d)} aria-label={fmtDateLong(d, { weekday: true, year: false })}>
        {d.getDate()}
      </button>
    </>
  );
}
