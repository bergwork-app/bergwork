// ! bis zum Eintrag (#262, Rückmeldung 27.11.2026: die Ausrufezeichen auch an Reitern und Tabs zeigen, damit sie bis
// zum Eintrag führen): wo ein offener Eintrag der Benachrichtigungen liegt – Reiter, Fenster-Tab, Zeile. Rein und ohne
// Abhängigkeiten, weil Reiter und Tab-Leiste im Startpfad liegen; die Einträge selbst rechnet domain/notices.ts
// (`noticeFeed` → `openRefs`).

import type { ID, TabId } from "./types";
import type { LinkKind } from "./object-link";

/**
 * Offener Eintrag, schlank für die Oberfläche (Reiter, Fenster-Tabs, Zeilen; shell/noticeBadge.ts): wo er liegt und auf
 * welches Objekt er zeigt. Abgeleitet aus derselben Liste wie Glocke und Projektleiste (`noticeFeed`), keine zweite Regel.
 */
export interface OpenRef {
  key: string;
  kind: LinkKind;
  projectId: ID | null;
  scope: "personal" | "company";
  /** Objekt (Mail: Gespräch, Termin: Serie bzw. Termin, Chat: Nachricht) */
  id: ID | null;
  /** Chat: Kanal bzw. Unterhaltung */
  channelId?: ID;
}

/** Reiter, unter dem ein Objekt liegt */
export const AREA_OF: Record<LinkKind, TabId> = { project: "files", task: "tasks", mail: "mail", event: "calendar", file: "files", note: "notes", chat: "chat", contact: "contacts" };

/**
 * Offene Einträge an einem Ort: Projekt (bzw. persönlicher/Unternehmensbereich ohne Projekt) und – wenn angegeben – Reiter.
 * Reiter „Mail“ eines Projekts = offene Mail-Einträge in Gesprächen dieses Projekts.
 */
export function flaggedAt(refs: readonly OpenRef[], place: { projectId: ID | null; scope?: "personal" | "company"; area?: TabId }): OpenRef[] {
  return refs.filter((r) => (place.projectId ? r.projectId === place.projectId : !r.projectId && (!place.scope || r.scope === place.scope)) && (!place.area || AREA_OF[r.kind] === place.area));
}

/**
 * Objekte einer Art mit offenem Eintrag (Zeilen in Mail-Liste, Aufgaben, Kalender, Chat): Mail → Gespräch, Termin → Termin
 * ohne Vorkommen (`id@…`), Chat → Kanal bzw. Unterhaltung
 */
export function flaggedIds(refs: readonly OpenRef[], kind: LinkKind): Set<ID> {
  const out = new Set<ID>();
  for (const r of refs) {
    if (r.kind !== kind) continue;
    if (kind === "chat") {
      if (r.channelId) out.add(r.channelId);
    } else if (r.id) out.add(kind === "event" ? r.id.split("@")[0]! : r.id);
  }
  return out;
}

