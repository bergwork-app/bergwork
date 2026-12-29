// Detail rechts (nur bei Auswahl): Termin bearbeiten, Tätigkeit korrigieren, Arbeitszeit mit enthaltenen
// Tätigkeiten und Lücken, Entwurf für neuen Termin oder nachgetragene Zeit.

import { EintragHinweis } from "../../ui/Hinweis";
import { useEffect, useMemo, useState, type ReactNode } from "react";
import {
  ArrowLeft, Bell, Briefcase, Map as MapIcon, TriangleAlert, Mail, CalendarClock, CalendarDays, CheckSquare, ChevronsRight, Clock3, Copy, DoorOpen, Eye, FileText, FolderKanban, MapPin, MoreHorizontal, Pause, Play, Plus, Repeat, Square, Trash2, User, Users, Video } from "../../ui/icons";
import type { CalendarEvent, ID, State } from "../../domain/types";
import { addEvent, duplicateEvent, respondEvent, setActivityTarget, setEventDone, serienZeitMoeglich, toggleAllDay, updateEventScoped, workBreakdown, workGaps } from "../../domain/calendar";
import { leadMail } from "../../domain/dnd";
import { navigate } from "../../store/nav";
import { describeRecurrence, eventById, parseOccurrence, RECURRENCE_OPTIONS, ROOMS, roomConflicts, seriesMaster, setRecurrence } from "../../domain/calendar-series";
import { eventDone } from "../../domain/recurrence";
import { outlookEvent, teamsMeeting } from "../../domain/m365";
import { OpenInButton, openInEntry } from "../m365/OpenIn";
import { Availability } from "./Availability";
import { addActivity, deleteActivity, deleteWork, intervalDuration, pauseActivity, startActivity, stopActivity } from "../../domain/time";
import { addDays, atDayTime, dayKey, daysBetween, fmtDate, fmtDuration, fmtEventRange, fmtTime, fromDayKey, hhmm, lastDayOf, rangeFromFields } from "../../domain/dates";
import { eventCountMode, project as projectOf, projectTitle, tasksOf, visibleProjects } from "../../domain/selectors";
import { getMode, getState, mutate, undoThis } from "../../store/store";
import { confirmAction, toast } from "../../store/ui";
import { Avatar, Btn, Checkbox, IconBtn, InlineText, ProjectIcon, Segments } from "../../ui/primitives";
import { SelectMenu, useMenu, type MenuEntry, type SelectOption } from "../../ui/menu";
import { PeekHead, useCenterPeek, useItemWindow } from "../../ui/centerPeek";
import { clipEntries } from "../../ui/clipboard";
import { PICK_WIDTH, ProjectPicker, usePopover } from "../tasks/pickers";
import { selectItem } from "../../store/nav";
import { AttendeeEditor, type ApplyAttendees, type AttendeeFields } from "./Attendees";
import { DateField, TimeField } from "../tasks/datefields";
import { run } from "../tasks/actions";
import { commitTimes, eventAccess, removeCalendarEvent, serieAendern, warnOverlap } from "./commands";
import type { Draft } from "./TimeGrid";
import { t as tr } from "../../i18n";
import { kbd } from "../../i18n/keys";
import { DetailBack } from "../../ui/detail";
import "../../i18n/ansichten";
import "../../i18n/planung";
import "../../i18n/aussen";
// eigenes Fenster (#298, shell/ItemWindow.tsx) lädt die Kalenderansicht nicht – die Stile des Termins hier mitnehmen
import "./calendar.css";
import { aussenFreigeben, empfaengerText, eventRecipients } from "../../domain/aussen";
import { addAddress } from "../../domain/attendees";
import { mapUrl, projectAddress } from "../../domain/places";
import { eventConflicts } from "../../domain/conflicts";
import { openAppLink } from "../m365/OpenIn";
import { LocLinks, hasLink } from "../locate/LocLinks";
import { NotifyButton } from "../notices/NotifyButton";

/** Beschreibung: Links anklickbar, Klick daneben bearbeitet */
const linkText = (v: string) => (hasLink(v) ? <LocLinks text={v} /> : null);

const TIMER = { undoable: false } as const;

const projectTitleOf = (s: State, id: ID) => {
  const p = projectOf(s, id);
  return p ? projectTitle(p, s) : "";
};

function Head({ kind, onClose, mobile, menu, children }: { kind: string; onClose: () => void; mobile: boolean; menu?: () => MenuEntry[]; children?: ReactNode }) {
  const m = useMenu();
  const center = useCenterPeek();
  const inWindow = useItemWindow();
  return (
    <PeekHead
      as="header"
      className="app-peek-head"
      back={mobile && <DetailBack shortcut="Esc" icon={<ArrowLeft size={16} />} onBack={onClose} />}
      title={<span className="cal-detail-kind">{kind}</span>}
      actions={
        <>
          {children}
          {menu && <IconBtn label={tr("common.menu")} icon={<MoreHorizontal size={16} />} expanded={m.isOpen} onClick={(e) => m.openBelow(e.currentTarget, menu(), kind)} />}
          {m.element}
        </>
      }
      close={mobile ? undefined : { shortcut: "Esc", icon: center || inWindow ? undefined : <ChevronsRight size={16} />, onClick: onClose }}
    />
  );
}

const SHOW_AS: SelectOption<NonNullable<CalendarEvent["showAs"]>>[] = [
  { value: "free", get label() { return tr("calendar.free2"); } },
  { value: "tentative", get label() { return tr("calendar.tentative"); } },
  { value: "busy", get label() { return tr("calendar.busy2"); } },
  { value: "oof", get label() { return tr("calendar.away"); } },
  { value: "elsewhere", get label() { return tr("calendar.workingElsewhere"); } },
];

export const reminders = (): [number, string][] => [
  [-1, tr("common.none")],
  [0, tr("calendar.atStartTime")],
  [5, tr("calendar.n5MinutesBefore")],
  [15, tr("calendar.n15MinutesBefore")],
  [30, tr("calendar.n30MinutesBefore")],
  [60, tr("calendar.n1HourBefore")],
  [120, tr("calendar.n2HoursBefore")],
  [1440, tr("calendar.n1DayBefore")],
  [10080, tr("calendar.n1WeekBefore")],
];
/**
 * Zeitraum bearbeiten; speichert beim Verlassen eines Felds. Wie Outlook verschiebt Tag/Beginn das Ende mit (Dauer
 * bleibt). Termine (`endDay`): Beginn und Ende je mit Tag und Uhrzeit; eine Endzeit vor der Beginnzeit am selben Tag
 * gilt als nächster Tag (über Mitternacht). Zeiteinträge: ein Tag mit Von/Bis (Nachtschicht zählt über Mitternacht).
 */
function TimeRange({ start, end, running, onCommit, endDay }: { start: Date; end: Date; running?: boolean; onCommit: (s: Date, e: Date) => void; endDay?: boolean }) {
  const fresh = (a: Date, b: Date) => ({ day: dayKey(a), eday: dayKey(b), from: hhmm(a), to: hhmm(b) });
  const [v, setV] = useState(fresh(start, end));
  // `tick`: nach jedem Übernehmen wieder auf den gespeicherten Stand – auch wenn die Änderung abgelehnt wurde
  const [tick, setTick] = useState(0);
  useEffect(() => setV(fresh(start, end)), [start.getTime(), end.getTime(), tick]);
  const commit = (next: typeof v, key: keyof typeof v) => {
    if (running) {
      const s2 = atDayTime(next.day, next.from);
      if (s2.getTime() !== start.getTime()) onCommit(s2, new Date());
      setTick((n) => n + 1);
      return;
    }
    const r = rangeFromFields({ start, end }, next, key, !!endDay);
    if (r.start.getTime() === start.getTime() && r.end.getTime() === end.getTime()) {
      setTick((n) => n + 1);
      return;
    }
    if (r.corrected) toast(tr("common.endBeforeStartKeptDuration"));
    setV(fresh(r.start, r.end));
    setTick((n) => n + 1);
    onCommit(r.start, r.end);
  };
  // Tag wählen speichert sofort, Uhrzeit beim Übernehmen (Enter, Liste, Verlassen)
  const field = (key: keyof typeof v, type: "date" | "time", label: string) =>
    type === "date" ? (
      <DateField className="cal-date" label={label} value={v[key]} onChange={(k) => k && (setV({ ...v, [key]: k }), commit({ ...v, [key]: k }, key))} />
    ) : (
      <TimeField className="cal-time" label={label} value={v[key]} onChange={(t) => (setV({ ...v, [key]: t }), commit({ ...v, [key]: t }, key))} />
    );
  if (endDay)
    return (
      <span className="cal-range is-span">
        <span className="cal-range-row">
          {field("day", "date", tr("planung.startDate"))}
          {field("from", "time", tr("common.start"))}
        </span>
        <span className="cal-range-row">
          {field("eday", "date", tr("calendar.endDate"))}
          {field("to", "time", tr("common.end"))}
          {v.eday !== v.day && <span className="cal-range-dur app-muted app-num">{fmtDuration(end.getTime() - start.getTime())}</span>}
        </span>
      </span>
    );
  return (
    <span className="cal-range">
      {field("day", "date", tr("common.day"))}
      {field("from", "time", tr("common.start"))}
      <span className="app-muted">–</span>
      {running ? <span className="cal-running-text">{tr("common.running")}</span> : field("to", "time", tr("common.end"))}
    </span>
  );
}

/** Ganztägig: erster und letzter Tag (Ende in den Daten exklusiv). Erster Tag verschiebt den Termin, letzter ändert die Länge. */
function DayRange({ start, end, onCommit, disabled }: { start: Date; end: Date; onCommit: (s: Date, e: Date) => void; disabled?: boolean }) {
  const first = dayKey(start);
  const last = dayKey(lastDayOf(start, end));
  const span = daysBetween(fromDayKey(first), fromDayKey(last));
  const pick = (key: "first" | "last", k: string | undefined) => {
    if (!k || k === (key === "first" ? first : last)) return;
    const day = fromDayKey(k);
    if (key === "first") return onCommit(day, addDays(day, span + 1));
    if (day < fromDayKey(first)) {
      toast(tr("common.endBeforeStartKeptDuration"));
      return;
    }
    onCommit(fromDayKey(first), addDays(day, 1));
  };
  return (
    <span className="cal-range is-span">
      <span className="cal-range-row">
        <DateField className="cal-date" label={tr("planung.firstDay")} value={first} disabled={disabled} onChange={(k) => pick("first", k)} />
      </span>
      <span className="cal-range-row">
        <DateField className="cal-date" label={tr("planung.lastDay")} value={last} disabled={disabled} onChange={(k) => pick("last", k)} />
        {span > 0 && <span className="cal-range-dur app-muted">{tr("planung.days", { count: span + 1 })}</span>}
      </span>
    </span>
  );
}

function Prop({ icon, label, children }: { icon: ReactNode; label: string; children: ReactNode }) {
  return (
    <>
      <span className="app-prop-label">
        {icon} {label}
      </span>
      <div className="app-prop-value">{children}</div>
    </>
  );
}

function ProjectButton({ s, value, onPick, optional }: { s: State; value?: ID; onPick: (id: ID | undefined) => void; optional?: boolean }) {
  const pop = usePopover();
  const p = value ? projectOf(s, value) : undefined;
  return (
    <>
      <button
        type="button"
        className="cal-prop-btn"
        onClick={(e) => pop.open(e.currentTarget, "project", tr("common.project"), PICK_WIDTH)}
      >
        {p ? (
          <>
            <ProjectIcon project={p} size={14} />
            <span className="app-ellipsis">{p.name}</span>
          </>
        ) : (
          <span className="app-muted">{optional ? tr("common.noProject") : tr("common.chooseProject")}</span>
        )}
      </button>
      {pop.render(() => (
        <ProjectPicker
          projects={visibleProjects(s)}
          value={value}
          onPick={(id) => {
            onPick(id);
            pop.close();
          }}
          clear={optional && value ? { label: tr("common.noProject"), run: () => (onPick(undefined), pop.close()) } : undefined}
        />
      ))}
    </>
  );
}

function TaskButton({ s, projectId, value, onPick }: { s: State; projectId?: ID; value?: ID; onPick: (id: ID | undefined) => void }) {
  const m = useMenu();
  const t = value ? s.tasks.find((x) => x.id === value) : undefined;
  return (
    <>
      <button
        type="button"
        className="cal-prop-btn"
        disabled={!projectId}
        onClick={(e) =>
          m.openBelow(
            e.currentTarget,
            [
              { label: tr("common.noTask"), checked: !value ? true : undefined, onSelect: () => onPick(undefined) },
              "divider",
              ...(projectId ? tasksOf(s, projectId) : []).map((x) => ({ label: x.title, checked: x.id === value ? true : undefined, onSelect: () => onPick(x.id) })),
            ],
            tr("common.task"),
          )
        }
      >
        {t ? <span className="app-ellipsis">{t.title}</span> : <span className="app-muted">{tr("common.noTask")}</span>}
      </button>
      {m.element}
    </>
  );
}

/** Ort: „Karte“ zum eingetragenen Ort; ohne Ort die Objektadresse des Projekts als Vorschlag („aus Projekt“) */
function PlaceExtras({ s, projectId, location, onUse, readOnly }: { s: State; projectId?: ID; location: string; onUse: (address: string) => void; readOnly?: boolean }) {
  const address = projectAddress(s, projectId);
  if (location.trim())
    return (
      <button type="button" className="cal-place-link" data-tip={tr("planung.openMap")} onClick={() => openAppLink(mapUrl(location))}>
        <MapIcon size={13} />
        {tr("planung.map")}
      </button>
    );
  if (!address || readOnly) return null;
  return (
    <button type="button" className="cal-place-suggest" data-tip={tr("planung.useProjectAddress")} onClick={() => onUse(address)}>
      <span className="app-ellipsis">{address}</span>
      <span className="cal-place-from">{tr("planung.fromProject")}</span>
    </button>
  );
}

/** Konflikt-Hinweis im Entwurf: überschneidende Termine im Kalender, außerhalb der Arbeitszeit */
function ConflictHint({ s, userId, start, end, allDay }: { s: State; userId: ID; start: Date; end: Date; allDay?: boolean }) {
  const c = useMemo(() => eventConflicts(s, userId, start, end, { allDay }), [s.events, s.mailboxes, s.setup, s.personalSetup, userId, start.getTime(), end.getTime(), allDay]);
  const lines = conflictLines(c);
  if (!lines.length) return null;
  return (
    <span className="cal-conflict" role="status">
      {lines.map((l) => (
        <span key={l} className="cal-conflict-line">
          <TriangleAlert size={13} aria-hidden />
          <span className="app-ellipsis">{l}</span>
        </span>
      ))}
    </span>
  );
}

export function conflictLines(c: ReturnType<typeof eventConflicts>): string[] {
  const out: string[] = [];
  if (c.overlaps.length) out.push(c.overlaps.length === 1 ? tr("planung.overlaps", { title: c.overlaps[0]! }) : tr("planung.overlapsMore", { title: c.overlaps[0]!, count: c.overlaps.length - 1 }));
  if (c.outside) out.push(c.outside === "holiday" ? `${tr("planung.outsideHours")} · ${tr("planung.holiday")}` : tr("planung.outsideHours"));
  return out;
}

// ---------------------------------------------------------------- Termin

export function EventDetail({ s, ev, onClose, mobile }: { s: State; ev: CalendarEvent; onClose: () => void; mobile: boolean }) {
  const owner = s.people.find((p) => p.id === ev.ownerId);
  const occurrence = !!parseOccurrence(ev.id);
  // Vorkommen einer Serie: wie Outlook fragen, ob nur dieses oder die ganze Serie geändert wird
  const [scope, setScope] = useState<"occurrence" | "series">("occurrence");
  const { master, readOnly, guest, canRespond } = eventAccess(s, ev);
  const upd = (label: string, patch: Partial<CalendarEvent>) => {
    if (readOnly) return toast(tr("termine.readOnly", { name: owner?.name ?? "" }));
    const schreiben = () => {
      let next = ev.id;
      mutate(label, (d) => void (next = updateEventScoped(d, ev.id, patch, scope)));
      // „Nur dieses“ löst das Vorkommen als Einzeltermin: Auswahl mitnehmen
      if (next !== ev.id) selectItem(next);
    };
    // „Ganze Serie“: Zeit, Dauer oder Ganztägig setzen einzeln geänderte Termine zurück, vorher fragen (#424)
    if (occurrence && scope === "series") {
      // Vorkommen weg oder Uhrzeit am ersten Tag der Serie nicht vorhanden (Zeitumstellung): nichts ändern, sagen warum (#427)
      if (!serienZeitMoeglich(getState(), ev.id, patch)) return eventById(getState(), ev.id) ? toast(tr("calendar.seriesTimeNotPossible")) : undefined;
      return serieAendern(getState(), ev.id, patch, schreiben);
    }
    schreiben();
  };
  // Zeit: bei „Ganze Serie“ für die Serie (domain/calendar.ts `updateEventScoped`), sonst wie Ziehen im Raster (#424)
  const zeit = (a: Date, b: Date) => (occurrence && scope === "series" ? upd(tr("calendar.eventMoved"), { start: a.toISOString(), end: b.toISOString() }) : commitTimes("event", ev.id, a, b));
  // Projekt gilt fürs ganze Team (Projektdaten, domain/event-links.ts): auch an Kopien anderer und schreibgeschützten
  // Terminen – dort für die ganze Serie, in deren Kalender wird nichts geschrieben
  const assignProject = (id: ID | undefined) => {
    const label = id ? tr("common.projectAssigned") : tr("calendar.projectRemoved");
    if (readOnly || ev.ownerId !== s.me || ev.linked) return mutate(label, (d) => void updateEventScoped(d, ev.id, { projectId: id }, "series"));
    upd(label, { projectId: id });
  };
  const applyAttendees: ApplyAttendees = (label, fn) => {
    if (readOnly) return toast(tr("termine.readOnly", { name: owner?.name ?? "" }));
    let next = ev.id;
    mutate(label, (d) => {
      // Grundlage: Einzeltermin selbst, bei einem Vorkommen je nach Wahl die Serie oder das Vorkommen
      const base = (!occurrence ? d.events.find((y) => y.id === ev.id) : scope === "series" ? seriesMaster(d, ev.id) : undefined) ?? ev;
      next = updateEventScoped(d, ev.id, fn(d, base as AttendeeFields), scope);
    });
    if (next !== ev.id) selectItem(next);
  };
  const attendees = ev.attendeeIds.map((id) => s.people.find((p) => p.id === id)).filter((x): x is NonNullable<typeof x> => !!x);
  const series = !!ev.recurrence;
  // Entwurf (domain/aussen.ts): erst „Speichern“ bzw. „Einladung senden“ schickt ihn nach Outlook
  const draft = !!ev.draft;
  const recipients = draft ? eventRecipients(s, ev) : [];
  const sendDraft = () => {
    // ausdrückliche Nutzeraktion mit sichtbaren Empfängern: Freigabe für genau diesen Termin
    if (recipients.length) aussenFreigeben(ev.id);
    mutate(recipients.length ? tr("aussen.sent") : tr("aussen.saved"), (d) => {
      const e = d.events.find((x) => x.id === ev.id);
      if (!e) return;
      delete e.draft;
      delete e.suggestedAttendees;
    });
    toast(recipients.length ? tr("aussen.sent") : tr("aussen.saved"));
  };
  const suggestions = draft ? (ev.suggestedAttendees ?? []).filter((a) => !recipients.some((r) => r.email.toLowerCase() === a.email.toLowerCase())) : [];
  const remove = () => removeCalendarEvent(ev.id, onClose);
  const removeSeries = () => removeCalendarEvent(ev.id, onClose, true);
  const foreignSeries = !!(ev.recurrence?.foreign || master?.recurrence?.foreign);
  // abgehakt: Vorkommen bzw. gelöster Einzeltermin für sich, die Serie selbst über ihr aktuelles Vorkommen
  const done = eventDone(ev);
  const countMode = eventCountMode(s);
  const planned = [owner, ...attendees].filter((p, i, a): p is NonNullable<typeof p> => !!p && a.findIndex((x) => x?.id === p.id) === i);
  const roomBusy = (room: string) => roomConflicts(s, room, new Date(ev.start), new Date(ev.end), ev).length > 0;
  // Teams-Link: echt aus Outlook (`onlineMeeting.joinUrl`), in den Beispieldaten erfunden
  const joinUrl = getMode() === "demo" ? teamsMeeting(master?.id ?? ev.id) : ev.joinUrl ?? master?.joinUrl;
  // Outlook behält eine einmal angelegte Teams-Besprechung (isOnlineMeeting zurücksetzen wird ignoriert)
  const onlineFixed = getMode() !== "demo" && !!ev.online && !!(ev.graph || master?.graph);
  return (
    <div className="app-peek cal-detail">
      <Head
        kind={tr("common.event")}
        onClose={onClose}
        mobile={mobile}
        menu={() => [
          ...clipEntries("event", [ev.id], { cut: !readOnly }),
          !readOnly && { label: series ? tr("calendar.deleteThisOccurrence") : tr("common.delete"), icon: <Trash2 size={16} />, danger: true, shortcut: kbd("Del"), onSelect: remove },
          !readOnly && series && { label: tr("calendar.deleteSeries"), icon: <Trash2 size={16} />, danger: true, onSelect: removeSeries },
          "divider",
          openInEntry("outlook", outlookEvent(master ?? ev)),
        ]}
      >
        {ev.online && joinUrl && <OpenInButton app="teams" url={joinUrl} label={tr("calendar.join")} />}
        {/* Kollegen benachrichtigen (#174) */}
        <NotifyButton kind="event" id={ev.id} />
      </Head>
      <div className="app-peek-body">
        {readOnly && <p className="cal-hint app-muted cal-readonly">{tr("termine.readOnly", { name: owner?.name ?? "" })}</p>}
        {occurrence && !foreignSeries && !readOnly && (
          <div className="cal-scope">
            <span className="app-muted">{tr("termine.changes")}</span>
            <Segments
              label={tr("termine.changes")}
              value={scope}
              onChange={setScope}
              options={[
                { value: "occurrence", label: tr("termine.onlyThis") },
                { value: "series", label: tr("termine.wholeSeries") },
              ]}
            />
          </div>
        )}
        {draft && <p className="cal-hint app-muted cal-draft-hint">{tr("aussen.draft")}</p>}
        <InlineText className="app-peek-title" multiline value={ev.title} ariaLabel={tr("common.title")} onChange={(v) => upd(tr("calendar.eventRenamed"), { title: v.trim() || ev.title })} />
        <EintragHinweis id={ev.id} graph={ev.graph} />
        <div className="app-props cal-props">
          <Prop icon={<Clock3 size={15} />} label={tr("common.time")}>
            {ev.allDay ? (
              <DayRange start={new Date(ev.start)} end={new Date(ev.end)} disabled={guest} onCommit={(a, b) => upd(tr("calendar.eventMoved"), { start: a.toISOString(), end: b.toISOString() })} />
            ) : (
              guest ? (
                <span className="cal-range" data-tip={tr("calendar.guestTime")}>
                  {fmtEventRange(ev.start, ev.end)}
                </span>
              ) : (
                <TimeRange start={new Date(ev.start)} end={new Date(ev.end)} endDay onCommit={zeit} />
              )
            )}
          </Prop>
          <Prop icon={<CalendarDays size={15} />} label={tr("calendar.allDay")}>
            <Checkbox
              checked={!!ev.allDay}
              label={tr("calendar.allDay")}
              disabled={guest}
              onChange={(v) => {
                const r = toggleAllDay(s, new Date(ev.start), new Date(ev.end), v);
                upd(v ? tr("calendar.allDay") : tr("calendar.withTime"), { allDay: v || undefined, start: r.start.toISOString(), end: r.end.toISOString() });
              }}
            />
          </Prop>
          <Prop icon={<MapPin size={15} />} label={tr("common.location")}>
            <InlineText value={ev.location ?? ""} placeholder={tr("calendar.addLocation")} ariaLabel={tr("common.location")} onChange={(v) => upd(tr("calendar.locationChanged"), { location: v.trim() || undefined })} />
            <PlaceExtras s={s} projectId={ev.projectId} location={ev.location ?? ""} readOnly={readOnly || guest} onUse={(a) => upd(tr("calendar.locationChanged"), { location: a })} />
          </Prop>
          <Prop icon={<Video size={15} />} label={tr("common.online")}>
            <Checkbox checked={!!ev.online} disabled={onlineFixed || guest} label={tr("calendar.teamsMeeting")} onChange={(v) => upd(v ? tr("calendar.teamsMeeting") : tr("calendar.noTeamsMeeting"), { online: v || undefined })} />
            <span className={ev.online ? undefined : "app-muted"} data-tip={onlineFixed ? tr("termine.teamsStays") : undefined}>{tr("calendar.teamsMeeting")}</span>
            {ev.online && !joinUrl && getMode() !== "demo" && <span className="cal-hint app-muted">{tr("termine.teamsPending")}</span>}
          </Prop>
          {/* Räume gibt es nur in den Beispieldaten; echte Raumlisten bräuchten Place.Read.All (neue IT-Freigabe) */}
          {getMode() === "demo" ? (
            <Prop icon={<DoorOpen size={15} />} label={tr("calendar.room")}>
            <SelectMenu
              bare
              className="cal-select"
              label={tr("calendar.room")}
              value={ev.room ?? ""}
              options={[{ value: "", label: tr("calendar.noRoom") }, ...ROOMS.map((r) => ({ value: r, label: r, hint: r !== ev.room && roomBusy(r) ? "belegt" : undefined }))]}
              onChange={(v) => {
                const room = v || undefined;
                if (room && roomBusy(room)) toast(tr("calendar.isAlreadyBookedAtThis", { room }));
                upd(room ? tr("calendar.roomBooked") : tr("calendar.roomReleased"), { room, location: room && !ev.location ? room : ev.location === ev.room && !room ? undefined : ev.location });
              }}
            />
          </Prop>
          ) : ev.room ? (
            <Prop icon={<DoorOpen size={15} />} label={tr("calendar.room")}>
              <span>{ev.room}</span>
            </Prop>
          ) : null}
          <Prop icon={<Repeat size={15} />} label={tr("common.repeat")}>
            {foreignSeries ? (
              // Muster aus Outlook, das Bergwork nicht abbilden kann: nur anzeigen, sonst ginge es in Outlook verloren
              <span className="cal-hint app-muted">{tr("calendar.seriesFromOutlook")}</span>
            ) : readOnly || guest ? (
              !ev.recurrence && <span>{tr("calendar.doesnTRepeat")}</span>
            ) : (
            <span className="cal-repeat">
              <SelectMenu
                bare
                className="cal-select"
                label={tr("common.recurrence")}
                value={ev.recurrence?.freq ?? "none"}
                options={RECURRENCE_OPTIONS.map((o) => ({ value: o.value as string, label: o.label }))}
                onChange={(v) => {
                  const freq = v as (typeof RECURRENCE_OPTIONS)[number]["value"];
                  mutate(freq === "none" ? tr("calendar.seriesEnded") : tr("calendar.seriesSet"), (d) => setRecurrence(d, ev.id, freq === "none" ? undefined : { freq, interval: 1, until: ev.recurrence?.until }));
                }}
              />
              {ev.recurrence && (
                <label className="cal-until">
                  <span className="app-muted">{tr("common.until")}</span>
                  <DateField
                    clearable
                    className="cal-date"
                    label={tr("calendar.seriesEndsOn")}
                    placeholder={tr("common.never")}
                    value={ev.recurrence.until}
                    onChange={(k) => mutate(tr("calendar.seriesEndChanged"), (d) => setRecurrence(d, ev.id, { ...ev.recurrence!, until: k }))}
                  />
                </label>
              )}
            </span>
            )}
            {ev.recurrence && !foreignSeries && <span className="cal-hint app-muted">{describeRecurrence(ev.recurrence, master?.start ?? ev.start)}</span>}
          </Prop>
          <Prop icon={<Bell size={15} />} label={tr("common.reminder")}>
            <SelectMenu bare className="cal-select" label={tr("common.reminder")} value={ev.reminderMin ?? -1} options={reminders().map(([v, l]) => ({ value: v, label: l }))} onChange={(v) => upd(tr("calendar.reminderChanged"), { reminderMin: v < 0 ? undefined : v })} />
          </Prop>
          <Prop icon={<Eye size={15} />} label={tr("calendar.showAs")}>
            <SelectMenu
              bare
              className="cal-select"
              label={tr("calendar.showAs")}
              value={ev.showAs ?? "busy"}
              options={SHOW_AS}
              onChange={(v) => upd(tr("calendar.showAsChanged"), { showAs: v === "busy" ? undefined : v })}
            />
          </Prop>
          <Prop icon={<Users size={15} />} label={tr("calendar.attendees")}>
            <AttendeeEditor
              s={s}
              ev={(scope === "series" ? master : undefined) ?? ev}
              apply={applyAttendees}
              locked={guest || readOnly}
              lockedHint={guest ? tr("termine.guestAttendees") : undefined}
              showStatus={ev.isOrganizer !== false}
            />
            {suggestions.length > 0 && (
              <span className="cal-suggest">
                <span className="app-muted">{tr("aussen.suggest")}</span>
                {suggestions.map((a) => (
                  <button key={a.email} type="button" className="cal-suggest-chip" data-tip={a.email} onClick={() => applyAttendees(tr("calendar.attendeesChanged"), (d, cur) => addAddress(d, cur, a))}>
                    + {a.name || a.email}
                  </button>
                ))}
              </span>
            )}
          </Prop>
          <Prop icon={<FolderKanban size={15} />} label={tr("common.project")}>
            <ProjectButton s={s} value={ev.projectId} optional onPick={assignProject} />
            {ev.projectConflict?.map((c) => (
              <span key={c.projectId} className="cal-hint cal-link-warn">
                {tr("termine.linkConflict", { project: projectTitleOf(s, c.projectId), name: c.byName ?? s.people.find((p) => p.id === c.by)?.name ?? "" })}
              </span>
            ))}
            {ev.linkError && <span className="cal-hint cal-link-warn">{tr("termine.linkLocal", { text: ev.linkError.text })}</span>}
          </Prop>
          {/* Termin zählt im Projekt offen, bis er vorbei oder abgehakt ist (Rückmeldung 20.11.) */}
          {(ev.projectId || done) && (
            <Prop icon={<CheckSquare size={15} />} label={tr("termine.done")}>
              {/* Serie: Abhaken gilt nur für dieses Vorkommen (wie Outlook); wie der Termin zählt – beides als Tooltip am Haken,
                  keine eigene Zeile (AI-Slop-Regel, docs/AI-SLOP.md) */}
              <Checkbox
                checked={done}
                disabled={readOnly}
                label={tr("termine.done")}
                tip={[
                  (ev.recurrence || parseOccurrence(ev.id)) && !foreignSeries ? tr("termine.occurrenceOnly") : null,
                  done ? tr("termine.doneHint") : countMode === "eve" ? tr("termine.openHintEve") : countMode === "now" ? tr("termine.openHintNow") : tr("termine.openHint"),
                ].filter(Boolean).join("\n")}
                onChange={(v) => mutate(v ? tr("termine.markedDone") : tr("termine.markedOpen"), (d) => setEventDone(d, ev.id, v))}
              />
            </Prop>
          )}
          {(() => {
            const conv = (master ?? ev).fromConversation;
            const mail = conv ? leadMail(s, conv) : undefined;
            if (!conv) return null;
            return (
              <Prop icon={<Mail size={15} />} label={tr("termine.fromMail")}>
                <button type="button" className="cal-prop-btn" onClick={() => navigate(s.conversations[conv] ? { projectId: s.conversations[conv], tab: "mail", item: conv } : { scope: "personal", tab: "mail", item: conv })}>
                  <span className="app-ellipsis">{mail ? mail.subject || tr("common.noSubject") : tr("termine.mailGone")}</span>
                </button>
              </Prop>
            );
          })()}
          <Prop icon={<User size={15} />} label={tr("common.calendar")}>
            <Avatar person={owner} size={20} title={false} />
            {owner?.name}
          </Prop>
          {canRespond && !draft && <Prop icon={<CheckSquare size={15} />} label={tr("calendar.response")}>
            <Segments
              label={tr("calendar.response")}
              value={ev.response ?? "none"}
              onChange={(v) => v !== "none" && mutate(tr("calendar.responseSent"), (d) => respondEvent(d, ev.id, v))}
              options={[
                { value: "accepted", label: tr("calendar.accept") },
                { value: "tentative", label: tr("calendar.maybe") },
                { value: "declined", label: tr("calendar.decline") },
              ]}
            />
          </Prop>}
        </div>
        {planned.length > 1 && !ev.allDay && (
          <section className="cal-section">
            <h4>
              <CalendarClock size={15} /> {tr("calendar.availability")}
            </h4>
            <Availability s={s} ev={ev} people={planned} onMove={zeit} />
          </section>
        )}
        <section className="cal-section">
          <h4>
            <FileText size={15} /> {tr("common.description")}
          </h4>
          <InlineText className="cal-notes" multiline renderText={linkText} value={ev.description ?? ""} placeholder={tr("calendar.addDescription")} ariaLabel={tr("common.description")} onChange={(v) => upd(tr("common.descriptionChanged"), { description: v || undefined })} />
        </section>
        {readOnly ? null : draft ? (
          <div className="cal-detail-foot cal-draft-foot">
            {recipients.length > 0 && <span className="cal-invite-to">{tr("aussen.inviteTo", { names: empfaengerText(recipients) })}</span>}
            <Btn variant="ghost" onClick={remove}>
              {tr("aussen.discard")}
            </Btn>
            <Btn variant="primary" onClick={sendDraft} tip={recipients.length ? recipients.map((r) => `${r.name} <${r.email}>`).join("\n") : undefined}>
              {recipients.length ? tr("aussen.sendInvite") : tr("aussen.save")}
            </Btn>
          </div>
        ) : (
        <div className="cal-detail-foot">
          <Btn variant="danger" icon={<Trash2 size={14} />} onClick={remove}>
            {series ? tr("calendar.deleteThisOccurrence") : tr("calendar.deleteEvent")}
          </Btn>
          {series && (
            <Btn variant="ghost" onClick={removeSeries}>
              {tr("calendar.deleteSeries")}
            </Btn>
          )}
        </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Tätigkeit

export function ActivityDetail({ s, id, onClose, mobile, onSelect }: { s: State; id: ID; onClose: () => void; mobile: boolean; onSelect: (id: ID) => void }) {
  const a = s.activities.find((x) => x.id === id)!;
  const p = projectOf(s, a.projectId);
  const t = a.taskId ? s.tasks.find((x) => x.id === a.taskId) : undefined;
  const who = s.people.find((x) => x.id === a.userId);
  const mine = a.userId === s.me;
  const running = !a.end;
  const remove = () => {
    mutate(tr("calendar.activityDeleted"), (d) => deleteActivity(d, id));
    onClose();
    toast(tr("calendar.activityDeleted"), { label: tr("common.undo"), run: undoThis() });
  };
  return (
    <div className="app-peek cal-detail">
      <Head kind={tr("common.activity")} onClose={onClose} mobile={mobile} menu={running ? undefined : () => [{ label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: remove }]} />
      <div className="app-peek-body">
        <h2 className="app-peek-title cal-title-static">
          {p && <ProjectIcon project={p} size={22} />}
          <span>{p?.name}</span>
        </h2>
        {t && <p className="cal-subtitle">{t.title}</p>}
        <div className="app-props cal-props">
          <Prop icon={<FolderKanban size={15} />} label={tr("common.project")}>
            <ProjectButton s={s} value={a.projectId} onPick={(pid) => pid && run(tr("calendar.projectChanged"), (d) => setActivityTarget(d, id, pid))} />
          </Prop>
          <Prop icon={<CheckSquare size={15} />} label={tr("common.task")}>
            <TaskButton s={s} projectId={a.projectId} value={a.taskId} onPick={(tid) => run(tr("common.taskUpdated"), (d) => setActivityTarget(d, id, a.projectId, tid))} />
          </Prop>
          <Prop icon={<Clock3 size={15} />} label={tr("common.time")}>
            <TimeRange start={new Date(a.start)} end={a.end ? new Date(a.end) : new Date()} running={running} onCommit={(x, y) => commitTimes("activity", id, x, y)} />
          </Prop>
          <Prop icon={<Clock3 size={15} />} label={tr("calendar.duration")}>
            <span className="app-num">{fmtDuration(intervalDuration(a))}</span>
          </Prop>
          <Prop icon={<User size={15} />} label={tr("common.person")}>
            <Avatar person={who} size={20} title={false} />
            {who?.name}
          </Prop>
          <Prop icon={<Briefcase size={15} />} label={tr("common.workingTime")}>
            {(() => {
              const w = s.work.find((x) => x.id === a.workIntervalId);
              return w ? (
                <button type="button" className="cal-prop-btn" onClick={() => onSelect(w.id)}>
                  {fmtTime(w.start)} – {w.end ? fmtTime(w.end) : tr("common.running")}
                </button>
              ) : (
                <span className="app-muted">–</span>
              );
            })()}
          </Prop>
        </div>
        <div className="cal-detail-foot">
          {mine && running && (
            <>
              <Btn icon={<Pause size={14} />} onClick={() => mutate(tr("common.activityPaused"), (d) => pauseActivity(d), TIMER)}>
                {tr("calendar.pause")}
              </Btn>
              <Btn icon={<Square size={13} />} onClick={() => mutate(tr("common.activityStopped"), (d) => stopActivity(d), TIMER)}>
                {tr("calendar.stop")}
              </Btn>
            </>
          )}
          {mine && !running && (
            <Btn icon={<Play size={14} />} onClick={() => mutate(tr("common.activityStarted"), (d) => startActivity(d, a.projectId, a.taskId), TIMER)}>
              {tr("calendar.startAgain")}
            </Btn>
          )}
          <span className="cal-spacer" />
          {!running && (
            <Btn variant="danger" icon={<Trash2 size={14} />} onClick={remove}>
              {tr("common.delete")}
            </Btn>
          )}
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Arbeitszeit

export function WorkDetail({ s, id, onClose, mobile, onSelect, onDraft, now }: { s: State; id: ID; onClose: () => void; mobile: boolean; onSelect: (id: ID) => void; onDraft: (d: Draft) => void; now: Date }) {
  const b = workBreakdown(s, id, now)!;
  const w = b.work;
  const who = s.people.find((x) => x.id === w.userId);
  const gaps = workGaps(s, id, now);
  const remove = () =>
    confirmAction(
      tr("calendar.deleteWorkingTime"),
      tr("common.delete"),
      () => {
        mutate(tr("calendar.workingTimeDeleted"), (d) => deleteWork(d, id));
        onClose();
        toast(tr("calendar.workingTimeDeleted"), { label: tr("common.undo"), run: undoThis() });
      },
      { danger: true, body: b.activities.length ? tr("calendar.activitiesInsideItWillBe", { count: b.activities.length }) : undefined },
    );
  return (
    <div className="app-peek cal-detail">
      <Head kind={tr("common.workingTime")} onClose={onClose} mobile={mobile} menu={w.end ? () => [{ label: tr("common.delete"), icon: <Trash2 size={16} />, danger: true, onSelect: remove }] : undefined} />
      <div className="app-peek-body">
        <h2 className="app-peek-title cal-title-static">
          <Briefcase size={22} />
          <span>{fmtDate(w.start, { weekday: true })}</span>
        </h2>
        <div className="app-props cal-props">
          <Prop icon={<Clock3 size={15} />} label={tr("common.time")}>
            {/* über Mitternacht (Ausstempeln vergessen): Endtag zeigen, damit es korrigierbar ist */}
            <TimeRange start={new Date(w.start)} end={w.end ? new Date(w.end) : now} running={!w.end} endDay={!!w.end} onCommit={(x, y) => commitTimes("work", id, x, y)} />
          </Prop>
          <Prop icon={<Clock3 size={15} />} label={tr("calendar.duration")}>
            <span className="app-num">{fmtDuration(b.total)}</span>
          </Prop>
          <Prop icon={<User size={15} />} label={tr("common.person")}>
            <Avatar person={who} size={20} title={false} />
            {who?.name}
          </Prop>
          <Prop icon={<Square size={15} />} label={tr("common.end")}>
            {w.end ? (w.closedBy === "pause" ? tr("common.break") : tr("shell.clockedOut")) : <span className="cal-running-text">{tr("common.running")}</span>}
          </Prop>
        </div>
        <section className="cal-section">
          <h4>
            {tr("calendar.activities")} <span className="app-muted app-num">{fmtDuration(b.assigned)}</span>
          </h4>
          <ul className="cal-list">
            {b.activities.map((a) => {
              const p = projectOf(s, a.projectId);
              const t = a.taskId ? s.tasks.find((x) => x.id === a.taskId) : undefined;
              return (
                <li key={a.id}>
                  <button type="button" className={`cal-list-row${a.end ? "" : " is-running"}`} onClick={() => onSelect(a.id)}>
                    <span className="app-num app-secondary cal-list-time">
                      {fmtTime(a.start)} – {a.end ? fmtTime(a.end) : tr("calendar.now")}
                    </span>
                    {p && <ProjectIcon project={p} size={14} />}
                    <span className="app-ellipsis">
                      {p?.name}
                      {t && <span className="app-muted"> · {t.title}</span>}
                    </span>
                    <span className="cal-spacer" />
                    <span className="app-num">{fmtDuration(intervalDuration(a, now))}</span>
                  </button>
                </li>
              );
            })}
            {!b.activities.length && <li className="app-muted cal-list-empty">{tr("calendar.noActivityAssigned")}</li>}
          </ul>
        </section>
        <section className="cal-section">
          <h4>
            {tr("common.unassigned")} <span className="app-muted app-num">{fmtDuration(b.unassigned)}</span>
          </h4>
          <ul className="cal-list">
            {gaps.map((g) => (
              <li key={g.start.toISOString()}>
                <div className="cal-list-row is-gap">
                  <span className="app-num app-secondary cal-list-time">
                    {fmtTime(g.start)} – {fmtTime(g.end)}
                  </span>
                  <span className="app-num app-muted">{fmtDuration(g.end.getTime() - g.start.getTime())}</span>
                  <span className="cal-spacer" />
                  <Btn variant="ghost" icon={<Plus size={13} />} onClick={() => onDraft({ start: g.start, end: g.end, userId: w.userId, kind: "time" })}>
                    {tr("common.assign")}
                  </Btn>
                </div>
              </li>
            ))}
          </ul>
        </section>
        {w.end && (
          <div className="cal-detail-foot">
            <span className="cal-spacer" />
            <Btn variant="danger" icon={<Trash2 size={14} />} onClick={remove}>
              {tr("calendar.deleteWorkingTime2")}
            </Btn>
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------- Neu

export function DraftDetail({
  s, draft, onChange, onClose, onCreated, mobile, defaultProjectId,
}: { s: State; draft: Draft; onChange: (d: Draft) => void; onClose: () => void; onCreated: (id: ID) => void; mobile: boolean; defaultProjectId?: ID }) {
  const kind = draft.kind ?? "event";
  const [title, setTitle] = useState("");
  const [location, setLocation] = useState("");
  const [eventProject, setEventProject] = useState<ID | undefined>(draft.projectId);
  const [timeProject, setTimeProject] = useState<ID | undefined>(draft.projectId ?? defaultProjectId);
  const projectId = kind === "event" ? eventProject : timeProject;
  const [taskId, setTaskId] = useState<ID | undefined>();
  // Teilnehmer und Teams schon beim Anlegen: Outlook schickt die Einladungen mit dem ersten Speichern
  const [people, setPeople] = useState<AttendeeFields>({ ownerId: draft.userId, attendeeIds: [] });
  const [online, setOnline] = useState(false);
  const applyPeople: ApplyAttendees = (label, fn) => {
    let patch: Partial<AttendeeFields> = {};
    // neuer Kontakt landet im Zustand (eigener Schritt), die Teilnehmer bleiben bis „Anlegen“ im Entwurf
    mutate(label, (d) => void (patch = fn(d, people)));
    if (Object.keys(patch).length) setPeople((cur) => ({ ...cur, ...patch }));
  };
  const who = s.people.find((p) => p.id === draft.userId);
  const invitees = kind === "event" ? eventRecipients(s, { ...people, attendeeIds: people.attendeeIds.filter((x) => x !== draft.userId), ownerId: draft.userId }) : [];
  const create = () => {
    if (kind === "event") {
      let id: ID | undefined;
      mutate(tr("common.eventCreated"), (d) => {
        const { ownerId: _owner, responses: _r, ...att } = people;
        void _owner;
        void _r;
        id = addEvent(d, { title: title || tr("calendar.newEvent"), start: draft.start.toISOString(), end: draft.end.toISOString(), allDay: draft.allDay || undefined, location: location || undefined, projectId: projectId, ownerId: draft.userId, ...att, attendeeIds: att.attendeeIds.filter((x) => x !== draft.userId), online: online || undefined });
        // leere Listen nicht speichern
        const ev = d.events.find((x) => x.id === id)!;
        for (const k of ["external", "extraAttendees", "optional"] as const) if (!ev[k]?.length) delete ev[k];
        // „Einladung senden“ mit sichtbaren Empfängern: ausdrückliche Freigabe (domain/aussen.ts)
        if (eventRecipients(d, ev).length) aussenFreigeben(id);
      });
      if (id) onCreated(id);
      return;
    }
    if (!projectId) return toast(tr("common.chooseProject"));
    const r = run(tr("common.timeAdded"), (d) => addActivity(d, projectId, taskId, draft.start, draft.end, draft.userId));
    warnOverlap(r ?? undefined);
    if (r?.ok) {
      const a = getState().activities.find((x) => x.userId === draft.userId && x.start === draft.start.toISOString());
      if (a) onCreated(a.id);
    }
  };
  return (
    <div className="app-peek cal-detail">
      <Head kind={tr("common.new")} onClose={onClose} mobile={mobile} />
      <div className="app-peek-body">
        <Segments
          label={tr("common.type")}
          value={kind}
          onChange={(k) => onChange({ ...draft, kind: k })}
          options={[
            { value: "event", label: tr("common.event") },
            { value: "time", label: tr("calendar.trackTime") },
          ]}
        />
        {kind === "event" ? (
          <input
            key="t"
            autoFocus={!mobile}
            className="app-bare app-peek-title cal-new-title"
            placeholder={tr("calendar.newEvent")}
            aria-label={tr("common.title")}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && create()}
          />
        ) : (
          <div className="cal-new-gap" />
        )}
        <div className="app-props cal-props">
          {kind === "time" && (
            <>
              <Prop icon={<FolderKanban size={15} />} label={tr("common.project")}>
                <ProjectButton s={s} value={timeProject} onPick={(id) => (setTimeProject(id), setTaskId(undefined))} />
              </Prop>
              <Prop icon={<CheckSquare size={15} />} label={tr("common.task")}>
                <TaskButton s={s} projectId={projectId} value={taskId} onPick={setTaskId} />
              </Prop>
            </>
          )}
          <Prop icon={<Clock3 size={15} />} label={tr("common.time")}>
            {draft.allDay ? (
              <DayRange start={draft.start} end={draft.end} onCommit={(a, b) => onChange({ ...draft, start: a, end: b })} />
            ) : (
              <TimeRange start={draft.start} end={draft.end} endDay={kind === "event"} onCommit={(a, b) => onChange({ ...draft, start: a, end: b })} />
            )}
            {kind === "event" && <ConflictHint s={s} userId={draft.userId} start={draft.start} end={draft.end} allDay={draft.allDay} />}
          </Prop>
          {kind === "event" && (
            <>
              <Prop icon={<CalendarDays size={15} />} label={tr("calendar.allDay")}>
                <Checkbox
                  checked={!!draft.allDay}
                  label={tr("calendar.allDay")}
                  onChange={(v) => {
                    const r = toggleAllDay(s, draft.start, draft.end, v);
                    onChange({ ...draft, allDay: v || undefined, start: r.start, end: r.end });
                  }}
                />
              </Prop>
              <Prop icon={<MapPin size={15} />} label={tr("common.location")}>
                <input className="app-bare" placeholder={tr("calendar.addLocation")} aria-label={tr("common.location")} value={location} onChange={(e) => setLocation(e.target.value)} />
                <PlaceExtras s={s} projectId={eventProject} location={location} onUse={setLocation} />
              </Prop>
              <Prop icon={<Video size={15} />} label={tr("common.online")}>
                <Checkbox checked={online} label={tr("calendar.teamsMeeting")} onChange={setOnline} />
                <span className={online ? undefined : "app-muted"}>{tr("calendar.teamsMeeting")}</span>
              </Prop>
              <Prop icon={<Users size={15} />} label={tr("calendar.attendees")}>
                <AttendeeEditor s={s} ev={people} apply={applyPeople} showStatus={false} />
              </Prop>
              <Prop icon={<FolderKanban size={15} />} label={tr("common.project")}>
                <ProjectButton s={s} value={eventProject} optional onPick={setEventProject} />
              </Prop>
            </>
          )}
          {draft.userId !== s.me && (
            <Prop icon={<User size={15} />} label={tr("common.calendar")}>
              <Avatar person={who} size={20} title={false} />
              {who?.name}
            </Prop>
          )}
        </div>
        <div className="cal-detail-foot">
          <Btn variant="ghost" onClick={onClose}>
            {tr("common.cancel")}
          </Btn>
          {kind === "event" && invitees.length > 0 && <span className="cal-invite-to">{tr("aussen.inviteTo", { names: empfaengerText(invitees) })}</span>}
          <Btn variant="primary" onClick={create} disabled={kind === "time" && !projectId} tip={kind === "time" && !projectId ? tr("common.chooseProject") : invitees.length ? invitees.map((r) => `${r.name} <${r.email}>`).join("\n") : undefined}>
            {kind === "event" ? (invitees.length ? tr("aussen.sendInvite") : tr("aussen.save")) : tr("calendar.logTime")}
          </Btn>
        </div>
      </div>
    </div>
  );
}
