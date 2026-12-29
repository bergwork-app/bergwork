// Große Aufgabenkarte: alles direkt bedienbar (Erledigt, Titel, Zuständige, Fälligkeit, Farbe, Zeit, Menü).

import { EintragHinweis } from "../../ui/Hinweis";
import { memo, type PointerEvent as ReactPointerEvent } from "react";
import { CalendarDays, ListChecks, MoreHorizontal, UserPlus } from "../../ui/icons";
import type { State, Task } from "../../domain/types";
import { bucketOf, isCompleted, project, remindsOf, waitExpired } from "../../domain/selectors";
import { checklistProgress, renameTask, setColor, setDue } from "../../domain/tasks";
import { mutate } from "../../store/store";
import { Checkbox, ColorDot, IconBtn, InlineText, ProjectIcon, TASK_COLORS, colorSoft, colorVar } from "../../ui/primitives";
import { StatusTag } from "../../ui/statusIcons";
import { useMenu } from "../../ui/menu";
import { ColorPicker, DatePicker, dueState, fmtDue, usePopover } from "./pickers";
import { AssigneePicker, AssigneeStack, assigneeTip, assigneesOf } from "./externals";
import { useIsCut } from "../../ui/clipboard";
import { TimePlay, titleConflict, liveTaskMenu, toggleDone } from "./actions";
import { TaskBadges } from "./planner";
import { t } from "../../i18n";
import { useNoticeRefs } from "../../shell/noticeBadge";
import { NoticeDot } from "../../shell/NoticeFlag";
import { flaggedIds } from "../../domain/notice-flags";
import { DoneCheck } from "./DoneCheck";
import { useTaskSelection } from "./selection";
import { LocLinks, hasLink } from "../locate/LocLinks";

export interface CardProps {
  s: State;
  task: Task;
  showProject: boolean;
  selected: boolean;
  onOpen: (id: string) => void;
  onPointerDown?: (e: ReactPointerEvent<HTMLElement>, task: Task) => void;
  /** wird gerade gezogen (Quelle ausgeblendet) */
  hidden?: boolean;
  ghost?: boolean;
  autoFocusTitle?: boolean;
  /** Status als Tag zeigen (wenn das Board nicht nach Status gruppiert) */
  showStatus?: boolean;
}

export const TaskCard = memo(function TaskCard({ s, task, showProject, selected, onOpen, onPointerDown, hidden, ghost, autoFocusTitle, showStatus }: CardProps) {
  const menu = useMenu();
  const pop = usePopover<"people" | "due" | "color">();
  const sel = useTaskSelection();
  const picked = !ghost && !!sel?.has(task.id);
  const menuOf = () => sel?.menuFor(task.id) ?? liveTaskMenu(task.id, { onOpen: () => onOpen(task.id) });
  const done = isCompleted(s, task);
  // ! an der Karte, zu der eine offene Benachrichtigung führt (#262); bleibt bis zum Haken (#278)
  const notice = flaggedIds(useNoticeRefs(), "task").has(task.id);
  const cut = useIsCut("task", task.id);
  const p = showProject ? project(s, task.projectId) : undefined;
  const { people, externals } = assigneesOf(s, task);
  const assigned = people.length + externals.length > 0;
  const cl = checklistProgress(task);
  const expired = waitExpired(s, task);
  const due = dueState(task.due, !remindsOf(s, task) && !expired);
  const colorLabel = TASK_COLORS.find((c) => c.color === task.color)?.label;

  return (
    <article
      className={`tk-card${task.color !== "default" ? " has-color" : ""}${selected || picked ? " is-selected" : ""}${done ? " is-done" : ""}${hidden ? " is-source" : ""}${ghost ? " is-ghost" : ""}`}
      data-task-id={task.id}
      data-clip-kind={ghost ? undefined : "task"}
      data-clip-id={ghost ? undefined : task.id}
      data-cut={cut || undefined}
      style={task.color !== "default" ? ({ "--tk-color": colorVar(task.color), "--tk-soft": colorSoft(task.color) } as React.CSSProperties) : undefined}
      aria-label={task.title}
      tabIndex={ghost ? -1 : 0}
      onPointerDown={(e) => onPointerDown?.(e, task)}
      onMouseDown={(e) => {
        // Titel erst beim Loslassen ohne Ziehen fokussieren (Board übernimmt das)
        const title = (e.target as Element).closest(".tk-card-title");
        if (onPointerDown && title && document.activeElement !== title) e.preventDefault();
      }}
      aria-selected={picked || undefined}
      onClick={(e) => {
        if (sel?.click(e, task.id)) return;
        onOpen(task.id);
      }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          onOpen(task.id);
        }
        if (e.key === "ContextMenu" || (e.shiftKey && e.key === "F10")) {
          e.preventDefault();
          menu.openBelow(e.currentTarget, menuOf(), task.title);
        }
      }}
      onContextMenu={(e) => {
        if (document.body.classList.contains("tk-dragging")) return e.preventDefault();
        // Rechtsklick außerhalb der Auswahl wählt nur diese Aufgabe (Explorer)
        sel?.only(task.id);
        menu.openAt(e, menuOf(), task.title);
      }}
    >
      <div className="tk-card-top">
        <DoneCheck s={s} task={task} />
        <InlineText
          className="tk-card-title"
          renameOnly
          multiline
          value={task.title}
          ariaLabel={t("common.title")}
          autoFocus={autoFocusTitle}
          onConflict={(v) => titleConflict(task.id, v)}
          onChange={(v) => mutate(t("tasks.taskRenamed"), (d) => renameTask(d, task.id, v))}
        />
        <EintragHinweis id={task.id} graph={task.graph} />
        {notice && <NoticeDot kind="task" id={task.id} className="tk-card-notice" />}
        <IconBtn
          small
          className="tk-card-more"
          label={t("tasks.taskMenu")}
          icon={<MoreHorizontal size={15} />}
          expanded={menu.isOpen}
          onClick={(e) => {
            e.stopPropagation();
            sel?.only(task.id);
            menu.openBelow(e.currentTarget, menuOf(), task.title);
          }}
        />
      </div>
      {p && (
        <div className="tk-card-project app-secondary">
          <ProjectIcon project={p} size={13} />
          <span className="app-ellipsis">{p.name}</span>
        </div>
      )}
      {showStatus && (
        <div className="tk-card-status">
          {bucketOf(s, task) && <StatusTag status={bucketOf(s, task)!} />}
        </div>
      )}
      {task.notes && <p className="tk-card-notes">{hasLink(task.notes) ? <LocLinks text={task.notes} /> : task.notes}</p>}
      {cl.total > 0 && (
        <div className="tk-card-check" data-tip={t("tasks.checklist")}>
          <ListChecks size={13} />
          <span className="app-num">
            {cl.done}/{cl.total}
          </span>
          <span className="tk-mini-bar">
            <span style={{ width: `${(cl.done / cl.total) * 100}%` }} />
          </span>
        </div>
      )}
      <div className="tk-card-foot">
        <button
          type="button"
          className={`tk-chip tk-people${assigned ? "" : " is-empty"}`}
          aria-label={assigned ? t("tasks.assigned", { assigneeTip: assigneeTip(people, externals) }) : t("common.assign2")}
          data-tip={assigned ? assigneeTip(people, externals) : t("common.assign2")}
          onClick={(e) => {
            e.stopPropagation();
            pop.open(e.currentTarget, "people", t("tasks.assignedTo"), 280);
          }}
        >
          {assigned ? <AssigneeStack people={people} externals={externals} size={22} max={3} /> : <UserPlus size={15} />}
        </button>
        <button
          type="button"
          className={`tk-chip tk-due is-${due}`}
          aria-label={task.due ? t("common.due", { due: fmtDue(task.due) }) : t("tasks.setDueDate")}
          data-tip={task.due ? (expired ? t("tasks.waitExpiredHint") : due === "overdue" ? t("tasks.overdue") : t("tasks.due2")) : t("tasks.setDueDate")}
          onClick={(e) => {
            e.stopPropagation();
            pop.open(e.currentTarget, "due", t("common.dueDate"));
          }}
        >
          <CalendarDays size={14} />
          {task.due && <span>{expired ? `${fmtDue(task.due)} · ${t("tasks.waitExpired")}` : fmtDue(task.due)}</span>}
        </button>
        <TaskBadges task={task} />
        <span className="tk-spacer" />
        <TimePlay s={s} task={task} compact />
        <button
          type="button"
          className="tk-chip tk-color"
          aria-label={t("tasks.color", { colorLabel })}
          data-tip={t("tasks.color", { colorLabel })}
          onClick={(e) => {
            e.stopPropagation();
            pop.open(e.currentTarget, "color", t("common.color"), 200);
          }}
        >
          <ColorDot color={task.color} size={12} />
        </button>
      </div>
      {menu.element}
      {pop.render((key) =>
        key === "people" ? (
          <AssigneePicker taskId={task.id} />
        ) : key === "due" ? (
          <DatePicker
            value={task.due}
            onPick={(v) => {
              mutate(t("tasks.dueDateChanged"), (d) => setDue(d, task.id, v));
              pop.close();
            }}
          />
        ) : (
          <ColorPicker
            value={task.color}
            onPick={(c) => {
              mutate(t("common.colorChanged"), (d) => setColor(d, task.id, c));
              pop.close();
            }}
          />
        ),
      )}
    </article>
  );
});

