// Handy-App: Erinnerungen vorab beim System planen. Android hält die App im Hintergrund an, ein Zeitgeber in der Seite
// (reminderWatch.ts) meldet dann nichts – deshalb plant die App die nächsten zwei Wochen als geplante
// Benachrichtigungen (src-tauri/src/mobile.rs `reminders_schedule`) und ersetzt sie bei jeder Änderung. Kein
// Push-Server: Was erst später in Microsoft 365 entsteht, kommt mit dem nächsten Öffnen dazu.
//
// - Aufgaben-Erinnerungen, die berg:work selbst meldet (wie am Desktop, domain/task-reminders.ts) – immer.
// - Termin-Erinnerungen (`reminderMin` aus Outlook) – nur mit „Erinnerung an Termine“ (sonst doppelt mit der
//   Outlook-App).
// - Fällige Aufgaben: um 8 Uhr eine Sammelmeldung je Tag – nur mit „Fällige Aufgaben am Morgen“.
//
// Antippen öffnet die App am Ziel (Aufgabe, Termin, Aufgabenliste): Das System gibt nur die Kennung zurück, das Ziel
// merkt sich die Seite beim Planen (platform/notify.ts `rememberTargets`/`openTapped`).

import type { ID, State } from "../../domain/types";
import { concerns, dueReminders } from "../../domain/task-reminders";
import { isOpenTask } from "../../domain/selectors";
import { expandEvent } from "../../domain/calendar-series";
import { fmtTime } from "../../domain/dates";
import { getState, onStateChange } from "../../store/store";
import { platform } from "../../platform";
import { notifyId, notifyPermission, openTapped, rememberTargets } from "../../platform/notify";
import { appLog, errorText } from "../../platform/applog";
import { t } from "../../i18n";
import "../../i18n/einrichtung";

/** so weit voraus planen */
export const HORIZON_MS = 14 * 24 * 3600_000;
/** höchstens so viele geplante Meldungen (Android begrenzt Wecker je App auf 500) */
export const MAX_PLANNED = 64;
/** Sammelmeldung „heute fällig“ um diese Stunde (Ortszeit) */
const DUE_HOUR = 8;
const ASKED = "bergwork-projects:notify-asked";

export interface PlannedNotice {
  id: number;
  at: number;
  title: string;
  body: string;
  /** Ziel in der App beim Antippen (Hash-Pfad) */
  href: string;
}

/** Fälligkeit `YYYY-MM-DD` (oder ISO) → Tag in Ortszeit um `hour` Uhr */
function dueAt(due: string, hour: number): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(due);
  if (!m) return NaN;
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), hour, 0, 0, 0).getTime();
}

/** Aufgabe öffnen (wie der Link „Kopieren“ in tasks/actions.tsx) */
export const taskHref = (projectId: ID | undefined, id: ID) => `${projectId ? `#/project/${projectId}` : "#/personal"}/tasks?item=${encodeURIComponent(id)}`;

const clip = (s: string, n = 140) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** Was in (now, now + Horizont] gemeldet werden soll – rein, für Tests */
export function plannedNotices(s: State, now: number, me: ID = s.me): PlannedNotice[] {
  if (!s.signedIn) return [];
  // Schalter direkt (nicht domain/notify: der Chunk-Name landete sonst im Startpfad, Bundle-Budget)
  const on = s.personalSetup?.[me]?.notify ?? {};
  const to = now + HORIZON_MS;
  const out: PlannedNotice[] = [];
  for (const task of dueReminders(s, now, to, me)) {
    out.push({ id: notifyId(`bergwork-reminder-${task.id}`), at: new Date(task.reminder!).getTime(), title: t("tasks.selfReminder.title"), body: task.title, href: taskHref(task.projectId, task.id) });
  }
  if (on.events) {
    // Vorkommen, deren Beginn bis Horizont + längste übliche Vorlaufzeit (1 Woche) liegt
    const from = new Date(now), until = new Date(to + 7 * 24 * 3600_000);
    for (const master of s.events) {
      // „Keine“ (ältere Stände: -1) meldet nichts (#424 Fund 6)
      if (master.reminderMin == null || master.reminderMin < 0 || master.response === "declined") continue;
      if (master.ownerId !== me && !master.attendeeIds.includes(me)) continue;
      for (const e of expandEvent(master, from, until)) {
        const at = new Date(e.start).getTime() - master.reminderMin * 60_000;
        if (!(at > now && at <= to)) continue;
        const body = [e.title, e.location].filter(Boolean).join(" · ");
        out.push({ id: notifyId(`bergwork-event-${e.id}`), at, title: e.allDay ? t("android.eventAllDay") : t("android.eventTitle", { time: fmtTime(e.start) }), body: clip(body), href: `${master.projectId ? `#/project/${master.projectId}` : "#/personal"}/calendar?item=${encodeURIComponent(e.id)}` });
      }
    }
  }
  if (on.due) {
    const byDay = new Map<number, string[]>();
    for (const task of s.tasks) {
      if (!task.due || task.deleted || !isOpenTask(s, task) || !concerns(s, task, me)) continue;
      const at = dueAt(task.due, DUE_HOUR);
      if (!(at > now && at <= to)) continue;
      byDay.set(at, [...(byDay.get(at) ?? []), task.title]);
    }
    for (const [at, titles] of byDay) {
      out.push({ id: notifyId(`bergwork-due-${new Date(at).toDateString()}`), at, title: t("android.dueTitle", { count: titles.length }), body: clip(titles.join(", ")), href: "#/personal/tasks" });
    }
  }
  return out.sort((a, b) => a.at - b.at).slice(0, MAX_PLANNED);
}

/** Ziel einer angetippten Erinnerung aus dem Zustand (dieselben Kennungen wie beim Planen; bis 2 Tage zurück) */
export function tappedTarget(id: number, s: State = getState(), now = Date.now()): string | null {
  return plannedNotices(s, now - 2 * 24 * 3600_000).find((n) => n.id === id)?.href ?? null;
}

let stop: (() => void) | null = null;

/** Nur in der Handy-App (platform.notifications); plant neu, sobald sich etwas ändert (gebündelt) */
export function startMobileReminders(now: () => number = Date.now): void {
  const native = platform.notifications;
  if (stop || !native) return;
  let last = "";
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    const items = plannedNotices(getState(), now());
    const sig = JSON.stringify(items);
    if (sig === last) return;
    last = sig;
    // Einmal fragen, sobald es etwas zu melden gibt (Android 13+: Systemdialog); danach entscheidet das System
    if (items.length && !asked()) {
      markAsked();
      await notifyPermission(true);
    }
    rememberTargets(items);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    await native.schedule(items.map(({ href: _, ...n }) => n)).catch((e: unknown) => appLog("warn", "notify", `Erinnerungen nicht geplant: ${errorText(e)}`));
  };
  const kick = () => {
    clearTimeout(timer);
    timer = setTimeout(() => void run(), 3000);
  };
  const off = onStateChange(kick);
  // Angetippte Meldung: beim Start (Kaltstart über die Meldung) und bei jeder Rückkehr in die App
  const open = () => void openTapped(tappedTarget);
  const onVisible = () => document.visibilityState === "visible" && open();
  document.addEventListener("visibilitychange", onVisible);
  open();
  // Täglich nachplanen, falls die App lange offen bleibt (Horizont rückt weiter)
  const daily = setInterval(() => void run(), 6 * 3600_000);
  void run();
  stop = () => {
    off();
    document.removeEventListener("visibilitychange", onVisible);
    clearTimeout(timer);
    clearInterval(daily);
  };
}

export function stopMobileReminders(): void {
  stop?.();
  stop = null;
}

function asked(): boolean {
  try {
    return localStorage.getItem(ASKED) === "1";
  } catch {
    return false;
  }
}

function markAsked() {
  try {
    localStorage.setItem(ASKED, "1");
  } catch {
    /* ohne Speicher: beim nächsten Start noch einmal fragen */
  }
}
