// Aufgabe anlegen in einem Schritt (Rückmeldung 24.11.2026: beim Anlegen einer Aufgabe aus einer Mail auch Zuständige
// und Bucket wählen). Rein, damit testbar;
// die Oberfläche dazu ist ui/taskPick.tsx (Chips in der gemeinsamen Projektwahl).
//
// Bucket: vorbelegt mit dem Startstatus des Projekts. Hat das Projekt noch keine Buckets, kommen die Spalten aus dem
// Ablauf, den es bekommen wird (`workflowFor`); angelegt wird über `bucketIndex` → `bucketAt` mit festen IDs je Projekt
// und Stelle (`flowBucketId`), auf jedem Gerät gleich. Vor dem Anlegen wird neu gelesen (`resolveBucket`): kamen
// inzwischen Buckets an (Kollege, Abgleich), gilt der gleichnamige statt eines zweiten Ablaufs (buckets-doppelt-0120).

import type { ID, Person, State, StatusKind, TaskColor } from "./types";
import type { TaskTarget } from "./dnd";
import { bucketsOf } from "./selectors";
import { workflowFor } from "./tasks";
import { canBeDefault } from "./status";
import { bucketKey } from "./bucket-dups";
import { taskBlocker } from "./tasks-access";
import { employees } from "./einrichtung";
import { companyTeam, teamMembers } from "./voraussetzungen";

export interface BucketChoice {
  /** Vergleichsschlüssel des Namens (bleibt beim Projektwechsel gewählt, wenn es ihn dort gibt) */
  key: string;
  name: string;
  kind: StatusKind;
  icon?: string;
  color?: TaskColor;
  /** vorhandener Bucket; fehlt bei einer Spalte des künftigen Ablaufs */
  bucketId?: ID;
  /** Stelle im Ablauf */
  index: number;
}

export interface BucketChoices {
  list: BucketChoice[];
  /** Stelle des Startstatus in `list` */
  start: number;
  /** Projekt hat noch keine Buckets: Spalten des künftigen Ablaufs */
  preview: boolean;
  /** Planner-Plan noch nicht gelesen bzw. Aufgaben aus: keine Wahl (Grund nennt `blockedToast`) */
  blocked: boolean;
}

const startOf = (list: { kind: StatusKind; isDefault?: boolean }[]) => {
  const i = list.findIndex((b) => b.isDefault && canBeDefault(b));
  if (i >= 0) return i;
  return Math.max(0, list.findIndex((b) => canBeDefault(b)));
};

/** Buckets eines Projekts zur Wahl: vorhandene, sonst die des künftigen Ablaufs */
export function bucketChoices(s: State, projectId: ID): BucketChoices {
  if (taskBlocker(s, projectId)) return { list: [], start: 0, preview: false, blocked: true };
  const own = bucketsOf(s, projectId);
  if (own.length)
    return {
      list: own.map((b, index) => ({ key: bucketKey(b.name), name: b.name, kind: b.kind, icon: b.icon, color: b.color, bucketId: b.id, index })),
      start: startOf(own),
      preview: false,
      blocked: false,
    };
  if (!s.projects.some((p) => p.id === projectId)) return { list: [], start: 0, preview: false, blocked: false };
  const flow = workflowFor(s, projectId);
  return { list: flow.map((b, index) => ({ key: bucketKey(b.name), name: b.name, kind: b.kind, icon: b.icon, color: b.color, index })), start: startOf(flow), preview: true, blocked: false };
}

/**
 * Gezeigter Bucket: der gewählte (gleichnamig, auch nach einem Projektwechsel), sonst der Startstatus. `chosen`: Schlüssel
 * des von Hand gewählten Namens.
 */
export function shownBucket(c: BucketChoices, chosen: string | null): BucketChoice | undefined {
  return (chosen ? c.list.find((b) => b.key === chosen) : undefined) ?? c.list[c.start];
}

/**
 * Ziel kurz vor dem Anlegen aus dem jetzigen Stand: vorhandener Bucket gleichen Namens, sonst die Spalte des Ablaufs
 * (legt ihn mit festen IDs an), sonst der Startstatus (ohne Angabe). Nie ein zweiter Bucket gleichen Namens.
 */
export function resolveBucket(s: State, projectId: ID, chosen: string | null): Pick<TaskTarget, "bucketId" | "bucketIndex"> {
  if (!chosen) return {};
  const c = bucketChoices(s, projectId);
  const hit = c.list.find((b) => b.key === chosen);
  if (!hit || hit.index === c.start) return {};
  return hit.bucketId ? { bucketId: hit.bucketId } : { bucketIndex: hit.index };
}

/** Ziel einer neuen Aufgabe aus der Wahl */
export function taskTarget(s: State, projectId: ID, chosenBucket: string | null, assigneeIds: ID[]): TaskTarget {
  return { projectId, ...resolveBucket(s, projectId, chosenBucket), assigneeIds: [...new Set(assigneeIds)] };
}

/** Wer zur Wahl steht: die Mitarbeiter der Einrichtung, ich zuerst, dann nach Name */
export function assignablePeople(s: State): Person[] {
  const list = employees(s).list;
  const withMe = list.some((p) => p.id === s.me) ? list : [...s.people.filter((p) => p.id === s.me), ...list];
  return withMe.slice().sort((a, b) => (a.id === s.me ? -1 : b.id === s.me ? 1 : a.name.localeCompare(b.name, "de")));
}

/**
 * Ist die Person nachweislich nicht im Firmenteam (Planner-Pläne liegen dort; Zuweisen an Nicht-Mitglieder lehnt Planner
 * ab)? Nur, wenn die Teammitglieder bekannt sind und die Person ein Microsoft-Konto hat; sonst nicht (nie geraten).
 */
export function outsideTeam(s: State, personId: ID): boolean {
  const team = companyTeam(s);
  if (team.none || !team.id) return false;
  const members = teamMembers(s);
  const aad = s.people.find((p) => p.id === personId)?.graph?.id;
  return !!members && !!aad && !members.has(aad);
}

/**
 * Zuständige wählen wie in Planner (mehrere). Die Vorgabe („ich“) ist weich: die erste eigene Wahl ersetzt sie, danach
 * kommt jede weitere hinzu bzw. fällt weg.
 */
export function toggleAssignee(ids: ID[], touched: boolean, id: ID): ID[] {
  if (!touched) return ids.includes(id) && ids.length === 1 ? [] : [id];
  return ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id];
}
