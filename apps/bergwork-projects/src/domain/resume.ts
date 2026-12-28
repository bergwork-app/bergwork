// Wiederholung eines durch einen Absturz unterbrochenen Automationslaufs (features/automations/engine.ts `runDurable`):
// Was der erste Versuch schon auf der Platte bzw. in Microsoft 365 hinterlassen hat, wird übernommen statt ein zweites
// Mal als „Name (2)“ angelegt. Im Zustand entscheiden die Operationen selbst (gleicher Name, gleicher Inhalt); Knoten,
// die der wiederholte Lauf trotzdem neu anlegt (der Zustand kannte die Datei noch nicht), merkt sich dieses Modul für
// die Abgleiche: Platte (platform/filesync.ts `writeNew`) und Microsoft 365 (graph/exec.ts `uploadNew`) übernehmen
// eine vorhandene Datei gleichen Namens, wenn der Inhalt gleich ist.
//
// Nur im Speicher dieser Sitzung: die Abgleiche laufen kurz nach dem Lauf; stürzt die App vorher erneut ab, wiederholt
// der nächste Start den Lauf und merkt die Knoten wieder.

import type { ID } from "./types";

const resumed = new Set<ID>();

/** Knoten, die ein wiederholter Lauf neu in den Zustand gebracht hat */
export function markResumed(ids: Iterable<ID>): void {
  for (const id of ids) resumed.add(id);
  // klein halten: es geht um die Abgleiche gleich nach dem Lauf
  if (resumed.size > 5000) for (const id of [...resumed].slice(0, resumed.size - 5000)) resumed.delete(id);
}

/** Stammt der Knoten aus einem wiederholten Lauf (vorhandene gleiche Datei übernehmen statt „(2)“)? */
export const isResumed = (id: ID): boolean => resumed.has(id);

/** Gleicher Inhalt, Byte für Byte */
export function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

/** Für Tests */
export const __resetResumed = () => resumed.clear();
