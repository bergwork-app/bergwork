// Lösch-Bremse (23.11.2026, SharePoint meldete eine Massenlöschung): Was die App auf der Platte bzw. in Microsoft 365
// löscht, geht ohne Rückfrage nur in kleinen Mengen. Ein Ordner mit Inhalt oder mehr als `DELETE_ASK` Einträge auf
// einmal nur, wenn der Nutzer das Löschen selbst bestätigt hat (Dateien-Bereich: „In den Papierkorb“, „Endgültig
// löschen“, „Ersetzen“). Abgleich, Automationen und Umstellungen löschen in diesen Fällen nie. Ein leerer Ordner geht
// wie im Explorer ohne Rückfrage, aber unbestätigt: Rust prüft auf der Platte selbst, ob er leer ist (auch versteckte
// Dateien zählen, `fsops.rs` `Op::Trash`).

import type { FileNode, ID, State } from "./types";

export const DELETE_ASK = 20;

/** Vom Nutzer bestätigte Löschungen dieser Sitzung (oberste Knoten) */
const confirmed = new Set<ID>();

/** Ausdrücklich „Endgültig löschen“ bestätigt (Laufwerk ohne Papierkorb: USB-Stick, Netzlaufwerk) */
const permanent = new Set<ID>();

/** Projekt- bzw. Bereichsfenster: Bestätigungen, die noch mit der nächsten Änderung ans Hauptfenster gehen */
let outbox: Confirmations | null = null;

export interface Confirmations {
  allow: ID[];
  /** davon endgültig (kein Papierkorb) */
  permanent: ID[];
}

/**
 * Nach einer Rückfrage: diese Knoten (samt Inhalt) dürfen gelöscht werden, auch erneut per Wiederholen. `forGood`: der
 * Nutzer hat „Endgültig löschen“ bestätigt – nur dann löscht Rust auf einem Laufwerk ohne Papierkorb endgültig
 * (Automationen und KI-Werkzeuge rufen das nie auf).
 */
export function allowDelete(ids: Iterable<ID>, forGood = false): void {
  for (const id of ids) {
    confirmed.add(id);
    outbox?.allow.push(id);
    if (!forGood) continue;
    permanent.add(id);
    outbox?.permanent.push(id);
  }
}

/** Unter dieser ID steht jetzt etwas, das nicht wir angelegt haben: die frühere Bestätigung gilt dafür nicht */
export function bestaetigungWeg(id: ID): void {
  confirmed.delete(id);
  permanent.delete(id);
}

export function permanentConfirmed(id: ID): boolean {
  return permanent.has(id);
}

/**
 * Eigenes Fenster (store/fenster-folger.ts): Gelöscht wird im Hauptfenster, dort muss die Bestätigung ankommen – sonst
 * hielte es jedes bestätigte Löschen eines Ordners zurück (Sicherheitsprüfung 0.1.20). Liefert die Funktion, die die
 * seit dem letzten Aufruf bestätigten Knoten abholt.
 */
export function forwardConfirmations(): () => Confirmations {
  outbox ??= { allow: [], permanent: [] };
  return () => ({ allow: outbox!.allow.splice(0), permanent: outbox!.permanent.splice(0) });
}

export function deleteConfirmed(id: ID): boolean {
  return confirmed.has(id);
}

/** Ordner, die die Platte beim unbestätigten Löschen als nicht leer gemeldet hat (z. B. nur versteckte Dateien) */
const notEmpty = new Set<ID>();

export function markNotEmpty(id: ID): void {
  notEmpty.add(id);
}

/** Nur für Tests */
export function resetDeleteGuard(): void {
  confirmed.clear();
  permanent.clear();
  notEmpty.clear();
  outbox = null;
}

/**
 * Ordner, der sicher leer ist: sein Inhalt ist bekannt (`contentKnown`: eingelesen bzw. ohne Abgleich), er hat keinen
 * Eintrag – auch keinen versteckten oder schon im Papierkorb der App – und die Platte hat ihn nicht als nicht leer gemeldet
 */
export function knownEmptyFolder(s: State, node: Pick<FileNode, "id" | "rootId" | "kind">, contentKnown: boolean): boolean {
  if (node.kind !== "folder" || !contentKnown || notEmpty.has(node.id)) return false;
  return !s.files.some((f) => f.parentId === node.id && f.rootId === node.rootId);
}

/** Löschen ohne Rückfrage: höchstens `DELETE_ASK` Einträge, nur Dateien und sicher leere Ordner (wie der Explorer) */
export function deleteWithoutAsking(s: State, nodes: Pick<FileNode, "id" | "rootId" | "kind">[], contentKnown: (node: Pick<FileNode, "id" | "rootId">) => boolean): boolean {
  return nodes.length <= DELETE_ASK && nodes.every((n) => n.kind === "file" || knownEmptyFolder(s, n, contentKnown(n)));
}

export interface Doomed {
  id: ID;
  /** Betroffene Einträge (Knoten und mitgelöschter Inhalt) */
  count: number;
  /** Ordner, der Inhalt hat oder haben kann */
  folder: boolean;
}

/** Was ohne Rückfrage nicht gelöscht wird: unbestätigte Ordner, bei mehr als `DELETE_ASK` Einträgen alles Unbestätigte */
export function heldBack(items: Doomed[]): Set<ID> {
  const open = items.filter((x) => !confirmed.has(x.id));
  const total = open.reduce((n, x) => n + Math.max(1, x.count), 0);
  return new Set(open.filter((x) => total > DELETE_ASK || x.folder).map((x) => x.id));
}
