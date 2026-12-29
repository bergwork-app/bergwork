import { expect, it } from "vitest";
import { allowDelete } from "../domain/delete-guard";
import { createFile, createFolder, renameNode, restoreNodes, transferNodes, trashNodes } from "../domain/files";
import type { State } from "../domain/types";
import { SEND_DELAY_MS } from "./sync";
import { harness } from "./testing";

const onlineRoots = (s: State) => new Set(s.fileRoots.filter((r) => r.storage && r.storage.kind !== "network").map((r) => r.id));

async function start() {
  let zeit = Date.now();
  const now = () => zeit;
  const options = { onlineRoots, now, sendDelayMs: SEND_DELAY_MS };
  const netz = { offline: false };
  const h = await harness({
    ...options,
    wrapFetch: (f) => async (input, init) => {
      if (netz.offline) throw new TypeError("Failed to fetch");
      return f(input, init);
    },
  });
  await h.pull();
  const root = h.store.getState().fileRoots.find((r) => r.projectId === "p-sonnenhain" && r.kind === "project" && r.graph)!;
  const drive = h.mock.tenant.drives.get(root.graph!.extra!.driveId)!;
  const lokal = (id: string) => h.store.getState().files.find((f) => f.id === id);
  const datei = async (name: string, parentId: string | null = null) => {
    let id = "";
    await h.change((d) => void (id = createFile(d, { rootId: root.id, parentId, name, content: { type: "text", text: name } }).id));
    return id;
  };
  let ordner = "";
  await h.change((d) => void (ordner = createFolder(d, root.id, null, "Birkenhain").id));
  const kind = await datei("Ufer.txt", ordner);
  const id = await datei("Plan.txt");
  const graph = (ref: string) => lokal(ref)!.graph!.id;
  const weiter = (ms: number) => { zeit += ms; };
  return { h, netz, options, root, drive, lokal, datei, ordner, kind, id, graph, weiter };
}

it.each(["Strg Z", "Papierkorb"])("%s vor Ablauf verwirft die ganze Auswahl einschließlich Ordner ohne Online-Zugriff", async (weg) => {
  const { h, id, ordner, kind, graph, drive, lokal, weiter } = await start();
  const ids = [id, ordner];
  const online = [...ids, kind].map(graph);
  const vorher = h.mock.allRequests().length;
  allowDelete(ids);
  await h.change((d) => trashNodes(d, ids));
  expect(ids.every((ref) => lokal(ref)?.trashedAt)).toBe(true);
  weiter(9_999);
  await h.sync.flush();
  expect(online.every((g) => drive.items.has(g))).toBe(true);
  if (weg === "Strg Z") h.store.undo();
  else h.store.mutate("Zurück", (d) => restoreNodes(d, ids));
  await h.sync.flush();
  expect(h.sync.queue.ops.filter((o) => ids.includes(o.ref))).toEqual([]);
  weiter(20_000);
  await h.sync.flush();
  expect(h.mock.allRequests().slice(vorher).filter((r) => online.some((g) => r.path.includes(g)))).toEqual([]);
  expect([...ids, kind].map(graph)).toEqual(online);
  expect(ids.some((ref) => lokal(ref)?.trashedAt)).toBe(false);
});

it("Neustart hält die Restzeit ein, danach gilt der bisherige Hinweis", async () => {
  const { h, options, id, graph, drive, weiter } = await start();
  const g = graph(id);
  await h.change((d) => trashNodes(d, [id]));
  weiter(6_000);
  h.sync.stop();
  const neu = await harness({ ...options, kv: h.kv, mock: h.mock, initial: structuredClone(h.store.getState()) });
  expect(drive.items.has(g)).toBe(true);
  expect(neu.store.getState().files.find((f) => f.id === id)?.trashedAt).toBeTruthy();
  weiter(4_000);
  await neu.sync.flush();
  expect(drive.items.has(g)).toBe(false);
  await neu.change((d) => restoreNodes(d, [id]));
  expect(neu.sync.queue.recent.find((r) => r.op.ref === id && r.result === "failed")?.text).toContain("Papierkorb von Microsoft 365");
});

it("Gleicher Name wartet auf das Löschen, andere Dateien nicht", async () => {
  const { h, id, graph, drive, weiter, datei, kind } = await start();
  const alt = graph(id);
  await h.change((d) => trashNodes(d, [id]));
  const neu = await datei("PLAN.txt");
  await h.change((d) => void renameNode(d, kind, "Bach.txt"));
  expect(drive.items.get(graph(kind))?.name).toBe("Bach.txt");
  expect(drive.items.has(alt)).toBe(true);
  expect(h.sync.queue.ops.map((o) => o.ref)).toEqual([id, neu]);
  weiter(10_000);
  await h.sync.flush();
  expect(drive.items.has(alt)).toBe(false);
  expect(drive.items.get(graph(neu))?.name).toBe("PLAN.txt");
  expect(h.sync.queue.size).toBe(0);
});

it("Der übergeordnete Ordner wird erst nach dem Löschen des Kindes umbenannt", async () => {
  const { h, kind, graph, drive, weiter, ordner } = await start();
  const g = graph(kind);
  await h.change((d) => trashNodes(d, [kind]));
  await h.change((d) => void renameNode(d, ordner, "Wald"));
  expect(drive.items.get(graph(ordner))?.name).toBe("Birkenhain");
  weiter(10_000);
  await h.sync.flush();
  expect(drive.items.has(g)).toBe(false);
  expect(drive.items.get(graph(ordner))?.name).toBe("Wald");
  expect(h.sync.queue.size).toBe(0);
});

it("Beenden noch vor dem nächsten Abgleich verliert den Löschauftrag nicht", async () => {
  const { h, options, id, graph, drive, weiter } = await start();
  const g = graph(id);
  h.store.mutate("Löschen", (d) => trashNodes(d, [id]));
  h.sync.stop();
  weiter(11_000);
  const neu = await harness({ ...options, kv: h.kv, mock: h.mock, initial: structuredClone(h.store.getState()) });
  expect(drive.items.has(g)).toBe(false);
  expect(neu.sync.queue.size).toBe(0);
});

it("Neu prüfen verkürzt die Frist nicht", async () => {
  const { h, id, graph, drive } = await start();
  const g = graph(id);
  await h.change((d) => trashNodes(d, [id]));
  await h.sync.recheckDocs();
  expect(drive.items.has(g)).toBe(true);
});

it("Offline beim Ablauf, danach erst löschen und dann an den freien Platz verschieben", async () => {
  const { h, netz, root, kind, graph, drive, weiter, id } = await start();
  const alt = graph(id);
  const g = graph(kind);
  await h.change((d) => trashNodes(d, [id]));
  await h.change((d) => {
    transferNodes(d, [kind], { rootId: root.id, parentId: null }, "move");
    renameNode(d, kind, "Plan.txt");
  });
  expect(drive.items.get(g)?.parentId).not.toBe(root.graph!.id);
  netz.offline = true;
  weiter(10_000);
  await h.sync.flush();
  expect(drive.items.has(alt)).toBe(true);
  netz.offline = false;
  weiter(300_000);
  await h.sync.flush();
  expect(drive.items.has(alt)).toBe(false);
  expect(drive.items.get(g)).toMatchObject({ name: "Plan.txt", parentId: root.graph!.id });
  expect(h.sync.queue.size).toBe(0);
});

it("Löschen des Elternordners überholt einen offline wartenden Löschauftrag nicht", async () => {
  const { h, kind, graph, drive, weiter, ordner, netz, options } = await start();
  const g = graph(kind);
  const parent = graph(ordner);
  await h.change((d) => trashNodes(d, [kind]));
  weiter(1);
  allowDelete([ordner]);
  await h.change((d) => trashNodes(d, [ordner]));
  netz.offline = true;
  weiter(9_999);
  await h.sync.flush();
  netz.offline = false;
  weiter(1);
  await h.sync.flush();
  expect(drive.items.has(parent)).toBe(true);
  expect(h.sync.queue.nextDue()).toBeGreaterThan(options.now());
  weiter(300_000);
  await h.sync.flush();
  const deletes = h.mock.allRequests().filter((r) => r.method === "DELETE").map((r) => r.path.split("/").pop());
  expect(deletes.filter((ref) => ref === g || ref === parent)).toEqual([g, parent]);
  expect(h.sync.queue.size).toBe(0);
});

it("Nach dem Neustart gibt Wiederherstellen den wartenden Ordner sofort frei", async () => {
  const { h, options, kind, graph, drive, weiter, ordner } = await start();
  const g = graph(kind);
  const parent = graph(ordner);
  await h.change((d) => trashNodes(d, [kind]));
  await h.change((d) => void renameNode(d, ordner, "Wald"));
  h.sync.stop();
  weiter(2_000);
  const neu = await harness({ ...options, kv: h.kv, mock: h.mock, initial: structuredClone(h.store.getState()) });
  neu.mock.clearRequests();
  await neu.change((d) => restoreNodes(d, [kind]));
  expect(neu.sync.queue.size).toBe(0);
  expect(drive.items.get(parent)?.name).toBe("Wald");
  expect(neu.mock.allRequests().filter((r) => r.path.includes(g))).toEqual([]);
  expect(await h.kv.get("queue")).toEqual([]);
});

it("Ein gleichnamiger Ersatzordner und sein Inhalt warten gemeinsam", async () => {
  const { h, root, ordner, graph, drive, datei, weiter } = await start();
  const alt = graph(ordner);
  allowDelete([ordner]);
  await h.change((d) => trashNodes(d, [ordner]));
  let neu = "";
  await h.change((d) => void (neu = createFolder(d, root.id, null, "Birkenhain").id));
  const innen = await datei("Teich.txt", neu);
  expect(h.sync.queue.ops.map((o) => [o.ref, o.waits])).toEqual([[ordner, 0], [neu, 0], [innen, 0]]);
  weiter(10_000);
  await h.sync.flush();
  expect(drive.items.has(alt)).toBe(false);
  expect(graph(neu)).not.toBe(alt);
  expect(drive.items.get(graph(innen))?.parentId).toBe(graph(neu));
  expect(h.sync.queue.size).toBe(0);
});
