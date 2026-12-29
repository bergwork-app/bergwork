// Kleine gemeinsame Bausteine auf Basis der Builder-Library (@bergwork/schliff/library) und lucide-Icons.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Anchor, BookOpen, Box, Briefcase, Building2, CalendarDays, Camera, Car, Check, Church, Coffee, Compass, Construction, Database, Factory, FileText, Flag, FlaskConical, Folder, FolderKanban,
  Gem, Globe, GraduationCap, Hammer, Heart, Home, Hospital, Hotel, House, Landmark, Layers, Leaf, Lightbulb, Map as MapIcon, MapPin, Megaphone, Mountain, Package, Palette, PenTool, Plane,
  Rocket, Route, Ruler, Scale, School, Shield, Ship, Split, Sprout, Star, Stethoscope, Store, Sun, Target, Tractor, Trees, Trophy, Truck, Users, Warehouse, Waves, Wrench, X, Zap,
  type LucideIcon,
} from "./icons";
import type { Person, Project, TaskColor } from "../domain/types";
import { progressColor } from "../domain/selectors";
import { revealInStrip, useScrollEdges } from "./scrollEdges";
import "./ui.css";
import { t } from "../i18n";
import { focusToRestore } from "./trigger";
import { fmtBytes } from "../i18n/format";
import { overlayOpen } from "./keys";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { PHONE_MEDIA, RAIL_MEDIA } from "@bergwork/schliff/breakpoints";
import { getActivities, onActivities, retryActivity } from "../platform/activity";
import { useLaden } from "../store/laden";
import { useAblage, useLesefehler } from "../store/lesestand";
import { Loading } from "./Loading";
import type { rovingHandlers } from "./roving";
import { portalFence } from "./portalFence";
import { Emoji, projectEmoji } from "./emoji";

// Tab-Falle der Fenster (ui/focusTrap.ts): gleich nach dem Start nachgeladen (unten), spätestens beim Öffnen eines Fensters
let focusTrap: typeof import("./focusTrap") | null = null;
const loadFocusTrap = () => import("./focusTrap").then((m) => (focusTrap = m));

// Pfeiltasten in Options-, Reiter- und Symbolgruppen (ui/roving.ts): Zuhörer hier beim Laden anmelden (Capture, vor den
// Kürzeln der Ansichten), die Behandlung selbst lädt gleich danach nach (nicht im Startpfad)
if (typeof window !== "undefined") {
  let roving: typeof rovingHandlers | null = null;
  window.addEventListener("keydown", (e) => roving?.keydown(e), true);
  window.addEventListener("pointerdown", () => roving?.pointerdown(), true);
  document.addEventListener("focusin", (e) => roving?.focusin(e), true);
  // gleich anstoßen, ohne den Start aufzuhalten: bis die erste Ansicht steht, ist beides da (Pfeile bzw. Tab direkt
  // nach dem Start)
  setTimeout(() => {
    void import("./roving").then((m) => (roving = m.rovingHandlers));
    void loadFocusTrap();
  }, 0);
}

// ---------------------------------------------------------------- Icons

/** Projekt-/Vorlagensymbole (branchenneutral, Notion-Symbolwahl). Schlüssel = lucide-Name, Wert = Symbol + Suchbegriff. */
const ICONS: Record<string, { icon: LucideIcon; label: string }> = {
  "folder-kanban": { icon: FolderKanban, get label() { return t("common.project"); } },
  folder: { icon: Folder, get label() { return t("common.folder"); } },
  briefcase: { icon: Briefcase, get label() { return t("ui.order"); } },
  "file-text": { icon: FileText, get label() { return t("common.document"); } },
  house: { icon: House, get label() { return t("ui.house"); } },
  home: { icon: Home, get label() { return t("ui.living"); } },
  "building-2": { icon: Building2, get label() { return t("ui.building"); } },
  hotel: { icon: Hotel, get label() { return t("ui.hotel"); } },
  school: { icon: School, get label() { return t("ui.school"); } },
  hospital: { icon: Hospital, get label() { return t("ui.clinic"); } },
  store: { icon: Store, get label() { return t("ui.shop"); } },
  church: { icon: Church, get label() { return t("ui.church"); } },
  landmark: { icon: Landmark, get label() { return t("common.institution"); } },
  factory: { icon: Factory, get label() { return t("ui.factory"); } },
  warehouse: { icon: Warehouse, get label() { return t("ui.warehouse"); } },
  construction: { icon: Construction, get label() { return t("ui.constructionSite"); } },
  hammer: { icon: Hammer, get label() { return t("ui.trades"); } },
  wrench: { icon: Wrench, get label() { return t("ui.service"); } },
  ruler: { icon: Ruler, get label() { return t("ui.measure"); } },
  compass: { icon: Compass, get label() { return t("ui.compass"); } },
  "pen-tool": { icon: PenTool, get label() { return t("common.draft"); } },
  palette: { icon: Palette, get label() { return t("ui.design"); } },
  camera: { icon: Camera, get label() { return t("common.photo"); } },
  megaphone: { icon: Megaphone, get label() { return t("ui.marketing"); } },
  lightbulb: { icon: Lightbulb, get label() { return t("ui.idea"); } },
  rocket: { icon: Rocket, get label() { return t("ui.start"); } },
  target: { icon: Target, get label() { return t("common.destination"); } },
  trophy: { icon: Trophy, get label() { return t("ui.competition"); } },
  star: { icon: Star, get label() { return t("ui.star"); } },
  heart: { icon: Heart, get label() { return t("ui.heart"); } },
  gem: { icon: Gem, get label() { return t("ui.premium"); } },
  users: { icon: Users, get label() { return t("common.team"); } },
  "calendar-days": { icon: CalendarDays, get label() { return t("common.event"); } },
  "book-open": { icon: BookOpen, get label() { return t("ui.book"); } },
  scale: { icon: Scale, get label() { return t("ui.law"); } },
  shield: { icon: Shield, get label() { return t("ui.security"); } },
  stethoscope: { icon: Stethoscope, get label() { return t("ui.medicine"); } },
  "flask-conical": { icon: FlaskConical, get label() { return t("ui.lab"); } },
  database: { icon: Database, get label() { return t("ui.data"); } },
  layers: { icon: Layers, get label() { return t("ui.layers"); } },
  box: { icon: Box, get label() { return t("ui.box"); } },
  package: { icon: Package, get label() { return t("ui.package"); } },
  truck: { icon: Truck, get label() { return t("ui.logistics"); } },
  car: { icon: Car, get label() { return t("ui.car"); } },
  plane: { icon: Plane, get label() { return t("ui.travel"); } },
  ship: { icon: Ship, get label() { return t("ui.ship"); } },
  anchor: { icon: Anchor, get label() { return t("ui.harbor"); } },
  coffee: { icon: Coffee, get label() { return t("ui.caf"); } },
  globe: { icon: Globe, get label() { return t("ui.world"); } },
  map: { icon: MapIcon, get label() { return t("ui.map"); } },
  "map-pin": { icon: MapPin, get label() { return t("common.location"); } },
  route: { icon: Route, get label() { return t("ui.route"); } },
  split: { icon: Split, get label() { return t("ui.subdivision"); } },
  flag: { icon: Flag, get label() { return t("ui.marker"); } },
  mountain: { icon: Mountain, get label() { return t("ui.mountain"); } },
  trees: { icon: Trees, get label() { return t("ui.forest"); } },
  leaf: { icon: Leaf, get label() { return t("ui.nature"); } },
  sprout: { icon: Sprout, get label() { return t("ui.garden"); } },
  tractor: { icon: Tractor, get label() { return t("ui.agriculture"); } },
  waves: { icon: Waves, get label() { return t("ui.water"); } },
  sun: { icon: Sun, get label() { return t("ui.sun"); } },
  zap: { icon: Zap, get label() { return t("ui.energy"); } },
};

/** Projekt-/Vorlagen-Icon per Name; `color` färbt es wie ein Notion-Seitensymbol. */
export function NamedIcon({ name, size = 16, strokeWidth = 1.75, color }: { name: string; size?: number; strokeWidth?: number; color?: TaskColor }) {
  const Cmp = ICONS[name]?.icon ?? FolderKanban;
  return <Cmp size={size} strokeWidth={strokeWidth} aria-hidden style={color ? { color: color === "default" ? "var(--ui-fg-secondary)" : colorVar(color) } : undefined} />;
}

export const PROJECT_ICONS = Object.keys(ICONS);
export const iconLabel = (name: string) => ICONS[name]?.label ?? name;

const AUTO_COLORS: TaskColor[] = ["blue", "green", "orange", "purple", "pink", "red", "yellow", "brown"];
function hashOf(text: string) {
  let h = 0;
  for (let i = 0; i < text.length; i += 1) h = (h * 31 + text.charCodeAt(i)) | 0;
  return Math.abs(h);
}

/** Farbe eines Projektsymbols: gewählt oder fest aus der ID abgeleitet (jedes Projekt hat so von Anfang an eine Farbe). */
export function projectColor(p: Pick<Project, "id" | "iconColor">): TaskColor {
  return p.iconColor ?? AUTO_COLORS[hashOf(p.id) % AUTO_COLORS.length]!;
}

const PERSON_COLORS: TaskColor[] = ["blue", "orange", "green", "purple", "pink", "yellow", "red", "brown"];
/** Feste Farbe einer Person: mit Personenliste eindeutig nach Position (Kalender mehrerer Personen), sonst aus dem Namen. */
export function personColor(p: { id?: string; name: string }, people?: readonly { id: string }[]): TaskColor {
  const i = p.id && people ? people.findIndex((x) => x.id === p.id) : -1;
  return i >= 0 ? PERSON_COLORS[i % PERSON_COLORS.length]! : AUTO_COLORS[hashOf(p.name) % AUTO_COLORS.length]!;
}

/** Emoji eines Projekts (Seitenleiste, Suche, Menüs, Zeitleiste): selbst gewählt oder das seiner Art (Studie 8). */
export function ProjectIcon({ project, size = 16 }: { project: Pick<Project, "id" | "icon" | "iconColor" | "emoji">; size?: number }) {
  return <Emoji name={projectEmoji(project)} size={size} />;
}

/** Projekt als farbiger Notion-Tag (Listenzeilen, Lesebereich, Kontakte); mit `onClick` ein Knopf. */
export function ProjectTag({ project, label, tip, onClick }: { project: Pick<Project, "id" | "icon" | "iconColor" | "emoji" | "name">; label?: ReactNode; tip?: string; onClick?: (e: ReactMouseEvent<HTMLButtonElement>) => void }) {
  const cls = tagClass(projectColor(project), "app-project-tag");
  const inner = (
    <>
      <Emoji name={projectEmoji(project)} size={14} />
      <span className="app-ellipsis">{label ?? project.name}</span>
    </>
  );
  return onClick ? (
    <button type="button" className={cls} data-tip={tip} onClick={onClick}>
      {inner}
    </button>
  ) : (
    <span className={cls} data-tip={tip}>
      {inner}
    </span>
  );
}

// ---------------------------------------------------------------- Buttons

export function IconBtn(props: {
  label: string;
  icon: ReactNode;
  onClick?: (e: ReactMouseEvent<HTMLButtonElement>) => void;
  on?: boolean;
  small?: boolean;
  disabled?: boolean;
  className?: string;
  shortcut?: string;
  style?: CSSProperties;
  expanded?: boolean;
  /** Was `expanded` aufklappt: Menü (Standard), Popover-Fenster, oder nichts Schwebendes (Aufklapper im Inhalt) */
  popup?: "menu" | "dialog" | false;
}) {
  return (
    <button
      type="button"
      className={`app-icon-btn${props.small ? " is-small" : ""}${props.on ? " is-on" : ""}${props.className ? ` ${props.className}` : ""}`}
      aria-label={props.label}
      aria-pressed={props.on}
      aria-expanded={props.expanded}
      aria-haspopup={props.expanded !== undefined && props.popup !== false ? (props.popup ?? "menu") : undefined}
      data-tip={props.shortcut ? `${props.label}  ${props.shortcut}` : props.label}
      disabled={props.disabled}
      style={props.style}
      onClick={props.onClick}
    >
      {props.icon}
    </button>
  );
}

export function Btn(props: {
  children: ReactNode;
  /** Liefert der Klick ein Versprechen (Speichern, Anlegen, Senden), sperrt der Knopf sich bis zum Ende selbst und zeigt,
   * dass er arbeitet – ein zweiter Klick legt nichts doppelt an. */
  onClick?: (e: ReactMouseEvent<HTMLButtonElement>) => unknown;
  variant?: "primary" | "ghost" | "danger" | "default";
  icon?: ReactNode;
  disabled?: boolean;
  type?: "button" | "submit";
  tip?: string;
  className?: string;
}) {
  const busy = useBusy();
  const v = props.variant && props.variant !== "default" ? ` is-${props.variant}` : "";
  return (
    <button
      type={props.type ?? "button"}
      className={`app-btn${v}${busy.on ? " is-busy" : ""}${props.className ? ` ${props.className}` : ""}`}
      disabled={props.disabled}
      aria-busy={busy.on || undefined}
      data-tip={props.tip}
      onClick={props.onClick && ((e) => busy.run(() => props.onClick!(e), e))}
    >
      {busy.on ? <span className="app-btn-spin" aria-hidden /> : props.icon}
      {props.children}
    </button>
  );
}

/** Sperre für Aktionen, die etwas dauern: zweiter Aufruf während der Arbeit wird verworfen */
export function useBusy() {
  const [on, setOn] = useState(false);
  const running = useRef(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => void (alive.current = false);
  }, []);
  const run = useCallback((fn: () => unknown, e?: { preventDefault: () => void }) => {
    if (running.current) {
      e?.preventDefault();
      return;
    }
    const result = fn();
    if (result && typeof (result as Promise<unknown>).then === "function") {
      running.current = true;
      setOn(true);
      const done = () => {
        running.current = false;
        if (alive.current) setOn(false);
      };
      // Fehler laufen weiter ins Protokoll (unhandledrejection), wie ohne Sperre
      void (result as Promise<unknown>).then(done, (error: unknown) => {
        done();
        throw error;
      });
    }
  }, []);
  return { on, run };
}

export function Checkbox({ checked, onChange, label, round, disabled, tip }: { checked: boolean; onChange: (v: boolean) => void; label: string; round?: boolean; disabled?: boolean; /** Hinweis beim Überfahren (sonst die Beschriftung) */ tip?: string }) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      data-tip={tip ?? label}
      className={`app-check${checked ? " is-on" : ""}${round ? " is-round" : ""}`}
      onClick={(e) => {
        e.stopPropagation();
        onChange(!checked);
      }}
    >
      {checked && <Check size={12} strokeWidth={3} />}
    </button>
  );
}

// ---------------------------------------------------------------- Personen

export function Avatar({ person, size = 22, title, color: fixed }: { person?: Pick<Person, "name" | "initials"> | { name: string; initials?: string }; size?: number; title?: boolean; color?: TaskColor }) {
  const name = person?.name ?? "?";
  const ini = (person && "initials" in person && person.initials) || name.split(/\s+/).map((p) => p[0]).slice(0, 2).join("").toUpperCase();
  const color = fixed ?? AUTO_COLORS[hashOf(name) % AUTO_COLORS.length]!;
  return (
    <span className={`app-avatar is-${color}`} style={{ width: size, height: size, fontSize: Math.round(size * 0.5) }} data-tip={title === false ? undefined : name} aria-label={name}>
      {ini}
    </span>
  );
}

export function AvatarStack({ people, size = 20, max = 3 }: { people: Person[]; size?: number; max?: number }) {
  const shown = people.slice(0, max);
  return (
    <span className="app-avatar-stack" data-tip={people.map((p) => p.name).join(", ")}>
      {shown.map((p) => (
        <Avatar key={p.id} person={p} size={size} title={false} />
      ))}
      {people.length > max && <span className="app-avatar is-more" style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}>+{people.length - max}</span>}
    </span>
  );
}

// ---------------------------------------------------------------- Fortschritt

/** `color`: Datenfarbe des Besitzers (z. B. Projektfarbe) als `--pc`; ruhige Looks färben den Balken damit statt
 * nach Prozent. */
export function ProgressBar({ percent, height = 4, color }: { percent: number | null; height?: number; color?: TaskColor }) {
  return (
    <span className="app-progress" style={{ height }} role="progressbar" aria-valuenow={percent ?? 0} aria-valuemin={0} aria-valuemax={100}>
      <span style={{ width: `${percent ?? 0}%`, background: progressColor(percent), ...(color ? { ["--pc" as string]: `var(--tc-${color})` } : null) }} />
    </span>
  );
}

// ---------------------------------------------------------------- Farben

export const TASK_COLORS: { color: TaskColor; label: string }[] = [
  { color: "default", get label() { return t("ui.default"); } },
  { color: "grey", get label() { return t("ui.gray"); } },
  { color: "brown", get label() { return t("ui.brown"); } },
  { color: "orange", get label() { return t("ui.orange"); } },
  { color: "yellow", get label() { return t("ui.yellow"); } },
  { color: "green", get label() { return t("ui.green"); } },
  { color: "blue", get label() { return t("ui.blue"); } },
  { color: "purple", get label() { return t("ui.purple"); } },
  { color: "pink", get label() { return t("ui.pink"); } },
  { color: "red", get label() { return t("ui.red"); } },
];

export const colorVar = (c: TaskColor) => `var(--tc-${c})`;
/** Tag-Hintergrund / ruhige Fläche einer Palettenfarbe */
export const colorBg = (c: TaskColor) => `var(--tc-${c}-bg)`;
export const colorSoft = (c: TaskColor) => `var(--tc-${c}-soft)`;
/** Klassen eines farbigen Notion-Tags: <span className={tagClass("green")}>Erledigt</span> */
export const tagClass = (c: TaskColor = "default", extra?: string) => `app-tag${c === "default" ? "" : ` is-${c}`}${extra ? ` ${extra}` : ""}`;

/** Farbiger Notion-Tag (Status, Bucket, Kategorie) */
export function Tag({ color = "default", dot, children, tip }: { color?: TaskColor; dot?: boolean; children: ReactNode; tip?: string }) {
  return (
    <span className={tagClass(color, dot ? "has-dot" : undefined)} data-tip={tip}>
      {children}
    </span>
  );
}

export function ColorDot({ color, size = 10 }: { color: TaskColor; size?: number }) {
  return <span className="app-color-dot" style={{ width: size, height: size, background: color === "default" ? "transparent" : colorVar(color), borderColor: color === "default" ? "var(--ui-fg-tertiary)" : "transparent" }} />;
}

// ---------------------------------------------------------------- Inline-Bearbeitung

/** Text, der sich per Klick bearbeiten lässt (Notion). Enter speichert, Esc verwirft. */
// Mehrzeilige Felder an ihren Inhalt anpassen: alle Felder eines Renderdurchgangs gemeinsam (erst alle Höhen
// zurücksetzen, dann einmal messen, dann setzen) – sonst erzwingt jedes Feld ein eigenes Layout (Board mit vielen Karten)
const sizing = new Set<HTMLTextAreaElement>();
function autoSize(el: HTMLTextAreaElement) {
  if (!sizing.size)
    queueMicrotask(() => {
      const els = [...sizing].filter((e) => e.isConnected);
      sizing.clear();
      for (const e of els) e.style.height = "auto";
      const heights = els.map((e) => e.scrollHeight);
      els.forEach((e, i) => (e.style.height = `${heights[i]}px`));
    });
  sizing.add(el);
}

export function InlineText(props: {
  value: string;
  /** Der Abgleich hat dasselbe Feld während der Eingabe geändert. */
  onConflict?: (draft: string) => void;
  onChange: (v: string) => void;
  placeholder?: string;
  className?: string;
  multiline?: boolean;
  ariaLabel: string;
  autoFocus?: boolean;
  /** nach jedem Verlassen (auch ohne Änderung) */
  onDone?: () => void;
  /**
   * Anzeige außerhalb der Bearbeitung (z. B. anklickbare Links, features/locate/LocLinks.tsx); null = normales Feld.
   * Klick auf den Text (nicht auf einen Link) oder Tab-Fokus schaltet ins Feld.
   */
  renderText?: (value: string) => ReactNode | null;
  /**
   * Titel einer Zeile/Karte, die beim Klick öffnet (Aufgaben, #298): Klick geht an die Zeile, bearbeitet wird erst mit
   * F2, „Umbenennen“ oder Tab (Planner, To Do, Explorer)
   */
  renameOnly?: boolean;
}) {
  const [draft, setDraft] = useState(props.value);
  const base = useRef(props.value);
  /** Anzeige → Feld: nach dem Umschalten fokussieren */
  const [toField, setToField] = useState(false);
  /** Entwurf nur beim Tippen; danach steht da, was gespeichert ist – auch wenn der Aufrufer die Eingabe ablehnt (leerer
   * Name). Eine Änderung, die erst später ankommt (zweites Fenster, `toLeader`), darf kurz brauchen. */
  const [editing, setEditing] = useState(false);
  const settle = useRef<ReturnType<typeof setTimeout>>();
  useEffect(() => () => clearTimeout(settle.current), []);
  const ref = useRef<HTMLTextAreaElement & HTMLInputElement>(null);
  /** Anzeige per Maus fokussiert: nicht gleich ins Feld (sonst lässt sich nichts markieren) */
  const pointerFocus = useRef(false);
  /** Esc: Entwurf verwerfen – das folgende Verlassen speichert nicht (setDraft wirkt erst beim nächsten Zeichnen) */
  const cancelled = useRef(false);
  useEffect(() => {
    if (document.activeElement === ref.current && draft !== base.current) return;
    base.current = props.value;
    setDraft(props.value);
    if (document.activeElement !== ref.current) {
      clearTimeout(settle.current);
      setEditing(false);
    }
  }, [props.value]);
  useEffect(() => {
    if (props.autoFocus) ref.current?.focus();
  }, [props.autoFocus]);
  useEffect(() => {
    if (!toField) return;
    ref.current?.focus();
    setToField(false);
  }, [toField]);
  useEffect(() => {
    const el = ref.current;
    if (el && props.multiline) autoSize(el);
  }, [draft, props.multiline]);
  const commit = () => {
    const changed = !cancelled.current && draft !== base.current && draft !== props.value;
    const conflict = props.value !== base.current ? props.onConflict : undefined;
    if (changed) (conflict ?? props.onChange)(draft);
    cancelled.current = false;
    clearTimeout(settle.current);
    if (changed && !conflict) settle.current = setTimeout(() => setEditing(false), 800);
    else setEditing(false);
    props.onDone?.();
  };
  const common = {
    ref,
    value: editing ? draft : props.value,
    "aria-label": props.ariaLabel,
    placeholder: props.placeholder,
    className: `app-bare app-inline-text${props.renameOnly ? " is-rename-only" : ""}${props.className ? ` ${props.className}` : ""}`,
    onChange: (e: { target: { value: string } }) => setDraft(e.target.value),
    onFocus: () => {
      clearTimeout(settle.current);
      base.current = props.value;
      setDraft(props.value);
      setEditing(true);
    },
    onBlur: commit,
    onKeyDown: (e: React.KeyboardEvent) => {
      if (e.key === "Escape") {
        // verwirft die Eingabe; das umgebende Fenster schließt Esc trotzdem (Abnahme 0.1.15)
        cancelled.current = true;
        setDraft(props.value);
        (e.target as HTMLElement).blur();
      }
      if (e.key === "Enter" && (!props.multiline || e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        (e.target as HTMLElement).blur();
      }
    },
    onClick: (e: React.MouseEvent) => e.stopPropagation(),
  };
  const shown = !editing && !toField && props.renderText ? props.renderText(props.value) : null;
  if (shown)
    return (
      <div
        className={`${common.className} is-display`}
        role="textbox"
        aria-multiline={props.multiline}
        aria-label={props.ariaLabel}
        tabIndex={0}
        // Maus: erst der Klick entscheidet (Ziehen markiert Text zum Kopieren, #297); Tab: gleich ins Feld
        onPointerDown={() => (pointerFocus.current = true)}
        onFocus={(e) => {
          if (pointerFocus.current) return;
          if (e.target === e.currentTarget) setToField(true);
        }}
        onBlur={() => (pointerFocus.current = false)}
        onClick={(e) => {
          e.stopPropagation();
          pointerFocus.current = false;
          // eben Text markiert (zum Kopieren, #297/#286): stehen lassen, nicht ins Feld wechseln
          const sel = getSelection();
          if (sel && !sel.isCollapsed && sel.toString().trim() && e.currentTarget.contains(sel.anchorNode)) return;
          if (!(e.target as HTMLElement).closest("a, button")) setToField(true);
        }}
      >
        {shown}
      </div>
    );
  return props.multiline ? <textarea rows={1} {...common} /> : <input {...common} />;
}

// ---------------------------------------------------------------- Leere Zustände

// Nur für leere Listen. Bereits gelesene Einträge bleiben während weiterer Abrufe benutzbar.
type Lesebereich = "projectsDrive" | "files" | "planner" | "contacts" | "sharedContacts" | "calendar" | "chats" | "channels" | "time" | "mail" | "sharedMailbox";

export function Lesestand({ bereich, ablage, fehler, liest, ohneAktion, mitte, children }: {
  bereich?: Lesebereich;
  ablage?: string;
  fehler?: { grund: string; erneut: () => void };
  liest?: boolean;
  /** Vorschau innerhalb einer Schaltfläche. Die Aktion steht in der geöffneten Liste. */
  ohneAktion?: boolean;
  /** In der Mitte der Fläche wie ein leerer Zustand (`Empty`), statt in der Zeile */
  mitte?: boolean;
  children: ReactNode;
}) {
  const laden = useLaden();
  const problem = useLesefehler(ablage ? "files" : bereich);
  const stand = useAblage(ablage);
  // Nicht bei jedem Fortschritt anderer Arbeiten neu zeichnen (u. a. Kalender, ein Eintrag pro Tag).
  const job = useSyncExternalStore(onActivities, () => {
    const all = getActivities();
    const projekt = bereich === "projectsDrive" && all.find((a) => a.kind === "projects" && a.state === "running");
    if (projekt || stand === "pending") return projekt || all.find((a) => a.key === "nachlese" && a.state === "running");
    // Nach dem ersten Abgleich steht „leer“ fest: ein späterer im Hintergrund macht daraus kein „Wird geladen“
    return all.find((a) => a.key === "sync" && a.state === "running" && (laden || a.waiting));
  }, () => undefined);
  const fehlerHier = fehler ?? problem ?? (typeof stand === "object" ? stand : undefined);
  const platz = (inhalt: ReactNode) => (mitte ? <div className="app-empty">{inhalt}</div> : <>{inhalt}</>);
  const meldung = (grund: string, erneut?: () => void) => platz(
    <span role="status">
      {grund}
      {!ohneAktion && erneut && <Btn variant="ghost" onClick={erneut}>{t("activity.retry")}</Btn>}
    </span>,
  );
  if (job?.waiting) return meldung(job.waiting, job.canRetry ? () => retryActivity(job.id) : undefined);
  if (laden || job || ((liest || stand === "pending") && !fehlerHier)) {
    const text = job?.total && job.done !== undefined && (job.kind === "projects" || job.key === "nachlese")
      ? t(job.kind === "projects" ? "loading.projects" : "loading.roots", { done: job.done, total: job.total })
      : t(job?.kind === "projects" ? "activity.reading" : "common.loading");
    return platz(<span role="status" aria-busy="true"><Loading inline /> {text}</span>);
  }
  if (fehlerHier) return meldung(fehlerHier.grund, fehlerHier.erneut);
  return <>{children}</>;
}

/**
 * Leerer Zustand. `laden`: steht für „keine Daten“ – solange die Bereiche ihren Stand lesen (store/laden.ts: erster
 * Abgleich, Neuladen), Ladestand statt „Keine …“ (#291: erst leer melden, wenn feststeht, dass es leer ist)
 */
export function Empty({ icon, children, action, laden }: { icon?: ReactNode; children: ReactNode; action?: ReactNode; laden?: boolean | Lesebereich }) {
  const inhalt = (
    <div className="app-empty">
      {icon && <span className="app-empty-icon">{icon}</span>}
      <span>{children}</span>
      {action}
    </div>
  );
  return laden ? <Lesestand mitte bereich={typeof laden === "string" ? laden : undefined}>{inhalt}</Lesestand> : inhalt;
}

// ---------------------------------------------------------------- Dialog

/** Offene Dialoge, oberster zuletzt: Esc und Tab gehören nur dem obersten (Rückfrage über Einstellungen) */
// ---------------------------------------------------------------- Kopf von Fenstern, Popups und Seitenflächen

/** Fensterknopf im Kopf (Vergrößern bzw. Schließen): nur Daten, gezeichnet und angeordnet von `PopupHead` */
export interface HeadButton {
  onClick: () => void;
  label?: string;
  icon?: ReactNode;
  shortcut?: string;
  on?: boolean;
  small?: boolean;
  className?: string;
}

/**
 * Der eine Kopf aller Fenster, Popups, Blätter, Seitenflächen und Vorschauen (Rückmeldung 24.11.2026: Schließen und
 * Vergrößern gehören nach rechts). Feste Reihenfolge wie bei Windows: links Zurück, dann Titel; rechts Blättern,
 * Aktionen der Sache („⋯“ zuletzt), Vergrößern (⤢ / Vollansicht / In eigenem Fenster), ganz rechts Schließen (×).
 * Knöpfe für Schließen und Vergrößern gibt es nur hier (Prüfregel 9, scripts/ui-regeln.test.mjs); das Aussehen bleibt
 * beim Bauteil (`className`: app-dialog-head, app-peek-head, app-pane-head, app-toolbar …).
 */
export function PopupHead(props: {
  className: string;
  as?: "header" | "div";
  /** ganz links: Zurück (`<DetailBack>`; am Handy die Kopfleiste der Hülle) */
  back?: ReactNode;
  /** links: Symbol, Titel, Art – wo der Titel groß im Inhalt steht, die vorderen Werkzeuge (Antworten …) */
  title?: ReactNode;
  /** rechts: Blättern in der Liste dahinter (‹ ›, „2 / 5“) */
  nav?: ReactNode;
  /** rechts: Aktionen der Sache, „⋯“ als letzte */
  actions?: ReactNode;
  /** direkt links neben Schließen: Vergrößern, Vollansicht, In eigenem Fenster */
  expand?: HeadButton;
  /** ganz rechts: Schließen (Standard: „Schließen“, ×) */
  close?: HeadButton;
}) {
  const Tag = props.as ?? "div";
  const { expand, close } = props;
  return (
    <Tag className={props.className} data-popup-head="">
      {props.back}
      {props.title}
      <span className="app-head-end">
        {props.nav}
        {props.actions}
        {expand && <IconBtn className={`app-head-expand${expand.className ? ` ${expand.className}` : ""}`} small={expand.small} label={expand.label ?? t("ui.fullScreen")} shortcut={expand.shortcut} on={expand.on} icon={expand.icon} onClick={expand.onClick} />}
        {close && <IconBtn className={`app-head-close${close.className ? ` ${close.className}` : ""}`} small={close.small} label={close.label ?? t("common.close")} shortcut={close.shortcut} icon={close.icon ?? <X size={close.small ? 14 : 16} />} onClick={close.onClick} />}
      </span>
    </Tag>
  );
}

const dialogStack: object[] = [];

export function Dialog(props: {
  title: ReactNode;
  onClose: () => void;
  children: ReactNode;
  footer?: ReactNode;
  width?: number;
  icon?: ReactNode;
  className?: string;
  /** Kopf rechts vor Schließen: Aktionen des ganzen Fensters (z. B. „Neu einlesen“) */
  actions?: ReactNode;
  /** Enter in einem einzeiligen Feld löst die Hauptaktion aus (wie der Hauptknopf; nicht in mehrzeiligen Feldern) */
  onSubmit?: () => unknown;
  /** Formular, das erst beim Absenden speichert: ist schon etwas eingetippt, fragen Esc und Klick daneben „Eingaben
   * verwerfen?“; leer schließt Esc sofort. Nicht für Fenster, die jede Änderung gleich speichern. */
  confirmDiscard?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const submitting = useBusy();
  /** Schon etwas eingetippt: ein versehentlicher Klick neben das Fenster verwirft es nicht (Esc und Schließen schon) */
  const edited = useRef(false);
  const [asking, setAsking] = useState(false);
  /** Schließen per Esc oder Klick daneben: bei `confirmDiscard` mit Eingaben erst fragen */
  const requestClose = useRef(() => {});
  requestClose.current = () => {
    if (latest.current.confirmDiscard && edited.current) setAsking(true);
    else latest.current.onClose();
  };
  // Handy: Dialog (dort ein Blatt von unten) im Zurück-Stapel – Zurück schließt ihn
  // (Zurück schließt weiter sofort: der Verlaufseintrag ist mit dem Zurück schon verbraucht)
  useBackLayer(true, props.onClose);
  useEffect(() => {
    const me = {};
    dialogStack.push(me);
    const prev = focusToRestore();
    // React setzt autoFocus selbst (vor diesem Effekt) und schreibt kein Attribut: dann nicht überschreiben
    if (!ref.current?.contains(document.activeElement)) {
      const first = ref.current?.querySelector<HTMLElement>("[autofocus], [data-autofocus], input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not(.app-dialog-close):not([disabled])");
      first?.focus();
    }
    const onKey = (e: KeyboardEvent) => {
      if (dialogStack.at(-1) !== me) return;
      if (e.key === "Escape" && !document.querySelector(".ui-menu")) {
        // nur dieses Fenster: spätere Zuhörer am Fenster (z. B. die Mail-Tasten) sähen es sonst schon geschlossen und
        // schlössen den Entwurf bzw. die Mail dahinter mit (eine Ebene je Esc)
        e.stopImmediatePropagation();
        requestClose.current();
      }
      const submit = latest.current.onSubmit;
      const field = e.target;
      if (
        e.key === "Enter" && submit && !e.defaultPrevented && !e.isComposing && !e.shiftKey && !e.altKey && !e.ctrlKey && !e.metaKey &&
        field instanceof HTMLInputElement && /^(text|search|email|url|tel|number|password)$/.test(field.type) &&
        ref.current?.contains(field) && !field.closest("[role=combobox]") && field.getAttribute("aria-expanded") !== "true" &&
        !overlayOpen()
      ) {
        e.preventDefault();
        submitting.run(submit);
      }
      focusTrap?.trapTab(e, ref.current);
    };
    if (!focusTrap) void loadFocusTrap();
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      dialogStack.splice(dialogStack.indexOf(me), 1);
      if (prev?.isConnected) prev.focus({ preventScroll: true });
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const portal = createPortal(
    <div className="app-dialog-backdrop" {...portalFence} onMouseDown={(e) => (e.stopPropagation(), e.target === e.currentTarget && (!edited.current || props.confirmDiscard) && requestClose.current())}>
      <div ref={ref} onInput={() => (edited.current = true)} className={`app-dialog${props.className ? ` ${props.className}` : ""}`} role="dialog" aria-modal="true" aria-label={typeof props.title === "string" ? props.title : undefined} style={{ width: props.width ?? 520 }}>
        <PopupHead
          as="header"
          className="app-dialog-head"
          title={
            <>
              {props.icon}
              <h2>{props.title}</h2>
            </>
          }
          actions={props.actions}
          close={{ onClick: props.onClose, className: "app-dialog-close" }}
        />
        <div className="app-dialog-body">{props.children}</div>
        {props.footer && <footer className="app-dialog-foot">{props.footer}</footer>}
      </div>
    </div>,
    document.body,
  );
  return (
    <>
      {portal}
      {asking && (
        <Dialog
          title={t("dialog.discardTitle")}
          width={420}
          onClose={() => setAsking(false)}
          footer={
            <>
              <Btn variant="ghost" onClick={() => setAsking(false)}>
                {t("dialog.keepEditing")}
              </Btn>
              <Btn
                variant="danger"
                onClick={() => {
                  setAsking(false);
                  latest.current.onClose();
                }}
              >
                {t("dialog.discard")}
              </Btn>
            </>
          }
        >
          {null}
        </Dialog>
      )}
    </>
  );
}

// ---------------------------------------------------------------- Formularzeile

export function FormRow({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="app-form-row">
      <span className="app-form-label">{label}</span>
      <span className="app-form-value">{children}</span>
      {hint && <span className="app-form-hint">{hint}</span>}
    </label>
  );
}

// ---------------------------------------------------------------- Segmentierte Umschaltung

export function Segments<T extends string>({ value, options, onChange, label }: { value: T; options: { value: T; label: ReactNode; tip?: string }[]; onChange: (v: T) => void; label: string }) {
  // Läuft die Leiste über (schmale Dialoge, mobil), blenden die Ränder aus und die Wahl bleibt in Sicht
  const [edgeRef] = useScrollEdges<HTMLDivElement>();
  const box = useRef<HTMLDivElement | null>(null);
  const setBox = useCallback(
    (el: HTMLDivElement | null) => {
      box.current = el;
      edgeRef(el);
    },
    [edgeRef],
  );
  useEffect(() => revealInStrip(box.current?.querySelector<HTMLElement>("[aria-checked='true']"), 24, false), [value]);
  return (
    <div
      ref={setBox}
      className="app-segments"
      role="radiogroup"
      aria-label={label}
    >
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={o.value === value} className={o.value === value ? "is-on" : undefined} data-tip={o.tip} aria-label={o.tip ?? (typeof o.label === "string" ? o.label : undefined)} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Größen

/** Dateigröße mit dem Zahlenformat der Oberflächensprache (i18n/format.ts) */
export const fmtSize = fmtBytes;

/** Aktuelle Uhrzeit, alle `ms` neu (für Timer) */
export function useNow(ms = 1000): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), ms);
    return () => clearInterval(id);
  }, [ms]);
  return now;
}

/** Media-Query (z. B. Mobilansicht) */
export function useMedia(query: string): boolean {
  const [match, setMatch] = useState(() => typeof matchMedia !== "undefined" && matchMedia(query).matches);
  useEffect(() => {
    const m = matchMedia(query);
    const on = () => setMatch(m.matches);
    m.addEventListener("change", on);
    return () => m.removeEventListener("change", on);
  }, [query]);
  return match;
}

/** Handy-Darstellung (Umbruch nach Gerät, @bergwork/schliff/breakpoints.ts) */
export const useMobile = () => useMedia(PHONE_MEDIA);
/** Schmales Desktop-Fenster: Seitenleiste als Symbolleiste (#320) */
export const useRail = () => useMedia(RAIL_MEDIA);
