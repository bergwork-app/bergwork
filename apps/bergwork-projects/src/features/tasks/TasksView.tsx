// Reiter Aufgaben (Planner-Ersatz, Notion-Datenbank): Toolbar mit Ansicht/Filter/Suche/Neu,
// Board oder Tabelle, Aufgabe öffnet als Popup (Center Peek).

import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { nachladen } from "../../ui/nachladen";
import { CalendarDays, Check, ClipboardPaste, KanbanSquare, ListFilter, MoreHorizontal, Palette, Plus, Search, SlidersHorizontal, Table2, Users, X } from "../../ui/icons";
import { calmUi } from "../../shell/theme";
import type { ViewProps } from "../registry";
import type { ID, TaskColor } from "../../domain/types";
import { bucketsOf, isCompleted, project, visibleProjects } from "../../domain/selectors";
import { addTask, bucketAt, bucketForTarget, bucketOfKind, completeTask, placeTask, setAssignees, setDue } from "../../domain/tasks";
import { EXT_PREFIX, externalsInUse, extKey, isPrivateOrg, setExternals } from "../../domain/tasks-external";
import { getState, mutate, useAppState, undoThis } from "../../store/store";
import { consumeCut, getAppClipboard, pasteNow, useClipTarget } from "../../ui/clipboard";
import { kopieStattVerschieben, pasteTasks, tasksFromText, type TaskPasteTarget } from "../../domain/clipboard";
import { navigate, openItem, selectItem, usePaneGate, usePaneNav } from "../../store/nav";
import { openDialog, toast } from "../../store/ui";
import { openTaskPick } from "../../store/projectPick";
import { Avatar, Btn, Empty, IconBtn, Segments, TASK_COLORS, useMobile } from "../../ui/primitives";
import { CenterPeek, stepIn } from "../../ui/centerPeek";
import { useMenu } from "../../ui/menu";
import { Board } from "./Board";
import { DupBucketsBar, DupPlansBar } from "./DupBuckets";
import { TaskTable } from "./TaskTable";
import { TaskPeek } from "./TaskPeek";
import { ColorSwatch, fmtDue, usePopover } from "./pickers";
import { useScrollEdges } from "../../ui/scrollEdges";
import { useViewPref, useViewSurface } from "../../ui/ansicht";
import { describeTasks, duplicateTasks, removeTask, run } from "./actions";
import { ExtAvatar, ExternalPrompt, offerExternal } from "./externals";
import { DUE_LABEL, NO_FILTERS, applyFilters, buildColumns, columnTarget, dueForSlot, scopeTasks, type Column, type DueFilter, type Filters, type Grouping } from "./model";
import { addColumnStatus, dropGroup, dropIntoNewStatus, type GroupOutcome } from "./groupDrop";
import "./tasks.css";
import { plannerPlan } from "../../domain/m365";
import { OpenInButton, openInEntry } from "../m365/OpenIn";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { taskBlockDetail, taskFromMail, taskFromMailBlocker, type TaskTarget } from "../../domain/dnd";
import { logAbbruch } from "../../platform/abbruch";
import { canOpenWindows, openItemWindow } from "../../platform/fenster";
import { inShell, overlayOpen } from "../../ui/keys";
import { BoardTabs, MobileList, QuickAdd, dueGroups, type Group } from "./MobileTasks";
import type { QuickExtra } from "./quickText";
import { ChevronDown } from "../../ui/icons";
import "../../i18n/mobil";
import { clickSelect, hasMods, keySelect, modsOf, only, prune, useSelection } from "../../ui/selection";
import { TaskSelectionContext, deleteTasks, multiTaskMenu, payloadOf, type TaskSelection } from "./selection";
import "../../i18n/planung";
import "../../i18n/aufgaben-team";
import { workloadByPerson } from "../../domain/workload";
import { LoadCount } from "./workload";
import { GapChip, blockedToast, gapFor } from "./gap";
import { setTaskFilter, useTaskFilter } from "./filterStore";
import { taskBlocker } from "../../domain/tasks-access";
import { firstReadPending } from "../m365/useProjectCheck";

// Handy: lang gedrückte Aufgabe → Aktionsblatt mit „Verschieben nach“ (nachgeladen)
const TaskSheet = nachladen("aufgabe-blatt", () => import("./TaskSheet"));

/** Aufgabe in eigenem Fenster (Titel für Taskleiste und Alt+Tab bis die Seite ihn selbst setzt) */
function openTaskWindow(id: ID, options?: { focusTitle?: boolean }) {
  return openItemWindow("task", id, getState().tasks.find((t) => t.id === id)?.title || tr("common.task"), options);
}

export default function TasksView({ scope, projectId, item }: ViewProps) {
  // Auswahl und Reiter dieser Seite (Hauptansicht bzw. Tab rechts) – auch aus Effekten und beim Ablegen (store/nav.ts)
  const { navigate, selectItem, openItem } = usePaneNav();
  // Tastenkürzel nur in der Seite mit Fokus (Hauptansicht bzw. Tab rechts, store/nav.ts)
  const paneHasFocus = usePaneGate();
  const s = useAppState();
  const mobile = useMobile();
  const ctx = projectId ? "project" : scope;
  const [mode, setMode] = useViewPref<"board" | "table">(`tasks:mode:${ctx}`, "board");
  // projektübergreifend: nach Grundart (Standard), nach Statusname oder (Unternehmen) nach Person; „class“ = alter Wert
  const [storedGrouping, setCrossGrouping] = useViewPref<Grouping | "class">(`tasks:group:${scope}`, "kind");
  const crossGrouping: Grouping = storedGrouping === "class" || storedGrouping === "bucket" || (storedGrouping === "person" && scope !== "company") ? "kind" : storedGrouping;
  // im Projekt: nach Status (Buckets) oder nach Fälligkeit
  const [projectGrouping, setProjectGrouping] = useViewPref<"bucket" | "due">("tasks:group:project", "bucket");
  const grouping: Grouping = projectId ? (projectGrouping === "due" ? "due" : "bucket") : crossGrouping;
  const [collapsedList, setCollapsedList] = useViewPref<string[]>(`tasks:collapsed:${ctx}:${grouping}`, grouping === "kind" ? ["kind:done", "kind:canceled"] : grouping === "due" ? ["due:done"] : []);
  const collapsed = useMemo(() => new Set(collapsedList), [collapsedList]);
  // Filter Person, Fälligkeit, Farbe bleiben je Gerät und Ansicht gemerkt (wie Planner/Outlook, nicht übers Konto:
  // sonst sah man unter „Alle“ auf allen Geräten weniger); die Suche nicht (gilt nur, solange man sucht)
  const savedFilters = useTaskFilter<SavedFilters>(ctx) ?? NO_SAVED;
  const filterSurface = useViewSurface();
  const setSavedFilters = useCallback((f: SavedFilters) => setTaskFilter(ctx, f, filterSurface), [ctx, filterSurface]);
  const [q, setQ] = useState("");
  const filters = useMemo<Filters>(() => ({ q, ...validFilters(savedFilters) }), [q, savedFilters]);
  const filtersRef = useRef(filters);
  filtersRef.current = filters;
  const setFilters = useCallback(
    (next: Filters | ((f: Filters) => Filters)) => {
      const f = typeof next === "function" ? next(filtersRef.current) : next;
      filtersRef.current = f;
      setQ(f.q);
      const { q: _q, ...rest } = f;
      void _q;
      const cur = validFilters(savedFilters);
      if (rest.due !== cur.due || rest.people.join() !== cur.people.join() || rest.colors.join() !== cur.colors.join()) setSavedFilters(rest);
    },
    [savedFilters, setSavedFilters],
  );
  const [focusId, setFocusId] = useState<ID | null>(null);
  const [searchOpen, setSearchOpen] = useState(false);
  const filterMenu = useMenu();
  const pop = usePopover<"all" | "people" | "colors">();
  const [toolbarEdges] = useScrollEdges<HTMLDivElement>();
  // Handy (Etappe 2, Rückmeldung 21.11.): Liste statt Board als Start, „Meine Aufgaben“ nach Fälligkeit; Board und andere
  // Gruppierung bleiben einen Tipp entfernt und folgen dem Konto (eigene Schlüssel: der Desktop bleibt, wie er ist)
  const [mmode, setMMode] = useViewPref<"list" | "board">(`tasks:mmode:${ctx}`, "list");
  type MGroup = "due" | Grouping;
  const [mgroupStored, setMGroup] = useViewPref<MGroup>(`tasks:mgroup:${ctx}`, projectId ? "bucket" : scope === "personal" ? "due" : "kind");
  const mgroup: MGroup = projectId ? (mgroupStored === "due" ? "due" : "bucket") : mgroupStored === "bucket" || (mgroupStored === "person" && scope !== "company") ? "kind" : mgroupStored;
  const [mcollapsedList, setMCollapsed] = useViewPref<string[]>(`tasks:mcollapsed:${ctx}:${mgroup}`, ["due:done", "kind:done", "kind:canceled"]);
  const mcollapsed = useMemo(() => new Set(mcollapsedList), [mcollapsedList]);
  const [holdId, setHoldId] = useState<ID | null>(null);

  useEffect(() => setQ(""), [scope, projectId]);

  const projects = visibleProjects(s);
  const base = scopeTasks(s, scope, projectId);
  // Suchfeld sofort zeichnen, gefilterte Liste danach (Tausende Aufgaben)
  const shownFilters = useDeferredValue(filters);
  // Personenfilter nur, wo er angeboten wird (gemerkter Filter aus einem Kontext mit Externen bliebe sonst unsichtbar)
  const byPerson = scope === "company" || !!projectId || base.some((t) => t.externalIds?.length);
  // was aus Rechtegründen fehlt (Planner des Firmenteams): Chip in der Leiste statt still weniger Aufgaben
  const gap = gapFor(s, projectId);
  const tasks = applyFilters(s, base, byPerson || !shownFilters.people.length ? shownFilters : { ...shownFilters, people: [] });
  const columns = buildColumns(s, tasks, grouping, projectId);
  const mgroups: Group[] = !mobile
    ? []
    : mgroup === "due"
      ? dueGroups(s, tasks)
      : (mgroup === grouping ? columns : buildColumns(s, tasks, mgroup, projectId)).map((c) => ({ id: c.id, title: c.title, status: c.status, tasks: c.tasks })).filter((g) => g.tasks.length || mgroup === "bucket");
  const selected = item ? s.tasks.find((t) => t.id === item && !t.deleted) : undefined;
  const showProject = !projectId;
  const defaultProjectId = projectId ?? (s.timerMemory?.projectId && projects.some((p) => p.id === s.timerMemory!.projectId) ? s.timerMemory.projectId : projects[0]?.id);
  const active = filters.q || (byPerson && filters.people.length) || filters.due !== "all" || filters.colors.length;

  // Desktop-App: die Aufgabe öffnet in eigenem Fenster (#298, wie Outlook); Browser und Handy: Popup bzw. Seite
  const windowed = canOpenWindows() && !mobile;
  const open = useCallback((id: ID) => (windowed ? void openTaskWindow(id) : openItem(id)), [windowed, openItem]);
  const close = useCallback(() => selectItem(null), []);
  // Weg von außen (Suche, Mail, Benachrichtigung, Link: `item` in der Adresse): ebenso als Fenster, die Liste bleibt
  useEffect(() => {
    if (!windowed || !item) return;
    if (s.tasks.some((t) => t.id === item && !t.deleted)) void openTaskWindow(item);
    selectItem(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowed, item]);

  // Mehrfachauswahl (ui/selection.ts): Reihenfolge = sichtbare Karten bzw. Zeilen
  const visibleOrder = useMemo(() => columns.filter((c) => !collapsed.has(c.id)).flatMap((c) => c.tasks.map((t) => t.id)), [columns, collapsed]);
  const multi = useSelection();
  const multiIds = multi.sel.ids.length > 1 ? multi.sel.ids : [];
  useEffect(() => multi.set((cur) => prune(cur, visibleOrder)), [visibleOrder, multi]);
  const taskSel: TaskSelection = {
    ids: multi.sel.ids,
    has: (id) => multi.sel.ids.includes(id),
    click: (e, id) => {
      const m = modsOf(e);
      if (mobile || !hasMods(m)) {
        // Klick öffnet die Aufgabe und setzt nur den Anker für einen späteren Umschalt-Klick
        multi.set({ ids: [], anchor: id, cursor: id });
        return false;
      }
      e.preventDefault();
      multi.set((cur) => clickSelect(cur, id, visibleOrder, m));
      return true;
    },
    menuFor: (id) => (multiIds.includes(id) ? () => multiTaskMenu(getState(), multiIds, () => multi.set(only(null))) : null),
    only: (id) => !multiIds.includes(id) && multi.set(only(id)),
    payload: (id) => payloadOf(multiIds.includes(id) ? multiIds : [id]),
  };

  // Strg C / X / V / D: fokussierte Karte bzw. geöffnete Aufgabe; Einfügen hinter der Auswahl, sonst ins Projekt
  const focusedTask = () => {
    const id = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>("[data-clip-kind='task']")?.dataset.clipId;
    return getState().tasks.find((t) => t.id === id && !t.deleted) ?? selected;
  };
  const pasteTarget = (fallback?: TaskPasteTarget): TaskPasteTarget | null => {
    const anchor = focusedTask();
    if (anchor && (!projectId || anchor.projectId === projectId)) return { projectId: anchor.projectId, bucketId: anchor.bucketId, afterId: anchor.id };
    if (projectId) return { projectId };
    return fallback ?? (defaultProjectId ? { projectId: defaultProjectId } : null);
  };
  useClipTarget({
    kinds: ["task"],
    selection: () => (multiIds.length ? { kind: "task", ids: multiIds } : selected ? { kind: "task", ids: [selected.id] } : null),
    describe: (_kind, ids) => describeTasks(getState(), ids),
    from: () => projectId,
    paste: (own, ext) => {
      const st = getState();
      if (own?.kind === "task") {
        const src = st.tasks.find((t) => t.id === own.ids[0]);
        const target = pasteTarget(src && { projectId: src.projectId, bucketId: src.bucketId, afterId: src.id });
        if (!target) return false;
        let ids: ID[] = [];
        const behalten = own.mode === "cut" ? st.tasks.filter((t) => !t.deleted && own.ids.includes(t.id) && kopieStattVerschieben(t, target.projectId)) : [];
        mutate(own.mode === "cut" && !behalten.length ? tr("common.taskMoved") : tr("tasks.taskPasted"), (d) => {
          ids = pasteTasks(d, own.ids, target, own.mode);
        });
        if (own.mode === "cut") consumeCut();
        pasted(ids, target.projectId);
        if (ids.length && behalten.length) toast(`${behalten.length === 1 ? behalten[0]!.title : tr("tasks.tasks", { count: behalten.length })} ${tr("common.copied")}`);
        return true;
      }
      if (own?.kind === "mail") {
        const target = pasteTarget();
        const mail = st.mails.filter((m) => m.conversationId === own.ids[0] && !m.isDraft).sort((a, b) => a.date.localeCompare(b.date)).at(-1);
        if (!target || !mail) {
          logAbbruch("aufgabe-aus-mail-einfuegen", !target ? "kein-ziel" : "mail-fehlt", { ids: { konversation: own.ids[0] } });
          return false;
        }
        let id: ID | null = null;
        mutate(tr("common.taskFromEmail"), (d) => {
          id = taskFromMail(d, mail.id, target.projectId);
        });
        if (id) pasted([id], target.projectId);
        else {
          // i18n-ignore (Protokoll, nicht für Nutzer)
          logAbbruch("aufgabe-aus-mail-einfuegen", taskFromMailBlocker(getState(), mail.conversationId, target.projectId, mail.id) ?? "unbekannt", { ids: { mail: mail.id, projekt: target.projectId }, detail: taskBlockDetail(getState(), target.projectId), meldung: true });
          blockedToast(getState(), target.projectId, taskBlocker(getState(), target.projectId));
        }
        return !!id;
      }
      if (!own && ext.text.trim()) {
        const target = pasteTarget();
        if (!target) return false;
        let ids: ID[] = [];
        mutate(tr("tasks.tasksFromText"), (d) => {
          ids = tasksFromText(d, ext.text, target);
          if (scope === "personal" && !projectId) for (const id of ids) setAssignees(d, id, [d.me]);
        });
        pasted(ids, target.projectId);
        return ids.length > 0;
      }
      return false;
    },
    duplicate: (_kind, ids) => {
      duplicateTasks(ids, !!selected);
      return true;
    },
  });
  const pasted = (ids: ID[], pid: ID) => {
    if (!ids.length) return toast(tr("common.nothingPasted"));
    const p = project(getState(), pid);
    toast(tr("tasks.pasted", { value: ids.length === 1 ? tr("tasks.n1Task") : tr("tasks.tasks", { count: ids.length }), value2: p && p.id !== projectId ? ` in ${p.name}` : "" }), { label: tr("common.undo"), run: undoThis() });
    requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-clip-kind="task"][data-clip-id="${CSS.escape(ids[0]!)}"]`)?.focus());
  };

  const onCollapse = (colId: string, c: boolean) => setCollapsedList(c ? [...collapsedList.filter((x) => x !== colId), colId] : collapsedList.filter((x) => x !== colId));

  // Esc schließt das Detail, Entf löscht die ausgewählte Aufgabe
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (!paneHasFocus()) return;
      const t = e.target as HTMLElement;
      // Esc schließt die Aufgabe auch aus ihren Feldern (wie Dialoge); nicht bei offenem Menü/Popover/Dialog und nicht,
      // wenn das Feld Esc selbst nutzt (Abnahme 0.1.15)
      if (e.key === "Escape" && selected && !e.defaultPrevented && !overlayOpen()) {
        close();
        return;
      }
      if (t.closest("input, textarea, select, [contenteditable='true']") || overlayOpen() || inShell(e)) return;
      // Strg A, Esc, Entf für die Mehrfachauswahl (geöffnete Aufgabe hat Vorrang)
      if (!selected && ((e.key.toLowerCase() === "a" && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey) || (e.key === "Escape" && multi.ref.current.ids.length))) {
        const next = keySelect(multi.ref.current, visibleOrder, e);
        if (next) {
          e.preventDefault();
          multi.set(next);
          return;
        }
      }
      if (!selected && e.key === "Delete" && multi.ref.current.ids.length > 1) {
        e.preventDefault();
        deleteTasks(multi.ref.current.ids, () => multi.set(only(null)));
        return;
      }
      // Fokussierte Karte/Zeile (Tab, nach Rückgängig): Entf löscht sie, F2 bearbeitet den Titel (Explorer, Planner)
      const focused = !selected ? t.closest<HTMLElement>("[data-task-id]") : null;
      const focusedTask = focused && getState().tasks.find((x) => x.id === focused.dataset.taskId && !x.deleted);
      if (focusedTask && t === focused && e.key === "Delete" && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        const next = focused.parentElement?.nextElementSibling?.querySelector<HTMLElement>("[data-task-id]") ?? null;
        removeTask(focusedTask);
        next?.focus();
        return;
      }
      // Pfeiltasten wie in einer Liste: ↑/↓ in der Spalte bzw. Tabelle, ←/→ in die Nachbarspalte; Umschalt erweitert
      if (focusedTask && t === focused && ["ArrowDown", "ArrowUp", "ArrowLeft", "ArrowRight"].includes(e.key) && !e.altKey && !e.ctrlKey && !e.metaKey) {
        const next = neighbour(focused, e.key);
        if (next) {
          e.preventDefault();
          next.focus();
          next.scrollIntoView({ block: "nearest", inline: "nearest" });
          const id = next.dataset.taskId!;
          if (e.shiftKey && (e.key === "ArrowDown" || e.key === "ArrowUp")) {
            const cur = multi.ref.current;
            const from = cur.anchor && visibleOrder.includes(cur.anchor) ? cur.anchor : focusedTask.id;
            multi.set(clickSelect({ ...cur, anchor: from }, id, visibleOrder, { toggle: false, range: true }));
          }
        }
        return;
      }
      if (focusedTask && t === focused && e.key === "F2") {
        e.preventDefault();
        const title = focused.querySelector<HTMLElement>(".tk-card-title, .tk-td-title-in [contenteditable], .tk-td-title-in input, .tk-td-title-in textarea");
        title?.focus();
        return;
      }
      if ((e.key === "Delete" || (e.key === "Backspace" && (e.metaKey || e.ctrlKey))) && selected) {
        e.preventDefault();
        removeTask(selected);
      }
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [selected, close, visibleOrder, multi]);

  /** Ablegen in einen Status; ohne Freigaberecht landet „erledigt“ im Prüfstatus (Hinweis) bzw. bleibt (Grund) */
  const dropInto = (label: string, id: ID, bucketId: ID | { draft: number; projectId: ID }, above: ID | null, below: ID | null) => {
    const r = run(label, (d) => {
      const b = typeof bucketId === "string" ? bucketId : bucketAt(d, bucketId.projectId, bucketId.draft)?.id;
      return b ? placeTask(d, id, b, above, below) : undefined;
    });
    if (r?.ok && r.review) toast(tr("approval.submittedTo", { name: r.review }));
  };

  /** In eine Fälligkeitsgruppe abgelegt: Datum setzen (erledigte Aufgaben kommen dabei zurück zu den offenen) */
  const dropDue = (task: (typeof tasks)[number], to: Column) => {
    const st = getState();
    const due = dueForSlot(to.due!, task.due);
    if (due === null) return toast(tr("planung.noDropOverdue"));
    const reopen = isCompleted(st, task) ? bucketOfKind(st, task.projectId, "open") : undefined;
    if (due === task.due && !reopen) return;
    const label = due ? tr("planung.dueSet", { day: fmtDue(due) }) : tr("planung.dueRemoved");
    const r = run(label, (d) => {
      setDue(d, task.id, due);
      return reopen ? placeTask(d, task.id, reopen.id, null, null) : undefined;
    });
    if (!r || r.ok) toast(label, { label: tr("common.undo"), run: undoThis() });
  };

  /** Ziehen nimmt die ganze Auswahl mit (Status, Fälligkeit, Person): ein Rückgängig-Schritt, Gescheitertes mit Grund */
  const dropSelection = (ids: ID[], from: Column, to: Column, above: ID | null, below: ID | null) => {
    const label = to.due
      ? tr("planung.dueSetGroup", { count: ids.length, title: to.title })
      : to.kind || to.bucket || to.draft !== undefined
        ? tr("tasks.movedTo", { title: to.title })
        : to.externalId ? tr("tasks.externalWith2", { title: to.title }) : to.personId ? tr("tasks.assignedTo2", { title: to.title }) : tr("tasks.assignmentRemoved2");
    let out: GroupOutcome | undefined;
    mutate(label, (d) => void (out = dropGroup(d, ids, from, to, above, below)));
    if (!out) return;
    const done = out;
    // Ausweg: fehlt der Status der Spalte in Projekten, ihn dort anlegen und die Aufgaben hinterherschieben
    const fix = done.failed.some((f) => f.missing) ? { label: tr("tasks.addStatusAndMove", { name: to.statusName ?? to.title }), run: () => mutate(label, (d) => void dropIntoNewStatus(d, done, from, to, above, below)) } : undefined;
    if (done.failed.length) toast(tr("tasks.groupFailed", { count: done.failed.length, reason: done.failed[0]!.reason }), fix);
    else if (out.review) toast(tr("approval.submittedTo", { name: out.review }));
    else if (to.due && out.moved) toast(label, { label: tr("common.undo"), run: undoThis() });
  };

  const onDrop = (task: (typeof tasks)[number], from: Column, to: Column, above: ID | null, below: ID | null) => {
    const group = multi.ref.current.ids.length > 1 && multi.ref.current.ids.includes(task.id) ? multi.ref.current.ids : null;
    if (group) return dropSelection(group, from, to, above, below);
    if (to.due) return dropDue(task, to);
    const label = tr("tasks.movedTo", { title: to.title });
    if (to.draft !== undefined) {
      dropInto(label, task.id, { draft: to.draft, projectId: task.projectId }, above, below);
      return;
    }
    if (to.bucket) {
      dropInto(label, task.id, to.bucket.id, above, below);
      offerExternal(task.id);
      return;
    }
    if (to.kind) {
      const b = columnTarget(getState(), to, task.projectId, task.id);
      // Projekt ohne erledigten Status: in „Erledigt“ ziehen hakt ab (wie der Haken), statt abzulehnen
      if (!b && to.kind === "done") return void mutate(label, (d) => void completeTask(d, task.id));
      if (!b)
        return toast(tr("tasks.hasNoBucket", { name: project(s, task.projectId)?.name, title: to.title }), {
          label: tr("tasks.addStatusAndMove", { name: to.statusName ?? to.title }),
          run: () => void run(label, (d) => placeTask(d, task.id, addColumnStatus(d, task.projectId, to), above, below)),
        });
      dropInto(label, task.id, b.id, above, below);
      offerExternal(task.id);
      return;
    }
    // Personenspalte: Zuweisung umhängen. Auf einen Externen gezogen bleibt die interne Zuständigkeit bestehen
    // (die Aufgabe liegt dort nur gerade), zwischen Externen bzw. zurück ins Team wird umgehängt.
    mutate(to.externalId ? tr("tasks.externalWith2", { title: to.title }) : to.personId ? tr("tasks.assignedTo2", { title: to.title }) : tr("tasks.assignmentRemoved2"), (d) => {
      const t = d.tasks.find((x) => x.id === task.id)!;
      placeTask(d, task.id, t.bucketId, above, below);
      let ids = t.assigneeIds.filter((p) => p !== from.personId || !!to.externalId);
      if (to.personId && !ids.includes(to.personId)) ids = [...ids, to.personId];
      if (to.personId === null) ids = [];
      setAssignees(d, task.id, ids);
      let ext = (t.externalIds ?? []).filter((c) => c !== from.externalId);
      if (to.externalId && !ext.includes(to.externalId)) ext = [...ext, to.externalId];
      if (to.personId === null) ext = [];
      setExternals(d, task.id, ext);
    });
  };

  /** Tabelle: Zeile in eine andere Gruppe gezogen */
  const moveTo = (task: (typeof tasks)[number], to: Column) => {
    const from = columns.find((c) => c.tasks.some((t) => t.id === task.id));
    if (from) onDrop(task, from, to, null, null);
  };

  const onCreate = (col: Column, title: string, pid: ID, extra: QuickExtra = {}): ID | undefined => {
    const st = getState();
    // Projekt aus dem Text („#<Nummer>“) kann von der Spalte abweichen: dann der passende Status dort
    let bucketId = col.bucket && col.bucket.projectId === pid ? col.bucket.id : undefined;
    // Vorschauspalte (Projekt ohne Buckets): die erste Aufgabe legt den Ablauf an und landet in dieser Spalte
    const draft = col.draft !== undefined && pid === projectId ? col.draft : undefined;
    if (!bucketId && col.kind && draft === undefined) {
      bucketId = columnTarget(st, col, pid)?.id;
      if (!bucketId) {
        toast(tr("tasks.hasNoBucket", { name: project(st, pid)?.name, title: col.title }));
        return undefined;
      }
    }
    const assignees = extra.assigneeIds ?? (col.personId ? [col.personId] : scope === "personal" && !projectId ? [st.me] : []);
    // in einer Fälligkeitsgruppe angelegt: deren Datum (Überfällig: heute)
    const due = extra.due ?? (col.due ? dueForSlot(col.due === "overdue" ? "today" : col.due, undefined) ?? undefined : undefined);
    let id: ID | undefined;
    mutate(tr("common.taskCreated"), (d) => {
      if (draft !== undefined) bucketId = bucketAt(d, pid, draft)?.id;
      id = addTask(d, { projectId: pid, bucketId, title, assigneeIds: assignees, due });
      if (col.externalId) setExternals(d, id, [col.externalId]);
    });
    // „@Lukas“ in Meine Aufgaben: die Aufgabe gehört jemand anderem und erscheint hier nicht – sagen statt verschwinden
    if (id && scope === "personal" && !projectId && !assignees.includes(st.me)) toast(tr("mobil.taskCreated", { title }), { label: tr("common.undo"), run: undoThis() });
    return id;
  };

  const createNew = (target: ID | TaskTarget): ID | null => {
    const tg = typeof target === "string" ? { projectId: target } : target;
    let id: ID | undefined;
    mutate(tr("common.taskCreated"), (d) => {
      id = addTask(d, { projectId: tg.projectId, bucketId: bucketForTarget(d, tg), title: tr("common.newTask"), assigneeIds: tg.assigneeIds ?? (scope === "personal" && !projectId ? [d.me] : []), top: true });
    });
    if (id && windowed) void openTaskWindow(id, { focusTitle: true });
    else if (id) {
      setFocusId(id);
      selectItem(id);
    }
    return id ?? null;
  };

  const filterChip = (label: string, icon: React.ReactNode, value: string | null, onOpen: (el: HTMLElement) => void, onClear: () => void) => (
    <span className={`tk-filter${value ? " is-on" : ""}`}>
      <button type="button" className="tk-filter-btn" aria-haspopup="dialog" onClick={(e) => onOpen(e.currentTarget)}>
        {icon}
        <span className="tk-filter-label">{value ? `${label}: ${value}` : label}</span>
      </button>
      {value && (
        <button type="button" className="tk-filter-x" aria-label={tr("tasks.removeFilter", { label })} data-tip={tr("tasks.removeFilter", { label })} onClick={onClear}>
          <X size={12} />
        </button>
      )}
    </span>
  );

  const nameOf = (id: string) => (id === "none" ? "niemand" : id.startsWith(EXT_PREFIX) ? s.contacts.find((c) => c.id === id.slice(EXT_PREFIX.length))?.name.split(" ")[0] : s.people.find((p) => p.id === id)?.name.split(" ")[0]);
  const peopleValue = filters.people.length ? filters.people.map(nameOf).join(", ") : null;
  const colorValue = filters.colors.length ? filters.colors.map((c) => TASK_COLORS.find((x) => x.color === c)?.label).join(", ") : null;
  // aktiver Filter steht sichtbar über der Liste, mit „Filter zurücksetzen“ (Planner/Outlook) – „Alle“ ohne Filter
  // zeigt wirklich alle; Suche nicht (die steht im Suchfeld)
  const filterWhat = [
    byPerson && peopleValue ? `${tr("team.assignedTo")}: ${peopleValue}` : null,
    filters.due !== "all" ? `${tr("tasks.due2")}: ${DUE_LABEL[filters.due]}` : null,
    colorValue ? `${tr("common.color")}: ${colorValue}` : null,
  ].filter(Boolean);
  const hidden = filters.q ? 0 : base.length - tasks.length;
  const filterNote = filterWhat.length ? (
    <div className="tk-filtered" role="status">
      <ListFilter size={14} />
      <span className="app-ellipsis">{filterWhat.join(", ")}</span>
      {hidden > 0 && <span className="app-muted app-num">{tr("team.filter.hidden", { count: hidden })}</span>}
      <Btn variant="ghost" onClick={() => setFilters({ ...NO_FILTERS, q: filters.q })}>
        {tr("team.filter.reset")}
      </Btn>
    </div>
  ) : null;
  const toggleIn = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  // Auswahllisten der Filter (Desktop: je Filter ein Popover, mobil gemeinsam in einem Blatt)
  // Externe: alle, bei denen im Kontext gerade etwas liegt (auch wenn ein anderer Filter sie ausblendet)
  const peopleRows = () => {
    const st = getState();
    // offene und überfällige je Person (wie Planner „Zugewiesen an“), über alle Aufgaben des Kontexts
    const load = workloadByPerson(st, base);
    const row = (id: string, name: string, icon: React.ReactNode, sub?: string) => (
      <button key={id} type="button" className={`tk-pick-row${filters.people.includes(id) ? " is-on" : ""}`} onClick={() => setFilters((f) => ({ ...f, people: toggleIn(f.people, id) }))}>
        {icon}
        <span className="tk-pick-text">
          <span className="app-ellipsis">{name}</span>
          {sub && <span className="app-muted app-ellipsis">{sub}</span>}
        </span>
        {!id.startsWith(EXT_PREFIX) && <span className="tk-pick-load"><LoadCount load={load.get(id) ?? { open: 0, overdue: 0 }} /></span>}
        {filters.people.includes(id) && <Check size={15} />}
      </button>
    );
    const ext = externalsInUse(st, scopeTasks(st, scope, projectId));
    return [
      ...st.people.map((p) => row(p.id, p.id === s.me ? `${p.name} (ich)` : p.name, <Avatar person={p} size={22} title={false} />)),
      row("none", tr("tasks.unassigned"), <span className="tk-pick-icon"><Users size={14} /></span>),
      ...(ext.length ? [<div key="ext-head" className="tk-pick-group">{tr("common.external")}</div>] : []),
      ...ext.map((c) => row(extKey(c.id), c.name, <ExtAvatar contact={c} size={22} />, !isPrivateOrg(c.organization) ? c.organization : undefined)),
    ];
  };
  const colorRows = () => {
    return TASK_COLORS.map((c) => (
      <button key={c.color} type="button" className={`tk-pick-row${filters.colors.includes(c.color) ? " is-on" : ""}`} onClick={() => setFilters((f) => ({ ...f, colors: toggleIn<TaskColor>(f.colors, c.color) }))}>
        <ColorSwatch color={c.color} />
        <span className="tk-pick-text">{c.label}</span>
        {filters.colors.includes(c.color) && <Check size={15} />}
      </button>
    ));
  };
  const dueRows = () => {
    return (Object.keys(DUE_LABEL) as DueFilter[]).map((k) => (
      <button key={k} type="button" className={`tk-pick-row${filters.due === k ? " is-on" : ""}`} onClick={() => setFilters((f) => ({ ...f, due: k }))}>
        <span className="tk-pick-text">{DUE_LABEL[k]}</span>
        {filters.due === k && <Check size={15} />}
      </button>
    ));
  };
  const groupingOptions: { value: Grouping; label: string }[] = [
    { value: "kind", label: tr("status.byKind") },
    { value: "status", label: tr("status.byName") },
    ...(scope === "company" ? [{ value: "person" as const, label: tr("tasks.byPerson") }] : []),
    { value: "due", label: tr("planung.byDue") },
  ];
  const projectGroupingControl = (
    <Segments
      label={tr("common.group")}
      value={projectGrouping === "due" ? "due" : "bucket"}
      onChange={setProjectGrouping}
      options={[
        { value: "bucket", label: tr("common.status") },
        { value: "due", label: tr("planung.byDue") },
      ]}
    />
  );
  const activeCount = (byPerson && filters.people.length ? 1 : 0) + (filters.due !== "all" ? 1 : 0) + (filters.colors.length ? 1 : 0);

  const mobileFilters = () => (
    <div className="tk-pick tk-filter-sheet">
      <h4 className="tk-pick-head">{tr("common.group")}</h4>
      {projectId ? (
        projectGroupingControl
      ) : (
        <Segments
          label={tr("common.group")}
          value={crossGrouping}
          onChange={setCrossGrouping}
          options={groupingOptions}
        />
      )}
      {byPerson && (
        <>
          <h4 className="tk-pick-head">{tr("team.assignedTo")}</h4>
          <div className="tk-pick-list">{peopleRows()}</div>
        </>
      )}
      <h4 className="tk-pick-head">{tr("tasks.due2")}</h4>
      <div className="tk-pick-list">{dueRows()}</div>
      <h4 className="tk-pick-head">{tr("common.color")}</h4>
      <div className="tk-pick-list">{colorRows()}</div>
      {active ? (
        <Btn variant="ghost" onClick={() => setFilters({ ...NO_FILTERS, q: filters.q })}>
          {tr("common.resetFilters")}
        </Btn>
      ) : null}
    </div>
  );

  const mgroupOptions: { value: MGroup; label: string }[] = projectId
    ? [
        { value: "bucket", label: tr("common.status") },
        { value: "due", label: tr("mobil.byDue") },
      ]
    : [
        { value: "due", label: tr("mobil.byDue") },
        { value: "kind", label: tr("status.kind") },
        { value: "status", label: tr("common.status") },
        ...(scope === "company" ? [{ value: "person" as const, label: tr("common.person") }] : []),
      ];
  const mobileToolbar = (
    <div className="app-toolbar tk-toolbar tk-mtoolbar">
      <Segments
        label={tr("common.view")}
        value={mmode}
        onChange={setMMode}
        options={[
          { value: "list", label: tr("mobil.list"), tip: tr("mobil.list") },
          { value: "board", label: tr("common.board"), tip: tr("common.board") },
        ]}
      />
      {mmode === "list" && (
        <button
          type="button"
          className="tk-mgroup-chip"
          aria-haspopup="menu"
          aria-label={tr("mobil.groupBy", { label: mgroupOptions.find((o) => o.value === mgroup)?.label ?? "" })}
          onClick={(e) => filterMenu.openBelow(e.currentTarget, mgroupOptions.map((o) => ({ label: o.label, checked: o.value === mgroup ? true : undefined, onSelect: () => setMGroup(o.value) })), tr("common.group"))}
        >
          {mgroupOptions.find((o) => o.value === mgroup)?.label ?? ""}
          <ChevronDown size={14} />
        </button>
      )}
      <span className="app-spacer" />
      {gap && <GapChip s={s} gap={gap} />}
      <span className={`tk-filter-btn-m${activeCount ? " is-on" : ""}`}>
        <IconBtn label={tr("common.filter")} on={!!activeCount} expanded={pop.isOpen} icon={<ListFilter size={20} />} onClick={(e) => pop.open(e.currentTarget, "all", tr("common.filter"), 320)} />
        {activeCount > 0 && <span className="tk-filter-count app-num">{activeCount}</span>}
      </span>
      {!searchOpen && !filters.q ? (
        <IconBtn label={tr("common.search")} icon={<Search size={20} />} onClick={() => setSearchOpen(true)} />
      ) : (
        <label className="app-search tk-search">
          <Search size={14} />
          <input
            autoFocus
            placeholder={tr("common.search")}
            aria-label={tr("tasks.searchTasks")}
            value={filters.q}
            onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
            onBlur={() => setSearchOpen(false)}
            onKeyDown={(e) => e.key === "Escape" && setFilters((f) => ({ ...f, q: "" }))}
          />
        </label>
      )}
      {projectId && <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={20} />} onClick={(e) => filterMenu.openBelow(e.currentTarget, [{ label: tr("status.edit"), icon: <SlidersHorizontal size={16} />, opens: true, onSelect: () => openDialog({ type: "project-settings", projectId, section: "statuses" }) }, openInEntry("planner", plannerPlan(s, { id: projectId }), tr("common.openInPlanner"))], tr("common.tasks"))} />}
      {filterMenu.element}
      {pop.render(() => mobileFilters())}
    </div>
  );

  const compact = mobile || calmUi;
  const toolbar = mobile ? mobileToolbar : (
    <div className="app-toolbar tk-toolbar">
      <div className="tk-toolbar-scroll" ref={toolbarEdges}>
      <Segments
        label={tr("common.view")}
        value={mode}
        onChange={setMode}
        options={[
          { value: "board", label: <><KanbanSquare size={14} />{!compact && "Board"}</>, tip: tr("common.board") },
          { value: "table", label: <><Table2 size={14} />{!compact && tr("common.table")}</>, tip: tr("common.table") },
        ]}
      />
      {compact ? (
        <>
        <span className={`tk-filter-btn-m${activeCount ? " is-on" : ""}`}>
          <IconBtn label={tr("common.filter")} on={!!activeCount} expanded={pop.isOpen} popup="dialog" icon={<ListFilter size={16} />} onClick={(e) => pop.open(e.currentTarget, "all", tr("common.filter"), 320)} />
          {activeCount > 0 && <span className="tk-filter-count app-num" data-tip={tr("badge.filters", { count: activeCount })}>{activeCount}</span>}
        </span>
        {gap && <GapChip s={s} gap={gap} />}
        </>
      ) : (
      <>
      {projectId ? (
        projectGroupingControl
      ) : (
        <Segments
          label={tr("common.group")}
          value={crossGrouping}
          onChange={setCrossGrouping}
          options={groupingOptions}
        />
      )}
      <span className="app-sep" />
      {byPerson &&
        filterChip(
          tr("team.assignedTo"),
          <Users size={14} />,
          peopleValue,
          (el) => pop.open(el, "people", tr("team.assignedTo")),
          () => setFilters((f) => ({ ...f, people: [] })),
        )}
      {filterChip(
        tr("tasks.due2"),
        <CalendarDays size={14} />,
        filters.due !== "all" ? DUE_LABEL[filters.due] : null,
        (el) =>
          filterMenu.openBelow(
            el,
            (Object.keys(DUE_LABEL) as DueFilter[]).map((k) => ({ label: DUE_LABEL[k], checked: filters.due === k ? true : undefined, onSelect: () => setFilters((f) => ({ ...f, due: k })) })),
            tr("common.dueDate"),
          ),
        () => setFilters((f) => ({ ...f, due: "all" })),
      )}
      {filterChip(
        tr("common.color"),
        <Palette size={14} />,
        colorValue,
        (el) => pop.open(el, "colors", tr("common.color"), 200),
        () => setFilters((f) => ({ ...f, colors: [] })),
      )}
      {gap && <GapChip s={s} gap={gap} />}
      {active ? (
        <Btn variant="ghost" onClick={() => setFilters(NO_FILTERS)}>
          {tr("common.reset")}
        </Btn>
      ) : null}
      </>
      )}
      </div>
      {compact && !searchOpen && !filters.q ? (
        <IconBtn label={tr("common.search")} icon={<Search size={16} />} onClick={() => setSearchOpen(true)} />
      ) : (
        <label className="app-search tk-search">
          <Search size={14} />
          <input
            autoFocus={compact}
            placeholder={tr("common.search")}
            aria-label={tr("tasks.searchTasks")}
            value={filters.q}
            onChange={(e) => setFilters((f) => ({ ...f, q: e.target.value }))}
            onBlur={() => setSearchOpen(false)}
            onKeyDown={(e) => e.key === "Escape" && setFilters((f) => ({ ...f, q: "" }))}
          />
        </label>
      )}
      {projectId &&
        (compact ? (
          <IconBtn label={tr("common.moreActions")} icon={<MoreHorizontal size={16} />} onClick={(e) => filterMenu.openBelow(e.currentTarget, [{ label: tr("status.edit"), icon: <SlidersHorizontal size={16} />, opens: true, onSelect: () => openDialog({ type: "project-settings", projectId, section: "statuses" }) }, openInEntry("planner", plannerPlan(s, { id: projectId }), tr("common.openInPlanner"))], tr("common.tasks"))} />
        ) : (
          <OpenInButton app="planner" url={plannerPlan(s, { id: projectId })} label={tr("common.openInPlanner")} />
        ))}
      {projectId ? (
        <Btn variant="primary" icon={<Plus size={14} />} onClick={() => createNew(projectId)}>
          {!mobile && tr("common.new")}
        </Btn>
      ) : (
        <Btn
          variant="primary"
          icon={<Plus size={14} />}
          // gemeinsame Projektwahl (Tippsuche, Vorschlag, „Zuletzt“) statt eines Menüs mit allen Projekten
          // Projekt, Zuständige und Bucket in einem Fenster wie „Aufgabe erstellen“ an einer Mail (Rückmeldung 24.11.2026)
          onClick={() => openTaskPick({ title: tr("common.newTask"), projects: projects.map((p) => p.id), suggestion: "context", assignees: scope === "personal" ? [s.me] : [], onCreate: createNew })}
        >
          {!mobile && tr("common.new")}
        </Btn>
      )}
      {filterMenu.element}
      {pop.render((key) =>
        key === "all" ? (
          mobileFilters()
        ) : key === "people" ? (
          <div className="tk-pick">
            <div className="tk-pick-list">{peopleRows()}</div>
          </div>
        ) : (
          <div className="tk-pick tk-colors">{colorRows()}</div>
        ),
      )}
    </div>
  );

  // Projekt: Buckets auch ohne Aufgaben zeigen (wie Planner), nur die Liste nach Fälligkeit hätte keine Gruppen
  const empty = !base.length && (!projectId || (mobile && mmode === "list" && mgroup === "due"));
  const content = empty && projectId && firstReadPending(s) ? (
    // erster Abgleich läuft: Plan und Aufgaben des Projekts sind nur noch nicht gelesen
    <Empty laden="planner" icon={<span className="app-btn-spin" aria-hidden />}>{tr("common.checking")}</Empty>
  ) : empty ? (
    <Empty
      laden={!projects.length ? "projectsDrive" : "planner"}
      action={
        projectId ? (
          <Btn icon={<Plus size={14} />} onClick={() => createNew(projectId)}>
            {tr("common.createTask")}
          </Btn>
        ) : !projects.length ? (
          // Aufgaben hängen an Projekten: ohne Projekt gibt es nichts zu zeigen (und „Neu“ hätte keine Auswahl)
          <Btn icon={<Plus size={14} />} onClick={() => navigate({ scope: "company", projectId: null, tab: "projects" })}>
            {tr("tasks.toProjects")}
          </Btn>
        ) : undefined
      }
    >
      {!projectId && !projects.length ? tr("tasks.noProjectsYetHint") : scope === "personal" && !projectId ? tr("tasks.noTasksAreAssignedTo") : tr("tasks.noTasksYet")}
    </Empty>
  ) : mobile && mmode === "list" ? (
    <MobileList
      s={s}
      groups={mgroups}
      showProject={showProject}
      showStatus={mgroup !== "bucket" && mgroup !== "status"}
      collapsed={mcollapsed}
      onCollapse={(id, c) => setMCollapsed(c ? [...mcollapsedList.filter((x) => x !== id), id] : mcollapsedList.filter((x) => x !== id))}
      onOpen={open}
      onHold={setHoldId}
    />
  ) : mobile || mode === "board" ? (
    <Board
      s={s}
      columns={columns}
      grouping={grouping}
      projectId={projectId}
      showProject={showProject}
      selectedId={selected?.id ?? null}
      collapsed={collapsed}
      onCollapse={onCollapse}
      onOpen={open}
      onDrop={onDrop}
      onCreate={onCreate}
      projects={projects}
      defaultProjectId={defaultProjectId}
      focusId={null}
      onHold={mobile ? setHoldId : undefined}
    />
  ) : (
    <TaskTable
      s={s}
      columns={columns}
      showProject={showProject}
      selectedId={selected?.id ?? null}
      collapsed={collapsed}
      onCollapse={onCollapse}
      onOpen={open}
      onCreate={onCreate}
      projects={projects}
      projectId={projectId}
      defaultProjectId={defaultProjectId}
      onMoveTo={grouping === "due" ? moveTo : undefined}
    />
  );

  // Aufgabe = Objekt, das man bearbeitet und wieder schließt → Center Peek (Popup), ←/→ blättert durch die sichtbaren Aufgaben
  const order = columns.filter((c) => !collapsed.has(c.id)).flatMap((c) => c.tasks.map((t) => t.id));
  const peek = selected && !windowed && (
    <CenterPeek label={selected.title || tr("common.task")} onClose={close} index={order.indexOf(selected.id)} count={order.length} onStep={(dir) => { const next = stepIn(order, selected.id, dir); if (next) open(next); }}>
      <TaskPeek key={selected.id} s={s} task={selected} onClose={close} inProject={!!projectId} mobile={mobile} focusTitle={focusId === selected.id} />
    </CenterPeek>
  );

  // Rechtsklick in den Leerraum (Planner/Notion): Neue Aufgabe, Einfügen, Ansicht
  const bgMenu = useMenu();
  const onBackground = (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest("[data-col-id], [data-task-id], .app-toolbar, button, input, textarea, .app-cpeek")) return;
    const clip = getAppClipboard();
    bgMenu.openAt(e, [
      defaultProjectId ? { label: tr("common.newTask"), icon: <Plus size={16} />, onSelect: () => createNew(defaultProjectId) } : null,
      clip && (clip.kind === "task" || clip.kind === "mail") ? { label: tr("common.paste", { label: clip.label }), icon: <ClipboardPaste size={16} />, shortcut: kbd("Mod V"), onSelect: () => pasteNow() } : null,
      "divider",
      { label: tr("common.board"), icon: <KanbanSquare size={16} />, checked: mode === "board" ? true : undefined, onSelect: () => setMode("board") },
      { label: tr("common.table"), icon: <Table2 size={16} />, checked: mode === "table" ? true : undefined, onSelect: () => setMode("table") },
    ], tr("common.tasks"));
  };

  return (
    <TaskSelectionContext.Provider value={taskSel}>
    <div
      className="view tk-view"
      onContextMenu={onBackground}
      onClick={(e) => {
        // Klick ins Leere hebt die Auswahl auf (Explorer, Planner)
        if (multi.sel.ids.length && !(e.target as HTMLElement).closest("[data-task-id], button, input, textarea, [role=menu], .app-cpeek")) multi.set(only(null));
      }}
    >
      {bgMenu.element}
      {toolbar}
      {mobile && mmode === "board" && !empty && <BoardTabs columns={columns.filter((c) => !collapsed.has(c.id))} />}
      {filterNote}
      {projectId && <DupPlansBar s={s} projectId={projectId} />}
      {projectId && <DupBucketsBar s={s} projectId={projectId} />}
      {content}
      {mobile && !selected && projects.length > 0 && <QuickAdd s={s} scope={scope} projectId={projectId} projects={projects} fallbackProject={defaultProjectId} />}
      {holdId && (
        <TaskSheet id={holdId} onOpen={() => open(holdId)} onClose={() => setHoldId(null)} />
      )}
      {peek}
      <ExternalPrompt />
    </div>
    </TaskSelectionContext.Provider>
  );
}

/** Nächste Karte/Zeile für eine Pfeiltaste: in der Spalte bzw. Tabelle darunter/darüber, ←/→ die Karte der
 * Nachbarspalte auf ähnlicher Höhe */
function neighbour(el: HTMLElement, key: string): HTMLElement | null {
  const sel = "[data-task-id]:not(.is-ghost)";
  if (key === "ArrowDown" || key === "ArrowUp") {
    const scope = el.closest<HTMLElement>("[data-col-id]") ?? el.closest<HTMLElement>("table, tbody") ?? document.body;
    const all = Array.from(scope.querySelectorAll<HTMLElement>(sel));
    const i = all.indexOf(el);
    return all[i + (key === "ArrowDown" ? 1 : -1)] ?? null;
  }
  const colId = el.closest<HTMLElement>("[data-col-id]")?.dataset.colId;
  if (!colId) return null;
  // je Spalte ein Element (auch innere Teile einer Spalte tragen die Spalten-ID)
  const seen = new Set<string>();
  const cols = Array.from(document.querySelectorAll<HTMLElement>("[data-col-id]")).filter((c) => !seen.has(c.dataset.colId!) && !!seen.add(c.dataset.colId!));
  const y = el.getBoundingClientRect().top;
  const at = cols.findIndex((c) => c.dataset.colId === colId);
  for (let i = at + (key === "ArrowRight" ? 1 : -1); i >= 0 && i < cols.length; i += key === "ArrowRight" ? 1 : -1) {
    const cards = Array.from(cols[i]!.querySelectorAll<HTMLElement>(sel));
    if (!cards.length) continue;
    return cards.reduce((best, c) => (Math.abs(c.getBoundingClientRect().top - y) < Math.abs(best.getBoundingClientRect().top - y) ? c : best));
  }
  return null;
}

type SavedFilters = Partial<Omit<Filters, "q">>;
const NO_SAVED: SavedFilters = {};
const COLORS = new Set<string>(TASK_COLORS.map((c) => c.color));

/** Gemerkte Filter prüfen (anderes Gerät, ältere Fassung): Unbekanntes fällt weg */
function validFilters(f: SavedFilters | null | undefined): Omit<Filters, "q"> {
  const due = f?.due && f.due in DUE_LABEL ? f.due : "all";
  const people = Array.isArray(f?.people) ? f.people.filter((x): x is ID => typeof x === "string") : [];
  const colors = Array.isArray(f?.colors) ? f.colors.filter((c): c is TaskColor => COLORS.has(c)) : [];
  return { people, due, colors };
}
