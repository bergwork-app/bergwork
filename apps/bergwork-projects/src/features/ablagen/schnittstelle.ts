// Ansicht „Ablagen“ (#335): Schnittstelle zur Logik aus #334 (Schutz gegen Schreiben in fehlende bzw. falsch
// synchronisierte Ablagen, `ablageZustand`, Aktionen, von Bergwork angelegte Orte). Die Ansicht liest nur diese Typen;
// `quelle.ts` füllt sie. Solange #334 nicht gelandet ist, füllt sie ein Stub aus dem, was die App schon weiß
// (Sync-Einträge des Geräts, `onlineHere`/`syncedHere`, Hinweis `ordner:<id>`, Anfrage-Rekorder #329).

import type { ID } from "../../domain/types";

/** Art der Ablage (Reihenfolge der Ansicht) */
export type AblageArt = "main" | "company" | "onedrive" | "project" | "other";

/**
 * Lokaler Ort auf diesem PC:
 * - `synced`: Ordner kommt aus einem Sync-Eintrag des OneDrive-Clients und passt zur Bibliothek
 * - `chosen`: selbst gewählter Ordner (Netzlaufwerk, außerhalb OneDrive), passt
 * - `shortcut`: nur als Verknüpfung in „Eigene Dateien“ eingetragen
 * - `notSynced`: Bibliothek bzw. Ordner hier nicht synchronisiert
 * - `missing`: Ordner da gewesen, jetzt nicht auf der Platte (umbenannt, verschoben, Laufwerk weg)
 * - `otherAccount`: der Sync-Eintrag gehört einem anderen Konto als dem angemeldeten
 * - `mismatch`: lokaler Ordner gehört zu einer anderen Bibliothek bzw. einem anderen Ordner
 */
export type LokalZustand = "synced" | "chosen" | "shortcut" | "notSynced" | "missing" | "otherAccount" | "mismatch";

/** Microsoft-365-Seite: lesbar, gedrosselt (bis), nicht lesbar (seit, Code), fehlt (Projektordner, #353: seit), nicht verbunden */
export type OnlineZustand = "ok" | "throttled" | "blocked" | "missing" | "off";

export type Leseweg = "local" | "online";

export interface AblageZustand {
  id: ID;
  art: AblageArt;
  name: string;
  /** Ort in Microsoft 365; null = keiner (lokaler Ordner, Netzlaufwerk) */
  m365: {
    kind: "sharepoint" | "onedrive";
    site: string;
    library: string;
    /** Ordner in der Bibliothek, „/“-getrennt; leer = Bibliothek */
    path: string;
    webUrl: string;
    zustand: OnlineZustand;
    seit?: number;
    bis?: number;
    code?: string;
    /** `missing`: Projektordner in Microsoft 365 gelöscht (#357; sonst nie angelegt bzw. nicht gefunden, #353) */
    geloescht?: true;
  } | null;
  /** Ort auf diesem PC; null = Gerät ohne lokale Ablagen (Web, Handy) */
  lokal: {
    zustand: LokalZustand;
    /** Pfad, wie er auf der Platte steht bzw. stand (fehlt: nie einer) */
    pfad?: string;
    /** Konto des Sync-Eintrags (nur bei `otherAccount`) */
    konto?: string;
    /** Bibliothek bzw. Ordner, den der lokale Ordner tatsächlich abbildet (nur bei `mismatch`) */
    bildetAb?: string;
    seit?: number;
    /** `missing`, aber nicht gelöscht (#398): Laufwerk bzw. Freigabe nicht da, kein Zugriff */
    grund?: "laufwerk" | "zugriff";
    /** selbst gewählt (fehlt = automatisch aus dem Sync-Eintrag) */
    gewaehlt?: true;
    /** seit wann die Ablage auf diesem Gerät auf diesen Ordner zeigt (ms, #355) */
    zugeordnet?: number;
  } | null;
  liest: {
    weg: Leseweg;
    /** vom Nutzer für dieses Gerät festgelegt; fehlt = automatisch (lokal, wenn synchronisiert) */
    fest?: Leseweg;
    zuletzt?: number;
    /** Leseweg hier nicht umstellbar (Hauptablage: gilt je Projektordner) */
    fix?: true;
  };
  /**
   * Letzter Vergleich der obersten Ebenen (Ordner, Dateien, Einträge darin): Zahl lokal (null = kein lokaler Ordner) und
   * online, `gross` = deutliche Abweichung; fehlt = nicht verglichen
   */
  vergleich?: { lokal: number | null; online: number; gross: boolean; at: number };
  /** Projektordner: zugehöriges Projekt */
  projectId?: ID;
}

/** Ort, den Bergwork angelegt hat (Projektordner, Unterordner aus der Vorlage, `.bergwork`) */
export interface AngelegterOrt {
  id: string;
  name: string;
  ablageId?: ID;
  at: number;
  /** lokal angelegt (Pfad) bzw. in Microsoft 365 (Adresse) */
  pfad?: string;
  webUrl?: string;
}

/** Ergebnis der Prüfung eines gewählten Ordners; `grund` ist ein kurzer Text für die Oberfläche */
export type Zuordnung = { ok: true } | { ok: false; grund: string };

export interface AblagenAktionen {
  /** Projektordner fehlt in Microsoft 365: wartende Aufträge sofort wieder versuchen, Ordner neu anlegen (#353); `main` = alle */
  erneut(id: ID): Promise<void>;
  /** Projektordner in Microsoft 365 gelöscht (#357): Papierkorb der Website öffnen */
  papierkorb(id: ID): Promise<void>;
  /** … Ordner neu anlegen, wartende Aufträge laufen hinein */
  neuAnlegen(id: ID): Promise<boolean>;
  /** … Projekt archivieren, wartende Aufträge nach Rückfrage verwerfen */
  archivieren(id: ID): Promise<boolean>;
  /** genau ein Lesedurchgang dieser Ablage (lokal bzw. online, je nach Leseweg) */
  neuEinlesen(id: ID): Promise<void>;
  /** Leseweg dieses Geräts festlegen */
  lesen(id: ID, weg: Leseweg): Promise<void>;
  /** Ordner wählen (Dialog), prüfen und zuordnen; null = abgebrochen */
  ordnerZuordnen(id: ID): Promise<Zuordnung | null>;
  /** `odopen://`-Link des OneDrive-Clients für diese Ablage; null = keiner (Netzlaufwerk, kein Ort) */
  syncLink(id: ID): Promise<string | null>;
  /** von Bergwork angelegte Orte, neueste zuerst */
  angelegt(): AngelegterOrt[];
}
