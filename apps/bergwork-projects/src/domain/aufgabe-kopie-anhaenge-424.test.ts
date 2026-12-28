// #424 Fund 8: Kopierte, duplizierte und wiederholte Aufgaben trugen die Microsoft-365-Merkmale ihrer Anhänge mit
// (inM365, ref, todo, bestätigte Kennung). Dann ging der Anhang nie an die neue Aufgabe in Planner/To Do und verschwand beim
// nächsten Abgleich. Die Originalaufgabe behält ihre Anhänge unverändert.
import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import type { State, Task, TaskAttachment } from "./types";
import { completeTask, duplicateTask } from "./tasks";
import { pasteTasks } from "./clipboard";
import { unpushed } from "../graph/task-attachments";

const BESTAETIGT: TaskAttachment = { id: "ta-m-0001", name: "Plan.pdf", url: "https://firma.example/sites/projekte/Plan.pdf", inM365: true, ref: "https://firma.example/sites/projekte/Plan.pdf" };
const TODO: TaskAttachment = { id: "ta-m-0002", name: "Notiz.txt", url: "https://firma.example/Notiz.txt", inM365: true, todo: { id: "todo-att-1", kind: "link" } };

function start(): { s: State; t: Task } {
  const s = seed();
  const t = s.tasks.find((x) => !x.deleted && !x.completedAt)!;
  t.attachments = [structuredClone(BESTAETIGT), structuredClone(TODO)];
  return { s, t };
}
const sauber = (list: TaskAttachment[] | undefined) => {
  expect(list).toHaveLength(2);
  for (const a of list!) {
    expect(a.id.startsWith("ta-m-")).toBe(false);
    expect(a.inM365).toBeUndefined();
    expect(a.ref).toBeUndefined();
    expect(a.todo).toBeUndefined();
    expect(unpushed(a), a.name).toBe(true);
  }
  expect(list!.map((a) => a.name)).toEqual(["Plan.pdf", "Notiz.txt"]);
};
const original = (t: Task) => expect(t.attachments).toEqual([BESTAETIGT, TODO]);

describe("Anhänge neuer Aufgaben aus einer vorhandenen", () => {
  it("duplizieren", () => {
    const { s, t } = start();
    const id = duplicateTask(s, t.id)!;
    sauber(s.tasks.find((x) => x.id === id)!.attachments);
    original(t);
  });
  it("kopieren und einfügen", () => {
    const { s, t } = start();
    const [id] = pasteTasks(s, [t.id], { projectId: t.projectId, bucketId: t.bucketId }, "copy");
    sauber(s.tasks.find((x) => x.id === id)!.attachments);
    original(t);
  });
  it("wiederholen: die nächste Aufgabe nach dem Erledigen", () => {
    const { s, t } = start();
    t.repeat = "weekly";
    const vorher = new Set(s.tasks.map((x) => x.id));
    expect(completeTask(s, t.id).ok).toBe(true);
    const neu = s.tasks.find((x) => !vorher.has(x.id))!;
    sauber(neu.attachments);
    original(t);
  });
});
