// Auszug berechnen (domain/digest.ts): dieselben Selektoren wie Projektleiste und Reiterkopf, für alle Projekte und
// Postfächer. Die Selektoren merken sich ihre Ergebnisse je Projektgruppe – nach einer Änderung rechnet nur, was sie
// betrifft.

import type { State } from "./types";
import { digestHead, digestKey, type Digest } from "./digest";
import { circleEventsState, circleGroupBase, myEventsState, nextEventCountChange, openBaseOf, openEventsOf, personalGroupBase } from "./selectors";
import { openActivity } from "./time";
import { unsortedMailCount } from "./intake";
import { downloadsRoot, openDownloadsCount } from "./downloads";
import { mailTabCount } from "./mail-actions";
import { mailIndex } from "./indexes";
import { hiddenCopies } from "./mail-share";

const SCOPES = ["personal", "company"] as const;

export function computeDigest(s: State): Digest {
  const out: Digest = digestHead();
  for (const _ of digestSteps(s, out));
  return out;
}

/**
 * Auszug in Schritten (je ~20 Projekte) – auch zum Vorrechnen im Leerlauf, nachdem die Mails geparst sind: Index,
 * geteilte Kopien und die gemerkten Projektzahlen stehen danach bereit.
 */
export function* digestSteps(s: State, out: Digest): Generator<void> {
  Object.assign(out, digestHead());
  mailIndex(s);
  yield;
  hiddenCopies(s);
  yield;
  let n = 0;
  // vor den Zahlen: dieselbe Uhrzeit für Zahlen und Ablauf
  const now = new Date();
  out[digestKey.eventsUntil] = nextEventCountChange(s, now);
  for (const p of s.projects) {
    out[digestKey.personalGroup(p.id)] = personalGroupBase(s, p.id);
    out[digestKey.myEvents(p.id)] = myEventsState(s, p.id, now);
    out[digestKey.allGroup(p.id)] = circleGroupBase(s, p.id, "company");
    out[digestKey.allEvents(p.id)] = circleEventsState(s, p.id, "company", now);
    for (const scope of SCOPES) {
      out[digestKey.openCount(p.id, scope)] = openBaseOf(s, p.id, scope);
      out[digestKey.openEvents(p.id, scope)] = openEventsOf(s, p.id, scope, now).length;
      out[digestKey.mailTab(scope, p.id)] = mailTabCount(s, { scope, projectId: p.id });
    }
    if (++n % 20 === 0) yield;
  }
  for (const scope of SCOPES) out[digestKey.mailTab(scope, null)] = mailTabCount(s, { scope, projectId: null });
  for (const box of s.mailboxes) out[digestKey.unsorted(box.id)] = unsortedMailCount(s, box.id);
  // solange die Dateiliste nicht geparst ist: Wert aus dem geladenen Auszug weitertragen
  if (downloadsRoot(s)) out[digestKey.downloads(s.me)] = openDownloadsCount(s);
  yield;
  Object.assign(out, activityDigest(s));
}

/** Laufende Tätigkeit und erfasste Zeit je Aufgabe (je Tätigkeitsliste gemerkt – ändert sich selten) */
const activityMemo = new WeakMap<object, Map<string, Digest>>();
function activityDigest(s: State): Digest {
  let byMe = activityMemo.get(s.activities);
  if (!byMe) activityMemo.set(s.activities, (byMe = new Map()));
  const hit = byMe.get(s.me);
  if (hit) return hit;
  const out: Digest = { [digestKey.taskTimes]: 1, [digestKey.openActivity(s.me)]: { a: openActivity(s) ?? null } };
  const sums = new Map<string, [number, string[]]>();
  for (const a of s.activities) {
    // Stunden der Kollegen aus dem Projektordner: nur in der Auswertung (domain/time.ts trackedTime)
    if (!a.taskId || a.sharedFile) continue;
    let e = sums.get(a.taskId);
    if (!e) sums.set(a.taskId, (e = [0, []]));
    if (a.end) e[0] += Math.max(0, new Date(a.end).getTime() - new Date(a.start).getTime());
    else e[1].push(a.start);
  }
  for (const [taskId, e] of sums) out[digestKey.taskTime(taskId)] = e;
  byMe.set(s.me, out);
  return out;
}

/** Geänderte Werte (`null` = entfällt) oder null, wenn nichts anders ist */
export function digestChanges(before: Digest, after: Digest): Digest | null {
  let out: Digest | null = null;
  for (const [k, v] of Object.entries(after)) if (JSON.stringify(before[k]) !== JSON.stringify(v)) (out ??= {})[k] = v;
  for (const k of Object.keys(before)) if (!(k in after)) (out ??= {})[k] = null;
  return out;
}

/** Änderungen auf einen Auszug anwenden */
export function applyDigestChanges(d: Digest, changes: Digest): Digest {
  const out = { ...d };
  for (const [k, v] of Object.entries(changes)) {
    if (v === null) delete out[k];
    else out[k] = v;
  }
  return out;
}
