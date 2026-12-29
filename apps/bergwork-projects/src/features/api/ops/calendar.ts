// Schnittstelle › Kalender und Stempeluhr (Ausbau 21.11.2026): Termine anlegen/ändern/verschieben/löschen, zusagen,
// abhaken, Teilnehmer (Kollegen, Adressen, Kontakte ohne Adresse wie „Auto“), Serien, duplizieren/kopieren,
// Kalenderfarbe und einbezogene Kalender; Tätigkeiten und Arbeitszeit (Stempeluhr) erfassen und korrigieren.

import type { CalendarEvent, Recurrence, State, TaskColor } from "../../../domain/types";
import { addEvent, deleteEvent, deleteSeries, moveEvent, respondEvent, setActivityTarget, setEventDone, updateEventScoped, type EventInput } from "../../../domain/calendar";
import { eventAccess, seriesMaster, setRecurrence } from "../../../domain/calendar-series";
import { addAddress, addContact, removeAttendee, parseAddress } from "../../../domain/attendees";
import { duplicateEvents, pasteEvents } from "../../../domain/clipboard";
import { setPersonColor } from "../../../domain/calendar-colors";
import { toggleCalendar } from "../../../domain/onboarding-setup";
import { addActivity, clockIn, clockOut, deleteActivity, deleteWork, moveActivity, moveWork, pauseActivity, pauseWork, startActivity, stopActivity } from "../../../domain/time";
import { eventView } from "../../../domain/api-views";
import { arr, bool, int, obj, str } from "../schema";
import { ApiError, COLORS, P, change, check, defineOp, needProject, needTask, people, projectRef } from "../core";
import { t as tr } from "../../../i18n";

const tag = () => tr("ops.tag.calendar");
const eventId = str(P("eventId"), { minLength: 1 });
const when = (k: string) => str(P(k), { format: "date-time" });

function needEvent(s: State, id: string): CalendarEvent {
  const e = s.events.find((x) => x.id === id) ?? seriesMaster(s, id);
  if (!e) throw new ApiError(404, `${tr("ops.p.eventId")}: ${id}`);
  return e;
}

function needWritableEvent(s: State, id: string) {
  const ev = needEvent(s, id);
  if (eventAccess(s, ev).readOnly) throw new ApiError(403, tr("termine.readOnly", { name: s.people.find((p) => p.id === ev.ownerId)?.name ?? "" }));
  return ev;
}

const viewOf = (s: State, id: string) => {
  const e = s.events.find((x) => x.id === id) ?? seriesMaster(s, id);
  return e ? eventView(s, e) : { id };
};

type EventFields = { title?: string; start?: string; end?: string; allDay?: boolean; location?: string; online?: boolean; projectId?: string | null; description?: string; reminderMin?: number | null; showAs?: CalendarEvent["showAs"]; categories?: string[] };

const fieldProps = {
  title: str(P("eventTitle")),
  start: when("start"),
  end: when("end"),
  allDay: bool(P("allDay")),
  location: str(P("location")),
  online: bool(P("online")),
  projectId: str(P("eventProject"), { nullable: true }),
  description: str(P("description")),
  reminderMin: int(P("reminderMin"), { minimum: 0 }),
  showAs: str(P("showAs"), { enum: ["free", "tentative", "busy", "oof", "elsewhere"] }),
  categories: arr(P("categories"), str(P("category"))),
};

function patchOf(s: State, a: EventFields): Partial<Omit<CalendarEvent, "id">> {
  const p: Partial<Omit<CalendarEvent, "id">> = {};
  for (const k of ["title", "start", "end", "allDay", "location", "online", "description", "showAs", "categories"] as const) if (a[k] !== undefined) (p as Record<string, unknown>)[k] = a[k];
  if (a.reminderMin !== undefined) p.reminderMin = a.reminderMin ?? undefined;
  if (a.projectId !== undefined) p.projectId = a.projectId ? needProject(s, a.projectId).id : undefined;
  return p;
}

export const CALENDAR_OPS = [
  defineOp<EventFields & { title: string; start: string; end: string; owner?: string; attendees?: string[]; addresses?: string[]; contacts?: string[] }>({
    name: "event_create",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/events",
    get tag() { return tag(); },
    input: obj({ ...fieldProps, title: str(P("eventTitle"), { minLength: 1 }), owner: str(P("owner")), attendees: arr(P("people"), str(P("person"))), addresses: arr(P("addresses"), str(P("address"))), contacts: arr(P("contactIds"), str(P("contactId"))) }, ["title", "start", "end"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const ownerId = a.owner ? people(s, [a.owner])[0]! : s.me;
      const input: EventInput = { ...(patchOf(s, a) as EventInput), title: a.title, start: a.start, end: a.end, attendeeIds: a.attendees ? people(s, a.attendees) : [] };
      const id = change(ctx, tr("ops.event_create.t"), (d) => {
        const evId = addEvent(d, input, ownerId);
        const ev = d.events.find((x) => x.id === evId)!;
        for (const raw of a.addresses ?? []) {
          const addr = parseAddress(raw);
          if (!addr) throw new ApiError(400, `${tr("ops.p.address")}: ${raw}`);
          Object.assign(ev, addAddress(d, ev, addr));
        }
        for (const cid of a.contacts ?? []) {
          const c = d.contacts.find((x) => x.id === cid);
          if (!c) throw new ApiError(404, cid);
          Object.assign(ev, addContact(d, ev, c));
        }
        return evId;
      });
      return viewOf(ctx.state(), id);
    },
  }),
  defineOp<EventFields & { eventId: string; scope?: "occurrence" | "series" }>({
    name: "event_update",
    permission: "calendar.write",
    scope: "write",
    method: "PATCH",
    path: "/events/{eventId}",
    get tag() { return tag(); },
    input: obj({ eventId, scope: str(P("eventScope"), { enum: ["occurrence", "series"] }), ...fieldProps }, ["eventId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const patch = patchOf(s, a);
      // Wie im Termindetail gilt die Zuordnung im fremden Kalender für die ganze Serie.
      const nurProjekt = "projectId" in patch && Object.keys(patch).length === 1;
      const ev = nurProjekt ? needEvent(s, a.eventId) : needWritableEvent(s, a.eventId);
      const ganzeSerie = nurProjekt && (ev.ownerId !== s.me || eventAccess(s, ev).readOnly);
      let id = a.eventId;
      change(ctx, tr("ops.event_update.t"), (d) => {
        // nur Zeit: wie Ziehen im Kalender (prüft Arbeitszeit und Serie)
        const timeOnly = Object.keys(patch).every((k) => k === "start" || k === "end");
        if (timeOnly && patch.start && patch.end && a.scope !== "series") {
          const r = moveEvent(d, a.eventId, new Date(patch.start), new Date(patch.end));
          check(r);
          id = r.id ?? id;
        } else id = updateEventScoped(d, a.eventId, patch, ganzeSerie ? "series" : a.scope ?? "occurrence");
      });
      return viewOf(ctx.state(), id);
    },
  }),
  defineOp<{ eventId: string; series?: boolean }>({
    name: "event_delete",
    permission: "calendar.write",
    scope: "write",
    destructive: true,
    method: "DELETE",
    path: "/events/{eventId}",
    get tag() { return tag(); },
    input: obj({ eventId, series: bool(P("wholeSeries")) }, ["eventId"]),
    describe: (s, a) => `${tr("ops.event_delete.t")}: ${s.events.find((e) => e.id === a.eventId)?.title ?? a.eventId}`,
    run: (ctx, a) => {
      needWritableEvent(ctx.state(), a.eventId);
      change(ctx, tr("ops.event_delete.t"), (d) => (a.series ? deleteSeries(d, a.eventId) : deleteEvent(d, a.eventId)));
      return { deleted: a.eventId };
    },
  }),
  defineOp<{ eventId: string; response: "accepted" | "tentative" | "declined" }>({
    name: "event_respond",
    permission: "calendar.write",
    scope: "write",
    irreversible: true,
    method: "POST",
    path: "/events/{eventId}/respond",
    get tag() { return tag(); },
    input: obj({ eventId, response: str(P("response"), { enum: ["accepted", "tentative", "declined"] }) }, ["eventId", "response"]),
    run: (ctx, a) => {
      needWritableEvent(ctx.state(), a.eventId);
      change(ctx, tr("ops.event_respond.t"), (d) => respondEvent(d, a.eventId, a.response));
      return viewOf(ctx.state(), a.eventId);
    },
  }),
  defineOp<{ eventId: string; done?: boolean }>({
    name: "event_done",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/events/{eventId}/done",
    get tag() { return tag(); },
    input: obj({ eventId, done: bool(P("done")) }, ["eventId"]),
    run: (ctx, a) => {
      needWritableEvent(ctx.state(), a.eventId);
      change(ctx, tr("ops.event_done.t"), (d) => setEventDone(d, a.eventId, a.done !== false, ctx.now()));
      return viewOf(ctx.state(), a.eventId);
    },
  }),
  defineOp<{ eventId: string; add?: string; remove?: string; contact?: string }>({
    name: "event_attendee",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/events/{eventId}/attendees",
    get tag() { return tag(); },
    input: obj({ eventId, add: str(P("attendeeAdd")), contact: str(P("contactId")), remove: str(P("attendeeKey")) }, ["eventId"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const ev = needWritableEvent(s, a.eventId);
      change(ctx, tr("ops.event_attendee.t"), (d) => {
        const e = d.events.find((x) => x.id === ev.id)!;
        if (a.add) {
          const person = s.people.find((p) => p.id === a.add || p.email.toLowerCase() === a.add!.toLowerCase());
          if (person) {
            if (!e.attendeeIds.includes(person.id)) e.attendeeIds.push(person.id);
          } else {
            const addr = parseAddress(a.add);
            if (!addr) throw new ApiError(400, `${tr("ops.p.address")}: ${a.add}`);
            Object.assign(e, addAddress(d, e, addr));
          }
        }
        if (a.contact) {
          const c = d.contacts.find((x) => x.id === a.contact);
          if (!c) throw new ApiError(404, a.contact);
          Object.assign(e, addContact(d, e, c));
        }
        if (a.remove) Object.assign(e, removeAttendee(d, e, a.remove));
      });
      return viewOf(ctx.state(), ev.id);
    },
  }),
  defineOp<{ eventId: string; recurrence: Recurrence | null }>({
    name: "event_recurrence",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/events/{eventId}/recurrence",
    get tag() { return tag(); },
    input: obj(
      {
        eventId,
        recurrence: { ...obj({ freq: str(P("freq"), { enum: ["daily", "weekdays", "weekly", "monthly", "yearly"] }), interval: int(P("interval"), { minimum: 1 }), until: str(P("until"), { format: "date" }), days: arr(P("weekdays"), int(P("weekday"), { minimum: 0, maximum: 6 })) }, ["freq", "interval"], P("recurrence")), nullable: true } as never,
      },
      ["eventId", "recurrence"],
    ),
    run: (ctx, a) => {
      const s = ctx.state();
      const ev = needWritableEvent(s, a.eventId);
      if (eventAccess(s, ev).guest) throw new ApiError(403, tr("calendar.onlyOrganizerCanMove"));
      change(ctx, tr("ops.event_recurrence.t"), (d) => setRecurrence(d, ev.id, a.recurrence ?? undefined));
      return viewOf(ctx.state(), ev.id);
    },
  }),
  defineOp<{ eventIds: string[]; start?: string; cut?: boolean; owner?: string }>({
    name: "events_copy",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/events/copy",
    get tag() { return tag(); },
    input: obj({ eventIds: arr(P("eventIds"), eventId), start: when("copyStart"), cut: bool(P("cut")), owner: str(P("owner")) }, ["eventIds"]),
    run: (ctx, a) => {
      a.eventIds.forEach((id) => needEvent(ctx.state(), id));
      const ownerId = a.owner ? people(ctx.state(), [a.owner])[0] : undefined;
      const ids = change(ctx, tr("ops.events_copy.t"), (d) => (a.start ? pasteEvents(d, a.eventIds, new Date(a.start), a.cut ? "cut" : "copy", { ownerId }) : duplicateEvents(d, a.eventIds)));
      return { events: ids.map((id) => viewOf(ctx.state(), id)) };
    },
  }),
  defineOp<{ person: string; color?: TaskColor | null; include?: boolean }>({
    name: "calendar_settings",
    permission: "calendar.write",
    scope: "write",
    method: "POST",
    path: "/calendars/settings",
    get tag() { return tag(); },
    input: obj({ person: str(P("person"), { minLength: 1 }), color: str(P("color"), { enum: COLORS, nullable: true }), include: bool(P("includeCalendar")) }, ["person"]),
    run: (ctx, a) => {
      const id = people(ctx.state(), [a.person])[0]!;
      change(ctx, tr("ops.calendar_settings.t"), (d) => {
        if (a.color !== undefined) setPersonColor(d, id, a.color ?? undefined);
        if (a.include !== undefined) toggleCalendar(d, id, a.include);
      });
      return { ok: true };
    },
  }),
  // ------------------------------------------------ Stempeluhr: Tätigkeiten und Arbeitszeit
  defineOp<{ action: "start" | "pause" | "stop" | "clockIn" | "pauseWork" | "clockOut"; projectId?: string; taskId?: string }>({
    name: "timer",
    permission: "time.write",
    module: "time",
    scope: "write",
    method: "POST",
    path: "/time/timer",
    get tag() { return tr("ops.tag.time"); },
    input: obj({ action: str(P("timerAction"), { enum: ["start", "pause", "stop", "clockIn", "pauseWork", "clockOut"] }), projectId: projectRef, taskId: str(P("taskId")) }, ["action"]),
    run: (ctx, a) => {
      const now = ctx.now();
      change(ctx, tr("ops.timer.t"), (d) => {
        if (a.action === "start") {
          const p = needProject(d, a.projectId ?? "");
          if (a.taskId) needTask(d, a.taskId);
          startActivity(d, p.id, a.taskId, now);
        } else if (a.action === "pause") pauseActivity(d, now);
        else if (a.action === "stop") stopActivity(d, now);
        else if (a.action === "clockIn") clockIn(d, now);
        else if (a.action === "pauseWork") pauseWork(d, now);
        else clockOut(d, now);
      });
      return { ok: true };
    },
  }),
  defineOp<{ projectId: string; taskId?: string; start: string; end: string }>({
    name: "activity_add",
    permission: "time.write",
    module: "time",
    scope: "write",
    method: "POST",
    path: "/time/activities",
    get tag() { return tr("ops.tag.time"); },
    input: obj({ projectId: projectRef, taskId: str(P("taskId")), start: when("start"), end: when("end") }, ["projectId", "start", "end"]),
    run: (ctx, a) => {
      const p = needProject(ctx.state(), a.projectId);
      change(ctx, tr("ops.activity_add.t"), (d) => check(addActivity(d, p.id, a.taskId, new Date(a.start), new Date(a.end))));
      return { ok: true };
    },
  }),
  defineOp<{ id: string; kind?: "activity" | "work"; start?: string; end?: string; projectId?: string; taskId?: string; extendWork?: boolean; remove?: boolean }>({
    name: "time_entry_update",
    permission: "time.write",
    module: "time",
    scope: "write",
    method: "PATCH",
    path: "/time/entries/{id}",
    get tag() { return tr("ops.tag.time"); },
    input: obj({ id: str(P("timeEntryId"), { minLength: 1 }), kind: str(P("timeKind"), { enum: ["activity", "work"] }), start: when("start"), end: when("end"), projectId: projectRef, taskId: str(P("taskId")), extendWork: bool(P("extendWork")), remove: bool(P("remove")) }, ["id"]),
    run: (ctx, a) => {
      const s = ctx.state();
      const work = a.kind === "work" || (!a.kind && s.work.some((w) => w.id === a.id));
      if (!(work ? s.work : s.activities).some((x) => x.id === a.id)) throw new ApiError(404, a.id);
      change(ctx, tr("ops.time_entry_update.t"), (d) => {
        if (a.remove) return work ? deleteWork(d, a.id) : deleteActivity(d, a.id);
        if (a.start && a.end) check(work ? moveWork(d, a.id, new Date(a.start), new Date(a.end)) : moveActivity(d, a.id, new Date(a.start), new Date(a.end), { extendWork: a.extendWork }));
        if (!work && a.projectId) check(setActivityTarget(d, a.id, needProject(d, a.projectId).id, a.taskId));
      });
      return { ok: true };
    },
  }),
];
