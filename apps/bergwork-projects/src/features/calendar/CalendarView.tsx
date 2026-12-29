// Reiter Kalender (Outlook-Kalender + Zeiterfassung): links Minimonat, Kalenderliste und Wochensummen,
// Mitte Tag/Woche/Monat/Agenda, Details als Popup (Center Peek) nur bei Auswahl. Zeitblöcke sind die echten Intervalle.

import { msGrund, msId, msPruefung, ohnePostfach } from "../../domain/ms-pruefung";
import { notifyMenuEntry } from "../notices/notifyEntries";
import { grundKurz, msMeldung, nachpruefen, neuPruefen, useLauf } from "../voraussetzungen/pruefen";
import "../../i18n/planung";
import "../../i18n/voraussetzungen";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { CalendarClock, CalendarDays, ChevronDown, ChevronLeft, ChevronRight, Clock3, Eye, Hourglass, Lock, PanelLeft, Plus, RefreshCw, X } from "../../ui/icons";
import { calmUi } from "../../shell/theme";
import type { ViewProps } from "../registry";
import type { ID, State } from "../../domain/types";
import { addEvent, calendarItemKind, timeSummary } from "../../domain/calendar";
import { eventById } from "../../domain/calendar-series";
import { addDays, dayKey, fmtDuration, isoWeek, sameDay, startOfDay, startOfMonth, startOfWeek, touchedDays } from "../../domain/dates";
import { project as projectOf } from "../../domain/selectors";
import { getMode, getState, mutate, useAppState, undoThis } from "../../store/store";
import { toggleCalendar } from "../../domain/onboarding-setup";
import { consumeCut, useClipTarget } from "../../ui/clipboard";
import { duplicateEvents, pasteEvents } from "../../domain/clipboard";
import { pasteSlot } from "./pasteSlot";
import { canMoveEvents, commitTimes, eventAccess, removeCalendarEvent } from "./commands";
import { describeEvents } from "./describe";
import { openItem, selectItem, usePaneGate, usePaneNav, usePaneSlack } from "../../store/nav";
import { toast } from "../../store/ui";
import { Avatar, Btn, Checkbox, ColorDot, IconBtn, ProjectIcon, Segments, TASK_COLORS, useMedia, useMobile, useNow } from "../../ui/primitives";
import { PERSON_PALETTE, calendarColors, setPersonColor } from "../../domain/calendar-colors";
import type { Person } from "../../domain/types";
import { Divider, Pane, Panes, usePaneSize } from "../../ui/panes";
import { CenterPeek, stepIn } from "../../ui/centerPeek";
import { useMenu } from "../../ui/menu";
import { MiniMonth } from "./MiniMonth";
import { TimeGrid, type Draft, type Lane } from "./TimeGrid";
import { Agenda, MonthGrid } from "./MonthAgenda";
import { ActivityDetail, DraftDetail, EventDetail, WorkDetail } from "./Detail";
import { clipToDay, collectBlocks, ctxOf, isFreeBusy, defaultLayers, fitDays, rangeOf, spanTitle, stepCursor, titleOf, type CalView, type Ctx, type Layers } from "./model";
import "./calendar.css";
import { outlookCalendar, outlookSettings } from "../../domain/m365";
import { openAppLink, openInEntry } from "../m365/OpenIn";
import { ClipboardPaste, Copy, CopyPlus, ExternalLink, MoreHorizontal, Scissors, Send, Trash2 } from "../../ui/icons";
import { getAppClipboard, copyItems, duplicateItems, pasteNow } from "../../ui/clipboard";
import { outlookEvent } from "../../domain/m365";
import { sendToEntries } from "../dnd/targets";
import type { MenuEntry } from "../../ui/menu";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { activityById } from "../../domain/indexes";
import { recall, remember } from "../../ui/remember";
import { inShell, overlayOpen } from "../../ui/keys";
import { resolvePersonIds } from "../../domain/person-ref";
import { useViewPref, useViewSurface } from "../../ui/ansicht";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { Sheet } from "@bergwork/schliff/touch/Sheet";
import { EventSheet, Fab, MOBILE_VIEWS, MobileAgenda, MobileBar, MobileMonth, NewEventSheet, TimeSheet, WeekStrip, useSwipe } from "./MobileCal";
import "../../i18n/mobil3";
import { Move } from "../../ui/icons";
import { canOpenWindows, openItemWindow } from "../../platform/fenster";

/** Gemerkte Ansicht je Fenster bzw. Tab (ui/ansicht.ts; Startwert folgt dem Konto, je PC/Handy); fehlende Felder aus der Vorgabe */
function useStored<T extends object>(key: string, initial: () => T): [T, (v: T) => void] {
  const [raw, set] = useViewPref<Partial<T> | undefined>(key, undefined);
  // Vorgabe wie bisher nur beim Lesen bilden, nicht bei jeder Zustandsänderung
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const v = useMemo(() => ({ ...initial(), ...raw }) as T, [raw, key]);
  return [v, set as (v: T) => void];
}

/** Breite eines Elements (für die Zahl lesbarer Tage) */
function useWidth(ref: RefObject<HTMLElement | null>): number {
  const [w, setW] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setW(el.clientWidth));
    ro.observe(el);
    setW(el.clientWidth);
    return () => ro.disconnect();
  });
  // aufgeklappte Tab-Leiste: Anordnung der zugeklappten Breite behalten (store/nav.ts `usePaneSlack`)
  const slack = usePaneSlack();
  return w ? w + slack : 0;
}

/** Mindestbreite eines Tages in der Wochenansicht; darunter werden Tage ausgeblendet */
const MIN_DAY = 112;
/** Mindestbreite einer Personenspur bei „Nebeneinander“ */
const MIN_LANE = 96;
const GUTTER = 60;

function itemStart(s: State, id: ID | null): Date | null {
  if (!id) return null;
  const x = eventById(s, id) ?? activityById(s, id) ?? s.work.find((w) => w.id === id);
  return x ? new Date(x.start) : null;
}

const VIEW_KEYS: Record<string, CalView> = { d: "day", w: "week", m: "month", a: "agenda" };
const VIEW_LABEL: Record<CalView, string> = { get day() { return tr("common.day"); }, get three() { return tr("mobil3.threeDays"); }, get week() { return tr("common.week"); }, get month() { return tr("common.month"); }, agenda: "Agenda" };

/** Termin in eigenem Fenster (Titel für Taskleiste und Alt+Tab, bis die Seite ihn selbst setzt) */
function openEventWindow(id: ID) {
  return openItemWindow("event", id, eventById(getState(), id)?.title || tr("common.event"));
}

export default function CalendarView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { selectItem, openItem } = usePaneNav();
  const s = useAppState();
  const mobile = useMobile();
  const roomy = useMedia("(min-width: 1600px)");
  const now = useNow(30_000);
  const ctx: Ctx = ctxOf(scope, projectId);
  // Handy (Etappe 3): Agenda als Start, Woche erst ab 600 px (Querformat); gemerkt getrennt von PC (Geräteklasse)
  const wideMobile = useMedia("(min-width: 600px)");
  const mobileViews: CalView[] = wideMobile ? [...MOBILE_VIEWS.slice(0, 3), "week", "month"] : MOBILE_VIEWS;
  const [viewStore, setView] = useStored<{ v: CalView }>(`cal:view:${ctx}`, () => ({ v: mobile ? "agenda" : "week" }));
  const view: CalView = mobile ? (mobileViews.includes(viewStore.v) ? viewStore.v : "agenda") : viewStore.v === "three" ? "week" : viewStore.v;
  // angesehene Woche/Tag je Projekt gemerkt (Rückmeldung 20.11.: je Projekt und je Reiter merken, wo man zuletzt war);
  // älter als 12 h (z. B. am nächsten Morgen): wieder heute, wie Outlook
  const cursorMemo = `cal:cursor:${ctx}`;
  const surface = useViewSurface();
  const [cursor, setCursor] = useState<Date>(() => {
    const last = recall<{ day: number; at: number }>(cursorMemo, surface);
    const fresh = last && Date.now() - last.at < 12 * 3600_000 ? new Date(last.day) : null;
    return startOfDay(itemStart(s, item) ?? fresh ?? new Date());
  });
  useEffect(() => remember(cursorMemo, { day: cursor.getTime(), at: Date.now() }, surface), [cursorMemo, cursor, surface]);
  const [mini, setMini] = useState<Date>(() => startOfMonth(cursor));
  const [storedLayers, setLayers] = useStored<Layers>(`cal:layers:${ctx}`, () => defaultLayers(s, ctx));
  // Personen der Ebenen stehen in den Konto-Einstellungen, geschrieben von jedem Gerät: unter einer Adress-ID eines
  // anderen Geräts auf die gemeinsame ID auflösen (Wahrheitsquellen #46); gespeichert wird das beim nächsten Umschalten
  const known = s.people;
  const layers = useMemo(() => {
    const people = resolvePersonIds({ people: known }, storedLayers.people ?? []);
    return people === storedLayers.people ? storedLayers : { ...storedLayers, people };
  }, [storedLayers, known]);
  const [draft, setDraft] = useState<Draft | null>(null);
  // Entwurf behält Titel, Ort und Teilnehmer, wenn man Zeit oder Tag ändert (im Feld oder im Raster); neu erst nach dem
  // Schließen (vorher hing der Schlüssel am Beginn: jede Zeitänderung leerte den Entwurf)
  const draftSeq = useRef(0);
  useEffect(() => {
    if (!draft) draftSeq.current++;
  }, [draft]);
  const [sideW, setSideW, resetSideW] = usePaneSize("cal-side", 248, 208, 360);
  const [sidePref, setSidePref] = useStored<{ open: boolean | null }>("cal:side", () => ({ open: null }));
  const mainRef = useRef<HTMLDivElement>(null);
  const mainW = useWidth(mainRef);
  const newMenu = useMenu();
  // Handy: Monat aufgeklappt, Ebenen-Blatt, Bearbeiten-Formular statt Leseblatt, volles Formular statt Neu-Blatt,
  // Zeitblatt „Verschieben…“, gewählter Tag im Streifen (Agenda scrollt dorthin)
  const [monthOpen, setMonthOpen] = useState(false);
  const [layersOpen, setLayersOpen] = useState(false);
  const [editing, setEditing] = useState(false);
  const [fullDraft, setFullDraft] = useState(false);
  const [moving, setMoving] = useState<ID | null>(null);
  const [picked, setPicked] = useState<Date | null>(null);
  useEffect(() => setEditing(false), [item]);
  // Punkte im Wochenstreifen/Monat: Tage mit Einträgen (sechs Wochen um den Fokustag)
  const stripFrom = startOfWeek(startOfMonth(addDays(picked ?? cursor, 0)));
  const stripMarks = useMemo(() => {
    if (!mobile) return new Set<string>();
    const set = new Set<string>();
    const from = addDays(stripFrom, -7);
    for (const b of collectBlocks(s, ctx, projectId, { ...layers, work: false }, from, addDays(from, 56), now)) for (const d of touchedDays(b.start, b.end, 60)) set.add(dayKey(d));
    return set;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mobile, s, ctx, projectId, layers, stripFrom.getTime(), now]);
  useEffect(() => {
    if (!draft) setFullDraft(false);
  }, [draft]);

  // Deep-Link (Suche, Aufgabe › Zeiteinträge): zum Datum des Eintrags springen
  useEffect(() => {
    const d = itemStart(s, item);
    if (!d) return;
    const r = rangeOf(view, cursor);
    if (d < r.from || d >= r.to) {
      setCursor(startOfDay(d));
      setMini(startOfMonth(d));
    } else if (view === "week" && !sameDay(d, cursor)) setCursor(startOfDay(d)); // Fokustag bei ausgeblendeten Tagen
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [item]);
  useEffect(() => setDraft(null), [scope, projectId]);

  const range = rangeOf(view, cursor);
  const visiblePeople = ctx === "personal" ? [s.me] : layers.people.filter((id) => s.people.some((p) => p.id === id));
  const blocks = useMemo(() => collectBlocks(s, ctx, projectId, layers, range.from, range.to, now), [s, ctx, projectId, layers, range.from.getTime(), range.to.getTime(), now]);
  const split = ctx !== "personal" && layers.split && visiblePeople.length > 1 && (view === "day" || view === "week");
  // Woche bei wenig Platz: leere Wochenenden ausblenden, notfalls nur ein Fenster um den Fokustag
  const dayW = split ? MIN_LANE * visiblePeople.length : MIN_DAY;
  const fitted =
    view === "week" && mainW
      ? fitDays(range.days, Math.max(1, Math.floor((mainW - GUTTER) / dayW)), draft?.start ?? cursor, (d) => blocks.some((b) => clipToDay(b, d)))
      : { days: range.days, windowed: false };
  const lanes: Lane[] = fitted.days.flatMap((day): Lane[] => (split ? visiblePeople.map((u) => ({ key: `${dayKey(day)}:${u}`, day, userId: u })) : [{ key: dayKey(day), day, userId: null }]));
  const multiUser = ctx !== "personal" ? visiblePeople.length > 1 : layers.people.length > 0;
  const kind = calendarItemKind(s, item);
  // Kalenderliste: unter 1600 px standardmäßig eingeklappt, sonst wie zuletzt gewählt
  const sideShown = !mobile && (sidePref.open ?? roomy);
  const { title: fullTitle, sub } = titleOf(view, cursor);
  const title = view === "week" && fitted.days.length < range.days.length ? spanTitle(fitted.days[0]!, fitted.days[fitted.days.length - 1]!) : fullTitle;

  // Desktop-App: Termine öffnen in eigenem Fenster (#298, wie Outlook); Tätigkeiten und Arbeitszeit bleiben kompakt
  const windowed = canOpenWindows() && !mobile;
  const select = useCallback((id: ID | null) => {
    setDraft(null);
    if (id && windowed && calendarItemKind(getState(), id) === "event") void openEventWindow(id);
    else if (id) openItem(id);
    else selectItem(null);
  }, [windowed]);
  // Weg von außen (Suche, Mail, Aufgabe › Termin): ebenso als Fenster
  useEffect(() => {
    if (!windowed || !item || calendarItemKind(getState(), item) !== "event") return;
    void openEventWindow(item);
    selectItem(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowed, item]);
  // Handy: neuer Termin (Entwurf) ist eine Ebene – Zurück verwirft ihn wie „Zurück“ in der Kopfleiste
  useBackLayer(mobile && !!draft && fullDraft, () => setDraft(null));
  const openDraft = useCallback((d: Draft) => {
    selectItem(null);
    setDraft({ ...d, projectId: d.projectId ?? projectId ?? undefined });
  }, [projectId]);
  const close = () => {
    setDraft(null);
    selectItem(null);
  };
  const goto = (d: Date) => {
    setCursor(startOfDay(d));
    setMini(startOfMonth(d));
  };
  const step = (dir: -1 | 1) => goto(fitted.windowed ? addDays(cursor, dir * fitted.days.length) : stepCursor(view, cursor, dir));
  // Handy: waagrecht wischen blättert Tag bzw. drei Tage (Google Kalender)
  const swipe = useSwipe((dir) => (setPicked(null), step(dir)), mobile && (view === "day" || view === "three"));

  // Strg C / X / V / D: Termin unter dem Fokus bzw. geöffneter Termin; eingefügt wird am Zeitpunkt unter dem
  // Mauszeiger, sonst am Fokustag zur Uhrzeit des Originals. Aufgaben und fremder Text werden zu neuen Terminen.
  const pasteStart = (src?: { start: string }) => {
    const slot = pasteSlot();
    if (slot && !slot.dayOnly) return slot.at;
    const d = new Date(slot?.at ?? cursor);
    const from = src ? new Date(src.start) : null;
    d.setHours(from?.getHours() ?? 9, from?.getMinutes() ?? 0, 0, 0);
    return d;
  };
  const pasteOwner = () => (ctx === "personal" ? s.me : (pasteSlot()?.userId ?? undefined));
  const afterPaste = (ids: ID[], label: string) => {
    if (!ids.length) return false;
    const ev = eventById(getState(), ids[0]);
    if (ev) {
      const d = new Date(ev.start);
      const r = rangeOf(view, cursor);
      if (d < r.from || d >= r.to) goto(d);
    }
    toast(label, { label: tr("common.undo"), run: undoThis() });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-clip-kind="event"][data-clip-id="${CSS.escape(ids[0]!)}"]`)?.focus());
    return true;
  };
  useClipTarget({
    kinds: ["event"],
    selection: () => (kind === "event" && item ? { kind: "event", ids: [item] } : null),
    describe: (_k, ids, mode) => mode === "cut" && !canMoveEvents(ids) ? null : describeEvents(getState(), ids, projectId),
    paste: (own, ext) => {
      const st = getState();
      let ids: ID[] = [];
      if (own?.kind === "event") {
        if (own.mode === "cut" && !canMoveEvents(own.ids)) return true;
        const start = pasteStart(eventById(st, own.ids[0]));
        mutate(own.mode === "cut" ? tr("calendar.eventMoved") : tr("calendar.eventPasted"), (d) => {
          ids = pasteEvents(d, own.ids, start, own.mode, { ownerId: pasteOwner() });
        });
        if (own.mode === "cut") consumeCut();
        return afterPaste(ids, own.mode === "cut" ? tr("calendar.eventMoved") : tr("calendar.pasted", { value: ids.length === 1 ? tr("common.event") : tr("calendar.events", { count: ids.length }) }));
      }
      const task = own?.kind === "task" ? st.tasks.find((t) => t.id === own.ids[0]) : undefined;
      const title = task?.title ?? (!own ? ext.text.split(/\r?\n/).map((l) => l.trim()).find(Boolean)?.slice(0, 255) : undefined);
      if (!title) return false;
      const start = pasteStart();
      mutate(tr("calendar.eventPasted"), (d) => {
        ids = [addEvent(d, { title, start: start.toISOString(), end: new Date(start.getTime() + 3600_000).toISOString(), projectId: task?.projectId ?? projectId ?? undefined }, pasteOwner() ?? d.me)];
      });
      return afterPaste(ids, tr("calendar.eventPasted"));
    },
    duplicate: (_k, ids) => {
      let created: ID[] = [];
      mutate(tr("calendar.eventDuplicated"), (d) => {
        created = duplicateEvents(d, ids);
      });
      if (created[0]) select(created[0]);
      return afterPaste(created, tr("calendar.eventDuplicated"));
    },
  });

  const newEvent = (k: "event" | "time") => {
    const base = new Date(cursor);
    const n = new Date();
    if (dayKey(base) === dayKey(n)) base.setHours(n.getHours() + (k === "event" ? 1 : -1), 0, 0, 0);
    else base.setHours(9, 0, 0, 0);
    openDraft({ start: base, end: new Date(base.getTime() + 3600_000), userId: s.me, kind: k });
  };

  // Tastatur: Esc schließt, Entf löscht Termin, T heute, ←/→ blättern, D/W/M/A Ansicht.
  // Ein fester Listener mit aktuellem Handler: würde er bei jedem Rendern neu angemeldet, fiele er aus,
  // sobald ein anderer Listener während desselben Tastendrucks ein Rendern auslöst.
  const paneHasFocus = usePaneGate();
  const keyRef = useRef<(e: KeyboardEvent) => void>(() => {});
  useEffect(() => {
    const key = (e: KeyboardEvent) => keyRef.current(e);
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, []);
  keyRef.current = (e: KeyboardEvent) => {
    // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
    if (!paneHasFocus()) return;
    const t = e.target as HTMLElement;
    // Esc schließt Termin bzw. „Neu“ auch aus dem Titelfeld (wie Dialoge und der Schließen-Knopf); nicht bei offenem
    // Menü/Popover/Dialog und nicht, wenn das Feld Esc selbst nutzt (Abnahme 0.1.15)
    if (e.key === "Escape" && (item || draft) && !e.defaultPrevented && !e.metaKey && !e.ctrlKey && !e.altKey && !overlayOpen()) {
      close();
      return;
    }
    if (e.metaKey || e.ctrlKey || e.altKey || t.closest("input, textarea, select, [contenteditable='true']") || overlayOpen() || inShell(e)) return;
    if (e.key === "Delete" && kind === "event" && item) {
      removeCalendarEvent(item, close);
    } else if (e.key === "t") goto(new Date());
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
    else if (VIEW_KEYS[e.key]) setView({ v: VIEW_KEYS[e.key]! });
    else return;
    e.preventDefault();
  };

  // Rechtsklick (Outlook): auf einen Termin = Öffnen, Kopieren/Ausschneiden/Duplizieren, Senden an, Löschen;
  // in den Leerraum = Neuer Termin hier, Zeit nachtragen, Einfügen, Heute, Ansicht
  // Menü eines Termins (Rechtsklick am Desktop; am Handy langes Drücken bzw. „…“ im Leseblatt, dort zusätzlich
  // „Verschieben…“ mit dem Zeitblatt – wer nicht ziehen will, kommt so immer ans Ziel)
  const eventEntries = (id: ID, mobileMenu = false): MenuEntry[] => {
    const st = getState();
    const ev = eventById(st, id);
    if (!ev) return [];
    const { readOnly } = eventAccess(st, ev);
    const send = sendToEntries({ kind: "event", items: [{ kind: "event", id, title: ev.title }] }, { exclude: ["calendar"] });
    const toMenu = (list: typeof send): MenuEntry[] => list.map((x) => ({ label: x.label, onSelect: x.onSelect, opens: x.opens, items: x.items ? toMenu(x.items) : undefined }));
    return [
      mobileMenu && !readOnly && { label: `${tr("mobil3.move")}…`, icon: <Move size={16} />, onSelect: () => setMoving(id) },
      mobileMenu && !readOnly && "divider",
      { label: tr("common.open2"), icon: <CalendarDays size={16} />, shortcut: "Enter", onSelect: () => select(id) },
      "divider",
      { label: tr("common.copy"), icon: <Copy size={16} />, shortcut: kbd("Mod C"), onSelect: () => copyItems("copy", "event", [id]) },
      !readOnly && { label: tr("common.cut"), icon: <Scissors size={16} />, shortcut: kbd("Mod X"), onSelect: () => copyItems("cut", "event", [id]) },
      { label: tr("common.duplicate"), icon: <CopyPlus size={16} />, shortcut: kbd("Mod D"), onSelect: () => duplicateItems("event", [id]) },
      "divider",
      { label: tr("common.sendTo"), icon: <Send size={16} />, items: toMenu(send) },
      // Kollegen auf den Termin hinweisen (#245), dieselbe Liste wie der Knopf im Termin
      notifyMenuEntry(getState(), "event", id),
      openInEntry("outlook", outlookEvent(ev), tr("common.openInOutlook")),
      !readOnly && "divider",
      !readOnly && {
        label: tr("common.delete"),
        icon: <Trash2 size={16} />,
        shortcut: kbd("Del"),
        danger: true,
        onSelect: () => removeCalendarEvent(id, item === id ? close : undefined),
      },
    ];
  };
  const mobileEventEntries = (id: ID) => eventEntries(id, true);
  const calMenu = useMenu();
  const onCalMenu = (e: React.MouseEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest("input, textarea")) return;
    const evEl = t.closest<HTMLElement>("[data-clip-kind='event'][data-clip-id]");
    const st = getState();
    if (evEl) {
      const id = evEl.dataset.clipId!;
      const ev = eventById(st, id);
      if (!ev) return;
      return calMenu.openAt(e, mobile ? mobileEventEntries(id) : eventEntries(id), ev.title);
    }
    if (t.closest(".cal-block, .cal-mchip, .cal-agenda-row, .cal-mrow, button")) return;
    const slot = pasteSlot();
    const at = slot?.at ? new Date(slot.at) : new Date(cursor);
    if (!slot || slot.dayOnly) at.setHours(9, 0, 0, 0);
    const clip = getAppClipboard();
    calMenu.openAt(e, [
      { label: tr("calendar.newEventHere"), icon: <Plus size={16} />, onSelect: () => openDraft({ start: at, end: new Date(at.getTime() + 3600_000), userId: slot?.userId ?? s.me, kind: "event" }) },
      { label: tr("calendar.addTime"), icon: <Clock3 size={16} />, onSelect: () => openDraft({ start: at, end: new Date(at.getTime() + 3600_000), userId: slot?.userId ?? s.me, kind: "time" }) },
      clip && (clip.kind === "event" || clip.kind === "task") ? { label: tr("common.paste", { label: clip.label }), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), onSelect: () => pasteNow() } : null,
      "divider",
      { label: tr("common.today"), shortcut: "T", onSelect: () => goto(new Date()) },
      { label: tr("common.view"), items: (mobile ? mobileViews : (["day", "week", "month", "agenda"] as CalView[])).map((v) => ({ label: VIEW_LABEL[v], checked: view === v ? true : undefined, shortcut: Object.entries(VIEW_KEYS).find(([, x]) => x === v)?.[0].toUpperCase(), onSelect: () => setView({ v }) })) },
      openInEntry("outlook", outlookCalendar(), tr("common.openInOutlook")),
    ], tr("common.calendar"));
  };

  const daySum = (day: Date): string | null => {
    if (split || (ctx === "company" && visiblePeople.length !== 1)) return null;
    const sum = timeSummary(s, startOfDay(day), addDays(startOfDay(day), 1), ctx === "personal" ? [s.me] : visiblePeople, now, projectId ?? undefined);
    const ms = ctx === "project" ? sum.assigned : sum.work;
    return ms ? fmtDuration(ms) : null;
  };

  const outlookEntries = (): MenuEntry[] => [
    ...(mobile ? ["divider" as const] : []),
    openInEntry("outlook", outlookCalendar(), tr("calendar.openCalendarInOutlook")),
    openInEntry("outlook", outlookSettings("calendar"), tr("calendar.calendarSettingsWorkingHoursSharing")),
  ];
  const toolbar = (
    <div className="app-toolbar cal-toolbar">
      <IconBtn label={sideShown ? tr("calendar.hideCalendarList") : tr("calendar.showCalendarList")} on={sideShown} icon={<PanelLeft size={16} />} onClick={() => setSidePref({ open: !sideShown })} />
      <Btn onClick={() => goto(new Date())} tip={tr("calendar.todayT")}>
        {tr("common.today")}
      </Btn>
      <IconBtn label={tr("common.back")} shortcut="←" icon={<ChevronLeft size={16} />} onClick={() => step(-1)} />
      <IconBtn label={tr("common.next")} shortcut="→" icon={<ChevronRight size={16} />} onClick={() => step(1)} />
      <h2 className="cal-title">
        <span className="app-ellipsis">{mobile ? titleOf(view, cursor, true).title : title}</span>
        {sub && !mobile && <span className="cal-title-sub">{sub}</span>}
      </h2>
      <span className="app-spacer" />
      {mobile || calmUi ? (
        <Btn variant="ghost" onClick={(e) => newMenu.openBelow(e.currentTarget, [...((mobile ? ["day", "month", "agenda"] : ["day", "week", "month", "agenda"]) as CalView[]).map((v) => ({ label: VIEW_LABEL[v], checked: v === view ? true : undefined, shortcut: mobile ? undefined : v[0]!.toUpperCase(), onSelect: () => setView({ v }) })), ...(mobile ? outlookEntries() : [])], tr("common.view"))}>
          {VIEW_LABEL[view]}
          {!mobile && <ChevronDown size={14} />}
        </Btn>
      ) : (
        <Segments
          label={tr("common.view")}
          value={view}
          onChange={(v) => setView({ v })}
          options={(["day", "week", "month", "agenda"] as CalView[]).map((v) => ({ value: v, label: VIEW_LABEL[v], tip: `${VIEW_LABEL[v]}  ${v[0]!.toUpperCase()}` }))}
        />
      )}
      <IconBtn
        label={tr("common.moreActions")}
        icon={<MoreHorizontal size={16} />}
        onClick={(e) =>
          newMenu.openBelow(
            e.currentTarget,
            outlookEntries(),
            tr("common.calendar"),
          )
        }
      />
      <Btn
        variant="primary"
        icon={<Plus size={14} />}
        onClick={(e) =>
          newMenu.openBelow(
            e.currentTarget,
            [
              { label: tr("common.event"), icon: <CalendarDays size={16} />, onSelect: () => newEvent("event") },
              { label: tr("calendar.addTime"), icon: <Clock3 size={16} />, onSelect: () => newEvent("time") },
            ],
            tr("common.new"),
          )
        }
      >
        {!mobile && tr("common.new")}
      </Btn>
      {newMenu.element}
    </div>
  );

  const main =
    view === "month" ? (
      <MonthGrid s={s} days={range.days} month={cursor} blocks={blocks} now={now} selectedId={item} onSelect={select} onDay={(d) => (goto(d), setView({ v: "day" }))} onDraft={openDraft} multiUser={multiUser} />
    ) : view === "agenda" ? (
      <Agenda s={s} days={range.days} blocks={blocks} now={now} selectedId={item} onSelect={select} onDay={(d) => (goto(d), setView({ v: "day" }))} multiUser={multiUser} />
    ) : (
      <TimeGrid
        s={s}
        lanes={lanes}
        blocks={blocks}
        now={now}
        selectedId={item}
        draft={draft}
        split={split}
        onSelect={select}
        onDraft={openDraft}
        onDay={(d) => (goto(d), setView({ v: "day" }))}
        daySum={daySum}
        scrollKey={`${view}:${dayKey(range.from)}:${ctx}`}
        inProject={ctx === "project"}
      />
    );

  const detail = draft ? (
    <DraftDetail
      key={`${draftSeq.current}:${draft.kind}`}
      s={s}
      draft={draft}
      onChange={setDraft}
      onClose={close}
      // Speichern schließt (Outlook); der neue Eintrag steht im Raster, kein zweites Popup (#298)
      onCreated={(id) => {
        const event = !!eventById(getState(), id);
        close();
        if (event) toast(tr("common.eventCreated"), { label: tr("common.undo"), run: undoThis() });
      }}
      mobile={mobile}
      defaultProjectId={projectId ?? s.timerMemory?.projectId}
    />
  ) : kind === "event" && !windowed ? (
    <EventDetail key={item} s={s} ev={eventById(s, item)!} onClose={close} mobile={mobile} />
  ) : kind === "activity" ? (
    <ActivityDetail key={item} s={s} id={item!} onClose={close} mobile={mobile} onSelect={select} />
  ) : kind === "work" ? (
    <WorkDetail key={item} s={s} id={item!} onClose={close} mobile={mobile} onSelect={select} onDraft={openDraft} now={now} />
  ) : null;

  const side = (
    <Side
      s={s}
      ctx={ctx}
      projectId={projectId}
      layers={layers}
      setLayers={setLayers}
      mini={mini}
      setMini={setMini}
      cursor={cursor}
      view={view}
      range={range}
      onPick={goto}
      now={now}
      visiblePeople={visiblePeople}
    />
  );

  // Termin/Zeiteintrag = Objekt, das man bearbeitet und wieder schließt → Center Peek; ←/→ blättert durch die sichtbaren Einträge
  const order = blocks.filter((b) => !isFreeBusy(b)).sort((a, b) => a.start - b.start || a.end - b.end).map((b) => b.id);
  const popup = detail && (
    <CenterPeek
      label={draft ? tr("calendar.newEntry") : kind === "event" ? tr("common.event") : kind === "activity" ? tr("common.activity") : tr("common.workingTime")}
      className="is-compact"
      onClose={close}
      index={draft ? -1 : order.indexOf(item!)}
      count={draft ? 0 : order.length}
      onStep={(dir) => {
        const next = stepIn(order, item ?? undefined, dir);
        if (next) select(next);
      }}
    >
      {detail}
    </CenterPeek>
  );

  // ---------------------------------------------------------------- Handy (Etappe 3)
  function mobileView() {
    const selected = picked ?? cursor;
    const pick = (d: Date) => {
      if (view === "agenda" && d >= range.from && d < range.to) return setPicked(startOfDay(d));
      setPicked(null);
      goto(d);
    };
    const stepWeek = (dir: number) => (setPicked(null), goto(addDays(cursor, 7 * dir)));
    const stepMonth = (dir: -1 | 1) => (setPicked(null), goto(new Date(cursor.getFullYear(), cursor.getMonth() + dir, Math.min(cursor.getDate(), 28))));
    const ev = kind === "event" && item ? eventById(s, item) : undefined;
    const moveEv = moving ? eventById(s, moving) : undefined;
    const mainEl =
      view === "agenda" ? (
        <MobileAgenda s={s} days={range.days} blocks={blocks} now={now} multiUser={multiUser} inProject={ctx === "project"} onSelect={select} daySum={daySum} scrollTo={picked} />
      ) : view === "month" ? (
        <MobileMonth s={s} cursor={cursor} now={now} blocks={blocks} marks={stripMarks} multiUser={multiUser} inProject={ctx === "project"} onPick={(d) => goto(d)} onSelect={select} onMonth={stepMonth} daySum={daySum} />
      ) : (
        <TimeGrid
          s={s}
          lanes={lanes}
          blocks={blocks}
          now={now}
          selectedId={item}
          draft={draft}
          split={split}
          onSelect={select}
          onDraft={openDraft}
          onDay={(d) => (goto(d), setView({ v: "day" }))}
          daySum={daySum}
          scrollKey={`${view}:${dayKey(range.from)}:${ctx}`}
          inProject={ctx === "project"}
          liftable
          liftText={{ move: tr("mobil3.releaseToMove"), resize: tr("mobil3.releaseToResize"), lifted: tr("mobil3.liftedHint"), done: tr("mobil3.endLift") }}
        />
      );
    // Termin: Leseblatt (Bearbeiten öffnet das Formular); neuer Termin: halbhohes Blatt (Weitere Angaben → Formular)
    const sheet =
      draft && !fullDraft ? (
        <NewEventSheet
          key={`${draft.start.getTime()}`}
          s={s}
          draft={draft}
          ctxProjectId={projectId}
          onChange={setDraft}
          onClose={close}
          onCreated={() => {
            setDraft(null);
            toast(tr("common.eventCreated"), { label: tr("common.undo"), run: undoThis() });
          }}
          onMore={(d) => (setDraft(d), setFullDraft(true))}
        />
      ) : ev && !editing ? (
        <EventSheet key={ev.id} s={s} ev={ev} onClose={close} onEdit={() => setEditing(true)} menu={() => mobileEventEntries(ev.id)} />
      ) : null;
    return (
      <div className={`view cal-view is-mobile is-${view}`}>
        <MobileBar
          cursor={view === "agenda" ? selected : cursor}
          now={now}
          view={view}
          views={mobileViews}
          monthOpen={monthOpen}
          onMonth={() => view !== "month" && setMonthOpen(!monthOpen)}
          onView={(v) => (setPicked(null), setMonthOpen(false), setView({ v }))}
          onToday={() => (setPicked(null), goto(new Date()))}
          onLayers={() => setLayersOpen(true)}
          menuExtra={outlookEntries}
        />
        {view !== "month" && <WeekStrip cursor={selected} selected={selected} now={now} marks={stripMarks} open={monthOpen} onPick={(d) => (pick(d), setMonthOpen(false))} onStep={stepWeek} onToggle={() => setMonthOpen(!monthOpen)} onMonth={stepMonth} />}
        <div className="cal-main" ref={mainRef} onContextMenu={onCalMenu} {...swipe}>
          {mainEl}
        </div>
        <Fab label={tr("mobil3.newEvent")} onClick={() => newEvent("event")} />
        {calMenu.element}
        {sheet ?? popup}
        {moveEv && (
          <TimeSheet
            title={tr("mobil3.moveEvent", { title: moveEv.title })}
            start={new Date(moveEv.start)}
            end={new Date(moveEv.end)}
            onClose={() => setMoving(null)}
            onDone={(a, b) => commitTimes("event", moveEv.id, a, b)}
          />
        )}
        {layersOpen && (
          <Sheet label={tr("mobil3.layers")} onClose={() => setLayersOpen(false)} head={<div className="bw-asheet-head"><h2 className="bw-asheet-title">{tr("mobil3.layers")}</h2></div>} className="cal-layers-sheet">
            <Side s={s} ctx={ctx} projectId={projectId} layers={layers} setLayers={setLayers} mini={mini} setMini={setMini} cursor={cursor} view={view} range={range} onPick={goto} now={now} visiblePeople={visiblePeople} noMini />
          </Sheet>
        )}
      </div>
    );
  }
  if (mobile) return mobileView();

  return (
    <div className="view cal-view">
      {toolbar}
      <Panes>
        {sideShown && (
          <>
            <Pane width={sideW} label={tr("common.calendar")} className="cal-side-pane">
              <div className="app-pane-body">{side}</div>
            </Pane>
            <Divider label={tr("calendar.calendarListWidth")} value={sideW} min={208} max={360} onChange={setSideW} onReset={resetSideW} />
          </>
        )}
        <Pane label={tr("common.calendar")}>
          <div className="cal-main" ref={mainRef} onContextMenu={onCalMenu}>
            {main}
          </div>
        </Pane>
      </Panes>
      {calMenu.element}
      {popup}
    </div>
  );
}

// ---------------------------------------------------------------- linke Spalte

function Side(props: {
  s: State;
  ctx: Ctx;
  projectId: ID | null;
  layers: Layers;
  setLayers: (l: Layers) => void;
  mini: Date;
  setMini: (d: Date) => void;
  cursor: Date;
  view: CalView;
  range: { from: Date; to: Date };
  onPick: (d: Date) => void;
  now: Date;
  visiblePeople: ID[];
  /** Handy: im Ebenen-Blatt ohne Minimonat (den zeigt der Wochenstreifen) */
  noMini?: boolean;
}) {
  const { s, ctx, layers, setLayers } = props;
  const marks = useMemo(() => {
    const from = startOfWeek(startOfMonth(props.mini));
    const to = addDays(from, 42);
    const set = new Set<string>();
    for (const b of collectBlocks(s, ctx, props.projectId, { ...layers, work: false }, from, to, props.now)) for (const d of touchedDays(b.start, b.end, 60)) set.add(dayKey(d));
    return set;
  }, [s, ctx, props.projectId, layers, props.mini, props.now]);
  const toggle = (k: "events" | "work" | "acts") => setLayers({ ...layers, [k]: !layers[k] });
  const togglePerson = (id: ID) => {
    const on = !layers.people.includes(id);
    setLayers({ ...layers, people: on ? [...layers.people, id] : layers.people.filter((x) => x !== id) });
    // Echt: Einblenden bindet den Kalender ein (wird beim nächsten Abgleich geladen), statt still leer zu bleiben
    if (on && ctx === "personal" && getMode() !== "demo" && !resolvePersonIds(s, s.personalSetup?.[s.me]?.calendarIds ?? []).includes(id)) {
      mutate(tr("onboarding.calendarIncluded"), (d) => toggleCalendar(d, id, true));
      toast(tr("termine.calendarLoadsNext"));
    }
  };
  // Kollegen-Kalender: Freigabe-Status aus dem letzten Abgleich (nur echter Modus)
  const access = (id: ID): "denied" | "read" | "pending" | null => {
    if (getMode() === "demo") return null;
    const a = s.graph?.calendarAccess?.[id];
    if (a === "denied" || a === "read") return a;
    // eben eingeblendet: die Live-Prüfung (Prüfstelle) weiß es vor dem Abgleich
    const email = s.people.find((p) => p.id === id)?.email;
    const r = email ? msPruefung(s, msId("kalender", email)) : undefined;
    if (!a && r && !r.ok && !r.temp) return "denied";
    return layers.people.includes(id) && !a ? "pending" : null;
  };
  const askShare = (name: string, email: string) =>
    openAppLink(`mailto:${encodeURIComponent(email)}?subject=${encodeURIComponent(tr("termine.shareSubject"))}&body=${encodeURIComponent(tr("termine.shareBody", { name: name.split(" ")[0] ?? name }))}`);
  const row = (label: React.ReactNode, on: boolean, onChange: () => void, key: string, icon?: React.ReactNode) => (
    <label key={key} className="cal-cal-row">
      <Checkbox checked={on} label={typeof label === "string" ? label : key} onChange={onChange} />
      {icon}
      <span className="app-ellipsis">{label}</span>
    </label>
  );
  // Konten ohne Exchange-Postfach (Cloud-Admin u. ä.) haben keinen Kalender: nicht anbieten (#203)
  const others = s.people.filter((p) => p.id !== s.me && !ohnePostfach(s, p.email));
  // „nicht freigegeben“ ist nie für immer: fällige Fehlschläge und eben eingeblendete Kalender still prüfen (gedrosselt);
  // nie geprüfte einmal, damit Konten ohne Postfach gar nicht erst als Kalender dastehen (echter Modus)
  const unchecked = getMode() === "demo" ? [] : others.filter((p) => p.email && !msPruefung(s, msId("kalender", p.email))).slice(0, 20);
  const deniedIds = [...others.filter((p) => p.email && (access(p.id) === "denied" || access(p.id) === "pending")), ...unchecked].map((p) => msId("kalender", p.email));
  useEffect(() => {
    if (deniedIds.length) void nachpruefen(deniedIds);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deniedIds.join(",")]);
  const me = s.people.find((p) => p.id === s.me);
  const colors = calendarColors(s);
  const weekFrom = startOfWeek(props.cursor);
  const weekTo = addDays(weekFrom, 7);
  const sumUsers = ctx === "personal" ? [s.me] : props.visiblePeople;
  const sum = timeSummary(s, weekFrom, weekTo, sumUsers, props.now, props.projectId ?? undefined);

  return (
    <div className="cal-side">
      {!props.noMini && <MiniMonth month={props.mini} onMonth={props.setMini} selected={props.cursor} onPick={props.onPick} range={props.view === "week" ? { from: weekFrom, to: weekTo } : null} marks={marks} weeks />}
      {ctx === "personal" && (
        <>
          <h4 className="cal-side-head">{tr("calendar.myCalendars")}</h4>
          {row(tr("common.events"), layers.events, () => toggle("events"), "events", me ? <PersonSwatch s={s} p={me} /> : <span className="cal-swatch is-event" />)}
          {row(tr("common.workingTime"), layers.work, () => toggle("work"), "work", <span className="cal-swatch is-work" />)}
          {row(tr("calendar.activities"), layers.acts, () => toggle("acts"), "acts", <span className="cal-swatch is-activity" />)}
          <h4 className="cal-side-head">{tr("calendar.colleagues")}</h4>
          {others.map((p) => (
            <ColleagueCalendar key={p.id} s={s} p={p} access={access(p.id)} on={layers.people.includes(p.id)} onToggle={() => togglePerson(p.id)} onAsk={() => askShare(p.name, p.email)} />
          ))}
        </>
      )}
      {ctx !== "personal" && (
        <>
          <h4 className="cal-side-head">{ctx === "project" ? tr("calendar.projectCalendars") : tr("common.show")}</h4>
          {row(ctx === "project" ? tr("calendar.projectEvents") : tr("common.events"), layers.events, () => toggle("events"), "events", <span className="cal-swatch is-event" />)}
          {ctx === "company" && row(tr("common.workingTime"), layers.work, () => toggle("work"), "work", <span className="cal-swatch is-work" />)}
          {row(ctx === "project" ? tr("calendar.projectActivities") : tr("calendar.activities"), layers.acts, () => toggle("acts"), "acts", <span className="cal-swatch is-activity" />)}
          <h4 className="cal-side-head">
            {tr("common.employees")}
            <button type="button" className="cal-side-link" onClick={() => setLayers({ ...layers, people: layers.people.length === s.people.length ? [s.me] : s.people.map((p) => p.id) })}>
              {layers.people.length === s.people.length ? tr("calendar.onlyMe") : tr("common.all")}
            </button>
          </h4>
          {s.people.map((p) => row(p.id === s.me ? `${p.name} (ich)` : p.name, layers.people.includes(p.id), () => togglePerson(p.id), p.id, <PersonSwatch s={s} p={p} />))}
          <div className="cal-side-seg">
            <Segments
              label={tr("common.display")}
              value={layers.split ? "split" : "overlay"}
              onChange={(v) => setLayers({ ...layers, split: v === "split" })}
              options={[
                { value: "overlay", label: tr("calendar.overlay") },
                { value: "split", label: tr("calendar.sideBySide") },
              ]}
            />
          </div>
        </>
      )}
      <div className="cal-week">
        <h4 className="cal-side-head">
          {tr("calendar.w")} {isoWeek(weekFrom)}
          <span className="app-num">{fmtDuration(ctx === "project" ? sum.assigned : sum.work)}</span>
        </h4>
        {ctx === "personal" && (
          <>
            {sum.byProject.map((x) => {
              const p = projectOf(s, x.projectId);
              return (
                <div key={x.projectId} className="cal-week-row">
                  {p && <ProjectIcon project={p} size={13} />}
                  <span className="app-ellipsis">{p?.name}</span>
                  <span className="app-num">{fmtDuration(x.ms)}</span>
                </div>
              );
            })}
            {sum.unassigned > 60_000 && (
              <div className="cal-week-row is-muted">
                <span className="cal-week-pad" />
                <span className="app-ellipsis">{tr("common.unassigned")}</span>
                <span className="app-num">{fmtDuration(sum.unassigned)}</span>
              </div>
            )}
          </>
        )}
        {ctx !== "personal" &&
          sum.byUser
            .filter((u) => (ctx === "project" ? u.assigned : u.work) > 0)
            .map((u) => {
              const p = s.people.find((x) => x.id === u.userId);
              return (
                <div key={u.userId} className="cal-week-row">
                  <Avatar person={p} size={16} title={false} color={p ? colors.get(p.id)?.color : undefined} />
                  <span className="app-ellipsis">{p?.name}</span>
                  <span className="app-num">{fmtDuration(ctx === "project" ? u.assigned : u.work)}</span>
                </div>
              );
            })}
      </div>
    </div>
  );
}

/**
 * Kollegenkalender in der Kalenderleiste (#203, wie geteilte Kalender in Outlook): Name mit kleinem Statuszeichen
 * (Tooltip: Grund und Microsoft-Meldung), „Neu prüfen“ und „Um Freigabe bitten“ im Kontextmenü bzw. über „…“ beim
 * Überfahren – keine Textzeilen unter dem Namen.
 */
function ColleagueCalendar({ s, p, access, on, onToggle, onAsk }: { s: State; p: Person; access: "denied" | "read" | "pending" | null; on: boolean; onToggle: () => void; onAsk: () => void }) {
  const m = useMenu();
  const id = msId("kalender", p.email);
  const lauf = useLauf(id);
  const r = msPruefung(s, id);
  const grund = r ? msGrund("kalender", r) : null;
  const busy = lauf?.state === "busy";
  const status: { icon: React.ReactNode; tip: string; cls: string } | null = busy
    ? { icon: <RefreshCw size={13} />, tip: tr("ms.checking"), cls: "is-checking" }
    : access === "denied"
      ? grund === "nurFreiGebucht" || grund === "nurTitel"
        ? { icon: <CalendarClock size={13} />, tip: msMeldung(id, r, s) ?? grundKurz(id, r) ?? tr("termine.notShared"), cls: "is-freebusy" }
        : { icon: <Lock size={13} />, tip: msMeldung(id, r, s) ?? grundKurz(id, r) ?? tr("termine.notShared"), cls: "is-denied" }
      : access === "read"
        ? { icon: <Eye size={13} />, tip: tr("termine.readOnlyShort"), cls: "is-read" }
        : access === "pending"
          ? { icon: <Hourglass size={13} />, tip: tr("termine.calendarLoadsNext"), cls: "is-pending" }
          : null;
  const entries = (): MenuEntry[] => [
    { label: tr("ms.recheck"), icon: <RefreshCw size={16} />, onSelect: () => void neuPruefen([id], { laut: true }) },
    ...(access === "denied" ? [{ label: tr("planung.askShare"), icon: <Send size={16} />, opens: true, onSelect: onAsk }] : []),
  ];
  const actions = access === "denied" || access === "pending";
  return (
    <div
      className={`cal-cal-person${actions ? " has-actions" : ""}`}
      onContextMenu={(e) => {
        if (!actions) return;
        e.preventDefault();
        m.openAt(e, entries, p.name);
      }}
    >
      <label className="cal-cal-row">
        <Checkbox checked={on} label={p.name} onChange={onToggle} />
        <PersonSwatch s={s} p={p} />
        <span className="app-ellipsis">{p.name}</span>
        {status && (
          <span className={`cal-cal-state ${status.cls}`} data-tip={status.tip} aria-label={status.tip} role="img">
            {status.icon}
          </span>
        )}
      </label>
      {actions && <IconBtn className="cal-cal-more" small label={tr("planung.calendarActions", { name: p.name })} icon={<MoreHorizontal size={15} />} onClick={(e) => m.openBelow(e.currentTarget, entries, p.name)} popup="menu" />}
      {m.element}
    </div>
  );
}

/** Personenfarbe in der Kalenderleiste: zeigt Farbe und Herkunft, Klick wählt eine eigene (persönlich gespeichert) */
function PersonSwatch({ s, p }: { s: State; p: Person }) {
  const m = useMenu();
  const c = calendarColors(s).get(p.id);
  const source = c?.source === "chosen" ? tr("termine.colorChosen") : c?.source === "outlook" ? tr("termine.colorOutlook") : tr("termine.colorAuto");
  return (
    <>
      <button
        type="button"
        className="cal-person-swatch"
        aria-label={tr("termine.colorOf", { name: p.name })}
        data-tip={`${tr("termine.colorOf", { name: p.name })} · ${source}`}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          m.openBelow(
            e.currentTarget,
            [
              ...PERSON_PALETTE.map((color) => ({
                label: TASK_COLORS.find((x) => x.color === color)?.label ?? color,
                icon: <ColorDot color={color} size={12} />,
                checked: c?.source === "chosen" && c.color === color ? true : undefined,
                onSelect: () => mutate(tr("termine.colorChanged"), (d) => setPersonColor(d, p.id, color)),
              })),
              "divider",
              { label: p.calendarColor ? tr("termine.colorFromOutlook") : tr("termine.colorAutomatic"), checked: c?.source !== "chosen" ? true : undefined, onSelect: () => mutate(tr("termine.colorChanged"), (d) => setPersonColor(d, p.id, undefined)) },
            ],
            tr("termine.colorOf", { name: p.name }),
          );
        }}
      >
        <Avatar person={p} size={18} title={false} color={c?.color} />
      </button>
      {m.element}
    </>
  );
}
