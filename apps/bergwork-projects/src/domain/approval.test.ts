// Freigabe: wer aus dem Prüfstatus auf erledigt setzen darf (Standard: alle).
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { approvalGate, canApprove, doneAction, setApprovalWho, toggleApprover } from "./approval";
import { completeTask, moveTask, placeTask } from "./tasks";
import type { State } from "./types";

const task = (s: State, title: string) => s.tasks.find((t) => t.projectId === "p-sonnenhain" && t.title === title)!;
const bucket = (s: State, name: string) => s.buckets.find((b) => b.projectId === "p-sonnenhain" && b.name === name)!;

describe("Freigabe", () => {
  it("Standard: niemand eingeschränkt", () => {
    const s = seed();
    s.me = "u-jana";
    expect(canApprove(s, "p-sonnenhain")).toBe(true);
    const t = task(s, "Bestandsplan zeichnen"); // steht in „Prüfung“
    expect(completeTask(s, t.id)).toEqual({ ok: true });
    expect(t.completedAt).toBeTruthy();
  });

  it("eingeschränkt: Abhaken gibt zur Freigabe, aus dem Prüfstatus heraus gesperrt", () => {
    const s = seed();
    setApprovalWho(s, "lead");
    s.me = "u-jana"; // keine Projektleitung in Sonnenhain, kein Team-Besitzer
    const lage = task(s, "Lageplan erstellen"); // In Bearbeitung
    expect(doneAction(s, lage)).toBe("review");
    const r = completeTask(s, lage.id);
    expect(r).toEqual({ ok: true, review: "Prüfung" }); // i18n-ignore
    expect(lage.bucketId).toBe(bucket(s, "Prüfung").id); // i18n-ignore
    expect(lage.completedAt).toBeUndefined();
    // aus der Prüfung heraus: gesperrt, auch per Ziehen ins Erledigt
    expect(doneAction(s, lage)).toBe("waiting");
    const done = bucket(s, "Abgeschlossen"); // i18n-ignore
    expect(moveTask(s, lage.id, done.id).ok).toBe(false);
    expect(placeTask(s, lage.id, done.id, null, null).ok).toBe(false);
    // andere Status bleiben frei
    expect(moveTask(s, lage.id, bucket(s, "ToDo").id).ok).toBe(true);
    // Projektleitung (Alex) darf freigeben
    s.me = "u-alex";
    expect(approvalGate(s, lage, done)).toEqual({ kind: "ok" });
    expect(completeTask(s, lage.id)).toEqual({ ok: true });
  });

  it("ausgewählte Personen; Globale Admins dürfen immer; Projekte ohne Prüfstatus bleiben frei", () => {
    const s = seed();
    toggleApprover(s, "u-jana", true);
    expect(s.setup!.approval).toEqual({ who: "selected", ids: ["u-jana"] });
    expect(canApprove(s, "p-sonnenhain", "u-jana")).toBe(true);
    expect(canApprove(s, "p-sonnenhain", "u-lukas")).toBe(false);
    expect(canApprove(s, "p-sonnenhain", "u-alex")).toBe(false); // Team-Besitzer, aber nicht ausgewählt
    expect(canApprove(s, "p-sonnenhain", "u-tobias")).toBe(true); // Globaler Admin
    setApprovalWho(s, "owners");
    expect(canApprove(s, "p-sonnenhain", "u-alex")).toBe(true);
    expect(canApprove(s, "p-sonnenhain", "u-lukas")).toBe(false);
    setApprovalWho(s, "selected");
    s.me = "u-lukas";
    // Kirchplatz (Vorlage Gebäudeeinmessung) hat keinen Prüfstatus
    const k = s.tasks.find((t) => t.projectId === "p-kirchplatz" && !t.completedAt)!;
    expect(doneAction(s, k)).toBe("done");
    // Rücknahme: alle
    setApprovalWho(s, "members");
    toggleApprover(s, "u-jana", false);
    setApprovalWho(s, "members");
    expect(s.setup!.approval).toBeUndefined();
  });

  it("wiederkehrende Aufgabe erzeugt beim Zur-Freigabe-Geben keine Folgeaufgabe", () => {
    const s = seed();
    setApprovalWho(s, "owners");
    s.me = "u-lukas";
    const t = task(s, "Vorabsteckung");
    t.repeat = "weekly";
    const before = s.tasks.length;
    completeTask(s, t.id);
    expect(s.tasks.length).toBe(before);
    expect(t.repeat).toBe("weekly");
  });
});
