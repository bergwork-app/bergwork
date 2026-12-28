// Rückmeldung 23.11.: Buckets auch zeigen, wenn es noch keine Aufgaben gibt – wie Planner:
// leere Buckets sichtbar; ein Projekt ohne Buckets zeigt den Ablauf seiner Vorlage bzw. den Standard.
import { describe, expect, it } from "vitest";
import { seed } from "../../domain/seed";
import { instantiate } from "../../domain/templates";
import { addTask, bucketAt, workflowFor } from "../../domain/tasks";
import { bucketsOf } from "../../domain/selectors";
import { companyWorkflow } from "../../domain/status";
import { buildColumns } from "./model";
import { taskFromConversation, taskFromFiles, taskFromText } from "../../domain/dnd";

const NONE = { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } as const;
const EMPTY_TPL = { name: "Leer", description: "", icon: "file", version: 1, createdAt: "", createdBy: "", active: true, folders: [], tasks: [], variables: [], roles: [], mailDrafts: [] };

describe("Buckets ohne Aufgaben", () => {
  it("Projekt mit Buckets und ohne Aufgaben: jede Spalte da, leer", () => {
    const s = seed();
    const id = instantiate(s, { templateId: "tpl-verm", name: "Neu", number: "", ownerId: s.me, links: NONE });
    s.tasks = s.tasks.filter((t) => t.projectId !== id);
    const cols = buildColumns(s, [], "bucket", id);
    expect(cols.map((c) => c.bucket?.id)).toEqual(bucketsOf(s, id).map((b) => b.id));
    expect(cols.length).toBeGreaterThan(1);
    expect(cols.every((c) => !c.tasks.length)).toBe(true);
  });

  it("Projekt ohne Buckets: Standardablauf als Vorschau, ohne Buckets anzulegen", () => {
    const s = seed();
    s.templates.push({ ...EMPTY_TPL, id: "tpl-0", buckets: [] });
    const id = instantiate(s, { templateId: "tpl-0", name: "Leer", number: "", ownerId: s.me, links: NONE });
    const before = s.buckets.length;
    const cols = buildColumns(s, [], "bucket", id);
    expect(cols.map((c) => c.title)).toEqual(companyWorkflow(s).map((b) => b.name));
    expect(cols.map((c) => c.draft)).toEqual(cols.map((_, i) => i));
    expect(s.buckets.length).toBe(before);
  });

  it("Projekt ohne Buckets mit Vorlagen-Ablauf: die Buckets der Vorlage", () => {
    const s = seed();
    const flow = [
      { name: "Eingang", kind: "open" as const, isDefault: true },
      { name: "Beim Kunden", kind: "waiting" as const },
      { name: "Fertig", kind: "done" as const },
    ];
    s.templates.push({ ...EMPTY_TPL, id: "tpl-x", buckets: flow });
    const id = instantiate(s, { templateId: "tpl-x", name: "X", number: "", ownerId: s.me, links: NONE });
    // alle Buckets gelöscht (bzw. nie angelegt, z. B. Ordner-Projekt mit Vorlage)
    s.buckets = s.buckets.filter((b) => b.projectId !== id);
    expect(workflowFor(s, id).map((b) => b.name)).toEqual(["Eingang", "Beim Kunden", "Fertig"]);
    expect(buildColumns(s, [], "bucket", id).map((c) => c.title)).toEqual(["Eingang", "Beim Kunden", "Fertig"]);
    // erste Aufgabe legt den Ablauf der Vorlage an, nicht den Standard
    addTask(s, { projectId: id, title: "Erste" });
    expect(bucketsOf(s, id).map((b) => b.name)).toEqual(["Eingang", "Beim Kunden", "Fertig"]);
  });

  it("Aufgabe in einer Vorschauspalte: Ablauf entsteht, Aufgabe liegt in genau diesem Bucket", () => {
    const s = seed();
    s.templates.push({ ...EMPTY_TPL, id: "tpl-0", buckets: [] });
    const id = instantiate(s, { templateId: "tpl-0", name: "Leer", number: "", ownerId: s.me, links: NONE });
    const cols = buildColumns(s, [], "bucket", id);
    const waiting = cols.findIndex((c) => c.kind === "waiting");
    const b = bucketAt(s, id, waiting)!;
    const t = addTask(s, { projectId: id, bucketId: b.id, title: "Beim Statiker" });
    expect(bucketsOf(s, id)).toHaveLength(cols.length);
    expect(s.tasks.find((x) => x.id === t)!.bucketId).toBe(bucketsOf(s, id)[waiting]!.id);
    // zweiter Aufruf legt nichts doppelt an
    expect(bucketAt(s, id, waiting)!.id).toBe(b.id);
    expect(bucketsOf(s, id)).toHaveLength(cols.length);
  });

  it("Aufgabe ohne Bucket in einem Projekt ohne Buckets steht in der Startspalte der Vorschau", () => {
    const s = seed();
    s.templates.push({ ...EMPTY_TPL, id: "tpl-0", buckets: [] });
    const id = instantiate(s, { templateId: "tpl-0", name: "Leer", number: "", ownerId: s.me, links: NONE });
    const t = { ...s.tasks[0]!, id: "t-lose", projectId: id, bucketId: "fehlt" };
    const cols = buildColumns(s, [t], "bucket", id);
    const start = cols.find((c) => c.tasks.length)!;
    expect(start.status?.isDefault).toBe(true);
  });
});

describe("Ziehen auf eine Vorschauspalte", () => {
  const empty = () => {
    const s = seed();
    s.templates.push({ ...EMPTY_TPL, id: "tpl-0", buckets: [] });
    const id = instantiate(s, { templateId: "tpl-0", name: "Leer", number: "", ownerId: s.me, links: NONE });
    return { s, id };
  };

  it("Mail auf die dritte Vorschauspalte: Buckets entstehen, die Aufgabe steht in dieser Spalte", () => {
    const { s, id } = empty();
    const conv = s.mails.find((m) => m.direction === "in" && !m.isDraft && !s.conversations[m.conversationId])!.conversationId;
    const task = taskFromConversation(s, conv, { projectId: id, bucketIndex: 2 })!;
    expect(task).toBeTruthy();
    const buckets = bucketsOf(s, id);
    expect(buckets.map((b) => b.name)).toEqual(companyWorkflow(s).map((b) => b.name));
    expect(s.tasks.find((t) => t.id === task)!.bucketId).toBe(buckets[2]!.id);
  });

  it("Datei und Notiz auf eine Vorschauspalte: dieselbe Spalte, der Ablauf entsteht nur einmal", () => {
    const { s, id } = empty();
    const file = s.files.find((f) => f.kind === "file" && !f.trashedAt)!;
    const a = taskFromFiles(s, [file.id], { projectId: id, bucketIndex: 1 })!;
    const b = taskFromText(s, "Notiz", "", { projectId: id, bucketIndex: 1 })!;
    const buckets = bucketsOf(s, id);
    expect(buckets.length).toBe(companyWorkflow(s).length);
    expect(s.tasks.find((t) => t.id === a)!.bucketId).toBe(buckets[1]!.id);
    expect(s.tasks.find((t) => t.id === b)!.bucketId).toBe(buckets[1]!.id);
  });
});
