// Hineinziehen, Einfügen und Dateiauswahl als Eintrag in den Aktivitäten (#296, Rückmeldung 03.12.2026: beim
// Verschieben vom Messgerät war kein Fortschritt zu sehen, auch nicht in den Aktivitäten).
//
// Der Weg einer hineingezogenen Datei hat zwei Schritte: Die App liest sie ein (upload.ts `prepareSome`, Inhalt in den
// Zwischenspeicher der App) und legt sie im Zustand an; der Dateiabgleich schreibt sie danach in den Ordner auf der
// Platte (platform/filesync.ts, Vorgang „create“), von dort lädt OneDrive hoch. Ein Eintrag für beides: Bytes, je zur
// Hälfte Einlesen und Schreiben (ohne Ordner auf der Platte – Web-Vorschau, Ablage nur in Microsoft 365 – zählt nur das
// Einlesen). Fertig heißt: liegt im Ordner. Was OneDrive danach hochlädt, kennt die App nicht und zeigt es nicht.
// Abbrechen hält das Einlesen an bzw. schreibt Übriges nicht mehr (Geschriebenes bleibt, wie im Explorer).

import type { ID } from "../../domain/types";
import { cancelTransfer, LOUD_BYTES, LOUD_ITEMS, startTransfer, type TransferHandle } from "../../platform/transfers";
import { watchWrites } from "../../platform/write-watch";
import { toast } from "../../store/ui";
import { t } from "../../i18n";
import "../../i18n/laufwerke";
import "../../i18n/auswahl";

export interface ImportRun {
  /** „Abbrechen“ gewählt */
  readonly canceled: boolean;
  /** Eine Datei ist eingelesen (Bytes) */
  read(bytes: number): void;
  /**
   * Im Zustand angelegt: Datei-Knoten → oberstes Element (Zeile im gezeigten Ordner) und Größe. `disk`: der Abgleich
   * schreibt sie auf die Platte; `settled` wartet, bis er damit fertig ist.
   */
  created(made: Map<ID, { top: ID; size: number }>, disk: boolean, settled: () => Promise<void>): Promise<void>;
  /** Nichts angelegt (abgebrochen, Rückfrage geschlossen) bzw. gescheitert */
  stop(error?: unknown): void;
}

/**
 * Eintrag „Nach „Ziel“ kopieren“ anlegen. `sizes`: Größen der Dateien (leere Ordner zählen nicht), `disk`: der Abgleich
 * schreibt in einen Ordner auf der Platte.
 */
export function startImport(sizes: number[], targetName: string, disk: boolean): ImportRun {
  const total = sizes.reduce((a, b) => a + b, 0);
  const count = sizes.length;
  // ohne Bytes (nur leere Ordner bzw. leere Dateien): Elemente zählen
  const byCount = total === 0;
  const all = byCount ? Math.max(1, count) : total;
  let canceled = false;
  const handle: TransferHandle = startTransfer({
    name: t("drives.copyingTo", { target: targetName }),
    kind: "copy",
    total: all,
    ...(byCount ? { unit: "items" as const } : {}),
    quiet: total < LOUD_BYTES && count < LOUD_ITEMS,
    cancel: () => void (canceled = true),
  });
  // je Byte: Einlesen und Schreiben je zur Hälfte, ohne Platte nur Einlesen
  const readShare = disk ? 0.5 : 1;
  let readBytes = 0;
  let readCount = 0;
  let written = 0;
  let writtenCount = 0;
  const report = () => {
    if (byCount) handle.progress(Math.min(all, readCount * readShare + writtenCount * (1 - readShare)), all);
    else handle.progress(Math.min(all, readBytes * readShare + written * (1 - readShare)), all);
  };
  const finish = (error?: unknown) => {
    if (canceled) return void toast(t("auswahl.copyCanceled"));
    if (error) handle.fail(error);
    else handle.done();
  };
  return {
    get canceled() {
      return canceled;
    },
    read(bytes) {
      readBytes += bytes;
      readCount += 1;
      report();
    },
    async created(made, onDisk, settled) {
      if (!onDisk || !disk || !made.size) {
        // nichts mehr zu schreiben (bzw. nicht auf die Platte): mit dem Anlegen fertig
        readBytes = total;
        readCount = count;
        written = total;
        writtenCount = count;
        report();
        return finish();
      }
      // Anteil je oberstem Element für den Balken an seiner Zeile
      const topSize = new Map<ID, number>();
      const topDone = new Map<ID, number>();
      for (const { top, size } of made.values()) topSize.set(top, (topSize.get(top) ?? 0) + Math.max(1, size));
      for (const top of topSize.keys()) handle.part(top, 0);
      const errors: string[] = [];
      const step = (id: ID, bytes: number) => {
        const m = made.get(id);
        written += m?.size ?? bytes;
        writtenCount += 1;
        if (m) {
          const d = (topDone.get(m.top) ?? 0) + Math.max(1, m.size);
          topDone.set(m.top, d);
          handle.part(m.top, d / (topSize.get(m.top) ?? d));
        }
        report();
      };
      const off = watchWrites(made.keys(), {
        written: step,
        failed(id, error) {
          errors.push(error);
          step(id, 0);
        },
        get canceled() {
          return canceled;
        },
      });
      try {
        await settled();
      } finally {
        off();
      }
      finish(errors[0]);
    },
    stop(error) {
      if (canceled) return void toast(t("auswahl.copyCanceled"));
      if (error) return handle.fail(error);
      // nichts angelegt (Rückfrage geschlossen): der Eintrag endet als abgebrochen, nicht als „Fertig“
      cancelTransfer(handle.id);
    },
  };
}
