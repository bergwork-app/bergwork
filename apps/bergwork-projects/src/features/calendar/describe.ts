// Termine als Text/Link für die System-Zwischenablage (Teams, Mail, Word).

import type { CalendarEvent, ID, State } from "../../domain/types";
import { eventById } from "../../domain/calendar-series";
import { fmtDate, fmtTime } from "../../domain/dates";
import { objectLink, objectLinkHtml, type ClipText } from "../../ui/clipboard";
import { t } from "../../i18n";

export function describeEvents(s: State, ids: ID[], _projectId: ID | null): ClipText | null {
  const events = ids.map((id) => eventById(s, id)).filter((e): e is CalendarEvent => !!e);
  if (!events.length) return null;
  const when = (e: CalendarEvent) =>
    e.allDay ? t("calendar.allDay2", { date: fmtDate(e.start, { weekday: true, year: true }) }) : `${fmtDate(e.start, { weekday: true, year: true })}, ${fmtTime(e.start)}${e.end > e.start ? `–${fmtTime(e.end)}` : ""}`;
  const link = (e: CalendarEvent) => objectLink(s, "event", e.id);
  const lines = (e: CalendarEvent) => [e.title, when(e), e.location ? t("calendar.location", { location: e.location }) : null].filter(Boolean).join("\n");
  return {
    label: events.length === 1 ? t("common.event") : t("calendar.events", { count: events.length }),
    text: events.map((e) => `${lines(e)}\n${link(e)}`).join("\n\n"),
    html: events.map((e) => `${objectLinkHtml(s, "event", e.id, e.title)}<br>${when(e)}${e.location ? t("calendar.brLocation", { replace: e.location.replace(/</g, "&lt;") }) : ""}`).join("<br><br>"),
  };
}
