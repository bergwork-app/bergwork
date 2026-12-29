// Aufgabenbefehle für Karten, Tabelle und Detail: dieselben Menüs und Zustandsänderungen überall.

import { ArrowRight, CalendarDays, CircleCheck, Send, Copy, CopyPlus, Flag, Scissors, Link2, Palette, Pause, PanelRight, Pencil, Play, RotateCcw, Trash2, UserPlus, UserRoundSearch } from "../../ui/icons";
import { mailAnnounce } from "../../ui/mailMark";
import { notifyMenuEntry } from "../notices/notifyEntries";
import { plannerTask } from "../../domain/m365";
import { openInEntry } from "../m365/OpenIn";
import { priorityEntries } from "./planner";
import type { Bucket, ID, State, Task, TaskColor } from "../../domain/types";
import { bucketsOf, isCompleted } from "../../domain/selectors";
import { openActivity, pauseActivity, startActivity, trackedTime } from "../../domain/time";
import { addDays, dayKey, fmtDuration, fmtDate } from "../../domain/dates";
import { completeTask, deleteTask, duplicateTask, moveTask, reopenTask, restoreTask, setColor, setDue, toggleAssignee, type TaskResult } from "../../domain/tasks";
import { applyExternal, getState, mutate, undoThis } from "../../store/store";
import { selectItem } from "../../store/nav";
import { toast } from "../../store/ui";
import type { MenuEntry } from "../../ui/menu";
import { copyItems, objectLink, objectLinkHtml, type ClipText } from "../../ui/clipboard";
import { ColorDot, IconBtn, TASK_COLORS, useNow } from "../../ui/primitives";
import { statusIconEl } from "../../ui/statusIcons";
import { externalEntries, offerExternal } from "./externals";
import { sendToMenu } from "../dnd/targets";
import { t as tr } from "../../i18n";

import { kbd } from "../../i18n/keys";
import { approvalReason, doneAction } from "../../domain/approval";

import { aussenFreigeben } from "../../domain/aussen-freigabe";

const TIMER = { undoable: false } as const;

/** Befehl mit Ergebnis: erst auf einer Kopie prüfen, nur bei Erfolg übernehmen (kein leerer Undo-Schritt) */
export function run<R extends TaskResult = TaskResult>(label: string, fn: (d: State) => R | void, options?: { undoable?: boolean }): R | void {
  const r = fn(structuredClone(getState()));
  if (r && !r.ok) {
    toast(r.reason);
    return r;
  }
  mutate(label, (d) => void fn(d), options);
  return r;
}

/** Der aktuelle Planner-Titel ist schon eingelesen. Ein neuer Auftrag würde genau diesen Stand überschreiben. */
export function titleConflict(id: ID, draft: string) {
  const title = draft.trim();
  if (!title || getState().tasks.find((task) => task.id === id)?.title === title) return;
  const text = tr("sync.changedInPlannerAtThe", { value: title });
  applyExternal((d) => {
    const task = d.tasks.find((t) => t.id === id);
    if (task?.graph) task.graph.conflict = { at: new Date().toISOString(), text };
  });
  toast(tr("sync.conflict", { text }));
}

/** Status wechseln; landet die Aufgabe in „wartet extern“, wird gefragt, bei wem */
export function moveToBucket(t: Pick<Task, "id">, b: Bucket) {
  const r = run(tr("common.movedTo", { name: b.name }), (d) => moveTask(d, t.id, b.id));
  if (!r || r.ok) offerExternal(t.id);
}

export function isRunning(s: State, taskId: ID) {
  return openActivity(s)?.taskId === taskId;
}

export function togglePlay(s: State, t: Task) {
  if (isRunning(s, t.id)) mutate(tr("common.activityPaused"), (d) => pauseActivity(d), TIMER);
  else mutate(tr("common.activityStarted"), (d) => startActivity(d, t.projectId, t.id), TIMER);
}

export function toggleDone(s: State, t: Task) {
  if (isCompleted(s, t)) run(tr("tasks.taskReopened"), (d) => reopenTask(d, t.id));
  else {
    const review = doneAction(s, t) === "review";
    const r = run(review ? tr("approval.submitted") : tr("tasks.taskCompleted"), (d) => completeTask(d, t.id));
    if (r?.ok && r.review) toast(tr("approval.submittedTo", { name: r.review }), { label: tr("common.undo"), run: undoThis() });
    else if (r?.ok && t.repeat) {
      const next = getState().tasks.find((x) => x.repeat === t.repeat && x.title === t.title && x.projectId === t.projectId && x.id !== t.id && !x.completedAt);
      if (next?.due) toast(tr("tasks.nextOccurrenceDue", { date: fmtDate(`${next.due}T12:00:00`, { weekday: true }) }), { label: tr("common.open2"), run: () => selectItem(next.id) });
    }
  }
}

/** Erledigt-Eintrag im Menü: abhaken, zur Freigabe geben oder (ohne Recht im Prüfstatus) gesperrt mit Grund */
function doneEntry(s: State, t: Task, done: boolean): MenuEntry {
  if (done) return { label: tr("tasks.reopen"), icon: <RotateCcw size={16} />, onSelect: () => toggleDone(s, t) };
  const action = doneAction(s, t);
  if (action === "review") return { label: tr("approval.submit"), icon: <Send size={16} />, onSelect: () => toggleDone(s, t) };
  return { label: tr("common.markAsDone"), icon: <CircleCheck size={16} />, disabled: action === "waiting", disabledReason: approvalReason(s, t.projectId), onSelect: () => toggleDone(s, t) };
}

export function removeTask(t: Task) {
  mutate(tr("common.taskDeleted"), (d) => deleteTask(d, t.id));
  selectItem(null);
  toast(tr("common.deleted2", { title: t.title }), { label: tr("common.undo"), run: () => mutate(tr("tasks.taskRestored"), (d) => restoreTask(d, t.id)) });
}

/** Menü einer Aufgabe als Funktion für `useMenu`: liest bei jedem Zeichnen den aktuellen Zustand (Haken live) */
export const liveTaskMenu = (id: ID, opts: { onOpen?: () => void } = {}) => (): MenuEntry[] => {
  const s = getState();
  const t = s.tasks.find((x) => x.id === id);
  return t ? taskMenu(s, t, opts) : [];
};

/** Titelfeld der Karte bzw. Zeile fokussieren (nach dem Schließen des Menüs, das den Fokus zurückgibt) */
export function renameTitle(id: ID) {
  requestAnimationFrame(() => {
    const row = document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`);
    const field = row?.querySelector<HTMLInputElement | HTMLTextAreaElement>(".tk-card-title, .tk-td-title-in .app-inline-text");
    if (!field) return;
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
}

export function taskMenu(s: State, t: Task, opts: { onOpen?: () => void } = {}): MenuEntry[] {
  const running = isRunning(s, t.id);
  const done = isCompleted(s, t);
  const today = new Date();
  const dueOption = (label: string, d: Date | undefined): MenuEntry => ({
    label,
    checked: (d ? dayKey(d) : undefined) === t.due ? true : undefined,
    onSelect: () => mutate(tr("tasks.dueDateChanged"), (x) => setDue(x, t.id, d ? dayKey(d) : undefined)),
  });
  return [
    opts.onOpen && { label: tr("common.open2"), icon: <PanelRight size={16} />, onSelect: opts.onOpen },
    // Titel bearbeiten: Klick auf Karte/Zeile öffnet (#298), Umbenennen geht über F2 bzw. hier
    opts.onOpen && { label: tr("common.rename"), icon: <Pencil size={16} />, shortcut: "F2", onSelect: () => renameTitle(t.id) },
    {
      label: running ? tr("common.pauseActivity") : tr("common.startActivity"),
      icon: running ? <Pause size={16} /> : <Play size={16} />,
      disabled: done && !running,
      disabledReason: tr("tasks.taskIsCompleted"),
      onSelect: () => togglePlay(s, t),
    },
    doneEntry(s, t, done),
    "divider",
    {
      label: tr("tasks.moveTo"),
      icon: <ArrowRight size={16} />,
      items: bucketsOf(s, t.projectId).map((b) => ({
        label: b.name,
        icon: statusIconEl(b, 15),
        checked: b.id === t.bucketId ? true : undefined,
        onSelect: () => moveToBucket(t, b),
      })),
    },
    {
      label: tr("common.assign2"),
      icon: <UserPlus size={16} />,
      items: s.people.map((p) => ({
        label: p.id === s.me ? tr("common.me", { name: p.name }) : p.name,
        checked: t.assigneeIds.includes(p.id),
        keepOpen: true,
        // Hinweis als Tooltip und Mail-Symbol, nicht als Text am Zeilenende (#244: verdrängte dort den Namen); das Symbol
        // steht ohne Hover da, auch im Aktionsblatt, der Satz als aria-description (#362)
        ...(p.id !== s.me && !t.assigneeIds.includes(p.id) ? mailAnnounce(tr("tasks.assignMailTip", { name: p.name })) : {}),
        onSelect: () => {
          // ausdrücklich zugewiesen (Planner-Mail als Hinweis am Eintrag): Freigabe (domain/aussen.ts)
          // außenwirkung: Planner mailt der gewählten Person – ausdrücklich gewählt; Freigabe vor der Änderung, nur für sie (#356)
          if (p.id !== s.me && !t.assigneeIds.includes(p.id)) aussenFreigeben(t.id, { art: "assign", an: [p.id] });
          mutate(tr("tasks.assignmentChanged"), (d) => toggleAssignee(d, t.id, p.id));
        },
      })),
    },
    { label: tr("tasks.assignExternally"), icon: <UserRoundSearch size={16} />, items: externalEntries(s, t) },
    // Kollegen auf die Aufgabe hinweisen (#245), dieselbe Liste wie der Knopf in der Aufgabe
    notifyMenuEntry(s, "task", t.id),
    {
      label: tr("common.dueDate"),
      icon: <CalendarDays size={16} />,
      items: [dueOption(tr("common.today"), today), dueOption(tr("common.tomorrow"), addDays(today, 1)), dueOption(tr("tasks.inAWeek"), addDays(today, 7)), ...(t.due ? (["divider", dueOption(tr("common.remove"), undefined)] as MenuEntry[]) : [])],
    },
    { label: tr("common.priority"), icon: <Flag size={16} />, items: priorityEntries(t) },
    {
      label: tr("common.color"),
      icon: <Palette size={16} />,
      items: TASK_COLORS.map((c) => ({
        label: c.label,
        icon: <ColorDot color={c.color} size={12} />,
        checked: c.color === t.color ? true : undefined,
        onSelect: () => mutate(tr("common.colorChanged"), (d) => setColor(d, t.id, c.color as TaskColor)),
      })),
    },
    "divider",
    { label: tr("common.copy"), icon: <Copy size={16} />, shortcut: kbd("Mod C"), onSelect: () => copyItems("copy", "task", [t.id]) },
    { label: tr("common.cut"), icon: <Scissors size={16} />, shortcut: kbd("Mod X"), onSelect: () => copyItems("cut", "task", [t.id]) },
    { label: tr("common.duplicate"), icon: <CopyPlus size={16} />, shortcut: kbd("Mod D"), onSelect: () => duplicateTasks([t.id], true) },
    {
      label: tr("common.copyLink"),
      icon: <Link2 size={16} />,
      onSelect: () =>
        void navigator.clipboard?.writeText(objectLink(s, "task", t.id)).then(
          () => toast(tr("common.linkCopied")),
          () => toast(tr("common.clipboardNotAvailable")),
        ),
    },
    openInEntry("planner", plannerTask(s, t)),
    sendToMenu({ kind: "task", items: [{ kind: "task", id: t.id, title: t.title }] }, { exclude: ["tasks"] }),
    "divider",
    { label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("Del"), onSelect: () => removeTask(t) },
  ];
}

/** Aufgaben als Text/Link für die System-Zwischenablage (Teams, Mail, Word) */
export function describeTasks(s: State, ids: ID[]): ClipText | null {
  const tasks = ids.map((id) => s.tasks.find((t) => t.id === id && !t.deleted)).filter((t): t is Task => !!t);
  if (!tasks.length) return null;
  const line = (t: Task) => [t.title, t.due ? tr("tasks.due3", { join: t.due.split("-").reverse().join(".") }) : null].filter(Boolean).join(" · ");
  return {
    label: tasks.length === 1 ? tr("common.task") : tr("tasks.tasks", { count: tasks.length }),
    text: tasks.map((t) => `${line(t)}\n${objectLink(s, "task", t.id)}`).join("\n\n"),
    html: tasks.map((t) => objectLinkHtml(s, "task", t.id, line(t))).join("<br>"),
  };
}

/** Duplizieren (Strg D, Menü): Kopie direkt unter dem Original; `open` öffnet die Kopie */
export function duplicateTasks(ids: ID[], open: boolean) {
  const created: ID[] = [];
  mutate(ids.length === 1 ? tr("tasks.taskDuplicated") : tr("tasks.tasksDuplicated", { count: ids.length }), (d) => {
    for (const id of ids) {
      const c = duplicateTask(d, id);
      if (c) created.push(c);
    }
  });
  if (!created.length) return;
  if (open) selectItem(created[0]!);
  else requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-clip-kind="task"][data-clip-id="${CSS.escape(created[0]!)}"]`)?.focus());
  toast(created.length === 1 ? tr("tasks.taskDuplicated") : tr("tasks.tasksDuplicated", { count: created.length }), { label: tr("common.undo"), run: undoThis() });
}

/** Erfasste Zeit + Play/Pause; tickt nur, wenn die Tätigkeit läuft */
export function TimePlay({ s, task, compact }: { s: State; task: Task; compact?: boolean }) {
  const running = isRunning(s, task.id);
  const done = isCompleted(s, task);
  return (
    <span className={`tk-time${running ? " is-running" : ""}`}>
      {running ? <RunningTime s={s} taskId={task.id} /> : <StaticTime s={s} taskId={task.id} compact={compact} />}
      <IconBtn
        small
        className={`tk-play${running ? " is-running" : ""}`}
        label={running ? tr("common.pauseActivity") : done ? tr("common.completed") : tr("common.startActivity")}
        disabled={done && !running}
        icon={running ? <Pause size={13} /> : <Play size={13} />}
        onClick={(e) => {
          e.stopPropagation();
          togglePlay(s, task);
        }}
      />
    </span>
  );
}

/** Läuft weiter, bleibt aber als Dauer lesbar („18:41 h“), nicht als Uhrzeit */
function RunningTime({ s, taskId }: { s: State; taskId: ID }) {
  const now = useNow(1000);
  return <span className="app-num">{fmtDuration(trackedTime(s, { taskId }, now))}</span>;
}

function StaticTime({ s, taskId, compact }: { s: State; taskId: ID; compact?: boolean }) {
  const ms = trackedTime(s, { taskId });
  if (!ms) return compact ? null : <span className="app-muted">–</span>;
  return <span className="app-num">{fmtDuration(ms)}</span>;
}
