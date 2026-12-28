// Grund der Gruppe in Worten: `personalWhy` (domain/selectors.ts) für den Tooltip der Projektzeile, den Eintrag
// „Warum hier“ im Projektmenü (Klick führt zur Ursache) und das Protokoll der Gruppenwechsel (graph/teamlog-state.ts).
// Nicht im Startpfad: die Projektleiste lädt es nach dem ersten Bild nach (shell/sidebarExtras.ts, Budget
// scripts/bundle-budget.mjs); das Protokoll liegt ohnehin in einem nachgeladenen Chunk.

import type { ID, State } from "./types";
import { kindLabel } from "./status";
import { fmtTime } from "./dates";
import { t as tr } from "../i18n";
import { bucketOf, nextEventOf, openEventsOf, personalWhy, type GroupWhy } from "./selectors";

const titleOf = (s: State, id: ID | undefined) => (id ? s.tasks.find((x) => x.id === id)?.title : undefined);
const bucketName = (s: State, id: ID) => s.buckets.find((b) => b.id === id)?.name ?? kindLabel("waiting", s);

/** Wann ein Termin ist: heute nur die Uhrzeit, sonst Datum und Uhrzeit */
function when(start: string, allDay: boolean | undefined, now: Date): string {
  const d = new Date(start);
  const today = d.toDateString() === now.toDateString();
  const day = today ? tr("whyGroup.today") : d.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  return allDay ? day : `${day} ${fmtTime(d)}`;
}

/** Satz für den Tooltip der Projektzeile, z. B. „Aktiv: 1 offene Mail“, „Wartet: alles in „Beim Kunden““ */
export function whyText(s: State, projectId: ID, why: GroupWhy = personalWhy(s, projectId), now = new Date()): string {
  switch (why.why) {
    case "clock": {
      const title = titleOf(s, why.taskId);
      return title ? tr("whyGroup.clockTask", { title }) : tr("whyGroup.clock");
    }
    case "tasks":
      return why.n === 1 ? tr("whyGroup.task", { title: titleOf(s, why.taskId) ?? "" }) : tr("whyGroup.tasks", { count: why.n });
    case "new":
      return why.n === 1 ? tr("whyGroup.newTask", { title: titleOf(s, why.taskId) ?? "" }) : tr("whyGroup.newTasks", { count: why.n });
    case "open": {
      const task = s.tasks.find((x) => x.id === why.taskId);
      const status = task ? bucketOf(s, task)?.name : undefined;
      return tr("whyGroup.open", { count: why.n, status: status ?? "" });
    }
    case "mails":
      return tr("whyGroup.mails", { count: why.n });
    case "event": {
      const e = openEventsOf(s, projectId, "personal", now)[0];
      return e ? tr("whyGroup.event", { when: when(e.start, e.allDay, now), title: e.title }) : tr("whyGroup.eventToday");
    }
    case "planned": {
      const e = nextEventOf(s, projectId, now);
      return e ? tr("whyGroup.planned", { when: when(e.start, e.allDay, now), title: e.title }) : tr("shell.planned");
    }
    case "parked":
      return tr("whyGroup.parked", { status: bucketName(s, why.bucketId) });
    case "nothing":
      return tr("whyGroup.nothing");
    case "past":
      return tr("whyGroup.past");
    case "manual":
      return tr("whyGroup.manual");
    case "none":
      return tr("whyGroup.none");
    case "start":
      return tr("whyGroup.start");
  }
}

/** Wohin ein Klick auf den Grund führt: Reiter und ausgewähltes Objekt im Projekt (null = nirgends hin) */
export function whyTarget(why: GroupWhy): { tab: "tasks" | "mail" | "calendar"; item: ID | null } | null {
  switch (why.why) {
    case "clock":
      return why.taskId ? { tab: "tasks", item: why.taskId } : null;
    case "tasks":
    case "new":
    case "open":
      return { tab: "tasks", item: why.taskId };
    case "mails":
      return { tab: "mail", item: why.conversationId };
    case "event":
    case "planned":
      return { tab: "calendar", item: null };
    case "parked":
      return { tab: "tasks", item: null };
    default:
      return null;
  }
}

// i18n-ignore-start (Protokolltexte, nicht für Nutzer)
/** Kurze Fassung fürs Protokoll: nur Art, Zahlen und gekürzte IDs, keine Namen oder Inhalte (und keine Klammern: die Zeile setzt sie selbst) */
export function whyLog(why: GroupWhy, short: (id: string | undefined) => string): string {
  switch (why.why) {
    case "clock":
      return why.taskId ? `Uhr läuft an Aufgabe ${short(why.taskId)}` : "Uhr läuft";
    case "tasks":
      return `eigene offene Aufgaben ${why.n}, erste ${short(why.taskId)}`;
    case "new":
      return `heute selbst angelegt ohne Zuständige ${why.n}, erste ${short(why.taskId)}`;
    case "open":
      return `eigene offen, nicht handlungsfähig ${why.n}, erste ${short(why.taskId)}`;
    case "mails":
      return `offene Mails ${why.n}`;
    case "event":
      return "eigener Termin zählt jetzt";
    case "planned":
      return "nur spätere eigene Termine";
    case "parked":
      return `eigene offen ${why.n}, alle wartend, Status ${short(why.bucketId)}`;
    case "nothing":
      return "nichts offen";
    case "past":
      return "nur frühere eigene Termine";
    case "manual":
      return "von Hand erledigt";
    case "none":
      return "nicht beteiligt";
    case "start":
      return "Startauszug";
  }
}
// i18n-ignore-end
