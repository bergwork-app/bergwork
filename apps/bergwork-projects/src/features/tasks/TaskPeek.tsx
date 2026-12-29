// Side-Peek einer Aufgabe (Notion-Seite): Titel, Eigenschaften, Checkliste, Notizen, Zeiteinträge, Verlauf.

import { useEffect, useRef, useState } from "react";
import { nachladen } from "../../ui/nachladen";
import {
  ArrowLeft, Bell, CalendarDays, CalendarPlus, ChevronsRight, Circle, Clock3, ExternalLink, Flag, FolderKanban, GripVertical, History, ListChecks, MoreHorizontal, Palette, Plus, Repeat, Users, X,
} from "../../ui/icons";
import type { ID, State, Task } from "../../domain/types";
import { bucketsOf, isCompleted, project, remindsOf } from "../../domain/selectors";
import { kindLabel } from "../../domain/status";
import { addActivity } from "../../domain/time";
import { warnOverlap } from "../calendar/commands";
import { addChecklistItem, checklistProgress, removeChecklistItem, renameChecklistItem, renameTask, setColor, setDue, setNotes, toggleChecklistItem } from "../../domain/tasks";
import { dayKey, fmtDate, fmtDuration, fmtRelative, fmtTime, fromDayKey, shiftClock } from "../../domain/dates";
import { mutate } from "../../store/store";
import { navigate } from "../../store/nav";
import { toast } from "../../store/ui";
import { Avatar, Btn, Checkbox, IconBtn, InlineText, ProgressBar, ProjectIcon, TASK_COLORS, Tag } from "../../ui/primitives";
import { useMenu } from "../../ui/menu";
import { StatusTag, statusIconEl } from "../../ui/statusIcons";
import { ColorPicker, DatePicker, dueState, fmtDue, usePopover } from "./pickers";
import { TimePlay, titleConflict, liveTaskMenu, moveToBucket, run, toggleDone } from "./actions";
import { AssigneePicker, ExtAvatar, assigneesOf } from "./externals";
import { contactLabel } from "../../domain/tasks-external";
import { moveChecklistItem } from "../../domain/tasks-planner";
import { AttachmentsSection, CommentsSection, PlannerProps } from "./planner";
import { PeekHead, useCenterPeek, useItemWindow } from "../../ui/centerPeek";
import { useDropZone } from "../../ui/dnd";
import { taskDrop } from "../dnd/targets";
import { DateField, TimeField } from "./datefields";
import { t as tr } from "../../i18n";
import { DoneCheck } from "./DoneCheck";
import { useRememberedScroll } from "../../ui/remember";
import { DetailBack } from "../../ui/detail";
import "../../i18n/ansichten";
import { LocLinks, hasLink } from "../locate/LocLinks";
import { NotifyButton } from "../notices/NotifyButton";
import { imageAttachments } from "../../domain/task-images";
import { Loading } from "../../ui/Loading";
import { addTaskImages, pastedImages } from "./pasteImages";

// Vorschaubilder unter der Notiz (#300): erst mit der ersten Aufgabe nachgeladen, die Bilder hat
const TaskImages = nachladen("aufgabe-bilder", () => import("./TaskImages"), { platzhalter: <Loading kind="block" className="tk-imgs-loading" /> });

/** Notizen: Links anklickbar (berg:work-Objekte, SharePoint, Web), Klick daneben bearbeitet */
const linkText = (v: string) => (hasLink(v) ? <LocLinks text={v} /> : null);

export function TaskPeek({ s, task, onClose, inProject, mobile, focusTitle }: { s: State; task: Task; onClose: () => void; inProject: boolean; mobile: boolean; focusTitle?: boolean }) {
  const menu = useMenu();
  const center = useCenterPeek();
  // eigenes Fenster (#298): links im Kopf das Projekt (wie die Titelleiste der Projektfenster), Schließen als ×
  const inWindow = !!useItemWindow();
  // Scrollstelle je Aufgabe bleibt gemerkt (Rückmeldung 20.11.)
  const bodyScroll = useRememberedScroll(`task:${task.id}`);
  const titleRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!focusTitle) return;
    const el = titleRef.current?.querySelector<HTMLTextAreaElement>("textarea");
    el?.focus();
    el?.select();
  }, [focusTitle]);
  const pop = usePopover<"people" | "due" | "color">();
  const [drag, setDrag] = useState<{ id: string; over: string | null; pos: "before" | "after" } | null>(null);
  const done = isCompleted(s, task);
  const p = project(s, task.projectId);
  const bucket = s.buckets.find((b) => b.id === task.bucketId);
  const { people, externals } = assigneesOf(s, task);
  const cl = checklistProgress(task);
  const due = dueState(task.due, !remindsOf(s, task));
  const color = TASK_COLORS.find((c) => c.color === task.color)!;
  // Mails, Dateien, Kontakte auf die geöffnete Aufgabe
  const zone = useDropZone<HTMLDivElement>({ resolve: (_t, p) => taskDrop(task.id, p) });

  return (
    <div
      className="app-peek tk-peek"
      aria-label={tr("common.task")}
      ref={zone}
      data-open-id={task.id}
      // Bild aus der Zwischenablage (Notiz, Kommentar, Titel): wird Anhang der Aufgabe wie in Planner/Teams (#300)
      onPaste={(e) => {
        const files = pastedImages(e.clipboardData);
        if (!files.length) return;
        e.preventDefault();
        void addTaskImages(task.id, files, "paste");
      }}
    >
      <PeekHead
        as="header"
        className="app-peek-head"
        back={mobile && <DetailBack shortcut="Esc" icon={<ArrowLeft size={16} />} onBack={onClose} />}
        title={
          inWindow && p ? (
            <span className="app-peek-winplace">
              <ProjectIcon project={p} size={16} />
              <span className="app-ellipsis">{p.name}</span>
            </span>
          ) : undefined
        }
        actions={
          <>
            {!inProject && p && (
              <Btn variant="ghost" icon={<ExternalLink size={14} />} onClick={() => navigate({ projectId: p.id, tab: "tasks", item: task.id })}>
                {tr("tasks.inProject")}
              </Btn>
            )}
            {/* Kollegen benachrichtigen (#174) */}
            <NotifyButton kind="task" id={task.id} />
            <IconBtn label={tr("tasks.taskMenu")} icon={<MoreHorizontal size={16} />} expanded={menu.isOpen} onClick={(e) => menu.openBelow(e.currentTarget, liveTaskMenu(task.id), task.title)} />
          </>
        }
        close={mobile ? undefined : { shortcut: "Esc", icon: center || inWindow ? undefined : <ChevronsRight size={16} />, onClick: onClose }}
      />
      <div className="app-peek-body" ref={bodyScroll}>
        <div className="tk-peek-title-row" ref={titleRef}>
          <DoneCheck s={s} task={task} />
          <InlineText className="app-peek-title" multiline value={task.title} ariaLabel={tr("common.title")} onConflict={(v) => titleConflict(task.id, v)} onChange={(v) => mutate(tr("tasks.taskRenamed"), (d) => renameTask(d, task.id, v))} />
        </div>

        <div className="app-props tk-props">
          <span className="app-prop-label">
            <Circle size={15} /> {tr("common.status")}
          </span>
          <button
            type="button"
            className="app-prop-value tk-prop-btn"
            onClick={(e) =>
              menu.openBelow(
                e.currentTarget,
                bucketsOf(s, task.projectId).map((b) => ({
                  label: b.name,
                  icon: statusIconEl(b, 15),
                  hint: kindLabel(b.kind, s),
                  checked: b.id === task.bucketId ? true : undefined,
                  onSelect: () => moveToBucket(task, b),
                })),
                tr("common.status"),
              )
            }
          >
            {bucket ? (
              <StatusTag status={bucket} size={13} />
            ) : (
              <span className="app-muted">{tr("common.noBucket")}</span>
            )}
          </button>

          <span className="app-prop-label">
            <Users size={15} /> {tr("tasks.assignedTo")}
          </span>
          <button
            type="button"
            className="app-prop-value tk-prop-btn"
            data-ext-anchor={task.id}
            onClick={(e) => pop.open(e.currentTarget, "people", tr("tasks.assignedTo"), 280)}
          >
            {people.length + externals.length ? (
              <span className="tk-people-list">
                {people.map((x) => (
                  <span key={x.id} className="tk-person">
                    <Avatar person={x} size={20} title={false} />
                    {x.name}
                  </span>
                ))}
                {externals.map((c) => (
                  <span key={c.id} className="tk-person is-external" data-tip={tr("tasks.external", { contactLabel: contactLabel(c) })}>
                    <ExtAvatar contact={c} size={20} />
                    {c.name}
                    <span className="tk-ext-tag">{tr("tasks.external2")}</span>
                  </span>
                ))}
              </span>
            ) : (
              <span className="app-muted">{tr("common.empty")}</span>
            )}
          </button>

          <span className="app-prop-label">
            <CalendarDays size={15} /> {tr("tasks.due2")}
          </span>
          <button
            type="button"
            className={`app-prop-value tk-prop-btn tk-due is-${due}`}
            onClick={(e) => pop.open(e.currentTarget, "due", tr("common.dueDate"))}
          >
            {task.due ? ([tr("common.today"), tr("common.tomorrow"), tr("common.yesterday")].includes(fmtDue(task.due)) ? `${fmtDue(task.due)} · ${fmtDate(fromDayKey(task.due))}` : fmtDue(task.due)) : <span className="app-muted">{tr("common.empty")}</span>}
          </button>

          <span className="app-prop-label">
            <Palette size={15} /> {tr("common.color")}
          </span>
          <button
            type="button"
            className="app-prop-value tk-prop-btn"
            onClick={(e) => pop.open(e.currentTarget, "color", tr("common.color"), 200)}
          >
            {task.color === "default" ? <span className="app-muted">{tr("common.empty")}</span> : <Tag color={task.color}>{color.label}</Tag>}
          </button>

          <PlannerProps task={task} icons={{ priority: <Flag size={15} />, reminder: <Bell size={15} />, repeat: <Repeat size={15} /> }} />

          <span className="app-prop-label">
            <Clock3 size={15} /> {tr("common.time")}
          </span>
          <span className="app-prop-value">
            <TimePlay s={s} task={task} />
          </span>

          <span className="app-prop-label">
            <FolderKanban size={15} /> {tr("common.project")}
          </span>
          <button type="button" className="app-prop-value tk-prop-btn" onClick={() => p && navigate({ projectId: p.id, tab: "tasks", item: task.id })}>
            {p && <ProjectIcon project={p} size={15} />}
            <span className="app-ellipsis">{p?.name}</span>
          </button>
        </div>

        <section className="tk-section">
          <h4>
            <ListChecks size={15} /> {tr("tasks.checklist")}
            {cl.total > 0 && (
              <span className="tk-section-meta app-num">
                {cl.done}/{cl.total}
              </span>
            )}
          </h4>
          {cl.total > 0 && <ProgressBar percent={(cl.done / cl.total) * 100} height={3} />}
          <ul className="tk-checklist">
            {task.checklist.map((c, i) => (
              <li
                key={c.id}
                className={`${c.done ? "is-done" : ""}${drag?.over === c.id ? ` is-drop-${drag.pos}` : ""}`}
                onDragOver={(e) => {
                  if (!drag) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  setDrag({ ...drag, over: c.id, pos: e.clientY - r.top < r.height / 2 ? "before" : "after" });
                }}
                onDrop={(e) => {
                  e.preventDefault();
                  if (!drag || drag.id === c.id) return setDrag(null);
                  const rest = task.checklist.filter((x) => x.id !== drag.id);
                  const index = rest.findIndex((x) => x.id === c.id) + (drag.pos === "after" ? 1 : 0);
                  mutate(tr("tasks.checklistSorted"), (d) => moveChecklistItem(d, task.id, drag.id, index));
                  setDrag(null);
                }}
                onContextMenu={(e) =>
                  menu.openAt(e, [
                    { label: tr("common.moveUp"), disabled: i === 0, onSelect: () => mutate(tr("tasks.checklistSorted"), (d) => moveChecklistItem(d, task.id, c.id, i - 1)) },
                    { label: tr("common.moveDown"), disabled: i === task.checklist.length - 1, onSelect: () => mutate(tr("tasks.checklistSorted"), (d) => moveChecklistItem(d, task.id, c.id, i + 1)) },
                    "divider",
                    { label: tr("common.remove"), danger: true, onSelect: () => mutate(tr("tasks.itemRemoved"), (d) => removeChecklistItem(d, task.id, c.id)) },
                  ])
                }
              >
                <span
                  className="tk-grip tk-hover"
                  draggable
                  aria-label={tr("tasks.dragToReorder")}
                  onDragStart={(e) => {
                    e.dataTransfer.effectAllowed = "move";
                    e.dataTransfer.setData("text/plain", c.text);
                    setDrag({ id: c.id, over: null, pos: "before" });
                  }}
                  onDragEnd={() => setDrag(null)}
                >
                  <GripVertical size={13} />
                </span>
                <Checkbox checked={c.done} label={c.done ? tr("common.open") : tr("common.done2")} onChange={() => mutate(tr("tasks.checklist"), (d) => toggleChecklistItem(d, task.id, c.id))} />
                <InlineText value={c.text} ariaLabel={tr("tasks.checklistItem")} onChange={(v) => mutate(tr("tasks.checklist"), (d) => renameChecklistItem(d, task.id, c.id, v))} />
                <IconBtn small className="tk-hover" label={tr("tasks.removeItem")} icon={<X size={13} />} onClick={() => mutate(tr("tasks.itemRemoved"), (d) => removeChecklistItem(d, task.id, c.id))} />
              </li>
            ))}
          </ul>
          <AddChecklist onAdd={(text) => mutate(tr("tasks.itemAdded"), (d) => void addChecklistItem(d, task.id, text))} />
        </section>

        <section className="tk-section">
          <h4>{tr("common.notes")}</h4>
          <InlineText className="tk-notes" multiline renderText={linkText} value={task.notes} placeholder={tr("tasks.addNotes")} ariaLabel={tr("common.notes")} onChange={(v) => mutate(tr("common.noteChanged"), (d) => setNotes(d, task.id, v))} />
          {imageAttachments(task).length > 0 && (
            <TaskImages s={s} task={task} />
          )}
        </section>

        <AttachmentsSection s={s} task={task} />

        <CommentsSection s={s} task={task} />

        <TimeEntries s={s} task={task} />

        <section className="tk-section">
          <h4>
            <History size={15} /> {tr("common.history")}
          </h4>
          <ul className="tk-history">
            {[...(task.history ?? [{ at: task.createdAt, by: task.assigneeIds[0] ?? s.me, text: tr("files.created2") }])].reverse().map((h, i) => {
              const who = s.people.find((x) => x.id === h.by);
              return (
                <li key={i}>
                  <Avatar person={who} size={18} />
                  <span className="app-ellipsis">
                    <b>{who?.name.split(" ")[0]}</b> {h.text}
                  </span>
                  <span className="app-muted app-num" data-tip={`${fmtDate(h.at, { weekday: true })} ${fmtTime(h.at)}`}>
                    {fmtRelative(h.at)}
                  </span>
                </li>
              );
            })}
          </ul>
        </section>
      </div>
      {menu.element}
      {pop.render((key) =>
        key === "people" ? (
          <AssigneePicker taskId={task.id} />
        ) : key === "due" ? (
          <DatePicker
            value={task.due}
            onPick={(v) => {
              mutate(tr("tasks.dueDateChanged"), (d) => setDue(d, task.id, v));
              pop.close();
            }}
          />
        ) : (
          <ColorPicker
            value={task.color}
            onPick={(c) => {
              mutate(tr("common.colorChanged"), (d) => setColor(d, task.id, c));
              pop.close();
            }}
          />
        ),
      )}
    </div>
  );
}

function AddChecklist({ onAdd }: { onAdd: (text: string) => void }) {
  const [text, setText] = useState("");
  return (
    <label className="tk-add-line">
      <Plus size={14} />
      <input
        className="app-bare"
        placeholder={tr("tasks.addItem")}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && text.trim()) {
            onAdd(text);
            setText("");
          }
        }}
      />
    </label>
  );
}

function TimeEntries({ s, task }: { s: State; task: Task }) {
  const [adding, setAdding] = useState(false);
  const entries = s.activities.filter((a) => a.taskId === task.id).sort((a, b) => b.start.localeCompare(a.start));
  const total = entries.reduce((sum, a) => sum + ((a.end ? new Date(a.end) : new Date()).getTime() - new Date(a.start).getTime()), 0);
  return (
    <section className="tk-section">
      <h4>
        <Clock3 size={15} /> {tr("tasks.timeEntries")}
        {total > 0 && <span className="tk-section-meta app-num">{fmtDuration(total)}</span>}
        <span className="tk-spacer" />
        <Btn variant="ghost" icon={<CalendarPlus size={14} />} onClick={() => setAdding((v) => !v)}>
          {tr("tasks.addLater")}
        </Btn>
      </h4>
      {adding && <AddTime s={s} task={task} onDone={() => setAdding(false)} />}
      {entries.length ? (
        <ul className="tk-entries">
          {entries.map((a) => {
            const who = s.people.find((x) => x.id === a.userId);
            return (
              <li key={a.id}>
                <button type="button" className={`tk-entry${a.end ? "" : " is-running"}`} onClick={() => navigate({ projectId: null, scope: "personal", tab: "calendar", item: a.id })} data-tip={tr("common.showInCalendar")}>
                  <Avatar person={who} size={18} />
                  <span className="tk-entry-day">{fmtDate(a.start, { weekday: true })}</span>
                  <span className="app-num app-secondary">
                    {fmtTime(a.start)} – {a.end ? fmtTime(a.end) : tr("common.running")}
                  </span>
                  <span className="tk-spacer" />
                  <span className="app-num">{fmtDuration((a.end ? new Date(a.end) : new Date()).getTime() - new Date(a.start).getTime())}</span>
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        !adding && <p className="tk-empty-line">{tr("tasks.noTimeTrackedYet")}</p>
      )}
    </section>
  );
}

function AddTime({ s, task, onDone }: { s: State; task: Task; onDone: () => void }) {
  const [day, setDay] = useState(dayKey(new Date()));
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("10:00");
  const save = () => {
    const base = fromDayKey(day);
    const at = (t: string) => {
      const [h, m] = t.split(":").map(Number);
      const d = new Date(base);
      d.setHours(h ?? 0, m ?? 0, 0, 0);
      return d;
    };
    const r = run(tr("common.timeAdded"), (d) => addActivity(d, task.projectId, task.id, at(from), at(to)));
    if (r?.ok) {
      if (r.overlap) warnOverlap(r);
      else toast(tr("common.timeAdded"));
      onDone();
    }
  };
  return (
    <div className="tk-add-time">
      <DateField label={tr("common.day")} value={day} onChange={(k) => k && setDay(k)} />
      <TimeField label={tr("common.from")} value={from} onChange={(t) => (setTo(shiftClock(from, to, t)), setFrom(t))} />
      <span className="app-muted">–</span>
      <TimeField label={tr("common.to")} value={to} onChange={setTo} />
      <Btn variant="primary" onClick={save}>
        {tr("common.save")}
      </Btn>
      <IconBtn label={tr("common.cancel")} icon={<X size={14} />} onClick={onDone} />
    </div>
  );
}
