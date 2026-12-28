// Welche Ablagen dieses Gerät online führt bzw. vom OneDrive-Client hat – für die Microsoft-Anbindung (graph/boot.ts),
// ohne den Dateiabgleich (platform/filesync.ts) in den Startpfad zu ziehen (#253). Bis der Abgleich geladen und
// gestartet ist, gilt wie dort: nichts bekannt (leer bzw. null).

import type { FileNode, ID, State } from "../domain/types";

interface Here {
  onlineHere(s: State): Set<ID>;
  syncedHere(s: State): Set<ID> | null;
  plattenAnlage?(s: State): Set<ID> | null;
  localPathOf(node: FileNode): string | null;
  opensLocally(rootId: ID): boolean;
}

/** der Dateiabgleich selbst, nachgeladen (Speichern, Herunterladen, Warten auf Schreibvorgänge) */
export const filesync = () => import("./filesync");

let here: Here | null = null;

/** Vom Dateiabgleich beim Laden eingetragen */
export function registerHere(h: Here) {
  here = h;
}

export const onlineHere = (s: State): Set<ID> => here?.onlineHere(s) ?? new Set<ID>();
export const syncedHere = (s: State): Set<ID> | null => here?.syncedHere(s) ?? null;
/** Ablagen, in denen die Platte neue Projekt- und Vorlagenordner anlegt (#346: nur noch, wo nicht online zuerst) */
export const plattenAnlage = (s: State): Set<ID> | null => (here?.plattenAnlage ? here.plattenAnlage(s) : syncedHere(s));
// Mail-Ansicht, Vorschau, „Öffnen mit“ (#264): vor dem Start des Abgleichs kennt auch er keine Pfade
export const localPathOf = (node: FileNode): string | null => here?.localPathOf(node) ?? null;
export const opensLocally = (rootId: ID): boolean => here?.opensLocally(rootId) ?? false;
