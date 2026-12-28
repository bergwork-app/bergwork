// Aufgabe lang drücken am Handy (Handy-Etappe 2, Rückmeldung 21.11.): loslassen öffnet dieses Blatt – oben Titel, Projekt
// und Status, vier Schnellaktionen (Erledigt, Fällig, Zuweisen, Tätigkeit), darunter „Verschieben nach“ als Statusliste
// mit Grundart und Haken (Ersatz fürs Ziehen über Spalten, die man am Handy nicht sieht), am Ende „Alle Aktionen …“.
// Nachgeladen.

import { ActionSheet, type ActionItem } from "@bergwork/schliff/touch/ActionSheet";
import { CalendarDays, CircleCheck, MoreHorizontal, Pause, Play, RotateCcw, UserPlus } from "../../ui/icons";
import { getState, useAppState } from "../../store/store";
import { bucketOf, bucketsOf, isCompleted, project } from "../../domain/selectors";
import { kindLabel } from "../../domain/status";
import { statusIconEl } from "../../ui/statusIcons";
import { ProjectIcon } from "../../ui/primitives";
import { toActionItems } from "../../ui/menuSheet";
import { isRunning, moveToBucket, taskMenu, toggleDone, togglePlay } from "./actions";
import type { ID } from "../../domain/types";
import { t } from "../../i18n";
import "../../i18n/mobil";

export default function TaskSheet(props: { id: ID; onOpen: () => void; onClose: () => void }) {
  const s = useAppState();
  const task = s.tasks.find((x) => x.id === props.id && !x.deleted);
  if (!task) return null;
  const p = project(s, task.projectId);
  const bucket = bucketOf(s, task);
  const done = isCompleted(s, task);
  const running = isRunning(s, task.id);
  const all = t("mobil.allActions");
  // „Alle Aktionen“: das ganze Kartenmenü (ohne Verschieben – steht oben), als Unterseite
  const menu = taskMenu(getState(), task, { onOpen: props.onOpen }).filter((e) => !(e && e !== "divider" && e.label === t("tasks.moveTo")));

  const quick = (label: string, icon: JSX.Element, run: () => void, on = false) => (
    <button type="button" className={`tk-sq${on ? " is-on" : ""}`} onClick={run}>
      {icon}
      <span>{label}</span>
    </button>
  );
  const head = (go: (path: string[]) => void) => (
    <div className="tk-sheet-head">
      <h2 className="tk-sheet-title">{task.title || t("common.task")}</h2>
      <div className="tk-sheet-sub">
        {p && <ProjectIcon project={p} size={13} />}
        <span className="app-ellipsis">{[p?.name, bucket?.name].filter(Boolean).join(" · ")}</span>
      </div>
      <div className="tk-sq-row">
        {quick(done ? t("tasks.reopen") : t("common.done2"), done ? <RotateCcw size={20} /> : <CircleCheck size={20} />, () => (props.onClose(), toggleDone(getState(), task)), done)}
        {quick(t("mobil.due"), <CalendarDays size={20} />, () => go([all, t("common.dueDate")]))}
        {quick(t("mobil.assign"), <UserPlus size={20} />, () => go([all, t("common.assign2")]))}
        {quick(t("mobil.activity"), running ? <Pause size={20} /> : <Play size={20} />, () => (props.onClose(), togglePlay(getState(), task)), running)}
      </div>
    </div>
  );
  const items: ActionItem[] = [
    { heading: t("mobil.moveTo") },
    ...bucketsOf(s, task.projectId).map(
      (b): ActionItem => ({ label: b.name, icon: statusIconEl(b, 18), aside: kindLabel(b.kind, s), checked: b.id === task.bucketId ? true : undefined, onSelect: () => b.id !== task.bucketId && moveToBucket(task, b) }),
    ),
    "divider",
    { label: all, icon: <MoreHorizontal size={16} />, items: toActionItems(menu) },
  ];
  return <ActionSheet title={task.title || t("common.task")} head={head} items={items} onClose={props.onClose} backLabel={t("common.back")} />;
}
