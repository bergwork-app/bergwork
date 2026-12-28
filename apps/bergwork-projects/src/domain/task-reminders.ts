// Erinnerungen an Aufgaben, die kein Microsoft-Dienst selbst meldet (Audit Aufgaben P2 #6, 20.11.2026): Planner kennt
// keine Erinnerung – berg:work speichert sie in projekt.json, also meldet berg:work sie auch selbst (Hinweis in der App
// und, wenn erlaubt, Systembenachrichtigung). To-Do-Aufgaben erinnert Microsoft To Do/Outlook selbst (reminderDateTime),
// die bleiben hier außen vor, sonst käme die Erinnerung doppelt.

import type { ID, State, Task } from "./types";
import { isCompleted, isOpenTask } from "./selectors";

/** Meldet berg:work diese Erinnerung selbst? (nicht bei To Do, das erinnert selbst) */
export const selfReminded = (task: Task) => !task.graph?.extra?.todoListId;

/** Betrifft die Aufgabe diese Person? Zugewiesen – oder niemandem zugewiesen und im Projekt */
export function concerns(s: State, task: Task, me: ID): boolean {
  if (task.assigneeIds.length) return task.assigneeIds.includes(me);
  const p = s.projects.find((x) => x.id === task.projectId);
  return !p || p.ownerId === me || p.memberIds.includes(me);
}

/** Erinnerungen, die im Zeitraum (from, to] fällig werden – rein, für Tests und den Beobachter */
export function dueReminders(s: State, from: number, to: number, me: ID = s.me): Task[] {
  return s.tasks.filter((task) => {
    if (!task.reminder || task.deleted || !selfReminded(task)) return false;
    const at = new Date(task.reminder).getTime();
    if (!(at > from && at <= to)) return false;
    return !isCompleted(s, task) && isOpenTask(s, task) && concerns(s, task, me);
  });
}

/** Nächster Zeitpunkt nach `from`, an dem eine Erinnerung fällig wird (für den Zeitgeber), sonst null */
export function nextReminderAt(s: State, from: number, me: ID = s.me): number | null {
  let next: number | null = null;
  for (const task of s.tasks) {
    if (!task.reminder || task.deleted || !selfReminded(task)) continue;
    const at = new Date(task.reminder).getTime();
    if (at > from && (next === null || at < next) && concerns(s, task, me)) next = at;
  }
  return next;
}
