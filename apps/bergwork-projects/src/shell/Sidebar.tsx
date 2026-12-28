// Projektleiste wie die Notion-Seitenleiste:
// oben die zwei Bereiche als eigene Einträge (eigener Name = persönlich, Firmenname = Unternehmen),
// darunter „Projekte“ mit dem Umschalter Meine/Alle, der NUR die Liste filtert, dann die Projekte.

import { useActivityRunning } from "../platform/activity";
import { nachladen } from "../ui/nachladen";
import { useReveal } from "../store/reveal";
import { baseIdOf, projectBases } from "../domain/project-bases";
import { goTo, looksLikeLocation } from "../features/locate/looks";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { mergeRefs, useRemembered, useRememberedScroll } from "../ui/remember";
import { Building2, CalendarDays, ChevronDown, ChevronRight, FileStack, FolderPlus, MoreHorizontal, Pause, Play, Plus, Search, Settings, PanelRightOpen, User, Users, X } from "../ui/icons";
import type { ID, Project, Scope, State } from "../domain/types";
import { getState, mutate, peekSection, useSelect } from "../store/store";
import { useNoticeFlagged, useNoticeRefs } from "./noticeBadge";
import { NoticeFlag } from "./NoticeFlag";
import { flaggedAt } from "../domain/notice-flags";
import { useCountClock } from "./useCountClock";
import { objectLink, objectLinkHtml, useClipTarget } from "../ui/clipboard";
import { getListFilter, navigate, openProject, projectWindowHash, scopeWindowHash, setListFilter, showListOf, useListFilter, useListPerson, useNavContext, canOpenTabs, openInTab, openProjectInTab } from "../store/nav";
import { openDialog } from "../store/ui";
import { circlePerson, eventCountMode, me, nextEventOf, openCountOf, personCircle, progressOf, projectTitle, scopeTitle, type Circle } from "../domain/selectors";
import { hiddenIn, listGroups, runningKey, showsTree, treeOrder } from "./projectGroups";
import { logDrawn } from "./drawnLog";
import { nextEventLabel } from "./nextEvent";
import { areaCountMode, companyIntakeCount, personalIntakeCount } from "../domain/intake";
import { withMailExceptions } from "../domain/mail-why";
import { openDownloadsCount } from "../domain/downloads";
import { kindLabel } from "../domain/status";
import { openActivity, pauseActivity, startActivity } from "../domain/time";
import { projectRootId } from "../domain/files";
import { Avatar, IconBtn, InlineText, ProjectIcon, ProgressBar, projectColor } from "../ui/primitives";
import { AREA_EMOJI, Emoji } from "../ui/emoji";
import { useMenu, type MenuEntry } from "../ui/menu";
import { assignConversations } from "../features/mail/bulk";
import { startDrag, useDropZone, type DragPayload, type DropAction } from "../ui/dnd";
import { canOpenWindows, openProjectWindow, openScopeWindow } from "../platform/fenster";
import { projectMoveLabel } from "../features/dnd/moveLabel";
import { withTargets } from "../features/dnd/lazyTargets";
import { projectDropTarget } from "../domain/files-drop";
import type { ProjectDropRequest } from "../features/files/ProjectDrop";
import { fromDataTransfer } from "../features/files/incoming";
import { BrandMark } from "./Brand";
import { Windowed } from "../ui/windowed";
import { t } from "../i18n";
import { fmtPercent } from "../i18n/format";
import { matcher } from "../domain/fold";
import { isPinned, pinBefore, visiblePinned } from "../domain/pins";
import { movePinnedRow } from "./pinMenu";
import { useProjectMenu, useSidebarExtras } from "./projectMenu";
import { useLaden } from "../store/laden";
import { Ladeleiste } from "../ui/Ladeleiste";
import { Loading } from "../ui/Loading";

const SidebarJump = nachladen("sidebar-jump", () => import("./SidebarJump"));

// Popover „wohin ablegen?“ erst beim ersten Ablegen auf ein Projekt laden
const ProjectDropPopover = nachladen("projekt-ablegen", () => import("../features/files/ProjectDrop").then((m) => ({ default: m.ProjectDropPopover })));

/** Datentyp beim Ziehen einer Mail-Konversation auf ein Projekt */
export { CONVERSATION_MIME } from "../features/mail/drag";

/** `rename`: beim Einblenden aus der Symbolleiste gleich dieses Projekt umbenennen (shell/SidebarRail.tsx) */
export function Sidebar({ rename = null }: { rename?: ID | null } = {}) {
  const lazyX = useSidebarExtras();
  // Neu zeichnen nur, wenn sich Projekte, ihre Kennzahlen (Aufgaben, Status, Mails), die Eingang-Zahlen (auch Dateien
  // in Ordnern „Einzusortieren“) oder die laufende Tätigkeit ändern – nicht bei jeder Änderung an Zeiten, Dateien, Chat.
  // Mails nach dem Start erst, wenn sie geparst sind (bis dahin Zahlen aus dem gespeicherten Auszug, domain/digest.ts)
  // Termine zählen mit (Rückmeldung 20.11.): nach dem Start auch sie erst, wenn sie geparst sind; die Uhr zeichnet neu, wenn
  // ein Termin vorbei ist oder der Tag wechselt (shell/useCountClock.ts)
  const live = useSelect((x) => [x.projects, x.tasks, x.buckets, peekSection(x, "mails"), peekSection(x, "events"), x.conversations, x.mailboxes, x.mailFolders, x.setup, x.personalSetup, x.templates, x.people, x.company, x.me, openActivity(x)?.projectId, runningKey(x), personalIntakeCount(x), companyIntakeCount(x)]);
  const s = getState();
  const clock = useCountClock();
  // Projekte, in denen mich ein Kollege benachrichtigt hat: ! vor der Zahl, rücken nach oben (#174, shell/noticeBadge.ts)
  const flagged = useNoticeFlagged();
  // ! am eigenen Namen bzw. an der Firma: offene Einträge ohne Projekt in diesem Bereich (#285)
  const noticeRefs = useNoticeRefs();
  const areaFlag = (scope: "personal" | "company") =>
    flaggedAt(noticeRefs, { projectId: null, scope }).length > 0 && <NoticeFlag onAck={() => void import("../features/notices/live").then((m) => m.ackAt({ projectId: null, scope }))} />;
  // nur Bereich und Projekt: ein Reiterwechsel zeichnet die Leiste nicht neu (store/nav.ts `useNavContext`)
  const nav = useNavContext();
  // „Projekte werden eingelesen …“ statt „Keine Projekte“, solange die Hauptablage gelesen wird (platform/activity.ts)
  const reading = useActivityRunning("projects");
  // Stand wird gelesen (erster Abgleich, Neuladen; store/laden.ts): Platzhalter statt „Nichts offen“
  const laden = useLaden();
  const filterScope = useListFilter();
  // Personenkreis: „Meine“, „Alle“ oder die im Menü daneben gewählte Person (store/nav.ts `showListOf`)
  const listPerson = useListPerson();
  const chosen = listPerson && listPerson !== s.me ? s.people.find((p) => p.id === listPerson) : undefined;
  const circle: Circle = filterScope === "personal" ? "personal" : chosen ? personCircle(chosen.id) : "company";
  const user = me(s);
  const [filter, setFilter] = useState<string | null>(null);
  // Aufgeklappte Gruppen und Scrollstelle bleiben gemerkt (Rückmeldung 20.11.: Scrollposition und Aufklappen immer merken)
  const [open, setOpen] = useRemembered<Record<string, boolean>>("sidebar:open", { active: true });
  const listScroll = useRememberedScroll("sidebar:list");
  // Sprung-Knopf und Pos1/Ende nachgeladen (shell/SidebarJump.tsx); die Liste merkt sich nur ihre Fläche
  const [listEl, setListEl] = useState<HTMLElement | null>(null);
  // Der zusammengesetzte Ref unten ist je Zeichnen neu, React ruft ihn also nach jedem Zeichnen erneut: nur ein neues
  // Element setzen. Ein setState mit demselben Element ließ die Seitenleiste bei jedem Reiterwechsel ein zweites Mal
  // zeichnen (alle Projektgruppen neu, Reiterwechsel 0.1.18 langsamer als 0.1.17)
  const listElRef = useRef<HTMLElement | null>(null);
  const keepList = useCallback((el: HTMLElement | null) => {
    if (!el || el === listElRef.current) return;
    listElRef.current = el;
    setListEl(el);
  }, []);
  const [renaming, setRenaming] = useState<ID | null>(rename);
  const menu = useMenu();
  // Ziehen auf Projekte (gemeinsames Drag & Drop): Mails zuordnen, Dateien ablegen, Aufgaben/Termine/Kontakte/
  // Notizen umhängen; kurzes Verweilen öffnet das Projekt (Ziehen läuft weiter)
  const [dropReq, setDropReq] = useState<ProjectDropRequest | null>(null);
  const [flash, setFlash] = useState<ID | null>(null);
  const flashTimer = useRef(0);
  useEffect(() => () => clearTimeout(flashTimer.current), []);
  const confirm = (id: ID) => {
    setFlash(id);
    clearTimeout(flashTimer.current);
    flashTimer.current = window.setTimeout(() => setFlash(null), 900);
  };
  const projectDrop = (p: Project, d: DragPayload, row: HTMLElement): DropAction | null => {
    const st = getState();
    const hasRoot = !p.archived && st.fileRoots.some((r) => r.id === projectRootId(p.id));
    const spring = nav.projectId === p.id ? undefined : () => openProject(p.id);
    const anchor = () => {
      const r = row.getBoundingClientRect();
      return { left: r.left + 8, top: r.top, right: r.right, bottom: r.bottom };
    };
    const base = { key: `project:${p.id}`, el: row, spring };
    switch (d.kind) {
      case "mail":
        return { ...base, label: t("common.assign"), effect: "move", run: (q) => assignConversations(q.items.map((i) => i.id), p.id) && confirm(p.id) };
      case "file":
        return hasRoot ? { ...base, label: t("shell.file"), run: (q) => setDropReq({ kind: "files", projectId: p.id, anchor: anchor(), ids: q.items.map((i) => i.id), copy: !!q.copy }) } : base.spring ? { ...base, label: "" } : null;
      case "os":
        return hasRoot ? { ...base, label: t("shell.file"), effect: "copy", run: (q) => q.data && setDropReq({ kind: "os", projectId: p.id, anchor: anchor(), incoming: fromDataTransfer(q.data) }) } : null;
      case "attachment": {
        const target = projectDropTarget(st, p.id);
        return target ? { ...base, label: t("common.saveToStorage"), effect: "copy", run: (q) => withTargets((m) => (m.toFolder(q, m.projectInbox(p.id) ?? target), confirm(p.id))) } : null;
      }
      default: {
        const label = projectMoveLabel(d);
        if (label) return { ...base, label, run: (q) => withTargets((m) => (m.moveItemsToProject(q, p.id), confirm(p.id))) };
        return spring ? { ...base, label: "" } : null;
      }
    }
  };
  // Projektzeile in die Gruppe „Angeheftet“ ziehen: dort einreihen (Linie vor bzw. nach der Zeile unter dem Zeiger)
  const pinDrop = (target: HTMLElement, d: DragPayload, pt: { x: number; y: number }): DropAction | null => {
    const group = target.closest<HTMLElement>('[data-group="pinned"]');
    const id = d.items[0]?.id;
    if (!group || !id || d.items.length !== 1) return null;
    const label = isPinned(getState(), id) ? t("sidebar.moveHere") : t("sidebar.pinHere");
    const row = target.closest<HTMLElement>("[data-project]");
    const order = visiblePinned(getState());
    if (!row) return { key: "pin:end", el: group, label, run: () => pinMove(id, null) };
    const r = row.getBoundingClientRect();
    const before = pt.y < r.top + r.height / 2;
    const at = order.indexOf(row.dataset.project!);
    const beforeId = before ? row.dataset.project! : (order[at + 1] ?? null);
    // an der eigenen Stelle: nichts zu tun
    if (row.dataset.project === id || beforeId === id) return null;
    row.dataset.pinAt = before ? "before" : "after";
    return { key: `pin:${row.dataset.project}:${row.dataset.pinAt}`, el: row, label, run: () => pinMove(id, beforeId) };
  };
  const pinMove = (id: ID, beforeId: ID | null) => mutate(isPinned(getState(), id) ? t("sidebar.pinnedMoved") : t("sidebar.projectPinned"), (dr) => pinBefore(dr, id, beforeId));

  // Mail auf Leerraum der Projektliste bzw. „Neues Projekt“ ziehen → neues Projekt aus der Mail (vorausgefüllt)
  const newFromMail = (el: HTMLElement | null, d: DragPayload): DropAction | null =>
    d.kind === "mail" && d.items.length === 1 ? { key: "new-project-from-mail", el, label: t("projects.newFromMail"), effect: "copy", run: (q) => openDialog({ type: "new-project", fromConversation: q.items[0]!.id }) } : null;
  const newZone = useDropZone<HTMLButtonElement>({ resolve: (target, d) => newFromMail(target.closest<HTMLElement>(".new-project"), d) });
  const listZone = useDropZone<HTMLDivElement>({
    projects: true,
    resolve: (target, d, pt) => {
      // ein wieder hineingezogenes Fenster (store/fenster-andocken.ts) wird nur Tab, nie angeheftet
      if (d.kind === "project") return d.items.some((i) => i.hash) ? null : pinDrop(target, d, pt);
      const row = target.closest<HTMLElement>("[data-project]");
      const p = row && getState().projects.find((x) => x.id === row.dataset.project);
      if (!row && !target.closest(".app-group-head")) return newFromMail(target.closest<HTMLElement>(".sidebar-list"), d);
      if (!row || !p) return null;
      const a = projectDrop(p, d, row);
      return a && !a.label ? { ...a, run: undefined } : a;
    },
  });

  // Ort → Kontext (features/locate/goTo.ts, store/reveal.ts): Projekt sichtbar machen – Textsuche/„Meine“-Filter, die es
  // verdecken, aufheben, hinscrollen und kurz hervorheben. (Gruppen/Überordner aufklappen: Seitenleiste mit Gruppen.)
  const reveal = useReveal();
  // Projekt-Überordner und Zwischenebenen (domain/project-bases.ts, project-depth.ts): auf/zu je Gerät gemerkt
  const [closedFolders, setClosedFolders] = useRemembered<Record<string, boolean>>("sidebar:folders", {});
  const [revealId, setRevealId] = useState<string | null>(null);
  useEffect(() => {
    if (!reveal) return;
    // Überordner und Gruppenkette aufklappen – auch ohne Projekt (Ort im Überordner selbst)
    const keys = [...(reveal.baseId ? [`base:${reveal.baseId}`] : []), ...reveal.groupIds.map((g) => `group:${g}`)];
    if (keys.some((k) => closedFolders[k])) setClosedFolders((c) => Object.fromEntries(Object.entries(c).filter(([k]) => !keys.includes(k))));
    if (!reveal.projectId) return;
    const p = s.projects.find((x) => x.id === reveal.projectId);
    if (!p) return;
    setRevealId(p.id);
    // Suchtreffer bleiben sichtbar (unter „Meine“ auch in „Weitere Projekte“), sonst Suche bzw. „Meine“ aufheben
    const found = !!filter?.trim() && matcher(filter)(projectTitle(p, s), p.number);
    if (filter && !found) setFilter(null);
    if (hiddenIn(s, p, circle) && !found && !visiblePinned(s).includes(p.id)) showListOf(null);
    // Zeile kann erst nach dem Aufklappen/Fenstern im DOM sein: ein paar Bilder lang suchen, dann freigeben
    let id = 0;
    let tries = 0;
    const find = () => {
      const row = document.querySelector<HTMLElement>(`.sidebar [data-project="${CSS.escape(p.id)}"]`);
      if (!row && (tries += 1) < 10) return void (id = requestAnimationFrame(find));
      if (row) {
        row.scrollIntoView({ block: "nearest" });
        row.classList.add("is-revealed");
        setTimeout(() => row.classList.remove("is-revealed"), 1200);
      }
      setTimeout(() => setRevealId(null), 1200);
    };
    id = requestAnimationFrame(find);
    return () => cancelAnimationFrame(id);
  }, [reveal?.seq]); // eslint-disable-line react-hooks/exhaustive-deps

  // Baum nur, wenn es mehr als die Firmen-Hauptablage oder Zwischenebenen gibt (sonst bleibt die Liste wie bisher)
  const tree = showsTree(s);
  const q = (filter ?? "").trim();
  // eine Suchform für alle Suchen (domain/fold.ts): „muehlenhof“, „26014“
  // Gruppen aller Projekte (shell/projectGroups.ts): gemerkt, solange sich weder der Zustand noch Kreis, Suche oder Uhr
  // ändern – ein Projektwechsel zeichnet die Leiste (gewählte Zeile), rechnet aber nicht ~300 Projekte neu ein.
  // Angeheftete (domain/pins.ts) stehen in jedem Kreis oben in eigener Reihenfolge und nicht noch einmal darunter
  const groups = useMemo(() => {
    const hit = matcher(q);
    return listGroups(s, circle, (p) => !q || hit(projectTitle(p, s), p.number), !!q, flagged);
  }, [s, live, circle, q, clock, flagged]); // eslint-disable-line react-hooks/exhaustive-deps
  // Protokoll (#267): was die Leiste im Hauptblock zeigt – mit `[projekte] Zahl unter „Meine“` (graph/teamlog-state.ts)
  // vergleichbar: fehlt die Zahl nur hier, hat die Leiste nicht neu gezeichnet; zählt das offene Projekt einen anderen
  // Bereich als die Liste, zeigt der Reiter eine Zahl, die Zeile keine
  useEffect(() => {
    const head = groups.find((g) => g.key === "active")?.projects ?? [];
    const timer = setTimeout(() => logDrawn(s, head, circle, nav.projectId ? nav.scope : null), 2000);
    return () => clearTimeout(timer);
  }, [groups, circle, nav.scope, nav.projectId]); // eslint-disable-line react-hooks/exhaustive-deps
  // „Geplant“ ist offen, bis man es zuklappt (gemerkte Stände kennen die Gruppe noch nicht); beim Suchen alles offen
  // die Gruppe des umzubenennenden Projekts ist offen (Umbenennen aus der Symbolleiste, #320)
  const isExpanded = (g: { key: string; label: string | null; projects: Project[] }) => g.label === null || (g.key === "planned" || g.key === "pinned" ? open[g.key] !== false : !!open[g.key]) || !!q || (!!renaming && g.projects.some((p) => p.id === renaming));

  // Suchfeld: ↑/↓ wandert durch die sichtbaren Treffer, Enter öffnet (VS Code, Slack). Ohne Pfeil gilt der erste Treffer
  const order = filter === null ? [] : groups.flatMap((g) => (!isExpanded(g) ? [] : g.label === null && tree ? treeOrder(s, g.projects, q ? {} : closedFolders) : g.projects.map((p) => p.id)));
  const [cursor, setCursor] = useState<ID | null>(null);
  useEffect(() => setCursor(null), [q, filter === null]); // eslint-disable-line react-hooks/exhaustive-deps
  const active = cursor && order.includes(cursor) ? cursor : q ? (order[0] ?? null) : null;
  useEffect(() => {
    if (!cursor) return;
    const id = requestAnimationFrame(() => document.querySelector<HTMLElement>(`.sidebar [data-project="${CSS.escape(cursor)}"]`)?.scrollIntoView({ block: "nearest" }));
    return () => cancelAnimationFrame(id);
  }, [cursor]);
  const filterKey = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === "Escape") return setFilter(null);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!order.length) return;
      const at = active ? order.indexOf(active) : -1;
      const next = e.key === "ArrowDown" ? Math.min(order.length - 1, at + 1) : Math.max(0, at - 1);
      setCursor(order[next]!);
    } else if (e.key === "Enter" && active) {
      e.preventDefault();
      openProject(active);
    }
  };

  // Zahl am eigenen Namen = Eingang (Unsortiertes), am Unternehmen = Unsortiertes im Firmenpostfach (domain/intake.ts);
  // früheres Verhalten (alles Offene aller Projekte) als persönliche Einstellung
  // Downloads zählen in beiden Arten mit (noch einzusortieren, Rückmeldung 21.11.)
  const personalOpen = areaCountMode(s) === "all" ? s.projects.filter((p) => !p.archived).reduce((sum, p) => sum + openCountOf(s, p.id, "personal").total, 0) + openDownloadsCount(s) : personalIntakeCount(s);
  const companyOpen = companyIntakeCount(s);

  // Seit Etappe 3 nur am Desktop (am Handy MobileDrawer.tsx): keine Schublade zu schließen
  const openArea = (scope: Scope) => navigate({ scope });

  // Projektmenü (shell/projectMenu.tsx), dasselbe wie in der Symbolleiste des schmalen Fensters
  const { actions: pm, iconPicker } = useProjectMenu(menu, { circle, onRename: (p) => setRenaming(p.id) });
  // Zeilen sind `memo`: Handler stabil halten, sie lesen immer die aktuellen Funktionen dieses Zeichnens
  const latest = useRef({ setRenaming });
  latest.current = { setRenaming };
  const rowActions = useMemo<RowActions>(
    () => ({
      onMenu: pm.onMenu,
      onMenuButton: (el, p) => pm.onMenuButton(el, p, () => el.closest<HTMLElement>(".project-row")?.querySelector<HTMLElement>(".project-icon") ?? undefined),
      onRenamed: () => latest.current.setRenaming(null),
      onRename: (p) => latest.current.setRenaming(p.id),
      onMovePinned: (p, delta) => movePinnedRow(p.id, delta),
    }),
    [pm],
  );
  const running = openActivity(s)?.projectId;

  // Strg C auf einer Projektzeile: Nummer, Name und Link (Einfügen in Mail, Teams, Word)
  useClipTarget({
    kinds: ["project"],
    describe: (_k, ids) => {
      const list = ids.map((id) => getState().projects.find((p) => p.id === id)).filter((p): p is Project => !!p);
      if (!list.length) return null;
      const name = (p: Project) => p.name;
      const s = getState();
      return { label: t("shell.projectLink"), text: list.map((p) => `${name(p)}\n${objectLink(s, "project", p.id)}`).join("\n\n"), html: list.map((p) => objectLinkHtml(s, "project", p.id, name(p))).join("<br>") };
    },
  });

  return (
    <aside
      className="sidebar"
      aria-label={t("common.projects")}
      // Pfad/Link aus dem Explorer, Browser oder Outlook hierher ziehen → dorthin gehen (features/locate/goTo.ts)
      onDragOver={(e) => {
        if (externalText(e.dataTransfer)) e.preventDefault();
      }}
      onDrop={(e) => {
        if (!externalText(e.dataTransfer)) return;
        const text = e.dataTransfer.getData("text/uri-list").split(/\r?\n/).find((x) => x && !x.startsWith("#")) || e.dataTransfer.getData("text/plain");
        if (!looksLikeLocation(text)) return;
        e.preventDefault();
        void goTo(text);
      }}
    >
      <nav className="sidebar-areas" aria-label={t("shell.areas")}>
        <button type="button" className={`area-row${nav.scope === "personal" && !nav.projectId ? " is-selected" : ""}`} aria-current={nav.scope === "personal" && !nav.projectId ? "page" : undefined} onClick={() => openArea("personal")} {...areaWindow("personal")} onContextMenu={(e) => menu.openAt(e, [areaWindowEntry("personal"), { label: t("common.mySettings"), icon: <Settings size={16} />, opens: true, onSelect: () => openDialog({ type: "personal-setup" }) }], user.name)}>
          <Avatar person={user} size={22} title={false} />
          <span className="area-name app-ellipsis">{user.name}</span>
          {areaFlag("personal")}
          <span className="row-tail">
            {personalOpen > 0 && (
              <span className="app-count" aria-label={areaCountMode(s) === "all" ? t("shell.openTasksAndUnhandledEmails") : t("shell.intakeCount", { count: personalOpen })} data-tip={areaCountMode(s) === "all" ? countExplained(eventCountMode(s)) : withMailExceptions(s, t("mailview.countIntakeTip"))} data-count-card="area|personal" data-count-n={personalOpen}>
                {personalOpen}
              </span>
            )}
          </span>
        </button>
        <button type="button" className={`area-row${nav.scope === "company" && !nav.projectId ? " is-selected" : ""}`} aria-current={nav.scope === "company" && !nav.projectId ? "page" : undefined} onClick={() => openArea("company")} {...areaWindow("company")} onContextMenu={(e) => menu.openAt(e, [areaWindowEntry("company"), { label: t("common.companySettings"), icon: <Settings size={16} />, opens: true, onSelect: () => openDialog({ type: "company-setup" }) }, { label: t("common.templates"), icon: <FileStack size={16} />, onSelect: () => navigate({ scope: "company", tab: "templates" }) }], s.company.name)}>
          <span className="area-icon">
            <Emoji name={AREA_EMOJI.company} size={18} />
          </span>
          <span className="area-name app-ellipsis">{s.company.name}</span>
          {areaFlag("company")}
          <span className="row-tail">
            {companyOpen > 0 && (
              <span className="app-count" aria-label={t("shell.intakeCount", { count: companyOpen })} data-tip={withMailExceptions(s, t("mailview.countCompanyTip"))} data-count-card="area|company" data-count-n={companyOpen}>
                {companyOpen}
              </span>
            )}
          </span>
        </button>
      </nav>

      <div className="sidebar-section">
        <div className="sidebar-head">
          {filter === null ? (
            <>
              <span className="sidebar-title">{t("common.projects")}</span>
              <IconBtn small label={t("shell.searchProjects")} icon={<Search size={14} />} onClick={() => setFilter("")} />
            </>
          ) : (
            <label className="sidebar-filter">
              <Search size={14} />
              <input autoFocus value={filter} placeholder={t("common.searchProjects")} aria-label={t("common.searchProjects")} aria-activedescendant={active ? `sb-project-${active}` : undefined} onChange={(e) => setFilter(e.target.value)} onKeyDown={filterKey} />
              <IconBtn small label={t("common.closeSearch")} icon={<X size={14} />} onClick={() => setFilter(null)} />
            </label>
          )}
        </div>
        <div className="list-filter-row">
        <div className="list-filter" role="radiogroup" aria-label={t("shell.filterProjectList")}>
          {(
            [
              { value: "personal", label: t("common.mine"), icon: <User size={14} />, tip: t("shell.projectsWithMyWork") },
              // zweites Element: „Alle“ oder die gewählte Person (Rückmeldung 24.11.2026)
              chosen
                ? { value: "company" as const, label: chosen.name, icon: <Avatar person={chosen} size={14} title={false} />, tip: t("shell.projectsOf", { name: chosen.name }) }
                : { value: "company" as const, label: t("common.all"), icon: <Building2 size={14} />, tip: t("shell.allCompanyProjects") },
            ] as const
          ).map((o) => (
            <button key={o.value} type="button" role="radio" aria-checked={filterScope === o.value} className={filterScope === o.value ? "is-on" : undefined} data-tip={o.tip} onClick={() => setListFilter(o.value)}>
              {o.icon}
              <span className="app-ellipsis">{o.label}</span>
            </button>
          ))}
        </div>
        {/* Personenauswahl: entscheidet, was das zweite Element ist – „Alle“ oder eine Person (shell/teamMenu.tsx, nachgeladen) */}
        <IconBtn small label={t("common.employees")} icon={<Users size={14} />} onClick={(e) => {
          const el = e.currentTarget;
          void import("./teamMenu").then((m) => menu.openBelow(el, m.teamEntries(getState(), filterScope === "company" ? (chosen?.id ?? null) : undefined), t("common.employees")));
        }} />
        </div>
        <Ladeleiste />
      </div>

      <div
        className="sidebar-list"
        ref={mergeRefs(listZone, listScroll, keepList)}
        onContextMenu={(e) => {
          // Leerraum der Projektliste (Notion: Seitenleiste)
          if ((e.target as HTMLElement).closest("[data-project]")) return;
          menu.openAt(e, [
            { label: t("common.newProject"), icon: <Plus size={16} />, opens: true, onSelect: () => openDialog({ type: "new-project" }) },
            { label: t("shell.searchProjects"), icon: <Search size={16} />, onSelect: () => setFilter("") },
            "divider",
            { label: t("shell.myProjects"), icon: <User size={16} />, checked: circle === "personal" ? true : undefined, onSelect: () => setListFilter("personal") },
            { label: t("shell.allProjects"), icon: <Building2 size={16} />, checked: circle === "company" ? true : undefined, onSelect: () => showListOf(null) },
            ...s.people
              .filter((x) => x.id !== s.me)
              .sort((a, b) => a.name.localeCompare(b.name))
              .map((x): MenuEntry => ({ label: t("shell.projectsOf", { name: x.name }), icon: <Avatar person={x} size={16} title={false} />, checked: circlePerson(circle) === x.id ? true : undefined, onSelect: () => showListOf(x.id) })),
            "divider",
            { label: t("common.templates"), icon: <FileStack size={16} />, onSelect: () => navigate({ scope: "company", tab: "templates" }) },
          ], t("common.projects"));
        }}
      >
        {groups.map((g) => {
          if (g.label && !g.projects.length) return null;
          const expanded = isExpanded(g);
          return (
            <div key={g.key} className="sidebar-group" data-group={g.key}>
              {g.label && (
                <div className="app-group-head">
                  <button type="button" aria-expanded={expanded} onClick={() => setOpen((o) => ({ ...o, [g.key]: !expanded }))}>
                    {expanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                    {g.label}
                  </button>
                  {/* zugeklappt: ! am Kopf, sonst sähe man es nicht (die Reihenfolge bleibt, Rückmeldung 27.11.2026) */}
                  {!expanded && g.projects.some((p) => flagged.has(p.id)) && (
                    <NoticeFlag className="app-group-flag" onAck={() => void import("../features/notices/live").then((m) => m.ackProjects(g.projects.filter((p) => flagged.has(p.id)).map((p) => p.id)))} />
                  )}
                  <span className="app-count">{g.projects.length}</span>
                </div>
              )}
              {expanded && g.label === null && tree && (
                <FolderTree
                  s={s}
                  projects={g.projects}
                  hideEmpty={circle !== "company" || !!q}
                  closed={q ? {} : closedFolders}
                  toggle={(k) => setClosedFolders((c) => ({ ...c, [k]: !c[k] }))}
                  revealId={revealId ?? cursor}
                  row={(p) => (
                    <ProjectRow
                      key={p.id}
                      project={p}
                      stats={projectStats(s, p.id, circle)}
                      circle={circle}
                      why={circle === "personal" && !p.archived && lazyX ? lazyX.whyText(s, p.id) : ""}
                      done={lazyX ? lazyX.doneTip(s, p).join("\n") : ""}
                      running={running === p.id}
                      selected={nav.projectId === p.id}
                      cursor={active === p.id}
                      renaming={renaming === p.id}
                      dropped={flash === p.id}
                      pending={dropReq?.projectId === p.id}
                      flag={flagged.has(p.id)}
                      actions={rowActions}
                    />
                  )}
                  onBaseMenu={(e) =>
                    menu.openAt(e, [{ label: t("sidebar.manageProjectFolders"), icon: <Settings size={16} />, opens: true, onSelect: () => openDialog({ type: "project-folders" }) }], t("sidebar.manageProjectFolders"))
                  }
                />
              )}
              {expanded && !(g.label === null && tree) && (
                // viele Projekte (Unternehmen nach Jahren): nur die sichtbaren Zeilen im DOM
                <Windowed
                  reveal={revealId || cursor ? g.projects.findIndex((x) => x.id === (revealId ?? cursor)) : undefined}
                  count={g.projects.length}
                  estimate={46}
                  render={(i) => {
                    const p = g.projects[i]!;
                    return (
                      <ProjectRow
                        key={p.id}
                        project={p}
                        stats={projectStats(s, p.id, circle)}
                      circle={circle}
                        why={circle === "personal" && !p.archived && lazyX ? lazyX.whyText(s, p.id) : ""}
                        done={lazyX ? lazyX.doneTip(s, p).join("\n") : ""}
                        running={running === p.id}
                        selected={nav.projectId === p.id}
                        cursor={active === p.id}
                        renaming={renaming === p.id}
                        dropped={flash === p.id}
                        pending={dropReq?.projectId === p.id}
                        flag={flagged.has(p.id)}
                        actions={rowActions}
                      />
                    );
                  }}
                />
              )}
              {g.label === null && !g.projects.length && (laden && !q ? <Loading kind="lines" lines={4} className="sidebar-loading" /> : <div className="sidebar-empty">{q ? t("common.noResults") : reading ? t("activity.reading") : s.projects.length ? t("common.nothingOpen") : t("common.noProjects")}</div>)}
            </div>
          );
        })}
        <SidebarJump list={listEl} />
      </div>

      <div className="sidebar-foot">
        <button type="button" className="new-project" ref={newZone} onClick={() => openDialog({ type: "new-project" })}>
          <Plus size={16} />
          {t("common.newProject")}
        </button>
        <IconBtn label={t("sidebar.addProjectFolder")} icon={<FolderPlus size={16} />} onClick={() => openDialog({ type: "project-folders" })} />
        <IconBtn label={t("common.templates")} icon={<FileStack size={16} />} onClick={() => navigate({ scope: "company", tab: "templates" })} />
      </div>
      {menu.element}
      {dropReq && (
        <ProjectDropPopover key={`${dropReq.projectId}:${dropReq.kind}`} req={dropReq} onClose={() => setDropReq(null)} />
      )}
      {iconPicker}
    </aside>
  );
}

/**
 * Projektleiste als Baum (Rückmeldung 20.11.2026): je Projekt-Überordner eine Gruppe (Firma zuerst, dann eigene), darin
 * die Zwischenebenen nach Tiefe (Ordner wie im Explorer), darin die Projekte. Auf/zu je Gerät gemerkt.
 */
export function FolderTree(props: {
  s: State;
  projects: Project[];
  hideEmpty: boolean;
  closed: Record<string, boolean>;
  toggle: (key: string) => void;
  revealId: string | null;
  row: (p: Project) => JSX.Element;
  onBaseMenu: (e: React.MouseEvent) => void;
}) {
  const { s, projects, closed } = props;
  const reading = useActivityRunning("projects");
  const laden = useLaden();
  const bases = projectBases(s);
  const companyName = s.company.name || t("common.company");
  const groups = s.projectGroups ?? [];
  const known = new Set(groups.map((g) => g.id));
  const byBase = new Map<string, Project[]>();
  for (const p of projects) byBase.set(baseIdOf(p), [...(byBase.get(baseIdOf(p)) ?? []), p]);
  const count = (baseId: string, groupId: string | null): number => {
    const list = byBase.get(baseId) ?? [];
    const own = list.filter((p) => (p.groupId && known.has(p.groupId) ? p.groupId : null) === groupId).length;
    return own + groups.filter((g) => baseIdOf(g) === baseId && (g.parentId ?? null) === groupId).reduce((n, g) => n + count(baseId, g.id), 0);
  };
  const level = (baseId: string, groupId: string | null, depth: number): JSX.Element => {
    const list = (byBase.get(baseId) ?? []).filter((p) => (p.groupId && known.has(p.groupId) ? p.groupId : null) === groupId);
    const sub = groups.filter((g) => baseIdOf(g) === baseId && (g.parentId ?? null) === groupId).sort((a, b) => a.order - b.order);
    return (
      <>
        {sub.map((g) => {
          const n = count(baseId, g.id);
          if (!n && props.hideEmpty) return null;
          const key = `group:${g.id}`;
          const open = !closed[key];
          return (
            <div key={g.id} className="sidebar-folder" style={{ "--sb-depth": depth } as React.CSSProperties}>
              <div className="app-group-head sidebar-folder-head">
                <button type="button" aria-expanded={open} onClick={() => props.toggle(key)}>
                  {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                  {g.name}
                </button>
                <span className="app-count">{n}</span>
              </div>
              {open && level(baseId, g.id, depth + 1)}
            </div>
          );
        })}
        {list.length > 0 && (
          <div className="sidebar-folder-projects" style={{ "--sb-depth": depth } as React.CSSProperties}>
            <Windowed count={list.length} estimate={46} reveal={props.revealId ? list.findIndex((p) => p.id === props.revealId) : undefined} render={(i) => props.row(list[i]!)} />
          </div>
        )}
      </>
    );
  };
  return (
    <>
      {bases.map((b) => {
        const n = count(b.id, null);
        if (!n && props.hideEmpty && b.scope === "company") return null;
        const key = `base:${b.id}`;
        const open = !closed[key];
        return (
          <div key={b.id} className="sidebar-folder is-base">
            <div className="app-group-head sidebar-folder-head" onContextMenu={(e) => { e.preventDefault(); props.onBaseMenu(e); }}>
              <button type="button" aria-expanded={open} onClick={() => props.toggle(key)} data-tip={b.scope === "company" ? t("projectFolders.companyBaseTip", { company: companyName }) : t("projectFolders.personalBaseTip")}>
                {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
                {b.scope === "company" ? <Building2 size={13} className="sidebar-folder-kind" aria-hidden /> : <User size={13} className="sidebar-folder-kind" aria-hidden />}
                {b.name}
              </button>
              <span className="app-count">{n}</span>
            </div>
            {open && (n ? level(b.id, null, 1) : laden ? <Loading kind="lines" lines={3} className="sidebar-loading" /> : <div className="sidebar-empty">{reading ? t("activity.reading") : props.hideEmpty ? t("common.nothingOpen") : t("common.noProjects")}</div>)}
          </div>
        );
      })}
    </>
  );
}

/** Gezogener Text von außen (kein interner Zug, keine Dateien) */
const externalText = (dt: DataTransfer) => !dt.types.includes("Files") && !dt.types.some((x) => x.startsWith("application/x-")) && (dt.types.includes("text/uri-list") || dt.types.includes("text/plain"));

/** Projekt in eigenem Fenster (platform/fenster.ts), am zuletzt offenen Ort dieses Projekts */
function openWindow(p: Project, at?: { x: number; y: number }) {
  void openProjectWindow(p.id, p.name, projectWindowHash(p.id), at);
}

/** Bereich („Ich“, Unternehmen) in eigenem Fenster, am zuletzt offenen Reiter dieses Bereichs */
function openAreaWindow(scope: Scope, at?: { x: number; y: number }) {
  void openScopeWindow(scope, scopeTitle(getState(), scope), scopeWindowHash(scope), at);
}

/**
 * Bereichszeile wie eine Projektzeile: Mittelklick öffnet den Bereich in neuem Tab, auf die Tab-Leiste ziehen ebenso,
 * aus dem App-Fenster herausziehen öffnet ihn in eigenem Fenster
 */
function areaWindow(scope: Scope): Pick<React.HTMLAttributes<HTMLElement>, "onMouseDown" | "onAuxClick" | "onPointerDown"> {
  const tabs = canOpenTabs();
  const windows = canOpenWindows();
  if (!tabs && !windows) return {};
  return {
    onMouseDown: (e) => e.button === 1 && tabs && e.preventDefault(),
    onAuxClick: (e) => {
      if (e.button !== 1 || !tabs) return;
      e.preventDefault();
      void openInTab({ scope, projectId: null }, { focus: false });
    },
    onPointerDown: (e) => startDrag(e, () => ({ kind: "project", items: [{ kind: "project", id: `bereich:${scope}`, title: scopeTitle(getState(), scope) }] }), { onOutside: windows ? (at) => openAreaWindow(scope, at) : undefined }),
  };
}

const areaWindowEntry = (scope: Scope): MenuEntry | null => (canOpenTabs() ? { label: t("tabs.open"), icon: <PanelRightOpen size={16} />, onSelect: () => void openInTab({ scope, projectId: null }) } : null);

interface RowActions {
  onMenu: (e: React.MouseEvent, p: Project) => void;
  onMenuButton: (el: HTMLElement, p: Project) => void;
  onRenamed: () => void;
  onRename: (p: Project) => void;
  /** Alt ↑/↓ auf einer angehefteten Zeile; false = nicht angeheftet bzw. am Rand */
  onMovePinned: (p: Project, delta: number) => boolean;
}


/** Was die Offen-Zahl zählt – Termine je nach Einstellung „Termine zählen“ */
const countExplained = (mode: string | undefined) => (mode === "eve" ? t("shell.openCountExplainedEve") : mode === "now" ? t("shell.openCountExplainedNow") : t("shell.openCountExplained"));

/** Kennzahlen einer Projektzeile als einfache Werte (Zeile zeichnet nur neu, wenn sich einer davon ändert) */
function projectStats(s: State, projectId: ID, scope: Circle) {
  const progress = progressOf(s, projectId);
  // Zahlen des gewählten Kreises (Rückmeldung 24.11.2026)
  const open = openCountOf(s, projectId, scope);
  // nächster Termin im Kreis, der noch nicht zählt: als Datum in der Zeile – Titel zuletzt (darf „|“ enthalten)
  const next = nextEventOf(s, projectId, undefined, scope);
  return `${progress.done}|${progress.total}|${progress.percent ?? ""}|${open.total}|${open.tasks}|${open.mails}|${open.waiting}|${open.waiting ? kindLabel("waiting", s) : ""}|${open.events}|${eventCountMode(s, circlePerson(scope) ?? s.me)}|${next ? nextEventLabel(next) : ""}|${next?.title ?? ""}`;
}

const ProjectRow = memo(function ProjectRow(props: {
  project: Project;
  /** `projectStats` */
  stats: string;
  /** Unter „Meine“: warum das Projekt in seiner Gruppe steht (`whyText`), sonst leer */
  why: string;
  /** von Hand erledigt: wer, wann, was seitdem neu ist (Tooltip, shell/projectDone.tsx); leer = nicht */
  done: string;
  running: boolean;
  selected: boolean;
  /** Tastaturauswahl des Suchfelds (↑/↓) */
  cursor: boolean;
  renaming: boolean;
  dropped: boolean;
  pending: boolean;
  /** offene Benachrichtigung eines Kollegen in diesem Projekt (#174) */
  flag: boolean;
  /** Kreis der Liste (Karte an der Zahl, #275) */
  circle: Circle;
  actions: RowActions;
}) {
  const { project: p, running } = props;
  const [done, total, percentText, openTotal, openTasks, openMails, openWaiting, waitingLabel, openEvents, countMode, nextLabel, ...nextTitle] = props.stats.split("|");
  const progress = { done: Number(done), total: Number(total), percent: percentText === "" ? null : Number(percentText) };
  const open = { total: Number(openTotal), tasks: Number(openTasks), mails: Number(openMails), waiting: Number(openWaiting), events: Number(openEvents) };

  const nextTip = nextLabel ? t("shell.nextEvent", { when: nextLabel, title: nextTitle.join("|") }) : null;
  const tip = [props.why || null, props.done || null, t("shell.ofTasksDone", { done: progress.done, total: progress.total }), open.tasks ? t("shell.openTasks", { count: open.tasks }) : null, open.mails ? t("shell.unhandledEmails", { count: open.mails }) : null, open.events ? t("shell.upcomingEvents", { count: open.events }) : null, open.total ? countExplained(countMode) : null, open.waiting ? t("shell.waitingCount", { label: waitingLabel!, count: open.waiting }) : null, nextTip].filter(Boolean).join("\n");
  // Zahl und !: Karte mit den Einträgen dahinter (#275, shell/countCard.tsx) – erst beim Überfahren gerechnet
  const cardSpec = `project|${p.id}|${props.circle}`;
  const go = () => openProject(p.id);

  return (
    <div
      id={`sb-project-${p.id}`}
      className={`project-row${props.selected ? " is-selected" : ""}${props.cursor ? " is-cursor" : ""}${props.pending ? " is-drop" : ""}${props.dropped ? " is-dropped" : ""}${running ? " is-running" : ""}`}
      data-project={p.id}
      data-clip-kind="project"
      data-clip-id={p.id}
      role="link"
      tabIndex={0}
      aria-current={props.selected ? "page" : undefined}
      aria-label={p.name}
      // Strg+Klick und Mittelklick: in neuem Tab, der Fokus bleibt hier (wie ein Hintergrund-Tab im Browser);
      // mousedown verhindert das Rollen/Einfügen unter Linux
      onClick={(e) => ((e.ctrlKey || e.metaKey) && canOpenTabs() ? void openProjectInTab(p.id, { scope: getListFilter(), focus: false }) : go())}
      onMouseDown={(e) => e.button === 1 && canOpenTabs() && e.preventDefault()}
      onAuxClick={(e) => {
        if (e.button !== 1 || !canOpenTabs()) return;
        e.preventDefault();
        void openProjectInTab(p.id, { scope: getListFilter(), focus: false });
      }}
      // Zeile aus dem Fenster ziehen: eigenes Fenster dort, wo sie losgelassen wird (wie ein Browser-Tab)
      // In „Angeheftet“ ziehen: anheften bzw. umordnen
      onPointerDown={(e) => {
        if (props.renaming) return;
        startDrag(e, () => ({ kind: "project", items: [{ kind: "project", id: p.id, title: p.name }] }), { onOutside: canOpenWindows() ? (at) => openWindow(p, at) : undefined });
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter") go();
        // angeheftete umordnen wie Zeilen in VS Code (Alt ↑/↓)
        if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown") && props.actions.onMovePinned(p, e.key === "ArrowUp" ? -1 : 1)) {
          e.preventDefault();
          e.stopPropagation();
        }
        // F2 benennt um wie im Explorer und wie das Menü es anzeigt („Umbenennen F2“); das Menü öffnet die Kontextmenü-Taste
        if (e.key === "F2") {
          e.preventDefault();
          props.actions.onRename(p);
        }
      }}
      onContextMenu={(e) => props.actions.onMenu(e, p)}
    >
      <div className="project-line" style={{ ["--pc" as string]: `var(--tc-${projectColor(p)})` }} data-tip={props.why || undefined}>
        <span className="project-icon">
          <ProjectIcon project={p} size={17} />
        </span>
        {props.renaming ? (
          <InlineText
            autoFocus
            ariaLabel={t("bez.label")}
            value={p.name}
            className="project-name"
            onChange={(v) => void import("../features/onboarding/naming").then((m) => m.renameProjectInline(p.id, v))}
            onDone={props.actions.onRenamed}
          />
        ) : (
          // abgeschnitten: voller Name, sonst der Grund der Gruppe (Zeile)
          <span className="project-name app-ellipsis" data-tip-overflow>
            {p.name}
          </span>
        )}
        {/* ! vor der Zahl (Rückmeldung 25.11.2026), beim Überfahren ein Haken: zur Kenntnis genommen, nicht erledigt; die Zahl
            steht in fester Breite, damit das ! nicht springt (#285) */}
        {props.flag && <NoticeFlag className="project-flag" onAck={() => void import("../features/notices/live").then((m) => m.ackProject(p.id))} card={cardSpec} cardN={open.total} />}
        <span className="row-tail project-tail">
          {open.total > 0 ? (
            <span className="app-count project-open" data-tip={tip} data-count-card={cardSpec} data-count-n={open.total}>
              {open.total}
            </span>
          ) : (
            // nichts zählt jetzt, aber ein Termin steht an: leise das Datum statt einer Zahl (Variante B)
            nextLabel && (
              <span className="project-next app-num" data-tip={nextTip ?? undefined}>
                <CalendarDays size={12} />
                {nextLabel}
              </span>
            )
          )}
        </span>
        <span className="project-actions">
          <IconBtn
            small
            label={running ? t("common.pauseActivity") : t("common.startActivity")}
            icon={running ? <Pause size={14} /> : <Play size={14} />}
            className={running ? "is-running" : undefined}
            onClick={(e) => {
              e.stopPropagation();
              mutate(running ? t("common.activityPaused") : t("common.activityStarted"), (d) => (running ? pauseActivity(d) : startActivity(d, p.id)), { undoable: false });
            }}
          />
          <IconBtn
            small
            label={t("shell.projectMenu")}
            icon={<MoreHorizontal size={16} />}
            onClick={(e) => {
              e.stopPropagation();
              props.actions.onMenuButton(e.currentTarget, p);
            }}
          />
        </span>
      </div>
      <div className="project-progress" data-tip={tip}>
        <ProgressBar percent={progress.percent} height={4} color={projectColor(p)} />
        <span className="app-num">{progress.percent === null ? "—" : fmtPercent(progress.percent / 100)}</span>
      </div>
    </div>
  );
});
