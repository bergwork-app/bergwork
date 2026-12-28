// Gruppen der Projektleiste (Desktop shell/Sidebar.tsx und Handy shell/MobileDrawer.tsx): angeheftete oben, dann je
// Personenkreis dieselben Gruppen wie unter „Meine“ – aktiv, geplant, wartet, nichts offen. Unter „Alle“ und einer
// Person dazu „Erledigt“ (Eigenschaft des Projekts) und „Archiv“ (Rückmeldung 24.11.2026). Je Projekt wird die Gruppe
// einmal bestimmt; die Selektoren merken sie sich je Kreis (domain/selectors.ts).

import type { ID, Project, State } from "../domain/types";
import { circleGroup, circlePerson, compareProjects, nextEventOf, personalGroup, waitingGroupLabel, type Circle } from "../domain/selectors";
import { kindLabel } from "../domain/status";
import { visiblePinned } from "../domain/pins";
import { activityIndex } from "../domain/indexes";
import { baseIdOf, projectBases } from "../domain/project-bases";
import { peekSection } from "../store/store";
import { t } from "../i18n";

export interface ListGroup {
  key: string;
  /** null = Hauptblock ohne Überschrift (aktiv) */
  label: string | null;
  projects: Project[];
}

/**
 * `find`: Suchtreffer (ohne Suche alle); `searching`: unter „Meine“/einer Person die übrigen abgesetzt darunter;
 * `flagged` (Projekte mit !, #174/#184): ändert die Reihenfolge nicht (Rückmeldung 27.11.2026: die Einträge müssen
 * nicht nach oben rücken, das Ausrufezeichen zeigt nur, dass sich etwas geändert hat; ersetzt „höher rutschen“ vom 25.11.) –
 * holt nur unter „Meine“ ein Projekt, das sonst gar nicht in der Liste stünde, in den Hauptblock (Personenkreise zeigen
 * nur deren Beteiligung). Belegter Fall: „Benachrichtigen“ bietet auch Kollegen außerhalb des Projektteams an
 */
export function listGroups(s: State, circle: Circle, find: (p: Project) => boolean, searching: boolean, flagged: ReadonlySet<ID> = new Set()): ListGroup[] {
  const pinIds = visiblePinned(s);
  const pinSet = new Set(pinIds);
  const byId = new Map(s.projects.map((p) => [p.id, p]));
  const pinned = pinIds.map((id) => byId.get(id)!).filter((p) => p && find(p));
  const pinGroup = pinned.length ? [{ key: "pinned", label: t("common.pinned"), projects: pinned }] : [];
  const all = s.projects.filter((p) => !pinSet.has(p.id) && find(p)).sort(compareProjects(s));
  const now = new Date();
  // ! ohne eigene Beteiligung (z. B. ein Kollege benachrichtigt mich in einem fremden Projekt): sonst stünde es unter
  // „Meine“ nirgends – dann im Hauptblock, dort in normaler Reihenfolge; Projekte mit Platz in der Liste bleiben, wo sie sind
  const placed = (p: Project) => (circle === "personal" ? personalGroup(s, p.id, now) : circleGroup(s, p, circle, now));
  const group = new Map<ID, string>(all.map((p) => [p.id, p.archived ? "archived" : ((g) => (g === "none" && circle === "personal" && flagged.has(p.id) ? "active" : g))(placed(p))]));
  const of = (g: string) => all.filter((p) => group.get(p.id) === g);
  const waiting = of("waiting");
  const head = [
    ...pinGroup,
    { key: "active", label: null, projects: of("active") },
    // nur spätere Termine (Variante B, Rückmeldung 21.11.): nach dem nächsten Termin, am Termintag rückt das Projekt nach oben
    { key: "planned", label: t("shell.planned"), projects: byNextEvent(s, of("planned"), circle) },
    { key: "waiting", label: waitingGroupLabel(s, waiting.map((p) => p.id), circle === "personal"), projects: waiting },
  ];
  // Suche unter „Meine“ bzw. einer Person findet auch die übrigen Projekte, abgesetzt darunter (Outlook „In allen Ordnern“)
  const others = searching ? [{ key: "others", label: t("sidebar.moreProjects"), projects: [...of("none"), ...of("archived")] }] : [];
  if (circle === "personal") {
    // nichts Offenes für mich – das Projekt selbst ist nicht erledigt (Rückmeldung 23.11.2026: „Erledigt“)
    return [...head, { key: "done", label: t("shell.nothingOpen"), projects: of("done") }, ...others];
  }
  return [
    ...head,
    { key: "nothing", label: t("shell.nothingOpen"), projects: of("nothing") },
    { key: "done", label: kindLabel("done", s), projects: of("done") },
    ...(circlePerson(circle) ? others : [{ key: "archived", label: t("common.archive"), projects: of("archived") }]),
  ];
}

/** Zeigt die Leiste den Hauptblock als Ordnerbaum (mehr als die Firmen-Hauptablage oder Zwischenebenen)? */
export const showsTree = (s: State): boolean => projectBases(s).length > 1 || !!s.projectGroups?.length;

/** Reihenfolge der Projekte im Baum (wie `FolderTree` zeichnet: Zwischenebenen vor den Projekten), zugeklappte ausgelassen */
export function treeOrder(s: State, projects: Project[], closed: Record<string, boolean>): ID[] {
  const groups = s.projectGroups ?? [];
  const known = new Set(groups.map((g) => g.id));
  const out: ID[] = [];
  const level = (baseId: string, groupId: string | null) => {
    for (const g of groups.filter((x) => baseIdOf(x) === baseId && (x.parentId ?? null) === groupId).sort((a, b) => a.order - b.order)) if (!closed[`group:${g.id}`]) level(baseId, g.id);
    for (const p of projects) if (baseIdOf(p) === baseId && (p.groupId && known.has(p.groupId) ? p.groupId : null) === groupId) out.push(p.id);
  };
  for (const b of projectBases(s)) if (!closed[`base:${b.id}`]) level(b.id, null);
  return out;
}

/**
 * Projekte von oben nach unten, wie die Leiste sie im Kreis zeigt (ohne Suche, alles aufgeklappt): angeheftete, dann
 * aktiv (im Baum in Baumreihenfolge), geplant, wartet, … Für den Explorer-Schnellzugriff (platform/quick-access.ts).
 */
export function sidebarOrder(s: State, circle: Circle): ID[] {
  const tree = showsTree(s);
  return listGroups(s, circle, () => true, false).flatMap((g) => (g.label === null && tree ? treeOrder(s, g.projects, {}) : g.projects.map((p) => p.id)));
}

/** Projekte nach ihrem nächsten Termin im Kreis (Gruppe „Geplant“) */
function byNextEvent(s: State, list: Project[], circle: Circle): Project[] {
  const at = new Map(list.map((p) => [p.id, nextEventOf(s, p.id, undefined, circle)?.start ?? "￿"]));
  return list.sort((a, b) => (at.get(a.id)! < at.get(b.id)! ? -1 : at.get(a.id)! > at.get(b.id)! ? 1 : 0));
}

/** Ist das Projekt in diesem Kreis verborgen (nie beteiligt bzw. archiviert, ohne Suche)? */
export function hiddenIn(s: State, p: Project, circle: Circle): boolean {
  if (circle === "company") return false;
  if (p.archived) return true;
  return circle === "personal" ? personalGroup(s, p.id) === "none" : circleGroup(s, p, circle) === "none";
}

/**
 * Laufende Tätigkeiten aller als Schlüssel (Person:Projekt): Startet oder pausiert jemand, zeichnet die Leiste unter
 * „Alle“ bzw. dieser Person neu (laufende Zeit macht das Projekt aktiv). Vor dem Einlesen der Tätigkeiten leer.
 */
export function runningKey(s: State): string {
  if (!peekSection(s, "activities")) return "";
  const ix = activityIndex(s);
  if (!ix) return "";
  let out = "";
  for (const [user, a] of ix.open) out += `${user}:${a.projectId};`;
  return out;
}
