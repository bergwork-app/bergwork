// Doppelte Buckets im Projekt (zwei Geräte bzw. Kollegen mit 0.1.19 haben denselben Ablauf angelegt): Hinweisleiste
// über dem Board mit „Doppelte Buckets zusammenführen“ – nur nach Bestätigung, mit Rückgängig (domain/bucket-dups.ts).

import { Combine } from "../../ui/icons";
import type { ID, State } from "../../domain/types";
import { duplicateBuckets, mergeDuplicateBuckets } from "../../domain/bucket-dups";
import { duplicatePlans, mergeDuplicatePlans } from "../../domain/plan-dups";
import { getState, mutate, undoThis } from "../../store/store";
import { confirmAction, toast } from "../../store/ui";
import { Btn } from "../../ui/primitives";
import { appLog, kurz } from "../../platform/applog";
import { t as tr } from "../../i18n";
import { fmtList } from "../../i18n/format";

export function DupBucketsBar({ s, projectId }: { s: State; projectId: ID }) {
  const dups = duplicateBuckets(s, projectId);
  if (!dups.length) return null;
  const names = fmtList(dups.map((d) => `„${d.keep.name}“ (${d.extra.length + 1}×)`));
  return (
    <div className="tk-dupbar" role="status">
      <span className="tk-dupbar-text">{tr("tasks.dupBuckets", { names })}</span>
      <Btn icon={<Combine size={14} />} onClick={() => askMerge(projectId)}>
        {tr("tasks.dupBucketsMerge")}
      </Btn>
    </div>
  );
}

/** Rückfrage mit dem, was passiert; erst danach zusammenführen */
export function askMerge(projectId: ID) {
  const dups = duplicateBuckets(getState(), projectId);
  if (!dups.length) return;
  const moved = dups.reduce((n, d) => n + d.tasks, 0);
  const removed = dups.reduce((n, d) => n + d.extra.length, 0);
  const body = [moved ? tr("tasks.dupBucketsMoves", { count: moved }) : "", tr("tasks.dupBucketsRemoves", { count: removed })].filter(Boolean).join(" ");
  confirmAction(tr("tasks.dupBucketsMerge"), tr("tasks.dupBucketsMerge"), () => merge(projectId), { body, danger: true });
}

function merge(projectId: ID) {
  let result = { moved: 0, removed: 0, kept: 0 };
  const ids = duplicateBuckets(getState(), projectId).map((d) => kurz(d.keep.id));
  mutate(tr("tasks.dupBucketsMerged"), (d) => void (result = mergeDuplicateBuckets(d, projectId)));
  // Protokoll: was zusammengeführt wurde (Diagnose, falls jemand nachfragt)
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "aufgaben", `Doppelte Buckets zusammengeführt (${ids.join(", ")}): ${result.moved} Aufgaben verschoben, ${result.removed} leere Buckets entfernt, ${result.kept} blieben`);
  const text = result.kept ? `${tr("tasks.dupBucketsMerged")}. ${tr("tasks.dupBucketsKept", { count: result.kept })}` : tr("tasks.dupBucketsMerged");
  toast(text, { label: tr("common.undo"), run: undoThis() });
}

/** Zweiter Planner-Plan desselben Projekts (0.1.19 auf zwei Geräten): Hinweis mit „Doppelte Pläne zusammenführen“ */
export function DupPlansBar({ s, projectId }: { s: State; projectId: ID }) {
  const plans = duplicatePlans(s, projectId);
  if (!plans.length) return null;
  return (
    <div className="tk-dupbar" role="status">
      <span className="tk-dupbar-text">{plans.map((p) => tr("tasks.dupPlans", { title: p.title, count: p.live })).join(" · ")}</span>
      <Btn icon={<Combine size={14} />} onClick={() => askMergePlans(projectId)}>
        {tr("tasks.dupPlansMerge")}
      </Btn>
    </div>
  );
}

export function askMergePlans(projectId: ID) {
  const plans = duplicatePlans(getState(), projectId);
  if (!plans.length) return;
  const moved = plans.reduce((n, p) => n + p.live, 0);
  const body = [moved ? tr("tasks.dupPlansMoves", { count: moved }) : "", tr("tasks.dupPlansRemoves", { count: plans.length })].filter(Boolean).join(" ");
  confirmAction(tr("tasks.dupPlansMerge"), tr("tasks.dupPlansMerge"), () => mergePlans(projectId), { body, danger: true });
}

function mergePlans(projectId: ID) {
  let result = { moved: 0, plans: 0 };
  const titles = duplicatePlans(getState(), projectId).map((p) => `${p.title} (${p.id})`);
  mutate(tr("tasks.dupPlansMerged"), (d) => void (result = mergeDuplicatePlans(d, projectId)));
  // i18n-ignore (Protokoll, nicht für Nutzer)
  appLog("info", "aufgaben", `Doppelte Pläne zusammengeführt (${titles.join(", ")}): ${result.moved} Aufgaben in den Plan des Projekts, ${result.plans} Pläne werden leer gelöscht`);
  toast(tr("tasks.dupPlansMerged"), { label: tr("common.undo"), run: undoThis() });
}
