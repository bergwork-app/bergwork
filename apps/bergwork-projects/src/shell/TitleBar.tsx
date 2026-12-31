// Titelleiste: Bergwork-Wortmarke, Suche, Rückgängig/Wiederholen, Konto. Keine Pfadleiste – den Kontext zeigt die
// Projektleiste. Mobil ist die Leiste eingeklappt; dort zeigt ein Knopf den aktuellen Bereich und öffnet sie.

import { AppWindow, ArrowDownToLine, Building2, ChevronDown, Moon, PanelRight, Redo2, RefreshCw, Search, Settings, Sun, Undo2, Zap } from "../ui/icons";
import { NoticeEmoji } from "../ui/statusEmoji";
import { useStateOf, useSelect, undo, redo, canUndo, canRedo, resetDemo, mutate, getMode, getState } from "../store/store";
import { isNative } from "../platform";
import { WindowControls, useWindowDrag, windowMenuEntries } from "./WindowControls";
import { openShortcutHelp } from "./ShortcutHelp";
import { TAB_LABEL, navigate, useNavPlace } from "../store/nav";
import { useLargeTitleCollapsed } from "./LargeTitle";
import { confirmAction, openDialog, setDrawer, setPalette, setPropsPeek, toast, useUIValue } from "../store/ui";
import { me, project } from "../domain/selectors";
import { onlyNewMissing } from "../graph/scopes";
import { Avatar, IconBtn, ProjectIcon, useMobile } from "../ui/primitives";
import { useMenu } from "../ui/menu";
import { useTheme } from "./theme";
import { BrandMark } from "./Brand";
import { useEffect, useState } from "react";
import { useTransfers } from "../platform/transfers";
import { useActivityWanted } from "../platform/activity";
import { useHinweisDa } from "../platform/hinweise";
import { backToMain, isOwnWindow } from "../platform/fenster";

import { t, useLang } from "../i18n";
// „Für Firmen“: nur der kleine Knopf im Startpfad, das Fenster lädt features/about/EnterpriseDialog nach
import { EnterpriseButton } from "@bergwork/schliff/enterprise/EnterpriseButton";
import { ENTERPRISE_TEXT } from "@bergwork/schliff/enterprise/enterpriseText";
import { kbd } from "../i18n/keys";

// Aktivitäten (Übertragungen und Hintergrundarbeit, platform/activity.ts) erst laden, wenn es etwas zu zeigen gibt
// (Startpfad klein halten, scripts/bundle-budget.mjs); danach entscheidet die Schaltfläche selbst, ob sie erscheint.
// Bewusst ohne React.lazy/Suspense: die Liste ändert sich über useSyncExternalStore (synchron), ein dabei
// anhaltendes lazy hing in einer Endlosschleife aus Einhängen und Anhalten.
let transfersModule: typeof import("./Transfers") | null = null;
/** Auch in der Kopfzeile der Detailansicht am Handy (App.tsx): die Meldung nach einem Download kommt vom Knopf (#447) */
export function TransfersSlot() {
  const list = useTransfers();
  const busy = useActivityWanted();
  // gemeinsame Hinweise (platform/hinweise.ts): gesammelt in derselben Liste
  const hints = useHinweisDa();
  const [mod, setMod] = useState(transfersModule);
  const wanted = list.length > 0 || busy || hints;
  useEffect(() => {
    if (!wanted || mod) return;
    let live = true;
    void import("./Transfers").then((m) => {
      transfersModule = m;
      if (live) setMod(m);
    });
    return () => {
      live = false;
    };
  }, [wanted, mod]);
  return mod ? <mod.TransfersButton /> : null;
}

// ⚡-Menü (shell/AutomationsMenu.tsx) kurz nach dem Start nachladen; bis dahin dasselbe Symbol ohne Ring/Menü
let automationsModule: typeof import("./AutomationsMenu") | null = null;
function AutomationsSlot() {
  const [mod, setMod] = useState(automationsModule);
  useEffect(() => {
    if (mod) return;
    let live = true;
    const load = () => void import("./AutomationsMenu").then((m) => {
      automationsModule = m;
      if (live) setMod(m);
    });
    const timer = setTimeout(load, 1500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mod]);
  return mod ? <mod.AutomationsButton /> : <IconBtn label={t("shell.automations")} icon={<Zap size={15} />} onClick={() => openDialog({ type: "automations" })} />;
}

// Benachrichtigungen (shell/NoticesMenu.tsx, #174/#184): wie das ⚡-Menü kurz nach dem Start nachladen (rechnet dann
// auch die Zahl und das ! der Projektleiste); bis dahin dieselbe Glocke ohne Zahl
let noticesModule: typeof import("./NoticesMenu") | null = null;
function NoticesSlot() {
  const [mod, setMod] = useState(noticesModule);
  useEffect(() => {
    if (mod) return;
    let live = true;
    const timer = setTimeout(() => void import("./NoticesMenu").then((m) => {
      noticesModule = m;
      if (live) setMod(m);
    }), 1500);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [mod]);
  return mod ? <mod.NoticesButton /> : <IconBtn label={t("shell.notices")} icon={<NoticeEmoji size={18} />} />;
}

export function TitleBar() {
  // Rückgängig/Wiederholen-Knöpfe hängen am Verlauf, der Rest an Personen, Firma, Projekten
  const s = useStateOf((x) => [x.people, x.me, x.company, x.projects, canUndo(), canRedo()]);
  const nav = useNavPlace();
  const ui = { propsPeek: useUIValue("propsPeek") };
  const user = me(s);
  const p = project(s, nav.projectId);
  const [theme, toggleTheme] = useTheme();
  const menu = useMenu();
  const mobile = useMobile();
  const lang = useLang();
  const compact = useLargeTitleCollapsed();
  const drag = useWindowDrag();
  const demo = getMode() === "demo";
  const update = useUIValue("appUpdate") ?? { phase: "idle", current: "", channel: "" };
  const updateBusy = update.phase === "checking" || update.phase === "downloading";
  const updateShown = update.phase === "ready" || updateBusy;
  const checkUpdates = () => void import("../platform/update").then((m) => m.checkForUpdates());
  const saveLogs = () => {
    toast(t("logzip.saving"));
    void import("../platform/diagnostics")
      .then((m) => m.saveLogBundle(undefined, update))
      .then(({ path, error, open }) => {
        if (!path) return toast(t("logzip.failed", { error: error ?? "?" }));
        const saved = t("logzip.saved", { path });
        if (!open) return toast(saved);
        const run = (share: boolean) => void open(share).catch((error) => import("../ui/errors").then((m) => toast(m.userError(error, "downloads"))));
        toast(saved, { label: t("transfers.open"), run: () => run(false) }, { label: t("transfers.share"), run: () => run(true) });
      });
  };

  // Teil-Freigabe (graph/sync.ts `noticeConsent`): einmal ruhig am Konto statt eines Banners über der Arbeit
  const consentItems = useSelect((s) => s.graph?.notices?.find((n) => n.kind === "consent")?.items);
  const stepMissing = !!consentItems;
  // Büro mit älterer Freigabe: „Neue Funktionen …“, noch nie freigegeben: „Ein Schritt fehlt noch …“ (#377)
  const stepTip = consentItems && onlyNewMissing(consentItems) ? t("anm.notice.consentMenuNew") : t("anm.notice.consentMenu");
  const openAccess = () => {
    if (stepMissing) mutate(t("access.title"), (d) => void (d.graph && (d.graph.notices = (d.graph.notices ?? []).filter((n) => n.kind !== "consent"))), { undoable: false });
    openDialog({ type: "full-access" });
  };
  const account = (el: HTMLElement) =>
    menu.openBelow(
      el,
      [
        { label: user.email, disabled: true },
        "divider",
        { label: theme === "dark" ? t("shell.lightTheme") : t("shell.darkTheme"), icon: theme === "dark" ? <Sun size={16} /> : <Moon size={16} />, onSelect: toggleTheme },
        { label: t("common.mySettings"), icon: <Settings size={16} />, opens: true, onSelect: () => openDialog({ type: "personal-setup" }) },
        { label: t("common.companySettings"), icon: <Building2 size={16} />, opens: true, onSelect: () => openDialog({ type: "company-setup" }) },
        // Einrichtung jederzeit wieder (ABLAUF.md Grundsatz 5) – nachgeladen, nicht im Startpfad
        !demo && { label: t("einr.menu.reopen"), opens: true, onSelect: () => void import("../domain/firstrun").then((m) => mutate(t("einr.menu.reopen"), (d) => m.reopenFirstRun(d), { undoable: false })) },
        { label: t("shell.automations"), icon: <Zap size={16} />, opens: true, onSelect: () => openDialog({ type: "automations" }) },
        "divider",
        // Hilfe: Rundgang (jederzeit wieder) und „Vollen Umfang freischalten“ (features/onboarding/firstrun); ohne Symbol
        // wie „Tastenkürzel“ – jedes Symbol läge im Startpfad (Bundle-Budget)
        { label: t("help.tour"), opens: true, onSelect: () => openDialog({ type: "tour" }) },
        // lokal (ohne Microsoft): derselbe Dialog zeigt „Mit Microsoft 365 verbinden“
        // einheitlich „Vollen Umfang freischalten“ (Titel des Dialogs); die Teil-Freigabe zeigt der Punkt am Avatar (#373)
        { label: getMode() === "real" && !getState().graph?.account ? t("access.connect") : t("access.title"), opens: true, onSelect: openAccess },
        // ein geladenes Update bzw. die laufende Suche immer zeigen (auch ohne Desktop-Hülle: e2e, #363/#364)
        (isNative || updateShown) && "divider",
        (isNative || updateShown) && { label: update.phase === "ready" ? t("update.readyRestart") : updateBusy ? t("update.checking") : t("update.checkForUpdates"), icon: <RefreshCw size={16} />, opens: true, onSelect: update.phase === "ready" ? () => openDialog({ type: "update" }) : checkUpdates },
        // Überblick: Ablagen, Microsoft 365 und Team in einem (features/ueberblick, #343; ersetzt „Ablagen“ #335 und
        // „Microsoft 365“ #329) – ohne Symbol wie „Über …“ (Startpfad)
        { label: t("ueberblick.menu"), opens: true, onSelect: () => openDialog({ type: "ueberblick" }) },
        // Version, Update-Kanal, Rückweg, Lizenzen Dritter (features/about) – auch in der Web-Vorschau (Lizenzen)
        { label: t("about.menu"), opens: true, onSelect: () => openDialog({ type: "about" }) },
        // Lizenzregeln und Anfrage per Mail (features/about/EnterpriseDialog); in der Titelleiste erst ab 1300 px
        { label: `${ENTERPRISE_TEXT[lang].button}…`, opens: true, onSelect: () => openDialog({ type: "enterprise" }) },
        // Protokoll-ZIP (src/platform/diagnostics.ts, src-tauri/src/diagzip.rs): Logs, Version, Berechtigungen, Übersicht
        isNative && { label: t("logzip.save"), onSelect: saveLogs },
        // Fehlerbericht als Issue-Text mit Link (features/about/BugReportDialog, Schnittstelle bug_report) – sendet nichts
        { label: t("logzip.bugReport"), opens: true, onSelect: () => openDialog({ type: "bug-report" }) },
        // Selbstreparatur (graph/rebuild.ts): Zwischenspeicher aus Microsoft 365 neu lesen; wartende Änderungen bleiben
        getMode() === "real" && !!getState().graph?.account && { label: t("help.rebuild"), opens: true, onSelect: () => void import("../ui/Hinweis").then((m) => m.confirmRebuild()) },
        "divider",
        demo && { label: t("shell.resetSampleData"), opens: true, onSelect: () => confirmAction(t("shell.resetSampleData2"), t("common.reset"), () => { resetDemo(); toast(t("shell.sampleDataRestored")); }, { danger: true, body: isNative ? t("shell.allChangesInTheDemo") : t("shell.allChangesInThisBrowser") }) },
        { label: t("common.signOut"), onSelect: () => void import("./sign-out").then((m) => m.signOut()) },
      ],
      t("common.account"),
    );

  // Rechtsklick auf die Leiste: Fenstermenü (Desktop) und App-Befehle
  const titleMenu = (e: React.MouseEvent) => {
    if ((e.target as Element).closest("input, textarea")) return;
    e.preventDefault();
    const at = { clientX: e.clientX, clientY: e.clientY };
    void windowMenuEntries().then((win) =>
      menu.openAt(at, [
        ...win,
        win.length ? "divider" : null,
        { label: t("common.search"), icon: <Search size={16} />, shortcut: kbd("Mod K"), onSelect: () => setPalette(true) },
        { label: t("common.undo"), icon: <Undo2 size={16} />, shortcut: kbd("Mod Z"), disabled: !canUndo(), onSelect: () => undo() },
        { label: t("common.repeat"), icon: <Redo2 size={16} />, shortcut: kbd("Mod Y"), disabled: !canRedo(), onSelect: () => redo() },
        "divider",
        { label: theme === "dark" ? t("shell.lightTheme") : t("shell.darkTheme"), icon: theme === "dark" ? <Sun size={16} /> : <Moon size={16} />, onSelect: toggleTheme },
        { label: t("shell.keyboardShortcuts"), shortcut: kbd("Mod /"), onSelect: openShortcutHelp },
      ], t("shell.window")),
    );
  };

  // Projekt- bzw. Bereichsfenster: links das Projekt bzw. der Bereich (es gibt keine Seitenleiste), rechts „Im
  // Hauptfenster“ statt Konto/Automationen
  if (isOwnWindow)
    return (
      <header className="titlebar is-project-window" onMouseDown={drag} onContextMenu={titleMenu}>
        {/* Name hat Vorrang vor der freien Fläche (schmale Fenster nebeneinander); kein data-tip auf der Fläche (sie ist
            zugleich Ziehfläche) – abgeschnitten zeigt der zentrale Tooltip den vollen Namen (shell/Overlays.tsx) */}
        <span className="titlebar-project">
          {p ? <ProjectIcon project={p} size={mobile ? 17 : 18} /> : nav.scope === "company" ? <Building2 size={mobile ? 16 : 17} /> : <Avatar person={user} size={mobile ? 18 : 20} title={false} />}
          <span className="titlebar-project-name app-ellipsis">{p ? p.name : nav.scope === "company" ? s.company.name : user.name}</span>
        </span>
        {/* schmales Fenster: Reiter liegen unten, die Eigenschaften (sonst rechts in der Reiterleiste) hier */}
        {mobile && p && <IconBtn label={t("common.properties")} icon={<PanelRight size={20} />} on={ui.propsPeek} onClick={() => setPropsPeek(!ui.propsPeek)} />}
        <button type="button" className="titlebar-search" onClick={() => setPalette(true)} aria-label={t("common.search")} data-tip={mobile ? t("common.search") : undefined}>
          <Search size={16} />
          {!mobile && <span>{t("common.search")}</span>}
          {!mobile && <kbd className="app-kbd">{kbd("Mod K")}</kbd>}
        </button>
        {/* schmal (wie das Hauptfenster am Handy): ohne Rückgängig-Knöpfe, Strg Z/Y gelten weiter */}
        {!mobile && <IconBtn label={t("common.undo")} shortcut={kbd("Mod Z")} icon={<Undo2 size={17} />} disabled={!canUndo()} onClick={() => undo()} />}
        {!mobile && <IconBtn label={t("common.repeat")} shortcut={kbd("Mod Y")} icon={<Redo2 size={17} />} disabled={!canRedo()} onClick={() => redo()} />}
        <TransfersSlot />
        {/* zurück ins Hauptfenster: dort wieder als Tab rechts, dieses Fenster schließt (store/tabs.ts) */}
        <IconBtn label={t("fenster.backToMain")} icon={<AppWindow size={17} />} onClick={() => backToMain(location.hash)} />
        {menu.element}
        <WindowControls />
      </header>
    );

  // Handy: Tippen auf die freie Kopfleiste (auch den Statusleisten-Rand darüber) holt die Liste nach oben (iOS)
  const tapTop = (e: React.MouseEvent) => {
    if (!mobile || (e.target as Element).closest("button, a, input")) return;
    // Sprung-Baustein erst beim Tippen laden (Startpfad)
    void import("../ui/scrollJump").then((m) => m.scrollToTop(document.querySelector(".main")));
  };

  return (
    <header className="titlebar" onMouseDown={drag} onContextMenu={titleMenu} onClick={tapTop}>
      {mobile ? (
        <>
          {/* Etappe 3: kein ☰ mehr (öffnete dasselbe wie der Kontext). Projekt aus der Unternehmensliste: „‹ Projekte“ führt
              eine Ebene hinauf (Outlook/Teams: Kontext oben links öffnet die Schublade, Zurück die Liste) */}
          {p && nav.scope === "company" && (
            <button type="button" className="bw-navbar-back titlebar-back" aria-label={t("shell.backTo", { name: TAB_LABEL.projects })} onClick={() => navigate({ scope: "company", tab: "projects" })}>
              {TAB_LABEL.projects}
            </button>
          )}
          {/* Navigationstitel: Kontext; ist der große Seitentitel eingeklappt, zweizeilig Bereich über Kontext */}
          <button type="button" className={`titlebar-context${compact ? " is-compact" : ""}`} onClick={() => setDrawer(true)} aria-label={t("shell.chooseAreaOrProject")}>
            {p ? <ProjectIcon project={p} size={17} /> : nav.scope === "company" ? <Building2 size={16} /> : <Avatar person={user} size={20} title={false} />}
            <span className="titlebar-context-text">
              {/* immer da, CSS zeigt ihn eingeklappt bzw. unter Android (Material: Bereich steht oben, styles/schliff.css) */}
              <span className="titlebar-screen app-ellipsis">{TAB_LABEL[nav.tab]}</span>
              <span className="titlebar-scope">
                <span className="app-ellipsis">{p ? p.name : nav.scope === "company" ? s.company.name : user.name}</span>
                <ChevronDown size={compact ? 12 : 14} className="app-muted" />
              </span>
            </span>
          </button>
        </>
      ) : (
        <a className="brand" href="#/personal/mail" aria-label="berg:work Projects">
          <BrandMark />
        </a>
      )}
      <span className="titlebar-spacer" />
      {/* Mobil liegt die Reiterleiste unten; die Projekteigenschaften (Desktop: rechts in der Reiterleiste) stehen hier */}
      {mobile && p && <IconBtn label={t("common.properties")} icon={<PanelRight size={20} />} on={ui.propsPeek} onClick={() => setPropsPeek(!ui.propsPeek)} />}
      <button type="button" className="titlebar-search" onClick={() => setPalette(true)} aria-label={t("common.search")}>
        <Search size={16} />
        {!mobile && <span>{t("common.search")}</span>}
        {!mobile && <kbd className="app-kbd">{kbd("Mod K")}</kbd>}
      </button>
      {!mobile && (
        <>
          <IconBtn label={t("common.undo")} shortcut={kbd("Mod Z")} icon={<Undo2 size={17} />} disabled={!canUndo()} onClick={() => { const l = undo(); if (l) toast(t("shell.undone", { l })); }} />
          <IconBtn label={t("common.repeat")} shortcut={kbd("Mod Y")} icon={<Redo2 size={17} />} disabled={!canRedo()} onClick={() => { const l = redo(); if (l) toast(t("shell.redone", { l })); }} />
        </>
      )}
      <TransfersSlot />
      {(update.phase === "ready" || update.phase === "installing") && update.version && (
        <button type="button" className="titlebar-update" onClick={() => openDialog({ type: "update" })} data-tip={t("update.title", { version: update.version })}>
          <ArrowDownToLine size={15} />
          {!mobile && <span>{t("update.readyRestart")}</span>}
        </button>
      )}
      {/* ruhiger Text-Knopf, nur breit und ohne Update-Knopf (styles/schliff.css, #325/#363); sonst im Kontomenü */}
      {!mobile && <EnterpriseButton locale={lang} className="titlebar-enterprise" onClick={() => openDialog({ type: "enterprise" })} />}
      {!mobile && <NoticesSlot />}
      {!mobile && <AutomationsSlot />}
      <button type="button" className="titlebar-account" aria-label={t("common.account")} data-tip={stepMissing ? stepTip : t("common.account")} aria-haspopup="menu" aria-expanded={menu.isOpen} onClick={(e) => account(e.currentTarget)}>
        <Avatar person={user} size={26} title={false} />
        <span className={`ms-dot${stepMissing ? " is-step" : ""}`} data-tip={stepMissing ? stepTip : t("shell.connectedToMicrosoft365")} />
      </button>
      {menu.element}
      {!mobile && <WindowControls />}
    </header>
  );
}

