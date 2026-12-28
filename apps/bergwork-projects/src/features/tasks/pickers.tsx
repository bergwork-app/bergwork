// Angedockte Popover für Inline-Bearbeitung: Personen, Datum, Farbe, Projekt. Bleiben offen, bis man
// außerhalb klickt oder Esc drückt (Mehrfachauswahl ohne Neuöffnen). Mobil als Blatt unten.

import type { PickExtra, PickSuggestion } from "../../store/projectPick";
import { nachladen } from "../../ui/nachladen";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, Search, X } from "../../ui/icons";
import type { ID, Person, Project, TaskColor } from "../../domain/types";
import { addDays, dayKey, fmtDate, fromDayKey, startOfDay, fmtDayMonth } from "../../domain/dates";
import { Avatar, ProjectIcon, TASK_COLORS, colorBg, useMobile } from "../../ui/primitives";
import { MiniMonth } from "../calendar/MiniMonth";
import "./tasks.css";
import { t as tr } from "../../i18n";
import { focusFirstIn, markExpanded, noteFocusReturn, triggerOf } from "../../ui/trigger";
import { portalFence } from "../../ui/portalFence";

// ---------------------------------------------------------------- Popover

function Popover({ anchor, onClose, children, label, width, keyboard }: { anchor: HTMLElement; onClose: () => void; children: ReactNode; label: string; width: number; keyboard?: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  // Auslöser zeigt aria-expanded; per Tastatur geöffnet steht der Fokus gleich im Popover (APG)
  useEffect(() => {
    if (keyboard) focusFirstIn(ref.current);
    const unmark = markExpanded(triggerOf(anchor).element, "dialog");
    return () => {
      unmark();
      noteFocusReturn(anchor);
    };
  }, [anchor, keyboard]);
  const mobile = useMobile();
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  useLayoutEffect(() => {
    if (mobile) return;
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const h = ref.current?.offsetHeight ?? 300;
      const left = Math.max(8, Math.min(r.left, innerWidth - width - 8));
      const below = r.bottom + 4;
      const top = below + h > innerHeight - 8 && r.top - h - 4 > 8 ? r.top - h - 4 : Math.max(8, Math.min(below, innerHeight - h - 8));
      setPos({ left, top });
    };
    place();
    const ro = new ResizeObserver(place);
    if (ref.current) ro.observe(ref.current);
    return () => ro.disconnect();
  }, [anchor, mobile, width]);
  useEffect(() => {
    const down = (e: PointerEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t) || (t as Element).closest?.(".ui-menu")) return;
      onClose();
    };
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.stopPropagation();
        onClose();
        anchor.focus?.();
      }
    };
    document.addEventListener("pointerdown", down, true);
    window.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("pointerdown", down, true);
      window.removeEventListener("keydown", key, true);
    };
  }, [anchor, onClose]);
  return createPortal(
    <>
      {mobile && <div className="tk-sheet-backdrop" />}
      <div
        ref={ref}
        role="dialog"
        aria-label={label}
        className={`ui-surface is-popover tk-popover${mobile ? " is-sheet" : ""}`}
        style={mobile ? undefined : { width, left: pos?.left ?? -9999, top: pos?.top ?? -9999 }}
        {...portalFence}
      >
        {children}
      </div>
    </>,
    document.body,
  );
}

/**
 * Deklarativ wie `ui/popover.tsx`: Öffnen merkt sich nur Anker und Schlüssel, der Inhalt entsteht im Rendern des Hosts.
 * Dadurch liest er immer den aktuellen Zustand (Haken der Mehrfachauswahl ziehen sofort nach).
 *
 * const pop = usePopover<"people" | "due">();
 * <button onClick={(e) => pop.open(e.currentTarget, "people", "Zuständig", 280)} />
 * {pop.render((key) => key === "people" ? <AssigneePicker … /> : <DatePicker … />)}
 */
export function usePopover<K = string>() {
  const [state, setState] = useState<{ anchor: HTMLElement; key: K; label: string; width: number; keyboard: boolean } | null>(null);
  const close = useCallback(() => setState(null), []);
  const open = useCallback((anchor: HTMLElement, key: K, label: string, width = 260) => {
    const { keyboard } = triggerOf(anchor);
    setState((cur) => (cur?.anchor === anchor ? null : { anchor, key, label, width, keyboard }));
  }, []);
  const render = (content: (key: K) => ReactNode) =>
    state ? (
      <Popover anchor={state.anchor} label={state.label} onClose={close} width={state.width} keyboard={state.keyboard}>
        {content(state.key)}
      </Popover>
    ) : null;
  return { open, close, render, isOpen: !!state, openKey: state?.key };
}

// ---------------------------------------------------------------- Personen

export function PeoplePicker({ people, selected, onToggle, me }: { people: Person[]; selected: ID[]; onToggle: (id: ID) => void; me: ID }) {
  const [q, setQ] = useState("");
  const list = people
    .filter((p) => !q || `${p.name} ${p.title} ${p.email}`.toLowerCase().includes(q.toLowerCase()))
    .sort((a, b) => (a.id === me ? -1 : b.id === me ? 1 : 0));
  return (
    <div className="tk-pick">
      <label className="tk-pick-search">
        <Search size={14} />
        <input
          autoFocus
          className="app-bare"
          placeholder={tr("tasks.searchPeople")}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && list[0]) onToggle(list[0].id);
          }}
        />
      </label>
      <div className="tk-pick-list">
        {list.map((p) => {
          const on = selected.includes(p.id);
          return (
            <button key={p.id} type="button" className={`tk-pick-row${on ? " is-on" : ""}`} onClick={() => onToggle(p.id)} aria-pressed={on}>
              <Avatar person={p} size={24} title={false} />
              <span className="tk-pick-text">
                <span className="app-ellipsis">{p.id === me ? tr("common.me", { name: p.name }) : p.name}</span>
                <span className="app-muted app-ellipsis">{p.title}</span>
              </span>
              {on && <Check size={15} />}
            </button>
          );
        })}
        {!list.length && <div className="tk-pick-empty">{tr("tasks.nobodyFound")}</div>}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Datum

export function DatePicker({ value, onPick, clearLabel = tr("tasks.removeDueDate") }: { value?: string; onPick: (key: string | undefined) => void; clearLabel?: string }) {
  const today = startOfDay(new Date());
  const sel = value ? fromDayKey(value) : null;
  const [month, setMonth] = useState(() => sel ?? today);
  const nextMonday = addDays(today, ((8 - today.getDay()) % 7) || 7);
  const quick: [string, Date][] = [
    [tr("common.today"), today],
    [tr("common.tomorrow"), addDays(today, 1)],
    [tr("tasks.nextMonday"), nextMonday],
    [tr("tasks.inAWeek"), addDays(today, 7)],
  ];
  return (
    <div className="tk-pick">
      <div className="tk-date-quick">
        {quick.map(([label, d]) => (
          <button key={label} type="button" className={`tk-pick-row${value === dayKey(d) ? " is-on" : ""}`} onClick={() => onPick(dayKey(d))}>
            <span className="tk-pick-text">{label}</span>
            <span className="app-muted">{fmtDayMonth(d, { weekday: true })}</span>
          </button>
        ))}
      </div>
      <div className="tk-pick-sep" />
      <MiniMonth month={month} onMonth={setMonth} selected={sel} onPick={(d) => onPick(dayKey(d))} />
      {value && clearLabel && (
        <>
          <div className="tk-pick-sep" />
          <button type="button" className="tk-pick-row" onClick={() => onPick(undefined)}>
            <X size={14} />
            <span className="tk-pick-text">{clearLabel}</span>
          </button>
        </>
      )}
    </div>
  );
}

// ---------------------------------------------------------------- Farbe

/** Farbfeld wie im Notion-Farbmenü (Fläche der Palettenfarbe) */
export function ColorSwatch({ color, size = 18 }: { color: TaskColor; size?: number }) {
  return <span className={`tk-swatch${color === "default" ? " is-default" : ""}`} style={{ width: size, height: size, background: color === "default" ? undefined : colorBg(color) }} aria-hidden />;
}

export function ColorPicker({ value, onPick }: { value: TaskColor; onPick: (c: TaskColor) => void }) {
  return (
    <div className="tk-pick tk-colors" role="radiogroup" aria-label={tr("common.color")} data-roving="focus">
      {TASK_COLORS.map((c) => (
        <button key={c.color} type="button" role="radio" aria-checked={value === c.color} className={`tk-pick-row${value === c.color ? " is-on" : ""}`} onClick={() => onPick(c.color)}>
          <ColorSwatch color={c.color} />
          <span className="tk-pick-text">{c.label}</span>
          {value === c.color && <Check size={15} />}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Projekt

/**
 * Projekt wählen im Popover: die gemeinsame Projektwahl (ui/projectPick.tsx) – Tippsuche, Vorschlag mit „Warum“,
 * „Zuletzt verwendet“, ↑/↓ und Enter. `clear` = „Kein Projekt“.
 */
/** Breite des Popovers mit der Projektwahl: Name und Nummer passen (260 schnitt „Teilung Uferbogen 12“ ab) */
export const PICK_WIDTH = 330;

// Projektwahl erst beim Öffnen (#264: Datum und Popover stehen in der Mail-Startansicht, die Projektwahl zieht Aufgaben,
// Voraussetzungen und Einrichtung mit)
const ProjectPickList = nachladen("projektwahl", () => import("../../ui/projectPick").then((m) => ({ default: m.ProjectPickList })));

export function ProjectPicker({ projects, value, onPick, suggestion, clear }: { projects: Project[]; value?: ID; onPick: (id: ID) => void; suggestion?: PickSuggestion | null; clear?: PickExtra }) {
  return (
    <ProjectPickList projects={projects} current={value} onPick={onPick} suggestion={suggestion} clear={clear} />
  );
}

// ---------------------------------------------------------------- Fälligkeit anzeigen

export function dueState(due: string | undefined, done: boolean): "none" | "overdue" | "today" | "soon" | "later" {
  if (!due) return "none";
  if (done) return "later";
  const today = dayKey(new Date());
  if (due < today) return "overdue";
  if (due === today) return "today";
  return due <= dayKey(addDays(new Date(), 2)) ? "soon" : "later";
}

export function fmtDue(due: string): string {
  const d = fromDayKey(due);
  const today = startOfDay(new Date());
  const diff = Math.round((d.getTime() - today.getTime()) / 86_400_000);
  if (diff === 0) return tr("common.today");
  if (diff === 1) return tr("common.tomorrow");
  if (diff === -1) return tr("common.yesterday");
  if (diff > 1 && diff < 7) return fmtDayMonth(d, { weekday: true });
  return fmtDate(d);
}
