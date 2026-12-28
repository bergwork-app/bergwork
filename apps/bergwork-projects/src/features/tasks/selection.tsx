// Mehrfachauswahl der Aufgaben (Board und Tabelle) über den gemeinsamen Baustein ui/selection.ts: Klick öffnet wie
// bisher, Strg-Klick schaltet um, Umschalt-Klick wählt den Bereich, Strg+Umschalt-Klick fügt ihn hinzu. Rechtsklick
// auf die Auswahl wirkt auf alle, Ziehen nimmt alle mit.

import { createContext, useContext, type MouseEvent as ReactMouseEvent } from "react";
import { ArrowRight, CalendarDays, CircleCheck, Palette, Trash2, UserPlus } from "../../ui/icons";
import type { ID, State, TaskColor } from "../../domain/types";
import { bucketsOf, isCompleted } from "../../domain/selectors";
import { addDays, dayKey } from "../../domain/dates";
import { completeTask, deleteTask, moveTask, restoreTask, setAssignees, setColor, setDue } from "../../domain/tasks";
import { getState, mutate, undoThis } from "../../store/store";
import { confirmAction, toast } from "../../store/ui";
import { DELETE_ASK } from "../../domain/delete-guard";
import type { MenuEntry } from "../../ui/menu";
import { clipEntries } from "../../ui/clipboard";
import { ColorDot, TASK_COLORS } from "../../ui/primitives";
import { statusIconEl } from "../../ui/statusIcons";
import { sendToMenu } from "../dnd/targets";
import { mailAnnounce } from "../../ui/mailMark";
import type { DragPayload } from "../../ui/dnd";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import "../../i18n/auswahl";

export interface TaskSelection {
  ids: ID[];
  has: (id: ID) => boolean;
  /** Klick mit Strg/Umschalt verarbeitet (true) – sonst öffnet die Karte wie bisher */
  click: (e: ReactMouseEvent, id: ID) => boolean;
  /** Menü für die Auswahl, wenn `id` dazugehört und mehr als eine Aufgabe gewählt ist */
  menuFor: (id: ID) => (() => MenuEntry[]) | null;
  /** Rechtsklick/„…“ außerhalb der Auswahl: nur diese Aufgabe wählen */
  only: (id: ID) => void;
  /** Ziehen: die ganze Auswahl, wenn `id` dazugehört */
  payload: (id: ID) => DragPayload;
}

export const TaskSelectionContext = createContext<TaskSelection | null>(null);
export const useTaskSelection = () => useContext(TaskSelectionContext);

const live = (ids: ID[]) => {
  const s = getState();
  return ids.map((id) => s.tasks.find((t) => t.id === id && !t.deleted)).filter((t): t is NonNullable<typeof t> => !!t);
};

export function payloadOf(ids: ID[]): DragPayload {
  return { kind: "task", items: live(ids).map((t) => ({ kind: "task" as const, id: t.id, title: t.title })) };
}

export function deleteTasks(ids: ID[], after?: () => void) {
  const tasks = live(ids);
  if (!tasks.length) return;
  // Lösch-Bremse (domain/delete-guard): große Mengen gehen an Planner nur nach Rückfrage
  if (tasks.length > DELETE_ASK) return confirmAction(tr("auswahl.deleteTasksAsk", { count: tasks.length }), tr("common.delete"), () => removeAll(tasks, after), { danger: true });
  removeAll(tasks, after);
}

function removeAll(tasks: ReturnType<typeof live>, after?: () => void) {
  mutate(tr("auswahl.tasksDeleted", { count: tasks.length }), (d) => tasks.forEach((t) => deleteTask(d, t.id)));
  after?.();
  toast(tr("auswahl.tasksDeleted", { count: tasks.length }), { label: tr("common.undo"), run: () => mutate(tr("auswahl.tasksRestored", { count: tasks.length }), (d) => tasks.forEach((t) => restoreTask(d, t.id))) });
}

/** Menü für mehrere Aufgaben: was für alle gleich sinnvoll ist (Planner-Mehrfachbearbeitung, Explorer) */
export function multiTaskMenu(s: State, ids: ID[], clear: () => void): MenuEntry[] {
  const tasks = live(ids);
  const n = tasks.length;
  const changed = tr("auswahl.tasksChanged", { count: n });
  const pids = new Set(tasks.map((t) => t.projectId));
  const pid = pids.size === 1 ? tasks[0]!.projectId : null;
  const today = new Date();
  const due = (label: string, d: Date | undefined): MenuEntry => ({ label, onSelect: () => mutate(changed, (x) => tasks.forEach((t) => setDue(x, t.id, d ? dayKey(d) : undefined))) });
  const open = tasks.filter((t) => !isCompleted(s, t));
  return [
    {
      label: tr("common.markAsDone"),
      icon: <CircleCheck size={16} />,
      disabled: !open.length,
      onSelect: () => {
        let done = 0;
        mutate(tr("auswahl.tasksCompleted", { count: open.length }), (d) => open.forEach((t) => completeTask(d, t.id).ok && (done += 1)));
        toast(tr("auswahl.tasksCompleted", { count: done }), { label: tr("common.undo"), run: undoThis() });
      },
    },
    pid && {
      label: tr("tasks.moveTo"),
      icon: <ArrowRight size={16} />,
      items: bucketsOf(s, pid).map((b) => ({ label: b.name, icon: statusIconEl(b, 15), onSelect: () => mutate(tr("common.movedTo", { name: b.name }), (d) => tasks.forEach((t) => moveTask(d, t.id, b.id))) })),
    },
    {
      label: tr("common.assign2"),
      icon: <UserPlus size={16} />,
      items: s.people.map((p) => {
        const all = tasks.every((t) => t.assigneeIds.includes(p.id));
        return {
          label: p.id === s.me ? tr("common.me", { name: p.name }) : p.name,
          checked: all || undefined,
          keepOpen: true,
          // Planner mailt neu Zugewiesenen (nach der Rückfrage): Mail-Zeichen wie im Aufgabenmenü (#362)
          ...(p.id !== s.me && !all ? mailAnnounce(tr("tasks.assignMailTip", { name: p.name })) : {}),
          onSelect: () => mutate(changed, (d) => tasks.forEach((t) => {
            const cur = d.tasks.find((x) => x.id === t.id)?.assigneeIds ?? [];
            setAssignees(d, t.id, all ? cur.filter((x) => x !== p.id) : cur.includes(p.id) ? cur : [...cur, p.id]);
          })),
        };
      }),
    },
    {
      label: tr("common.dueDate"),
      icon: <CalendarDays size={16} />,
      items: [due(tr("common.today"), today), due(tr("common.tomorrow"), addDays(today, 1)), due(tr("tasks.inAWeek"), addDays(today, 7)), "divider", due(tr("common.remove"), undefined)],
    },
    {
      label: tr("common.color"),
      icon: <Palette size={16} />,
      items: TASK_COLORS.map((c) => ({ label: c.label, icon: <ColorDot color={c.color} size={12} />, onSelect: () => mutate(changed, (d) => tasks.forEach((t) => setColor(d, t.id, c.color as TaskColor))) })),
    },
    "divider",
    ...clipEntries("task", tasks.map((t) => t.id)),
    sendToMenu(payloadOf(ids), { exclude: ["tasks"] }),
    "divider",
    { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("Del"), onSelect: () => deleteTasks(ids, clear) },
  ].filter(Boolean) as MenuEntry[];
}
