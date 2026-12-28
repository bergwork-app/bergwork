// Untere Leiste über die ganze Breite: links Arbeitszeit (Einstempeln), rechts aktuelle Tätigkeit.

import { CalendarDays, ChevronUp, Pause, Play, Square } from "../ui/icons";
import { mutate, peekSection, useStateOf } from "../store/store";
import { navigate } from "../store/nav";
import { clockIn, clockOut, forgottenClockOut, firstStart, intervalDuration, openActivity, openWork, pauseActivity, pauseWork, startActivity, stopActivity, workStatus, workTotal } from "../domain/time";
import { fmtClock, fmtDate, fmtTime, startOfDay } from "../domain/dates";
import { scheduleOf } from "../domain/regional";
import { useState } from "react";
import { bucketOf, isActionable, project } from "../domain/selectors";
import { IconBtn, ProjectIcon, useMobile, useNow } from "../ui/primitives";
import { statusIconEl } from "../ui/statusIcons";
import { useMenu, type MenuEntry } from "../ui/menu";
import { toast } from "../store/ui";
import { openProjectPick } from "../store/projectPick";
import { t as tr } from "../i18n";
import { countsFor } from "../domain/responsibility";

export function TimeBar() {
  // Tätigkeiten nach dem Start erst, wenn sie geparst sind (bis dahin laufende Tätigkeit aus dem Auszug, domain/digest.ts)
  const s = useStateOf((x) => [x.work, peekSection(x, "activities"), openActivity(x), x.tasks, x.buckets, x.projects, x.timerMemory, x.me, x.setup, x.personalSetup]);
  const now = useNow(1000);
  const mobile = useMobile();
  const menu = useMenu();
  const workMenu = useMenu();
  const status = workStatus(s, now);
  const work = openWork(s);
  const act = openActivity(s);
  const today = startOfDay(now);
  const total = workTotal(s, today, new Date(today.getTime() + 86_400_000), now);
  const first = firstStart(s, now);
  const p = project(s, act?.projectId ?? s.timerMemory?.projectId);
  const task = s.tasks.find((t) => t.id === (act ? act.taskId : s.timerMemory?.taskId));

  const opt = { undoable: false } as const;
  // Ausstempeln vergessen: seit einem früheren Tag eingestempelt → nachfragen statt still weiterzählen
  const [kept, setKept] = useState<string | null>(null);
  const forgotten = forgottenClockOut(s, now, scheduleOf(s).end);
  const askForgotten = forgotten && forgotten.work.id !== kept ? forgotten : null;
  const forgottenEntries = (): MenuEntry[] =>
    askForgotten
      ? [
          { label: tr("termine.clockOutAt", { day: fmtDate(askForgotten.suggestion, { weekday: true }), time: fmtTime(askForgotten.suggestion) }), icon: <Square size={14} />, onSelect: () => (mutate(tr("shell.clockedOut"), (d) => clockOut(d, askForgotten.suggestion), opt), toast(tr("termine.clockedOutLater"))) },
          { label: tr("termine.clockOutNow"), onSelect: () => mutate(tr("shell.clockedOut"), (d) => clockOut(d), opt) },
          { label: tr("termine.keepRunning"), onSelect: () => setKept(askForgotten.work.id) },
          "divider",
          { label: tr("shell.workingTimeInTheCalendar"), icon: <CalendarDays size={16} />, onSelect: () => navigate({ scope: "personal", tab: "calendar", item: askForgotten.work.id }) },
        ]
      : [];

  // Tätigkeit wählen: gemeinsame Projektwahl (Tippsuche, Vorschlag „Termin läuft gerade“, Zuletzt), danach die eigenen
  // Aufgaben des Projekts als Menü am Knopf (ohne Aufgaben startet „Projekt allgemein“ sofort)
  const taskEntries = (projectId: string): MenuEntry[] => {
    const tasks = s.tasks.filter((t) => t.projectId === projectId && !t.deleted && countsFor(s, t) && isActionable(s, t));
    return [
      { label: tr("common.projectGeneral"), onSelect: () => mutate(tr("common.activityStarted"), (d) => startActivity(d, projectId), opt) },
      ...(tasks.length ? (["divider"] as MenuEntry[]) : []),
      ...tasks.map((t) => ({ label: t.title, icon: statusIconEl(bucketOf(s, t) ?? { kind: "open" }, 15), checked: act?.taskId === t.id ? true : undefined, onSelect: () => mutate(tr("common.activityStarted"), (d) => startActivity(d, projectId, t.id), opt) })),
    ];
  };
  const pickActivity = () =>
    openProjectPick({
      title: tr("shell.chooseActivity"),
      current: act?.projectId ?? null,
      suggestion: "event",
      clear: act ? { label: tr("shell.stopActivity"), run: () => mutate(tr("common.activityStopped"), (d) => stopActivity(d), opt) } : undefined,
      onPick: (id) => {
        const entries = taskEntries(id);
        const anchor = document.querySelector<HTMLElement>(".timebar .activity-pick");
        if (entries.length > 1 && anchor) setTimeout(() => menu.openBelow(anchor, entries, tr("shell.chooseActivity")));
        else mutate(tr("common.activityStarted"), (d) => startActivity(d, id), opt);
      },
    });

  // Rechtsklick: dieselben Befehle wie die Knöpfe (Arbeitszeit links, Tätigkeit rechts) plus „Im Kalender“
  const workEntries = (): MenuEntry[] => [
    status === "working"
      ? { label: tr("common.break"), icon: <Pause size={16} />, onSelect: () => mutate(tr("common.break"), (d) => pauseWork(d), opt) }
      : { label: status === "paused" ? tr("shell.resumeWork") : tr("shell.clockIn"), icon: <Play size={16} />, onSelect: () => mutate(tr("shell.clockedIn"), (d) => clockIn(d), opt) },
    { label: tr("shell.clockOut"), icon: <Square size={14} />, disabled: status === "out", onSelect: () => mutate(tr("shell.clockedOut"), (d) => clockOut(d), opt) },
    "divider",
    { label: tr("shell.workingTimeInTheCalendar"), icon: <CalendarDays size={16} />, onSelect: () => navigate({ scope: "personal", tab: "calendar" }) },
  ];
  const activityEntries = (): MenuEntry[] => [
    act ? { label: tr("common.pauseActivity"), icon: <Pause size={16} />, onSelect: () => mutate(tr("common.activityPaused"), (d) => pauseActivity(d), opt) } : s.timerMemory ? { label: tr("shell.resumeActivity"), icon: <Play size={16} />, onSelect: () => mutate(tr("shell.activityResumed"), (d) => startActivity(d, d.timerMemory!.projectId, d.timerMemory!.taskId), opt) } : null,
    (act || s.timerMemory) && { label: tr("shell.stopActivity"), icon: <Square size={14} />, onSelect: () => mutate(tr("common.activityStopped"), (d) => stopActivity(d), opt) },
    p && { label: tr("shell.goToProject"), onSelect: () => navigate({ projectId: p.id, tab: "tasks", item: task?.id ?? null }) },
    "divider",
    { label: tr("shell.chooseActivity"), opens: true, onSelect: pickActivity },
  ];

  return (
    <footer className="timebar" aria-label={tr("shell.timeTracking")}>
      <div className={`timebar-work is-${status}`} onContextMenu={(e) => workMenu.openAt(e, workEntries(), tr("common.workingTime"))}>
        {mobile ? (
          <button
            type="button"
            className="work-mobile"
            aria-label={tr("common.workingTime")}
            onClick={(e) =>
              workMenu.openBelow(
                e.currentTarget,
                [
                  ...(askForgotten ? [...forgottenEntries(), "divider" as const] : []),
                  status === "working"
                    ? { label: tr("common.break"), icon: <Pause size={16} />, onSelect: () => mutate(tr("common.break"), (d) => pauseWork(d), opt) }
                    : { label: status === "paused" ? tr("shell.resumeWork") : tr("shell.clockIn"), icon: <Play size={16} />, onSelect: () => mutate(tr("shell.clockedIn"), (d) => clockIn(d), opt) },
                  { label: tr("shell.clockOut"), icon: <Square size={14} />, disabled: status === "out", onSelect: () => mutate(tr("shell.clockedOut"), (d) => clockOut(d), opt) },
                ],
                tr("common.workingTime"),
              )
            }
          >
            <span className="time-dot" aria-hidden />
            <span className="work-mobile-label">{status === "working" ? tr("common.workingTime") : status === "paused" ? tr("common.break") : tr("shell.clockedOut")}</span>
            <span className="time-value app-num">{fmtClock(total)}</span>
          </button>
        ) : (
          <>
            <span className="time-dot" aria-hidden />
            <div className="time-text">
              {askForgotten ? (
                <button type="button" className="time-label time-forgot" onClick={(e) => workMenu.openBelow(e.currentTarget, forgottenEntries(), tr("termine.forgotTitle"))}>
                  {tr("termine.forgot", { day: fmtDate(askForgotten.work.start, { weekday: true }), time: fmtTime(askForgotten.work.start) })}
                </button>
              ) : (
                <span className="time-label">{status === "working" ? (first ? tr("shell.since", { time: fmtTime(first) }) : tr("shell.clockedIn")) : status === "paused" ? tr("common.break") : tr("shell.clockedOut")}</span>
              )}
              <span className="time-value app-num" data-tip={work ? tr("shell.currentSegmentSince", { time: fmtTime(work.start) }) : undefined}>{fmtClock(total)}</span>
            </div>
            <span className="titlebar-spacer" />
            {status === "working" ? (
              <IconBtn label={tr("common.break")} icon={<Pause size={16} />} onClick={() => mutate(tr("common.break"), (d) => pauseWork(d), opt)} />
            ) : (
              <IconBtn label={status === "paused" ? tr("shell.resumeWork") : tr("shell.clockIn")} icon={<Play size={16} />} className="is-go" onClick={() => mutate(tr("shell.clockedIn"), (d) => clockIn(d), opt)} />
            )}
            <IconBtn
              label={tr("shell.clockOut")}
              icon={<Square size={14} />}
              disabled={status === "out"}
              onClick={() => {
                mutate(tr("shell.clockedOut"), (d) => clockOut(d), opt);
                toast(tr("shell.clockedOutTimeIsIn"));
              }}
            />
          </>
        )}
        {workMenu.element}
      </div>
      <div className={`timebar-activity${act ? " is-running" : ""}`} onContextMenu={(e) => menu.openAt(e, activityEntries(), tr("common.activity"))}>
        {act || s.timerMemory ? (
          <button type="button" className="activity-target" onClick={() => p && navigate({ projectId: p.id, tab: "tasks", item: task?.id ?? null })} data-tip={tr("shell.goToProject")}>
            {p && <ProjectIcon project={p} size={16} />}
            <span className="app-ellipsis">
              <span className="activity-project">{p?.name}</span>
              {task && <span className="activity-task"> › {task.title}</span>}
            </span>
          </button>
        ) : (
          <span className="activity-none">{tr("shell.noActivity")}</span>
        )}
        {act && <span className="time-value app-num">{fmtClock(intervalDuration(act, now))}</span>}
        <span className="titlebar-spacer" />
        {act ? (
          <>
            <IconBtn label={tr("common.pauseActivity")} icon={<Pause size={16} />} onClick={() => mutate(tr("common.activityPaused"), (d) => pauseActivity(d), opt)} />
            {!mobile && <IconBtn label={tr("shell.stopActivity")} icon={<Square size={14} />} onClick={() => mutate(tr("common.activityStopped"), (d) => stopActivity(d), opt)} />}
          </>
        ) : s.timerMemory ? (
          <>
            <IconBtn label={tr("shell.resumeActivity")} icon={<Play size={16} />} className="is-go" onClick={() => mutate(tr("shell.activityResumed"), (d) => startActivity(d, d.timerMemory!.projectId, d.timerMemory!.taskId), opt)} />
            {!mobile && <IconBtn label={tr("shell.stopActivity")} icon={<Square size={14} />} onClick={() => mutate(tr("common.activityStopped"), (d) => stopActivity(d), opt)} />}
          </>
        ) : null}
        <IconBtn className="activity-pick" label={tr("shell.chooseActivity")} icon={<ChevronUp size={16} />} expanded={menu.isOpen} onClick={pickActivity} />
        {menu.element}
      </div>
    </footer>
  );
}
