// Kalenderkorrekturen: alle Änderungen an Zeitblöcken laufen über domain/time.ts (gleiche Regeln wie die
// Zeitleiste). Liegt eine Tätigkeit außerhalb der Arbeitszeit, wird nachgefragt.

import type { ID } from "../../domain/types";
import { moveActivity, moveWork, type TimeEditResult } from "../../domain/time";
import { deleteEvent, deleteSeries, moveEvent } from "../../domain/calendar";
import { fmtTime } from "../../domain/dates";
import { getMode, getState, mutate, undoThis } from "../../store/store";
import { eventById, parseOccurrence, serienZeitSetztZurueck, eventAccess } from "../../domain/calendar-series";
import type { CalendarEvent, State } from "../../domain/types";
import { eventConflicts } from "../../domain/conflicts";
import "../../i18n/ansichten";
import "../../i18n/planung";
import { getNav, selectItem } from "../../store/nav";
import { confirmAction, toast } from "../../store/ui";
import type { BlockKind } from "./model";
import { t } from "../../i18n";

export { eventAccess };

/** Bei Strg X, beim Einfügen und beim Ablegen zählt die aktuelle Freigabe. */
export function canMoveEvents(ids: ID[]) {
  const s = getState();
  for (const id of ids) {
    const ev = eventById(s, id);
    if (ev && eventAccess(s, ev).readOnly) {
      toast(t("termine.readOnly", { name: s.people.find((p) => p.id === ev.ownerId)?.name ?? "" }));
      return false;
    }
  }
  return true;
}

/** Menüeinträge können noch offen sein, wenn sich die Freigabe ändert. */
export function removeCalendarEvent(id: ID, onClose?: () => void, series = false) {
  const s = getState();
  const ev = eventById(s, id);
  if (!ev) return;
  if (eventAccess(s, ev).readOnly) return toast(t("termine.readOnly", { name: s.people.find((p) => p.id === ev.ownerId)?.name ?? "" }));
  if (series) mutate(t("calendar.seriesDeleted"), (d) => deleteSeries(d, id));
  else mutate(parseOccurrence(id) ? t("calendar.occurrenceDeleted") : t("calendar.eventDeleted"), (d) => deleteEvent(d, id));
  onClose?.();
  toast(series ? t("calendar.seriesDeleted2", { title: ev.title }) : t("common.deleted2", { title: ev.title }), { label: t("common.undo"), run: undoThis() });
}

const outside = () => t("common.outsideWorkingHours");

/** `ids`: alle Kopien eines zusammengefassten Termins (gleiche Besprechung in mehreren Kalendern) */
export function commitTimes(kind: BlockKind, id: ID, start: Date, end: Date, ids: ID[] = [id]): void {
  const s = getState();
  if (kind === "event") {
    const find = (x: ID) => s.events.find((e) => e.id === x || e.id === x.split("@")[0]);
    const ev = find(id);
    if (!canMoveEvents([id])) return;
    if (ev?.isOrganizer === false) return toast(t("calendar.onlyOrganizerCanMove"));
    const r = moveEvent(structuredClone(s), id, start, end);
    if (!r.ok) return toast(r.reason);
    let moved: ID | undefined;
    let done = false;
    // Mit Microsoft 365 aktualisiert Outlook die Kopien der Eingeladenen selbst: nur die Kopie des Organisators ändern
    // (sonst ginge je Kopie eine eigene Änderung raus bzw. scheiterte an fremden Kalendern). Beispieldaten: alle Kopien.
    const copies = getMode() === "demo" ? ids : ids.filter((x) => x === id || (find(x)?.isOrganizer !== false && !find(x)?.readOnly));
    mutate(t("calendar.eventMoved"), (d) =>
      copies.forEach((x) => {
        const r2 = moveEvent(d, x, start, end);
        if (x === id && r2.ok) (moved = r2.id), (done = true);
      }),
    );
    // Ein Vorkommen einer Serie wird beim Verschieben zum Einzeltermin → Auswahl mitnehmen
    if (moved && getNav().item === id) selectItem(moved);
    // moveEvent liefert eine neue ID nur für ein gelöstes Serienvorkommen
    if (done) warnConflicts(moved ?? id, start, end);
    return;
  }
  if (kind === "work") {
    const r = moveWork(structuredClone(s), id, start, end);
    if (!r.ok) return toast(r.reason);
    mutate(t("calendar.workingTimeCorrected"), (d) => void moveWork(d, id, start, end));
    if (r.overlap) toast(t("insights.overlapsWithOtherWorkingTime"), { label: t("common.undo"), run: undoThis() });
    return;
  }
  const r = moveActivity(structuredClone(s), id, start, end);
  if (r.ok) {
    mutate(t("calendar.activityCorrected"), (d) => void moveActivity(d, id, start, end));
    warnOverlap(r);
    return;
  }
  if (r.reason !== outside()) return toast(r.reason);
  const test = structuredClone(s);
  const r2 = moveActivity(test, id, start, end, { extendWork: true });
  if (!r2.ok) return toast(r2.reason);
  const a = test.activities.find((x) => x.id === id)!;
  const w = test.work.find((x) => x.id === a.workIntervalId)!;
  confirmAction(
    t("calendar.extendWorkingTime"),
    t("calendar.extend"),
    () => {
      mutate(t("calendar.activityCorrectedWorkingTimeExtended"), (d) => void moveActivity(d, id, start, end, { extendWork: true }));
      warnOverlap(r2);
    },
    { body: t("calendar.theActivityWouldBeOutside", { time: fmtTime(w.start), value: w.end ? fmtTime(w.end) : t("calendar.now") }) },
  );
}

/**
 * Tätigkeit überschneidet sich nach dem Verschieben/Nachtragen mit einer anderen (#208): kein Fehler, nur Warnung mit
 * Rückgängig – die Auswertung markiert den Block
 */
export function warnOverlap(r: TimeEditResult | undefined) {
  if (r?.ok && r.overlap) toast(t("insights.overlapsWithAnotherActivity"), { label: t("common.undo"), run: undoThis() });
}

/** Nach dem Verschieben: Überschneidung im Kalender des Termins (auch eines Kollegen) bzw. außerhalb der Arbeitszeit */
function warnConflicts(id: ID, start: Date, end: Date) {
  const s = getState();
  const ev = eventById(s, id);
  if (!ev) return;
  const c = eventConflicts(s, ev.ownerId, start, end, { allDay: ev.allDay, ignore: ev });
  const text = c.overlaps.length ? t("planung.movedOverlaps", { title: c.overlaps[0]! }) : c.outside ? t("planung.movedOutside") : null;
  if (text) toast(text, { label: t("common.undo"), run: undoThis() });
}

/**
 * „Ganze Serie“ ändern (Termindetail, Desktop und Handy): Setzt die Änderung einzeln geänderte Termine zurück
 * (domain/calendar-series.ts `serienZeitSetztZurueck`), erst nach Rückfrage. Abbrechen lässt alles, wie es war (#424).
 * Die Rückfrage wegen der Gäste kommt danach wie bisher beim Übertragen.
 */
export function serieAendern(s: State, id: ID, patch: Partial<Omit<CalendarEvent, "id">>, ausfuehren: () => void): void {
  if (!serienZeitSetztZurueck(s, id, patch)) return ausfuehren();
  confirmAction(t("calendar.seriesResetConfirm"), t("calendar.changeEntireSeries"), ausfuehren);
}
