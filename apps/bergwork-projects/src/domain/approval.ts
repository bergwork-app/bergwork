// Freigabe: wer Aufgaben aus einem Prüfstatus (Eigenschaft „Prüfung“) auf erledigt setzen darf. Standard: alle
// (niemand eingeschränkt). Wer nicht freigeben darf, gibt Aufgaben „zur Freigabe“ – sie landen im Prüfstatus des
// Projekts statt in „erledigt“; aus dem Prüfstatus heraus abhaken dürfen nur die Freigebenden.
// Projekte ohne Prüfstatus bleiben uneingeschränkt (es gibt keinen Ort, an dem eine Freigabe warten könnte).

import type { ApprovalPolicy, Bucket, ID, Person, State, StatusDef, Task } from "./types";
import { bucketsOf } from "./selectors";
import { flagOf } from "./status";
import { findIn } from "./draft";
import { t as tr } from "../i18n";

const DEFAULT: ApprovalPolicy = { who: "members", ids: [] };

export function approvalPolicy(s: Pick<State, "setup">): ApprovalPolicy {
  return s.setup?.approval ?? DEFAULT;
}

export const isRestricted = (s: Pick<State, "setup">) => approvalPolicy(s).who !== "members";

const has = (p: Person | undefined, role: "global-admin" | "team-owner") => !!p?.msRoles?.includes(role);

/** Darf `userId` Aufgaben dieses Projekts freigeben (aus dem Prüfstatus auf erledigt setzen)? */
export function canApprove(s: State, projectId: ID, userId: ID = s.me): boolean {
  const policy = approvalPolicy(s);
  if (policy.who === "members") return true;
  const p = s.people.find((x) => x.id === userId);
  // Globale Admins dürfen immer (sonst könnte sich niemand mehr freischalten); der Chef kann sonst genau festlegen, wer
  if (has(p, "global-admin")) return true;
  if (policy.ids.includes(userId)) return true;
  if (policy.who === "owners") return has(p, "team-owner");
  if (policy.who === "lead") return findIn(s.projects, (x) => x.id === projectId)?.ownerId === userId;
  return false;
}

/** Wer in einem Projekt freigeben darf (für Hinweise); ohne Projekt nur die projektunabhängig Berechtigten */
export function approvers(s: State, projectId: ID | null): Person[] {
  return s.people.filter((p) => (projectId ? canApprove(s, projectId, p.id) : canApprove(s, "", p.id)));
}

export const isReviewStatus = (st: Pick<StatusDef, "kind" | "review"> | undefined) => !!st && flagOf(st, "review");

/** Erster Prüfstatus eines Projekts */
export function reviewBucketOf(s: State, projectId: ID): Bucket | undefined {
  return bucketsOf(s, projectId).find((b) => isReviewStatus(b) && !flagOf(b, "countsDone"));
}

export type ApprovalGate = { kind: "ok" } | { kind: "review"; bucket: Bucket } | { kind: "blocked"; reason: string };

/**
 * Darf die Aufgabe nach `target`? Nur der Schritt „noch nicht erledigt → zählt als erledigt“ wird geprüft. Ohne
 * Recht: aus einem anderen Status geht sie in den Prüfstatus („zur Freigabe“), aus dem Prüfstatus heraus gar nicht.
 */
export function approvalGate(s: State, task: Pick<Task, "projectId" | "bucketId">, target: Pick<StatusDef, "kind" | "countsDone">, userId: ID = s.me): ApprovalGate {
  if (!flagOf(target, "countsDone") || !isRestricted(s)) return { kind: "ok" };
  const current = findIn(s.buckets, (b) => b.id === task.bucketId);
  if (current && flagOf(current, "countsDone")) return { kind: "ok" };
  if (canApprove(s, task.projectId, userId)) return { kind: "ok" };
  const review = reviewBucketOf(s, task.projectId);
  if (!review) return { kind: "ok" };
  if (current && isReviewStatus(current)) return { kind: "blocked", reason: approvalReason(s, task.projectId) };
  return { kind: "review", bucket: review };
}

/** Was der Erledigt-Haken für `userId` tut: abhaken, zur Freigabe geben oder (im Prüfstatus) warten */
export function doneAction(s: State, task: Pick<Task, "projectId" | "bucketId">, userId: ID = s.me): "done" | "review" | "waiting" {
  const gate = approvalGate(s, task, { kind: "done" }, userId);
  return gate.kind === "ok" ? "done" : gate.kind === "review" ? "review" : "waiting";
}

/** „Freigabe durch …“ mit den Namen der Freigebenden */
export function approvalReason(s: State, projectId: ID): string {
  const names = approvers(s, projectId).map((p) => p.name);
  return tr("approval.onlyApprovers", { names: names.join(", ") || "—" });
}

// ---------------------------------------------------------------- Einstellung (Unternehmens-/Chef-Einstellungen)

export function setApprovalWho(s: State, who: ApprovalPolicy["who"]) {
  if (!s.setup) return;
  const ids = s.setup.approval?.ids ?? [];
  if (who === "members" && !ids.length) delete s.setup.approval;
  else s.setup.approval = { who, ids };
}

export function toggleApprover(s: State, userId: ID, on: boolean) {
  if (!s.setup) return;
  const current = approvalPolicy(s);
  const ids = current.ids.filter((x) => x !== userId);
  s.setup.approval = { who: current.who === "members" ? "selected" : current.who, ids: on ? [...ids, userId] : ids };
}
