// Frei/Gebucht eines Kollegen als Block (#178): Beschriftung und Tooltip wie Outlook („Gebucht“, „Mit Vorbehalt“ …),
// gemeinsam für Raster, Ganztagszeile, Monat, Agenda und Handy. Nie ein Termin: kein Öffnen, Ziehen, Kopieren.

import type { State } from "../../domain/types";
import { fmtDate, fmtTime, sameDay } from "../../domain/dates";
import { t as tr } from "../../i18n";
import "../../i18n/planung";
import type { Block } from "./model";

const STATUS_TEXT = {
  busy: () => tr("planung.fb.busy"),
  tentative: () => tr("planung.fb.tentative"),
  oof: () => tr("planung.fb.oof"),
  elsewhere: () => tr("planung.fb.elsewhere"),
} as const;

export function freeBusyStatus(b: Block): string {
  return STATUS_TEXT[b.fb?.showAs ?? "busy"]();
}

/** Titel im Block: Status; bei Freigabe „Titel und Orte“ der Betreff (wie Outlook) */
export function freeBusyTitle(b: Block): string {
  return b.fb?.subject || freeBusyStatus(b);
}

export function freeBusyTip(s: State, b: Block): string {
  const name = s.people.find((p) => p.id === b.userId)?.name ?? "";
  const a = new Date(b.start);
  const z = new Date(b.end);
  const when = sameDay(a, new Date(b.end - 1)) ? `${fmtTime(a)} – ${fmtTime(z)}` : `${fmtDate(a)} ${fmtTime(a)} – ${fmtDate(z)} ${fmtTime(z)}`;
  return [tr("planung.fb.of", { name }), freeBusyStatus(b), b.fb?.subject, b.fb?.location, when].filter(Boolean).join(" · ");
}

/** CSS-Klasse für „Anzeigen als“ (gleiche Muster wie Termine: gestreift = mit Vorbehalt/woanders, lila = abwesend) */
export const freeBusyClass = (b: Block): string => `is-freebusy is-show-${b.fb?.showAs ?? "busy"}`;
