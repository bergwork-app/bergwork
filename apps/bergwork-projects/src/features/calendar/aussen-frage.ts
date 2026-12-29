// Rückfrage vor Einladung, Aktualisierung oder Absage an Teilnehmer (domain/aussen.ts, graph/sync.ts decideAussen):
// wie Outlook „Absage an 3 Teilnehmer senden?“ mit „Senden“ / „Nicht senden“.

import type { CalendarEvent } from "../../domain/types";
import { describeRecurrence } from "../../domain/calendar-series";
import { fmtEventRange } from "../../domain/dates";
import type { AussenEmpfaenger, AussenFrage } from "../../domain/aussen";
import { t as tr } from "../../i18n";
import "../../i18n/aussen";
import "../../i18n/ansichten";
import { confirmAction, toast } from "../../store/ui";

function inhalt(e: Partial<CalendarEvent>): string {
  const antwort =
    e.response === "accepted"
      ? tr("calendar.accept")
      : e.response === "declined"
        ? tr("calendar.decline")
        : e.response === "tentative"
          ? tr("calendar.tentative")
          : "";
  return [
    antwort,
    e.title,
    e.start && e.end && fmtEventRange(e.start, e.end, e.allDay),
    e.recurrence && e.start && describeRecurrence(e.recurrence, e.start),
    e.location,
    e.room,
    e.online && tr("calendar.teamsMeeting"),
    e.description,
    e.extraAttendees?.map((a) => a.name).join(", "),
  ]
    .filter(Boolean)
    .join(" · ");
}

export function askAussen(info: AussenFrage, resolve: (choice: "send" | "skip") => void, spaeter?: () => void) {
  const an = [...info.an, ...(info.weitere ?? [])];
  const arten = new Set(an.map((x) => x.art));
  const count = new Set(an.map((x) => x.email.toLowerCase())).size;
  const only = arten.size === 1 ? [...arten][0]! : null;
  const title =
    only === "response"
      ? tr("aussen.ask.response")
      : only
        ? tr(`aussen.ask.${only}` as "aussen.ask.cancel", { count })
        : tr("aussen.ask.gemischt", { count });
  const body =
    only === "assign"
      ? tr("aussen.ask.bodyAssign")
      : only === "response"
        ? tr("aussen.ask.bodyResponse")
        : info.neu
          ? tr("aussen.ask.bodyNeu")
          : tr("aussen.ask.body");
  let done = false;
  const pick = (c: "send" | "skip") => {
    if (done) return;
    done = true;
    if (c === "skip" && !only?.match(/^(assign|response)$/)) toast(info.neu ? tr("aussen.keptDraft") : tr("aussen.reverted"));
    resolve(c);
  };
  const who = (x: AussenEmpfaenger) =>
    x.art === "response" && !x.email ? tr("aussen.organizer") : x.name && x.name !== x.email ? `${x.name} <${x.email}>` : x.email;
  confirmAction(title, tr("aussen.send"), () => pick("send"), {
    body,
    items: [
      ...(info.termin ? [inhalt(info.termin)].filter(Boolean) : []),
      ...an.map((x) => tr(`aussen.art.${x.art}` as "aussen.art.cancel", { name: who(x) })),
    ],
    cancel: tr("aussen.dontSend"),
    onCancel: () => pick("skip"),
    onDismiss: () => {
      if (done) return;
      if (!spaeter) return pick("skip");
      done = true;
      spaeter();
    },
  });
}
