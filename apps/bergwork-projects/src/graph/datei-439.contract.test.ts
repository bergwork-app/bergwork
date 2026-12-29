import { expect, it, vi } from "vitest";
import { createFile, createFolder, renameNode, restoreNodes, trashNodes, emptyTrash } from "../domain/files";
import type { State } from "../domain/types";
import { SEND_DELAY_MS } from "./sync";
import { harness } from "./testing";
import { allowDelete } from "../domain/delete-guard";
import { b64, putFile } from "./mock/store";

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

it("E • Zweitgerät ändert die gelöschte Datei während der zehn Sekunden",async()=>{
  const {h,kind,graph,drive,weiter} = await start();
  const g=graph(kind);
  await h.change(d=>trashNodes(d,[kind]));
  const alt=drive.items.get(g);
  expect(alt).toBeDefined();
  const put=await h.sync.transport.request({method:"PUT",path:"/drives/"+drive.id+"/items/"+g+"/content",bodyText:"Neue Planung",contentType:"text/plain"});
  expect(put.status).toBe(200);
  weiter(11000);
  await h.sync.flush();
  expect(drive.items.has(g)).toBe(true);
});
it("F • 403 beim Löschen, übergeordneten Ordner umbenennen, nach Wiederherstellen muss er frei sein",async()=>{
  const {h,ordner,kind,graph,drive,weiter} = await start();
  const g=graph(ordner);
  h.mock.inject({method:"DELETE",path:new RegExp(graph(kind)),status:403,times:10});
  await h.change(d=>trashNodes(d,[kind]));
  weiter(11000);
  await h.sync.flush();
  expect(h.sync.queue.ops.find(o=>o.ref===kind)?.paused).toBe("denied");
  await h.change(d=>void renameNode(d,ordner,"Wald"));
  expect.soft(drive.items.get(g)?.name).toBe("Wald");
  await h.change(d=>restoreNodes(d,[kind]));
  expect.soft(drive.items.get(g)?.name).toBe("Wald");
  weiter(1800001);
  await h.sync.flush();
  expect(drive.items.get(g)?.name).toBe("Wald");
});
it("G • Lösch-Bremse bei gefülltem Ordner, danach dessen Mutter umbenennen",async()=>{
  const {h,ordner,graph,drive,weiter,datei,root} = await start();
  let unten="";
  await h.change(d=>void (unten=createFolder(d,root.id,ordner,"Innen").id));
  await datei("Kind.txt",unten);
  const g=graph(ordner);
  await h.change(d=>trashNodes(d,[unten]));
  expect(h.sync.queue.ops.some(o=>o.ref===unten)).toBe(false);
  await h.change(d=>void renameNode(d,ordner,"Wald"));
  weiter(11000);
  await h.sync.flush();
  expect(drive.items.get(g)?.name).toBe("Wald");
});

it("N • Zwei Geräte, eins offline löschen, anderes ändert Inhalt, online",async()=>{
  const {h,kind,graph,drive,weiter} = await start();
  const g=graph(kind);
  vi.stubGlobal("navigator",{onLine:false});
  try { await h.change(d=>trashNodes(d,[kind])); } finally {vi.unstubAllGlobals();}
  expect(drive.items.has(g)).toBe(true);
  const put=await h.sync.transport.request({method:"PUT",path:"/drives/"+drive.id+"/items/"+g+"/content",bodyText:"Neue Planung",contentType:"text/plain"});
  expect(put.status).toBe(200);
  weiter(11000);
  await h.sync.flush();
  expect(drive.items.has(g)).toBe(true);
});

it("O • Sofort beendet, der letzte dauerhafte Zustand stammt noch von vor der Löschung",async()=>{
  const {h,kind,graph,drive,weiter,options}=await start();
  const startzustand=JSON.parse(JSON.stringify(h.store.getState()));
  const g=graph(kind);
  h.store.mutate("Löschen",d=>trashNodes(d,[kind]));
  h.sync.stop();
  weiter(12000);
  const neu=await harness({...options,kv:h.kv,mock:h.mock,initial:startzustand});
  await neu.sync.flush();
  expect([drive.items.has(g),neu.sync.queue.ops.filter(o=>o.ref===kind).length]).toEqual([true,0]);
});

it("E • Die fremde Fassung ist wieder sichtbar und wird gemeldet",async()=>{
  const {h,kind,graph,drive,weiter,lokal}=await start();
  const g=graph(kind);
  await h.change(d=>trashNodes(d,[kind]));
  await h.sync.transport.request({method:"PUT",path:"/drives/"+drive.id+"/items/"+g+"/content",bodyText:"Neue Planung",contentType:"text/plain"});
  weiter(11000);
  await h.sync.flush();
  expect(lokal(kind)?.trashedAt).toBeUndefined();
  expect(h.sync.queue.recent.find(r=>r.op.ref===kind)?.result).toBe("failed");
  expect(h.sync.queue.size).toBe(0);
});

it.each(["neuer Auftrag","alter Auftrag ohne Fassung"])("E • Nur online umbenannt, Inhalt unverändert: wird gelöscht (%s)",async(art)=>{
  const {h,kind,graph,drive,weiter}=await start();
  const g=graph(kind);
  await h.change(d=>trashNodes(d,[kind]));
  if(art!=="neuer Auftrag") for(const o of h.sync.queue.ops) delete o.data!.fassung;
  await h.sync.transport.request({method:"PATCH",path:"/drives/"+drive.id+"/items/"+g,body:{name:"Strand.txt"}});
  weiter(11000);
  await h.sync.flush();
  expect(drive.items.has(g)).toBe(false);
});

it("E • Papierkorb der App schon geleert, online neu gespeichert: bleibt",async()=>{
  const {h,kind,graph,drive,weiter}=await start();
  const g=graph(kind);
  await h.change(d=>trashNodes(d,[kind]));
  await h.change(d=>void (d.files=d.files.filter(f=>f.id!==kind)));
  await h.sync.transport.request({method:"PUT",path:"/drives/"+drive.id+"/items/"+g+"/content",bodyText:"Neue Planung",contentType:"text/plain"});
  weiter(11000);
  await h.sync.flush();
  expect(drive.items.has(g)).toBe(true);
});

it.each(["neue Datei", "neue Fassung", "Unterordner", "unverändert"])("Ordner löschen, ein Kollege speichert offline eine Änderung – %s", async (fall) => {
  const { h, ordner, graph, drive, root, datei, weiter, lokal } = await start();
  let ziel = ordner;
  if (fall === "Unterordner") {
    await h.change((d) => void (ziel = createFolder(d, root.id, ordner, "Innen").id));
    await datei("Notiz.txt", ziel);
  }
  const parent = graph(ordner), dort = graph(ziel);
  vi.stubGlobal("navigator", { onLine: false });
  try {
    allowDelete([ordner]);
    await h.change((d) => trashNodes(d, [ordner]));
  } finally { vi.unstubAllGlobals(); }
  expect(h.sync.queue.ops.some((o) => o.ref === ordner && o.kind === "file.delete")).toBe(true);
  const neu = fall !== "unverändert";
  const fremd = neu && putFile(drive, dort, fall === "neue Fassung" ? "Ufer.txt" : "Lage.txt", b64("Fremde Arbeit"), "text/plain", "anderer");
  weiter(11_000);
  await h.sync.flush();
  expect(drive.items.has(parent)).toBe(neu);
  if (fremd) {
    expect(drive.items.get(fremd.id)?.content).toBe(b64("Fremde Arbeit"));
    expect(lokal(ordner)?.trashedAt).toBeFalsy();
  }
  h.sync.stop();
});

it.each(["neue Datei", "neue Fassung", "unverändert"])("Ordner löschen und Papierkorb leeren • %s", async (fall) => {
  const { h, ordner, graph, drive, root, kind, weiter, options } = await start();
  const parent = graph(ordner), bisher = graph(kind);
  vi.stubGlobal("navigator", { onLine: false });
  try {
    allowDelete([ordner]);
    await h.change((d) => trashNodes(d, [ordner]));
    allowDelete([ordner]);
    await h.change((d) => void emptyTrash(d, [root.id]));
  } finally { vi.unstubAllGlobals(); }
  const initial = JSON.parse(JSON.stringify(h.store.getState()));
  h.sync.stop();
  const fremd = fall !== "unverändert" && putFile(drive, parent, fall === "neue Fassung" ? "Ufer.txt" : "Lage.txt", b64("Fremde Arbeit"), "text/plain", "anderer");
  weiter(3600000);
  const neu = await harness({ ...options, kv:h.kv, mock:h.mock, initial });
  await neu.sync.flush();
  if (fremd) {
    expect(drive.items.has(parent)).toBe(true);
    expect(drive.items.get(fremd.id)?.content).toBe(b64("Fremde Arbeit"));
    expect(drive.items.has(bisher)).toBe(true);
  } else expect(drive.items.has(parent)).toBe(false);
  neu.sync.stop();
});

it("Update • geleerter Papierkorb, alte Löschaufträge ohne Inhaltsnachweis", async () => {
  const { h, ordner, graph, drive, root, kind, weiter, options } = await start();
  const parent = graph(ordner);
  const zeit = Date.now();
  // 0.1.105 und .106 speicherten auch das Kind separat, beide ohne bekannte Fassung.
  const queue = [ordner, kind].map((ref) => ({
    key: "file.delete:" + ref, kind: "file.delete", ref, data: { graphId: graph(ref), driveId: drive.id },
    id: "op-" + ref, createdAt: zeit, attempts: 0, waits: 0, nextAt: zeit,
  }));
  const initial = JSON.parse(JSON.stringify(h.store.getState()));
  trashNodes(initial, [ordner]);
  emptyTrash(initial, [root.id]);
  h.sync.stop();
  await h.kv.set("queue", queue);
  const fremd = putFile(drive, parent, "Ufer.txt", b64("Fremde Arbeit"), "text/plain", "anderer");
  weiter(3600000);
  const neu = await harness({ ...options, kv: h.kv, mock: h.mock, initial });
  await neu.sync.flush();
  expect(drive.items.has(parent)).toBe(true);
  expect(drive.items.get(fremd.id)?.content).toBe(b64("Fremde Arbeit"));
  expect(neu.sync.queue.recent.filter((r) => r.op.kind === "file.delete" && r.result === "failed")).toHaveLength(2);
  neu.sync.stop();
});
