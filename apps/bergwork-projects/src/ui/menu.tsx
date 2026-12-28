// Kontextmenüs und Dropdowns über die originalen Library-Menüs (@bergwork/schliff/library/Menu).

import { PortalFence } from "./portalFence";
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type MouseEvent as ReactMouseEvent, type ReactNode } from "react";
import { Menu, MenuDivider, MenuItem, MenuSub } from "@bergwork/schliff/library/Menu";
import { useAppState } from "../store/store";
import { ChevronDown, Copy } from "./icons";
import { isFinger } from "@bergwork/schliff/touch/pointer";
import { isPhoneLayout } from "@bergwork/schliff/breakpoints";
import { t } from "../i18n";
import { markExpanded, noteFocusReturn, triggerOf } from "./trigger";
import { kbd } from "../i18n/keys";
import { copySelection, selectionAt, type TextCopy } from "./textCopy";

export type MenuEntry =
  | {
      label: string;
      icon?: ReactNode;
      onSelect?: () => void;
      shortcut?: string;
      disabled?: boolean;
      disabledReason?: string;
      danger?: boolean;
      checked?: boolean;
      /** Mehrfachauswahl (Zuweisen, Kategorien …): Menü bleibt nach dem Klick offen, der Haken zieht live nach */
      keepOpen?: boolean;
      /** leiser kurzer Wert am Zeilenende (Anzahl, Einheit, gewählter Wert) – keine Erklärung, die gehört in `tip` */
      hint?: string;
      /** Tooltip der Zeile (z. B. „Planner schickt … eine Mail“ beim Zuweisen, #244) */
      tip?: string;
      /** kleines Symbol am Zeilenende vor dem Häkchen (z. B. Mail beim Zuweisen) */
      mark?: ReactNode;
      /** Ankündigung für Screenreader am Eintrag (aria-description), z. B. was `mark` sagt (#362) */
      note?: string;
      /** Untermenü */
      items?: MenuEntry[];
      opens?: boolean;
    }
  | "divider"
  | null
  | false
  | undefined;

/** Einträge fest oder als Funktion; eine Funktion läuft bei jeder Zustandsänderung neu (Haken bleiben aktuell). */
export type MenuEntries = MenuEntry[] | (() => MenuEntry[]);

// Einträge eines inneren Bereichs (z. B. eine E-Mail-Adresse im Kopf einer Mail, #301) stehen oben im Kontextmenü des
// umgebenden Bereichs – wie „Kopieren“ bei markiertem Text (#286): der innere Bereich hängt sie an das Ereignis, das
// Menü des Bereichs (openAt) nimmt sie auf. Öffnet kein umgebendes Menü, zeigt der innere Bereich sein eigenes.
const PREFIX = "__bergworkMenuPrefix";
const TAKEN = "__bergworkMenuPrefixTaken";
type WithPrefix = Event & { [PREFIX]?: MenuEntry[]; [TAKEN]?: boolean };
/** Eigene Einträge für das Menü des umgebenden Bereichs anhängen */
export function offerMenuEntries(e: Event, entries: MenuEntry[]): void {
  (e as WithPrefix)[PREFIX] = entries;
}
/** Hat ein umgebendes Menü die Einträge übernommen? */
export const menuEntriesTaken = (e: Event): boolean => !!(e as WithPrefix)[TAKEN];

/**
 * „…“ hängt allein die Library an (`opens`: Eintrag öffnet ein Fenster). Ein „…“ im Text gilt als `opens` und wird
 * abgeschnitten – sonst stünde es doppelt da („Anderer Ordner ……“) bzw. mal mit, mal ohne Leerzeichen.
 */
const ELLIPSIS = /\s*(…|\.\.\.)$/;

/**
 * Ankündigung am Eintrag für Screenreader (#362): die Library-Zeile (schliff MenuItem, unverändert) kennt kein
 * aria-description; das Zeichen am Zeilenende setzt es an seiner Zeile.
 */
function Noted(props: { text: string; children: ReactNode }) {
  const at = (el: HTMLElement | null) => el?.closest(".ui-menu-item")?.setAttribute("aria-description", props.text);
  return (
    <span className="app-menu-trail" ref={at}>
      {props.children}
    </span>
  );
}

function renderEntries(entries: MenuEntry[], close: () => void): ReactNode {
  return entries.map((e, i) => {
    if (!e) return null;
    if (e === "divider") return <MenuDivider key={`d${i}`} />;
    // Untermenü, das gerade nicht geht (Benachrichtigen ohne Projekt): gesperrte Zeile mit Grund als Tooltip
    if (e.items && e.disabled)
      return (
        <MenuItem key={`${e.label}${i}`} icon={e.icon} disabled disabledReason={e.disabledReason} onSelect={() => undefined}>
          {e.label}
        </MenuItem>
      );
    if (e.items)
      return (
        <MenuSub key={e.label} label={e.label} icon={e.icon} hint={e.hint}>
          {renderEntries(e.items, close)}
        </MenuSub>
      );
    const opens = e.opens || ELLIPSIS.test(e.label);
    const label = e.label.replace(ELLIPSIS, "");
    return (
      <MenuItem
        key={`${e.label}${i}`}
        icon={e.icon}
        shortcut={e.shortcut}
        disabled={e.disabled}
        disabledReason={e.disabledReason}
        checked={e.checked}
        kind={e.keepOpen && e.checked !== undefined ? "checkbox" : undefined}
        hint={e.hint}
        tip={e.tip}
        trailing={e.note ? <Noted text={e.note}>{e.mark}</Noted> : e.mark}
        opens={opens ? "window" : undefined}
        onSelect={() => {
          if (!e.keepOpen) close();
          e.onSelect?.();
        }}
      >
        {e.danger ? <span style={{ color: "var(--app-danger)" }}>{label}</span> : label}
      </MenuItem>
    );
  });
}

interface OpenMenu {
  x: number;
  y: number;
  entries: MenuEntries;
  label: string;
  anchor?: { left: number; top: number; right: number; bottom: number; width: number; height: number };
  returnFocus?: HTMLElement | null;
  /** Knopf, der das Menü geöffnet hat: sein zweiter Klick schließt es (openBelow) */
  trigger?: HTMLElement;
  /** per Tastatur geöffnet: erster Eintrag bekommt den Fokus (APG Menu Button) */
  keyboard?: boolean;
  minWidth?: number;
  /** Mobil: geöffnete Untermenüs (Beschriftungen), jedes als eigenes Menü an derselben Stelle */
  path: string[];
  /** mit dem Finger geöffnet: Aktionsblatt statt Kontextmenü (ui/menuSheet.tsx) */
  finger: boolean;
  /** an der Klickstelle markierter Text: „Kopieren“ oben im Menü (#286) */
  copy?: TextCopy | null;
}

/** „Kopieren“ der Markierung vor den Einträgen des Menüs */
function withCopy(entries: MenuEntries, copy: TextCopy | null | undefined): MenuEntries {
  if (!copy) return entries;
  const head: MenuEntry[] = [{ label: t("common.copy"), icon: <Copy size={16} />, shortcut: kbd("Mod C"), onSelect: () => copySelection(copy) }];
  const rest = typeof entries === "function" ? entries() : entries;
  return rest.some((e) => e && e !== "divider") ? [...head, "divider", ...rest] : head;
}

// Aktionsblatt erst laden, wenn ein Finger ein Menü öffnet (Startpfad klein halten); wie TransfersSlot ohne
// React.lazy, weil Einträge-Funktionen synchron am Zustand hängen.
let sheetModule: typeof import("./menuSheet") | null = null;
const loadSheet = () => import("./menuSheet").then((m) => (sheetModule = m));
function FingerMenu(props: { open: OpenMenu; close: () => void }) {
  const [mod, setMod] = useState(sheetModule);
  useEffect(() => {
    if (mod) return;
    let live = true;
    void loadSheet().then((m) => live && setMod(m));
    return () => {
      live = false;
    };
  }, [mod]);
  return mod ? <mod.default label={props.open.label} entries={props.open.entries} onClose={props.close} /> : null;
}

/** Mobil klappen Untermenüs nicht seitlich aus, sondern öffnen sich an derselben Stelle als eigenes Menü. */
const narrow = isPhoneLayout;

// Nachgeladene Einträge außerhalb des App-Zustands (z. B. „Öffnen mit ›“ aus Windows): offene Menüs neu zeichnen
let menuEpoch = 0;
const menuListeners = new Set<() => void>();
const subscribeMenus = (listener: () => void) => {
  menuListeners.add(listener);
  return () => void menuListeners.delete(listener);
};
/** Offene Menüs mit Einträge-Funktion lesen ihre Einträge neu */
export function refreshOpenMenus() {
  menuEpoch += 1;
  for (const l of [...menuListeners]) l();
}

/** Rendert das offene Menü; hängt am Zustand, damit Einträge-Funktionen bei jeder Änderung neu laufen */
function OpenMenuHost({ open, close, enter }: { open: OpenMenu; close: () => void; enter: (label: string) => void }) {
  useAppState();
  useSyncExternalStore(subscribeMenus, () => menuEpoch, () => menuEpoch);
  const all = withCopy(open.entries, open.copy);
  let entries = typeof all === "function" ? all() : all;
  let label = open.label;
  for (const step of open.path) {
    const sub = entries.find((e) => e && e !== "divider" && e.items && e.label === step);
    if (!sub || sub === "divider" || !sub.items) break;
    entries = sub.items;
    label = step;
  }
  if (narrow()) entries = entries.map((e) => (e && e !== "divider" && e.items ? { ...e, items: undefined, keepOpen: true, onSelect: () => enter(e.label) } : e));
  return (
    <Menu key={open.path.join("\u0000")} label={label} x={open.x} y={open.y} anchor={open.anchor as never} minWidth={open.minWidth} focusFirst={open.keyboard || open.path.length > 0} onClose={close} returnFocus={open.returnFocus}>
      {renderEntries(entries, close)}
    </Menu>
  );
}

/**
 * const menu = useMenu();
 * <div onContextMenu={(e) => menu.openAt(e, entries)} />  … {menu.element}
 * <button onClick={(e) => menu.openBelow(e.currentTarget, entries)} />
 * Menüs mit Mehrfachauswahl (`keepOpen`) bekommen ihre Einträge als Funktion, die den aktuellen Zustand liest
 * (z. B. `() => taskMenu(getState(), …)`), sonst zeigen die Haken den Stand vom Öffnen.
 */
export function useMenu() {
  const [open, setOpen] = useState<OpenMenu | null>(null);
  const current = useRef<OpenMenu | null>(null);
  current.current = open;
  /** Schließen; nach einer Auswahl kehrt die Tastatur zum Auslöser zurück, statt auf der Seite verloren zu gehen */
  const close = useCallback(() => {
    const back = current.current?.returnFocus;
    current.current = null;
    setOpen(null);
    noteFocusReturn(back);
    queueMicrotask(() => {
      const lost = !document.activeElement || document.activeElement === document.body;
      if (lost && back?.isConnected) back.focus({ preventScroll: true });
    });
  }, []);
  const enter = useCallback((label: string) => setOpen((cur) => (cur ? { ...cur, path: [...cur.path, label] } : cur)), []);
  const openAt = useCallback((e: ReactMouseEvent | { clientX: number; clientY: number; preventDefault?: () => void; stopPropagation?: () => void }, entries: MenuEntries, label = t("common.menu")) => {
    e.preventDefault?.();
    e.stopPropagation?.();
    // Ohne Zeigerstelle (Tastatur: Kontextmenü-Taste, Umschalt+F10) am fokussierten Element statt in der Fensterecke
    const focused = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    // Markierung an der Klickstelle (auch im Shadow-Root der Mail-Karten): „Kopieren“ wie im Menü des Browsers (#286)
    const native = "nativeEvent" in e ? e.nativeEvent : typeof MouseEvent !== "undefined" && e instanceof MouseEvent ? e : null;
    // Einträge eines inneren Bereichs (offerMenuEntries) oben, dann die eigenen
    const prefix = native ? (native as WithPrefix)[PREFIX] : undefined;
    if (native && prefix?.length) {
      (native as WithPrefix)[TAKEN] = true;
      const own = entries;
      entries = () => [...prefix, "divider", ...(typeof own === "function" ? own() : own)];
    }
    const copy = selectionAt({ clientX: e.clientX, clientY: e.clientY, target: native?.target, composedPath: native ? () => native.composedPath() : undefined }, focused);
    if (!e.clientX && !e.clientY && focused) {
      const r = focused.getBoundingClientRect();
      setOpen({ x: r.left + 8, y: r.bottom, entries, label, returnFocus: focused, keyboard: true, path: [], finger: false, copy });
      return;
    }
    const finger = isFinger();
    setOpen({ x: e.clientX, y: e.clientY, entries, label, returnFocus: document.activeElement as HTMLElement, path: [], finger, copy: finger ? null : copy });
  }, []);
  const openBelow = useCallback((el: HTMLElement, entries: MenuEntries, label = t("common.menu"), options?: { matchWidth?: boolean }) => {
    const { element, keyboard } = triggerOf(el);
    // Zweiter Klick auf denselben Auslöser schließt (WAI-ARIA Menu Button, Rückmeldung 20.11.2026)
    if (current.current?.trigger === element) return close();
    const r = el.getBoundingClientRect();
    setOpen({ x: r.left, y: r.bottom + 4, entries, label, anchor: { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }, returnFocus: element, trigger: element, keyboard, minWidth: options?.matchWidth ? r.width : undefined, path: [], finger: !keyboard && isFinger() });
  }, [close]);
  const trigger = open?.trigger;
  useEffect(() => (trigger ? markExpanded(trigger, "menu") : undefined), [trigger]);
  // Zaun: Klicks im Menü erreichen nicht die Zeile/Karte, in der es im React-Baum hängt (#298, ui/portalFence.tsx)
  const element = open ? <PortalFence>{open.finger ? <FingerMenu open={open} close={close} /> : <OpenMenuHost open={open} close={close} enter={enter} />}</PortalFence> : null;
  /**
   * Einträge des offenen Menüs ersetzen (Stelle, Fokus und Untermenü-Pfad bleiben), z. B. nach einem Nachladen – nur
   * wenn noch das Menü mit dieser Bezeichnung offen ist
   */
  const update = useCallback((entries: MenuEntries, label: string) => setOpen((cur) => (cur && cur.label === label ? { ...cur, entries } : cur)), []);
  return { openAt, openBelow, close, update, element, isOpen: open !== null };
}

/** Button, der ein Dropdown-Menü öffnet */
export function MenuButton(props: { label: string; entries: () => MenuEntry[]; children: ReactNode; className?: string; tip?: string }) {
  const menu = useMenu();
  const ref = useRef<HTMLButtonElement>(null);
  // Einträge vom letzten Rendern: das offene Menü zeigt so immer den aktuellen Stand
  const entries = useRef(props.entries);
  entries.current = props.entries;
  return (
    <>
      <button
        ref={ref}
        type="button"
        className={props.className ?? "app-icon-btn"}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={menu.isOpen}
        data-tip={props.tip ?? props.label}
        onClick={(e) => {
          e.stopPropagation();
          menu.openBelow(e.currentTarget, () => entries.current(), props.label);
        }}
      >
        {props.children}
      </button>
      {menu.element}
    </>
  );
}

export interface SelectOption<T> {
  value: T;
  label: string;
  icon?: ReactNode;
  hint?: string;
}

/** Notion-Auswahlfeld statt nativem <select>: zeigt Symbol + Wert, öffnet ein angedocktes Menü mit Haken. */
export function SelectMenu<T extends string | number>(props: {
  label: string;
  value: T | undefined;
  options: SelectOption<T>[];
  onChange: (v: T) => void;
  placeholder?: string;
  disabled?: boolean;
  invalid?: boolean;
  /** ruhig wie eine Notion-Eigenschaft (ohne Rahmen) */
  bare?: boolean;
  className?: string;
  /** eigener Inhalt im Knopf statt Symbol + Text */
  render?: (o: SelectOption<T> | undefined) => ReactNode;
}) {
  const menu = useMenu();
  const cur = props.options.find((o) => o.value === props.value);
  return (
    <>
      <button
        type="button"
        className={`app-select${props.bare ? " is-bare" : " app-input"}${props.invalid ? " is-invalid" : ""}${props.className ? ` ${props.className}` : ""}`}
        aria-label={props.label}
        aria-haspopup="menu"
        aria-expanded={menu.isOpen}
        disabled={props.disabled}
        onClick={(e) => {
          e.stopPropagation();
          menu.openBelow(
            e.currentTarget,
            props.options.map((o) => ({ label: o.label, icon: o.icon, hint: o.hint, checked: o.value === props.value ? true : undefined, onSelect: () => o.value !== props.value && props.onChange(o.value) })),
            props.label,
            { matchWidth: true },
          );
        }}
      >
        {props.render ? props.render(cur) : (
          <>
            {cur?.icon}
            <span className={`app-ellipsis${cur ? "" : " app-muted"}`}>{cur?.label ?? props.placeholder ?? t("common.select")}</span>
          </>
        )}
        <ChevronDown size={14} className="app-select-chevron" aria-hidden />
      </button>
      {menu.element}
    </>
  );
}
