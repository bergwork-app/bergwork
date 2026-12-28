// Aufgaben-Anhang kam nicht in Planner/To Do an (bzw. ist für die Kollegen nicht freigegeben): gemeinsamer Hinweis-Typ
// (platform/hinweise.ts) je Anhang – an der Stelle (Anhänge der Aufgabe) und gesammelt in der Aktivitätsanzeige. Der
// Grund steht zusätzlich am Anhang (`error`, übersteht einen Neustart); die Anhangsliste meldet ihn dann wieder.

import type { ID, Task, TaskAttachment } from "../domain/types";
import { behoben, grundAusStatus, melde, type HinweisAktion, type HinweisInit, type HinweisWer } from "../platform/hinweise";
import { tasksHome } from "./task-attachments";
import { removeAttachment, retryAttachment } from "../domain/tasks-planner";
import { t as tr } from "../i18n";
import "../i18n/aufgaben-anhaenge";

export const anhangKey = (taskId: ID, attachmentId: ID) => `anhang:${taskId}:${attachmentId}`;

async function change(label: string, fn: (d: import("../domain/types").State) => void) {
  const { mutate } = await import("../store/store");
  mutate(label, fn);
}

/** Hinweis zu einem Anhang mit `error` (sonst `null`) */
export function anhangHinweis(t: Pick<Task, "id" | "title" | "graph">, a: TaskAttachment): HinweisInit | null {
  const e = a.error;
  if (!e) return null;
  const where = tasksHome(t as Task) === "todo" ? "To Do" : "Planner";
  const share = e.code === "share";
  const wer: HinweisWer = e.wait ? "du" : share ? (e.status === 403 ? "it" : "du") : e.code === "failed" ? grundAusStatus(e.status ?? 0).wer : "du";
  const aktionen: HinweisAktion[] = [];
  if (e.code === "gone" || e.code === "cloud" || e.code === "max")
    aktionen.push({ label: tr("taskAtt.remove"), run: () => change(tr("tasks.attachmentRemoved"), (d) => removeAttachment(d, t.id, a.id)) });
  return {
    key: anhangKey(t.id, a.id),
    bereich: "aufgaben",
    was: share ? tr("taskAtt.hw.share", { name: a.name }) : e.wait ? tr("taskAtt.hw.wait", { name: a.name, where }) : tr("taskAtt.hw.was", { name: a.name, where }),
    warum: e.text,
    wer,
    ...(share && a.ref ? { ziel: { art: "datei" as const, name: a.name, webUrl: a.ref } } : { ziel: { art: where === "To Do" ? ("todo" as const) : ("aufgabe" as const), name: t.title } }),
    ...(e.wait
      ? { vonSelbst: true, schwere: "warnung" as const } // i18n-ignore (Schlüssel)
      : {
          erneut: () => change(tr("taskAtt.retrying"), (d) => retryAttachment(d, t.id, a.id)),
          ...(share ? { schwere: "warnung" as const } : {}), // i18n-ignore (Schlüssel)
        }),
    aktionen,
    // i18n-ignore (Protokoll, nicht für Nutzer)
    detail: `Aufgaben-Anhang ${e.code ?? (e.wait ? "wartet" : "?")}${e.status ? ` HTTP ${e.status}` : ""}`,
  };
}

export function meldeAnhang(t: Pick<Task, "id" | "title" | "graph">, a: TaskAttachment) {
  const h = anhangHinweis(t, a);
  if (h) melde(h);
}

export const behobenAnhang = (taskId: ID, attachmentId: ID) => behoben(anhangKey(taskId, attachmentId));
