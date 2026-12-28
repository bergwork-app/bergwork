// Rückmeldung 23.11.: beim Bearbeiten der Buckets einer neuen Vorlage blockieren sich zwei Regeln gegenseitig:
// mindestens einer erledigt, mindestens einer offen. Bearbeiten sperrt nie wegen Lücken im Ablauf; neue Projekte füllen sie sichtbar.

import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { ProjectTemplate, State, StatusDef, StatusKind } from "./types";
import { bucketsOf } from "./selectors";
import { addTask, completeTask, deleteBucket, setBucketStatus } from "./tasks";
import { addTemplateStatus, canBeDefault, completeWorkflow, deleteTemplateStatus, deleteWorkflowStatus, editWorkflow, flagOf, moveTemplateStatus, patchStatusList, workflowGaps } from "./status";
import { instantiate, saveAsTemplate } from "./templates";
import { workflowNotice } from "../features/tasks/workflowNotice";

const empty = (s: State): ProjectTemplate => {
  const t: ProjectTemplate = { id: "tpl-neu", name: "Neu", description: "", icon: "file", version: 1, createdAt: "", createdBy: s.me, active: true, folders: [], buckets: [], tasks: [], variables: [], roles: [], mailDrafts: [] };
  s.templates.push(t);
  return t;
};
const kinds = (list: StatusDef[]) => list.map((b) => `${b.name}:${b.kind}${flagOf(b, "countsDone") ? "✓" : ""}${b.isDefault ? "▶" : ""}`);

describe("Vorlage neu anlegen: Umbenennen und Grundart in jeder Reihenfolge", () => {
  it("ein einzelner neuer Status lässt sich umbenennen und auf erledigt stellen", () => {
    const s = seed();
    const t = empty(s);
    addTemplateStatus(t, { name: "Neuer Status", kind: "open" });
    expect(patchStatusList(t.buckets, 0, { name: "Anfrage" })).toEqual({ ok: true });
    expect(patchStatusList(t.buckets, 0, { kind: "done" })).toEqual({ ok: true });
    expect(patchStatusList(t.buckets, 0, { kind: "open" })).toEqual({ ok: true });
    expect(t.buckets.map((b) => b.name)).toEqual(["Anfrage"]);
  });

  const orders: [string, (t: ProjectTemplate) => void][] = [
    ["erst alle umbenennen, dann Grundarten", (t) => {
      ["Anfrage", "Planung", "Fertig"].forEach((name, i) => expect(patchStatusList(t.buckets, i, { name }).ok).toBe(true));
      (["open", "active", "done"] as StatusKind[]).forEach((kind, i) => expect(patchStatusList(t.buckets, i, { kind }).ok).toBe(true));
    }],
    ["erst Grundarten (alle erledigt, dann zurück), dann Namen", (t) => {
      for (let i = 0; i < 3; i++) expect(patchStatusList(t.buckets, i, { kind: "done" }).ok).toBe(true);
      expect(patchStatusList(t.buckets, 0, { kind: "open" }).ok).toBe(true);
      expect(patchStatusList(t.buckets, 1, { kind: "active" }).ok).toBe(true);
      ["Anfrage", "Planung", "Fertig"].forEach((name, i) => expect(patchStatusList(t.buckets, i, { name }).ok).toBe(true));
    }],
    ["abwechselnd, mit Verschieben und Löschen", (t) => {
      expect(patchStatusList(t.buckets, 2, { name: "Fertig", kind: "done" }).ok).toBe(true);
      expect(patchStatusList(t.buckets, 2, { countsDone: false }).ok).toBe(true);
      moveTemplateStatus(t, 2, 0);
      moveTemplateStatus(t, 0, 2);
      expect(patchStatusList(t.buckets, 2, { countsDone: true }).ok).toBe(true);
      expect(patchStatusList(t.buckets, 0, { name: "Anfrage" }).ok).toBe(true);
      expect(patchStatusList(t.buckets, 1, { name: "Planung", kind: "active" }).ok).toBe(true);
      addTemplateStatus(t, { name: "Weg", kind: "open" });
      expect(deleteTemplateStatus(t, t.buckets.findIndex((b) => b.name === "Weg"), null).ok).toBe(true);
    }],
  ];
  for (const [label, steps] of orders) {
    it(label, () => {
      const s = seed();
      const t = empty(s);
      for (let i = 0; i < 3; i++) addTemplateStatus(t, { name: "Neuer Status", kind: "open" });
      steps(t);
      expect(t.buckets.map((b) => b.name)).toEqual(["Anfrage", "Planung", "Fertig"]);
      expect(t.buckets.map((b) => b.kind)).toEqual(["open", "active", "done"]);
      expect(workflowGaps(t.buckets)).toEqual({});
      expect(t.buckets.filter((b) => b.isDefault).map((b) => b.name)).toEqual(["Anfrage"]);
    });
  }

  it("neuer Status kommt vor den erledigten, nicht ans Ende", () => {
    const s = seed();
    const t = empty(s);
    addTemplateStatus(t, { name: "A", kind: "open" });
    addTemplateStatus(t, { name: "Fertig", kind: "done" });
    addTemplateStatus(t, { name: "B", kind: "open" });
    expect(t.buckets.map((b) => b.name)).toEqual(["A", "B", "Fertig"]);
  });
});

describe("Lücken füllt erst das neue Projekt – sichtbar und änderbar", () => {
  it("kein erledigter Status: der letzte gilt als erledigt; Editor markiert ihn", () => {
    const s = seed();
    const t = empty(s);
    for (const name of ["Anfrage", "Planung", "Abnahme"]) addTemplateStatus(t, { name, kind: "open" });
    t.tasks.push({ title: "Prüfen", bucket: 1, color: "default", notes: "" });
    expect(workflowGaps(t.buckets)).toEqual({ doneAt: 2 });
    expect(workflowNotice(t.buckets.map((b, i) => ({ key: String(i), def: b })), "new")?.tags["2"]).toBeTruthy();
    const id = instantiate(s, { templateId: t.id, name: "P", number: "", ownerId: s.me });
    expect(kinds(bucketsOf(s, id))).toEqual(["Anfrage:open▶", "Planung:open", "Abnahme:done✓"]);
    expect(s.tasks.find((x) => x.projectId === id && x.title === "Prüfen")!.bucketId).toBe(bucketsOf(s, id)[1]!.id);
    // Vorlage selbst bleibt, wie sie eingestellt ist
    expect(t.buckets.some((b) => flagOf(b, "countsDone"))).toBe(false);
  });

  it("nur ein Status (erledigt): „Zu erledigen“ davor, Aufgabenindex rückt mit", () => {
    const s = seed();
    const t = empty(s);
    addTemplateStatus(t, { name: "Fertig", kind: "done" });
    t.tasks.push({ title: "Ablegen", bucket: 0, color: "default", notes: "" });
    expect(workflowGaps(t.buckets)).toEqual({ addStart: true });
    expect(workflowNotice(t.buckets.map((b, i) => ({ key: String(i), def: b })), "new")?.lines).toHaveLength(1);
    const id = instantiate(s, { templateId: t.id, name: "P", number: "", ownerId: s.me });
    const list = bucketsOf(s, id);
    expect(list.map((b) => b.kind)).toEqual(["open", "done"]);
    expect(list[0]!.isDefault).toBe(true);
    expect(s.tasks.find((x) => x.projectId === id && x.title === "Ablegen")!.bucketId).toBe(list[1]!.id);
  });

  it("nur ein offener Status: „Abgeschlossen“ ans Ende", () => {
    const list = completeWorkflow([{ name: "Anfrage", kind: "open" }]);
    expect(list.map((b) => b.kind)).toEqual(["open", "done"]);
    expect(canBeDefault(list[0]!) && list[0]!.isDefault).toBe(true);
  });

  it("vollständiger Ablauf bleibt unverändert", () => {
    const s = seed();
    const before = s.templates[0]!.buckets.map((b) => ({ ...b }));
    expect(completeWorkflow(s.templates[0]!.buckets)).toEqual(before);
  });

  it("Unternehmensablauf: Bearbeiten frei, neue Projekte ohne Vorlage bekommen ihn vollständig", () => {
    const s = seed();
    expect(editWorkflow(s, (l) => patchStatusList(l, l.findIndex((b) => b.kind === "done"), { kind: "open" })).ok).toBe(true);
    expect(editWorkflow(s, (l) => deleteWorkflowStatus(l, 0)).ok).toBe(true);
    expect(s.setup!.workflow!.some((b) => flagOf(b, "countsDone"))).toBe(false);
    const id = instantiate(s, { templateId: null, name: "Ohne", number: "", ownerId: s.me });
    expect(bucketsOf(s, id).some((b) => flagOf(b, "countsDone"))).toBe(true);
  });

  it("Vorlage aus einem Projekt ohne Buckets bekommt den Ablauf, den das Projekt hätte", () => {
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "Nur Ordner", number: "", ownerId: s.me });
    s.buckets = s.buckets.filter((b) => b.projectId !== id);
    const tpl = saveAsTemplate(s, { projectId: id, name: "Aus leerem Projekt", description: "", include: { folders: false, buckets: true, tasks: true, variables: false, roles: false }, draftMailIds: [] });
    expect(s.templates.find((x) => x.id === tpl)!.buckets.length).toBeGreaterThan(1);
  });

  it("Projekt: ohne Erledigt-Status markiert der Haken nur; neue Aufgaben landen im ersten Status", () => {
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "P", number: "", ownerId: s.me });
    for (const b of bucketsOf(s, id).filter((x) => flagOf(x, "countsDone"))) expect(deleteBucket(s, b.id, bucketsOf(s, id)[0]!.id).ok).toBe(true);
    const notice = workflowNotice(bucketsOf(s, id).map((b) => ({ key: b.id, def: b })), "project");
    expect(notice?.lines).toHaveLength(1);
    const task = addTask(s, { projectId: id, title: "X" });
    expect(completeTask(s, task).ok).toBe(true);
    expect(s.tasks.find((x) => x.id === task)!.completedAt).toBeTruthy();
    expect(setBucketStatus(s, bucketsOf(s, id)[0]!.id, { name: "Umbenannt" }).ok).toBe(true);
  });
});

describe("Ansichten nach Grundart ohne Erledigt-Spalte", () => {
  it("in „Erledigt“ verschieben hakt ab statt abzulehnen; ein nur „zählt als erledigt“-Status wird gefunden", async () => {
    const { moveTaskToKind, bucketOfKind } = await import("./tasks");
    const s = seed();
    const id = instantiate(s, { templateId: null, name: "P", number: "", ownerId: s.me });
    const list = bucketsOf(s, id);
    for (const b of list.filter((x) => x.kind === "done")) expect(deleteBucket(s, b.id, list[0]!.id).ok).toBe(true);
    const task = addTask(s, { projectId: id, title: "X" });
    expect(moveTaskToKind(s, task, "done").ok).toBe(true);
    expect(s.tasks.find((x) => x.id === task)!.completedAt).toBeTruthy();
    const last = bucketsOf(s, id).at(-1)!;
    expect(setBucketStatus(s, last.id, { countsDone: true }).ok).toBe(true);
    expect(bucketOfKind(s, id, "done")?.id).toBe(last.id);
  });
});
