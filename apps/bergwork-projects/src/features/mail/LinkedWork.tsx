// Was aus dieser Mail-Konversation entstanden ist („Mail → Termin“, „Mail → Aufgabe“): sichtbar im Lesebereich, Klick
// führt hin. Rückmeldung 20.11.: die Mail ist erledigt, die Arbeit läuft im Termin bzw. in der Aufgabe weiter.

import { CalendarDays, CheckSquare } from "../../ui/icons";
import type { ID, State } from "../../domain/types";
import { fmtDate, fmtTime } from "../../domain/dates";
import { eventDone } from "../../domain/recurrence";
import { navigate } from "../../store/nav";
import { t } from "../../i18n";

export function LinkedWork({ s, conversationId }: { s: State; conversationId: ID }) {
  const events = s.events.filter((e) => e.fromConversation === conversationId);
  const tasks = s.tasks.filter((x) => !x.deleted && x.attachments?.some((a) => a.conversationId === conversationId));
  if (!events.length && !tasks.length) return null;
  return (
    <div className="ml-linked" aria-label={t("termine.linkedWork")}>
      {events.map((e) => (
        <button key={e.id} type="button" className={`app-tag is-outline ml-linked-item${eventDone(e) ? " is-done" : ""}`} data-tip={t("termine.openEvent")} onClick={() => navigate({ scope: "personal", tab: "calendar", item: e.id })}>
          <CalendarDays size={12} />
          <span className="app-ellipsis">
            {e.title} · {fmtDate(e.start, { weekday: true })}
            {e.allDay ? "" : ` ${fmtTime(e.start)}`}
          </span>
        </button>
      ))}
      {tasks.map((x) => (
        <button key={x.id} type="button" className={`app-tag is-outline ml-linked-item${x.completedAt ? " is-done" : ""}`} data-tip={t("termine.openTask")} onClick={() => navigate({ projectId: x.projectId, tab: "tasks", item: x.id })}>
          <CheckSquare size={12} />
          <span className="app-ellipsis">{x.title}</span>
        </button>
      ))}
    </div>
  );
}
