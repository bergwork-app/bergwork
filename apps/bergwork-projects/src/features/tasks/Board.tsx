// Board (Planner/Notion): Spalten = Buckets, Klassen oder Personen. Drag & Drop über Pointer-Events:
// Quelle wird durch einen gleich hohen Platzhalter ersetzt, der Ghost hängt ruhig am Zeiger,
// Autoscroll an den Rändern, Esc bricht ab, Touch per langem Drücken. Menü „Verschieben nach“ als Alternative.
// Verlässt der Zeiger das Board (Reiter, Seitenleiste), übernimmt das gemeinsame Ziehen (src/ui/dnd.ts):
// Aufgabe → Kalender, Chat, anderes Projekt. Umgekehrt nimmt das Board Mails, Dateien, Notizen und Kontakte an.

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { createPortal } from "react-dom";
import { ArrowLeft, ArrowRight, CalendarDays, Check, ChevronsLeftRight, ChevronsRightLeft, MoreHorizontal, Pencil, Plus, SlidersHorizontal, Trash2, UserX } from "../../ui/icons";
import type { ID, Project, State, StatusKind, Task } from "../../domain/types";
import { bucketOf, bucketsOf } from "../../domain/selectors";
import { addBucket, deleteBucket, ensureBuckets, moveBucket, renameBucket, setBucketStatus } from "../../domain/tasks";
import { STATUS_KINDS, kindLabel, type StatusPatch } from "../../domain/status";
import { getState, mutate, undoThis } from "../../store/store";
import { contextSuggestion } from "../../ui/projectPick";
import { toast } from "../../store/ui";
import { Avatar, Btn, IconBtn, InlineText, ProjectIcon, useMobile } from "../../ui/primitives";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { kindIconEl, statusIconEl, statusTagClass } from "../../ui/statusIcons";
import { usePopover as useAnchoredPopover } from "../../ui/popover";
import { DeleteStatusDialog, StatusDetail } from "./StatusEditor";
import { TaskCard } from "./TaskCard";
import { PICK_WIDTH, ProjectPicker, usePopover } from "./pickers";
import { QuickChips, askProject, quickResult, useQuickText, type QuickExtra } from "./quickText";
import { run } from "./actions";
import { ExtAvatar } from "./externals";
import { ColumnLoad } from "./workload";
import { adoptDrag, swallowNextClick, useDropZone, type DragPayload, type DropAction } from "../../ui/dnd";
import { taskDrop, taskListDrop } from "../dnd/targets";
import type { TaskTarget } from "../../domain/dnd";
import { columnTarget, type Column, type Grouping } from "./model";
import { t as tr } from "../../i18n";
import { Windowed } from "../../ui/windowed";
import { LONG_PRESS_MS } from "@bergwork/schliff/touch/longPress";
import { hasMods, modsOf } from "../../ui/selection";
import { useTaskSelection } from "./selection";

export interface BoardProps {
  s: State;
  columns: Column[];
  grouping: Grouping;
  projectId: ID | null;
  showProject: boolean;
  selectedId: ID | null;
  collapsed: Set<string>;
  onCollapse: (colId: string, collapsed: boolean) => void;
  onOpen: (id: ID) => void;
  onDrop: (task: Task, from: Column, to: Column, aboveId: ID | null, belowId: ID | null) => void;
  /** Neue Aufgabe in einer Spalte; liefert die neue ID */
  onCreate: (col: Column, title: string, projectId: ID, extra?: QuickExtra) => ID | undefined;
  projects: Project[];
  defaultProjectId: ID | undefined;
  focusId: ID | null;
  /** Handy: lang gedrückt und ohne Bewegung losgelassen → Aktionsblatt (bewegt → Ziehen wie bisher) */
  onHold?: (id: ID) => void;
}

interface Drag {
  task: Task;
  fromCol: string;
  width: number;
  height: number;
  offX: number;
  offY: number;
  overCol: string;
  index: number;
}

export function Board(props: BoardProps) {
  const { s, columns } = props;
  const mobile = useMobile();
  const [drag, setDrag] = useState<Drag | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const pointer = useRef({ x: 0, y: 0 });
  const ghostRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const cols = useRef(new Map<string, HTMLElement>());
  const taskSel = useTaskSelection();
  const selRef = useRef(taskSel);
  selRef.current = taskSel;
  const columnsRef = useRef(columns);
  columnsRef.current = columns;
  const propsRef = useRef(props);
  propsRef.current = props;

  const update = (next: Drag | null) => {
    dragRef.current = next;
    setDrag(next);
  };

  /** Spalte und Einfügeposition unter dem Zeiger */
  const target = useCallback(() => {
    const d = dragRef.current;
    if (!d) return;
    const { x, y } = pointer.current;
    let over = d.overCol;
    for (const [id, el] of cols.current) {
      const r = el.getBoundingClientRect();
      if (x >= r.left && x <= r.right) over = id;
    }
    const el = cols.current.get(over);
    let index = 0;
    if (el?.dataset.collapsed) index = Number.MAX_SAFE_INTEGER;
    else if (el) {
      // Position in der Spalte (ohne die gezogene Karte); lange Spalten zeichnen nur einen Ausschnitt
      const ids = (columnsRef.current.find((c) => c.id === over)?.tasks ?? []).filter((t) => t.id !== d.task.id).map((t) => t.id);
      const cards = [...el.querySelectorAll<HTMLElement>(":scope > [data-task-id]:not(.is-source)")];
      index = cards.length ? Math.max(0, ids.indexOf(cards[0]!.dataset.taskId ?? "")) : 0;
      for (const card of cards) {
        const r = card.getBoundingClientRect();
        if (r.top + r.height / 2 < y) index = ids.indexOf(card.dataset.taskId ?? "") + 1;
      }
    }
    if (over !== d.overCol || index !== d.index) update({ ...d, overCol: over, index });
  }, []);

  // Autoscroll und Esc während des Ziehens
  useEffect(() => {
    if (!drag) return;
    let raf = 0;
    const tick = () => {
      const sc = scrollRef.current;
      const { x, y } = pointer.current;
      let moved = false;
      if (sc) {
        const r = sc.getBoundingClientRect();
        const edge = 64;
        const dx = x < r.left + edge ? -Math.ceil((r.left + edge - x) / 4) : x > r.right - edge ? Math.ceil((x - (r.right - edge)) / 4) : 0;
        if (dx && sc.scrollLeft + dx >= 0 && sc.scrollLeft + dx <= sc.scrollWidth - sc.clientWidth) {
          sc.scrollLeft += dx;
          moved = true;
        }
      }
      const body = cols.current.get(dragRef.current?.overCol ?? "");
      if (body) {
        const r = body.getBoundingClientRect();
        const edge = 56;
        const dy = y < r.top + edge ? -Math.ceil((r.top + edge - y) / 4) : y > r.bottom - edge ? Math.ceil((y - (r.bottom - edge)) / 4) : 0;
        const before = body.scrollTop;
        if (dy) body.scrollTop += dy;
        if (body.scrollTop !== before) moved = true;
      }
      if (moved) target();
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const key = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        e.stopPropagation();
        finish(false);
      }
    };
    window.addEventListener("keydown", key, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener("keydown", key, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [!!drag, target]);

  const cleanup = useRef<() => void>(() => {});

  const finish = (drop: boolean) => {
    const d = dragRef.current;
    cleanup.current();
    document.body.classList.remove("tk-dragging");
    // Klick direkt nach dem Loslassen gehört zum Ziehen (gezogene Karte öffnet sich nicht)
    swallowNextClick();
    if (d && drop) {
      const from = columnsRef.current.find((c) => c.id === d.fromCol);
      const to = columnsRef.current.find((c) => c.id === d.overCol);
      if (from && to) {
        const list = to.tasks.filter((t) => t.id !== d.task.id);
        const i = Math.min(d.index, list.length);
        const above = list[i - 1]?.id ?? null;
        const below = list[i]?.id ?? null;
        const orig = from.tasks.findIndex((t) => t.id === d.task.id);
        const same = from.id === to.id && (from.tasks[orig - 1]?.id ?? null) === above && (from.tasks[orig + 1]?.id ?? null) === below;
        if (!same) propsRef.current.onDrop(d.task, from, to, above, below);
      }
    }
    update(null);
  };

  const onCardPointerDown = (e: ReactPointerEvent<HTMLElement>, task: Task) => {
    if (e.button !== 0 || dragRef.current) return;
    // Der Titel ist inline bearbeitbar, aber nicht fokussiert auch Griff zum Ziehen
    const title = (e.target as Element).closest<HTMLTextAreaElement>(".tk-card-title");
    // Strg/Umschalt-Klick wählt aus (TaskSelection), bearbeitet nicht den Titel
    const onTitle = !!title && document.activeElement !== title && !hasMods(modsOf(e));
    if (!onTitle && (e.target as Element).closest("button, input, textarea, select, a, [data-nodrag]")) return;
    const el = e.currentTarget;
    const colId = el.closest<HTMLElement>("[data-col-id]")?.dataset.colId;
    if (!colId) return;
    const start = { x: e.clientX, y: e.clientY };
    const touch = e.pointerType === "touch";
    let started = false;
    // Finger nach dem Anheben bewegt? Sonst ist Loslassen „Menü“ statt Ablegen (Todoist/iOS)
    let moved = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const begin = () => {
      started = true;
      const r = el.getBoundingClientRect();
      const col = columnsRef.current.find((c) => c.id === colId);
      pointer.current = { ...start };
      document.body.classList.add("tk-dragging");
      if (touch) navigator.vibrate?.(8);
      (document.activeElement as HTMLElement | null)?.blur?.();
      update({ task, fromCol: colId, width: r.width, height: r.height, offX: start.x - r.left, offY: start.y - r.top, overCol: colId, index: Math.max(0, col?.tasks.findIndex((t) => t.id === task.id) ?? 0) });
    };
    const move = (ev: PointerEvent) => {
      if (!started) {
        const dist = Math.hypot(ev.clientX - start.x, ev.clientY - start.y);
        if (touch) {
          if (dist > 8) cleanup.current();
        } else if (dist > 4) begin();
        return;
      }
      if (touch && !moved && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) > 10) moved = true;
      pointer.current = { x: ev.clientX, y: ev.clientY };
      const d = dragRef.current;
      // Board verlassen: an das gemeinsame Ziehen übergeben (federnde Reiter, Seitenleiste, andere Ansichten)
      const box = scrollRef.current?.getBoundingClientRect();
      if (d && !touch && box && (ev.clientX < box.left - 2 || ev.clientX > box.right + 2 || ev.clientY < box.top - 2 || ev.clientY > box.bottom + 2)) {
        finish(false);
        adoptDrag(selRef.current?.payload(d.task.id) ?? { kind: "task", items: [{ kind: "task", id: d.task.id, title: d.task.title }] }, { x: ev.clientX, y: ev.clientY });
        return;
      }
      if (ghostRef.current && d) ghostRef.current.style.transform = `translate(${ev.clientX - d.offX}px, ${ev.clientY - d.offY}px)`;
      target();
    };
    const up = () => {
      if (started && touch && !moved && propsRef.current.onHold) {
        finish(false);
        swallowNextClick();
        propsRef.current.onHold(task.id);
        return;
      }
      if (started) return finish(true);
      cleanup.current();
      if (onTitle && title) {
        if (touch) {
          swallowNextClick();
          propsRef.current.onOpen(task.id);
        }
        else {
          title.focus();
          title.setSelectionRange(title.value.length, title.value.length);
        }
      }
    };
    const cancel = () => (started ? finish(false) : cleanup.current());
    const blockTouch = (ev: TouchEvent) => {
      if (started) ev.preventDefault();
    };
    const blockMenu = (ev: Event) => {
      if (started) ev.preventDefault();
    };
    if (touch) timer = setTimeout(begin, LONG_PRESS_MS);
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    document.addEventListener("touchmove", blockTouch, { passive: false });
    document.addEventListener("contextmenu", blockMenu, true);
    cleanup.current = () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      document.removeEventListener("touchmove", blockTouch);
      setTimeout(() => document.removeEventListener("contextmenu", blockMenu, true), 50);
      cleanup.current = () => {};
    };
  };

  const open = (id: ID) => {
    props.onOpen(id);
  };

  // Ablegen auf das Board: auf eine Karte = anheften/anhängen, in eine Spalte = neue Aufgabe (bzw. Aufgabe zurück)
  const targetOf = (col: Column): TaskTarget | null => {
    const st = propsRef.current.s;
    const pid = col.bucket?.projectId ?? propsRef.current.projectId;
    if (!pid) return null;
    const bucketId = columnTarget(st, col, pid)?.id;
    // Vorschauspalte (Projekt ohne Buckets): die Aufgabe landet in dieser Spalte, der Bucket entsteht dabei
    const bucketIndex = col.draft !== undefined && pid === propsRef.current.projectId ? col.draft : undefined;
    return { projectId: pid, bucketId, bucketIndex, assigneeIds: col.personId ? [col.personId] : undefined, externalId: col.externalId };
  };
  const zone = useDropZone<HTMLDivElement>({
    resolve: (target, p: DragPayload): DropAction | null => {
      const colEl = target.closest<HTMLElement>("[data-col-id]");
      const col = colEl && columnsRef.current.find((c) => c.id === colEl.dataset.colId);
      if (p.kind === "task") {
        // vom gemeinsamen Ziehen zurück aufs Board: ans Ende der Spalte
        const task = p.items[0] && propsRef.current.s.tasks.find((t) => t.id === p.items[0]!.id);
        const from = task && columnsRef.current.find((c) => c.tasks.some((t) => t.id === task.id));
        if (!col || !task || !from || p.items.length > 1) return null;
        return { key: `col:${col.id}`, el: colEl, label: tr("tasks.after", { title: col.title }), effect: "move", run: () => from.id !== col.id && propsRef.current.onDrop(task, from, col, col.tasks.filter((t) => t.id !== task.id).at(-1)?.id ?? null, null) };
      }
      const card = target.closest<HTMLElement>("[data-task-id]");
      if (card) {
        const a = taskDrop(card.dataset.taskId!, p);
        if (a) return { ...a, el: card };
      }
      if (!col) return null;
      const a = taskListDrop(targetOf(col), col.title, p, `col:${col.id}`);
      return a && { ...a, el: colEl };
    },
  });
  const setScroll = (el: HTMLDivElement | null) => {
    (scrollRef as { current: HTMLDivElement | null }).current = el;
    zone(el);
  };

  return (
    <div className={`tk-board${drag ? " is-dragging" : ""}`} ref={setScroll} data-own-longpress="">
      {columns.map((col) => (
        <BoardColumn
          key={col.id}
          {...props}
          col={col}
          mobile={mobile}
          drag={drag}
          register={(el) => (el ? cols.current.set(col.id, el) : cols.current.delete(col.id))}
          onCardPointerDown={onCardPointerDown}
          onOpen={open}
        />
      ))}
      {props.grouping === "bucket" && props.projectId && <AddBucket s={s} projectId={props.projectId} />}
      {drag &&
        createPortal(
          <div
            ref={ghostRef}
            className="tk-ghost"
            style={{ width: drag.width, transform: `translate(${pointer.current.x - drag.offX}px, ${pointer.current.y - drag.offY}px)` }}
            aria-hidden
          >
            <TaskCard s={s} task={drag.task} showProject={props.showProject} selected={false} onOpen={() => {}} ghost showStatus={props.grouping === "person" || props.grouping === "kind" || props.grouping === "due"} />
          </div>,
          document.body,
        )}
    </div>
  );
}

// ---------------------------------------------------------------- Spalte

function BoardColumn(
  props: BoardProps & {
    col: Column;
    mobile: boolean;
    drag: Drag | null;
    register: (el: HTMLElement | null) => void;
    onCardPointerDown: (e: ReactPointerEvent<HTMLElement>, task: Task) => void;
  },
) {
  const { s, col, drag } = props;
  const [composing, setComposing] = useState(false);
  const [renaming, setRenaming] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const menu = useMenu();
  const collapsed = props.collapsed.has(col.id);
  const person = col.personId ? s.people.find((p) => p.id === col.personId) : undefined;
  const isOver = drag?.overCol === col.id;
  const visible = col.tasks.filter((t) => t.id !== drag?.task.id);
  // Nach Person: offene Aufgaben zählen, überfällige daneben rot (Planner „Zugewiesen an“)
  const byPerson = props.grouping === "person" && (col.personId !== undefined || !!col.externalId);
  const placeholderAt = isOver ? Math.min(drag!.index, visible.length) : -1;

  const ext = col.externalId ? s.contacts.find((c) => c.id === col.externalId) : undefined;
  const icon = ext ? <ExtAvatar contact={ext} size={20} title /> : person ? <Avatar person={person} size={20} title={false} /> : col.personId === null ? <UserX size={15} /> : col.status ? statusIconEl(col.status, 15) : col.due ? <CalendarDays size={15} /> : null;
  const tagIcon = col.status ? statusIconEl(col.status, 13, false) : null;
  // Grundart-Spalte mit verschiedenen Status: Statusmarke auf der Karte
  const mixed = props.grouping === "person" || props.grouping === "due" || (props.grouping === "kind" && new Set(col.tasks.map((t) => bucketOf(s, t)?.name)).size > 1);
  const edit = useAnchoredPopover();
  const headRef = useRef<HTMLElement>(null);
  const openEdit = (el?: HTMLElement | null) => {
    const anchor = el ?? headRef.current;
    if (anchor) edit.open(anchor);
  };
  const patch = (p: StatusPatch, label = tr("status.changed")) => col.bucket && run(label, (d) => setBucketStatus(d, col.bucket!.id, p));

  const bucketEntries = (): MenuEntry[] => {
    const b = col.bucket;
    const entries: MenuEntry[] = [{ label: tr("tasks.addTask"), icon: <Plus size={16} />, onSelect: () => setComposing(true) }];
    if (b) {
      const list = bucketsOf(s, b.projectId);
      const i = list.findIndex((x) => x.id === b.id);
      entries.unshift({ label: tr("status.edit"), icon: <SlidersHorizontal size={16} />, opens: true, onSelect: () => openEdit() });
      if (b.unconfirmed) entries.unshift({ label: tr("status.confirmKind", { kind: kindLabel(b.kind, s) }), icon: <Check size={16} />, onSelect: () => patch({ kind: b.kind }, tr("status.confirmed")) });
      entries.push(
        { label: tr("common.rename"), icon: <Pencil size={16} />, onSelect: () => setRenaming(true) },
        {
          label: tr("status.kind"),
          icon: kindIconEl(b.kind, 16),
          hint: kindLabel(b.kind, s),
          items: STATUS_KINDS.map((k: StatusKind) => ({
            label: kindLabel(k, s),
            icon: kindIconEl(k, 15),
            checked: k === b.kind ? true : undefined,
            onSelect: () => patch({ kind: k }),
          })),
        },
        "divider",
        { label: tr("tasks.moveLeft"), icon: <ArrowLeft size={16} />, disabled: i === 0, onSelect: () => mutate(tr("tasks.bucketMoved"), (d) => moveBucket(d, b.id, -1)) },
        { label: tr("tasks.moveRight"), icon: <ArrowRight size={16} />, disabled: i === list.length - 1, onSelect: () => mutate(tr("tasks.bucketMoved"), (d) => moveBucket(d, b.id, 1)) },
      );
    }
    entries.push({ label: collapsed ? tr("tasks.expand") : tr("common.collapse2"), icon: collapsed ? <ChevronsLeftRight size={16} /> : <ChevronsRightLeft size={16} />, onSelect: () => props.onCollapse(col.id, !collapsed) });
    if (b) entries.push("divider", { label: tr("tasks.deleteBucket"), icon: <Trash2 size={16} />, danger: true, onSelect: () => setDeleting(true) });
    return entries;
  };

  if (collapsed)
    return (
      <section className={`tk-col is-collapsed${isOver ? " is-over" : ""}`} data-col-id={col.id} aria-label={col.title}>
        <button type="button" className="tk-col-collapsed" ref={props.register} data-collapsed="1" onClick={() => props.onCollapse(col.id, false)} data-tip={tr("tasks.expand2", { title: col.title })}>
          {icon}
          {byPerson ? <ColumnLoad s={s} tasks={col.tasks} /> : <span className="app-count">{col.tasks.length}</span>}
          <span className={col.status ? statusTagClass(col.status, "tk-col-vertical") : "tk-col-vertical"}>{col.title}</span>
        </button>
      </section>
    );

  return (
    <section className={`tk-col${isOver ? " is-over" : ""}${col.due ? ` is-due-${col.due}` : ""}`} data-col-id={col.id} aria-label={col.title} onContextMenu={(e) => {
      if ((e.target as Element).closest(".tk-card")) return;
      menu.openAt(e, bucketEntries(), col.title);
    }}>
      <header className="tk-col-head" ref={headRef}>
        {col.status ? (
          <span className={statusTagClass(col.status, "tk-col-tag")}>
            {col.bucket ? (
              <button
                type="button"
                className="tk-col-icon"
                aria-label={tr("status.editNamed", { name: col.title })}
                data-tip={col.bucket.unconfirmed ? tr("status.guessed", { kind: kindLabel(col.bucket.kind, s) }) : `${tr("status.edit")} · ${kindLabel(col.bucket.kind, s)}`}
                aria-haspopup="dialog"
                aria-expanded={edit.isOpen}
                onClick={(e) => openEdit(e.currentTarget)}
              >
                {tagIcon}
                {col.bucket.unconfirmed && <span className="tk-col-guess" aria-hidden>?</span>}
              </button>
            ) : (
              <span className="tk-col-icon" data-tip={kindLabel(col.kind ?? "open", s)}>
                {tagIcon}
              </span>
            )}
            {col.bucket ? (
              <span className="tk-col-title" onDoubleClick={() => setRenaming(true)}>
                {renaming ? (
                  <InlineText autoFocus value={col.title} ariaLabel="Bucketname" onChange={(v) => mutate(tr("tasks.bucketRenamed"), (d) => renameBucket(d, col.bucket!.id, v))} onDone={() => setRenaming(false)} />
                ) : (
                  <span className="app-ellipsis" data-tip={tr("tasks.doubleclickToRename")}>
                    {col.title}
                  </span>
                )}
              </span>
            ) : (
              <span className="tk-col-title app-ellipsis">{col.title}</span>
            )}
          </span>
        ) : (
          <>
            <span className="tk-col-icon">{icon}</span>
            <span className="tk-col-title app-ellipsis">{col.title}</span>
            {ext && <span className="tk-ext-tag">{tr("tasks.external2")}</span>}
          </>
        )}
        {byPerson ? <span className="tk-col-count tk-col-load"><ColumnLoad s={s} tasks={col.tasks} className="tk-col-n" /></span> : <span className="tk-col-count app-num">{col.tasks.length}</span>}
        <IconBtn small label={tr("tasks.addTask")} icon={<Plus size={15} />} onClick={() => setComposing(true)} />
        <IconBtn small label={tr("tasks.columnMenu")} icon={<MoreHorizontal size={15} />} expanded={menu.isOpen} onClick={(e) => menu.openBelow(e.currentTarget, bucketEntries(), col.title)} />
      </header>
      <div className="tk-col-body" ref={props.register}>
        {/* viele Karten (Erledigt über Jahre): nur der sichtbare Ausschnitt der Spalte – schon ab 24 Karten (Karten sind
            hoch, sichtbar sind ~5 je Spalte; spart beim Start Tausende Knoten, docs/PERFORMANCE.md D3) */}
        <Windowed count={col.tasks.length} estimate={140} overscan={4} from={24} reveal={props.focusId ? col.tasks.findIndex((t) => t.id === props.focusId) : undefined} render={(i) => {
          const t = col.tasks[i]!;
          const vi = visible.indexOf(t);
          return (
            <FragmentWithPlaceholder key={t.id} show={vi === placeholderAt && vi !== -1} height={drag?.height}>
              <TaskCard
                s={s}
                task={t}
                showProject={props.showProject}
                selected={props.selectedId === t.id}
                onOpen={props.onOpen}
                onPointerDown={props.onCardPointerDown}
                hidden={drag?.task.id === t.id}
                autoFocusTitle={props.focusId === t.id}
                showStatus={mixed}
              />
            </FragmentWithPlaceholder>
          );
        }} />
        {placeholderAt === visible.length && <div className="tk-placeholder" style={{ height: drag?.height }} />}
        {!col.tasks.length && !isOver && !composing && <div className="tk-col-empty">{tr("tasks.noTasks")}</div>}
        {composing ? (
          <Composer {...props} col={col} onClose={() => setComposing(false)} />
        ) : (
          <button type="button" className="tk-col-add" onClick={() => setComposing(true)}>
            <Plus size={14} /> {tr("common.newTask")}
          </button>
        )}
      </div>
      {menu.element}
      {col.bucket &&
        edit.render(() => <StatusDetail status={col.bucket!} count={col.tasks.length} onPatch={patch} />, { label: tr("status.editNamed", { name: col.title }), className: "st-popover" })}
      {deleting && col.bucket && <DeleteBucketDialog s={s} bucketId={col.bucket.id} onClose={() => setDeleting(false)} />}
    </section>
  );
}

function FragmentWithPlaceholder({ show, height, children }: { show: boolean; height?: number; children: React.ReactNode }) {
  return (
    <>
      {show && <div className="tk-placeholder" style={{ height }} />}
      {children}
    </>
  );
}

// ---------------------------------------------------------------- Neue Aufgabe inline

const NO_PROJECTS: Project[] = [];

function Composer(props: BoardProps & { col: Column; onClose: () => void }) {
  const { s, col } = props;
  const pop = usePopover();
  const { text, setText, parsed, projectId, pickProject, drop, reset } = useQuickText(s, props.projectId ? NO_PROJECTS : props.projects, props.projectId ?? props.defaultProjectId);
  const { title, ...extra } = quickResult(parsed);
  const p = s.projects.find((x) => x.id === projectId);
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.scrollIntoView({ block: "nearest" });
  }, []);
  const chip = useRef<HTMLButtonElement>(null);
  /** Enter ohne Projekt: nach der Projektwahl anlegen */
  const pending = useRef(false);
  const create = (pid: ID) => {
    if (props.onCreate(col, title.trim(), pid, extra)) reset();
  };
  const submit = () => {
    if (!title.trim()) return;
    if (projectId) return create(projectId);
    askProject(props.projects, () => {
      pending.current = true;
      if (chip.current) pop.open(chip.current, "project", tr("common.project"), PICK_WIDTH);
    });
  };
  return (
    <div className="tk-composer" data-nodrag>
      <textarea
        ref={ref}
        className="app-bare"
        rows={2}
        placeholder={tr("tasks.enterATitle")}
        aria-label={tr("tasks.titleOfTheNewTask")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.shiftKey) {
            e.preventDefault();
            submit();
          }
          if (e.key === "Escape") {
            e.stopPropagation();
            props.onClose();
          }
        }}
        onBlur={(e) => {
          if (!text.trim() && !e.currentTarget.parentElement?.contains(e.relatedTarget as Node) && !pop.isOpen) props.onClose();
        }}
      />
      <QuickChips s={s} parsed={parsed} onDrop={drop} />
      <div className="tk-composer-foot">
        {!props.projectId && (
          <button
            ref={chip}
            type="button"
            className="tk-chip"
            onClick={(e) => {
              pending.current = false;
              pop.open(e.currentTarget, "project", tr("common.project"), PICK_WIDTH);
            }}
          >
            {p ? <ProjectIcon project={p} size={13} /> : null}
            <span className="app-ellipsis">{p?.name ?? tr("common.chooseProject")}</span>
          </button>
        )}
        <span className="tk-spacer" />
        <Btn variant="ghost" onClick={props.onClose}>
          {tr("common.cancel")}
        </Btn>
        <Btn variant="primary" disabled={!title.trim()} onClick={submit}>
          {tr("common.create")}
        </Btn>
      </div>
      {pop.render(() => (
        <ProjectPicker
          projects={props.projects}
          value={projectId}
          suggestion={contextSuggestion(getState())}
          onPick={(id) => {
            pickProject(id);
            pop.close();
            ref.current?.focus();
            if (pending.current && title.trim()) create(id);
            pending.current = false;
          }}
        />
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Buckets anlegen / löschen

function AddBucket({ s, projectId }: { s: State; projectId: ID }) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [kind, setKind] = useState<StatusKind>("open");
  const menu = useMenu();
  const create = () => {
    mutate(tr("tasks.bucketCreated"), (d) => {
      // Projekt ohne Buckets zeigt den Ablauf als Vorschau: der neue Bucket kommt hinten dazu, statt ihn zu ersetzen
      ensureBuckets(d, projectId);
      addBucket(d, projectId, { name, kind });
    });
    setName("");
    setOpen(false);
  };
  if (!open)
    return (
      <div className="tk-col tk-col-new">
        <button type="button" className="tk-col-add is-bucket" onClick={() => setOpen(true)}>
          <Plus size={14} /> {tr("tasks.addBucket")}
        </button>
      </div>
    );
  return (
    <div className="tk-col tk-col-new">
      <div className="tk-composer">
        <input
          autoFocus
          className="app-bare tk-bucket-name"
          placeholder={tr("tasks.bucketName")}
          aria-label={tr("tasks.bucketName")}
          value={name}
          onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") create();
            if (e.key === "Escape") {
              // nur dieses Feld schließen, nicht die geöffnete Aufgabe (TasksView: Esc)
              e.preventDefault();
              setOpen(false);
            }
          }}
        />
        <div className="tk-composer-foot">
          <button
            type="button"
            className="tk-chip"
            aria-haspopup="menu"
            data-tip={tr("status.kind")}
            onClick={(e) =>
              menu.openBelow(
                e.currentTarget,
                STATUS_KINDS.map((k) => ({ label: kindLabel(k, s), icon: kindIconEl(k, 15), checked: k === kind ? true : undefined, onSelect: () => setKind(k) })),
                tr("status.kind"),
              )
            }
          >
            {kindIconEl(kind, 14)}
            {kindLabel(kind, s)}
          </button>
          <span className="tk-spacer" />
          <Btn variant="ghost" onClick={() => setOpen(false)}>
            {tr("common.cancel")}
          </Btn>
          <Btn variant="primary" onClick={create}>
            {tr("common.create")}
          </Btn>
        </div>
      </div>
      {menu.element}
    </div>
  );
}

function DeleteBucketDialog({ s, bucketId, onClose }: { s: State; bucketId: ID; onClose: () => void }) {
  const bucket = s.buckets.find((b) => b.id === bucketId)!;
  const others = bucketsOf(s, bucket.projectId).filter((b) => b.id !== bucketId);
  const count = s.tasks.filter((t) => t.bucketId === bucketId && !t.deleted).length;
  return (
    <DeleteStatusDialog
      name={bucket.name}
      count={count}
      targets={others.map((b) => ({ key: b.id, def: b }))}
      initial={others.find((b) => b.kind === bucket.kind)?.id ?? others.find((b) => b.isDefault)?.id}
      onClose={onClose}
      onConfirm={(target) => {
        const r = run(tr("tasks.bucketDeleted"), (d) => deleteBucket(d, bucketId, target));
        if (r?.ok) toast(tr("tasks.bucketDeleted2", { name: bucket.name }), { label: tr("common.undo"), run: undoThis() });
        return !!r?.ok;
      }}
    />
  );
}

