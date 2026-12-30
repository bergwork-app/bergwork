// Unternehmen › Projekte: alle Projekte als Notion-Datenbank (Tabelle/Board), sortier- und filterbar.

import { memo, useEffect, useMemo, useRef, useState, type MutableRefObject } from "react";
import { ArrowDown, ArrowUp, Calendar, Check, CheckSquare, ChevronDown, CircleDot, Clock, Folder, FolderInput, FolderKanban, FolderMinus, Hash, LayoutGrid, LayoutTemplate, MoreHorizontal, Pause, Pin, PinOff, Play, Plus, Search, Table2, Trash2, User, Users, X, PanelRightOpen } from "../../ui/icons";
import { calmUi } from "../../shell/theme";
import type { ViewProps } from "../registry";
import type { Person, Project, State, TaskColor } from "../../domain/types";
import { applyExternal, getState, mutate, peekSection, useSelect, useStateOf, undoThis } from "../../store/store";
import { kindLabel } from "../../domain/status";
import { navigate, usePaneGate, usePaneNav, canOpenTabs, openProjectInTab } from "../../store/nav";
import { openDialog, toast } from "../../store/ui";
import { projectLastActivity } from "../../domain/chat";
import { companyGroup, newSinceDone, openCountOf, person, progressOf, projectTitle, compareProjects } from "../../domain/selectors";
import { openActivity, pauseActivity, startActivity, trackedTimeByProject } from "../../domain/time";
import { companySetup, detectFolders, ignoreFolder, storageLabel } from "../../domain/workspace";
import { fmtDate, fmtDuration, fmtRelative } from "../../domain/dates";
import { useVorschau } from "../../store/projektvorschau";
import { Lesefortschritt, UebersichtVorschau } from "../../ui/Projektvorschau";
import { Lesestand, Avatar, AvatarStack, Btn, Checkbox, Empty, IconBtn, ProgressBar, ProjectIcon, Segments, Tag, colorVar, projectColor, useMobile, useNow } from "../../ui/primitives";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { whenDrawn } from "../../ui/whenDrawn";
import { usePopover } from "../../ui/popover";
import "./projects.css";
import "../../i18n/mobil3";
import { t } from "../../i18n";
import { fmtPercent } from "../../i18n/format";
import { Windowed } from "../../ui/windowed";
import { mergeRefs, useRemembered, useRememberedScroll } from "../../ui/remember";
import { useListJump } from "../../ui/scrollJump";
import { useViewPref } from "../../ui/ansicht";
import { numberEntry } from "./numberAction";
import { isPinned, setPinned } from "../../domain/pins";
import { importFolders, vanishedProjects } from "../../domain/folder-projects";
import { outsideMain } from "../../domain/release-project";
import { deletionHints, deletionOf, dismissDeletions } from "../../domain/release-project";
import "../../i18n/projekt-loeschen";
import { dismissVanished, partsText, releaseProjects } from "./release";
import { canManageCompany, hasRight } from "../../domain/onboarding";
import { graphSync } from "../../graph/boot";
import { refreshLocalCandidates } from "./localCandidates";
import { dateVariables, deadlineLabel, deadlineOf, setDeadlineVariable } from "../../domain/deadline";
import { matcher } from "../../domain/fold";
import "../../i18n/ansichten";
import { clickSelect, hasMods, keySelect, modsOf, only, prune, typeAhead, useSelection } from "../../ui/selection";
import { inShell, overlayOpen } from "../../ui/keys";
import { doneEntry, doneTip } from "../../shell/projectDone";
import { ColumnGrip, contentWidth, resizedJustNow } from "../../ui/columnGrip";

type Group = ReturnType<typeof companyGroup>;
const GROUPS: { key: Group; label: string; color: TaskColor }[] = [
  { key: "active", get label() { return t("projects.active"); }, color: "blue" },
  // Namen der Grundarten aus der Unternehmenseinstellung – dieselben wie in der Projektleiste
  { key: "waiting", get label() { return kindLabel("waiting", getState()); }, color: "orange" },
  { key: "done", get label() { return kindLabel("done", getState()); }, color: "green" },
  { key: "archived", get label() { return t("common.archive"); }, color: "grey" },
];
const groupOf = (key: Group) => GROUPS.find((g) => g.key === key)!;
/**
 * Woraus Zeilen, Karten und Zahlen rechnen (#392). Was nicht hier steht, weckt die Ansicht nicht: Dateien, Abgleich und die
 * Buchhaltung von Dateiabgleich und Automationen (`filesMissing`, `automationCursors` …) zeichneten sie vorher jedes Mal
 * ganz neu. Mails nur, wenn schon geparst: beim Start kommt die Offen-Zahl aus dem Auszug (domain/digest.ts).
 * Neuer Lesezugriff → hier ergänzen, ProjectsView.abos.test.ts meldet fehlende.
 */
const ROWS = (s: State) => [s.projects, s.people, s.tasks, s.buckets, s.templates, peekSection(s, "mails"), s.conversations, s.mailboxes, s.events, s.activities, s.channels, s.chat, s.setup, s.personalSetup, s.company];
/** … dazu Hinweise, leere Übersicht und Menüs */
const BEREICHE = (s: State) => [...ROWS(s), s.fileRoots, s.folderCandidates, s.notebooks, s.deletionsSeen, s.graph?.deletions, s.graph?.docs?.setup, s.graph?.account, !!s.graph];
type SortKey = "number" | "name" | "progress" | "open" | "due" | "time" | "activity";

export default function ProjectsView(_props: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { navigate } = usePaneNav();
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const s = useStateOf(BEREICHE);
  const vorschau = useVorschau(s);
  // laufende Zeit, „gestern“ und überfällige Termine gehen auch weiter, wenn sich sonst nichts ändert
  const minute = useNow(60_000);
  const now = new Date();
  const mobile = useMobile();
  const [view, setView] = useViewPref<"table" | "board">("bergwork:projects-view", "table");
  const [q, setQ] = useState("");
  const [searchOpen, setSearchOpen] = useState(false);
  // Aufgeklapptes und Scrollstelle bleiben gemerkt (Rückmeldung 20.11.)
  const [foundOpen, setFoundOpen] = useRemembered("projects:foundOpen", !mobile);
  const tableScroll = useRememberedScroll("projects:table");
  // Tabelle und Handy-Liste sind nie gleichzeitig da: ein Sprungknopf für die jeweils gezeigte
  const toTop = useListJump();
  const [show, setShow] = useState<Group[]>(["active", "waiting", "done"]);
  // Spaltenbreiten (Explorer: Kopfrand ziehen, Doppelklick passt) – gemerkt wie die Sortierung
  const [colWidths, setColWidths] = useViewPref<number[] | null>("projects:colwidths", null);
  // Sortierung bleibt gemerkt (Explorer/Outlook), wie Ansicht und Filter
  const [sort, setSortPref] = useViewPref<{ key: SortKey; dir: 1 | -1 }>("projects:sort", { key: "number", dir: 1 });
  const setSort = (f: (x: typeof sort) => typeof sort) => setSortPref(f(sort));
  const menu = useMenu();
  const statusPop = usePopover();
  const found = detectFolders(s);
  // Hauptablage lokal/Netzlaufwerk: Unterordner beim Öffnen frisch lesen
  const storageKey = `${companySetup(s).projectsStorage.kind}|${companySetup(s).projectsStorage.url}|${companySetup(s).projectsStorage.path}`;
  useEffect(() => void refreshLocalCandidates(), [storageKey]);
  // Noch keine Hauptablage gewählt (Einrichtung übersprungen, keine Einrichtung im gemeinsamen Team gefunden):
  // sagen, was zu tun ist, statt nur „Noch keine Projekte“ (Bürotest 20.11.2026)
  const noStorage = !s.projects.length && !found.length && !companySetup(s).completedAt && !s.graph?.docs?.setup;
  const manage = canManageCompany(s.people.find((p) => p.id === s.me), s);
  const oneDriveRoot = companySetup(s).projectsStorage.kind === "onedrive" && !companySetup(s).projectsStorage.path && !!s.graph;
  // Hauptablage gewählt, aber nicht lesbar (Ordner fehlt, keine Rechte, Netz): sichtbar machen statt leerer Liste
  // (steht im Abgleich, nicht im Zustand: bei jeder Änderung nachgesehen, geweckt nur, wenn es wechselt)
  const driveLimited = useSelect(() => graphSync()?.status().limited.find((x) => x === "projectsDrive" || x === t("sync.temporary", { name: "projectsDrive" })));
  // Mehrfachauswahl in „Ordner ohne Projekt“ → alle (bzw. die gewählten) auf einmal als Projekte anlegen
  // Projekte außerhalb der Hauptablage (nach einem Wechsel): „Nicht mehr als Projekt führen“ (domain/release-project.ts)
  const outside = useMemo(() => outsideMain(s), [s.projects, s.fileRoots, s.setup]);
  const [outsideOpen, setOutsideOpen] = useRemembered("projects:outsideOpen", true);
  // Projektordner im Explorer gelöscht/verschoben: archiviert, hier genannt mit dem, was in Microsoft 365 bleibt
  // von Kollegen mit „Projekt löschen…“ gelöscht (domain/release-project.ts): eigener Hinweis mit Name statt „fehlt“
  const vanished = useMemo(() => vanishedProjects(s).filter((p) => !deletionOf(s, p)), [s.projects, s.fileRoots, s.graph?.deletions]);
  const deleted = useMemo(() => deletionHints(s), [s.projects, s.fileRoots, s.graph?.deletions, s.deletionsSeen]);
  const [pickedFolders, setPickedFolders] = useState<Set<string>>(() => new Set());
  const picked = found.filter((f) => pickedFolders.has(f.candidate.id));
  const importMany = () => {
    const ids = (picked.length ? picked : found).map((f) => f.candidate.id);
    let made: string[] = [];
    mutate(t("folderProjects.imported", { count: ids.length }), (d) => void (made = importFolders(d, ids)));
    setPickedFolders(new Set());
    toast(t("folderProjects.imported", { count: made.length }), { label: t("common.undo"), run: undoThis() });
  };

  const rows = useMemo(() => {
    const timeOf = trackedTimeByProject(s);
    const byTitle = compareProjects(s);
    const byNumber = new Intl.Collator(undefined, { numeric: true });
    const hit = matcher(q); // Suchform der App (domain/fold.ts)
    return s.projects
      .filter((p) => show.includes(companyGroup(s, p)))
      .filter((p) => !q || hit(projectTitle(p, s), p.number, ...p.variables.map((v) => v.value)))
      .map((p) => ({ p, group: companyGroup(s, p), progress: progressOf(s, p.id), open: openCountOf(s, p.id, "company"), due: deadlineOf(s, p), time: timeOf(p.id), last: projectLastActivity(s, p) }))
      .sort((a, b) => {
        // nach Nummer: Projekte ohne Nummer nach ihrem Namen hinten (in beiden Richtungen), nicht immer oben
        if (sort.key === "number" && !a.p.number.trim() !== !b.p.number.trim()) return a.p.number.trim() ? -1 : 1;
        if (sort.key === "number" && !a.p.number.trim()) return byTitle(a.p, b.p);
        if (sort.key === "number") return byNumber.compare(a.p.number, b.p.number) * sort.dir;
        const v = (r: typeof a) =>
          sort.key === "number" ? r.p.number : sort.key === "name" ? r.p.name : sort.key === "progress" ? r.progress.percent ?? -1 : sort.key === "open" ? r.open.total : sort.key === "due" ? r.due || "9999" : sort.key === "time" ? r.time : r.last;
        const x = v(a);
        const y = v(b);
        return (x < y ? -1 : x > y ? 1 : 0) * sort.dir;
      });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...ROWS(s), minute, q, show, sort]);

  // Mehrfachauswahl (ui/selection.ts): Klick öffnet wie bisher, Strg/Umschalt wählen; Menü wirkt auf alle
  const multi = useSelection();
  const { set: setPicks, ref: picksRef } = multi;
  const order = useMemo(() => rows.map((r) => r.p.id), [rows]);
  useEffect(() => {
    // nur setzen, wenn etwas herausfällt: sonst liefe die Ansicht nach jeder neuen Reihenfolge ein zweites Mal
    const next = prune(picksRef.current, order);
    if (next !== picksRef.current) setPicks(next);
  }, [order, setPicks, picksRef]);
  const picks = multi.sel.ids;
  const onRow = (e: React.MouseEvent, p: Project) => {
    const m = modsOf(e);
    if (!hasMods(m) || mobile) {
      multi.set({ ids: [], anchor: p.id, cursor: p.id });
      return navigate({ projectId: p.id, scope: "company" });
    }
    e.preventDefault();
    multi.set((cur) => clickSelect(cur, p.id, order, m));
  };
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      if ((e.target as HTMLElement).closest("input, textarea, select, [contenteditable='true']") || overlayOpen() || inShell(e)) return;
      if (!((e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && !e.shiftKey) || (e.key === "Escape" && picksRef.current.ids.length))) return;
      const next = keySelect(picksRef.current, order, e);
      if (!next) return;
      e.preventDefault();
      setPicks(next);
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [order, setPicks, picksRef]);
  const manyEntries = (ids: string[]): MenuEntry[] => {
    const list = s.projects.filter((p) => ids.includes(p.id));
    const archived = list.every((p) => p.archived);
    const setArchived = (v: boolean) => {
      mutate(v ? t("common.projectArchived") : t("common.projectRestored"), (d) => d.projects.forEach((p) => ids.includes(p.id) && (p.archived = v)));
      multi.set(only(null));
      toast(v ? t("common.projectArchived") : t("common.projectRestored"), { label: t("common.undo"), run: undoThis() });
    };
    return [
      archived ? { label: t("common.restore"), onSelect: () => setArchived(false) } : { label: t("common.archive2"), onSelect: () => setArchived(true) },
      { label: t("release.entry"), icon: <FolderMinus size={16} />, onSelect: () => (multi.set(only(null)), releaseProjects(ids)) },
    ];
  };
  // Tippen springt zu Nummer oder Name (Zeile mit Fokus)
  const jump = useMemo(() => typeAhead<Project>((x) => [x.name, x.number]), []);
  /**
   * Fokus sofort auf die Zeile, nicht erst im nächsten Bild: sonst traf ein schnelles Enter nach Umschalt+↓ auf einem
   * ausgelasteten Rechner noch die alte Zeile und öffnete das falsche Projekt (basics.spec.ts:170 im Kandidaten 0.1.54).
   * Eine noch nicht gezeichnete Zeile (lange Liste, Pos1/Ende) bekommt ihn, sobald die Liste sie zeichnet (ui/whenDrawn.ts).
   */
  const focusRow = (id: string) => {
    const go = (el: HTMLElement) => {
      el.focus();
      el.scrollIntoView({ block: "nearest" });
    };
    // i18n-ignore (Protokoll, nicht für Nutzer)
    whenDrawn(document.querySelector<HTMLElement>(".pv-table tbody"), `[data-project-row="${CSS.escape(id)}"]`, go, { area: "projekte", what: "Projektzeile nach Pfeil/Pos1/Ende" });
  };
  /** Zeile mit Fokus: ↑/↓/Pos1/Ende bewegen (Umschalt erweitert), Enter öffnet, Strg+Leertaste schaltet um */
  const onRowKey = (e: React.KeyboardEvent, p: Project) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") return navigate({ projectId: p.id, scope: "company" });
    const hit = jump(e, rows.map((r) => r.p));
    if (hit) {
      e.preventDefault();
      multi.set({ ...multi.ref.current, cursor: hit.id, anchor: hit.id });
      focusRow(hit.id);
      return;
    }
    const cur = multi.ref.current.cursor ? multi.ref.current : { ...multi.ref.current, cursor: p.id, anchor: multi.ref.current.anchor ?? p.id };
    const next = keySelect(cur, order, e.nativeEvent, {});
    if (!next) return;
    e.preventDefault();
    // ohne Umschalt/Strg nur den Fokus bewegen (öffnen ist Enter), mit Umschalt/Strg wie in jeder Liste
    multi.set(e.shiftKey || e.ctrlKey || e.metaKey ? next : { ...multi.ref.current, cursor: next.cursor, anchor: next.cursor });
    if (next.cursor) focusRow(next.cursor);
  };
  const menuFor = (p: Project) => (picks.length > 1 && picks.includes(p.id) ? manyEntries(picks) : entries(p));

  const entries = (p: Project): MenuEntry[] => {
    const running = openActivity(s)?.projectId === p.id;
    return [
      { label: t("common.open2"), onSelect: () => navigate({ projectId: p.id, scope: "company" }) },
      canOpenTabs() ? { label: t("tabs.open"), icon: <PanelRightOpen size={16} />, onSelect: () => void openProjectInTab(p.id, { scope: "company" }) } : null,
      { label: running ? t("common.pauseActivity") : t("common.startActivity"), icon: running ? <Pause size={16} /> : <Play size={16} />, onSelect: () => mutate(t("common.activity"), (d) => (running ? pauseActivity(d) : startActivity(d, p.id)), { undoable: false }) },
      // persönlich anheften: steht dann oben in der Projektleiste (domain/pins.ts)
      p.archived ? null : isPinned(s, p.id) ? { label: t("sidebar.unpin"), icon: <PinOff size={16} />, onSelect: () => mutate(t("sidebar.projectUnpinned"), (d) => setPinned(d, p.id, false)) } : { label: t("sidebar.pin"), icon: <Pin size={16} />, onSelect: () => mutate(t("sidebar.projectPinned"), (d) => setPinned(d, p.id, true)) },
      "divider",
      { label: t("common.variablesRoles"), opens: true, onSelect: () => openDialog({ type: "project-settings", projectId: p.id, section: "variables" }) },
      numberEntry(s, p),
      { label: t("common.saveAsTemplate"), icon: <LayoutTemplate size={16} />, opens: true, onSelect: () => openDialog({ type: "save-template", projectId: p.id }) },
      "divider",
      doneEntry(p),
      p.archived
        ? { label: t("common.restore"), onSelect: () => mutate(t("common.projectRestored"), (d) => { d.projects.find((x) => x.id === p.id)!.archived = false; }) }
        : { label: t("common.archive2"), onSelect: () => { mutate(t("common.projectArchived"), (d) => { d.projects.find((x) => x.id === p.id)!.archived = true; }); toast(t("common.archived2", { name: p.name })); } },
      { label: t("release.entry"), icon: <FolderMinus size={16} />, onSelect: () => releaseProjects([p.id]) },
      hasRight(s, "createProjects") ? { label: t("pdel.entry"), icon: <Trash2 size={16} />, danger: true, opens: true, onSelect: () => openDialog({ type: "delete-project", projectId: p.id }) } : null,
    ];
  };

  // Zeilen sind gemerkt (`Row`): die Handler lesen über den Ref immer die des letzten Zeichnens
  const rowApi = useRef<RowApi>(null!);
  rowApi.current = { click: onRow, key: onRowKey, menuAt: (e, p) => menu.openAt(e, menuFor(p), p.name), menuBelow: (el, p) => menu.openBelow(el, menuFor(p), p.name) };
  const runningIn = openActivity(s)?.projectId;

  const head = (key: SortKey, label: string, icon: JSX.Element, className?: string, onContextMenu?: (e: React.MouseEvent) => void) => (
    <th className={className} onContextMenu={onContextMenu}>
      <button type="button" className="th-sort" onClick={(e) => !resizedJustNow(e) && setSort((x) => ({ key, dir: x.key === key ? (x.dir === 1 ? -1 : 1) : 1 }))}>
        {icon}
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button>
      <ColumnGrip
        onWidth={(px, grip) => {
          const th = grip.closest("th")!;
          const all = Array.from(th.parentElement!.children) as HTMLElement[];
          // beim ersten Ziehen alle Spalten so festhalten, wie sie gerade sind (sonst wäre eine Breite nur ein Minimum)
          const next = colWidths && colWidths.length === all.length ? [...colWidths] : all.map((c) => Math.round(c.getBoundingClientRect().width));
          next[all.indexOf(th)] = px;
          setColWidths(next);
        }}
        measure={(grip) => {
          const th = grip.closest("th")!;
          const i = Array.from(th.parentElement!.children).indexOf(th);
          return contentWidth([th, ...Array.from(th.closest("table")!.querySelectorAll("tbody tr"), (tr) => tr.children[i])]);
        }}
      />
    </th>
  );

  return (
    <>
      <div className="app-toolbar">
        <Segments
          label={t("common.view")}
          value={view}
          onChange={setView}
          options={[
            { value: "table", label: <><Table2 size={14} />{!(mobile || calmUi) && t("projects.table")}</>, tip: t("common.table") },
            { value: "board", label: <><LayoutGrid size={14} />{!(mobile || calmUi) && " Board"}</>, tip: t("common.board") },
          ]}
        />
        <span className="app-sep" />
        <button type="button" className="pv-filter is-on" aria-haspopup="dialog" aria-expanded={statusPop.isOpen} onClick={(e) => statusPop.open(e.currentTarget)}>
          <CircleDot size={14} />
          {t("common.status")}
          <span className="pv-filter-dots" aria-label={GROUPS.filter((g) => show.includes(g.key)).map((g) => g.label).join(", ")}>
            {GROUPS.filter((g) => show.includes(g.key)).map((g) => (
              <span key={g.key} className="pv-filter-dot" style={{ background: colorVar(g.color) }} />
            ))}
          </span>
          <ChevronDown size={13} className="app-muted" />
        </button>
        {statusPop.render(
          () => (
            <div className="pv-status-pick" role="group" aria-label={t("common.status")}>
              {GROUPS.map((g) => {
                const on = show.includes(g.key);
                return (
                  <button key={g.key} type="button" role="checkbox" aria-checked={on} className="pv-status-row" onClick={() => setShow((x) => (on ? x.filter((y) => y !== g.key) : [...x, g.key]))}>
                    <Tag color={g.color} dot>
                      {g.label}
                    </Tag>
                    <span className="app-num app-muted">{s.projects.filter((p) => companyGroup(s, p) === g.key).length}</span>
                    <span className="pv-status-check">{on && <Check size={15} />}</span>
                  </button>
                );
              })}
            </div>
          ),
          { label: t("common.status") },
        )}
        <span className="app-spacer" />
        {mobile && !searchOpen && !q ? (
          <IconBtn label={t("common.search")} icon={<Search size={16} />} onClick={() => setSearchOpen(true)} />
        ) : (
          <label className="app-search">
            <Search size={14} />
            <input autoFocus={mobile} value={q} placeholder={t("common.search")} aria-label={t("projects.searchProjects")} onChange={(e) => setQ(e.target.value)} onBlur={() => setSearchOpen(false)} />
          </label>
        )}
        <button type="button" className="app-btn is-primary" aria-label={t("common.newProject")} onClick={() => openDialog({ type: "new-project" })}>
          <Plus size={15} />
          {!mobile && t("projects.new")}
        </button>
      </div>

      {driveLimited && !noStorage && (
        <div className="pv-found">
          <div className="app-callout is-yellow">
            <FolderInput size={16} />
            <div className="pv-found-body">
              <strong>{t("projects.storageUnreadable", { place: storageLabel(companySetup(s).projectsStorage) })}</strong>
              <p className="app-muted">{driveLimited === "projectsDrive" ? t("projects.storageUnreadableRights") : t("projects.storageUnreadableTemporary")}</p>
              {manage && (
                <div className="pv-found-row">
                  <Btn onClick={() => openDialog({ type: "company-setup", section: "storage" })}>{t("projects.chooseMainStorage")}</Btn>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {/* ganzes OneDrive als Hauptablage: Desktop, Dokumente … landen sonst als „Ordner ohne Projekt“ (Audit Projekte P2) */}
      {oneDriveRoot && !noStorage && (
        <div className="pv-found">
          <div className="app-callout is-yellow">
            <FolderInput size={16} />
            <div className="pv-found-body">
              <strong>{t("projects.oneDriveRoot")}</strong>
              <p className="app-muted">{t("projects.oneDriveRootHint")}</p>
              {manage && (
                <div className="pv-found-row">
                  <Btn onClick={() => openDialog({ type: "company-setup", section: "storage" })}>{t("projects.chooseMainStorage")}</Btn>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
      {deleted.length > 0 && (
        <div className="pv-found" data-testid="projects-deleted">
          <div className="app-callout is-yellow">
            <Trash2 size={16} />
            <div className="pv-found-body">
              <div className="pv-found-row">
                <strong data-tip={t("pdel.hintTip")}>{t("pdel.hintTitle", { count: deleted.length })}</strong>
                <span className="app-spacer" />
                <button type="button" className="app-btn is-ghost" onClick={() => applyExternal((d) => dismissDeletions(d, deleted))}>
                  {t("vanish.ok")}
                </button>
              </div>
              {deleted.map((h) => (
                <div key={h.project.id} className="pv-found-row">
                  <FolderKanban size={14} />
                  <span className="app-ellipsis">{projectTitle(h.project, s)}</span>
                  <span className="app-spacer" />
                  <span className="app-muted app-ellipsis">
                    {t("pdel.hintBy", { name: h.entry.by.name || h.entry.by.email || "?", date: fmtDate(h.entry.at) })}
                    {h.entry.folder === "kept" ? ` · ${t("pdel.hintKept")}` : ""}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {vanished.length > 0 && (
        <div className="pv-found" data-testid="projects-vanished">
          <div className="app-callout is-yellow">
            <FolderMinus size={16} />
            <div className="pv-found-body">
              <div className="pv-found-row">
                <strong data-tip={t("vanish.tip")}>{t("vanish.title", { count: vanished.length })}</strong>
                <span className="app-spacer" />
                <button type="button" className="app-btn is-ghost" onClick={() => dismissVanished(vanished.map((p) => p.id))}>
                  {t("vanish.ok")}
                </button>
              </div>
              {vanished.map((p) => (
                <div key={p.id} className="pv-found-row">
                  <FolderKanban size={14} />
                  <span className="app-ellipsis">{projectTitle(p, s)}</span>
                  <span className="app-spacer" />
                  <span className="app-muted app-ellipsis">{partsText(s, p)}</span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}
      {outside.length > 0 && (
        <div className="pv-found" data-testid="projects-outside">
          <div className="app-callout is-yellow">
            <FolderMinus size={16} />
            <div className="pv-found-body">
              <button type="button" className="pv-found-title" aria-expanded={outsideOpen} onClick={() => setOutsideOpen(!outsideOpen)}>
                <span>
                  {t("release.outside", { count: outside.length })} <span className="app-muted">· {storageLabel(companySetup(s).projectsStorage)}</span>
                </span>
                <ChevronDown size={14} className={`pv-found-chev${outsideOpen ? " is-open" : ""}`} />
              </button>
              {outsideOpen && outside.length > 1 && (
                <div className="pv-found-row pv-found-all">
                  <span className="app-spacer" />
                  <button type="button" className="app-btn" onClick={() => releaseProjects(outside.map((p) => p.id))}>
                    {t("release.all")}
                  </button>
                </div>
              )}
              {outsideOpen &&
                outside.map((p) => {
                  const loc = s.fileRoots.find((r) => r.id === `root:${p.id}`)?.storage;
                  return (
                    <div key={p.id} className="pv-found-row">
                      <FolderKanban size={14} />
                      <span className="app-ellipsis" data-tip={loc ? storageLabel(loc) : undefined}>
                        {projectTitle(p, s)}
                      </span>
                      <span className="app-spacer" />
                      {mobile ? (
                        <IconBtn label={t("release.entry")} icon={<FolderMinus size={16} />} onClick={() => releaseProjects([p.id])} />
                      ) : (
                        <button type="button" className="app-btn is-ghost" onClick={() => releaseProjects([p.id])}>
                          {t("release.entry")}
                        </button>
                      )}
                    </div>
                  );
                })}
            </div>
          </div>
        </div>
      )}
      {found.length > 0 && (
        <div className="pv-found">
          <div className="app-callout is-blue">
            <FolderInput size={16} className="app-fg-blue" />
            <div className="pv-found-body">
              <button type="button" className="pv-found-title" aria-expanded={foundOpen} onClick={() => setFoundOpen(!foundOpen)}>
                <span>
                  {found.length === 1 ? t("projects.n1Folder") : t("projects.folders", { count: found.length })} {t("projects.withoutProject2")} <span className="app-muted">· {storageLabel(companySetup(s).projectsStorage)}</span>
                </span>
                <ChevronDown size={14} className={`pv-found-chev${foundOpen ? " is-open" : ""}`} />
              </button>
              {foundOpen && found.length > 1 && hasRight(s, "createProjects") && (
                <div className="pv-found-row pv-found-all">
                  <Checkbox checked={picked.length === found.length} label={t("folderProjects.selectAll")} onChange={(v) => setPickedFolders(v ? new Set(found.map((f) => f.candidate.id)) : new Set())} />
                  <span className="app-muted">{picked.length ? t("folderProjects.selected", { count: picked.length }) : t("folderProjects.selectAll")}</span>
                  <span className="app-spacer" />
                  <button type="button" className="app-btn" onClick={importMany}>
                    {picked.length ? t("folderProjects.importSome", { count: picked.length }) : t("folderProjects.importAll")}
                  </button>
                </div>
              )}
              {foundOpen && found.map((f) => (
                <div key={f.candidate.id} className="pv-found-row">
                  {found.length > 1 && hasRight(s, "createProjects") ? (
                    <Checkbox checked={pickedFolders.has(f.candidate.id)} label={f.candidate.name} onChange={(v) => setPickedFolders((x) => { const n = new Set(x); if (v) n.add(f.candidate.id); else n.delete(f.candidate.id); return n; })} />
                  ) : null}
                  <Folder size={14} />
                  <span className="app-ellipsis">{f.candidate.name}</span>
                  <span className="app-spacer" />
                  {mobile ? (
                    <IconBtn label={t("common.noProject")} icon={<X size={16} />} onClick={() => mutate(t("common.noProject"), (d) => ignoreFolder(d, f.candidate.id))} />
                  ) : (
                    <button type="button" className="app-btn is-ghost" onClick={() => mutate(t("common.noProject"), (d) => ignoreFolder(d, f.candidate.id))}>
                      {t("common.noProject")}
                    </button>
                  )}
                  <button type="button" className="app-btn" onClick={() => openDialog({ type: "new-project", folderId: f.candidate.id })}>
                    {t("common.asProject")}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {!rows.length && !vorschau ? (
        <Lesestand mitte bereich="projectsDrive">
          {s.projects.length ? <Empty>{t("common.noResults")}</Empty> : noStorage ? (
            <div className="pv-found">
              <div className="app-callout is-blue">
                <FolderInput size={16} className="app-fg-blue" />
                <div className="pv-found-body">
                  <strong>{t("projects.storageMissingTitle")}</strong>
                  <p>{t("projects.storageMissingText")}</p>
                  {!manage && <p className="app-muted">{t("projects.storageMissingOthers")}</p>}
                  <div className="pv-found-row">
                    {manage && (
                      <Btn variant="primary" icon={<Folder size={14} />} onClick={() => openDialog({ type: "company-setup", section: "storage" })}>
                        {t("projects.chooseMainStorage")}
                      </Btn>
                    )}
                    <Btn icon={<Plus size={14} />} onClick={() => openDialog({ type: "new-project" })}>
                      {t("common.newProject")}
                    </Btn>
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <Empty
              action={
                <>
                  <Btn icon={<Plus size={14} />} onClick={() => openDialog({ type: "new-project" })}>
                    {t("common.newProject")}
                  </Btn>
                  {manage && s.graph?.account && (
                    <Btn icon={<Folder size={14} />} onClick={() => openDialog({ type: "company-setup", section: "storage" })}>
                      {t("projects.changeMainStorage")}
                    </Btn>
                  )}
                </>
              }
            >
              {/* Hauptablage gewählt und gelesen, aber leer: sagen, wo gesucht wurde */}
              {s.graph?.account ? t("projects.noFoldersIn", { place: storageLabel(companySetup(s).projectsStorage) }) : t("projects.noProjectsYet")}
            </Empty>
          )}
        </Lesestand>
      ) : vorschau && mobile ? (
        <div className="pv-mlist">
          <UebersichtVorschau handy v={vorschau} q={q} sort={sort} oeffnen={(projectId) => navigate({ projectId, scope: "company" })} />
          <Lesefortschritt v={vorschau} />
        </div>
      ) : (vorschau || view === "table") && !mobile ? (
        <div className="pv-scroll" ref={mergeRefs(tableScroll, toTop.ref)}>
          <table className="app-table pv-table" style={colWidths ? { tableLayout: "fixed", width: colWidths.reduce((a, b) => a + b, 0), minWidth: 0 } : undefined}>
            {colWidths && (
              <colgroup>
                {colWidths.map((w, i) => (
                  <col key={i} style={{ width: w }} />
                ))}
              </colgroup>
            )}
            <thead>
              <tr>
                {head("name", t("common.project"), <FolderKanban size={14} />, "pv-col-name")}
                {head("number", t("shell.number"), <Hash size={14} />)}
                <th>{t("common.status")}</th>
                {head("progress", t("projects.progress"), <CheckSquare size={14} />)}
                {head("open", t("common.open"), <CheckSquare size={14} />)}
                <th>
                  <User size={14} />
                  {t("projects.lead")}
                </th>
                <th>
                  <Users size={14} />
                  {t("common.team")}
                </th>
                {head("due", deadlineLabel(s) ?? t("projects.due"), <Calendar size={14} />, undefined, (e) => menu.openAt(e, deadlineEntries(s), t("presets.deadlineColumn")))}
                {head("time", t("common.time"), <Clock size={14} />)}
                {head("activity", t("projects.activity"), <Clock size={14} />)}
                <th aria-label={t("common.actions")} />
              </tr>
            </thead>
            <tbody>
              {/* Hunderte Projekte: nur der sichtbare Ausschnitt */}
              {/* Zeile mit Tastatur-Cursor (Pfeile, Pos1/Ende) außerhalb des Ausschnitts: dorthin scrollen, damit sie gezeichnet wird */}
              {vorschau && <UebersichtVorschau v={vorschau} q={q} sort={sort} oeffnen={(projectId) => navigate({ projectId, scope: "company" })} />}
              <Windowed count={rows.length} estimate={37} tableColumns={11} reveal={multi.sel.cursor ? rows.findIndex((r) => r.p.id === multi.sel.cursor) : undefined} render={(i) => {
                const { p, group, progress, open, due, time, last } = rows[i]!;
                return (
                  <Row
                    key={p.id}
                    api={rowApi}
                    p={p}
                    people={s.people}
                    group={groupOf(group).label}
                    color={groupOf(group).color}
                    done={doneTip(s, p).join("\n")}
                    fresh={newSinceDone(s, p)}
                    percent={progress.percent}
                    open={open.total}
                    waiting={open.waiting}
                    openTip={open.total ? t("projects.tasksEmailsWaiting", { tasks: open.tasks, mails: open.mails, events: open.events, label: kindLabel("waiting", s), waiting: open.waiting }) : ""}
                    due={due ? fmtDate(due) : ""}
                    late={!!due && due < now.toISOString().slice(0, 10) && group !== "done"}
                    time={fmtDuration(time)}
                    last={fmtRelative(last, now)}
                    running={runningIn === p.id}
                    focusable={multi.sel.cursor ? multi.sel.cursor === p.id : i === 0}
                    picked={picks.includes(p.id)}
                  />
                );
              }} />
            </tbody>
          </table>
          {vorschau && <Lesefortschritt v={vorschau} />}
          {toTop.button}
        </div>
      ) : view === "table" && mobile ? (
        // Handy (Etappe 3): Zeilen statt Karten – acht statt vier je Bildschirm (Kachel, Name, Leitung · offen, Nummer,
        // Fortschritt als Linie); langes Drücken öffnet dasselbe Menü als Aktionsblatt
        <div className="pv-mlist" ref={toTop.ref}>
          {GROUPS.filter((g) => show.includes(g.key)).map((g) => {
            const list = rows.filter((r) => r.group === g.key);
            if (!list.length) return null;
            return (
              <section key={g.key} aria-label={g.label}>
                <h3 className="pv-mlist-head">
                  {g.label} <span className="app-count">{list.length}</span>
                </h3>
                {list.map(({ p, progress, open }) => {
                  const owner = person(s, p.ownerId);
                  return (
                    <button key={p.id} type="button" className="pv-mrow" data-clip-kind="project" data-clip-id={p.id} onClick={() => navigate({ projectId: p.id, scope: "company" })} onContextMenu={(e) => menu.openAt(e, entries(p), p.name)}>
                      <span className="pv-mrow-tile" style={{ ["--pc" as string]: `var(--tc-${projectColor(p)})` }}>
                        <ProjectIcon project={p} size={20} />
                      </span>
                      <span className="pv-mrow-text">
                        <span className="pv-mrow-name app-ellipsis">{p.name}</span>
                        <span className="pv-mrow-sub app-ellipsis">
                          {owner && <Avatar person={owner} size={18} title={false} />}
                          {/* Herkunft sichtbar: aus der Hauptablage übernommene Ordner haben noch keine Leitung (adoptMainFolder) */}
                          {owner?.name ?? (!p.ownerId ? t("mobil3.fromFolder") : null)}
                          {open.total > 0 && <span>· {t("mobil3.openCount", { count: open.total })}</span>}
                        </span>
                      </span>
                      <span className="pv-mrow-end">
                        <span className="app-num">{p.number || "—"}</span>
                        <ProgressBar percent={progress.percent} height={3} color={projectColor(p)} />
                      </span>
                    </button>
                  );
                })}
              </section>
            );
          })}
          {toTop.button}
        </div>
      ) : (
        <Board s={s} rows={rows.map((r) => r.p)} groups={GROUPS.filter((g) => show.includes(g.key))} onMenu={(e, p) => menu.openAt(e, entries(p), p.name)} />
      )}
      {menu.element}
    </>
  );
}

interface RowApi {
  click(e: React.MouseEvent, p: Project): void;
  key(e: React.KeyboardEvent, p: Project): void;
  menuAt(e: React.MouseEvent, p: Project): void;
  menuBelow(el: HTMLElement, p: Project): void;
}

/** Zeile der Tabelle, gemerkt: Texte und Zahlen kommen fertig, also zeichnet nur, wo sich etwas Sichtbares ändert (#392) */
const Row = memo(function Row({ api, p, people, group, color, done, fresh, percent, open, waiting, openTip, due, late, time, last, running, focusable, picked }: {
  api: MutableRefObject<RowApi>;
  p: Project;
  people: Person[];
  group: string;
  color: TaskColor;
  done: string;
  fresh: number;
  percent: number | null;
  open: number;
  waiting: number;
  openTip: string;
  due: string;
  late: boolean;
  time: string;
  last: string;
  running: boolean;
  focusable: boolean;
  picked: boolean;
}) {
  const by = (id: string | undefined) => people.find((x) => x.id === id);
  const owner = by(p.ownerId);
  return (
    <tr
      data-project-row={p.id}
      tabIndex={focusable ? 0 : -1}
      className={picked ? "is-selected" : undefined}
      aria-selected={picked || undefined}
      onClick={(e) => api.current.click(e, p)}
      onKeyDown={(e) => api.current.key(e, p)}
      onMouseDown={(e) => e.button === 1 && canOpenTabs() && e.preventDefault()}
      onAuxClick={(e) => e.button === 1 && canOpenTabs() && void openProjectInTab(p.id, { scope: "company", focus: false })}
      onContextMenu={(e) => api.current.menuAt(e, p)}
    >
      <td className="pv-col-name">
        <span className="pv-name">
          <ProjectIcon project={p} size={16} />
          <span className="app-ellipsis">{p.name}</span>
        </span>
      </td>
      <td className="app-num app-secondary">{p.number}</td>
      <td data-tip={done || undefined}>
        <Tag color={color} dot>
          {group}
        </Tag>
        {fresh > 0 && <span className="app-muted app-num pv-done-new"> +{fresh}</span>}
      </td>
      <td>
        <span className="pv-progress">
          <ProgressBar percent={percent} color={projectColor(p)} />
          <span className="app-num">{percent === null ? "—" : fmtPercent(percent / 100)}</span>
        </span>
      </td>
      <td className="app-num">
        {open ? (
          <span data-tip={openTip}>
            {open}
            {waiting ? <span className="app-muted"> +{waiting}</span> : null}
          </span>
        ) : (
          <span className="app-muted">—</span>
        )}
      </td>
      <td>{owner && <span className="pv-person"><Avatar person={owner} size={20} title={false} /> {owner.name.split(" ")[0]}</span>}</td>
      <td>
        <AvatarStack people={p.memberIds.map(by).filter((x): x is Person => !!x)} size={20} />
      </td>
      <td className={`app-num${late ? " pv-late" : ""}`}>{due || <span className="app-muted">—</span>}</td>
      <td className="app-num app-secondary">{time}</td>
      <td className="app-secondary">{last}</td>
      <td className="pv-actions" onClick={(e) => e.stopPropagation()}>
        <IconBtn small label={running ? t("common.pauseActivity") : t("common.startActivity")} className={running ? "is-running" : undefined} icon={running ? <Pause size={13} /> : <Play size={13} />} onClick={() => mutate(t("common.activity"), (d) => (running ? pauseActivity(d) : startActivity(d, p.id)), { undoable: false })} />
        <IconBtn small label={t("common.menu")} icon={<MoreHorizontal size={14} />} onClick={(e) => api.current.menuBelow(e.currentTarget, p)} />
      </td>
    </tr>
  );
});

/** Rechtsklick auf den Termin-Spaltenkopf: welche Datums-Eigenschaft als Termin gilt (Unternehmenseinstellung) */
function deadlineEntries(s: State): MenuEntry[] {
  const current = s.setup?.deadlineVariable;
  return [
    { label: t("presets.firstDate"), checked: !current, onSelect: () => mutate(t("presets.deadlineChanged"), (d) => setDeadlineVariable(d, undefined)) },
    "divider",
    ...dateVariables(s).map((v): MenuEntry => ({ label: v.label, checked: current === v.key, onSelect: () => mutate(t("presets.deadlineChanged"), (d) => setDeadlineVariable(d, v.key)) })),
  ];
}

function Board({ s, rows, groups, onMenu }: { s: State; rows: Project[]; groups: typeof GROUPS; onMenu: (e: React.MouseEvent, p: Project) => void }) {
  return (
    <div className="pv-board">
      {groups.map((g) => {
        const list = rows.filter((p) => companyGroup(s, p) === g.key);
        return (
          <section key={g.key} className="pv-col">
            <header className="pv-col-head">
              <Tag color={g.color} dot>
                {g.label}
              </Tag>
              <span className="app-count">{list.length}</span>
            </header>
            {list.map((p) => {
              const progress = progressOf(s, p.id);
              const open = openCountOf(s, p.id, "company");
              const owner = person(s, p.ownerId);
              return (
                <button key={p.id} type="button" className="pv-card" onClick={() => navigate({ projectId: p.id, scope: "company" })} onContextMenu={(e) => onMenu(e, p)}>
                  <span className="pv-card-title">
                    <ProjectIcon project={p} size={16} />
                    <span className="app-ellipsis">{p.name}</span>
                  </span>
                  <span className="pv-card-meta app-num" data-tip={open.total ? t("projects.tasksEmailsWaiting", { tasks: open.tasks, mails: open.mails, events: open.events, label: kindLabel("waiting", s), waiting: open.waiting }) : undefined}>
                    {p.number}
                    {open.total ? t("projects.open", { total: open.total }) : ""}
                  </span>
                  <span className="pv-progress">
                    <ProgressBar percent={progress.percent} color={projectColor(p)} />
                    <span className="app-num">{progress.percent === null ? "—" : fmtPercent(progress.percent / 100)}</span>
                  </span>
                  {owner && (
                    <span className="pv-person">
                      <Avatar person={owner} size={18} title={false} /> {owner.name}
                    </span>
                  )}
                </button>
              );
            })}
          </section>
        );
      })}
    </div>
  );
}
