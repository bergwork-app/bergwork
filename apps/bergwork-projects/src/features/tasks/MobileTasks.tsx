// Aufgaben am Handy (Handy-Etappe 2, Rückmeldung 21.11.): Liste als Startansicht (Microsoft To Do/Planner mobil),
// „Meine Aufgaben“ nach Fälligkeit gruppiert, Board mit Spaltenreitern, Schnelleingabe unten mit Erkanntem als Chip
// „aus Text ×“ – angelegt wird erst beim Senden. Langes Drücken auf eine Zeile öffnet das Aktionsblatt (TaskSheet).

import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { ArrowUp, CalendarDays, Check, ChevronDown, ChevronRight, ListChecks, Plus, X } from "../../ui/icons";
import type { ID, Project, State, Task } from "../../domain/types";
import { bucketOf, bucketsOf, isCompleted, project, remindsOf, waitExpired } from "../../domain/selectors";
import { addTask, checklistProgress } from "../../domain/tasks";
import { defaultBucketOf } from "../../domain/tasks";
import { addDays, dayKey, startOfDay, startOfWeek } from "../../domain/dates";
import { parseQuickTask } from "../../domain/quick-task";
import { getState, mutate, undoThis } from "../../store/store";
import { toast } from "../../store/ui";
import { openProjectPick } from "../../store/projectPick";
import { Avatar, ProjectIcon, colorVar } from "../../ui/primitives";
import { StatusTag, statusIconEl } from "../../ui/statusIcons";
import { useMenu, type MenuEntry } from "../../ui/menu";
import { mailAnnounce } from "../../ui/mailMark";
import { useAccountPref } from "../../ui/useAccountPref";
import { useLongPress } from "@bergwork/schliff/touch/longPress";
import { useBackLayer } from "@bergwork/schliff/touch/backStack";
import { useListJump } from "../../ui/scrollJump";
import { AssigneeStack, assigneesOf } from "./externals";
import { dueState, fmtDue } from "./pickers";
import { DoneCheck } from "./DoneCheck";
import type { Column } from "./model";
import { t } from "../../i18n";
import "../../i18n/mobil";

/** Der Klick nach dem Loslassen gehört zum langen Drücken, nicht zu dem, was jetzt darunter liegt */
function swallowNextClick() {
  const stop = (ev: Event) => {
    ev.stopPropagation();
    ev.preventDefault();
  };
  document.addEventListener("click", stop, { capture: true, once: true });
  setTimeout(() => document.removeEventListener("click", stop, true), 500);
}

// ---------------------------------------------------------------- Gruppen

export interface Group {
  id: string;
  title: string;
  status?: Column["status"];
  tone?: "overdue" | "today";
  tasks: Task[];
}

/** „Nach Fälligkeit“ (To Do „Mein Tag“): Überfällig · Heute · Morgen · Diese Woche · Später · Ohne Datum · Erledigt */
export function dueGroups(s: State, tasks: Task[], now = new Date()): Group[] {
  const today = dayKey(startOfDay(now));
  const tomorrow = dayKey(addDays(startOfDay(now), 1));
  const weekEnd = dayKey(addDays(startOfWeek(now), 6));
  const g: Record<string, Group> = {
    overdue: { id: "due:overdue", title: t("mobil.dueOverdue"), tone: "overdue", tasks: [] },
    today: { id: "due:today", title: t("mobil.dueToday"), tone: "today", tasks: [] },
    tomorrow: { id: "due:tomorrow", title: t("mobil.dueTomorrow"), tasks: [] },
    week: { id: "due:week", title: t("mobil.dueWeek"), tasks: [] },
    later: { id: "due:later", title: t("mobil.dueLater"), tasks: [] },
    none: { id: "due:none", title: t("mobil.dueNone"), tasks: [] },
    done: { id: "due:done", title: t("common.done2"), tasks: [] },
  };
  for (const task of tasks) {
    const d = task.due;
    const key = isCompleted(s, task) ? "done" : !d ? "none" : d < today ? "overdue" : d === today ? "today" : d === tomorrow ? "tomorrow" : d <= weekEnd ? "week" : "later";
    g[key]!.tasks.push(task);
  }
  for (const x of Object.values(g)) x.tasks.sort((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999") || a.order - b.order);
  return Object.values(g).filter((x) => x.tasks.length);
}

// ---------------------------------------------------------------- Liste

export function MobileList(props: {
  s: State;
  groups: Group[];
  showProject: boolean;
  /** Status als Marke zeigen (wenn nicht nach Status gruppiert) */
  showStatus: boolean;
  collapsed: Set<string>;
  onCollapse: (id: string, collapsed: boolean) => void;
  onOpen: (id: ID) => void;
  onHold: (id: ID) => void;
}) {
  const { s } = props;
  // Gehalten: Zeile hebt sich ab; das Blatt öffnet erst beim Loslassen (sonst träfe der Tipp des Loslassens das Blatt)
  const pending = useRef<{ id: ID; el: HTMLElement } | null>(null);
  const toTop = useListJump();
  const hold = useLongPress((el) => {
    const id = el.dataset.taskId;
    if (!id) return;
    pending.current = { id, el };
    el.setAttribute("data-longpress", "");
  });
  const release = (open: boolean) => {
    const p = pending.current;
    pending.current = null;
    if (!p) return;
    p.el.removeAttribute("data-longpress");
    if (!open) return;
    // der Klick des Loslassens darf das Blatt nicht gleich wieder schließen (Tipp neben das Blatt)
    swallowNextClick();
    props.onHold(p.id);
  };
  return (
    <div className="tk-mlist" role="list" ref={toTop.ref}>
      {props.groups.map((g) => {
        const closed = props.collapsed.has(g.id);
        return (
          <section key={g.id} className="tk-mgroup" aria-label={g.title}>
            <button type="button" className="tk-mgroup-head" aria-expanded={!closed} onClick={() => props.onCollapse(g.id, !closed)}>
              {closed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
              {g.status ? <StatusTag status={{ ...g.status, name: g.title }} /> : <span className={`tk-mgroup-title${g.tone ? ` is-${g.tone}` : ""}`}>{g.title}</span>}
              <span className="app-count">{g.tasks.length}</span>
            </button>
            {!closed &&
              g.tasks.map((task) => {
                const p = props.showProject ? project(s, task.projectId) : undefined;
                const b = bucketOf(s, task);
                const { people, externals } = assigneesOf(s, task);
                const cl = checklistProgress(task);
                const due = dueState(task.due, !remindsOf(s, task) && !waitExpired(s, task));
                return (
                  <div
                    key={task.id}
                    role="listitem"
                    tabIndex={0}
                    data-task-id={task.id}
                    data-clip-kind="task"
                    data-clip-id={task.id}
                    className={`tk-mrow${isCompleted(s, task) ? " is-done" : ""}${task.color !== "default" ? " has-color" : ""}`}
                    style={task.color !== "default" ? ({ "--tk-color": colorVar(task.color) } as CSSProperties) : undefined}
                    {...hold}
                    onPointerUp={(e) => (hold.onPointerUp(e), release(true))}
                    onPointerCancel={() => (hold.onPointerCancel(), release(false))}
                    onClick={() => props.onOpen(task.id)}
                  >
                    <span className="tk-mrow-check">
                      <DoneCheck s={s} task={task} />
                    </span>
                    <span className="tk-mrow-main">
                      <span className="tk-mrow-line">
                        <span className="tk-mrow-title app-ellipsis">{task.title}</span>
                        {people.length + externals.length > 0 && <AssigneeStack people={people} externals={externals} size={24} max={2} />}
                      </span>
                      <span className="tk-mrow-meta">
                        {props.showStatus && b && <StatusTag status={b} />}
                        {p && (
                          <span className="tk-mrow-project">
                            <ProjectIcon project={p} size={13} />
                            <span className="app-ellipsis">{p.name}</span>
                          </span>
                        )}
                        {task.due && (
                          <span className={`tk-mrow-due is-${due}`}>
                            <CalendarDays size={13} />
                            {fmtDue(task.due)}
                          </span>
                        )}
                        {cl.total > 0 && (
                          <span className="tk-mrow-cl app-num">
                            <ListChecks size={13} />
                            {cl.done}/{cl.total}
                          </span>
                        )}
                      </span>
                    </span>
                  </div>
                );
              })}
          </section>
        );
      })}
      {toTop.button}
    </div>
  );
}

// ---------------------------------------------------------------- Board: Spaltenreiter

/** Reiter über dem Board (Planner mobil): welche Spalten es gibt, wo man ist; Tipp springt hin */
export function BoardTabs(props: { columns: Column[] }) {
  const [active, setActive] = useState(0);
  const bar = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const board = document.querySelector<HTMLElement>(".tk-board");
    if (!board) return;
    const onScroll = () => {
      const cols = [...board.querySelectorAll<HTMLElement>("[data-col-id]")];
      const x = board.scrollLeft + board.clientWidth / 3;
      let i = 0;
      cols.forEach((c, n) => c.offsetLeft <= x && (i = n));
      setActive(i);
    };
    onScroll();
    board.addEventListener("scroll", onScroll, { passive: true });
    return () => board.removeEventListener("scroll", onScroll);
  }, [props.columns.length]);
  useEffect(() => {
    bar.current?.querySelector<HTMLElement>("[aria-selected='true']")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [active]);
  const jump = (id: string) => {
    const board = document.querySelector<HTMLElement>(".tk-board");
    const col = board?.querySelector<HTMLElement>(`[data-col-id="${CSS.escape(id)}"]`);
    if (board && col) board.scrollTo({ left: col.offsetLeft - 12, behavior: "smooth" });
  };
  return (
    <div className="tk-btabs" role="tablist" aria-label={t("mobil.columns")} ref={bar}>
      {props.columns.map((c, i) => (
        <button key={c.id} type="button" role="tab" aria-selected={i === active} className={`tk-btab${i === active ? " is-on" : ""}`} onClick={() => jump(c.id)}>
          {c.status && statusIconEl(c.status, 14)}
          <span className="app-ellipsis">{c.title}</span>
          <span className="tk-btab-n app-num">{c.tasks.length}</span>
        </button>
      ))}
    </div>
  );
}

// ---------------------------------------------------------------- Schnelleingabe

export function QuickAdd(props: { s: State; scope: "personal" | "company"; projectId: ID | null; projects: Project[]; fallbackProject?: ID; bucketId?: ID }) {
  const { s } = props;
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const [ignored, setIgnored] = useState<Set<string>>(new Set());
  const [lastProject, setLastProject] = useAccountPref<ID | null>("tasks:quick:project", null);
  const [pick, setPick] = useState<{ projectId?: ID; bucketId?: ID; due?: string | null; person?: ID | null }>({});
  const input = useRef<HTMLTextAreaElement>(null);
  const menu = useMenu();
  // Schließen verwirft (nichts angelegt, nichts gemerkt außer Projekt/Status)
  const close = () => {
    setOpen(false);
    reset();
  };
  useBackLayer(open, close);
  useEffect(() => {
    if (open) requestAnimationFrame(() => input.current?.focus());
  }, [open]);

  const parsed = useMemo(() => parseQuickTask(text, s.people, ignored, new Date(), props.projectId ? [] : props.projects), [text, s.people, ignored, props.projectId, props.projects]);
  const fromText = !props.projectId && !pick.projectId && parsed.project ? parsed.project : undefined;
  const remembered = !props.projectId && !pick.projectId && !fromText && !!lastProject && props.projects.some((p) => p.id === lastProject);
  const projectId = props.projectId ?? pick.projectId ?? fromText?.id ?? (remembered ? lastProject! : props.fallbackProject);
  const proj = projectId ? project(s, projectId) : undefined;
  const buckets = projectId ? bucketsOf(s, projectId) : [];
  const bucket = buckets.find((b) => b.id === pick.bucketId) ?? (props.bucketId ? buckets.find((b) => b.id === props.bucketId) : undefined) ?? (projectId ? defaultBucketOf(s, projectId) : undefined);
  const due = pick.due !== undefined ? pick.due ?? undefined : parsed.due?.key;
  const personId = pick.person !== undefined ? pick.person ?? undefined : parsed.person?.id;
  const person = personId ? s.people.find((p) => p.id === personId) : undefined;
  const title = parsed.title;

  const reset = () => {
    setText("");
    setIgnored(new Set());
    setPick((p) => ({ projectId: p.projectId, bucketId: p.bucketId }));
  };
  const create = () => {
    if (!title.trim() || !projectId) return;
    const assignees = person ? [person.id] : props.scope === "personal" && !props.projectId ? [s.me] : [];
    let id: ID | undefined;
    mutate(t("common.taskCreated"), (d) => {
      id = addTask(d, { projectId, bucketId: bucket?.id, title, assigneeIds: assignees, due });
    });
    if (!id) return;
    if (!props.projectId) setLastProject(projectId);
    toast(t("mobil.taskCreated", { title }), { label: t("common.undo"), run: undoThis() });
    reset();
    requestAnimationFrame(() => input.current?.focus());
  };

  const dueEntries = (): MenuEntry[] => {
    const today = startOfDay(new Date());
    const opt = (label: string, key: string | null): MenuEntry => ({ label, checked: (due ?? null) === key ? true : undefined, onSelect: () => setPick((p) => ({ ...p, due: key })) });
    return [opt(t("common.today"), dayKey(today)), opt(t("common.tomorrow"), dayKey(addDays(today, 1))), opt(t("tasks.inAWeek"), dayKey(addDays(today, 7))), "divider", opt(t("tasks.noDate"), null)];
  };
  const personEntries = (): MenuEntry[] => [
    // Planner mailt der gewählten Person beim Anlegen: Mail-Zeichen am Eintrag (#362)
    ...s.people.map((p): MenuEntry => ({ label: p.id === s.me ? t("common.me", { name: p.name }) : p.name, icon: <Avatar person={p} size={20} title={false} />, checked: p.id === personId ? true : undefined, ...(p.id !== s.me ? mailAnnounce(t("tasks.assignMailTip", { name: p.name })) : {}), onSelect: () => setPick((x) => ({ ...x, person: p.id })) })),
    "divider",
    { label: t("tasks.unassigned"), checked: !personId ? true : undefined, onSelect: () => setPick((x) => ({ ...x, person: null })) },
  ];
  const chipX = (label: string, token: string) => (
    <button
      type="button"
      className="tk-qchip-x"
      aria-label={t("mobil.dropRecognized", { label })}
      onClick={(e) => {
        e.stopPropagation();
        setIgnored((cur) => new Set(cur).add(token.toLowerCase()));
      }}
    >
      <X size={14} />
    </button>
  );

  if (!open)
    return (
      <button type="button" className="tk-qbar" onClick={() => setOpen(true)}>
        <span className="tk-qbar-plus">
          <Plus size={18} />
        </span>
        {t("mobil.addTask")}
      </button>
    );

  return (
    <div className="tk-qscrim" onClick={(e) => e.target === e.currentTarget && close()}>
      <div className="tk-qsheet" role="dialog" aria-label={t("mobil.addTask")}>
        <textarea
          ref={input}
          className="tk-qinput"
          rows={1}
          value={text}
          placeholder={t("mobil.taskTitle")}
          aria-label={t("mobil.taskTitle")}
          enterKeyHint="send"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              create();
            } else if (e.key === "Escape") close();
          }}
        />
        <div className="tk-qchips">
          {proj && (
            <span className={`tk-qchip${fromText ? " is-text" : ""}`}>
              <button
                type="button"
                className="tk-qchip-main"
                disabled={!!props.projectId}
                // gemeinsame Projektwahl: am Handy der Zielwähler (Tippsuche, „Zuletzt“) statt eines Menüs mit allen Projekten
                onClick={() => openProjectPick({ title: t("common.project"), projects: props.projects.map((p) => p.id), current: projectId, onPick: (id) => setPick((x) => ({ ...x, projectId: id, bucketId: undefined })) })}
              >
                <ProjectIcon project={proj} size={14} />
                <span className="app-ellipsis">{proj.name}</span>
                {remembered && <span className="tk-qchip-src">{t("mobil.recent")}</span>}
                {fromText && <span className="tk-qchip-src">{t("mobil.fromText")}</span>}
                {!props.projectId && !fromText && <ChevronDown size={14} />}
              </button>
              {fromText && chipX(fromText.token, fromText.token)}
            </span>
          )}
          {bucket && (
            <button type="button" className="tk-qchip" onClick={(e) => menu.openBelow(e.currentTarget, buckets.map((b) => ({ label: b.name, icon: statusIconEl(b, 15), checked: b.id === bucket.id ? true : undefined, onSelect: () => setPick((x) => ({ ...x, bucketId: b.id })) })), t("common.status"))}>
              {statusIconEl(bucket, 14)}
              <span className="app-ellipsis">{bucket.name}</span>
            </button>
          )}
        </div>
        <div className="tk-qchips">
          <span className={`tk-qchip${due ? " is-set" : ""}${due && parsed.due && pick.due === undefined ? " is-text" : ""}`}>
            <button type="button" className="tk-qchip-main" onClick={(e) => menu.openBelow(e.currentTarget, dueEntries(), t("common.dueDate"))}>
              <CalendarDays size={14} />
              {due ? fmtDue(due) : t("mobil.due")}
              {due && parsed.due && pick.due === undefined && <span className="tk-qchip-src">{t("mobil.fromText")}</span>}
            </button>
            {due && parsed.due && pick.due === undefined && chipX(parsed.due.token, parsed.due.token)}
          </span>
          <span className={`tk-qchip${person ? " is-set" : ""}${person && parsed.person && pick.person === undefined ? " is-text" : ""}`}>
            <button type="button" className="tk-qchip-main" onClick={(e) => menu.openBelow(e.currentTarget, personEntries(), t("common.assign2"))}>
              {person ? <Avatar person={person} size={18} title={false} /> : <Check size={14} />}
              {person ? person.name.split(" ")[0] : t("mobil.assign")}
              {person && parsed.person && pick.person === undefined && <span className="tk-qchip-src">{t("mobil.fromText")}</span>}
            </button>
            {person && parsed.person && pick.person === undefined && chipX(parsed.person.token, parsed.person.token)}
          </span>
          <button type="button" className="tk-qsend" aria-label={t("mobil.createTask")} disabled={!title.trim() || !projectId} onClick={create}>
            <ArrowUp size={20} strokeWidth={2.2} />
          </button>
        </div>
      </div>
      {menu.element}
    </div>
  );
}
