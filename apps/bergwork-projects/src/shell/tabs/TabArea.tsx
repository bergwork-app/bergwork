// Tab-Leiste ganz rechts und Tab-Fläche neben der Hauptansicht (interne Notiz fenster-tabs-konzept,
// Variante A). Rückmeldung 23.11.2026: ab mehreren Tabs eine Leiste am rechten Rand, nur Symbole, beim Überfahren mit
// Titel; das Hauptfeld teilt sich dann in zwei, links bleibt alles gleich; erst ein herausgezogener Tab wird ein
// eigenes Fenster. Sie öffnet sich zur Seite statt über dem Inhalt und trägt die Farbe des Rahmens.
// 24.11.: Tabs nicht in der Mitte.
//
// - Leiste: Rahmenfläche (`--ui-bg-chrome`) ohne Schatten, 48 px, nur Symbole; voller Name im Tooltip, beim Überfahren
//   ein kleines × an der Kachel (Rückmeldung 26.11. #212: nicht mehr aufklappen beim Überfahren). Nur mit der Tastatur
//   (F6) klappt sie auf 232 px auf und nimmt den Platz der Tab-Fläche; die Hauptansicht links behält ihre Breite.
// - Hauptansicht und Tab: zwei Seitenkarten, dazwischen der Teiler (Anteil je Gerät, Doppelklick: halb/halb). Unter
//   2 × 420 px eine Seite zur Zeit; die Leiste bekommt dann oben das Symbol der Hauptansicht.
// - Gezeichnet wird nur der aktive Tab (store/tabs.ts); die Ansicht ist dieselbe wie links (features/registry.tsx),
//   auf demselben Store, mit eigener Navigation (store/nav.ts `PaneProvider`).
// - Tab ziehen: in der Leiste umordnen; 32 px links neben der Leiste herausziehen = eigenes Fenster (Desktop-App,
//   platform/fenster.ts wie bisher). Projekte auf die Leiste ziehen öffnet sie als Tab; Dateien, Mails, Aufgaben
//   federn über einem Tab (1 s) und werden in seiner Fläche abgelegt.

import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { nachladen } from "../../ui/nachladen";
import type { ID, Project, Scope, State } from "../../domain/types";
import { getState, useSelect } from "../../store/store";
import { PaneProvider, PaneSlackProvider, parseNav, setMainSlack, TAB_LABEL, THIS_PC_ITEM, getActivePane, getListFilter, navigate, setActivePane, useActivePane, useNav, useNavContext, type Nav } from "../../store/nav";
import {
  activateTab,
  closeOtherTabs,
  closeTab,
  cycleTab,
  detachTab,
  getTabs,
  moveTab,
  nthTab,
  openTab,
  paneOf,
  pruneTabs,
  reopenClosedTab,
  setTabsRatio,
  showSide,
  tabBack,
  useTabs,
  type Tab,
} from "../../store/tabs";
import { VIEWS } from "../../features/registry";
import { PageHeader } from "../PageHeader";
import { ErrorBoundary } from "../Fault";
import { Divider, usePaneSize } from "../../ui/panes";
import { Avatar, IconBtn, ProjectIcon, projectColor } from "../../ui/primitives";
import { dragImageOnly, setDropFocus, useDrag, useDropZone, type DropAction } from "../../ui/dnd";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { copyText, viewLink } from "../../ui/clipboard";
import { toast } from "../../store/ui";
import { Building2, Copy, Folder, HardDrive, Monitor, PanelLeft, PanelRight, PanelRightClose, PanelRightOpen, SquareArrowOutUpRight, X } from "../../ui/icons";
import { canOpenWindows } from "../../platform/fenster";
import { nodeById, rootById, rootLabel } from "../../domain/files";
import { openCountOf, scopeTitle } from "../../domain/selectors";
import { openActivity } from "../../domain/time";
import { t } from "../../i18n";
import { useNoticeRefs } from "../noticeBadge";
import { NoticeFlag } from "../NoticeFlag";
import { flaggedAt } from "../../domain/notice-flags";
import { kbd } from "../../i18n/keys";
import { overlayOpen } from "../../ui/keys";
import { ViewSurfaceProvider, useViewPref } from "../../ui/ansicht";
import "./tabs.css";
import "../../i18n/laufwerke";

// Eigenschaften-Panel (zieht Vorlagen-Logik mit): erst laden, wenn es offen ist
const ProjectPeek = nachladen("eigenschaften", () => import("../ProjectPeek").then((m) => ({ default: m.ProjectPeek })));

const RAIL_W = 48;
const RAIL_OPEN_W = 232;
const GAP = 8;
const MIN_SIDE = 420;
const TEAR_PX = 32;
/** Kennzeichen eines gezogenen Tabs (natives Ziehen; nur die Tab-Leiste nimmt es) */
const TAB_TYPE = "application/x-bergwork-tab";

// ---------------------------------------------------------------- Titel, Symbol, Zahl eines Tabs

type Glyph = "project" | "me" | "company" | "folder" | "drive" | "pc";
interface TabInfo {
  title: string;
  sub: string;
  glyph: Glyph;
  color: string;
  project?: Pick<Project, "id" | "icon" | "iconColor" | "emoji">;
  count: number;
  runs: boolean;
}

function placeInfo(s: State, nav: Pick<Nav, "scope" | "projectId">): Pick<TabInfo, "title" | "glyph" | "color" | "project" | "count" | "runs"> {
  if (nav.projectId) {
    const p = s.projects.find((x) => x.id === nav.projectId);
    return {
      title: p?.name ?? "",
      glyph: "project",
      color: p ? projectColor(p) : "grey",
      project: p ? { id: p.id, icon: p.icon, iconColor: p.iconColor, emoji: p.emoji } : undefined,
      count: p ? openCountOf(s, p.id, nav.scope).total : 0,
      runs: !!p && openActivity(s)?.projectId === p.id,
    };
  }
  return { title: scopeTitle(s, nav.scope), glyph: nav.scope === "company" ? "company" : "me", color: nav.scope === "company" ? "orange" : "grey", count: 0, runs: false };
}

/** Titel und Symbol eines Tabs: ganzer Ort → Ort und offener Reiter; Ordner-Tab → gezeigter Ordner und Ort (Konzept 2.4, 2.8, 3.11) */
export function tabInfo(s: State, tab: Tab): TabInfo {
  const place = placeInfo(s, tab.nav);
  if (tab.kind === "place" || tab.nav.tab !== "files" || !tab.nav.item) return { ...place, sub: TAB_LABEL[tab.nav.tab] };
  const item = tab.nav.item;
  if (item === THIS_PC_ITEM) return { ...place, title: t("drives.thisPc"), sub: place.title, glyph: "pc" };
  const root = rootById(s, item);
  if (root) return { ...place, title: rootLabel(s, root), sub: place.title, glyph: root.drive ? "drive" : "folder" };
  const node = nodeById(s, item);
  const folder = node?.kind === "folder" ? node : nodeById(s, node?.parentId);
  if (folder) return { ...place, title: folder.name, sub: place.title, glyph: "folder" };
  const nodeRoot = node ? rootById(s, node.rootId) : undefined;
  return nodeRoot ? { ...place, title: rootLabel(s, nodeRoot), sub: place.title, glyph: nodeRoot.drive ? "drive" : "folder" } : { ...place, sub: TAB_LABEL[tab.nav.tab] };
}

function Tile({ info, size = 26 }: { info: Pick<TabInfo, "glyph" | "color" | "project">; size?: number }) {
  const s = getState();
  if (info.glyph === "me") {
    const me = s.people.find((p) => p.id === s.me);
    return <Avatar person={me} size={size - 2} title={false} />;
  }
  const icon =
    info.glyph === "project" && info.project ? (
      <ProjectIcon project={info.project} size={size >= 24 ? 16 : 14} />
    ) : info.glyph === "company" ? (
      <Building2 size={15} />
    ) : info.glyph === "pc" ? (
      <Monitor size={15} />
    ) : info.glyph === "drive" ? (
      <HardDrive size={15} />
    ) : (
      <Folder size={15} />
    );
  return (
    <span className="tabs-tile" style={{ ["--pc" as string]: `var(--tc-${info.color})`, width: size, height: size }}>
      {icon}
    </span>
  );
}

/** Tab schließen mit „Rückgängig“ (Konzept 2.9) */
function closeWithUndo(id: string) {
  const s = getState();
  const tab = closeTab(id);
  if (tab) toast(t("tabs.closed", { name: tabInfo(s, tab).title }), { label: t("common.undo"), run: () => void reopenClosedTab(tab.id) });
}

// ---------------------------------------------------------------- Fläche und Leiste

export default function TabArea() {
  const st = useTabs();
  const drag = useDrag();
  const focus = useActivePane();
  const has = st.tabs.length > 0;
  const tab = st.tabs.find((x) => x.id === st.active) ?? st.tabs[0];
  const railRef = useRef<HTMLElement | null>(null);
  /** Arbeitsfläche, an der die Anordnung hängt (zum Zurücknehmen beim Abbauen) */
  const wsRef = useRef<HTMLElement | null>(null);
  const [avail, setAvail] = useState(0);
  const narrow = has && avail > 0 && avail < 2 * MIN_SIDE;
  // Tab-Seite eingeklappt (Rückmeldung 24.11.: zugeklappt, der Tab bleibt aber bestehen): links volle Breite, die Tabs
  // bleiben in der Leiste. Derselbe gemerkte Zustand wie „Hauptansicht gezeigt“ im schmalen Fenster (store/tabs.ts `shown`)
  const collapsed = has && !narrow && st.shown === "main";
  // Aufgeklappte Leiste nimmt der gezeigten Seite Platz; die behält die Anordnung ihrer zugeklappten Breite (2.7c)
  const [railOpen, setRailOpen] = useState(false);
  const mainShown = !has || collapsed || (narrow && st.shown === "main");
  const tabSlack = railOpen && !mainShown ? RAIL_OPEN_W - RAIL_W : 0;
  useEffect(() => {
    setMainSlack(railOpen && mainShown ? RAIL_OPEN_W - RAIL_W : 0);
    return () => setMainSlack(0);
  }, [railOpen, mainShown]);
  const leftW = Math.round(Math.max(MIN_SIDE, Math.min(avail - MIN_SIDE, st.ratio * avail)));

  // Platz für beide Seiten: Arbeitsfläche ohne Projektleiste, Leiste (zugeklappt) und Fuge
  useLayoutEffect(() => {
    const ws = railRef.current?.parentElement;
    if (!ws) return;
    // Projektleiste und ihr Teiler stehen vor der Hauptansicht (die schmal ausgeblendet sein kann, also nicht messen)
    const measure = () => {
      let start = 0;
      for (const el of Array.from(ws.children) as HTMLElement[]) {
        if (el.classList.contains("main")) break;
        start += el.getBoundingClientRect().width;
      }
      setAvail(Math.max(0, ws.clientWidth - start - RAIL_W - GAP));
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(ws);
    const sidebar = ws.querySelector(":scope > .sidebar-slot");
    if (sidebar) ro.observe(sidebar);
    return () => ro.disconnect();
  }, []);

  // Anordnung an der Arbeitsfläche (die Hauptansicht gehört App.tsx): Breite links, schmal, gezeigte Seite, Fokus
  useLayoutEffect(() => {
    const ws = railRef.current?.parentElement;
    if (!ws) return;
    wsRef.current = ws;
    ws.classList.toggle("has-tabs", has && !collapsed);
    ws.classList.toggle("tabs-collapsed", collapsed);
    ws.classList.toggle("tabs-narrow", narrow);
    ws.classList.toggle("tabs-show-main", narrow && st.shown === "main");
    ws.classList.toggle("tabs-show-tab", narrow && st.shown !== "main");
    ws.classList.toggle("tabs-focus-tab", has && focus !== null);
    if (has && !narrow && !collapsed) ws.style.setProperty("--tabs-left-w", `${leftW}px`);
    else ws.style.removeProperty("--tabs-left-w");
  });
  // Letzter Tab zu → TabArea verschwindet (App.tsx TabsSlot): die Anordnung an der Arbeitsfläche zurücknehmen. Beim
  // Abbauen ist railRef schon geleert, darum die beim Anordnen gemerkte Arbeitsfläche (Rückmeldung 26.11.: nach dem
  // Schließen des letzten Tabs rückt die linke Seite nicht zurück)
  useLayoutEffect(
    () => () => {
      const ws = wsRef.current;
      ws?.classList.remove("has-tabs", "tabs-collapsed", "tabs-narrow", "tabs-show-main", "tabs-show-tab", "tabs-focus-tab");
      ws?.style.removeProperty("--tabs-left-w");
    },
    [],
  );

  // Fokus: Klick in eine Seite (Hauptansicht, Projektleiste, Titel- und Zeitleiste = links); Ablegen ebenso
  useEffect(() => {
    const pick = (el: Element | null) => {
      if (!el?.closest) return;
      const paneEl = el.closest<HTMLElement>("[data-pane]");
      if (paneEl) {
        const id = paneEl.dataset.pane!;
        if (getTabs().tabs.some((x) => x.id === id)) setActivePane(paneOf(id));
      } else if (el.closest(".workspace > .main, .sidebar-slot, .titlebar, .timebar")) setActivePane(null);
    };
    const onDown = (e: PointerEvent) => pick(e.target as Element);
    document.addEventListener("pointerdown", onDown, true);
    setDropFocus(pick);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      setDropFocus(null);
    };
  }, []);

  // Projekt gelöscht oder Zugriff weg: Tab schließt mit Hinweis (archivierte bleiben; Konzept 5.3)
  const projectIds = useSelect((s) => s.projects.map((p) => p.id).join("\n"));
  useEffect(() => {
    if (!projectIds) return;
    const s = getState();
    for (const gone of pruneTabs(new Set(projectIds.split("\n")))) toast(t("tabs.gone", { name: tabInfo(s, gone).title || TAB_LABEL[gone.nav.tab] }));
  }, [projectIds]);

  // Kürzel (Konzept 6): Strg W, Strg Umschalt T, Strg Tab, Strg 1 … 9, F6
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { tabs, active } = getTabs();
      const mod = e.ctrlKey || e.metaKey;
      const key = e.key.toLowerCase();
      if (mod && !e.altKey && key === "t" && e.shiftKey) {
        e.preventDefault();
        return void reopenClosedTab();
      }
      // nicht unter einem offenen Fenster, Menü oder Popover (dort gehören Strg Tab, Strg W … der Ebene)
      if (!tabs.length || overlayOpen()) return;
      if (mod && !e.altKey && !e.shiftKey && key === "w" && active) {
        e.preventDefault();
        return closeWithUndo(active);
      }
      if (mod && !e.altKey && e.key === "Tab") {
        e.preventDefault();
        return cycleTab(e.shiftKey ? -1 : 1);
      }
      if (mod && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)) {
        e.preventDefault();
        return nthTab(Number(e.key));
      }
      // Strg Alt B: Tab-Seite ein- bzw. aufklappen (wie die zweite Seitenleiste in VS Code)
      if (mod && e.altKey && !e.shiftKey && key === "b") {
        e.preventDefault();
        return toggleTabSide();
      }
      if (e.key === "F6" && !mod && !e.altKey) {
        e.preventDefault();
        cycleFocus(e.shiftKey ? -1 : 1);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const projectDrag = drag?.kind === "project";
  return (
    <>
      {has && !narrow && !collapsed && (
        <div className="tabs-gutter">
          <Divider label={t("tabs.split")} value={leftW} min={MIN_SIDE} max={Math.max(MIN_SIDE, avail - MIN_SIDE)} onChange={(v) => avail > 0 && setTabsRatio(v / avail)} onReset={() => setTabsRatio(0.5)} />
        </div>
      )}
      {has && tab && <TabPane key={tab.id} tab={tab} focused={focus?.id === tab.id} slack={tabSlack} />}
      <TabRail onOpenChange={setRailOpen} railRef={railRef} tabs={st.tabs} active={tab?.id ?? null} narrow={narrow} shown={st.shown} projectDrag={projectDrag} dragging={!!drag} />
    </>
  );
}

/** Tab-Seite ein- bzw. aufklappen (Strg Alt B, Rechtsklick in der Leiste); aufgeklappt mit dem aktiven Tab */
function toggleTabSide() {
  const { active, shown } = getTabs();
  if (shown === "main") {
    if (active) activateTab(active);
  } else showSide("main");
}

/** F6: Hauptansicht → Tab → Tab-Leiste → Hauptansicht (Umschalt rückwärts) */
function cycleFocus(step: 1 | -1) {
  const rail = document.querySelector<HTMLElement>(".tabs-rail");
  const inRail = !!rail?.contains(document.activeElement);
  const { active, shown } = getTabs();
  const current = inRail ? 2 : getActivePane() ? 1 : 0;
  const next = (current + step + 3) % 3;
  if (next === 2) return rail?.querySelector<HTMLElement>(".tabs-rail-tab.is-on, .tabs-rail-tab")?.focus();
  if (next === 1 && active) {
    activateTab(active);
    if (shown === "main") showSide("tab");
    return requestAnimationFrame(() => document.querySelector<HTMLElement>(".tabs-pane .tab[aria-selected='true']")?.focus());
  }
  showSide("main");
  requestAnimationFrame(() => document.querySelector<HTMLElement>(".workspace > .main:not(.tabs-pane) .tab[aria-selected='true']")?.focus());
}

// ---------------------------------------------------------------- Tab-Fläche

function TabPane({ tab, focused, slack }: { tab: Tab; focused: boolean; slack: number }) {
  const pane = paneOf(tab.id);
  return (
    <section
      className={`main tabs-pane${focused ? " is-focused" : ""}`}
      data-pane={tab.id}
      // Maustasten Zurück/Vor: Verlauf dieses Tabs (nicht der Hauptansicht; Konzept 3.11)
      onMouseDown={(e) => (e.button === 3 || e.button === 4) && e.preventDefault()}
      onMouseUp={(e) => {
        if (e.button !== 3 && e.button !== 4) return;
        e.preventDefault();
        tabBack(tab.id, e.button === 4);
      }}
    >
      {/* Bezugsbreite: Container `main` (Reiterbeschriftung …) und Breiten-Hooks rechnen mit der zugeklappten Leiste */}
      <div className="tabs-pane-ref" style={{ ["--tabs-slack" as string]: `${slack}px` }}>
        <PaneProvider value={pane}>
          {/* eigene Ansichtsfläche (ui/ansicht.ts): Sortierung, Spalten, Ansicht, Filter, Scroll gelten nur hier */}
          <ViewSurfaceProvider value={tab.id}>
            <PaneSlackProvider value={slack}>
              <PaneBody tab={tab} />
            </PaneSlackProvider>
          </ViewSurfaceProvider>
        </PaneProvider>
      </div>
    </section>
  );
}

function PaneBody({ tab }: { tab: Tab }) {
  const nav = useNav();
  const found = useSelect((s) => !nav.projectId || s.projects.some((p) => p.id === nav.projectId));
  const info = useSelect((s) => JSON.stringify(placeInfo(s, nav)));
  const place = JSON.parse(info) as ReturnType<typeof placeInfo>;
  const View = VIEWS[nav.tab];
  const windows = canOpenWindows();
  // Eigenschaften des Projekts im Tab gehören zu seiner Seite (Konzept 3.12), offen/zu und Breite je Ansichtsfläche
  const [peek, setPeek] = useViewPref<boolean>("tabs:props-peek", false);
  const [peekW, setPeekW, resetPeekW] = usePaneSize("props-peek", 360, 300, 640);
  const showPeek = found && !!nav.projectId && peek;
  return (
    <>
      <PageHeader
        lead={
          <span className="tabs-place" data-tip={place.title}>
            <Tile info={place} size={24} />
            <span className="tabs-place-name app-ellipsis">{place.title}</span>
          </span>
        }
        actions={
          <>
            {nav.projectId && <IconBtn label={t("common.properties")} icon={<PanelRight size={18} />} on={peek} onClick={() => setPeek(!peek)} />}
            {windows && <IconBtn label={t("fenster.open")} icon={<SquareArrowOutUpRight size={17} />} onClick={() => void detachTab(tab.id)} />}
            <IconBtn label={t("tabs.close")} shortcut={kbd("Mod W")} icon={<X size={18} />} onClick={() => closeWithUndo(tab.id)} />
          </>
        }
      />
      <div className="main-body">
        <div className="view" key={`${nav.scope}:${nav.projectId}:${nav.tab}`}>
          {found ? (
            <ErrorBoundary where={`tab:${nav.tab}`} inline>
              <View scope={nav.scope} projectId={nav.projectId} item={nav.item} />
            </ErrorBoundary>
          ) : (
            <div className="app-empty">{t("common.projectNotFound")}</div>
          )}
        </div>
        {showPeek && (
          <>
            <Divider label={t("common.properties")} side="end" value={peekW} min={300} max={640} onChange={setPeekW} onReset={resetPeekW} />
            <div className="peek-slot" style={{ width: peekW }}>
              <ProjectPeek projectId={nav.projectId!} onClose={() => setPeek(false)} />
            </div>
          </>
        )}
      </div>
    </>
  );
}

// ---------------------------------------------------------------- Tab-Leiste

interface RailDrag {
  id: string;
  mode: "order" | "out";
  x: number;
  y: number;
  /** Einfügestelle (Index ohne den gezogenen Tab) */
  index: number;
}

function TabRail(props: { onOpenChange: (open: boolean) => void; railRef: React.MutableRefObject<HTMLElement | null>; tabs: Tab[]; active: string | null; narrow: boolean; shown: "main" | "tab"; projectDrag: boolean; dragging: boolean }) {
  const { tabs } = props;
  // Aufgeklappt (Titel neben den Symbolen) nur mit der Tastatur (F6 in die Leiste). Überfahren klappt nicht auf
  // (Rückmeldung 26.11. #212: die Tab-Leiste nicht beim Darüberfahren aufklappen, der volle Name steht im Tooltip): der volle Name
  // steht im Tooltip, das × erscheint beim Überfahren an der Kachel (wie Firefox' eingeklappte vertikale Tabs)
  const [open, setOpen] = useState(false);
  useEffect(() => props.onOpenChange(open), [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const [railDrag, setRailDrag] = useState<RailDrag | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  /** gezogener Tab (natives Ziehen): abgelegt in der Leiste? letzte Lage im Fenster (dragover) */
  const dragged = useRef<{ id: string; dropped: boolean; last: { x: number; y: number; at: number } | null } | null>(null);
  const trackOff = useRef<(() => void) | null>(null);
  const menu = useMenu();
  const main = useNavContext();
  const infos = useSelect((s) => JSON.stringify(tabs.map((x) => tabInfo(s, x))));
  // ! am Tab, wenn im Projekt bzw. Bereich des Tabs ein offener Eintrag liegt (#262; dort wechselt man die Reiter selbst)
  const refs = useNoticeRefs();
  const placeOf = (tab: Tab) => ({ projectId: tab.nav.projectId, scope: tab.nav.scope === "company" ? ("company" as const) : ("personal" as const) });
  const info = useMemo(() => JSON.parse(infos) as TabInfo[], [infos]);
  const mainInfo = useSelect((s) => JSON.stringify(placeInfo(s, main)));


  // Projekte auf die Leiste ziehen: als Tab an der Stelle, wo man loslässt (1.6); andere Zugarten federn auf einen Tab (4.4)
  const insertIndex = (y: number) => {
    const rows = Array.from(listRef.current?.querySelectorAll<HTMLElement>(".tabs-rail-tab[data-tab-id]") ?? []);
    return rows.filter((r) => {
      const b = r.getBoundingClientRect();
      return b.top + b.height / 2 < y;
    }).length;
  };
  const zone = useDropZone<HTMLElement>({
    projects: true,
    resolve: (target, p, pt): DropAction | null => {
      if (p.kind === "project") {
        const item = p.items[0];
        if (!item) return null;
        // eigenes Fenster, wieder hineingezogen: sein Ort mit Reiter und Auswahl (store/fenster-andocken.ts)
        const from = item.hash ? parseNav(item.hash) : null;
        const where: { scope: Scope; projectId: ID | null } = from ? { scope: from.scope, projectId: from.projectId } : item.id.startsWith("bereich:") ? { scope: item.id.slice(8) === "company" ? "company" : "personal", projectId: null } : { scope: getListFilter(), projectId: item.id };
        return { key: "tabs-rail", label: t("tabs.open"), el: props.railRef.current, run: () => void openTab(where, from ? { index: insertIndex(pt.y), tab: from.tab, item: from.item } : { index: insertIndex(pt.y), focus: false }) };
      }
      const row = target.closest<HTMLElement>(".tabs-rail-tab[data-tab-id]");
      const id = row?.dataset.tabId;
      if (!row || !id) return null;
      return { key: `tabs-rail:${id}`, label: row.getAttribute("aria-label") ?? "", el: row, spring: () => activateTab(id, false) };
    },
  });
  const setRail = (el: HTMLElement | null) => {
    props.railRef.current = el;
    zone(el);
  };

  // Tab ziehen (Rückmeldung 26.11. #215: „kann das nicht beim grabben so klein werden?“): natives Ziehen wie ein Browser-Tab –
  // am Zeiger hängt sofort eine kleine Karte (Symbol + Name), auch über den Fensterrand und auf einen zweiten
  // Bildschirm (das Betriebssystem zeichnet sie). In der Leiste: umordnen mit Einfügemarke. Losgelassen außerhalb des
  // Fensters bzw. links neben der Leiste (mehr als TEAR_PX): eigenes Fenster genau dort (Desktop-App; Lage aus dem
  // Zeiger in Rust, platform/fenster-lage.ts). Vorher: Zeiger-Ziehen mit 420 × 280 großem Geist nur innerhalb des
  // Fensters und Lage aus `screenX × devicePixelRatio` – auf einem Bildschirm mit anderer Skalierung daneben.
  const startDrag = (e: React.DragEvent, tab: Tab, title: string) => {
    if (railDrag) return;
    e.dataTransfer.effectAllowed = "move";
    try {
      e.dataTransfer.setData(TAB_TYPE, tab.id);
    } catch {
      /* nur Kennzeichen */
    }
    dragImageOnly(e, { kind: "tab", items: [{ kind: "tab", id: tab.id, title }] });
    dragged.current = { id: tab.id, dropped: false, last: null };
    const track = (ev: DragEvent) => {
      if (dragged.current) dragged.current.last = { x: ev.clientX, y: ev.clientY, at: Date.now() };
    };
    window.addEventListener("dragover", track, true);
    trackOff.current = () => window.removeEventListener("dragover", track, true);
    setRailDrag({ id: tab.id, mode: "order", x: e.clientX, y: e.clientY, index: insertIndex(e.clientY) });
  };
  const overRail = (e: React.DragEvent) => {
    if (!dragged.current) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const index = insertIndex(e.clientY);
    setRailDrag((cur) => (cur && cur.mode === "order" && cur.index === index ? cur : { id: dragged.current!.id, mode: "order", x: e.clientX, y: e.clientY, index }));
  };
  const leaveRail = (e: React.DragEvent) => {
    if (!dragged.current || e.currentTarget.contains(e.relatedTarget as Node | null)) return;
    setRailDrag((cur) => (cur ? { ...cur, mode: "out" } : cur));
  };
  const dropOnRail = (e: React.DragEvent) => {
    const d = dragged.current;
    if (!d) return;
    e.preventDefault();
    d.dropped = true;
    const index = insertIndex(e.clientY);
    const from = tabs.findIndex((x) => x.id === d.id);
    // `index` zählt die Zeilen über dem Zeiger, einschließlich der gezogenen: ohne sie zählen
    moveTab(d.id, index > from ? index - 1 : index);
  };
  const endDrag = (e: React.DragEvent) => {
    const d = dragged.current;
    dragged.current = null;
    trackOff.current?.();
    trackOff.current = null;
    setRailDrag(null);
    if (!d || d.dropped || !canOpenWindows()) return;
    // im Fenster losgelassen (letztes dragover gerade eben): nur links neben der Leiste wird es ein Fenster
    const left = props.railRef.current?.getBoundingClientRect().left ?? window.innerWidth;
    const inside = !!d.last && Date.now() - d.last.at < 300 && d.last.x >= 0 && d.last.y >= 0 && d.last.x < window.innerWidth && d.last.y < window.innerHeight;
    if (inside && d.last!.x >= left - TEAR_PX) return;
    // `at` nur als Rückfall: die Lage kommt aus dem Zeiger in Rust (platform/fenster.ts placeAtPointer)
    const scale = window.devicePixelRatio || 1;
    void detachTab(d.id, { x: e.screenX * scale, y: e.screenY * scale });
  };

  const sideEntry = (): MenuEntry =>
    props.shown === "main"
      ? { label: t("tabs.expand"), icon: <PanelRightOpen size={16} />, shortcut: kbd("Mod Alt B"), onSelect: toggleTabSide }
      : { label: t("tabs.collapse"), icon: <PanelRightClose size={16} />, shortcut: kbd("Mod Alt B"), onSelect: toggleTabSide };
  const entries = (tab: Tab): MenuEntry[] => [
    canOpenWindows() ? { label: t("fenster.open"), icon: <SquareArrowOutUpRight size={16} />, onSelect: () => void detachTab(tab.id) } : null,
    {
      label: t("tabs.showLeft"),
      icon: <PanelLeft size={16} />,
      onSelect: () => {
        const { scope, projectId, tab: reiter, item } = tab.nav;
        showSide("main");
        navigate({ scope, projectId, tab: reiter, item }, { pane: null });
      },
    },
    { label: t("common.copyLink"), icon: <Copy size={16} />, onSelect: () => copyText(viewLink(getState(), tab.nav.projectId, tab.nav.scope, tab.nav.tab), t("common.linkCopied")) },
    "divider",
    sideEntry(),
    { label: t("tabs.closeOthers"), disabled: tabs.length < 2, onSelect: () => closeOtherTabs(tab.id) },
    { label: t("tabs.close"), icon: <X size={16} />, shortcut: kbd("Mod W"), onSelect: () => closeWithUndo(tab.id) },
  ];

  const mainPlace = JSON.parse(mainInfo) as ReturnType<typeof placeInfo>;
  return (
    <nav
      ref={setRail}
      className={`tabs-rail${open ? " is-open" : ""}${railDrag ? " is-dragging" : ""}`}
      aria-label={t("tabs.rail")}
      // Rechtsklick auf freie Stellen der Leiste: Tab-Seite ein- bzw. aufklappen
      onContextMenu={(e) => !(e.target as HTMLElement).closest(".tabs-rail-tab") && tabs.length > 0 && menu.openAt(e, [sideEntry()], t("tabs.rail"))}
      // Tastatur (F6 in die Leiste): sofort aufgeklappt, zu, sobald der Fokus die Leiste verlässt
      onFocus={(e) => (e.target as HTMLElement).matches(":focus-visible") && setOpen(true)}
      onBlur={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setOpen(false)}
    >
      <div
        ref={listRef}
        className={`tabs-rail-list${railDrag?.mode === "order" && railDrag.index >= tabs.length ? " is-insert-end" : ""}`}
        role="tablist"
        aria-orientation="vertical"
        onDragOver={overRail}
        onDragLeave={leaveRail}
        onDrop={dropOnRail}
      >
        {props.narrow && (
          <>
            <RailEntry info={{ ...mainPlace, sub: t("tabs.main") }} label={t("tabs.main")} tip={!open} on={props.shown === "main"} onClick={() => showSide("main")} />
            <div className="tabs-rail-sep" role="none" />
          </>
        )}
        {tabs.map((tab, i) => (
          <RailEntry
            key={tab.id}
            id={tab.id}
            info={info[i]!}
            tip={!open}
            onAckFlag={refs.length && flaggedAt(refs, placeOf(tab)).length ? () => void import("../../features/notices/live").then((m) => m.ackAt(placeOf(tab))) : undefined}
            on={tab.id === props.active && props.shown !== "main"}
            insert={railDrag?.mode === "order" && railDrag.id !== tab.id && railDrag.index === i}
            lifted={railDrag?.id === tab.id}
            ghosted={railDrag?.id === tab.id && railDrag.mode === "out"}
            // Klick auf den aktiven Tab klappt die Tab-Seite ein, Klick auf einen Tab klappt sie mit ihm auf (VS Code)
            onClick={() => (tab.id === props.active && props.shown !== "main" ? showSide("main") : activateTab(tab.id))}
            onClose={() => closeWithUndo(tab.id)}
            onDragStart={(e) => startDrag(e, tab, info[i]!.title)}
            onDragEnd={endDrag}
            onContextMenu={(e) => menu.openAt(e, entries(tab), info[i]!.title)}
          />
        ))}
        {props.projectDrag && (
          <div className="tabs-drop-slot" data-tip={t("tabs.open")} aria-label={t("tabs.open")}>
            <PanelRightOpen size={16} />
          </div>
        )}
      </div>
      {menu.element}
    </nav>
  );
}

function RailEntry(props: {
  id?: string;
  info: TabInfo;
  label?: string;
  /** Tooltip mit Titel (nur zugeklappt; aufgeklappt steht der Titel da) */
  tip?: boolean;
  on: boolean;
  insert?: boolean;
  lifted?: boolean;
  ghosted?: boolean;
  onClick: () => void;
  onClose?: () => void;
  /** offene Einträge der Benachrichtigungen in diesem Projekt bzw. Bereich (#262): !, Haken nimmt alle zur Kenntnis */
  onAckFlag?: () => void;
  onDragStart?: (e: React.DragEvent) => void;
  onDragEnd?: (e: React.DragEvent) => void;
  onContextMenu?: (e: React.MouseEvent) => void;
}): ReactNode {
  const { info } = props;
  const label = props.label ?? info.title;
  return (
    <div
      role="tab"
      tabIndex={props.on ? 0 : -1}
      aria-selected={props.on}
      aria-label={label}
      data-tab-id={props.id}
      data-tip={props.tip ? `${info.title}${info.sub ? ` · ${info.sub}` : ""}` : undefined}
      className={`tabs-rail-tab${props.on ? " is-on" : ""}${props.insert ? " is-insert" : ""}${props.lifted ? " is-lifted" : ""}${props.ghosted ? " is-ghosted" : ""}`}
      style={{ ["--pc" as string]: `var(--tc-${info.color})` }}
      onClick={props.onClick}
      // Mittelklick schließt (wie im Browser); mousedown verhindert das Rollen/Einfügen unter Linux
      onMouseDown={(e) => e.button === 1 && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button !== 1 || !props.onClose) return;
        e.preventDefault();
        props.onClose();
      }}
      draggable={!!props.onDragStart}
      onDragStart={props.onDragStart}
      onDragEnd={props.onDragEnd}
      onContextMenu={props.onContextMenu}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          props.onClick();
        } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          const rows = Array.from(e.currentTarget.parentElement?.querySelectorAll<HTMLElement>(".tabs-rail-tab") ?? []);
          rows[rows.indexOf(e.currentTarget) + (e.key === "ArrowDown" ? 1 : -1)]?.focus();
        } else if (e.key === "Delete" && props.onClose) {
          e.preventDefault();
          props.onClose();
        }
      }}
    >
      <span className="tabs-rail-icon">
        <Tile info={info} />
        {info.count > 0 && <span className="tabs-rail-count app-num">{info.count}</span>}
        {info.runs && <span className="tabs-rail-runs" />}
        {props.onAckFlag && <NoticeFlag className="tabs-rail-flag" onAck={props.onAckFlag} />}
      </span>
      <span className="tabs-rail-label">
        {info.title}
        {info.sub && <span className="tabs-rail-sub">{info.sub}</span>}
      </span>
      {props.onClose && (
        <button
          type="button"
          className="tabs-rail-close"
          aria-label={t("tabs.close")}
          data-tip={t("tabs.close")}
          tabIndex={-1}
          draggable={false}
          onDragStart={(e) => {
            e.preventDefault();
            e.stopPropagation();
          }}
          onClick={(e) => {
            e.stopPropagation();
            props.onClose!();
          }}
        >
          <X size={14} />
        </button>
      )}
    </div>
  );
}
