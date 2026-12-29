// Notion-Tabelle: gruppiert wie das Board, jede Zelle direkt bearbeitbar, Spalten sortierbar.

import { SyncMark } from "../../shell/SyncMark";
import { useRef, useState } from "react";
import { ArrowDown, ArrowUp, CalendarDays, ChevronDown, ChevronRight, Circle, Clock3, FolderKanban, MoreHorizontal, Palette, Plus, Type, UserPlus, UserX, Users } from "../../ui/icons";
import type { ID, Project, State, Task } from "../../domain/types";
import { bucketOf, bucketsOf, isCompleted, project, remindsOf, waitExpired } from "../../domain/selectors";
import { kindLabel } from "../../domain/status";
import { renameTask, setColor, setDue } from "../../domain/tasks";
import { getState, mutate } from "../../store/store";
import { contextSuggestion } from "../../ui/projectPick";
import { Avatar, Checkbox, IconBtn, InlineText, ProjectIcon, TASK_COLORS, Tag, tagClass } from "../../ui/primitives";
import { useMenu } from "../../ui/menu";
import { StatusTag, statusIconEl, statusTagClass } from "../../ui/statusIcons";
import { ColorPicker, DatePicker, PICK_WIDTH, ProjectPicker, dueState, fmtDue, usePopover } from "./pickers";
import { QuickChips, askProject, quickResult, useQuickText, type QuickExtra } from "./quickText";
import { TimePlay, titleConflict, liveTaskMenu, moveToBucket, toggleDone } from "./actions";
import { AssigneePicker, AssigneeStack, ExtAvatar, assigneeTip, assigneesOf } from "./externals";
import { ColumnLoad } from "./workload";
import { contactLabel, isPrivateOrg } from "../../domain/tasks-external";
import { columnTarget, sortTasks, type Column, type SortKey } from "./model";
import { startDrag, useDropZone } from "../../ui/dnd";
import { taskDrop, taskListDrop } from "../dnd/targets";
import { t as tr } from "../../i18n";
import { useNoticeRefs } from "../../shell/noticeBadge";
import { NoticeDot } from "../../shell/NoticeFlag";
import { flaggedIds } from "../../domain/notice-flags";
import { Windowed } from "../../ui/windowed";
import { DoneCheck } from "./DoneCheck";
import { mergeRefs, useRememberedScroll } from "../../ui/remember";
import { useListJump } from "../../ui/scrollJump";
import { useTaskSelection } from "./selection";
import { useViewPref } from "../../ui/ansicht";

interface Props {
  s: State;
  columns: Column[];
  showProject: boolean;
  selectedId: ID | null;
  collapsed: Set<string>;
  onCollapse: (colId: string, collapsed: boolean) => void;
  onOpen: (id: ID) => void;
  onCreate: (col: Column, title: string, projectId: ID, extra?: QuickExtra) => ID | undefined;
  projects: Project[];
  projectId: ID | null;
  defaultProjectId: ID | undefined;
  /** Nach Fälligkeit gruppiert: Zeile in eine andere Gruppe gezogen (setzt das Datum) */
  onMoveTo?: (task: Task, to: Column) => void;
}

export function TaskTable(props: Props) {
  // Scrollstelle je Projekt/Bereich bleibt gemerkt (Rückmeldung 20.11.)
  const tableScroll = useRememberedScroll(`tasks:table:${props.projectId ?? "all"}`);
  const toTop = useListJump();
  const { s, columns, showProject } = props;
  // Sortierung bleibt gemerkt (Planner-Tabelle, Explorer)
  const [sort, setSortPref] = useViewPref<{ key: SortKey; dir: 1 | -1 }>("tasks:tablesort", { key: "manual", dir: 1 });
  const setSort = (f: (x: typeof sort) => typeof sort) => setSortPref(f(sort));
  const menu = useMenu();
  const pop = usePopover<{ kind: "people" | "due" | "color"; id: ID }>();

  const head = (key: SortKey, label: string, icon: React.ReactNode, className?: string) => (
    <th className={className} aria-sort={sort.key === key ? (sort.dir === 1 ? "ascending" : "descending") : undefined}>
      <button
        type="button"
        className="tk-th"
        onClick={() => setSort((cur) => (cur.key !== key ? { key, dir: 1 } : cur.dir === 1 ? { key, dir: -1 } : { key: "manual", dir: 1 }))}
      >
        {icon}
        {label}
        {sort.key === key && (sort.dir === 1 ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}
      </button>
    </th>
  );

  const sel = useTaskSelection();
  // ! an der Zeile, zu der eine offene Benachrichtigung führt (#262); bleibt bis zum Haken (#278)
  const noticeTasks = flaggedIds(useNoticeRefs(), "task");
  const row = (t: Task) => {
    const done = isCompleted(s, t);
    const bucket = bucketOf(s, t);
    const { people, externals } = assigneesOf(s, t);
    const expired = waitExpired(s, t);
    const due = dueState(t.due, !remindsOf(s, t) && !expired);
    const p = project(s, t.projectId);
    const color = TASK_COLORS.find((c) => c.color === t.color)!;
    return (
      <tr
        key={t.id}
        data-task-id={t.id}
        data-clip-kind="task"
        data-clip-id={t.id}
        tabIndex={-1}
        className={`${props.selectedId === t.id || sel?.has(t.id) ? "is-selected" : ""}${done ? " is-done" : ""}`}
        aria-selected={sel?.has(t.id) || undefined}
        onClick={(e) => {
          if (sel?.click(e, t.id)) return;
          props.onOpen(t.id);
        }}
        onPointerDown={(e) => startDrag(e, () => sel?.payload(t.id) ?? { kind: "task", items: [{ kind: "task", id: t.id, title: t.title }] })}
        onContextMenu={(e) => {
          sel?.only(t.id);
          menu.openAt(e, sel?.menuFor(t.id) ?? liveTaskMenu(t.id, { onOpen: () => props.onOpen(t.id) }), t.title);
        }}
      >
        <td className="tk-td-title">
          <span className="tk-td-title-in">
            <DoneCheck s={s} task={t} />
            <InlineText renameOnly value={t.title} ariaLabel={tr("common.title")} onConflict={(v) => titleConflict(t.id, v)} onChange={(v) => mutate(tr("tasks.taskRenamed"), (d) => renameTask(d, t.id, v))} />
            {noticeTasks.has(t.id) && <NoticeDot kind="task" id={t.id} className="tk-td-notice" />}
            <SyncMark collection="tasks" id={t.id} state={s} />
            <span className="tk-row-actions">
              <IconBtn small label={tr("tasks.taskMenu")} icon={<MoreHorizontal size={14} />} onClick={(e) => (e.stopPropagation(), sel?.only(t.id), menu.openBelow(e.currentTarget, sel?.menuFor(t.id) ?? liveTaskMenu(t.id), t.title))} />
            </span>
          </span>
        </td>
        <td>
          <button
            type="button"
            className="tk-cell"
            onClick={(e) => {
              e.stopPropagation();
              menu.openBelow(
                e.currentTarget,
                bucketsOf(s, t.projectId).map((b) => ({
                  label: b.name,
                  icon: statusIconEl(b, 15),
                  checked: b.id === t.bucketId ? true : undefined,
                  onSelect: () => moveToBucket(t, b),
                })),
                tr("common.status"),
              );
            }}
          >
            {bucket ? <StatusTag status={bucket} size={13} /> : <span className={tagClass()}>{kindLabel("open", s)}</span>}
          </button>
        </td>
        <td>
          <button
            type="button"
            className="tk-cell"
            aria-label={tr("tasks.assignedTo")}
            data-tip={people.length + externals.length > 1 ? assigneeTip(people, externals) : undefined}
            onClick={(e) => {
              e.stopPropagation();
              pop.open(e.currentTarget, { kind: "people", id: t.id }, tr("tasks.assignedTo"), 280);
            }}
          >
            {people.length + externals.length ? (
              <>
                <AssigneeStack people={people} externals={externals} size={22} />
                {people.length === 1 && !externals.length && <span className="app-ellipsis">{people[0]!.name}</span>}
                {externals.length === 1 && !people.length && <span className="app-ellipsis">{externals[0]!.name}</span>}
              </>
            ) : (
              <span className="app-muted tk-cell-empty">
                <UserPlus size={14} />
              </span>
            )}
          </button>
        </td>
        <td>
          <button
            type="button"
            className={`tk-cell tk-due is-${due}`}
            onClick={(e) => {
              e.stopPropagation();
              pop.open(e.currentTarget, { kind: "due", id: t.id }, tr("common.dueDate"));
            }}
          >
            {t.due ? (expired ? `${fmtDue(t.due)} · ${tr("tasks.waitExpired")}` : fmtDue(t.due)) : <span className="app-muted tk-cell-empty"><CalendarDays size={14} /></span>}
          </button>
        </td>
        <td>
          <button
            type="button"
            className="tk-cell"
            onClick={(e) => {
              e.stopPropagation();
              pop.open(e.currentTarget, { kind: "color", id: t.id }, tr("common.color"), 200);
            }}
          >
            {t.color === "default" ? (
              <span className="app-muted tk-cell-empty">
                <Palette size={14} />
              </span>
            ) : (
              <Tag color={t.color}>{color.label}</Tag>
            )}
          </button>
        </td>
        <td className="tk-td-time" onClick={(e) => e.stopPropagation()}>
          <TimePlay s={s} task={t} />
        </td>
        {showProject && (
          <td className="tk-td-project">
            <span className="tk-cell is-static">
              {p && <ProjectIcon project={p} size={14} />}
              <span className="app-ellipsis">{p?.name}</span>
            </span>
          </td>
        )}
      </tr>
    );
  };

  const span = showProject ? 7 : 6;
  // Ablegen: auf eine Zeile = anheften/anhängen, in eine Gruppe = neue Aufgabe
  const zone = useDropZone<HTMLDivElement>({
    resolve: (target, p) => {
      const row = target.closest<HTMLElement>("tr[data-task-id]");
      if (row) {
        const a = taskDrop(row.dataset.taskId!, p);
        if (a) return { ...a, el: row };
      }
      const group = target.closest<HTMLElement>("tbody[data-col-id]");
      const col = group && props.columns.find((c) => c.id === group.dataset.colId);
      if (!col || !group) return null;
      if (p.kind === "task") {
        const task = p.items.length === 1 ? props.s.tasks.find((t) => t.id === p.items[0]!.id) : undefined;
        const move = props.onMoveTo;
        if (!task || !move || (!col.due && col.kind !== "done") || col.tasks.some((t) => t.id === task.id)) return null;
        return { key: `group:${col.id}`, el: group, label: tr("tasks.movedTo", { title: col.title }), effect: "move", run: () => move(task, col) };
      }
      const pid = col.bucket?.projectId ?? props.projectId;
      const bucketIndex = col.draft !== undefined && pid === props.projectId ? col.draft : undefined;
      const t = pid ? { projectId: pid, bucketId: columnTarget(props.s, col, pid)?.id, bucketIndex, assigneeIds: col.personId ? [col.personId] : undefined, externalId: col.externalId } : null;
      const a = taskListDrop(t, col.title, p, `group:${col.id}`);
      return a && { ...a, el: group };
    },
  });
  return (
    <div className="tk-table-wrap" ref={mergeRefs(zone, tableScroll, toTop.ref)}>
      <table className="app-table tk-table">
        <thead>
          <tr>
            {head("title", tr("common.title"), <Type size={14} />, "tk-th-title")}
            {head("status", tr("common.status"), <Circle size={14} />)}
            <th>
              <span className="tk-th is-static">
                <Users size={14} />
                {tr("tasks.assignedTo")}
              </span>
            </th>
            {head("due", tr("tasks.due2"), <CalendarDays size={14} />)}
            <th>
              <span className="tk-th is-static">
                <Palette size={14} />
                {tr("common.color")}
              </span>
            </th>
            {head("time", tr("common.time"), <Clock3 size={14} />)}
            {showProject && head("project", tr("common.project"), <FolderKanban size={14} />)}
          </tr>
        </thead>
        {columns.map((col) => {
          const collapsed = props.collapsed.has(col.id);
          const person = col.personId ? s.people.find((p) => p.id === col.personId) : undefined;
          const ext = col.externalId ? s.contacts.find((c) => c.id === col.externalId) : undefined;
          return (
            <tbody key={col.id} data-col-id={col.id}>
              <tr className="tk-group-row">
                <td colSpan={span}>
                  <button type="button" className="tk-group" onClick={() => props.onCollapse(col.id, !collapsed)} aria-expanded={!collapsed}>
                    {collapsed ? <ChevronRight size={14} /> : <ChevronDown size={14} />}
                    {col.status ? (
                      <span className={statusTagClass(col.status)}>
                        {statusIconEl(col.status, 13, false)}
                        {col.title}
                      </span>
                    ) : col.due ? (
                      <span className={`tk-due-group is-${col.due}`}>
                        <CalendarDays size={14} />
                        {col.title}
                      </span>
                    ) : (
                      <>
                        {ext ? <ExtAvatar contact={ext} size={20} /> : person ? <Avatar person={person} size={20} title={false} /> : <UserX size={15} />}
                        <span>{person?.name ?? col.title}</span>
                        {ext && <span className="app-muted tk-ext-org" data-tip={contactLabel(ext)}>{tr("tasks.external2")}{!isPrivateOrg(ext.organization) ? ` · ${ext.organization}` : ""}</span>}
                      </>
                    )}
                    {col.bucket && kindLabel(col.bucket.kind, s) !== col.title && <span className="app-muted">{kindLabel(col.bucket.kind, s)}</span>}
                    {col.personId !== undefined || col.externalId ? <ColumnLoad s={s} tasks={col.tasks} /> : <span className="app-count">{col.tasks.length}</span>}
                  </button>
                </td>
              </tr>
              {!collapsed && <SortedRows list={sortTasks(s, col.tasks, sort.key, sort.dir)} row={row} span={span} />}
              {!collapsed && <NewRow {...props} col={col} span={span} />}
            </tbody>
          );
        })}
      </table>
      {toTop.button}
      {menu.element}
      {pop.render(({ kind, id }) => {
        const t = s.tasks.find((x) => x.id === id);
        if (!t) return null;
        if (kind === "people") return <AssigneePicker taskId={id} />;
        if (kind === "due")
          return (
            <DatePicker
              value={t.due}
              onPick={(v) => {
                mutate(tr("tasks.dueDateChanged"), (d) => setDue(d, id, v));
                pop.close();
              }}
            />
          );
        return (
          <ColorPicker
            value={t.color}
            onPick={(c) => {
              mutate(tr("common.colorChanged"), (d) => setColor(d, id, c));
              pop.close();
            }}
          />
        );
      })}
    </div>
  );
}

/** Zeilen einer Gruppe; Tausende (Erledigt über Jahre) nur im sichtbaren Ausschnitt */
function SortedRows({ list, row, span }: { list: Task[]; row: (t: Task) => React.ReactNode; span: number }) {
  // viele Gruppen nebeneinander (Unternehmen): auch mittelgroße Gruppen fenstern
  return <Windowed count={list.length} estimate={36} tableColumns={span} from={40} render={(i) => row(list[i]!)} />;
}

const NO_PROJECTS: Project[] = [];

function NewRow(props: Props & { col: Column; span: number }) {
  const [active, setActive] = useState(false);
  const { text, setText, parsed, projectId, pickProject, drop, reset } = useQuickText(props.s, props.projectId ? NO_PROJECTS : props.projects, props.projectId ?? props.defaultProjectId);
  const { title, ...extra } = quickResult(parsed);
  const pop = usePopover();
  const p = props.s.projects.find((x) => x.id === projectId);
  const chip = useRef<HTMLButtonElement>(null);
  /** Enter ohne Projekt: nach der Projektwahl anlegen */
  const pending = useRef(false);
  const create = (pid: ID) => {
    if (props.onCreate(props.col, title.trim(), pid, extra)) reset();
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
    <tr className="tk-new-row">
      <td colSpan={props.span}>
        {active ? (
          <span className="tk-new-in">
            <Plus size={14} className="app-muted" />
            <input
              autoFocus
              className="app-bare"
              placeholder={tr("tasks.enterATitleEnterTo")}
              aria-label={tr("tasks.titleOfTheNewTask")}
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") submit();
                if (e.key === "Escape") {
                  e.stopPropagation();
                  setActive(false);
                }
              }}
              onBlur={() => !text.trim() && !pop.isOpen && setActive(false)}
            />
            {!props.projectId && (
              <button
                ref={chip}
                type="button"
                className="tk-chip"
                onMouseDown={(e) => e.preventDefault()}
                onClick={(e) => {
                  pending.current = false;
                  pop.open(e.currentTarget, "project", tr("common.project"), PICK_WIDTH);
                }}
              >
                {p && <ProjectIcon project={p} size={13} />}
                <span className="app-ellipsis">{p?.name ?? tr("common.chooseProject")}</span>
              </button>
            )}
            <QuickChips s={props.s} parsed={parsed} onDrop={drop} />
          </span>
        ) : (
          <button type="button" className="tk-new-btn" onClick={() => setActive(true)}>
            <Plus size={14} /> {tr("common.new")}
          </button>
        )}
        {pop.render(() => (
          <ProjectPicker
            projects={props.projects}
            value={projectId}
            suggestion={contextSuggestion(getState())}
            onPick={(id) => {
              pickProject(id);
              pop.close();
              if (pending.current && title.trim()) create(id);
              pending.current = false;
            }}
          />
        ))}
      </td>
    </tr>
  );
}
