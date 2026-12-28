// Übertragung am Objekt (Rückmeldung 24.11.2026: es wird weder synchronisiert noch angezeigt, dass es läuft): Kontakt, Aufgabe, Termin, Mail-Zuordnung, Datei, Kanal zeigen selbst, ob für sie noch etwas aussteht bzw.
// worauf es wartet. Einzige Quelle ist die Warteschlange (graph/queue.ts) – keine zweite Buchführung; ohne Laufzeit-
// Abhängigkeiten, damit die Ansichten es laden können, ohne den Abgleich zu laden.

import type { ID, State } from "../domain/types";
import type { QueuedOp } from "./queue";

/** Was am Objekt aussteht: wird übertragen bzw. wartet worauf (Reihenfolge = Vorrang) */
export type ObjectSyncState = "team" | "member" | "denied" | "auth" | "offline" | "retrying" | "sending";

export interface ObjectSync {
  state: ObjectSyncState;
  /** letzte Fehlermeldung des wartenden Auftrags (Tooltip) */
  error?: string;
}

/** Sammlung je Auftragsart (wie `COLLECTION` in graph/queue.ts, dazu die Zuordnungen) */
const COLLECTION: Record<string, keyof State> = {
  mailFolder: "mailFolders",
  mail: "mails",
  mailLink: "mails",
  event: "events",
  eventLink: "events",
  contact: "contacts",
  channel: "channels",
  chat: "channels",
  message: "chat",
  project: "projects",
  bucket: "buckets",
  task: "tasks",
  notebook: "notebooks",
  section: "sections",
  page: "pages",
  file: "files",
};

const RANK: ObjectSyncState[] = ["team", "member", "denied", "auth", "offline", "retrying", "sending"];

function stateOf(o: QueuedOp): ObjectSyncState {
  if (o.paused === "team" || o.paused === "member" || o.paused === "denied" || o.paused === "auth" || o.paused === "offline") return o.paused;
  if (o.stillTrying) return "retrying";
  return "sending";
}

/** Projekt, an dessen Plan eine Aufgabe bzw. ein Bucket hängt (wartet der Plan, wartet sie aus demselben Grund) */
function ownerProject(s: Pick<State, "tasks" | "buckets"> | undefined, collection: keyof State, id: ID): ID | undefined {
  if (!s) return undefined;
  if (collection === "tasks") return s.tasks.find((x) => x.id === id)?.projectId;
  if (collection === "buckets") return s.buckets.find((x) => x.id === id)?.projectId;
  return undefined;
}

/**
 * Steht für dieses Objekt etwas in der Warteschlange? `null` = nichts (übertragen bzw. nur lokal). Wartet ein Auftrag
 * nur auf einen Behälter (Aufgabe auf den Plan) und wartet der Plan auf das Firmenteam, gilt dessen Grund.
 */
export function objectSync(ops: readonly QueuedOp[] | null | undefined, collection: keyof State, id: ID | readonly ID[], s?: Pick<State, "tasks" | "buckets">): ObjectSync | null {
  if (!ops?.length) return null;
  // mehrere Einträge (alle Nachrichten einer Unterhaltung, #412): der dringendste Stand zählt
  const ids = typeof id === "string" ? null : new Set(id);
  const mine = ops.filter((o) => (ids ? ids.has(o.ref) : o.ref === id) && COLLECTION[o.kind.split(".")[0]!] === collection);
  if (!mine.length) return null;
  let best: QueuedOp = mine[0]!;
  for (const o of mine) if (RANK.indexOf(stateOf(o)) < RANK.indexOf(stateOf(best))) best = o;
  let state = stateOf(best);
  // Aufgabe/Bucket wartet auf den Plan: Grund des Plans übernehmen (sonst stünde dort nur „wird übertragen“)
  const project = state === "sending" && best.waits > 0 ? ownerProject(s, collection, best.ref) : undefined;
  const plan = project ? ops.find((o) => o.kind === "project.plan" && o.ref === project && o.paused) : undefined;
  if (plan) state = stateOf(plan);
  return { state, ...((plan ?? best).error ? { error: (plan ?? best).error } : {}) };
}

/** Worauf ein Auftrag geparkt wartet (Firmenteam, Aufnahme, Freigabe) – auch über den Plan, auf den er wartet; sonst null */
export function parkedOn(o: QueuedOp, ops: readonly QueuedOp[], s?: Pick<State, "tasks" | "buckets">): "team" | "member" | "denied" | null {
  if (o.paused === "team" || o.paused === "member" || o.paused === "denied") return o.paused;
  if (!o.waits) return null;
  const collection = COLLECTION[o.kind.split(".")[0]!];
  const project = collection ? ownerProject(s, collection, o.ref) : undefined;
  const plan = project ? ops.find((x) => x.kind === "project.plan" && x.ref === project) : undefined;
  return plan?.paused === "team" || plan?.paused === "member" || plan?.paused === "denied" ? plan.paused : null;
}
