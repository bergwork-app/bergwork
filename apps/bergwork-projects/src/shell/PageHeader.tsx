// Reiterleiste: die Hauptnavigation des Inhalts (Dateien, Mail, Aufgaben …). Kein Seitenkopf mit Titel,
// Nummer oder Fortschritt – das steht links in der Projektleiste. Eigenschaften nur auf Abruf (Side-Peek).

import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { hiddenInStrip, revealInStrip, useScrollEdges } from "../ui/scrollEdges";
import { PanelRightOpen, CalendarDays, ChevronDown, ChevronRight, ChartNoAxesColumn, Ellipsis, EyeOff, Pin, PinOff, CheckSquare, Contact2, Copy, Files, FileStack, FolderKanban, Mail, MessageSquare, NotebookPen, PanelRight, Users } from "../ui/icons";
import type { ID, Scope, State, TabId, TaskColor } from "../domain/types";
import { getState, mutate, useSelect } from "../store/store";
import { useCountClock } from "./useCountClock";
import { navigate as navigateMain, tabsFor, TAB_LABEL, useNavPlace, usePane, usePaneNav, canOpenTabs, nextTabOf, openInTab } from "../store/nav";
import { setPropsPeek, toast, useUIValue } from "../store/ui";
import { canHideTab, setTabHidden } from "../domain/modules";
import { Btn, Checkbox, Dialog, IconBtn, useMobile } from "../ui/primitives";
import { Emoji, TAB_EMOJI } from "../ui/emoji";
import { MOBILE_TAB_SLOTS, togglePinned, useMobileTabs, type TabSet } from "./mobileTabs";
import { useChatUnread } from "./chatBadge";
import { useNoticeRefs } from "./noticeBadge";
import { NoticeFlag } from "./NoticeFlag";
import { Ladeleiste } from "../ui/Ladeleiste";
import { flaggedAt } from "../domain/notice-flags";
import { hideAssignedInInbox, mailTabCount } from "../domain/mail-actions";
import { eventCountMode, mailsCountAsOpen, openCountOf, scopeTitle } from "../domain/selectors";
import { intakeFileCount, intakeFolderIds } from "../domain/intake";
import { openDownloadsCount } from "../domain/downloads";
import { withMailExceptions } from "../domain/mail-why";
import { useDropZone } from "../ui/dnd";
import { useMenu, type MenuEntry } from "../ui/menu";
import { copyText, viewLink } from "../ui/clipboard";
import { targetsNow } from "../features/dnd/lazyTargets";
import { openInEntry } from "../features/m365/OpenIn";
import { outlookCalendar, outlookCompose, outlookPeople, plannerPlan, rootWebUrl, teamsConversation } from "../domain/m365";
import { projectRootId } from "../domain/files";
import { t as tr } from "../i18n";
import { kbd } from "../i18n/keys";


/** Symbol und Farbe je Reiter (Farbe nur am aktiven Reiter und beim Überfahren) */
export const TAB_META: Record<TabId, { icon: (size: number) => JSX.Element; color: TaskColor }> = {
  projects: { icon: (s) => <FolderKanban size={s} />, color: "orange" },
  files: { icon: (s) => <Files size={s} />, color: "yellow" },
  mail: { icon: (s) => <Mail size={s} />, color: "blue" },
  tasks: { icon: (s) => <CheckSquare size={s} />, color: "green" },
  chat: { icon: (s) => <MessageSquare size={s} />, color: "purple" },
  calendar: { icon: (s) => <CalendarDays size={s} />, color: "red" },
  contacts: { icon: (s) => <Contact2 size={s} />, color: "brown" },
  notes: { icon: (s) => <NotebookPen size={s} />, color: "pink" },
  people: { icon: (s) => <Users size={s} />, color: "blue" },
  templates: { icon: (s) => <FileStack size={s} />, color: "grey" },
  insights: { icon: (s) => <ChartNoAxesColumn size={s} />, color: "orange" },
};

/**
 * `lead`/`actions`: Tab rechts (shell/tabs) – vorn der Ort (Kachel + Name), hinten „Eigenes Fenster“ und Schließen statt
 * „In neuem Tab öffnen“ und Eigenschaften
 */
export function PageHeader(props: { lead?: ReactNode; actions?: ReactNode } = {}) {
  const nav = useNavPlace();
  // Reiter wechseln in der eigenen Seite (Hauptansicht bzw. Tab), auch beim Federn während eines Ziehens
  const { navigate } = usePaneNav();
  const inTab = usePane() !== null;
  const ui = { propsPeek: useUIValue("propsPeek") };
  const mobile = useMobile();
  // Reiter hängen an Modulen und ausgeblendeten Reitern (Zustand): als Abo, nicht nur beim Zeichnen gelesen
  const all = useSelect(() => tabsFor(nav));
  // Mobil: höchstens fünf Plätze – angeheftete Bereiche + „Mehr“ (iOS-/Android-Muster)
  const tabSet: TabSet = nav.projectId ? "project" : nav.scope;
  const mobileTabs = useMobileTabs(tabSet, all);
  const tabs = mobile ? mobileTabs.pinned : all;
  const [moreOpen, setMoreOpen] = useState(false);
  // nur die Zahlen der Reiter abonnieren (Reiter selbst ändern sich mit den Modulen, dann zeichnet die App neu)
  // Kalender-Zahl hängt an der Uhr (Termin vorbei, Tageswechsel)
  useCountClock();
  const base = useSelect((s) => tabCounts(s, nav.scope, nav.projectId));
  // Handy: Zahl am Chat-Reiter (bzw. an „Mehr“) – ungelesene Chats/Kanäle, gemeldet vom Chat-Modul
  const chat = useChatUnread(nav.projectId);
  const counts = mobile && chat ? { ...base, chat } : base;
  // ! am Reiter, unter dem ein offener Eintrag liegt (#262): führt von der Projektzeile bis zum Eintrag
  const refs = useNoticeRefs();
  const flagAt = (t: TabId) => (refs.length ? flaggedAt(refs, { projectId: nav.projectId, scope: nav.scope, area: t }).length > 0 : false);
  const ackTab = (t: TabId) => void import("../features/notices/live").then((m) => m.ackAt({ projectId: nav.projectId, scope: nav.scope, area: t }));
  const bar = useRef<HTMLElement>(null);
  const [edgeRef, edges] = useScrollEdges<HTMLElement>();

  // Aktiven Reiter ganz in Sicht holen (auch nach Drehen/Größenänderung), nicht unter die Randausblendung
  useEffect(() => {
    const reveal = (smooth: boolean) => revealInStrip(bar.current?.querySelector<HTMLElement>("[aria-selected='true']"), 32, smooth);
    reveal(false);
    const raf = requestAnimationFrame(() => reveal(false));
    const ro = new ResizeObserver(() => reveal(false));
    if (bar.current) ro.observe(bar.current);
    return () => (cancelAnimationFrame(raf), ro.disconnect());
  }, [nav.tab, nav.projectId, nav.scope]);

  // Federnde Reiter: beim Ziehen kurz verweilen öffnet den Reiter (das Ziehen läuft weiter);
  // direkt darauf ablegen führt die Standardwirkung des Reiters aus (z. B. Datei → Mail = Anhang).
  const zone = useDropZone<HTMLElement>({
    resolve: (target, p) => {
      const el = target.closest<HTMLElement>("[data-tab]");
      const tab = el?.dataset.tab as TabId | undefined;
      if (!el || !tab) return null;
      // Ablageziele kommen nach dem ersten Bild (features/dnd/lazyTargets.ts); bis dahin nimmt der Reiter nichts an
      const targets = targetsNow();
      if (!targets) return null;
      const a = targets.tabDrop(tab, p, () => navigate({ tab }));
      if (tab === nav.tab) a.spring = undefined;
      return a.run || a.spring ? { ...a, el } : null;
    },
  });
  const setBar = useCallback(
    (el: HTMLElement | null) => {
      (bar as { current: HTMLElement | null }).current = el;
      zone(el);
      edgeRef(el);
    },
    [zone, edgeRef],
  );

  // Rechtsklick auf einen Reiter: öffnen, Link kopieren, im Microsoft-Programm öffnen
  const menu = useMenu();
  const tabEntries = (t: TabId): MenuEntry[] => {
    const st = getState();
    const project = st.projects.find((p) => p.id === nav.projectId);
    const channel = project ? st.channels.find((c) => c.id === project.teamsChannelId) : undefined;
    const root = st.fileRoots.find((r) => r.id === (nav.projectId ? projectRootId(nav.projectId) : nav.scope === "personal" ? `root:personal:${st.me}` : "root:company"));
    const external: Partial<Record<TabId, MenuEntry>> = {
      mail: openInEntry("outlook", outlookCompose(), tr("common.openInOutlook")),
      calendar: openInEntry("outlook", outlookCalendar(), tr("common.openInOutlook")),
      contacts: openInEntry("outlook", outlookPeople(), tr("common.openInOutlook")),
      tasks: project ? openInEntry("planner", plannerPlan(st, project), tr("common.openInPlanner")) : undefined,
      chat: channel ? openInEntry("teams", teamsConversation(st, channel), tr("common.openInTeams")) : undefined,
      files: root ? openInEntry(root.kind === "personal" ? "onedrive" : "sharepoint", rootWebUrl(st, root), root.kind === "personal" ? tr("common.openInOnedrive") : tr("common.openInSharepoint")) : undefined,
    };
    const pinned = mobileTabs.pinned.includes(t);
    return [
      { label: tr("common.open2"), icon: TAB_META[t].icon(16), disabled: nav.tab === t, onSelect: () => navigate({ tab: t }) },
      mobile && mobileTabs.more.length
        ? { label: pinned ? tr("shell.unpinFromTabBar") : tr("shell.pinToTabBar"), icon: pinned ? <PinOff size={16} /> : <Pin size={16} />, disabled: pinned ? mobileTabs.pinned.length < 2 : mobileTabs.pinned.length >= MOBILE_TAB_SLOTS, onSelect: () => togglePinned(tabSet, all, t) }
        : null,
      { label: tr("common.copyLink"), icon: <Copy size={16} />, onSelect: () => copyText(viewLink(st, nav.projectId, nav.scope, t), tr("common.linkCopied")) },
      external[t] ? "divider" : null,
      external[t] ?? null,
      canHideTab(t) ? "divider" : null,
      canHideTab(t) ? { label: tr("modules.hideTab"), icon: <EyeOff size={16} />, disabled: all.length < 2, onSelect: () => hideTab(t) } : null,
    ];
  };

  return (
    <div className={`tabbar${tabs.length > 8 ? " is-many" : ""}`}>
      {props.lead}
      <nav ref={setBar} className="tabs app-fade-x" role="tablist" aria-label={tr("shell.tabs")}>
        {tabs.map((t) => {
          const on = nav.tab === t;
          const meta = TAB_META[t];
          return (
            <button
              key={t}
              type="button"
              role="tab"
              aria-selected={on}
              aria-label={TAB_LABEL[t]}
              data-tip={!on && (mobile || tabs.length > 8) ? TAB_LABEL[t] : undefined}
              className={`tab is-${meta.color}${on ? " is-on" : ""}`}
              data-tab={t}
              onClick={() => navigate({ tab: t })}
              onContextMenu={(e) => menu.openAt(e, tabEntries(t), TAB_LABEL[t])}
            >
              <span className="tab-icon"><Emoji name={TAB_EMOJI[t]} size={18} /></span>
              <span className="tab-label">{TAB_LABEL[t]}</span>
              {flagAt(t) && <NoticeFlag className="tab-flag" onAck={() => ackTab(t)} card={`tab|${t}|${nav.scope}|${nav.projectId ?? "-"}`} cardN={counts[t] ?? 0} />}
              {counts[t] ? (
                <span className="tab-count app-num" data-tip={countTip(getState(), t, nav.scope, nav.projectId)} data-count-card={`tab|${t}|${nav.scope}|${nav.projectId ?? "-"}`} data-count-n={counts[t]}>
                  {counts[t]}
                </span>
              ) : null}
            </button>
          );
        })}
        {mobile && mobileTabs.more.length > 0 && (
          <button
            type="button"
            className={`tab tab-more is-grey${mobileTabs.more.includes(nav.tab) ? " is-on" : ""}`}
            aria-haspopup="dialog"
            aria-expanded={moreOpen}
            onClick={() => setMoreOpen(true)}
          >
            <span className="tab-icon">
              <Ellipsis size={18} />
            </span>
            <span className="tab-label">{tr("shell.more")}</span>
            {mobileTabs.more.some((t) => counts[t]) ? <span className="tab-count app-num">{mobileTabs.more.reduce((n, t) => n + (counts[t] ?? 0), 0)}</span> : null}
          </button>
        )}
      </nav>
      {moreOpen && <MoreSheet set={tabSet} all={all} pinned={mobileTabs.pinned} more={mobileTabs.more} active={nav.tab} counts={counts} onClose={() => setMoreOpen(false)} />}
      {!mobile && (edges.start || edges.end) && (
        <IconBtn
          className="tabbar-more"
          label={tr("shell.moreTabs")}
          icon={<ChevronDown size={16} />}
          onClick={(e) =>
            menu.openBelow(
              e.currentTarget,
              hiddenInStrip(bar.current)
                .map((el) => el.dataset.tab as TabId)
                .filter(Boolean)
                .map((t) => ({ label: TAB_LABEL[t], icon: TAB_META[t].icon(16), hint: counts[t] ? String(counts[t]) : undefined, onSelect: () => navigate({ tab: t }) })),
              tr("shell.moreTabs"),
            )
          }
        />
      )}
      {menu.element}
      <Ladeleiste />
      {inTab ? (
        <div className="tabbar-actions">{props.actions}</div>
      ) : (
        (nav.projectId || (!mobile && canOpenTabs())) && (
          <div className="tabbar-actions">
            {/* gezeigter Ort rechts daneben, mit dem nächsten Reiter (links Dateien, rechts Mail: Anhang in den Ordner
                ziehen; store/tabs.ts) */}
            {!mobile && canOpenTabs() && <IconBtn label={tr("tabs.open")} shortcut={kbd("Mod T")} icon={<PanelRightOpen size={17} />} onClick={() => void openInTab({ scope: nav.scope, projectId: nav.projectId }, { tab: nextTabOf(all, nav.tab) })} />}
            {nav.projectId && <IconBtn label={tr("common.properties")} icon={<PanelRight size={18} />} on={ui.propsPeek} onClick={() => setPropsPeek(!ui.propsPeek)} />}
          </div>
        )
      )}
    </div>
  );
}

/** Reiter für sich ausblenden (wieder einblenden: Meine Einstellungen › Reiter, oder Rückgängig) */
function hideTab(tab: TabId) {
  mutate(tr("modules.tabHidden", { tab: TAB_LABEL[tab] }), (d) => setTabHidden(d, tab, true));
  toast(tr("modules.tabHidden", { tab: TAB_LABEL[tab] }), { label: tr("common.undo"), run: () => mutate(tr("modules.tabShown", { tab: TAB_LABEL[tab] }), (d) => setTabHidden(d, tab, false)) });
}

/** „Mehr“-Blatt: die übrigen Bereiche als Liste; „Anpassen“ legt fest, welche vier in der Tab-Leiste stehen. */
function MoreSheet(props: { set: TabSet; all: TabId[]; pinned: TabId[]; more: TabId[]; active: TabId; counts: Partial<Record<TabId, number>>; onClose: () => void }) {
  const [edit, setEdit] = useState(false);
  const full = props.pinned.length >= MOBILE_TAB_SLOTS;
  return (
    <Dialog
      title={edit ? tr("shell.tabBar") : tr("shell.more")}
      className="tabs-more-sheet"
      onClose={props.onClose}
      footer={edit ? <Btn variant="primary" onClick={() => setEdit(false)}>{tr("common.done")}</Btn> : <Btn variant="ghost" onClick={() => setEdit(true)}>{tr("shell.customizeTabBar")}</Btn>}
    >
      <div className="tabs-more-list" role="list">
        {(edit ? props.all : props.more).map((t) => {
          const meta = TAB_META[t];
          const pinned = props.pinned.includes(t);
          return edit ? (
            <div key={t} role="listitem" className={`tabs-more-row is-${meta.color}${!pinned && full ? " is-disabled" : ""}`}>
              <span className="tabs-more-icon"><Emoji name={TAB_EMOJI[t]} size={18} /></span>
              <span className="tabs-more-label">{TAB_LABEL[t]}</span>
              <Checkbox
                checked={pinned}
                label={pinned ? tr("shell.unpinFromTabBar") : tr("shell.pinToTabBar")}
                onChange={() => (pinned ? props.pinned.length > 1 : !full) && togglePinned(props.set, props.all, t)}
              />
            </div>
          ) : (
            <button
              key={t}
              type="button"
              role="listitem"
              className={`tabs-more-row is-${meta.color}${props.active === t ? " is-on" : ""}`}
              onClick={() => {
                navigateMain({ tab: t });
                props.onClose();
              }}
            >
              <span className="tabs-more-icon"><Emoji name={TAB_EMOJI[t]} size={18} /></span>
              <span className="tabs-more-label">{TAB_LABEL[t]}</span>
              {props.counts[t] ? <span className="tab-count app-num">{props.counts[t]}</span> : null}
              <ChevronRight size={16} className="app-muted" />
            </button>
          );
        })}
      </div>
    </Dialog>
  );
}

/**
 * Zahlen an den Reitern – aus der zentralen Offen-Zählung (domain/selectors.ts `openCountOf`): Mail wie bisher,
 * Kalender = Termine, die jetzt zählen (an ihrem Tag, Einstellung `eventCount`), Aufgaben = offene (handlungsfähige)
 * Aufgaben. Ohne Projekt: Summe über die nicht archivierten Projekte (nur persönlich).
 */
/** Was die Zahl am Reiter zählt (Rückmeldung 20.11.: jede Zahl sagt, was sie zählt) */
function countTip(s: State, tab: TabId, scope: "personal" | "company", projectId: ID | null): string | undefined {
  // Ausnahmen (Beginn mit berg:work, Alter) stehen an jeder Zahl offener Mails – Rückmeldung 24.11.: offene Mail, keine Zahl
  if (tab === "mail") return projectId ? (mailsCountAsOpen(s) ? withMailExceptions(s, tr("tabcount.mailProject")) : tr("tabcount.mailProject")) : hideAssignedInInbox(s) ? withMailExceptions(s, tr("mailview.inboxCountTip")) : tr("mailview.inboxUnreadTip");
  if (tab === "calendar") {
    // Termine zählen an ihrem Tag (Standard), ab dem Vortag oder sofort – die Zahl am Reiter folgt derselben Regel
    const mode = eventCountMode(s);
    if (mode === "eve") return projectId ? tr("tabcount.calendarProjectEve") : tr("tabcount.calendarEve");
    if (mode === "now") return projectId ? tr("tabcount.calendarProjectNow") : tr("tabcount.calendarNow");
    return projectId ? tr("tabcount.calendarProject") : tr("tabcount.calendar");
  }
  if (tab === "tasks") return projectId ? tr("tabcount.tasksProject") : tr("tabcount.tasks");
  if (tab === "files" && !projectId && scope === "personal") return tr("tabcount.files");
  return undefined;
}

function tabCounts(s: State, scope: "personal" | "company", projectId: ID | null): Partial<Record<TabId, number>> {
  // Unternehmensübersicht ohne Projekt: keine Summe über alle (wäre Rauschen in der Höhe der ganzen Firma)
  if (!projectId && scope === "company") return { mail: mailTabCount(s, { scope, projectId }) };
  const ids = projectId ? [projectId] : s.projects.filter((p) => !p.archived).map((p) => p.id);
  let calendar = 0;
  let tasks = 0;
  for (const id of ids) {
    const open = openCountOf(s, id, scope);
    calendar += open.events;
    tasks += open.tasks;
  }
  // Dateien (nur „Ich“): was noch einzusortieren ist – offene Downloads und Dateien im eigenen Eingang, dieselben, die in
  // die Zahl am eigenen Namen eingehen (domain/intake.ts). Rückmeldung 26.11.: auch oben bei „Dateien“ als Zahl zeigen,
  // sonst fällt nicht auf, was noch zu erledigen ist
  const files = !projectId && scope === "personal" ? intakeFileCount(s, intakeFolderIds(s, "personal")) + openDownloadsCount(s) : 0;
  return { mail: mailTabCount(s, { scope, projectId }), calendar, tasks, ...(files ? { files } : {}) };
}
