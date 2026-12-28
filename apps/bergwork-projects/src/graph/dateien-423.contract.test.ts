// Online geführte Ablagen (Handy, Web, hier nicht synchronisiert): Zurückholen, Umbenennen beim Hochladen, Verschieben in ein
// anderes Projekt und Kopieren kommen in Microsoft 365 so an, wie die App es zeigt – oder sie sagt, dass es nicht ging.
import { describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { allowDelete } from "../domain/delete-guard";
import { createFile, createFolder, duplicateNodes, renameNode, restoreNodes, transferNodes, trashNodes } from "../domain/files";
import { b64, putFile, type MockDrive } from "./mock/store";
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

/** eine Viertelstunde nach dem Löschen: was SharePoint jetzt noch listet, hat dort jemand zurückgeholt */
const spaeter = (l: Awaited<ReturnType<typeof start>>, id: ID) => l.h.store.applyExternal((d) => void (d.files.find((f) => f.id === id)!.onlineGeloescht = new Date(Date.now() - 15 * 60_000).toISOString()));

/** Online gelöscht: die App legt nichts neu an, der Eintrag bleibt im Papierkorb der App und sagt, wo er liegt (#428) */
function imPapierkorb(l: Awaited<ReturnType<typeof start>>, id: ID) {
  expect(l.dort(l.A)).toEqual({});
  expect(l.hier(l.A)).toEqual([]);
  expect(l.knoten(id)?.trashedAt).toBeTruthy();
  expect(l.gescheitert()).toHaveLength(1);
  expect(l.gescheitert()[0]).toContain("Papierkorb von Microsoft 365");
}

describe("gelöscht und zurückgeholt", () => {
  for (const weg of ["Papierkorb", "Rückgängig"] as const) {
    const zurueck = (l: Awaited<ReturnType<typeof start>>, id: ID) => (weg === "Papierkorb" ? l.h.store.mutate("Wiederherstellen", (d) => restoreNodes(d, [id])) : l.h.store.undo());

    it(`${weg}: Löschen wartet noch (offline)`, async () => {
      const l = await start();
      const id = await l.fremdeDatei();
      l.net.off = true;
      await l.h.change((d) => trashNodes(d, [id]));
      expect(l.h.sync.queue.ops.map((o) => o.kind)).toEqual(["file.delete"]);
      zurueck(l, id);
      await l.h.sync.flush();
      l.net.off = false;
      await l.ruhe();
      expect(l.dort(l.A)).toEqual({ "Fremd 423.txt": "Fremder Inhalt" });
      expect(l.hier(l.A)).toEqual(["Fremd 423.txt"]);
      expect(l.h.mock.allRequests().filter((r) => r.method === "DELETE")).toEqual([]);
    });

    it(`${weg}: schon gelöscht: nichts neu angelegt, liegt im Papierkorb der App, mit Hinweis`, async () => {
      const l = await start();
      const id = await l.datei();
      await l.h.change((d) => trashNodes(d, [id]));
      expect(l.dort(l.A)).toEqual({});
      zurueck(l, id);
      await l.ruhe();
      imPapierkorb(l, id);
    });

    it(`${weg}: während das Löschen läuft`, async () => {
      const l = await start();
      const id = await l.datei();
      l.net.bei = { art: "DELETE", muster: /\/items\//, tun: () => void zurueck(l, id) };
      await l.h.change((d) => trashNodes(d, [id]));
      await l.ruhe();
      imPapierkorb(l, id);
    });
  }

  for (const abgleich of [false, true])
    it(`Ordner mit Inhalt, schon gelöscht${abgleich ? ", Abgleich dazwischen" : ""}: liegt im Papierkorb der App; in Microsoft 365 zurückgeholt ist alles wieder da`, async () => {
      const l = await start();
      let ordner = "";
      let unter = "";
      await l.h.change((d) => void (ordner = createFolder(d, l.A.id, null, "Ordner 423").id));
      await l.h.change((d) => void (unter = createFolder(d, l.A.id, ordner, "Innen").id));
      await l.datei(l.A, ordner, "eins.txt", "Eins");
      await l.datei(l.A, unter, "zwei.txt", "Zwei");
      const voll = { "Ordner 423": "Ordner", "Ordner 423/Innen": "Ordner", "Ordner 423/eins.txt": "Eins", "Ordner 423/Innen/zwei.txt": "Zwei" };
      expect(l.dort(l.A)).toEqual(voll);
      const items = l.drive(l.A).items;
      const vorher = [...items.values()].map((i) => structuredClone(i));
      allowDelete([ordner]);
      await l.h.change((d) => trashNodes(d, [ordner]));
      expect(l.dort(l.A)).toEqual({});
      if (abgleich) await l.h.pull();
      l.h.store.mutate("Wiederherstellen", (d) => restoreNodes(d, [ordner]));
      await l.ruhe();
      imPapierkorb(l, ordner);
      for (const i of vorher) if (!items.has(i.id)) items.set(i.id, i);
      spaeter(l, ordner);
      await l.h.pull();
      expect(l.dort(l.A)).toEqual(voll);
      expect(l.knoten(ordner)?.trashedAt).toBeUndefined();
      expect(l.hier(l.A)).toEqual(Object.keys(voll).sort());
    });

  for (const art of ["hier angelegt", "online gelesen"] as const)
    it(`SharePoint listet die gelöschte Datei noch (${art}): erscheint nicht wieder, keine doppelte ID; später online zurückgeholt: wieder dasselbe Objekt`, async () => {
      const l = await start();
      const id = art === "hier angelegt" ? await l.datei() : await l.fremdeDatei();
      const alt = structuredClone(l.drive(l.A).items.get(l.knoten(id)!.graph!.id)!);
      await l.h.change((d) => trashNodes(d, [id]));
      l.drive(l.A).items.set(alt.id, alt);
      await l.h.pull();
      const eindeutig = () => expect(new Set(l.s().files.map((f) => f.id)).size).toBe(l.s().files.length);
      expect(l.hier(l.A)).toEqual([]);
      eindeutig();
      // eine Viertelstunde später steht sie immer noch da
      spaeter(l, id);
      await l.h.pull();
      eindeutig();
      expect(l.knoten(id)).toMatchObject({ graph: { id: alt.id } });
      expect(l.knoten(id)!.trashedAt).toBeUndefined();
      await l.ruhe();
      eindeutig();
      expect(Object.keys(l.dort(l.A))).toEqual([alt.name]);
      expect(l.hier(l.A)).toEqual([alt.name]);
    });

  for (const art of ["hier angelegt", "online gelesen"] as const)
    it(`später hier und online zurückgeholt, bevor abgeglichen wurde (${art}): nie keine`, async () => {
      const l = await start();
      const id = art === "hier angelegt" ? await l.datei() : await l.fremdeDatei();
      const alt = structuredClone(l.drive(l.A).items.get(l.knoten(id)!.graph!.id)!);
      await l.h.change((d) => trashNodes(d, [id]));
      spaeter(l, id);
      l.drive(l.A).items.set(alt.id, alt);
      l.h.store.mutate("Wiederherstellen", (d) => restoreNodes(d, [id]));
      await l.ruhe();
      expect(Object.keys(l.dort(l.A))).toContain(alt.name);
      expect(l.hier(l.A)).toEqual(Object.keys(l.dort(l.A)).sort());
      expect(new Set(l.s().files.map((f) => f.id)).size).toBe(l.s().files.length);
    });

  it("schon gelöscht, Inhalt nie auf dem Gerät: sagt es und bleibt im Papierkorb, statt still zu verschwinden", async () => {
    const l = await start();
    const id = await l.fremdeDatei();
    await l.h.change((d) => trashNodes(d, [id]));
    l.h.store.mutate("Wiederherstellen", (d) => restoreNodes(d, [id]));
    await l.ruhe();
    expect(l.knoten(id)?.trashedAt).toBeTruthy();
    expect(l.gescheitert()).toHaveLength(1);
    expect(l.gescheitert()[0]).toContain("Papierkorb");
  });
});

describe("Mailanhang, dessen Inhalt erst später kommt", () => {
  it("wird hochgeladen, sobald der Inhalt da ist", async () => {
    const l = await start();
    let id = "";
    await l.h.change((d) => {
      id = createFile(d, { rootId: l.A.id, parentId: null, name: "Anhang 423.txt", content: { type: "text", text: "" } }).id;
      const f = d.files.find((x) => x.id === id)!;
      delete f.content;
      f.sourceMailId = "m-423";
    });
    expect(l.dort(l.A)).toEqual({});
    await l.h.change((d) => void (d.files.find((x) => x.id === id)!.content = { type: "text", text: "Aus der Mail" }));
    await l.ruhe();
    expect(l.dort(l.A)).toEqual({ "Anhang 423.txt": "Aus der Mail" });
  });
});

describe("umbenannt, während das Hochladen läuft", () => {
  for (const cloudFirst of [false, true])
    it(cloudFirst ? "Datei einer Aufgabe (zuerst in Microsoft 365)" : "Online-Ablage", async () => {
      const l = await start();
      let id = "";
      l.net.bei = { art: "PUT", muster: /423.*content/, tun: () => void l.h.store.mutate("Umbenennen", (d) => void renameNode(d, id, "Grundriss 423.txt")) };
      l.h.store.mutate("Neu", (d) => {
        const f = createFile(d, { rootId: l.A.id, parentId: null, name: "Plan 423.txt", content: { type: "text", text: "Inhalt" } });
        if (cloudFirst) d.files.find((x) => x.id === f.id)!.cloudFirst = true;
        id = f.id;
      });
      await l.h.sync.flush();
      await l.ruhe();
      expect(l.dort(l.A)).toEqual({ "Grundriss 423.txt": "Inhalt" });
      expect(l.hier(l.A)).toEqual(["Grundriss 423.txt"]);
    });

  it("Name schon vergeben: „(2)“ bleibt wie bisher", async () => {
    const l = await start();
    putFile(l.drive(l.A), l.A.graph!.id, "Plan 423.txt", b64("Andere"), "text/plain");
    await l.datei();
    await l.ruhe();
    expect(l.dort(l.A)).toEqual({ "Plan 423.txt": "Andere", "Plan 423 (2).txt": "Inhalt" });
  });
});

describe("in ein anderes Projekt verschoben", () => {
  it("oberste Ebene nach oberste Ebene, gleiches Laufwerk", async () => {
    const l = await start();
    expect(l.A.graph!.extra!.driveId).toBe(l.B.graph!.extra!.driveId);
    const id = await l.fremdeDatei();
    await l.h.change((d) => void transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "move"));
    await l.ruhe();
    expect([l.dort(l.A), l.dort(l.B)]).toEqual([{}, { "Fremd 423.txt": "Fremder Inhalt" }]);
    expect([l.hier(l.A), l.hier(l.B)]).toEqual([[], ["Fremd 423.txt"]]);
    expect(l.knoten(id)?.rootId).toBe(l.B.id);
  });

  it("Ordner mit Inhalt in einen Unterordner, offline, danach zurück und wieder hin", async () => {
    const l = await start();
    let ordner = "";
    let ziel = "";
    await l.h.change((d) => void (ordner = createFolder(d, l.A.id, null, "Ordner 423").id));
    await l.datei(l.A, ordner, "eins.txt", "Eins");
    await l.h.change((d) => void (ziel = createFolder(d, l.B.id, null, "Ziel 423").id));
    l.net.off = true;
    await l.h.change((d) => void transferNodes(d, [ordner], { rootId: l.B.id, parentId: ziel }, "move"));
    await l.h.change((d) => void transferNodes(d, [ordner], { rootId: l.A.id, parentId: null }, "move"));
    await l.h.change((d) => void transferNodes(d, [ordner], { rootId: l.B.id, parentId: ziel }, "move"));
    l.net.off = false;
    await l.ruhe();
    expect(l.dort(l.A)).toEqual({});
    expect(l.dort(l.B)).toEqual({ "Ziel 423": "Ordner", "Ziel 423/Ordner 423": "Ordner", "Ziel 423/Ordner 423/eins.txt": "Eins" });
    expect(l.hier(l.B)).toEqual(["Ziel 423", "Ziel 423/Ordner 423", "Ziel 423/Ordner 423/eins.txt"]);
  });

  for (const wann of ["schon übertragen", "noch offline"] as const)
    it(`Rückgängig (${wann}): Datei und Ordner wieder am alten Ort`, async () => {
      const l = await start();
      const id = await l.fremdeDatei();
      let ordner = "";
      await l.h.change((d) => void (ordner = createFolder(d, l.A.id, null, "Ordner 423").id));
      await l.datei(l.A, ordner, "eins.txt", "Eins");
      const vorher = l.dort(l.A);
      l.net.off = wann === "noch offline";
      await l.h.change((d) => void transferNodes(d, [id, ordner], { rootId: l.B.id, parentId: null }, "move"));
      if (!l.net.off) expect(l.dort(l.B)).toEqual(vorher);
      l.h.store.undo();
      l.net.off = false;
      await l.ruhe();
      expect([l.dort(l.A), l.dort(l.B)]).toEqual([vorher, {}]);
      expect([l.hier(l.A), l.hier(l.B)]).toEqual([Object.keys(vorher).sort(), []]);
    });

  for (const tiefe of ["oberste Ebene", "Unterordner"] as const)
    it(`anderes Laufwerk (${tiefe}): sagt es, die Datei bleibt am alten Ort, nichts wird gelöscht`, async () => {
      const l = await start();
      const ich = l.s().fileRoots.find((r) => r.graph && r.storage && r.storage.kind !== "network" && r.graph.extra?.driveId !== l.A.graph!.extra!.driveId)!;
      expect(ich).toBeTruthy();
      let ordner: ID | null = null;
      if (tiefe === "Unterordner") await l.h.change((d) => void (ordner = createFolder(d, l.A.id, null, "Ordner 423").id));
      const id = await l.datei(l.A, ordner);
      const vorher = l.dort(l.A);
      await l.h.change((d) => void transferNodes(d, [id], { rootId: ich.id, parentId: null }, "move"));
      await l.ruhe();
      expect(l.dort(l.A)).toEqual(vorher);
      expect(l.dort(ich as never)).toEqual({});
      expect(l.knoten(id)).toMatchObject({ rootId: l.A.id, parentId: ordner, name: "Plan 423.txt" });
      expect(l.gescheitert()).toHaveLength(1);
      expect(l.h.mock.allRequests().filter((r) => r.method === "DELETE")).toEqual([]);
    });
});

describe("Kopie einer hier nie geöffneten Datei", () => {
  it("Duplizieren: gleicher Inhalt in Microsoft 365", async () => {
    const l = await start();
    const id = await l.fremdeDatei();
    let kopie: ID[] = [];
    await l.h.change((d) => void (kopie = duplicateNodes(d, [id])));
    await l.ruhe();
    expect(Object.values(l.dort(l.A))).toEqual(["Fremder Inhalt", "Fremder Inhalt"]);
    expect(l.knoten(kopie[0]!)?.graph?.id).toBeTruthy();
    expect(l.hier(l.A)).toHaveLength(2);
  });

  it("Ordner in ein anderes Projekt kopiert", async () => {
    const l = await start();
    let ordner = "";
    await l.h.change((d) => void (ordner = createFolder(d, l.A.id, null, "Ordner 423").id));
    putFile(l.drive(l.A), l.knoten(ordner)!.graph!.id, "innen.txt", b64("Innen"), "text/plain");
    await l.h.pull();
    await l.h.change((d) => void transferNodes(d, [ordner], { rootId: l.B.id, parentId: null }, "copy"));
    await l.ruhe();
    expect(l.dort(l.A)).toEqual({ "Ordner 423": "Ordner", "Ordner 423/innen.txt": "Innen" });
    expect(l.dort(l.B)).toEqual({ "Ordner 423": "Ordner", "Ordner 423/innen.txt": "Innen" });
  });

  it("Original inzwischen online gelöscht: sagt es, kein leerer Eintrag", async () => {
    const l = await start();
    const id = await l.fremdeDatei();
    const g = l.knoten(id)!.graph!.id;
    l.net.off = true;
    let kopie: ID[] = [];
    await l.h.change((d) => void (kopie = duplicateNodes(d, [id])));
    l.drive(l.A).items.delete(g);
    l.net.off = false;
    await l.ruhe();
    expect(l.gescheitert()).toHaveLength(1);
    expect(l.knoten(kopie[0]!)).toBeUndefined();
  });
});

describe("Kopie von der Platte in eine online geführte Ablage", () => {
  it("Bytes der Quelle, danach gilt der eigene Inhalt online", async () => {
    const gelesen: [string, boolean | undefined][] = [];
    const l = await start(async (key, laden) => (gelesen.push([key, laden]), b64("Von der Platte")));
    let id = "";
    await l.h.change((d) => {
      id = createFile(d, { rootId: l.B.id, parentId: null, name: "Kopie 423.txt", content: { type: "blob", key: "local:f-quelle@14-1" } }).id;
    });
    await l.ruhe();
    expect(l.dort(l.B)).toEqual({ "Kopie 423.txt": "Von der Platte" });
    expect(gelesen).toEqual([["local:f-quelle@14-1", true]]);
    expect(l.knoten(id)?.content).toBeUndefined();
  });
});

describe("Kopie in eine synchronisierte Ablage", () => {
  it("Datei zuerst in Microsoft 365 (neuer Ordner): Bytes kommen vom Original", async () => {
    const l = await start();
    const id = await l.fremdeDatei();
    let kopie: ID[] = [];
    l.h.store.mutate("Kopieren", (d) => {
      kopie = transferNodes(d, [id], { rootId: l.B.id, parentId: null }, "copy");
      d.files.find((f) => f.id === kopie[0])!.cloudFirst = true;
    });
    await l.ruhe();
    expect(l.dort(l.B)).toEqual({ "Fremd 423.txt": "Fremder Inhalt" });
    expect(l.knoten(kopie[0]!)?.kopieVon).toBeUndefined();
  });
});
