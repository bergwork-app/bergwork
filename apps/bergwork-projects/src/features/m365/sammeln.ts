// Eingaben des Strukturmodells (struktur.ts) aus Store, Abgleich, Dateiabgleich, Hinweisen und Anfrage-Rekorder – geteilt
// von der Übersicht „Microsoft 365“ (#329) und der Ansicht „Ablagen“ (#335). Nachgeladen, nicht im Startpfad.

import type { State } from "../../domain/types";
import { isNative, platform } from "../../platform";
import type { Hinweis } from "../../platform/hinweise";
import { onlineHere, syncedHere } from "../../platform/filesync-here";
import { storageLocalPath } from "../../platform/localfs";
import { graphSync } from "../../graph/boot";
import { letzteAnfragen, zaehler } from "../../graph/anfragen";
import type { StrukturInput } from "./struktur";

/** Ablagen, deren lokaler Ordner fehlt (Hinweis `ordner:<Ablage>`), mit „seit“ */
export function fehlendeOrdner(hinweise: Hinweis[]): Map<string, number> {
  const missing = new Map<string, number>();
  // nur `ordner:<id>` (platform/hinweis-melden.ts meldeOrdnerFehlt), nicht `ordner:anlegen:…`/`ordner:doppelt:…`
  for (const h of hinweise) if (/^ordner:[^:]+$/.test(h.key)) missing.set(h.key.slice("ordner:".length), h.seit);
  return missing;
}

/** Projektordner, die in Microsoft 365 fehlen (#353, graph/auftrag-hinweis.ts `meldeProjektordnerFehlt`): Projekt-ID → seit */
export function fehlendeProjektordner(hinweise: Hinweis[]): Map<string, number> {
  const fehlt = new Map<string, number>();
  for (const h of hinweise) if (h.key.startsWith("projektordner:")) fehlt.set(h.key.slice("projektordner:".length), h.seit);
  return fehlt;
}

/** Prüfungen (tests/*.spec.ts über `__bergworkMod`): Pausen und Einschränkungen des Abgleichs wie aus graph/pull.ts */
let pruefAbgleich: Pick<StrukturInput, "pauses" | "limited"> | null = null;
export function abgleichFuerPruefung(x: Pick<StrukturInput, "pauses" | "limited"> | null): void {
  pruefAbgleich = x;
}

export function strukturInput(s: State, hinweise: Hinweis[], now: number): StrukturInput {
  const sync = graphSync();
  const status = sync?.status();
  const device = s.devices?.find((d) => d.id === platform.info.deviceId);
  const main = s.setup?.projectsStorage;
  return {
    state: s,
    now,
    native: isNative,
    pauses: pruefAbgleich?.pauses ?? sync?.areaPauses?.() ?? [],
    limited: pruefAbgleich?.limited ?? status?.limited ?? [],
    lastSync: status?.lastSync ?? s.graph?.lastSync,
    synced: syncedHere(s),
    online: onlineHere(s),
    missing: fehlendeOrdner(hinweise),
    mainLocal: main && device ? storageLocalPath(main, device) !== null : null,
    anfragen: letzteAnfragen(),
    zaehler: zaehler(now),
  };
}
