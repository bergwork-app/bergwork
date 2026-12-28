// Zeitgeber für Aufgaben-Erinnerungen, die berg:work selbst meldet (domain/task-reminders.ts, Audit Aufgaben P2 #6):
// alle 30 s prüfen, fällige Erinnerung als Hinweis in der App („Öffnen“) und – wenn Benachrichtigungen erlaubt sind – als
// Systembenachrichtigung. Was fällig wurde, während die App zu war (bis 24 h), meldet sie beim nächsten Start einmal.

import { getState } from "../../store/store";
import { toast } from "../../store/ui";
import { dueReminders } from "../../domain/task-reminders";
import { t } from "../../i18n";
import { platform } from "../../platform";

const KEY = "bergwork-projects:reminders-checked";
const TICK = 30_000;
const CATCH_UP = 24 * 3600_000;
let timer: ReturnType<typeof setInterval> | undefined;

function readChecked(now: number): number {
  try {
    const v = Number(localStorage.getItem(KEY));
    return Number.isFinite(v) && v > 0 ? Math.max(v, now - CATCH_UP) : now;
  } catch {
    return now;
  }
}

function writeChecked(at: number) {
  try {
    localStorage.setItem(KEY, String(at));
  } catch {
    /* ohne Speicher: nur diese Sitzung */
  }
}

export function startReminders(now: () => number = Date.now): void {
  if (timer) return;
  // Handy-App: dieselben und weitere Erinnerungen vorab beim System planen (die App läuft im Hintergrund nicht);
  // von hier nachgeladen, damit der Startpfad keinen weiteren Chunk-Namen trägt (Bundle-Budget)
  if (platform.caps.mobile && platform.notifications) void import("./mobileReminders").then((m) => m.startMobileReminders(now));
  let checked = readChecked(now());
  const tick = () => {
    const at = now();
    const s = getState();
    const due = s.signedIn ? dueReminders(s, checked, at) : [];
    checked = at;
    writeChecked(at);
    for (const task of due) {
      const href = `#/project/${task.projectId}/tasks?item=${encodeURIComponent(task.id)}`;
      toast(t("tasks.selfReminder.due", { title: task.title }), { label: t("common.open2"), run: () => void (location.hash = href) });
      // Handy: die Systemmeldung ist schon beim System geplant (mobileReminders.ts) – hier nur der Hinweis in der App
      if (!platform.caps.mobile) void import("../../platform/notify").then((m) => m.systemNotify({ tag: `bergwork-reminder-${task.id}`, title: t("tasks.selfReminder.title"), body: task.title, href }));
    }
  };
  tick();
  timer = setInterval(tick, TICK);
}

export function stopReminders(): void {
  clearInterval(timer);
  timer = undefined;
}
