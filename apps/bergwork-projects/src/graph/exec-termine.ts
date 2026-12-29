// Termine und Zeitkalender: Handler und ihre Hilfen aus graph/exec.ts (#234). Nachgeladen beim ersten Auftrag dieser Art
// (exec.ts `handlerFor`); gemeinsame Hilfen und Typen bleiben im Kern.

import { dateiLog, kurz } from "../platform/teamlog";
import type { ActivityInterval, CalendarEvent, EventLinkEntry, ID, State, WorkInterval } from "../domain/types";
import { addDays, allDayRange, dayKey, fromDayKey } from "../domain/dates";
import { RESPONSE_ACTION, SHOW_AS_TO, eventTimesFromGraph, fromGraphTime, originalDay, recurrenceToGraph } from "./convert";
import { eventTimesToGraph } from "./event-times";
import { linkStorage, snapshotOf } from "../domain/event-links";
import { eventPatch, EVENT_FIELDS, LEUTE_FELDER, istLeuteFeld, type GraphOp } from "./ops";
import { EVENT_SELECT, type GEvent } from "./pull";
import { eventFrom, hauptOrt } from "./map";
import { CLASH, merge3, sameJson } from "./doc-merge";
import { EXPAND_EVENT_PROPS, PROP_EVENT_META, PROP_EXTRA_ATTENDEES, PROP_KIND, PROP_PROJECT } from "./util";
import { CALENDAR_LIST, TIME_CALENDAR_MARK, coverWithWork, findTimeCalendar, timeCalendarName, defaultSubject, segmentBody, segmentFields, segmentSubject, type SegKind } from "./timecal";
import { KENNUNG_MS, VERSUCHE, anwenden, frischLesen, ifMatch, kennungsSchutz, klein, unterschied } from "./unterschied";
import { currentLang, t as tr } from "../i18n";
import { descriptionWithExtras } from "../domain/attendees";
import { hasAppLink, keepLocalLinks, outsideRecipients, withoutAppLinksText } from "../domain/app-links-aussen";
import { eventTextGoesAlong, eventAussen, eventRecipients, gastStand, responseAussen, type AussenWirkung } from "../domain/aussen";
import "../i18n/einrichtung";
import "../i18n/vorlage-ordner";
import "../i18n/aufgaben-anhaenge";
import "../i18n/aussen";
import "../i18n/einrichtung";
import "../i18n/voraussetzungen";
import "../i18n/hinweise";
import { Exec, type ExecContext, type ExecResult, type Handler, Stop, clearConflict, done, erstNachsehen, extProps, find, findByLocalId, gone, handlerFor, linkTarget, merkeAufruf, nichtGefunden, patchItem, pushNotice, relinked, updateLinkFile, weg, zweiterLauf } from "./exec";

/** Einreihen des Auftrags (graph/queue.ts `QueuedOp`); direkt ausgeführt: nie */
const seitWann = (op: GraphOp): number => (op as { createdAt?: number }).createdAt ?? Number.POSITIVE_INFINITY;

/** Empfänger und Fassung derselben Kopie, bei einer Absage auch für das konkrete Vorkommen. */
async function outlookRecipients(x: Exec, base: string, graphId: string, ownerId: ID) {
  const res = await x.call<GEvent>({ method: "GET", path: `${base}/events/${graphId}?$select=isOrganizer,attendees,changeKey,subject,start,end,location,locations,isAllDay,body,isOnlineMeeting,type,recurrence`, headers: UTC }, [404]);
  if (res.status === 404) return null;
  const owner = klein(x.person(ownerId)?.email ?? "");
  const an: AussenWirkung["an"] = [];
  if (res.body.isOrganizer !== false) for (const a of res.body.attendees ?? []) {
    const email = a.emailAddress?.address;
    if (email && a.type !== "resource" && klein(email) !== owner) an.push({ email, name: a.emailAddress.name || email, art: "cancel" });
  }
  return { an, fassung: res.body.changeKey, termin: eventFrom(x.s, res.body, undefined, ownerId, owner) };
}

async function terminAbsagen(x: Exec, op: GraphOp, base: string, graphId: string, ownerId: ID): Promise<ExecResult> {
  const fehlt = () => op.kind === "event.cancelOccurrence" ? weg(tr("sync.eventNoLongerExistsIn")) : gone();
  const schutz = kennungsSchutz(op, x.ctx);
  let abgelehnt: string | undefined;
  for (let i = 0; i < VERSUCHE; i++) {
    const jetzt = await outlookRecipients(x, base, graphId, ownerId);
    if (!jetzt) return fehlt();
    if (op.data?.zurueckgenommen) return gone();
    if (!jetzt.fassung) break;
    await schutz.gelesen(jetzt.fassung);
    if (op.data?.zurueckgenommen) return gone();
    const held = terminOffen(x, op, jetzt.an, jetzt.termin);
    if (held) return held;
    // Ohne Gäste nach drei Ablehnungen derselben Fassung ohne If-Match löschen, mit Gästen erst nach `KENNUNG_MS` (#419)
    const headers = ifMatch(jetzt.fassung, abgelehnt, i, op.kind, !jetzt.an.length || schutz.ohneErlaubt(jetzt.fassung));
    // außenwirkung: Absage an die tatsächlichen Gäste – Nutzer bestätigt für genau diese Empfänger
    const res = await x.call({ method: "DELETE", path: `${base}/events/${graphId}`, headers, once: true }, [404, 412]);
    if (res.status === 404) return fehlt();
    if (res.status !== 412) return done();
    abgelehnt = jetzt.fassung;
  }
  await schutz.abgelehnt(abgelehnt);
  return { status: "retry", error: tr("sync.eventIsChangingRightNow") };
}

type Teilnehmer = NonNullable<GEvent["attendees"]>[number];
const adresse = (a: Pick<Teilnehmer, "emailAddress">) => klein(a.emailAddress?.address ?? "");

/** Teilnehmer mit Adresse aus dem eigenen Stand (Räume und Geräte: `resources`, ändert die App nie) */
function teilnehmerVon(x: Exec, e: CalendarEvent): Teilnehmer[] {
  const optional = new Set((e.optional ?? []).map(klein));
  const eintrag = (name: string | undefined, address: string): Teilnehmer => ({ emailAddress: { name, address }, type: optional.has(klein(address)) ? "optional" : "required" });
  return [...e.attendeeIds.flatMap((id) => ((p) => (p?.email ? [eintrag(p.name, p.email)] : []))(x.person(id))), ...(e.external ?? []).filter((a) => a.email).map((a) => eintrag(a.name, a.email))];
}

/**
 * Teilnehmerliste für Outlook (#417): Graph ersetzt sie ganz, und wer fehlt, bekommt eine Absage. Deshalb nur der eigene
 * Unterschied auf die frisch gelesene Liste; Art und Antwort der anderen, Räume und Geräte bleiben. `null` = steht schon so
 */
function teilnehmerListe(frisch: Teilnehmer[], vorher: Teilnehmer[] | undefined, nachher: Teilnehmer[]): Teilnehmer[] | null {
  const art = new Map((vorher ?? []).map((a) => [adresse(a), a.type]));
  // von mir auf erforderlich bzw. optional gestellt
  const umgestellt = new Map(nachher.filter((a) => art.has(adresse(a)) && art.get(adresse(a)) !== a.type).map((a) => [adresse(a), a.type]));
  let anders = false;
  const mitArt = frisch.map((a) => {
    const type = umgestellt.get(adresse(a));
    if (!type || a.type === "resource" || (a.type ?? "required") === type) return a;
    anders = true;
    return { ...a, type };
  });
  return anwenden(mitArt, unterschied(vorher, nachher, adresse), { mein: adresse, frisch: adresse }, (a) => a) ?? (anders ? mitArt : null);
}

/** Zusammengeführte Teilnehmer in den eigenen Stand; ohne Eigentümer des Kalenders, Räume und Geräte (wie graph/map.ts) */
function teilnehmerUebernehmen(s: State, y: CalendarEvent, gesendet: Teilnehmer[], ergebnis: Teilnehmer[]) {
  const eigen = klein(s.people.find((p) => p.id === y.ownerId)?.email ?? "");
  const leute = ergebnis.filter((a) => a.type !== "resource" && adresse(a) && adresse(a) !== eigen);
  const { dazu, weg } = unterschied(gesendet, leute, adresse);
  for (const a of dazu) {
    const p = s.people.find((q) => q.email && klein(q.email) === adresse(a));
    if (p ? y.attendeeIds.includes(p.id) : y.external?.some((q) => klein(q.email) === adresse(a))) continue;
    if (p) y.attendeeIds = [...y.attendeeIds, p.id];
    else y.external = [...(y.external ?? []), { name: a.emailAddress.name || a.emailAddress.address!, email: a.emailAddress.address! }];
    if (a.type === "optional") y.optional = [...new Set([...(y.optional ?? []), adresse(a)])];
  }
  if (!weg.size) return;
  y.attendeeIds = y.attendeeIds.filter((id) => !weg.has(klein(s.people.find((p) => p.id === id)?.email ?? "")));
  if (y.external) y.external = y.external.filter((a) => !weg.has(klein(a.email)));
}

/** Wer an diesem Termin steht: Empfänger, Rollen und Räume, unabhängig von Reihenfolge und Schreibweise. */
function verteiler(s: State, e: CalendarEvent): string[][] {
  const an = eventRecipients(s, e).map((a) => klein(a.email));
  const optional = (e.optional ?? []).map(klein).filter((a) => an.includes(a));
  return [an, optional, (e.resources ?? []).map((a) => klein(a.email))].map((l) => [...new Set(l)].sort());
}

/**
 * Die letzte Prüfung gilt dem tatsächlichen Inhalt und der vollständigen Empfängerliste: `e` ist der Termin, wie er
 * hinausginge. Bei einem Serientag ist er mit Outlook zusammengeführt, `lokal` ist dann der eigene Stand (#439).
 */
function terminOffen(x: Exec, op: GraphOp, an: AussenWirkung["an"], e: CalendarEvent, lokal = e): ExecResult | null {
  if (!an.length) return null;
  const stand = gastStand(e);
  const alt = op.data?.stand as CalendarEvent | undefined;
  const w = op.data?.aussen as AussenWirkung | undefined;
  const ganz = op.kind === "event.create" || op.kind === "event.detach";
  const leuteWie = (b: CalendarEvent) => !!alt && (op.kind === "event.create"
    ? [...LEUTE_FELDER, "resources" as const].every((k) => sameJson(alt[k] ?? [], b[k] ?? []))
    : sameJson(verteiler(x.s, { ...alt, ownerId: b.ownerId, isOrganizer: b.isOrganizer }), verteiler(x.s, b)));
  const gleich = (a: AussenWirkung["an"][number], b: AussenWirkung["an"][number]) =>
    a.art === b.art && klein(a.email) === klein(b.email);
  const inhaltWie = (b: CalendarEvent) => !!alt && EVENT_FIELDS.every((k) => {
    if (istLeuteFeld(k) || !(k in alt || k in gastStand(b))) return true;
    if (op.kind === "event.create") return sameJson(alt[k], b[k]);
    if (k === "recurrence" && op.data?.day) return true;
    return sameJson(feld(alt, k), feld(b, k));
  });
  const inhalt = inhaltWie(e);
  const bekannt = w?.ok && (!ganz || inhalt) ? w.an.filter((a) => an.some((b) => gleich(a, b))) : [];
  const neu = an.filter((a) => !bekannt.some((b) => gleich(a, b)));
  if (!neu.length && inhalt && bekannt.length === w?.an.length && (!ganz || leuteWie(e))) return null;
  const offen = neu.length ? neu : an;
  const frei = neu.length ? bekannt : [];
  if (!x.ctx.frageAussen) return { status: "conflict", text: tr("aussen.zurueckgehalten", { count: offen.length }) };
  // Nach Neustart kann der Entwurf schon einen weiteren Text enthalten. Nur zur
  // gespeicherten Fassung fragen, niemals deren inzwischen entfernte Gäste übernehmen.
  const text = ganz && leuteWie(lokal) && !inhaltWie(lokal);
  const frage = { ...op, data: { ...op.data, stand: text && !w?.ok ? alt : stand, aussen: inhalt ? w : undefined } };
  x.ctx.frageAussen(frage, { an: offen, frei }, text && w?.ok ? op : undefined);
  return gone();
}

type TerminFeld = (typeof EVENT_FIELDS)[number];
const ZEIT = ["start", "end", "allDay"] as const;
const ORT = ["location", "room"] as const;
const TEXT = ["description", "extraAttendees"] as const;
const META = ["doneAt", "doneDays", "fromConversation"] as const;

/** Outlook ersetzt mit dem Hauptort die ganze Liste. Unberührte Einträge behalten auch Adresse und Raumpostfach. */
function orte(e: CalendarEvent, g?: GEvent) {
  const rest = [...(g?.locations ?? [])];
  const nehmen = (raum: boolean) => {
    const i = rest.findIndex((o) => raum ? o.locationType === "conferenceRoom" : o.locationType !== "conferenceRoom" && !!g && o.displayName === hauptOrt(g));
    return i < 0 ? undefined : rest.splice(i, 1)[0];
  };
  const ort = nehmen(false) ?? g?.location, raum = nehmen(true);
  const locations = [
    ...(e.location ? [ort?.displayName === e.location ? ort : { displayName: e.location }] : []),
    ...(e.room ? [raum?.displayName === e.room ? raum : { displayName: e.room, locationType: "conferenceRoom" }] : []),
    ...rest,
  ];
  const location = !g ? { displayName: e.location ?? e.room ?? "" }
    : e.location && hauptOrt(g) === e.location ? g.location : locations[0] ?? { displayName: "" };
  return { location, locations };
}

/** `leute`: Teilnehmerliste, falls sie mitgeht (Ändern: zusammengeführt, siehe `teilnehmerListe`) */
function eventBody(x: Exec, e: CalendarEvent, fields?: Record<string, unknown>, before?: CalendarEvent, leute?: Teilnehmer[] | null, g?: GEvent): Record<string, unknown> {
  const want = (k: string) => !fields || k in fields;
  const body: Record<string, unknown> = {};
  if (want("title")) body.subject = e.title;
  if (want("start") || want("end") || want("allDay")) {
    Object.assign(body, eventTimesToGraph(e));
    body.isAllDay = !!e.allDay;
  }
  if (ORT.some(want)) Object.assign(body, orte(e, g));
  if (want("online")) {
    body.isOnlineMeeting = !!e.online;
    if (e.online) body.onlineMeetingProvider = "teamsForBusiness";
  }
  // Wer eine Adresse hat, bekommt von Outlook eine echte Einladung (Zu-/Absage kommt beim Abgleich zurück)
  if (leute) body.attendees = leute;
  // Teilnehmer ohne Adresse (z. B. „Auto“): für Outlook und die Kopien der Eingeladenen als letzte Zeile der Beschreibung
  // Externer kommt zu einem Termin mit App-Links in der Beschreibung: sie geht gekürzt mit – die Rückfrage nennt dann alle
  // Teilnehmer (domain/aussen.ts `eventTextGoesAlong`, Aktualisierung an alle)
  if (want("description") || want("extraAttendees") || (!!fields && !!before && eventTextGoesAlong(x.s, before, e, Object.keys(fields)))) {
    // außenwirkung: Teilnehmer außerhalb des Unternehmens – keine App-Links (`bergwork://`) in der Beschreibung, nur der Titel (#283)
    const an = [...e.attendeeIds.map((id) => x.person(id)).filter((p): p is NonNullable<typeof p> => !!p?.email), ...(e.external ?? [])].map((a) => ({ name: a.name, email: a.email }));
    const description = e.description && outsideRecipients(x.s, { to: an, cc: [] }).length ? withoutAppLinksText(e.description) : e.description;
    body.body = { contentType: "text", content: descriptionWithExtras(description, e.extraAttendees, currentLang()) };
  }
  if (want("reminderMin")) {
    // ältere Stände speicherten „Keine“ als -1 (#424 Fund 6)
    const an = e.reminderMin !== undefined && e.reminderMin >= 0;
    body.isReminderOn = an;
    if (an) body.reminderMinutesBeforeStart = e.reminderMin;
  }
  if (want("showAs")) body.showAs = SHOW_AS_TO[e.showAs ?? "busy"];
  if (want("recurrence")) body.recurrence = e.recurrence ? recurrenceToGraph(e.recurrence, e.start) : null;
  const props: { id: string; value: string }[] = fields ? [] : extProps(e.id);
  if (want("projectId")) props.push({ id: PROP_PROJECT, value: e.projectId ?? "" });
  if (want("extraAttendees")) props.push({ id: PROP_EXTRA_ATTENDEES, value: e.extraAttendees?.length ? JSON.stringify(e.extraAttendees) : "" });
  if (META.some(want)) props.push({ id: PROP_EVENT_META, value: eventMeta(e) });
  if (props.length) body.singleValueExtendedProperties = props;
  return body;
}

/** Outlook und die Oberfläche verwenden für leere Felder teils unterschiedliche Schreibweisen. */
function feld(e: CalendarEvent, k: TerminFeld): unknown {
  switch (k) {
    case "allDay": case "online": return !!e[k];
    case "showAs": return e.showAs ?? "busy";
    // Exchange bricht Zeilen anders um und kürzt Leerraum: Texte nur nach dem Inhalt vergleichen (wie bei Kontakten)
    case "description": return (e.description ?? "").replace(/\s+/g, " ").trim();
    case "title": return (e.title ?? "").replace(/\s+/g, " ").trim();
    case "location": case "room": return (e[k] || "").replace(/\s+/g, " ").trim();
    case "extraAttendees": return e.extraAttendees ?? [];
    case "recurrence": return e.recurrence && { ...e.recurrence, exceptions: undefined };
    case "start": case "end": return e.allDay ? allDayRange(e.start, e.end)[k].getTime() : Date.parse(e[k]);
    default: return e[k];
  }
}

function terminKonflikt(k?: TerminFeld, meins?: CalendarEvent, frisch?: CalendarEvent): never {
  const name: Partial<Record<TerminFeld, string>> = {
    start: tr("common.start"), end: tr("common.end"), allDay: tr("common.allDay"), title: tr("common.title"),
    location: tr("common.location"), room: tr("common.location"), description: tr("common.description"),
    extraAttendees: tr("calendar.attendees"), reminderMin: tr("common.reminder"), projectId: tr("common.project"),
  };
  const text = tr("sync.changedInOutlookAtThe", { join: (k && name[k]) ?? tr("common.event") });
  // Der erste aktuelle Abruf kann erst beim Senden eintreffen. Den fremden Wert wie beim Puls
  // sofort zeigen, ohne inzwischen weiterbearbeitete Felder zu überschreiben.
  const apply = k && meins && frisch ? (s: State) => patchItem(s.events, meins.id, (y) => {
    if (!eventRecipients(s, frisch).length || !sameJson(y[k], meins[k])) return;
    if (frisch[k] === undefined) delete y[k];
    else Object.assign(y, { [k]: frisch[k] });
  }) : undefined;
  throw new Stop({ status: "conflict", text, apply });
}

/**
 * Nur meine Änderungen auf die gelesene Fassung legen. Was schon so dasteht, geht auch nach verlorener Antwort nicht
 * erneut hinaus (#401). Bei einem Widerspruch bleibt der ganze Auftrag ungeschrieben, einschließlich der Einladungen.
 * `vertraut`: Outlook steht noch auf der Fassung, die wir zuletzt geschrieben bzw. gelesen haben, also hat niemand sonst
 * etwas geändert. Nur ohne Gäste genügt das (#419). Während einer Frage kann ein Abruf die lokale Kennung
 * bereits nachgezogen haben, obwohl sich das erfragte Feld in Outlook geändert hat.
 */
function terminFelder(alt: CalendarEvent, e: CalendarEvent, frisch: CalendarEvent, keys: TerminFeld[], vertraut: boolean, vorgemerkt?: ExecContext["terminVorgemerkt"]) {
  const neu = { ...frisch, id: e.id };
  const fields: Record<string, unknown> = {};
  for (const k of keys) {
    if (istLeuteFeld(k)) continue;
    const vorher = feld(alt, k), meins = feld(e, k), dort = feld(frisch, k);
    if (sameJson(meins, vorher) || sameJson(meins, dort)) continue;
    // Die Projektzuordnung ist unsere eigene Markierung (das Team liest die Projektdaten): nie ein Konflikt, der Letzte gilt
    if (k === "projectId" || vertraut) {
      fields[k] = e[k];
      continue;
    }
    // Unabhängig abgehakte Tage einer Serie sind verschiedene Änderungen.
    if (k === "doneDays") {
      const tage = merge3(alt.doneDays ?? {}, e.doneDays ?? {}, frisch.doneDays ?? {});
      if (tage === CLASH) terminKonflikt(k);
      if (sameJson(tage, frisch.doneDays ?? {})) continue;
      fields[k] = tage;
    } else {
      if (!sameJson(dort, vorher)) {
        if (vorgemerkt?.(e.id, k, frisch[k])) terminKonflikt(k);
        terminKonflikt(k, e, frisch);
      }
      fields[k] = e[k];
    }
  }
  Object.assign(neu, fields);
  if (ZEIT.some((k) => k in fields)) {
    // Ein Wechsel zwischen Uhrzeit und Kalendertag ändert die Bedeutung beider Grenzen.
    if (!!frisch.allDay !== !!alt.allDay && !!frisch.allDay !== !!e.allDay) terminKonflikt("allDay");
    // Vor allDayRange prüfen: die Umwandlung würde sonst ein ungültiges Ende von selbst um einen Tag verschieben.
    if (!(Date.parse(neu.start) < Date.parse(neu.end))) terminKonflikt("end");
    if (neu.allDay) {
      const r = allDayRange(neu.start, neu.end);
      neu.start = r.start.toISOString();
      neu.end = r.end.toISOString();
    }
  }
  return { neu, fields };
}

/** Ein Klartext-Body würde die eingebetteten Beitrittsdaten entfernen. Eigene Eingabe wie beim Kontakt sichern. */
function onlineKonflikt(e: CalendarEvent, ganz = false): ExecResult {
  const kind = ganz ? ("eventHeld" as const) : ("event" as const);
  const text = tr(ganz ? "sync.eventNotSaved" : "sync.descriptionNotSaved", { items: e.title });
  const eingabe = descriptionWithExtras(e.description, e.extraAttendees, currentLang());
  return {
    status: "conflict", text,
    apply(s) {
      const alt = s.graph?.notices?.find((n) => n.kind === kind);
      const items = [...new Set([...(alt?.items ?? []), e.title])];
      const detail = `${e.title}\n${eingabe || "–"}`;
      pushNotice(s, { kind, items, detail: alt?.detail?.endsWith(detail) ? alt.detail : [alt?.detail, detail].filter(Boolean).join("\n\n") });
    },
  };
}

/** Ein Schreibweg für Einzeltermine, Serien und deren Ausnahmen (#417). */
async function terminSchreiben(op: GraphOp, x: Exec, lokal: CalendarEvent, master?: CalendarEvent): Promise<ExecResult> {
  const base = calendarBase(x, master?.ownerId ?? lokal.ownerId);
  const day = op.data?.day as string;
  // Ohne den früheren Stand ist eine eigene Änderung nicht von einer zwischenzeitlich geänderten Serie zu unterscheiden.
  if (master && !op.data?.vorher) terminKonflikt();
  const keys = EVENT_FIELDS.filter((k) => master ? k !== "recurrence" : k in (op.fields ?? {}) || k in (op.base ?? {}));
  const leuteGeaendert = keys.some(istLeuteFeld);
  if (!master && !op.base && keys.some((k) => !istLeuteFeld(k))) terminKonflikt();
  // Nur die Felder am Auftrag wurden bestätigt. Auch bei älteren JSON-Aufträgen heißt ein
  // fehlender Wert auf einer der beiden Seiten „leer“. Der Store kann schon die nächste Eingabe zeigen.
  const stand = (werte: GraphOp["fields"]): CalendarEvent =>
    ({ ...lokal, ...op.data?.leute, ...Object.fromEntries(keys.map((k) => [k, werte?.[k]])) });
  const e = master ? lokal : stand(op.fields);
  const alt: CalendarEvent = master
    ? { id: e.id, ownerId: e.ownerId, ...op.data!.vorher, ...(op.data!.leute ?? { attendeeIds: [] }) }
    : stand(op.base);
  const nachher = teilnehmerVon(x, e);
  const bleibt = new Set(nachher.map(adresse));
  const vorher = master
    ? op.data!.leute ? teilnehmerVon(x, alt) : teilnehmerVon(x, master).filter((a) => bleibt.has(adresse(a)))
    : op.base ? teilnehmerVon(x, alt) : undefined;

  // Vom Dienst abgelehnte Fassung und seit wann (am Auftrag, übersteht den Neustart).
  const jetzt = () => x.ctx.now?.() ?? Date.now();
  let abgewiesen = op.data?.abgewiesen as { fassung: string; seit: number } | undefined;
  const merkeAbgewiesen = async (neu: typeof abgewiesen) => {
    abgewiesen = neu;
    await x.ctx.merke?.({ data: { abgewiesen: neu }, nurAuftrag: true });
  };
  const warten = () => new Stop({ status: "retry", error: tr("sync.eventIsChangingRightNow") });
  const eigen = klein(x.person(e.ownerId)?.email ?? "");
  const menge = (list: Teilnehmer[]) => [...new Set(list.filter((a) => a.type !== "resource").map(adresse))].filter((a) => a && a !== eigen).sort().join();
  // Reine Teilnehmeränderung: auch den Text lesen, weil ein erster externer Gast App-Links ausschließt.
  const select = keys.every(istLeuteFeld) ? `attendees,${EVENT_SELECT.replace("attendees,", "")}` : EVENT_SELECT;
  const lesen = async (id: string, abgelehnt?: string) => frischLesen(async () => {
    const res = await x.call<GEvent>({ method: "GET", path: `${base}/events/${id}?$select=${select}&$expand=${EXPAND_EVENT_PROPS}`, headers: UTC }, [404]);
    if (res.status === 404) return null;
    const g = res.body;
    if (master && !passtZumTag(g, master.graph!.id, day, !!master.allDay)) terminKonflikt();
    if (!g.changeKey || !g.start?.dateTime || !g.end?.dateTime) throw warten();
    if (abgewiesen && g.changeKey !== abgewiesen.fassung) await merkeAbgewiesen(undefined);
    const frisch = eventFrom(x.s, g, undefined, e.ownerId, eigen);
    // App-Links, die wir für Externe gekürzt haben, bleiben lokal erhalten (#283).
    if (outsideRecipients(x.s, { to: eventRecipients(x.s, frisch), cc: [] }).length) {
      frisch.description = keepLocalLinks(keepLocalLinks(frisch.description, e.description), alt.description);
    }
    return { g, frisch };
  }, {
    fassung: ({ g }) => g.changeKey, bekannt: (master ?? e).graph?.etag, abgelehnt,
    auffaellig: ({ g, frisch }) => (leuteGeaendert && !!vorher && menge(g.attendees ?? []) !== menge(vorher))
      || keys.some((k) => !istLeuteFeld(k) && k !== "projectId" && !sameJson(feld(frisch, k), feld(alt, k))),
  });

  async function patch(id: string): Promise<ExecResult | null> {
    let abgelehnt: string | undefined;
    for (let i = 0; ; i++) {
      const da = await lesen(id, abgelehnt);
      if (!da) return null;
      const { g, frisch } = da;
      const online = g.isOnlineMeeting || !!g.onlineMeeting;
      // Teams-Besprechung: ein Klartext-Body nähme die Beitrittsdaten mit. Nur die Beschreibung bleibt zurück (eigene
      // Eingabe kopierbar im Hinweis), Zeit, Titel, Ort und Teilnehmer gehen hinaus (#419). Bei Wiederholung kann sie schon dastehen.
      const textZurueck = online && TEXT.some((k) => keys.includes(k) && !sameJson(feld(e, k), feld(alt, k)) && !sameJson(feld(e, k), feld(frisch, k)));
      const schreibKeys = textZurueck ? keys.filter((k) => !(TEXT as readonly string[]).includes(k)) : keys;
      const vertraut = !master && !op.data?.aussen && !eventRecipients(x.s, frisch).length && !!g.changeKey && g.changeKey === e.graph?.etag;
      const { neu, fields } = terminFelder(alt, e, frisch, schreibKeys, vertraut, x.ctx.terminVorgemerkt);
      // Eine inzwischen widerrufene Einladung darf auch aus einem älteren Auftrag nicht hinausgehen.
      const aktuell = (x.ctx.jetzt?.() ?? x.s).events.find((y) => y.id === e.id);
      if (!aktuell) return gone();
      const zulassen = new Set([...(vorher ?? []), ...teilnehmerVon(x, aktuell)].map(adresse));
      const liste = leuteGeaendert ? teilnehmerListe(g.attendees ?? [], vorher, nachher.filter((a) => zulassen.has(adresse(a)))) : null;
      if (liste) {
        const an = eventFrom(x.s, { ...g, attendees: liste }, undefined, e.ownerId, eigen);
        for (const k of LEUTE_FELDER) Object.assign(neu, { [k]: an[k] });
        fields.attendeeIds = neu.attendeeIds;
        // Auch ein Link nur im href des Online-Termins ist intern. In der Klartextfassung fehlt er bereits.
        if (online && hasAppLink(g.body?.content)) {
          const dazu = unterschied(eventRecipients(x.s, frisch), eventRecipients(x.s, neu), (a) => klein(a.email)).dazu;
          if (outsideRecipients(x.s, { to: dazu, cc: [] }).length) return onlineKonflikt(e, true);
        }
      }
      const body = eventBody(x, neu, fields, frisch, liste, g);
      // Ganz anhalten nur, wenn erst ein externer Gast das Kürzen der App-Links erfordern würde.
      if (online && "body" in body) return onlineKonflikt(e, true);
      const schreiben = Object.keys(body).length > 0;
      if (textZurueck && !schreiben) return onlineKonflikt(e);
      let ref = g;
      if (schreiben) {
        const wirkung = eventAussen(x.s, frisch, neu, Object.keys(fields));
        const hinaus = master && textZurueck ? { ...neu, description: e.description, extraAttendees: e.extraAttendees } : neu;
        const held = terminOffen(x, op, wirkung?.an ?? [], hinaus, master ? e : neu);
        if (held) return held;
        // Dauerhaft abgelehnte Kennung (#419): ohne Gäste nach drei Ablehnungen derselben Fassung in dieser Runde ohne
        // If-Match schreiben wie früher. Mit Gästen erst, wenn dieselbe Fassung seit `KENNUNG_MS` abgelehnt wird.
        const gaeste = menge(g.attendees ?? []) !== "" || (!!liste && menge(liste) !== "");
        const kennung = !gaeste || (!!abgewiesen && abgewiesen.fassung === g.changeKey && jetzt() - abgewiesen.seit >= KENNUNG_MS);
        const headers = { ...UTC, ...ifMatch(g.changeKey, abgelehnt, i, op.kind, kennung) };
        // außenwirkung: Teilnehmer bekommen eine Aktualisierung, Neue eine Einladung, Entfernte eine Absage – Nutzer bestätigt die Rückfrage
        const res = await x.call<GEvent>({ method: "PATCH", path: `${base}/events/${id}`, body, headers, once: true }, [404, 412]);
        if (res.status === 404) return null;
        if (res.status === 412) {
          abgelehnt = g.changeKey;
          if (i < VERSUCHE - 1) continue;
          if (abgelehnt && (!abgewiesen || abgewiesen.seit > jetzt())) await merkeAbgewiesen({ fassung: abgelehnt, seit: jetzt() });
          throw warten();
        }
        ref = res.body ?? g;
      } else if (erstNachsehen(x)) zweiterLauf(op, "Änderung steht schon in Outlook"); // i18n-ignore (Protokoll)

      const zurueck = textZurueck ? onlineKonflikt(e) as Extract<ExecResult, { status: "conflict" }> : undefined;
      const fertig = done((s) => patchItem(s.events, e.id, (y) => {
        if (master) {
          y.graph = { id: ref.id ?? id, etag: ref.changeKey, webUrl: ref.webLink ?? g.webLink };
          if (master.linkKey) y.linkKey = `${master.linkKey}@${day}`;
        } else if (y.graph) {
          y.graph.id = ref.id ?? id;
          y.graph.etag = ref.changeKey ?? y.graph.etag;
          clearConflict(y);
        }
        // Zusammengehörige Felder auch lokal übernehmen. Änderungen seit dem Absenden bleiben stehen.
        const mitnehmen = (gruppe: readonly TerminFeld[]) => {
          for (const k of gruppe) {
            if (!sameJson(y[k], e[k]) || sameJson(y[k], neu[k])) continue;
            if (x.ctx.terminVorgemerkt?.(e.id, k, neu[k])) continue;
            if (neu[k] === undefined) delete y[k];
            else Object.assign(y, { [k]: neu[k] });
          }
        };
        if (master || ZEIT.some((k) => keys.includes(k))) mitnehmen(ZEIT);
        if (master || ORT.some((k) => keys.includes(k))) mitnehmen(ORT);
        if (!textZurueck && (leuteGeaendert || TEXT.some((k) => keys.includes(k)))) mitnehmen(TEXT);
        if (META.some((k) => k in fields)) mitnehmen(META);
        if (master) mitnehmen(["title", "online", "reminderMin", "showAs"]);
        if (leuteGeaendert) teilnehmerUebernehmen(s, y, nachher, liste ?? g.attendees ?? []);
      }));
      if (!zurueck || fertig.status !== "done") return fertig;
      // Der Rest ist draußen. Die Beschreibung steht im Hinweis und als Marke am Termin.
      return { ...fertig, keepMark: true, apply: (s) => {
        fertig.apply?.(s);
        zurueck.apply?.(s);
        patchItem(s.events, e.id, (y) => { if (y.graph) y.graph.conflict = { at: new Date().toISOString(), text: zurueck.text }; });
      } };
    }
  }

  if (master) {
    const inst = await instanceOn(x, base, master.graph!.id, !!master.allDay, day)
      ?? (dayKey(e.start) !== day && await instanceOn(x, base, master.graph!.id, !!master.allDay, day, dayKey(e.start)));
    // Gelöscht oder nicht mehr eindeutig auffindbar: niemals als neue Besprechung samt Einladungen anlegen.
    if (!inst) terminKonflikt();
    return (await patch(inst.id)) ?? terminKonflikt();
  }
  const id = e.graph!.id;
  const res = await patch(id);
  if (res) return res;
  // 404: über die berg:work-ID neu suchen (#291) und dort ebenfalls frisch lesen.
  const found = await findByLocalId(x, `${base}/events`, e.id);
  if (found && found.id !== id) return (await patch(found.id)) ?? weg(tr("sync.eventNoLongerExistsIn"));
  return weg(tr("sync.eventNoLongerExistsIn"));
}

/** Abgehakt (Einzeltermin bzw. Vorkommen einer Serie) und Herkunftsmail als erweiterte Eigenschaft (graph/map.ts `eventMetaOf`) */
function eventMeta(e: CalendarEvent): string {
  const days = e.doneDays && Object.keys(e.doneDays).length ? e.doneDays : undefined;
  if (!e.doneAt && !days && !e.fromConversation) return "";
  return JSON.stringify({ ...(e.doneAt ? { done: e.doneAt } : {}), ...(days ? { days } : {}), ...(e.fromConversation ? { conversation: e.fromConversation } : {}) });
}

function calendarBase(x: Exec, ownerId: ID, ownerEmail?: string): string {
  if (ownerId === x.s.me) return "/me";
  const email = ownerEmail ?? x.person(ownerId)?.email;
  if (!email) throw new Stop({ status: "failed", text: tr("sync.calendarWithoutOwner") });
  return `/users/${encodeURIComponent(email)}`;
}

/** Eine auf diesen Tag verschobene fremde Ausnahme gehört zu ihrem ursprünglichen Tag. */
function passtZumTag(i: GEvent, masterGid: string, day: string, stammGanztags: boolean) {
  if (i.isCancelled || i.seriesMasterId !== masterGid || (i.type === "exception" && !i.originalStart)) return false;
  return !!(i.originalStart || i.start?.dateTime) && originalDay(i, stammGanztags) === day;
}

/** Nach verlorener Antwort auch am Ziel suchen. Keine Schreibentscheidung bei mehreren Treffern. */
async function instanceOn(x: Exec, base: string, masterGid: string, stammGanztags: boolean, day: string, suche = day): Promise<{ id: string } | null> {
  const from = addDays(fromDayKey(suche), -1).toISOString();
  const to = addDays(fromDayKey(suche), 2).toISOString();
  const res = await x.call<{ value: GEvent[] }>({
    method: "GET",
    path: `${base}/events/${masterGid}/instances?startDateTime=${encodeURIComponent(from)}&endDateTime=${encodeURIComponent(to)}&$select=id,start,isAllDay,originalStart,seriesMasterId,type,isCancelled`,
    headers: { prefer: 'outlook.timezone="UTC"' },
  }, [404]);
  if (res.status === 404) return null;
  const treffer = res.body.value.filter((i) => passtZumTag(i, masterGid, day, stammGanztags));
  return treffer.length === 1 ? treffer[0]! : null;
}

/**
 * Gibt es die Besprechung im eigenen Kalender noch (vor dem Lösen „in Outlook gelöscht“)? `true` = ja, ohne Angaben;
 * sonst die gefundene Fassung (z. B. weit verschoben, außerhalb des gelesenen Zeitraums) bzw. `false`.
 */
async function stillInCalendar(x: Exec, key: string): Promise<boolean | { subject?: string; start: { dateTime: string }; end: { dateTime: string }; isAllDay?: boolean }> {
  type Hit = { id: string; subject?: string; start: { dateTime: string }; end: { dateTime: string }; isAllDay?: boolean };
  const res = await x.call<{ value?: Hit[] }>({ method: "GET", path: `/me/events?$filter=${encodeURIComponent(`iCalUId eq '${key.replace(/'/g, "''")}'`)}&$select=id,subject,start,end,isAllDay`, headers: { prefer: 'outlook.timezone="UTC"' } }, [400]);
  // Filter abgelehnt: lieber stehen lassen als falsch lösen
  if (res.status === 400) return true;
  return res.body?.value?.[0] ?? false;
}

/** termine.json war verschwunden: bekannte Einträge zurückschreiben (nur, was dort fehlt) */
async function restoreLinks(x: Exec, projectId: ID): Promise<ExecResult> {
  const p = x.s.projects.find((y) => y.id === projectId);
  const cache = x.s.eventLinks?.[projectId];
  if (!p || !cache || !linkStorage(p) || !p.graph?.id) return done();
  const res = await updateLinkFile(x, p.graph.extra!.driveId!, p.graph.extra!.folderId!, (events) => {
    let changed = false;
    for (const [k, v] of Object.entries(cache.entries))
      if (!events[k]) {
        events[k] = v;
        changed = true;
      }
    return changed;
  });
  if ("denied" in res) return { status: "failed", text: res.denied };
  const item = res.item;
  return done(item ? (d) => void ((d.eventLinks = { ...(d.eventLinks ?? {}) }), (d.eventLinks[projectId] = { etag: item.eTag, itemId: item.id, entries: res.events, known: true })) : undefined);
}

/**
 * Zuordnung in die Projektdaten schreiben: neues Projekt bekommt den Eintrag (mit Titel/Zeit für Mitglieder ohne
 * Kopie), das vorige einen gelösten Eintrag. Nur Projekte, deren Mitglied ich bin; fehlen Schreibrechte, bleibt die
 * Zuordnung in der eigenen Kopie und der Termin zeigt den Grund (`linkError`).
 */
async function setEventLink(op: GraphOp, x: Exec): Promise<ExecResult> {
  let e = x.s.events.find((y) => y.id === op.ref);
  const data = op.data ?? {};
  if (data.restore) return restoreLinks(x, data.restore as ID);
  // Offline umgeordnet, dann lokal gelöscht. Nach abgelehnter Absage zählt die
  // eigene Kopie in Outlook, einschließlich des Schutzes privater Termine.
  if (!e && !data.gone && data.graphId && op.fields?.projectId) {
    const dort = await x.call<GEvent>({ method: "GET", path: `/me/events/${data.graphId}?$select=${EVENT_SELECT}`, headers: UTC }, [404]);
    if (dort.status !== 404) {
      if (!data.key || dort.body.iCalUId !== data.key) return { status: "conflict", text: tr("hw.warum.clash") };
      e = eventFrom(x.s, dort.body, undefined, x.s.me, klein(x.person(x.s.me)?.email ?? ""));
    }
  }
  // umgeordnet und danach gelöscht: nur noch aus dem vorigen Projekt nehmen
  if (!e && !data.gone && (data.refresh || !op.base?.projectId)) return gone();
  if (e && !e.linked && !e.graph) x.defer(tr("sync.eventStillInOutlook"));
  const master = e?.seriesId ? x.s.events.find((m) => m.id === e.seriesId) : undefined;
  const key: string | undefined = (e?.linked ? e.linkKey : undefined) ?? e?.linkKey ?? (data.key as string | undefined);
  if (!key) {
    if (master && !master.linkKey) x.defer(tr("sync.eventStillInOutlook"));
    // ohne Schlüssel (z. B. Outlook liefert keinen): nur die eigene Markierung, wie bis 0.1.19
    return done();
  }
  const to = (e || data.gone ? op.fields?.projectId ?? null : null) as ID | null;
  const from = (op.base?.projectId ?? null) as ID | null;
  if (data.verify) {
    const found = await stillInCalendar(x, key);
    if (found === true) return done();
    if (found && from) {
      // nur verschoben (außerhalb des gelesenen Zeitraums): Zeit im Eintrag nachziehen, sonst fragte jeder Abruf erneut
      const { start, end } = eventTimesFromGraph(found);
      const p = x.s.projects.find((y) => y.id === from);
      if (!p || !linkStorage(p) || !p.graph?.id) return done();
      const res = await updateLinkFile(x, p.graph.extra!.driveId!, p.graph.extra!.folderId!, (events) => {
        const old = events[key];
        if (!old || old.removed || (old.start === start && old.end === end)) return false;
        events[key] = { ...old, start, end, ...(found.subject !== undefined && old.title !== undefined ? { title: found.subject } : {}) };
        return true;
      });
      const item = "denied" in res ? null : res.item;
      return done(item && !("denied" in res) ? (d) => void ((d.eventLinks = { ...(d.eventLinks ?? {}) }), (d.eventLinks[from] = { etag: item.eTag, itemId: item.id, entries: res.events, known: true })) : undefined);
    }
  }
  const at = new Date((op as { createdAt?: number }).createdAt ?? Date.now()).toISOString();
  const me = x.person(x.s.me);
  const stamp = { by: x.s.me, ...(me?.name ? { byName: me.name } : {}), at };
  const written: Record<ID, { item: { id: string; eTag?: string } | null; events: Record<string, EventLinkEntry> }> = {};
  const applies: ((d: State) => void)[] = [];
  let denied: { projectId: ID; text: string } | undefined;
  const write = async (projectId: ID, change: (events: Record<string, EventLinkEntry>) => boolean) => {
    const p = x.s.projects.find((y) => y.id === projectId);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (!p) return void dateiLog("info", "termine.json", kurz(projectId), "nicht geschrieben: Projekt unbekannt");
    // Projekt ohne Ablage in Microsoft 365: nie still – Ordner wird gerade angelegt → später; sonst sichtbar „nur auf
    // diesem Gerät“, nachgetragen, sobald der Ort bekannt ist (planLinkRepairs)
    const where = linkTarget(x, p);
    // i18n-ignore (Protokoll, nicht für Nutzer)
    if (where !== "ok") return void (dateiLog("info", "termine.json", kurz(projectId), "nicht geschrieben: Projekt ohne Ablage in Microsoft 365 – Zuordnung vorerst nur auf diesem Gerät"), (denied = { projectId, text: where }));
    // wer nicht im Projektteam ist, ordnet trotzdem fürs Team zu (#276, wie bei Mails)
    // Ordner-Projekt ohne projekt.json: erst anlegen, sonst lesen die anderen termine.json nicht
    if (!p.graph?.id) {
      const woke = await (await handlerFor("project.doc"))({ key: `project.doc:${p.id}`, kind: "project.doc", ref: p.id }, x);
      if (woke.status !== "done") return void (denied = { projectId, text: "text" in woke ? woke.text : tr("sync.fileIsChangingRightNow") });
      if (woke.apply) applies.push(woke.apply);
    }
    const res = await updateLinkFile(x, p.graph!.extra!.driveId!, p.graph!.extra!.folderId!, change);
    if ("denied" in res) denied = { projectId, text: res.denied };
    else written[projectId] = res;
  };
  const snap = e ? (e.linked ? { ...snapshotOf(e), organizer: undefined } : snapshotOf(e)) : {};
  for (const k of Object.keys(snap) as (keyof typeof snap)[]) if (snap[k] === undefined) delete snap[k];
  if (data.refresh && to) {
    // nur Titel/Zeit auffrischen; wer wann zugeordnet hat, bleibt (Reihenfolge bei Widerspruch)
    await write(to, (events) => {
      const old = events[key];
      if (!old || old.removed) return false;
      const next: EventLinkEntry = { by: old.by, ...(old.byName ? { byName: old.byName } : {}), at: old.at, ...snap };
      if (JSON.stringify(next) === JSON.stringify(old)) return false;
      events[key] = next;
      return true;
    });
  } else {
    if (to)
      await write(to, (events) => {
        const old = events[key];
        // Nachtragen: steht dort inzwischen etwas (zugeordnet oder gelöst), gilt das
        if (data.heal && old) return false;
        if (old && !old.removed && old.by === stamp.by && JSON.stringify({ ...old, at: "" }) === JSON.stringify({ ...stamp, ...snap, at: "" })) return false;
        events[key] = { ...stamp, ...snap };
        return true;
      });
    if (from && from !== to)
      await write(from, (events) => {
        const old = events[key];
        if (old?.removed) return false;
        // in der Zwischenzeit jemand anderes neu zugeordnet (neuer als meine Änderung): nicht still lösen
        if (old && old.at > at) return false;
        events[key] = { ...stamp, removed: true };
        return true;
      });
  }
  const apply = (d: State) => {
    for (const fn of applies) fn(d);
    d.eventLinks = { ...(d.eventLinks ?? {}) };
    for (const [pid, r] of Object.entries(written)) if (r.item) d.eventLinks[pid] = { etag: r.item.eTag, itemId: r.item.id, entries: r.events, known: true };
    patchItem(d.events, op.ref, (y) => {
      if (denied && to && denied.projectId === to) y.linkError = { projectId: to, text: denied.text, at: new Date().toISOString(), ...(denied.text === tr("termine.linkOnlyHere") ? { local: true as const } : {}) };
      else delete y.linkError;
    });
  };
  // Schreiben ins neue Projekt abgelehnt: Zuordnung bleibt in der eigenen Kopie, sichtbar am Termin und im Protokoll
  if (denied && denied.projectId === to) return { status: "failed", text: denied.text, apply };
  // voriges Projekt nicht lösbar (nicht Mitglied): bleibt als Widerspruch sichtbar
  return done(apply, denied?.text);
}

// ---------------------------------------------------------------- Zeitsegmente (Outlook-Zeitkalender)

const UTC = { prefer: 'outlook.timezone="UTC"' };

/** Zeitkalender finden (Eigenschaft, ältere am Namen) bzw. in Nutzersprache anlegen */
async function timeCalendar(x: Exec): Promise<{ id: string; created: boolean }> {
  const known = x.s.graph?.docs?.timeCalendar?.id;
  if (known) return { id: known, created: false };
  const list = await x.call<{ value: Parameters<typeof findTimeCalendar>[0] }>({ method: "GET", path: CALENDAR_LIST });
  const hit = findTimeCalendar(list.body.value);
  if (hit) return { id: hit, created: false };
  const res = await x.call<{ id: string }>({
    method: "POST",
    path: "/me/calendars",
    body: { name: timeCalendarName(), color: "lightGray", singleValueExtendedProperties: [{ id: PROP_KIND, value: TIME_CALENDAR_MARK }] },
  });
  return { id: res.body.id, created: true };
}

const segList = (s: State, kind: SegKind): (ActivityInterval | WorkInterval)[] => (kind === "activity" ? s.activities : s.work);

const setTimeCalendar = (s: State, id: string) => (s.graph = { pending: s.graph?.pending ?? 0, ...s.graph, docs: { ...(s.graph?.docs ?? {}), timeCalendar: { id } } });

async function segmentCreate(op: GraphOp, x: Exec, kind: SegKind): Promise<ExecResult> {
  const seg = find(segList(x.s, kind), op.ref, tr("sync.timeSegment"));
  if (seg.graph || !seg.end) return gone();
  const cal = await timeCalendar(x);
  const collection = `/me/calendars/${cal.id}/events`;
  let created = x.ctx.unknown || op.data?.check ? await findByLocalId(x, collection, seg.id) : null;
  // außenwirkung: niemand – eigener Zeitkalender ohne Teilnehmer – Nutzer erfasst die Tätigkeit
  created ??= (await x.call<{ id: string; changeKey?: string; webLink?: string }>({ method: "POST", path: collection, body: segmentBody(x.s, seg, kind), headers: UTC })).body;
  const ref = { id: created.id, etag: created.changeKey, webUrl: created.webLink };
  return done((s) => {
    setTimeCalendar(s, cal.id);
    patchItem(segList(s, kind), seg.id, (y) => (y.graph = ref));
  }, cal.created ? tr("sync.calendarCreatedInOutlook", { name: timeCalendarName() }) : undefined);
}

async function segmentPatch(op: GraphOp, x: Exec, kind: SegKind): Promise<ExecResult> {
  const seg = find(segList(x.s, kind), op.ref, tr("sync.timeSegment"));
  if (!seg.graph) return segmentCreate(op, x, kind);
  const gid = seg.graph.id;
  const ifMatch = (etag?: string) => (etag ? { ...UTC, "if-match": `W/"${etag}"` } : UTC);
  // außenwirkung: niemand – eigener Zeitkalender ohne Teilnehmer (Tätigkeiten) – Nutzer ändert die Tätigkeit
  const res = await x.call<{ changeKey?: string }>({ method: "PATCH", path: `/me/events/${gid}`, body: segmentBody(x.s, seg, kind, op.fields), headers: ifMatch(seg.graph.etag) }, [404, 412]);
  if (res.status === 404) {
    // In Outlook gelöscht, während Bergwork änderte: Löschen gewinnt, Segment bleibt wiederherstellbar
    return done((s) => {
      const list = segList(s, kind);
      const cur = list.find((y) => y.id === seg.id);
      if (!cur) return;
      if (kind === "activity") s.activities = s.activities.filter((y) => y.id !== seg.id);
      else s.work = s.work.filter((y) => y.id !== seg.id);
      const text = tr("sync.deletedInOutlook", { segmentSubject: segmentSubject(s, cur, kind) });
      s.timeNotices = [...(s.timeNotices ?? []), { id: `tn-${Date.now().toString(36)}`, at: new Date().toISOString(), kind: "deleted", text, ...(kind === "activity" ? { activity: { ...(cur as ActivityInterval), graph: undefined } } : { work: { ...(cur as WorkInterval), graph: undefined } }) }];
    });
  }
  if (res.status !== 412) return done((s) => patchItem(segList(s, kind), seg.id, (y) => y.graph && ((y.graph.etag = res.body?.changeKey ?? y.graph.etag), clearConflict(y))));
  // 412: Outlook hat den Termin auch geändert. Gleiches Feld → Outlook gewinnt, andere Felder → zusammenführen.
  const remote = (await x.call<{ subject?: string; start: { dateTime: string }; end: { dateTime: string }; changeKey?: string }>({ method: "GET", path: `/me/events/${gid}?$select=subject,start,end,changeKey`, headers: UTC })).body;
  const theirs: Record<string, unknown> = { start: fromGraphTime(remote.start), end: fromGraphTime(remote.end), subject: remote.subject ?? "" };
  const keys = Object.keys(op.fields ?? {});
  // Bekannter Stand je Feld: Basis der eigenen Änderung, sonst der (unveränderte) lokale Wert
  const ours = segmentFields(x.s, seg, kind);
  const known = (k: string) => (op.base && k in op.base ? op.base[k] : ours[k]);
  const outlookChanged = Object.keys(theirs).filter((k) => k in ours && JSON.stringify(theirs[k]) !== JSON.stringify(known(k)));
  const clash = keys.filter((k) => outlookChanged.includes(k));
  const rest = Object.fromEntries(keys.filter((k) => !clash.includes(k)).map((k) => [k, op.fields![k]]));
  let etag = remote.changeKey;
  if (Object.keys(rest).length) {
    // außenwirkung: niemand – eigener Zeitkalender ohne Teilnehmer – Wiederholung derselben Änderung
    const retry = await x.call<{ changeKey?: string }>({ method: "PATCH", path: `/me/events/${gid}`, body: segmentBody(x.s, { ...seg, ...(outlookChanged.includes("start") ? { start: theirs.start as string } : {}), ...(outlookChanged.includes("end") ? { end: theirs.end as string } : {}) }, kind, rest), headers: ifMatch(etag) }, [412]);
    if (retry.status === 412) throw new Stop({ status: "retry", error: tr("sync.eventIsChangingInOutlook") });
    etag = retry.body?.changeKey ?? etag;
  }
  const label: Record<string, string> = { start: tr("common.start"), end: tr("common.end"), subject: tr("common.title") };
  return {
    status: "done",
    keepMark: clash.length > 0,
    apply: (s) =>
    patchItem(segList(s, kind), seg.id, (y) => {
      if (outlookChanged.includes("start")) y.start = theirs.start as string;
      if (outlookChanged.includes("end") && y.end) y.end = theirs.end as string;
      if (kind === "activity" && outlookChanged.includes("subject")) {
        const a = y as ActivityInterval;
        if (theirs.subject === defaultSubject(s, a)) delete a.title;
        else a.title = theirs.subject as string;
      }
      if (kind === "activity" && (outlookChanged.includes("start") || outlookChanged.includes("end"))) coverWithWork(s, y as ActivityInterval);
      y.graph = { ...(y.graph ?? { id: gid }), etag };
      if (clash.length) {
        const text = tr("sync.changedInOutlookAtThe", { join: clash.map((k) => label[k] ?? k).join(", ") });
        y.graph.conflict = { at: new Date().toISOString(), text };
        s.timeNotices = [...(s.timeNotices ?? []), { id: `tn-${Date.now().toString(36)}c`, at: new Date().toISOString(), kind: "conflict", text: `${segmentSubject(s, y, kind)}: ${text}`, ref: y.id }];
      }
    }),
  };
}

async function segmentDelete(op: GraphOp, x: Exec): Promise<ExecResult> {
  // außenwirkung: niemand – eigener Zeitkalender ohne Teilnehmer – Nutzer löscht die Tätigkeit
  await x.call({ method: "DELETE", path: `/me/events/${op.data!.graphId}` }, [404]);
  return done();
}

export const HANDLERS: Partial<Record<GraphOp["kind"], Handler>> = {

  // ------------------------------------------------------------ Kalender
  async "event.create"(op, x) {
    let e = find(x.s.events, op.ref, tr("common.event"));
    if (e.graph) return gone();
    // Entwurf: erst mit „Speichern“/„Einladung senden“ (domain/aussen.ts)
    if (e.draft) return gone();
    const base = calendarBase(x, e.ownerId);
    // mit Teilnehmern immer: eine zweite Einladung ist nicht zurückzuholen, und ohne Netz bleibt so kein Merker
    let created = erstNachsehen(x) || eventRecipients(x.s, e).length ? await findByLocalId(x, `${base}/events`, e.id, "id,changeKey,webLink,iCalUId") : null;
    if (created) relinked("event.create", e.id, created.id);
    if (created && x.ctx.wieder) zweiterLauf(op, "Termin steht schon in Outlook"); // i18n-ignore (Protokoll)
    if (!created) {
      const offen = await nichtGefunden(x, op, () => ({ status: "failed", text: tr("sync.sendUnsure") }), eventRecipients(x.s, e).length > 0);
      if (offen) return offen;
      const aktuell = (x.ctx.jetzt?.() ?? x.s).events.find((y) => y.id === e.id);
      if (!aktuell || aktuell.draft || aktuell.graph) return gone();
      e = aktuell;
      const held = terminOffen(x, op, eventAussen(x.s, undefined, e)?.an ?? [], e);
      if (held) return held;
      // `gesendet`: geht die Antwort verloren, zeigt der Vergleich damit, was hier seitdem geändert wurde (#439)
      await merkeAufruf(x, op, { transactionId: x.terminId(op), gesendet: Object.fromEntries(EVENT_FIELDS.map((k) => [k, e[k]])) });
      const vorPost = (x.ctx.jetzt?.() ?? x.s).events.find((y) => y.id === e.id);
      if (!vorPost || vorPost.draft || vorPost.graph) return gone();
      if (!sameJson(gastStand(e), gastStand(vorPost))) return { status: "retry", error: tr("sync.eventIsChangingRightNow"), afterMs: 1 };
    }
    const neu = !created;
    // außenwirkung: Teilnehmer (attendees) bekommen von Exchange eine Einladung – Nutzer drückt „Einladung senden“ (Empfänger sichtbar) bzw. bestätigt die Rückfrage
    created ??= (await x.call<{ id: string; changeKey?: string; webLink?: string; iCalUId?: string }>({ method: "POST", path: `${base}/events`, body: eventBody(x, e, undefined, undefined, [...teilnehmerVon(x, e), ...(e.resources ?? []).map((a) => ({ emailAddress: { name: a.name, address: a.email }, type: "resource" }))]), headers: { prefer: 'outlook.timezone="UTC"' } })).body;
    // Schlüssel der Besprechung (gleich in allen Kopien) für die Projektzuordnung; eine eingefügte Kopie bekommt ihren eigenen
    const jetzt = x.ctx.jetzt?.() ?? x.s;
    const weiter = jetzt.events.find((y) => y.id === e.id);
    const gesendet = op.data?.gesendet as Partial<CalendarEvent> | undefined;
    const angelegt: CalendarEvent | undefined = neu ? e : gesendet && { ...e, ...Object.fromEntries(EVENT_FIELDS.map((k) => [k, gesendet[k]])) };
    const nachtrag = weiter && angelegt && eventPatch(jetzt, angelegt, weiter);
    const ical = (created as { iCalUId?: string }).iCalUId;
    return done(
      (s) =>
        patchItem(s.events, e.id, (y) => {
          y.graph = { id: created!.id, etag: created!.changeKey, webUrl: created!.webLink };
          if (ical) y.linkKey = ical;
          else delete y.linkKey;
          delete y.linked;
        }),
      tr("sync.eventCreatedInOutlook", { title: e.title }),
      nachtrag ? [nachtrag] : undefined,
    );
  },
  async "event.patch"(op, x) {
    const e = find(x.s.events, op.ref, tr("common.event"));
    if (e.draft) return gone();
    return terminSchreiben(op, x, e);
  },
  async "event.respond"(op, x) {
    const e = find(x.s.events, op.ref, tr("common.event"));
    const antwort = op.fields?.response ?? e.response;
    const action = RESPONSE_ACTION[antwort as keyof typeof RESPONSE_ACTION];
    if (!action || op.data?.zurueckgenommen) return gone();
    // Bis 0.1.106 blieb nach Strg+Z eine frühere Antwort in der Warteschlange.
    // Bei Widerspruch erst am Hinweis erneut versuchen, auch eine stille Zusage ändert den Kalender.
    if (x.ctx.wieder && !op.data?.stand && antwort !== e.response && !op.data?.nachgefragt)
      return { status: "failed", text: tr("hw.warum.clash"), nachfragen: true };
    // „Nicht senden“ (Rückfrage): zu-/absagen ohne Mail an den Organisator
    const quiet = op.data?.sendResponse === false;
    // Vor einer Antwort den tatsächlichen Organisator prüfen, nach unklarem Ausgang auch die Antwort.
    if (!quiet || erstNachsehen(x)) {
      const now = await x.call<GEvent & { responseStatus?: { time?: string } }>({ method: "GET", path: `${calendarBase(x, e.ownerId)}/events/${e.graph!.id}?$select=responseStatus,${EVENT_SELECT.replace("responseStatus,", "")}`, headers: UTC }, [404]);
      if (now.status === 404) return gone();
      const want = { accept: "accepted", decline: "declined", tentativelyAccept: "tentativelyAccepted" }[action as "accept"];
      // i18n-ignore (Protokoll, nicht für Nutzer)
      if (now.status === 200 && want && now.body.responseStatus?.response === want && x.ctx.wieder) zweiterLauf(op, "Antwort steht schon in Outlook"); // i18n-ignore (Protokoll)
      if (now.status === 200 && want && now.body.responseStatus?.response === want) return done(undefined, `Antwort auf Termin ${kurz(e.id)}: stand nach unklarem Ausgang schon, nicht erneut gesendet`);
      // Auftrag aus einem älteren Stand (#401): seitdem wurde (hier oder in Outlook) anders geantwortet – die neuere Antwort
      // nicht überschreiben, sondern nachfragen; „Erneut versuchen“ am Hinweis sendet dann
      const spaeter = Date.parse(now.status === 200 ? (now.body.responseStatus?.time ?? "") : "");
      if (x.ctx.wieder && spaeter > seitWann(op) && !op.data?.nachgefragt) {
        await x.ctx.merke?.({ data: { nachgefragt: true }, nurAuftrag: true });
        zweiterLauf(op, "inzwischen anders geantwortet, nachgefragt"); // i18n-ignore (Protokoll)
        return { status: "conflict", text: tr("hw.warum.clash") };
      }
      if (!quiet) {
        const termin = eventFrom(x.s, now.body, undefined, e.ownerId, klein(x.person(e.ownerId)?.email ?? ""));
        const an = responseAussen(termin)?.an;
        if (!an?.[0]?.email) return { status: "conflict", text: tr("hw.warum.clash") };
        const held = terminOffen(x, { ...op, fields: { response: antwort } }, an, termin);
        if (held) return held;
      }
    }
    if (op.data?.zurueckgenommen) return gone();
    // außenwirkung: Organisator bekommt die Antwort-Mail (nur mit sendResponse true) – Nutzer klickt Zusagen/Absagen und bestätigt „Antwort senden?“
    await x.call({ method: "POST", path: `${calendarBase(x, e.ownerId)}/events/${e.graph!.id}/${action}`, body: { sendResponse: !quiet } });
    return done();
  },
  async "event.cancelOccurrence"(op, x) {
    const e = find(x.s.events, op.ref, tr("common.event"));
    const base = calendarBase(x, e.ownerId);
    const inst = await instanceOn(x, base, e.graph!.id, !!e.allDay, op.data!.day);
    if (!inst) return weg(tr("sync.eventNoLongerExistsIn"));
    return terminAbsagen(x, op, base, inst.id, e.ownerId);
  },
  async "event.detach"(op, x) {
    const e = find(x.s.events, op.ref, tr("common.event"));
    if (e.graph) return gone();
    const master = x.s.events.find((m) => m.id === op.data!.masterId);
    if (!master?.graph) x.defer(tr("sync.seriesNotInOutlookYet"));
    return terminSchreiben(op, x, e, master!);
  },
  async "eventLink.set"(op, x) {
    return setEventLink(op, x);
  },
  async "event.delete"(op, x) {
    const base = calendarBase(x, op.data!.ownerId, op.data!.ownerEmail);
    const res = await terminAbsagen(x, op, base, op.data!.graphId, op.data!.ownerId);
    const z = op.data!.zuordnung as { projectId: ID; key: string } | undefined;
    if (res.status !== "done" || !z || op.data!.zurueckgenommen) return res;
    return { ...res, follow: [{ key: `eventLink.set:${op.ref}`, kind: "eventLink.set", ref: op.ref, fields: { projectId: null }, base: { projectId: z.projectId }, data: { key: z.key, gone: true } }] };
  },

  // ------------------------------------------------------------ Zeitsegmente
  "segment.create": (op, x) => segmentCreate(op, x, "activity"),
  "segment.patch": (op, x) => segmentPatch(op, x, "activity"),
  "segment.delete": (op, x) => segmentDelete(op, x),
  "workSegment.create": (op, x) => segmentCreate(op, x, "work"),
  "workSegment.patch": (op, x) => segmentPatch(op, x, "work"),
  "workSegment.delete": (op, x) => segmentDelete(op, x)
};
