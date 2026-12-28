import { expect, it } from "vitest";
import { pasteTasks } from "../domain/clipboard";
import { completeTask, duplicateTask } from "../domain/tasks";
import { harness } from "./testing";

const foto = { id: "AAMkAD-tatt-handy", name: "Foto vom Handy.jpg", contentType: "image/jpeg", size: 4, _content: btoa("jpeg") };

async function quelle() {
  const h = await harness({ kind: "personal" });
  const tasks = () => h.store.getState().tasks;
  const t = tasks().find((x) => x.graph?.extra?.todoListId && !x.deleted && !x.completedAt)!;
  const todo = (id: string) => {
    for (const u of h.mock.tenant.todo.values()) for (const l of u.lists.values()) if (l.tasks.has(id)) return l.tasks.get(id)!;
  };
  const alt = todo(t.graph!.id)!;
  ((alt._attachments ??= []) as unknown[]).push(foto);
  await h.pull();
  expect(tasks().find((x) => x.id === t.id)?.attachments?.some((a) => a.todo?.id === foto.id)).toBe(true);
  const ziel = tasks().find((x) => x.graph?.extra?.todoListId && x.projectId !== t.projectId && !x.deleted)!.projectId;
  h.mock.clearRequests();
  return { h, tasks, todo, t, ziel, alt };
}

it.each(["duplizieren", "kopieren", "ausschneiden", "wiederholen"])("To-Do-Datei ohne Ablage %s – Inhalt kommt an, Original bleibt", async (art) => {
  const { h, tasks, todo, t, ziel } = await quelle();
  let id = "";
  await h.change((d) => {
    if (art === "wiederholen") {
      d.tasks.find((x) => x.id === t.id)!.repeat = "weekly";
      completeTask(d, t.id);
      id = d.tasks.at(-1)!.id;
    } else if (art === "duplizieren") id = duplicateTask(d, t.id)!;
    else id = pasteTasks(d, [t.id], { projectId: art === "kopieren" ? t.projectId : ziel }, art === "kopieren" ? "copy" : "cut")[0]!;
  });
  for (let i = 0; i < 8 && h.sync.queue.size; i++) await h.sync.flush();
  const neu = () => tasks().find((x) => x.id === id)!;
  const graph = neu().graph!.id;
  expect(graph).not.toBe(t.graph!.id);
  await h.pull();
  expect(todo(t.graph!.id)?._attachments).toContainEqual(foto);
  expect(todo(graph)?._attachments).toEqual([expect.objectContaining({ name: foto.name, contentType: foto.contentType, _content: foto._content })]);
  expect(neu().attachments?.[0]?.todo?.id).toBeTruthy();
  expect(neu().attachments?.[0]?.todo?.id).not.toBe(foto.id);
  expect(h.mock.allRequests().some((r) => /\/(invite|createLink)\b/i.test(r.path))).toBe(false);
});

it("Quelle beim Kopieren nicht mehr lesbar – Hinweis bleibt nach dem Abruf an der Kopie", async () => {
  const { h, tasks, t, ziel, alt } = await quelle();
  alt._attachments = [];
  let id = "";
  await h.change((d) => void (id = pasteTasks(d, [t.id], { projectId: ziel }, "cut")[0]!));
  for (let i = 0; i < 8 && h.sync.queue.size; i++) await h.sync.flush();
  await h.pull();
  expect(tasks().find((x) => x.id === t.id && !x.deleted)).toBeDefined();
  expect(tasks().find((x) => x.id === id)?.attachments?.[0]?.error?.text).toBeTruthy();
});
