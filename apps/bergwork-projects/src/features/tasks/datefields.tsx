// Datums- und Zeitfelder wie in Notion statt nativer <input type=date|time|datetime-local> („dd.mm.yyyy, --:--“):
// Knopf mit lesbarem Datum öffnet dieselbe Datumsauswahl wie „Fällig“; Uhrzeit als Eingabe mit Vorschlagsliste
// (Outlook/Google: 15-Minuten-Schritte, Tippen „930“ → 09:30). Mobil öffnet die Liste als Blatt.

import { useEffect, useRef, useState } from "react";
import { CalendarDays, Clock3, X } from "../../ui/icons";
import { dayKey, fmtDate, fromDayKey, fmtTime } from "../../domain/dates";
import { IconBtn, useMobile } from "../../ui/primitives";
import { DatePicker, usePopover } from "./pickers";
import { t as tr } from "../../i18n";
import { dateFormat } from "../../i18n/format";

const pad = (n: number) => String(n).padStart(2, "0");

/** „930“, „9:30“, „9.30“, „9“, „14 15“ → „09:30“; ungültig → null */
export function parseTime(text: string): string | null {
  let t = text.trim().toLowerCase().replace(/\s*uhr$/, "");
  if (!t) return null;
  // 12-Stunden-Uhr: „1:30 pm“, „1pm“, „12 am“
  const ampm = /^(.*?)\s*([ap])\.?\s*m?\.?$/.exec(t);
  if (ampm && /\d$/.test(ampm[1]!)) {
    const base = parseTime(ampm[1]!);
    if (!base) return null;
    const h = Number(base.slice(0, 2)) % 12 + (ampm[2] === "p" ? 12 : 0);
    if (Number(base.slice(0, 2)) > 12) return null;
    return `${pad(h)}${base.slice(2)}`;
  }
  t = t.replace(/\s+/g, "");
  const m = /^(\d{1,2})(?:[:.,\s]?(\d{2}))?$/.exec(t);
  if (!m) return null;
  let h = Number(m[1]);
  let min = m[2] ? Number(m[2]) : 0;
  // „930“ = 9:30 (dreistellig ohne Trenner)
  if (!m[2] && m[1]!.length === 2 && h > 24) return null;
  if (/^\d{3,4}$/.test(t)) {
    h = Number(t.slice(0, -2));
    min = Number(t.slice(-2));
  }
  if (h === 24 && min === 0) h = 0;
  if (h > 23 || min > 59) return null;
  return `${pad(h)}:${pad(min)}`;
}

/** Reihenfolge Tag/Monat im Zahlendatum der Nutzersprache (de, en-GB: Tag zuerst; en-US: Monat zuerst) */
function monthFirst(): boolean {
  const parts = dateFormat({ day: "numeric", month: "numeric" }).formatToParts(new Date(2026, 10, 12));
  return parts.findIndex((p) => p.type === "month") < parts.findIndex((p) => p.type === "day");
}

/** Eingabehilfe im Datumsfeld: „TT.MM.JJJJ“ bzw. „MM/DD/YYYY“ */
export function datePlaceholder(): string {
  const parts = dateFormat({ day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(new Date(2026, 10, 12));
  return parts.map((p) => (p.type === "day" ? tr("tasks.dayLetters") : p.type === "month" ? tr("tasks.monthLetters") : p.type === "year" ? tr("tasks.yearLetters") : p.value)).join("");
}

/** „12.11.“, „12.11.26“, „12.11.2026“, „11/12/2026“ (je nach Sprache), „2026-11-12“, „heute“/„today“, „morgen“/„tomorrow“ → Tagesschlüssel; ungültig → null */
export function parseDay(text: string, base = new Date()): string | null {
  const t = text.trim().toLowerCase();
  if (!t) return null;
  if (t === "heute" || t === "today" || t === tr("projects.today").toLowerCase()) return dayKey(base);
  if (t === "morgen" || t === "tomorrow" || t === tr("common.tomorrow").toLowerCase()) return dayKey(new Date(base.getFullYear(), base.getMonth(), base.getDate() + 1));
  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(t);
  if (m) return valid(Number(m[1]), Number(m[2]), Number(m[3]));
  const year = (y: string | undefined) => (y ? (y.length === 2 ? 2000 + Number(y) : Number(y)) : base.getFullYear());
  m = /^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/.exec(t);
  if (m) return monthFirst() ? valid(year(m[3]), Number(m[1]), Number(m[2])) : valid(year(m[3]), Number(m[2]), Number(m[1]));
  m = /^(\d{1,2})\.(\d{1,2})\.?(\d{2,4})?$/.exec(t);
  if (!m) return null;
  return valid(year(m[3]), Number(m[2]), Number(m[1]));
}
function valid(y: number, mo: number, d: number): string | null {
  const date = new Date(y, mo - 1, d);
  return date.getFullYear() === y && date.getMonth() === mo - 1 && date.getDate() === d ? dayKey(date) : null;
}

/** „Mi, 12. Nov.“ (Jahr nur, wenn es nicht das aktuelle ist) */
export const fmtDayField = (key: string) => fmtDate(fromDayKey(key), { weekday: true });

// ---------------------------------------------------------------- Datum

/** Datumsfeld: Knopf mit lesbarem Datum, Klick öffnet die Notion-Datumsauswahl (Schnellwahl, Monat, Eingabe). */
export function DateField(props: {
  value: string | undefined;
  onChange: (key: string | undefined) => void;
  label: string;
  placeholder?: string;
  /** „Entfernen“ in der Auswahl (sonst ist ein Datum Pflicht) */
  clearable?: boolean;
  disabled?: boolean;
  /** ruhig wie eine Notion-Eigenschaft (ohne Rahmen) */
  bare?: boolean;
  className?: string;
}) {
  const pop = usePopover();
  return (
    <>
      <button
        type="button"
        className={`app-select app-date-field${props.bare ? " is-bare" : " app-input"}${props.className ? ` ${props.className}` : ""}`}
        aria-label={props.label}
        aria-haspopup="dialog"
        aria-expanded={pop.isOpen}
        disabled={props.disabled}
        onClick={(e) => pop.open(e.currentTarget, "date", props.label)}
      >
        <CalendarDays size={14} className="app-date-icon" aria-hidden />
        <span className={`app-ellipsis${props.value ? "" : " app-muted"}`}>{props.value ? fmtDayField(props.value) : props.placeholder ?? tr("tasks.chooseDate")}</span>
      </button>
      {pop.render(() => (
        <DayPicker
          value={props.value}
          clearLabel={props.clearable ? tr("tasks.removeDate") : undefined}
          onPick={(v) => {
            props.onChange(v);
            pop.close();
          }}
        />
      ))}
    </>
  );
}

/** Datumsauswahl mit Eingabezeile oben („12.11.“, „morgen“) über der Auswahl wie „Fällig“ */
function DayPicker({ value, onPick, clearLabel }: { value?: string; onPick: (v: string | undefined) => void; clearLabel?: string }) {
  const [text, setText] = useState(value ? fmtInput(value) : "");
  const [bad, setBad] = useState(false);
  return (
    <div className="tk-pick">
      <label className={`tk-pick-search app-date-input${bad ? " is-invalid" : ""}`}>
        <CalendarDays size={14} />
        <input
          className="app-bare"
          aria-label={tr("tasks.enterADate")}
          placeholder={datePlaceholder()}
          value={text}
          onChange={(e) => (setText(e.target.value), setBad(false))}
          onKeyDown={(e) => {
            if (e.key !== "Enter") return;
            const key = parseDay(text);
            if (key) onPick(key);
            else setBad(true);
          }}
        />
      </label>
      <DatePicker value={value} onPick={(v) => (v || clearLabel ? onPick(v) : undefined)} clearLabel={clearLabel} />
    </div>
  );
}

const fmtInput = (key: string) => {
  const d = fromDayKey(key);
  return `${pad(d.getDate())}.${pad(d.getMonth() + 1)}.${d.getFullYear()}`;
};

// ---------------------------------------------------------------- Uhrzeit

const SLOTS = Array.from({ length: 96 }, (_, i) => `${pad(Math.floor(i / 4))}:${pad((i % 4) * 15)}`);

/** Zeitliste (15 Minuten), scrollt zur aktuellen bzw. nächsten Zeit */
function TimeList({ value, onPick, highlight }: { value: string; onPick: (v: string) => void; highlight?: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const near = nearestSlot(highlight || value || "09:00");
  useEffect(() => {
    ref.current?.querySelector<HTMLElement>(`[data-slot="${near}"]`)?.scrollIntoView({ block: "center" });
  }, [near]);
  return (
    <div ref={ref} className="tk-pick-list app-time-list" role="listbox" aria-label={tr("tasks.time")}>
      {SLOTS.map((t) => (
        <button
          key={t}
          type="button"
          role="option"
          aria-selected={t === value}
          data-slot={t}
          className={`tk-pick-row${t === value ? " is-on" : t === near && t !== value ? " is-near" : ""}`}
          onMouseDown={(e) => e.preventDefault()}
          onClick={() => onPick(t)}
        >
          <span className="tk-pick-text app-num">{showTime(t)}</span>
        </button>
      ))}
    </div>
  );
}

function nearestSlot(t: string) {
  const [h, m] = t.split(":").map(Number) as [number, number];
  const q = Math.round((h * 60 + m) / 15) % 96;
  return SLOTS[q]!;
}

/**
 * Uhrzeitfeld: tippen („930“ → 09:30) oder aus der Liste wählen; Enter/Verlassen übernimmt,
 * Ungültiges springt zurück. Mobil: Antippen öffnet die Liste als Blatt (mit Eingabe oben).
 */
export function TimeField(props: { value: string; onChange: (v: string) => void; label: string; disabled?: boolean; className?: string }) {
  const mobile = useMobile();
  const pop = usePopover();
  const [text, setText] = useState(showTime(props.value));
  useEffect(() => setText(showTime(props.value)), [props.value]);
  const commit = (raw = text) => {
    const t = parseTime(raw);
    if (t && t !== props.value) props.onChange(t);
    setText(showTime(t ?? props.value));
  };
  const pick = (t: string) => {
    setText(showTime(t));
    if (t !== props.value) props.onChange(t);
    pop.close();
  };
  if (mobile)
    return (
      <>
        <button
          type="button"
          className={`app-select app-input app-time-field${props.className ? ` ${props.className}` : ""}`}
          aria-label={props.label}
          aria-haspopup="dialog"
          disabled={props.disabled}
          onClick={(e) => pop.open(e.currentTarget, "time", props.label, 200)}
        >
          <span className="app-num">{showTime(props.value) || "--:--"}</span>
        </button>
        {pop.render(() => (
          <div className="tk-pick">
            <label className="tk-pick-search">
              <Clock3 size={14} />
              <input className="app-bare" inputMode="numeric" aria-label={tr("tasks.enter", { label: props.label })} placeholder={showTime("13:30").replace(/\d/g, "0")} defaultValue={props.value} onKeyDown={(e) => e.key === "Enter" && (commit(e.currentTarget.value), pop.close())} />
            </label>
            <TimeList value={props.value} onPick={pick} />
          </div>
        ))}
      </>
    );
  return (
    <>
      <input
        className={`app-input app-time-field app-num${props.className ? ` ${props.className}` : ""}`}
        aria-label={props.label}
        aria-haspopup="listbox"
        aria-expanded={pop.isOpen}
        placeholder={showTime("13:30").replace(/\d/g, "0")}
        value={text}
        disabled={props.disabled}
        onFocus={(e) => !pop.isOpen && pop.open(e.currentTarget, "time", props.label, 96)}
        onClick={(e) => !pop.isOpen && pop.open(e.currentTarget, "time", props.label, 96)}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => (commit(), pop.close())}
        onKeyDown={(e) => {
          if (e.key === "Enter") {
            commit();
            pop.close();
          } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
            e.preventDefault();
            const cur = SLOTS.indexOf(nearestSlot(parseTime(text) ?? props.value ?? "09:00"));
            setText(showTime(SLOTS[(cur + (e.key === "ArrowDown" ? 1 : 95)) % 96]!));
          }
        }}
      />
      {pop.render(() => <TimeList value={props.value} highlight={parseTime(text) ?? undefined} onPick={pick} />)}
    </>
  );
}

/** `HH:MM` in der Schreibweise der Nutzersprache (14:30 / 2:30 PM) */
export const showTime = (v: string | undefined) => (v ? fmtTime(new Date(2026, 0, 1, Number(v.slice(0, 2)), Number(v.slice(3, 5)))) : "");

// ---------------------------------------------------------------- Datum mit Uhrzeit

/** „Mi, 12. Nov. · 09:00“ */
export const fmtDateTimeField = (iso: string) => {
  const d = new Date(iso);
  return `${fmtDayField(dayKey(d))} · ${fmtTime(d)}`;
};

/**
 * Datum mit Uhrzeit (Erinnerung): Auswahl wie „Fällig“ plus Uhrzeit oben. Datum wählen behält die Uhrzeit,
 * die Auswahl bleibt offen, bis man daneben klickt oder Enter drückt.
 */
export function DateTimeField(props: { value: string | undefined; onChange: (iso: string | undefined) => void; label: string; placeholder?: string; bare?: boolean; defaultTime?: string }) {
  const pop = usePopover();
  const d = props.value ? new Date(props.value) : null;
  const day = d ? dayKey(d) : undefined;
  const time = d ? `${pad(d.getHours())}:${pad(d.getMinutes())}` : props.defaultTime ?? "09:00";
  const set = (k: string, t: string) => {
    const [h, m] = t.split(":").map(Number) as [number, number];
    const x = fromDayKey(k);
    x.setHours(h, m, 0, 0);
    props.onChange(x.toISOString());
  };
  return (
    <span className="app-datetime-field">
      <button
        type="button"
        className={`app-select app-date-field${props.bare ? " is-bare" : " app-input"}`}
        aria-label={props.label}
        aria-haspopup="dialog"
        aria-expanded={pop.isOpen}
        onClick={(e) => pop.open(e.currentTarget, "datetime", props.label, 280)}
      >
        <span className={`app-ellipsis${props.value ? "" : " app-muted"}`}>{props.value ? fmtDateTimeField(props.value) : props.placeholder ?? tr("common.empty")}</span>
      </button>
      {props.value && <IconBtn small label={tr("tasks.remove", { label: props.label })} icon={<X size={13} />} onClick={() => props.onChange(undefined)} />}
      {pop.render(() => (
        <div className="tk-pick">
          <div className="app-datetime-time">
            <Clock3 size={14} className="app-muted" />
            <span className="app-muted">{tr("tasks.time")}</span>
            <TimeField label={tr("tasks.time")} value={time} onChange={(t) => set(day ?? dayKey(new Date()), t)} />
          </div>
          <div className="tk-pick-sep" />
          <DatePicker value={day} onPick={(k) => (k ? set(k, time) : (props.onChange(undefined), pop.close()))} clearLabel={`${props.label} entfernen`} />
        </div>
      ))}
    </span>
  );
}
