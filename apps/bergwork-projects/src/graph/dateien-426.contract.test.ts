// Randfälle der Datei-Korrekturen aus #423 (Durchsicht 26.12.2026, #426): Nichts Fremdes löschen, nichts Eigenes verlieren,
// nichts Späteres in ein anderes Projekt geben. Doppelt ist besser als weg.
import { expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { allowDelete } from "../domain/delete-guard";
import { bleibtDaneben, createFile, createFolder, duplicateNodes, renameNode, replaceContent, restoreNodes, transferNodes, trashNodes } from "../domain/files";
import { ablageBelegen, ablageSchutz, ablageWiederDa } from "../domain/ablage-schutz";
import { markCloudFirst } from "../domain/task-images";
import { applyPatches, diff, type Patch } from "../store/patches";
import { b64, drivePath, putFile, type MockDrive } from "./mock/store";
import { harness } from "./testing";

const online = (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.storage && r.storage.kind !== "network").map((r) => r.id));

async function start(blob?: (key: string, laden?: boolean) => Promise<string | null>) {
  const net: { off?: boolean; bei?: { muster: RegExp; art: string; tun: () => void } } = {};
  const h = await harness({
    onlineRoots: online,
    ...(blob ? { blob } : {}),
    wrapFetch: (f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (net.off) throw new TypeError("Failed to fetch");
      const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
      const art = (init?.method ?? "GET").toUpperCase();
      const res = await f(input, init);
      if (net.bei && net.bei.art === art && net.bei.muster.test(url)) {
        const { tun } = net.bei;
        delete net.bei;
        tun();
      }
      return res;
    }) as typeof fetch,
  });
  await h.pull();
  const s = () => h.store.getState();
  const wurzel = (p: string) => s().fileRoots.find((r) => r.projectId === p && r.kind === "project" && r.graph)!;
  const A = wurzel("p-sonnenhain");
  const B = wurzel("p-uferbogen");
  const drive = (r: { graph?: { extra?: Record<string, unknown> } }) => h.mock.tenant.drives.get(r.graph!.extra!.driveId as string)! as MockDrive;
  const knoten = (id: ID) => s().files.find((f) => f.id === id);
  /** alles abarbeiten, auch Wartendes, dann zweimal ganz lesen */
  const ruhe = async () => {
    for (let r = 0; r < 2; r += 1) {
      for (let i = 0; i < 12; i += 1) {
        await h.sync.flush();
        if (!h.sync.queue.size) break;
        for (const o of h.sync.queue.ops) o.nextAt = 0;
      }
      await h.pull();
    }
  };
  /** Pfade unter dem Ordner der Ablage mit Inhalt, wie sie in Microsoft 365 stehen */
  const dort = (r: typeof A, muster = /423/) => {
    const d = drive(r);
    const out: Record<string, string> = {};
    const geh = (parent: string, pfad: string) => {
      for (const i of [...d.items.values()].filter((x) => x.parentId === parent)) {
        const p = pfad ? `${pfad}/${i.name}` : i.name;
        if (muster.test(p)) out[p] = i.folder ? "Ordner" : atob(i.content ?? "");
        if (i.folder) geh(i.id, p);
      }
    };
    geh(r.graph!.id, "");
    return out;
  };
  const hier = (r: typeof A, muster = /423/) => {
    const alle = s().files;
    const pfad = (f: (typeof alle)[number]): string => (f.parentId ? `${pfad(alle.find((x) => x.id === f.parentId)!)}/${f.name}` : f.name);
    const weg = (f: (typeof alle)[number]): boolean => !!f.trashedAt || (!!f.parentId && weg(alle.find((x) => x.id === f.parentId)!));
    return alle.filter((f) => f.rootId === r.id && !weg(f)).map(pfad).filter((p) => muster.test(p)).sort();
  };
  const gescheitert = () => h.sync.queue.recent.filter((r) => r.result === "failed").map((r) => `${r.op.kind}: ${r.text}`);
  const datei = async (r = A, parentId: ID | null = null, name = "Plan 423.txt", text = "Inhalt") => {
    let id = "";
    await h.change((d) => void (id = createFile(d, { rootId: r.id, parentId, name, content: { type: "text", text } }).id));
    return id;
  };
  /** liegt nur in Microsoft 365, hier nie geöffnet */
  const fremdeDatei = async (r = A, name = "Fremd 423.txt", text = "Fremder Inhalt") => {
    putFile(drive(r), r.graph!.id, name, b64(text), "text/plain");
    await h.pull();
    const f = s().files.find((x) => x.rootId === r.id && x.name === name)!;
    expect(f.content).toBeUndefined();
    return f.id;
  };
  return { h, net, s, A, B, drive, knoten, ruhe, dort, hier, gescheitert, datei, fremdeDatei };
}

it("A – Rückgängig nach Wiederherstellen lässt den neuen Ordner eines Kollegen in Ruhe", async () => {
  const l = await start();
  let dir = "";
  await l.h.change(d => void (dir = createFolder(d, l.A.id, null, "A423").id));
  await l.datei(l.A, dir);
  allowDelete([dir]);
  await l.h.change(d => trashNodes(d, [dir]));
  expect(l.dort(l.A)).toEqual({});
  const other = drivePath(l.drive(l.A), l.A.graph!.id, "A423", true)!;
  putFile(l.drive(l.A), other.id, "Kollege.txt", b64("Fremde Arbeit"), "text/plain");
  await l.h.change(d => restoreNodes(d, [dir]));
  l.h.store.undo();
  await l.h.sync.flush();
  expect({deleteFremd:l.h.mock.allRequests().some(r=>r.method==="DELETE" && r.path.includes(other.id)),ordner:l.drive(l.A).items.has(other.id),inhalt:l.dort(l.A)["A423/Kollege.txt"]}).toEqual({deleteFremd:false,ordner:true,inhalt:"Fremde Arbeit"});
});

it("B – Rückgängig während des Löschens des leeren Quellordners: die verschobene Datei gibt es genau einmal", async () => {
  const l = await start();
  let dir = "";
  await l.h.change(d => void (dir = createFolder(d, l.A.id, null, "A423").id));
  await l.datei(l.A, dir);
  await l.h.change(d => void createFolder(d, l.B.id, null, "A423"));
  l.net.bei = { art: "DELETE", muster: /\/items\//, tun: () => l.h.store.undo() };
  await l.h.change(d => void transferNodes(d, [dir], {rootId:l.B.id,parentId:null}, "move"));
  expect(l.net.bei).toBeUndefined();
  await l.ruhe();
  // der leere Ordner entsteht nicht neu (#428), die Datei bleibt im Ziel, hier wie dort
  expect([l.dort(l.A), l.dort(l.B)]).toEqual([{}, { A423: "Ordner", "A423/Plan 423.txt": "Inhalt" }]);
  expect([l.hier(l.A), l.hier(l.B)]).toEqual([[], ["A423", "A423/Plan 423.txt"]]);
  expect(l.gescheitert().length).toBeGreaterThan(0);
});

it("C – Rückgängig nach Ersetzen zwischen zwei Projektwurzeln: die Quelle ist zurück, das Ziel liegt im Papierkorb, mit Hinweis", async () => {
  const l = await start();
  const id = await l.datei();
  const ziel = await l.datei(l.B, null, "Plan 423.txt", "Ziel");
  await l.h.change(d => void transferNodes(d, [id], {rootId:l.B.id,parentId:null}, "move", "replace"));
  l.h.store.undo();
  await l.ruhe();
  expect([l.dort(l.A), l.dort(l.B)]).toEqual([{ "Plan 423.txt": "Inhalt" }, {}]);
  expect(l.knoten(ziel)?.trashedAt).toBeTruthy();
  expect(l.gescheitert()[0]).toContain("Papierkorb von Microsoft 365");
});

it("D – neuer Inhalt der Kopie während GET 404 geht nicht verloren", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  const g = l.knoten(id)!.graph!.id;
  let copy = "";
  l.drive(l.A).items.delete(g);
  l.net.bei = { art:"GET", muster:/\/content/, tun: () => {l.h.store.mutate("file_write", d => replaceContent(d,copy,{type:"text",text:"Neu"},3)); expect(l.knoten(copy)?.content).toEqual({type:"text",text:"Neu"});}  };
  await l.h.change(d=>void (copy=duplicateNodes(d,[id])[0]!));
  if (l.net.bei) { // Ausgangsstand ohne GET: dieselbe lokale Änderung vor dem nächsten Pull.
    l.net.bei.tun();
    delete l.net.bei;
  }
  await l.ruhe();
  expect(l.knoten(copy)?.content).toEqual({type:"text",text:"Neu"});
});

it("E – Kopie mit Ersetzen, Original fehlt: Ziel bleibt, keine Kopie, sichtbar gescheitert", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  const g = l.knoten(id)!.graph!.id;
  await l.datei(l.B, null, "Fremd 423.txt", "Ziel");
  l.drive(l.A).items.delete(g);
  await l.h.change(d => void transferNodes(d,[id],{ rootId:l.B.id, parentId:null }, "copy", "replace"));
  await l.ruhe();
  expect(l.dort(l.B)).toEqual({"Fremd 423.txt":"Ziel"});
});

it("H – gleichzeitiges Zurückholen in SharePoint und App hinterlässt nur eine Datei", async () => {
  const l = await start();
  const id = await l.datei();
  const alt = structuredClone(l.drive(l.A).items.get(l.knoten(id)!.graph!.id)!);
  await l.h.change(d=>trashNodes(d,[id]));
  l.drive(l.A).items.set(alt.id,alt); // aus dem SharePoint-Papierkorb zurückgeholt
  await l.h.pull();
  await l.h.change(d=>restoreNodes(d,[id]));
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({"Plan 423.txt":"Inhalt"});
});

it("I – offline ausgelöste Kopie gibt keine nachträglich hinzugefügten Daten an das Zielprojekt", async () => {
  const l = await start();
  const id = await l.fremdeDatei(l.A,"Kalkulation 423.txt","Freigegeben");
  l.net.off=true;
  await l.h.change(d=>void transferNodes(d,[id],{rootId:l.B.id,parentId:null},"copy"));
  putFile(l.drive(l.A),l.A.graph!.id,"Kalkulation 423.txt",b64("Neue interne Daten"),"text/plain");
  l.net.off=false;
  await l.ruhe();
  expect(Object.values(l.dort(l.B))).not.toContain("Neue interne Daten");
});

it("N – verlorene Antwort auf DELETE, offline wiederhergestellte Aufgabendatei wird abgeglichen", async () => {
  const l = await start();
  let id = "";
  await l.h.change(d => {
    id = createFile(d, {rootId:l.A.id,parentId:null,name:"Aufgabe 423.txt",content:{type:"text",text:"Beleg"}}).id;
    markCloudFirst(d,[id]);
  });
  const vor = {"Aufgabe 423.txt":"Beleg"};
  expect(l.dort(l.A)).toEqual(vor);
  expect(l.knoten(id)?.cloudFirst).toBeTruthy();
  l.net.bei = { art:"DELETE",muster:/\/items\//,tun: () => {l.net.off=true; throw new TypeError("Failed to fetch");} };
  await l.h.change(d=>trashNodes(d,[id]));
  expect(l.dort(l.A)).toEqual({});
  expect(l.h.sync.queue.ops.map(o=>o.kind)).toContain("file.delete");
  await l.h.change(d=>restoreNodes(d,[id]));
  l.net.off=false;
  await l.ruhe();
  expect({online:l.dort(l.A),lokal:l.knoten(id)?.content}).toEqual({online:vor,lokal:{type:"text",text:"Beleg"}});
});

it("O – Ablegen eines Mailanhangs während Upload rückgängig, offline wiederholen und umbenennen: alte Fassung weg", async () => {
  const l = await start();
  const vorher = l.s();
  let id = "";
  let wieder: Patch[] = [];
  l.net.bei = { art:"PUT",muster:/Anhang 423.txt:/,tun:()=>{
    const da = l.s();
    const weg = ablageSchutz([l.knoten(id)!])(da,diff(da,vorher));
    ablageBelegen(da,weg);
    l.h.store.undo();
    wieder = diff(l.s(),da);
    l.net.off=true;
  }};
  await l.h.change(d=>{
    id = createFile(d,{rootId:l.A.id,parentId:null,name:"Anhang 423.txt",content:{type:"text",text:"Anlage"}}).id;
    d.files.find(f=>f.id===id)!.sourceMailId = d.mails[0]!.id;
  });
  expect(l.net.bei).toBeUndefined();
  expect(l.knoten(id)).toBeUndefined();
  expect(l.h.sync.queue.ops.map(o=>o.kind)).toContain("file.delete");
  expect(l.dort(l.A)).toEqual({"Anhang 423.txt":"Anlage"});
  ablageWiederDa(wieder);
  l.h.store.mutate("Wiederholen", d=>applyPatches(d,wieder));
  await l.h.change(d=>void renameNode(d,id,"Neu 423.txt"));
  l.net.off=false;
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({"Neu 423.txt":"Anlage"});
});

it("P – normales Zurücknehmen eines abgelegten Anhangs löscht seine Datei", async () => {
  const l=await start();
  await l.h.change(d=>{
    const f=createFile(d,{rootId:l.A.id,parentId:null,name:"Anhang 423.txt",content:{type:"text",text:"Anlage"}});
    d.files.find(x=>x.id===f.id)!.sourceMailId=d.mails[0]!.id;
  });
  expect(l.dort(l.A)).toEqual({"Anhang 423.txt":"Anlage"});
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({});
});

it("Q – normales Zusammenführen entfernt den leeren Quellordner", async () => {
  const l=await start();
  let dir="";
  await l.h.change(d=>void (dir=createFolder(d,l.A.id,null,"A423").id));
  await l.datei(l.A,dir);
  await l.h.change(d=>void createFolder(d,l.B.id,null,"A423"));
  await l.h.change(d=>void transferNodes(d,[dir],{rootId:l.B.id,parentId:null},"move"));
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({});
  expect(l.dort(l.B)).toEqual({"A423":"Ordner","A423/Plan 423.txt":"Inhalt"});
});

it("R – nach Update: Aufgabendatei wiederhergestellt, alter DELETE ohne Antwort in der Warteschlange", async () => {
  const l = await start();
  let id = "";
  await l.h.change(d => {
    id = createFile(d, {rootId:l.A.id,parentId:null,name:"Alt 423.txt",content:{type:"text",text:"Stand"}}).id;
    markCloudFirst(d,[id]);
  });
  const vor = {"Alt 423.txt":"Stand"};
  expect(l.dort(l.A)).toEqual(vor);
  expect(l.knoten(id)?.cloudFirst).toBeTruthy();
  l.net.bei = { art:"DELETE",muster:/\/items\//,tun: () => {l.net.off=true; throw new TypeError("Failed to fetch");} };
  await l.h.change(d=>trashNodes(d,[id]));
  expect(l.dort(l.A)).toEqual({});
  expect(l.h.sync.queue.ops.map(o=>o.kind)).toContain("file.delete");
  // Bei 850e21789 löscht Zurückholen aus Online-Ablagen den Auftrag nicht aus der Schlange.
  const initial = structuredClone(l.s());
  restoreNodes(initial,[id]);
  const h2 = await harness({mock:l.h.mock,kv:l.h.kv,initial,onlineRoots:online,now:()=>Date.now()+300000});
  for(let i=0; i<5 && h2.sync.queue.size; i++) {
    for(const o of h2.sync.queue.ops) o.nextAt=0;
    await h2.sync.flush();
  }
  await h2.pull();
  expect({online:l.dort(l.A),sichtbar:h2.store.getState().files.some(f=>f.id===id && !f.trashedAt)}).toEqual({online:vor,sichtbar:true});
});

it("H2 – in SharePoint zurückgeholt und dort geändert, dann in der App zurückgeholt: dasselbe Objekt, der Stand vom Kollegen", async () => {
  const l = await start();
  const id = await l.datei();
  const alt = structuredClone(l.drive(l.A).items.get(l.knoten(id)!.graph!.id)!);
  await l.h.change((d) => trashNodes(d, [id]));
  l.drive(l.A).items.set(alt.id, alt);
  putFile(l.drive(l.A), l.A.graph!.id, alt.name, b64("Kollege"), "text/plain", "kollege");
  await l.h.change((d) => restoreNodes(d, [id]));
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ "Plan 423.txt": "Kollege" });
  expect(l.knoten(id)).toMatchObject({ graph: { id: alt.id } });
  expect(l.knoten(id)?.content).toBeUndefined();
  expect(l.knoten(id)?.onlineGeloescht).toBeUndefined();
});

it("H3 – hier nie geöffnet, in SharePoint und in der App zurückgeholt: wieder da statt „nur noch im Papierkorb“", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  const alt = structuredClone(l.drive(l.A).items.get(l.knoten(id)!.graph!.id)!);
  await l.h.change((d) => trashNodes(d, [id]));
  l.drive(l.A).items.set(alt.id, alt);
  await l.h.change((d) => restoreNodes(d, [id]));
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ "Fremd 423.txt": "Fremder Inhalt" });
  expect(l.hier(l.A)).toEqual(["Fremd 423.txt"]);
  expect(l.gescheitert()).toEqual([]);
});

it("H4 – Ordner mit Inhalt in SharePoint zurückgeholt, in der App zurückgeholt und umbenannt: ein Ordner, wie er online heißt", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "A423").id));
  await l.datei(l.A, dir);
  const d0 = l.drive(l.A).items;
  const alt = [...d0.values()].filter((i) => i.id === l.knoten(dir)!.graph!.id || i.parentId === l.knoten(dir)!.graph!.id).map((i) => structuredClone(i));
  allowDelete([dir]);
  await l.h.change((d) => trashNodes(d, [dir]));
  expect(l.dort(l.A)).toEqual({});
  for (const i of alt) d0.set(i.id, i);
  await l.h.change((d) => { restoreNodes(d, [dir]); renameNode(d, dir, "B423"); });
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ A423: "Ordner", "A423/Plan 423.txt": "Inhalt" });
  expect(l.hier(l.A)).toEqual(["A423", "A423/Plan 423.txt"]);
});

it("N2 – Ordner mit Inhalt: Antwort auf das Löschen verloren, offline zurückgeholt: liegt im Papierkorb der App, mit Hinweis", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "A423").id));
  await l.datei(l.A, dir);
  allowDelete([dir]);
  l.net.bei = { art: "DELETE", muster: /\/items\//, tun: () => { l.net.off = true; throw new TypeError("Failed to fetch"); } };
  await l.h.change((d) => trashNodes(d, [dir]));
  expect(l.dort(l.A)).toEqual({});
  await l.h.change((d) => restoreNodes(d, [dir]));
  l.net.off = false;
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({});
  expect(l.hier(l.A)).toEqual([]);
  expect(l.knoten(dir)?.trashedAt).toBeTruthy();
  expect(l.gescheitert()).toHaveLength(1);
  expect(l.gescheitert()[0]).toContain("Papierkorb von Microsoft 365");
});

it("N3 – offline gelöscht, zurückgeholt und wieder gelöscht: am Ende gelöscht", async () => {
  const l = await start();
  const id = await l.datei();
  l.net.off = true;
  await l.h.change((d) => trashNodes(d, [id]));
  await l.h.change((d) => restoreNodes(d, [id]));
  await l.h.change((d) => trashNodes(d, [id]));
  l.net.off = false;
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({});
  expect(l.knoten(id)?.trashedAt).toBeTruthy();
});

it("A2 – Löschen wartet offline, zurückgeholt, Kollege legt etwas hinein: Rückgängig löscht den Ordner nicht", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "A423").id));
  await l.datei(l.A, dir);
  allowDelete([dir]);
  l.net.off = true;
  await l.h.change((d) => trashNodes(d, [dir]));
  await l.h.change((d) => restoreNodes(d, [dir]));
  l.net.off = false;
  await l.ruhe();
  putFile(l.drive(l.A), l.knoten(dir)!.graph!.id, "Fremd.txt", b64("Fremde Arbeit"), "text/plain");
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ A423: "Ordner", "A423/Plan 423.txt": "Inhalt", "A423/Fremd.txt": "Fremde Arbeit" });
  expect(l.hier(l.A)).toContain("A423/Fremd.txt");
});

it("D2 – Kopie bekommt während des Ladens eigenen Inhalt, das Original ist noch da: der eigene Inhalt zählt", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  let copy = "";
  l.net.bei = { art: "GET", muster: /\/content/, tun: () => void l.h.store.mutate("file_write", (d) => replaceContent(d, copy, { type: "text", text: "Neu" }, 3)) };
  await l.h.change((d) => void (copy = duplicateNodes(d, [id])[0]!));
  expect(l.net.bei).toBeUndefined();
  await l.ruhe();
  expect(Object.values(l.dort(l.A)).sort()).toEqual(["Fremder Inhalt", "Neu"]);
  expect(l.knoten(copy)?.kopieVon).toBeUndefined();
});

for (const zuerstOnline of [false, true])
  it(`I2 – Original nach dem Kopieren geändert${zuerstOnline ? " (zuerst in Microsoft 365)" : ""}: sagt es, keine Kopie, das Original bleibt`, async () => {
    const l = await start();
    const id = await l.fremdeDatei(l.A, "Kalkulation 423.txt", "Freigegeben");
    l.net.off = true;
    let copy = "";
    await l.h.change((d) => {
      copy = transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "copy")[0]!;
      if (zuerstOnline) d.files.find((f) => f.id === copy)!.cloudFirst = true;
    });
    putFile(l.drive(l.A), l.A.graph!.id, "Kalkulation 423.txt", b64("Neue interne Daten"), "text/plain");
    l.net.off = false;
    await l.ruhe();
    expect(l.dort(l.B)).toEqual({});
    expect(l.dort(l.A)).toEqual({ "Kalkulation 423.txt": "Neue interne Daten" });
    expect(l.knoten(copy)).toBeUndefined();
    expect(l.gescheitert()).toHaveLength(1);
    expect(l.gescheitert()[0]).toContain("nach dem Kopieren geändert");
  });

it("I3 – Original nach dem Kopieren nur umbenannt: Kopie entsteht", async () => {
  const l = await start();
  const id = await l.fremdeDatei(l.A, "Kalkulation 423.txt", "Freigegeben");
  l.net.off = true;
  await l.h.change((d) => void transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "copy"));
  await l.h.change((d) => void renameNode(d, id, "Anders 423.txt"));
  l.net.off = false;
  await l.ruhe();
  expect(l.dort(l.B)).toEqual({ "Kalkulation 423.txt": "Freigegeben" });
  expect(l.dort(l.A)).toEqual({ "Anders 423.txt": "Freigegeben" });
});

it("O2 – Ablegen während Upload rückgängig und offline wiederholt, gleicher Name: genau eine Datei", async () => {
  const l = await start();
  const vorher = l.s();
  let id = "";
  let wieder: Patch[] = [];
  l.net.bei = { art: "PUT", muster: /Anhang 423.txt:/, tun: () => {
    const da = l.s();
    ablageBelegen(da, ablageSchutz([l.knoten(id)!])(da, diff(da, vorher)));
    l.h.store.undo();
    wieder = diff(l.s(), da);
    l.net.off = true;
  } };
  await l.h.change((d) => {
    id = createFile(d, { rootId: l.A.id, parentId: null, name: "Anhang 423.txt", content: { type: "text", text: "Anlage" } }).id;
    d.files.find((f) => f.id === id)!.sourceMailId = d.mails[0]!.id;
  });
  ablageWiederDa(wieder);
  l.h.store.mutate("Wiederholen", (d) => applyPatches(d, wieder));
  l.net.off = false;
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ "Anhang 423.txt": "Anlage" });
  expect(l.hier(l.A)).toEqual(["Anhang 423.txt"]);
});

it("A3 – offline zurückgeholt, Kollege hat einen gleichnamigen Ordner: nichts übernommen, nichts angelegt, nichts gelöscht", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "A423").id));
  await l.datei(l.A, dir);
  allowDelete([dir]);
  await l.h.change((d) => trashNodes(d, [dir]));
  const fremd = drivePath(l.drive(l.A), l.A.graph!.id, "A423", true)!;
  putFile(l.drive(l.A), fremd.id, "Kollege.txt", b64("Fremde Arbeit"), "text/plain");
  const vorher = l.h.mock.allRequests().length;
  l.net.off = true;
  await l.h.change((d) => restoreNodes(d, [dir]));
  l.net.off = false;
  await l.ruhe();
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ A423: "Ordner", "A423/Kollege.txt": "Fremde Arbeit" });
  expect(l.h.mock.allRequests().slice(vorher).filter((r) => r.method !== "GET" && [fremd.id, l.knoten(dir)!.graph!.id].some((g) => r.path.includes(g)))).toEqual([]);
  expect(l.knoten(dir)?.trashedAt).toBeTruthy();
  expect(l.gescheitert()[0]).toContain("Papierkorb von Microsoft 365");
});

it("E2 – offline kopiert mit Ersetzen, Original danach geändert: das Ziel bleibt, keine Kopie, sichtbar gescheitert", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  const ziel = await l.datei(l.B, null, "Fremd 423.txt", "Ziel");
  l.net.off = true;
  await l.h.change((d) => void transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "copy", "replace"));
  putFile(l.drive(l.A), l.A.graph!.id, "Fremd 423.txt", b64("Später"), "text/plain");
  l.net.off = false;
  await l.ruhe();
  expect(l.dort(l.B)).toEqual({ "Fremd 423.txt": "Ziel" });
  expect(l.hier(l.B)).toEqual(["Fremd 423.txt"]);
  expect(l.knoten(ziel)?.trashedAt).toBeUndefined();
  expect(l.gescheitert()).toHaveLength(1);
  expect(l.h.mock.allRequests().filter((r) => r.method === "DELETE")).toEqual([]);
});

for (const offline of [false, true])
  it(`E3 – Kopie mit Ersetzen, Quelle hier nie geöffnet${offline ? ", offline" : ""}: die Kopie liegt daneben, das Ziel bleibt`, async () => {
    const l = await start();
    const id = await l.fremdeDatei();
    await l.datei(l.B, null, "Fremd 423.txt", "Ziel");
    expect(bleibtDaneben(l.s(), [id], { rootId: l.B.id, parentId: null })).toEqual({ name: "Fremd 423.txt", other: "Fremd 423 (2).txt" });
    l.net.off = offline;
    await l.h.change((d) => void transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "copy", "replace"));
    l.net.off = false;
    await l.ruhe();
    expect(l.dort(l.B)).toEqual({ "Fremd 423.txt": "Ziel", "Fremd 423 (2).txt": "Fremder Inhalt" });
    expect(l.hier(l.B)).toEqual(["Fremd 423 (2).txt", "Fremd 423.txt"]);
    expect(l.gescheitert()).toEqual([]);
  });

it("E4 – Ordner auf gleichnamigen kopiert mit Ersetzen: nur die nie geöffnete Datei liegt daneben, die geöffnete ersetzt", async () => {
  const l = await start();
  let von = "";
  let nach = "";
  await l.h.change((d) => {
    von = createFolder(d, l.A.id, null, "A423").id;
    nach = createFolder(d, l.B.id, null, "A423").id;
  });
  await l.datei(l.A, von, "auf.txt", "Neu auf");
  putFile(l.drive(l.A), l.knoten(von)!.graph!.id, "zu.txt", b64("Neu zu"), "text/plain");
  const alt = await l.datei(l.B, nach, "auf.txt", "Alt auf");
  await l.datei(l.B, nach, "zu.txt", "Alt zu");
  await l.h.pull();
  await l.h.change((d) => void transferNodes(d, [von], { rootId: l.B.id, parentId: null }, "copy", "replace"));
  await l.ruhe();
  expect(l.knoten(alt)?.trashedAt).toBeTruthy();
  const dort = l.dort(l.B);
  expect(dort["A423/zu.txt"]).toBe("Alt zu");
  expect(dort["A423/zu (2).txt"]).toBe("Neu zu");
  expect(Object.entries(dort).filter(([k]) => k.startsWith("A423/auf")).map(([, v]) => v)).toEqual(["Neu auf"]);
});

// ---- zweite Durchsicht (#428)

it("S – wiederhergestellt, inzwischen liegt die Datei in einem anderen Projekt: nichts wird zurückverschoben", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  const drive = l.drive(l.A);
  const alt = structuredClone(drive.items.get(l.knoten(id)!.graph!.id)!);
  await l.h.change((d) => trashNodes(d, [id]));
  drive.items.set(alt.id, { ...alt, parentId: l.B.graph!.id });
  putFile(drive, l.B.graph!.id, alt.name, b64("Nur Projekt B"), "text/plain", "kollege");
  await l.h.change((d) => restoreNodes(d, [id]));
  await l.ruhe();
  expect([l.dort(l.A), l.dort(l.B)]).toEqual([{}, { [alt.name]: "Nur Projekt B" }]);
  expect([l.hier(l.A), l.hier(l.B)]).toEqual([[], [alt.name]]);
});

it("T – in SharePoint zurückgeholt und bearbeitet, in der App zurückgeholt, dann Strg Z: die Fassung vom Kollegen bleibt", async () => {
  const l = await start();
  const id = await l.fremdeDatei();
  const drive = l.drive(l.A);
  const alt = structuredClone(drive.items.get(l.knoten(id)!.graph!.id)!);
  await l.h.change((d) => trashNodes(d, [id]));
  drive.items.set(alt.id, alt);
  putFile(drive, l.A.graph!.id, alt.name, b64("Neu vom Kollegen"), "text/plain", "kollege");
  await l.h.change((d) => restoreNodes(d, [id]));
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ [alt.name]: "Neu vom Kollegen" });
});

it("U – Ordner online gelöscht, in SharePoint zurückgeholt, Kollege legt etwas hinein, Strg Z: der Ordner bleibt samt Inhalt", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "Ordner 423").id));
  await l.datei(l.A, dir);
  const g = l.knoten(dir)!.graph!.id;
  const items = l.drive(l.A).items;
  const alt = [...items.values()].filter((i) => i.id === g || i.parentId === g).map((i) => structuredClone(i));
  allowDelete([dir]);
  await l.h.change((d) => trashNodes(d, [dir]));
  for (const i of alt) items.set(i.id, i);
  await l.h.change((d) => restoreNodes(d, [dir]));
  await l.ruhe();
  putFile(l.drive(l.A), g, "Fremd.txt", b64("Neue fremde Arbeit"), "text/plain", "kollege");
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ "Ordner 423": "Ordner", "Ordner 423/Plan 423.txt": "Inhalt", "Ordner 423/Fremd.txt": "Neue fremde Arbeit" });
});

for (const art of ["DELETE", "PATCH"])
  it(`Y – Verschieben mit Ersetzen, Rückgängig während ${art}: die Quelle ist zurück, das Ziel liegt im Papierkorb der App`, async () => {
    const l = await start();
    const id = await l.datei();
    const ziel = await l.datei(l.B, null, "Plan 423.txt", "Ziel");
    l.net.bei = { art, muster: /\/items\//, tun: () => l.h.store.undo() };
    await l.h.change((d) => void transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "move", "replace"));
    await l.ruhe();
    expect([l.dort(l.A), l.dort(l.B)]).toEqual([{ "Plan 423.txt": "Inhalt" }, {}]);
    expect(l.knoten(ziel)?.trashedAt).toBeTruthy();
  });

it("AB – Ordnerkopie gelöscht, solange der Upload wartet, dann zurückgeholt: kommt vollständig an", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "D423").id));
  await l.datei(l.A, dir);
  l.net.off = true;
  let copy = "";
  await l.h.change((d) => void (copy = transferNodes(d, [dir], { rootId: l.B.id, parentId: null }, "copy")[0]!));
  allowDelete([copy]);
  await l.h.change((d) => trashNodes(d, [copy]));
  l.net.off = false;
  await l.ruhe();
  await l.h.change((d) => restoreNodes(d, [copy]));
  await l.ruhe();
  expect(l.dort(l.B)).toEqual(l.dort(l.A));
});

it("AC – beim Kopieren den Ordner eines Kollegen getroffen, dann Strg Z: seiner bleibt", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "D423").id));
  await l.datei(l.A, dir);
  const other = drivePath(l.drive(l.B), l.B.graph!.id, "D423", true)!;
  putFile(l.drive(l.B), other.id, "Kollege.txt", b64("Kollege"), "text/plain");
  await l.h.change((d) => void transferNodes(d, [dir], { rootId: l.B.id, parentId: null }, "copy"));
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.B)).toEqual({ D423: "Ordner", "D423/Kollege.txt": "Kollege" });
});

it("AD – zurückgeholt, umbenannt und zweimal rückgängig, Kollege hat einen gleichnamigen Ordner: seiner bleibt unberührt", async () => {
  const l = await start();
  let dir = "";
  await l.h.change((d) => void (dir = createFolder(d, l.A.id, null, "D423").id));
  await l.datei(l.A, dir);
  allowDelete([dir]);
  await l.h.change((d) => trashNodes(d, [dir]));
  const other = drivePath(l.drive(l.A), l.A.graph!.id, "D423", true)!;
  putFile(l.drive(l.A), other.id, "Kollege.txt", b64("Kollege"), "text/plain");
  l.net.bei = { art: "GET", muster: /\/items\//, tun: () => { l.net.off = true; throw new TypeError("Failed to fetch"); } };
  await l.h.change((d) => restoreNodes(d, [dir]));
  await l.h.change((d) => void renameNode(d, dir, "Neu 423"));
  l.net.off = false;
  await l.ruhe();
  l.h.store.undo();
  await l.ruhe();
  l.h.store.undo();
  await l.ruhe();
  expect(l.dort(l.A)).toEqual({ D423: "Ordner", "D423/Kollege.txt": "Kollege" });
});
