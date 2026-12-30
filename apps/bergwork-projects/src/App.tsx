import { memo, useEffect, useLayoutEffect, useRef, type ComponentType, type ReactNode } from "react";
import { nachladen, type Nachgeladen } from "./ui/nachladen";
import { getMode, getState, mutate, redo, startHydration, undo, useSelect, whenHydrated } from "./store/store";
import type { ID } from "./domain/types";
import { TAB_LABEL, getNav, revalidateTab, setTabFilter, useNav, useTabsWanted, canOpenTabs, openInTab, PaneSlackProvider, useMainSlack, warmTabs } from "./store/nav";
import { useDrag } from "./ui/dnd";
import { MODULES, hiddenTabs, moduleOn, tabVisible } from "./domain/modules";
import { setPropsPeek, toast, useUIValue } from "./store/ui";
import { HinweisToasts, ViewHints } from "./shell/ViewHints";
import { VIEWS, preloadView, warmViews, type ViewProps } from "./features/registry";
import { TitleBar, TransfersSlot } from "./shell/TitleBar";
import { Sidebar } from "./shell/Sidebar";
import { PageHeader } from "./shell/PageHeader";
import { LargeTitle } from "./shell/LargeTitle";
import { TimeBar } from "./shell/TimeBar";
import { needsTimeClockRestore, restoreTimeClock, setTimeTracking, timeTrackingEnabled } from "./domain/onboarding";
import { CommandPalette } from "./shell/CommandPalette";
import { DialogHost, Toasts, TooltipHost } from "./shell/Overlays";
import "./features/insights/watch";
import { Divider, usePaneSize } from "./ui/panes";
import { useMobile, useRail } from "./ui/primitives";
import { SidebarRail } from "./shell/SidebarRail";
import { useDetail } from "./ui/detailMode";
import { NavBar } from "@bergwork/schliff/touch/NavBar";
import "./shell/shell.css";
import { t, useLang } from "./i18n";
import { ErrorBoundary } from "./shell/Fault";
import { shellReady } from "./domain/selectors";
import { loadTargets } from "./features/dnd/lazyTargets";
import { installLinkRouter, installLocationPaste, installObjectLinks } from "./features/locate/looks";
import { canOpenWindows, closeThisWindow, isOwnWindow, windowItem } from "./platform/fenster";
import { isNative, platform } from "./platform";
import { whenPainted } from "./platform/after-paint";
import { logMark } from "./platform/applog";
// Langes Drücken (0.1.54, mobil-rest.spec.ts:397): früher erst nach dem ersten Bild nachgeladen – ein Finger gleich nach
// dem Start tippte dann statt zu drücken (Reiter gewechselt statt Aktionsblatt). Klein und von der Mail-Ansicht ohnehin
// geladen; am Handy hier schon vor dem ersten Bild eingehängt
import { installLongPress } from "@bergwork/schliff/touch/longPress";
if (typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches) installLongPress();

// Anmeldeseite nur vor der ersten Anmeldung (nicht im Startpfad angemeldeter Nutzer); liegt mit dem Onboarding in einem Chunk
// Eigenschaften-Leiste (zieht Vorlagen-Logik mit): erst laden, wenn sie offen ist (Startpfad, scripts/bundle-budget.mjs)
const ProjectPeek = nachladen("eigenschaften", () => import("./shell/ProjectPeek").then((m) => ({ default: m.ProjectPeek })));
type LayerModule = typeof import("./features/onboarding/firstrun/Layer");
let layerModule: LayerModule | null = null;
const loadLayer = () => import("./features/onboarding/firstrun/Layer").then((m) => (layerModule = m));
const SignIn = nachladen("sign-in", () => loadLayer().then((m) => ({ default: m.SignIn })), { beiFehler: "werfen" });
// Onboarding (Einrichtung, Rundgang-Angebot, Kontext-Tipps) nur, wenn es einen Onboarding-Durchlauf gibt. Nach der
// Anmeldung ist der Chunk schon da (Anmeldeseite): dann sofort da – sonst fehlte die Einrichtung im ersten Zeichnen
// der Hülle, und die Seitenleiste stünde kurz ohne sie da (Büro-Tag BT01/BT04/BT05, 25.11.)
const OnboardingLayer = nachladen("onboarding", loadLayer, { schonDa: () => layerModule, beiFehler: "werfen" });
// Konto-Hinweise (Ausstehendes wartet, Rechte/Rolle geändert) – nur nachgeladen, wenn es etwas zu sagen gibt
const AccountBanner = nachladen("konto-hinweise", () => import("./shell/AccountBanner"));
// Handy: eigene Schublade (Etappe 3), nachgeladen – der Desktop behält die Seitenleiste
const MobileDrawer = nachladen("schublade", () => import("./shell/MobileDrawer"));
// Tabs rechts neben der Hauptansicht (Leiste, Tab-Fläche): erst, wenn es Tabs gibt bzw. ein Projekt gezogen wird
const TabArea = nachladen("tabs", () => import("./shell/tabs/TabArea"), { beiFehler: "werfen" });

// Reiter nach Modulen des Unternehmens und ausgeblendeten Reitern der Person (liest den aktuellen Zustand)
setTabFilter((tab) => tabVisible(getState(), tab));
// Startansicht schon laden, während die Hülle zum ersten Mal zeichnet
if (typeof location !== "undefined") preloadView(location.hash);

// Teile der Hülle hängen an ihren eigenen Ausschnitten von Zustand, Navigation und UI: Zeichnet die App neu (andere
// Auswahl, Seitenleiste gezogen), zeichnen sie nur, wenn sich ihr Ausschnitt ändert (docs/PERFORMANCE.md) – oder die
// Sprache (`lang`: Texte kommen aus `t()`, Sprachwechsel ohne Neuladen, offene Dialoge bleiben offen)
const shell = (Part: ComponentType) => memo(function ShellPart(_: { lang: string }) {
  return <Part />;
});
/** Breite der Symbolleiste im schmalen Fenster (shell.css `.app-rail`) */
const RAIL_W = 52;
const Shell = {
  TitleBar: shell(TitleBar),
  Sidebar: shell(Sidebar),
  PageHeader: shell(PageHeader),
  LargeTitle: shell(LargeTitle),
  ProjectPeek: memo(function ShellPeek({ projectId }: { projectId: ID; lang: string }) {
    return (
      <ProjectPeek projectId={projectId} />
    );
  }),
  TimeBar: shell(TimeBar),
  CommandPalette: shell(CommandPalette),
  DialogHost: shell(DialogHost),
  Toasts: shell(Toasts),
  TooltipHost: shell(TooltipHost),
};

/** Projektfenster der Desktop-App (main.tsx): von hier nachgeladen, Store und Oberfläche sind dann schon da */
/** Im Leerlauf nach dem gemalten ersten Bild ausführen (#253, #264: platform/after-paint.ts); Rückgabe bricht ab */
const idle = whenPainted;

export const loadProjectWindow = () => import("./store/fenster-folger");

// Aufgabe bzw. Termin in eigenem Fenster (#298): nur das Objekt, ohne Hülle
const ItemWindow = nachladen("objekt-fenster", () => import("./shell/ItemWindow"), { beiFehler: "werfen" });

export default function App() {
  return windowItem ? (
    <ItemWindow />
  ) : (
    <MainApp />
  );
}

function MainApp() {
  const nav = useNav();
  // Nur, was die Hülle selbst braucht: Shell und Ansicht hängen jeweils an ihren eigenen Bereichen des Zustands
  const app = useSelect((s) => ({
    signedIn: s.signedIn,
    // Nach der Microsoft-Anmeldung ist der Zustand bis zum ersten Abgleich leer (keine Person): bis dahin Verbindungsseite.
    // Mit Microsoft-Konto zählt erst der erste vollständige Abgleich (`graph.lastSync`) – ein abgebrochener erster
    // Abgleich (Fenster zu, Absturz) führt beim nächsten Start wieder auf die Verbindungsseite statt in eine halbe Hülle
    ready: shellReady(s),
    demoPerson: getMode() === "demo" ? s.people.find((p) => p.id === s.me) : undefined,
    // Projektfenster: nur das Projekt mit seinen Reitern – Stempeluhr, Seitenleiste, Einrichtung bleiben im Hauptfenster
    timeBar: timeTrackingEnabled(s) && !isOwnWindow,
    // Stempeluhr bis 0.1.19 still ausgeschaltet (domain/onboarding.ts `needsTimeClockRestore`): einmal melden
    clockRestore: needsTimeClockRestore(s) && shellReady(s) && !isOwnWindow,
    // Modul aus oder Reiter ausgeblendet, während er offen ist: zum Standardreiter
    tabKey: `${MODULES.map((m) => moduleOn(s, m)).join()}|${hiddenTabs(s).join()}`,
    // Projekt existiert nicht (mehr)
    projectFound: !nav.projectId || s.projects.some((p) => p.id === nav.projectId),
    // Onboarding-Durchlauf dieser Person (domain/firstrun.ts; die Ebene startet auch die Benachrichtigungen)
    onboarding: !!s.personalSetup?.[s.me]?.firstRun && !isOwnWindow,
    // Konto-Hinweise (neu anmelden …) nur im Hauptfenster, dort liegt die Anmeldung
    accountBanner: !!((s.graph?.paused && s.graph.pending) || s.graph?.paused === "auth" || s.graph?.notices?.length) && !isOwnWindow,
  }));
  const ui = { propsPeek: useUIValue("propsPeek"), drawer: useUIValue("drawer") };
  const firstRunPending = useUIValue("firstRunPending");
  // Eine bereits geöffnete Demo bleibt beim Einlesen von Ordnern bedienbar.
  // Eine Anmeldung setzt den Stand neu auf und wechselt in den echten Modus.
  const offeneDemo = useRef<typeof app.demoPerson>(undefined);
  useLayoutEffect(() => {
    if (!app.signedIn || firstRunPending || !app.demoPerson) offeneDemo.current = undefined;
    else if (app.ready) offeneDemo.current = app.demoPerson;
  }, [app.signedIn, app.ready, app.demoPerson, firstRunPending]);
  const mobile = useMobile();
  // schmales Desktop-Fenster: Projektleiste als Symbolleiste, keine Handy-Darstellung (#320)
  const rail = useRail() && !mobile;
  // Handy, Detail offen: Kopfleiste „‹ Reiter“ statt ☰/Kontext, Tab- und Zeitleiste weichen (ui/detailMode.ts)
  const detail = useDetail();
  const detailMode = mobile && detail !== null && !detail.overlay;
  const floatingNav = mobile && !!detail?.overlay;
  // Schublade (Handy): Zurück, Esc und Navigation schließen sie – seit Etappe 3 in shell/MobileDrawer.tsx (nachgeladen)
  // Sprachwechsel ohne Neuladen: Arbeitsbereich neu aufbauen (Zustand liegt im Store, Dialoge bleiben offen)
  const lang = useLang();
  const [sidebar, setSidebar, resetSidebar] = usePaneSize("sidebar", 280, 220, 440);
  const [peek, setPeek, resetPeek] = usePaneSize("props-peek", 360, 300, 640);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const key = e.key.toLowerCase();
      // Eigenes Fenster: Strg W schließt es (wie ein Dokumentfenster). Strg T öffnet den gezeigten Ort (Seite mit Fokus)
      // in neuem Tab rechts; die übrigen Tab-Kürzel (Strg W, Strg Umschalt T, Strg Tab …) gibt es, sobald Tabs da sind
      // (shell/tabs/TabArea.tsx)
      if (key === "w" && !e.shiftKey && !e.altKey && isOwnWindow) {
        e.preventDefault();
        return closeThisWindow();
      }
      if (key === "t" && !e.shiftKey && !e.altKey && canOpenTabs()) {
        const { projectId, scope } = getNav();
        e.preventDefault();
        return void openInTab({ scope, projectId });
      }
      const target = e.target as HTMLElement;
      const typing = target.closest("input, textarea, [contenteditable='true']");
      if (typing) return;
      if (key === "z" && !e.shiftKey) {
        e.preventDefault();
        const l = undo();
        if (l) toast(t("shell.undone", { l }));
      } else if (key === "y" || (key === "z" && e.shiftKey)) {
        e.preventDefault();
        const l = redo();
        if (l) toast(t("shell.redone", { l }));
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  // Zahl „Einzusortieren“ über den Datei-Index (platform/intake-index.ts), nachgeladen nach dem Start
  useEffect(() => {
    if (!isNative) return;
    let stop: (() => void) | undefined;
    let stopLocal: (() => void) | undefined;
    const timer = setTimeout(() => {
      void import("./platform/intake-index").then((m) => (stop = m.startIntakeIndex()));
      // Pfade dieses Geräts → Orte fürs Team (Unternehmensablage, weitere Projektordner; platform/ablagen-local.ts)
      if (!isOwnWindow) void import("./platform/ablagen-local").then((m) => (stopLocal = m.startAblagenLocal()));
    }, 2500);
    return () => {
      clearTimeout(timer);
      stop?.();
      stopLocal?.();
    };
  }, []);

  // Offene Projekte im Explorer-Schnellzugriff (#192, nur Windows, nur Hauptfenster), nachgeladen nach dem ersten Bild.
  // Von hier statt aus dem Dateiabgleich: braucht die Reihenfolge der Leiste (shell/projectGroups.ts), die mit App schon
  // geladen ist – sonst spaltet der Bündler sie in eigene Dateien im Startpfad ab
  useEffect(() => {
    if (isOwnWindow || !platform.quickAccess) return;
    const timer = setTimeout(() => void import("./platform/quick-access").then((m) => m.startQuickAccess()), 3000);
    return () => clearTimeout(timer);
  }, []);

  // Windows-Benachrichtigungen unten rechts (#250, platform/toasts.ts): nur Windows, nur Hauptfenster, nach dem ersten Bild
  useEffect(() => {
    if (isOwnWindow || !isNative || platform.caps.mobile || platform.info.platform !== "win32") return;
    const timer = setTimeout(() => void import("./platform/toasts").then((m) => m.startToasts()), 1500);
    return () => clearTimeout(timer);
  }, []);

  // Inhaltssuche und Datei-Index als sichtbare Arbeit (platform/activity-watch.ts), nachgeladen nach dem Start
  useEffect(() => {
    if (isOwnWindow || !isNative) return;
    let stop: (() => void) | undefined;
    const timer = setTimeout(() => void import("./platform/activity-watch").then((m) => (stop = m.startActivityWatch())), 4000);
    return () => {
      clearTimeout(timer);
      stop?.();
    };
  }, []);

  // Lokale/Netzlaufwerk-Hauptablage: neue Ordner aus dem Explorer werden ohne Zutun Projekte (beim Start, beim
  // Zurückkehren ins Fenster und alle zwei Minuten; Microsoft-365-Ablagen kommen mit dem normalen Abgleich)
  useEffect(() => {
    if (isOwnWindow) return;
    // nachgeladen (zieht den Abgleich samt Auswertung mit, #253): erster Lauf im Leerlauf nach dem ersten Bild
    const run = () => void import("./features/projects/localCandidates").then((m) => m.refreshLocalCandidates());
    const first = idle(run);
    const id = setInterval(run, 120_000);
    window.addEventListener("focus", run);
    return () => {
      first();
      clearInterval(id);
      window.removeEventListener("focus", run);
    };
  }, []);

  // Ablageziele für Projektleiste und Reiter (features/dnd/lazyTargets.ts): im Leerlauf nach dem ersten Bild vorwärmen,
  // damit das erste Ziehen sofort angenommen wird (#253)
  useEffect(() => idle(() => void loadTargets()), []);

  // Pfad/Link einfügen (Strg V, nicht in einem Eingabefeld) → dorthin gehen (features/locate)
  useEffect(() => installLocationPaste(), []);
  // Klick auf einen berg:work-Link außerhalb der App (bergwork://o/…) → hier öffnen (docs/LINKS.md)
  useEffect(() => installObjectLinks(), []);
  // Klick auf einen Link irgendwo in diesem Fenster: nie im App-Fenster navigieren, sondern über die eine Stelle (#297)
  useEffect(() => installLinkRouter(), []);
  // Desktop: Aufrufe von Windows (Standard-App, Explorer-Rechtsklick; #248) – nachgeladen, nicht im Startpfad
  useEffect(() => (isNative ? idle(() => void import("./features/shell/shell").then((m) => m.installShellOpen())) : undefined), []);
  // Äußere Voraussetzungen (Firmenteam, Fassungen) als Hinweise in der Aktivitätsanzeige; aus dem App-Chunk nachgeladen,
  // damit seine Bausteine nicht in eigene Startpfad-Dateien wandern (scripts/bundle-budget.mjs)
  // i18n-ignore (Modulpfad)
  useEffect(() => idle(() => void import("./features/voraussetzungen/melden").then((m) => m.watchPrereqs())), []);

  // Mail- und Dateizeilen zwischen Haupt- und Projektfenstern ziehen (features/dnd/fenster-ziehen.ts)
  useEffect(() => {
    if (canOpenWindows()) return idle(() => void import("./features/dnd/fenster-ziehen").then((m) => m.installCrossWindowDrag()).catch((error) => console.error("Ziehen zwischen Fenstern", error)));
  }, []);

  // Finger: langes Drücken öffnet überall das Menü (auch iOS); Aktionsblatt vorladen. Handy: schon beim Laden der App
  // eingehängt (oben); sonst beim ersten Touch – synchron, damit schon dieser Druck zählt (der Listener am Dokument
  // kommt in diesem Ereignis noch dran)
  useEffect(() => {
    const load = () => {
      installLongPress();
      void import("./ui/menuSheet");
    };
    if (matchMedia("(pointer: coarse)").matches) return load();
    const onDown = (e: PointerEvent) => {
      if (e.pointerType !== "touch") return;
      window.removeEventListener("pointerdown", onDown, true);
      load();
    };
    window.addEventListener("pointerdown", onDown, true);
    return () => window.removeEventListener("pointerdown", onDown, true);
  }, []);

  useEffect(() => revalidateTab(), [app.tabKey]);

  // Stempeluhr wieder da (war nicht nachweislich selbst ausgeschaltet): festhalten, einmal mit „Ausblenden“ melden
  useEffect(() => {
    if (!app.clockRestore) return;
    mutate(t("shell.timeClockRestored"), (d) => restoreTimeClock(d), { undoable: false });
    toast(t("shell.timeClockRestored"), { label: t("shell.timeClockHide"), run: () => mutate(t("shell.timeClockHidden"), (d) => setTimeTracking(d, false)) });
  }, [app.clockRestore]);

  // Erinnerungen, die kein Microsoft-Dienst meldet (Planner): berg:work meldet sie selbst (Audit Aufgaben #6)
  const live = app.signedIn && app.ready;
  useEffect(() => {
    // nur im Hauptfenster (sonst kämen Erinnerungen je offenem Projektfenster doppelt)
    if (live && !isOwnWindow) return idle(() => void import("./features/tasks/reminderWatch").then((m) => m.startReminders()));
  }, [live]);

  const project = app.projectFound && nav.projectId ? { id: nav.projectId } : undefined;
  const View = VIEWS[nav.tab];
  const showPeek = !!project && ui.propsPeek;

  // Nach der Anmeldung: Verbindungsseite, bis feststeht, ob die Einrichtung kommt (firstrun/Connect.tsx `afterSignIn`)
  const demoOffen = app.demoPerson && app.demoPerson === offeneDemo.current;
  if (!app.signedIn || (!app.ready && !demoOffen) || firstRunPending)
    return (
      <>
        <SignIn connecting={app.signedIn} />
        {/* Rückfragen während der Anmeldung (z. B. anderes Konto angemeldet, graph/sync.ts decideSwitch) */}
        <Shell.DialogHost lang={lang} />
      </>
    );

  return (
    <div className={`app${app.timeBar ? "" : " no-timebar"}${isOwnWindow ? " is-project-window" : ""}${detailMode ? " is-detail" : ""}`} data-ui-root style={{ ["--app-sidebar-w" as string]: `${mobile || isOwnWindow ? 0 : rail ? RAIL_W : sidebar}px` }}>
      {detailMode ? (
        <NavBar backLabel={TAB_LABEL[nav.tab]} backAria={t("shell.backTo", { name: TAB_LABEL[nav.tab] })} onBack={detail.onBack} title={detail.title} actions={<TransfersSlot />} />
      ) : (
        <Shell.TitleBar lang={lang} />
      )}
      {floatingNav && <NavBar className="is-floating" backLabel={TAB_LABEL[nav.tab]} backAria={t("shell.backTo", { name: TAB_LABEL[nav.tab] })} onBack={detail.onBack} title={detail.title} />}
      <div className="workspace" key={lang}>
        {isOwnWindow ? null : mobile ? (
          ui.drawer && (
            <MobileDrawer />
          )
        ) : rail ? (
          <SidebarRail width={sidebar} />
        ) : (
          <>
            <div className="sidebar-slot" style={{ width: sidebar }}>
              <Shell.Sidebar lang={lang} />
            </div>
            <Divider label={t("shell.projectSidebar")} value={sidebar} min={220} max={440} onChange={setSidebar} onReset={resetSidebar} />
          </>
        )}
        <main className="main" aria-label={t("common.content")}>
          {!app.projectFound ? (
            <div className="app-empty">{t("common.projectNotFound")}</div>
          ) : (
            <>
              {mobile && <Shell.LargeTitle lang={lang} />}
              <Shell.PageHeader lang={lang} />
              <ViewHints tab={nav.tab} />
              <div className="main-body">
                <div className="view" key={`${nav.scope}:${nav.projectId}:${nav.tab}`}>
                  <ErrorBoundary where={`ansicht:${nav.tab}`} inline>
                    <MarkFirstView view={View}>
                      <MainSlack>
                        <View scope={nav.scope} projectId={nav.projectId} item={nav.item} />
                      </MainSlack>
                    </MarkFirstView>
                  </ErrorBoundary>
                </div>
                {showPeek &&
                  (mobile ? (
                    <div className="peek-sheet-backdrop" onClick={(e) => e.target === e.currentTarget && setPropsPeek(false)}>
                      <Shell.ProjectPeek projectId={project.id} lang={lang} />
                    </div>
                  ) : (
                    <>
                      <Divider label={t("common.properties")} side="end" value={peek} min={300} max={640} onChange={setPeek} onReset={resetPeek} />
                      <div className="peek-slot" style={{ width: peek }}>
                        <Shell.ProjectPeek projectId={project.id} lang={lang} />
                      </div>
                    </>
                  ))}
              </div>
            </>
          )}
        </main>
        {!mobile && !isOwnWindow && <TabsSlot />}
      </div>
      {app.timeBar && <Shell.TimeBar lang={lang} />}
      <Shell.CommandPalette lang={lang} />
      <Shell.DialogHost lang={lang} />
      {app.onboarding && (
        <ErrorBoundary where="onboarding">
          <OnboardingLayer key={lang} />
        </ErrorBoundary>
      )}
      {app.accountBanner && (
        <ErrorBoundary where="account-banner">
          <AccountBanner key={lang} />
        </ErrorBoundary>
      )}
      <Shell.Toasts lang={lang} />
      <HinweisToasts />
      <Shell.TooltipHost lang={lang} />
    </div>
  );
}

/** Hauptansicht: Zuschlag der aufgeklappten Tab-Leiste (store/nav.ts `usePaneSlack`, Konzept 2.7c) */
function MainSlack({ children }: { children: ReactNode }) {
  return <PaneSlackProvider value={useMainSlack()}>{children}</PaneSlackProvider>;
}

/** Tab-Fläche und Tab-Leiste rechts (nachgeladen): bei Tabs, und solange ein Projekt gezogen wird (Ablage „In neuem Tab“) */
function TabsSlot() {
  const wanted = useTabsWanted();
  const drag = useDrag();
  if (!wanted && drag?.kind !== "project") return null;
  return (
    <ErrorBoundary where="tabs" inline>
      <TabArea />
    </ErrorBoundary>
  );
}

// Messpunkt `bw:first-view` (docs/PERFORMANCE.md): erste Ansicht mit Inhalt gezeichnet (nach dem Nachladen ihres Moduls)
let firstViewMarked = false;
function MarkFirstView({ view, children }: { view: Nachgeladen<ViewProps>; children: ReactNode }) {
  const da = view.useDa();
  useLayoutEffect(() => {
    if (!da || firstViewMarked) return;
    firstViewMarked = true;
    performance.mark("bw:first-view");
    // #274: Zeit bis zur ersten Ansicht im echten Protokoll (bisher nur performance.mark); Ansicht ohne Kennungen, gezeichnete Zeilen zeigen, ob die Liste mehr als das Sichtbare zeichnet
    const [, area = "", tab = ""] = location.hash.split(/[/?]/);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    logMark("Erste Ansicht", `${area === "personal" ? tab : area || "start"}, ${document.querySelectorAll('[role="option"], [role="row"]').length} Zeilen gezeichnet`);
    // große Bereiche des gespeicherten Zustands im Leerlauf parsen (platform/sections.ts)
    startHydration();
    // danach die häufigen Reiter im Leerlauf vorladen (features/registry.tsx)
    void whenHydrated().then(() => {
      warmViews();
      warmTabs();
      // Suchtexte für Strg K im Leerlauf vorbauen und bei Änderungen nachziehen (shell/searchWarm.ts)
      void import("./shell/searchWarm").then((m) => m.startSearchWarm());
    });
  }, [da]);
  return <>{children}</>;
}
