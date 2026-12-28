// Vertragstest „gleichnamigen Ordner hineinziehen“ auf einer online geführten Ablage (Rückmeldung 26.11.2026: einen
// Ordner mit vorhandenem Namen beim Hineinziehen zusammenführen, nicht umbenennen oder ersetzen;
// interne Notiz ordner-zusammenfuehren). Weg bis SharePoint: je Kind ein Verschieben (PATCH parentReference)
// bzw. beim Kopieren Neuanlage, danach der leere Quellordner – nie ein Ordner mit Inhalt, nie ein „Fotos (2)“.

import { afterAll, describe, expect, it } from "vitest";
import { createFile, createFolder, transferNodes, type Resolution } from "../domain/files";
import type { ID, State } from "../domain/types";
import { getHinweise, resetHinweise } from "../platform/hinweise";
import { resetAuftragHinweise } from "./auftrag-hinweis";
import { dumpRequests, harness } from "./testing";
import { b64, itemETag, putFile, unb64, type MockDrive, type MockDriveItem } from "./mock/store";

type H = Awaited<ReturnType<typeof harness>>;

afterAll(() => dumpRequests());

const PROJECT = "p-sonnenhain";
const rootOf = (s: State) => s.fileRoots.find((r) => r.projectId === PROJECT && r.graph)!;

/**
 * `cTag`: Ordner liefern einen cTag wie OneDrive Personal; ohne (Standard) wie SharePoint/OneDrive for Business, die ihn
 * für Ordner laut driveItem-Doku nicht zurückgeben
 */
async function setup(opts: { cTag?: boolean; wrapFetch?: (f: typeof fetch) => typeof fetch } = {}) {
  const h = await harness({ onlineRoots: (s) => new Set(s.fileRoots.filter((r) => r.projectId === PROJECT).map((r) => r.id)), ...(opts.wrapFetch ? { wrapFetch: opts.wrapFetch } : {}) });
  h.mock.tenant.folderCTag = !!opts.cTag;
  await h.pull();
  const root = rootOf(h.store.getState()).id;
  const ids: Record<string, ID> = {};
  // Quelle/Fotos/{1.jpg, gleich.txt, Unter/u.txt}  →  Ziel/fotos/{2.jpg, gleich.txt, unter/}
  await h.change((d) => {
    const src = createFolder(d, root, null, "Quelle");
    const fotos = createFolder(d, root, src.id, "Fotos");
    createFile(d, { rootId: root, parentId: fotos.id, name: "1.jpg", content: { type: "text", text: "eins" } });
    createFile(d, { rootId: root, parentId: fotos.id, name: "gleich.txt", content: { type: "text", text: "neu" } });
    const unter = createFolder(d, root, fotos.id, "Unter");
    createFile(d, { rootId: root, parentId: unter.id, name: "u.txt", content: { type: "text", text: "u" } });
    const dst = createFolder(d, root, null, "Ziel");
    const dfotos = createFolder(d, root, dst.id, "fotos");
    createFile(d, { rootId: root, parentId: dfotos.id, name: "2.jpg", content: { type: "text", text: "zwei" } });
    createFile(d, { rootId: root, parentId: dfotos.id, name: "gleich.txt", content: { type: "text", text: "alt" } });
    createFolder(d, root, dfotos.id, "unter");
    Object.assign(ids, { src: src.id, fotos: fotos.id, dst: dst.id, dfotos: dfotos.id });
  });
  await flushAll(h);
  return { h, root, ids };
}

async function flushAll(h: H) {
  for (let i = 0; i < 10 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}

/** Ablage im Mock als Pfad → Inhalt („/“ am Ende = Ordner), nur unter dem Projektordner */
function tree(h: H): Record<string, string> {
  const r = rootOf(h.store.getState());
  const drive = [...h.mock.tenant.drives.values()].find((d) => d.items.has(r.graph!.id)) as MockDrive;
  const out: Record<string, string> = {};
  const walk = (parentId: string, prefix: string) => {
    for (const it of [...drive.items.values()].filter((x: MockDriveItem) => x.parentId === parentId)) {
      if (!/^(Quelle|Ziel)$/.test(it.name) && !prefix) continue;
      const path = `${prefix}${it.name}`;
      if (it.folder) {
        out[`${path}/`] = "";
        walk(it.id, `${path}/`);
      } else out[path] = unb64(it.content ?? "");
    }
  };
  walk(r.graph!.id, "");
  return out;
}

const writes = (h: H, from: number) =>
  h.mock
    .allRequests()
    .slice(from)
    .filter((r) => r.method !== "GET" && /\/drives\//.test(r.path))
    .map((r) => r.method);

/** Schreibende Anfragen ab `from` als „METHODE Name“ (Namen der Elemente vor der Änderung) */
function writeLog(h: H, from: number, names: Map<string, string>): string[] {
  return h.mock
    .allRequests()
    .slice(from)
    .filter((r) => r.method !== "GET" && /\/drives\//.test(r.path))
    .map((r) => `${r.method} ${names.get(/\/items\/([^/?:]+)/.exec(r.path)?.[1] ?? "") ?? r.path}`);
}
/** Zustand nach dem nächsten Abgleich: lebende Knoten der Ablage als Pfad („/“ = Ordner), nur Quelle/Ziel */
function stateTree(h: H): string[] {
  const s = h.store.getState();
  const root = rootOf(s).id;
  const out: string[] = [];
  const walk = (parentId: string | null, prefix: string) => {
    for (const f of s.files.filter((x) => x.rootId === root && x.parentId === parentId && !x.trashedAt)) {
      if (!prefix && !/^(Quelle|Ziel)$/.test(f.name)) continue;
      out.push(`${prefix}${f.name}${f.kind === "folder" ? "/" : ""}`);
      if (f.kind === "folder") walk(f.id, `${prefix}${f.name}/`);
    }
  };
  walk(null, "");
  return out.sort();
}
const graphNames = (h: H) => new Map(h.store.getState().files.filter((f) => f.graph).map((f) => [f.graph!.id, f.name]));
const driveOf = (h: H) => {
  const r = rootOf(h.store.getState());
  return [...h.mock.tenant.drives.values()].find((d) => d.items.has(r.graph!.id)) as MockDrive;
};

describe("Ordner zusammenführen online (SharePoint)", () => {
  for (const [resolution, gleich] of [
    ["replace", { "Ziel/fotos/gleich.txt": "neu" }],
    ["keep-both", { "Ziel/fotos/gleich.txt": "alt", "Ziel/fotos/gleich (2).txt": "neu" }],
    ["skip", { "Ziel/fotos/gleich.txt": "alt", "Quelle/Fotos/": "", "Quelle/Fotos/gleich.txt": "neu" }],
  ] as [Resolution, Record<string, string>][]) {
    it(`Verschieben, gleichnamige Datei „${resolution}“ (SharePoint): Kinder einzeln verschoben, Unterordner zusammengeführt, leerer Quellordner weg – auch nach dem nächsten Abgleich`, async () => {
      const { h, root, ids } = await setup();
      const from = h.mock.allRequests().length;
      await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", resolution));
      await flushAll(h);
      expect(tree(h)).toEqual({
        "Quelle/": "",
        "Ziel/": "",
        "Ziel/fotos/": "",
        "Ziel/fotos/1.jpg": "eins",
        "Ziel/fotos/2.jpg": "zwei",
        "Ziel/fotos/unter/": "",
        "Ziel/fotos/unter/u.txt": "u",
        ...gleich,
      });
      // nie ein Ordner mit Inhalt gelöscht, kein Hochladen beim Verschieben
      expect(writes(h, from).filter((m) => m === "PUT" || m === "POST")).toEqual([]);
      expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
      const s = h.store.getState();
      expect(s.files.some((f) => f.id === ids.fotos && !f.trashedAt)).toBe(resolution === "skip");
      // nächster Abgleich: der Zustand zeigt dasselbe wie SharePoint
      await h.pull();
      expect(stateTree(h)).toEqual(Object.keys(tree(h)).sort());
    });
  }

  it("Reihenfolge: je Kind ein Verschieben, danach die leeren Quellordner, die tiefsten zuerst, online geprüft, if-match cTag", async () => {
    const { h, root, ids } = await setup({ cTag: true });
    const names = graphNames(h);
    const from = h.mock.allRequests().length;
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "keep-both"));
    await flushAll(h);
    const log = writeLog(h, from, names);
    expect(log.filter((w) => w.startsWith("PATCH")).sort()).toEqual(["PATCH 1.jpg", "PATCH gleich.txt", "PATCH u.txt"]);
    expect(log.filter((w) => w.startsWith("DELETE"))).toEqual(["DELETE Unter", "DELETE Fotos"]);
    expect(log.indexOf("DELETE Unter")).toBeGreaterThan(Math.max(...log.map((w, i) => (w.startsWith("PATCH") ? i : -1))));
    // vor jedem Löschen gefragt, ob er online leer ist
    const asked = h.mock.allRequests().slice(from).filter((r) => r.method === "GET" && /\$select=id,eTag,cTag,folder/.test(r.path));
    expect(asked).toHaveLength(2);
    const deletes = h.mock.allRequests().slice(from).filter((r) => r.method === "DELETE");
    expect(deletes).toHaveLength(2);
    for (const d of deletes) expect(d.headers["if-match"]).toMatch(/^"c:/);
  });

  it("SharePoint (Ordner ohne cTag): vor dem Löschen frisch gelesen (childCount und Kinderliste), gelöscht mit if-match eTag", async () => {
    const { h, root, ids } = await setup();
    const from = h.mock.allRequests().length;
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "keep-both"));
    await flushAll(h);
    const reqs = h.mock.allRequests().slice(from);
    expect(reqs.filter((r) => r.method === "GET" && /\$select=id,eTag,cTag,folder/.test(r.path))).toHaveLength(2);
    expect(reqs.filter((r) => r.method === "GET" && /\/children\?\$top=1/.test(r.path))).toHaveLength(2);
    const deletes = reqs.filter((r) => r.method === "DELETE");
    expect(deletes.map((r) => r.status)).toEqual([204, 204]);
    for (const d of deletes) expect(d.headers["if-match"]).toMatch(/^"\{/);
    expect(tree(h)["Quelle/Fotos/"]).toBeUndefined();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("GET liefert weder cTag noch eTag: nie ohne Bedingung löschen – Ordner bleibt", async () => {
    // Antwort der frischen Prüfung ohne Tags (wie ein Dienst, der eTag nicht mitschickt)
    const wrapFetch = (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const res = await f(input, init);
      if ((init?.method ?? "GET") !== "GET" || !decodeURIComponent(url).includes("$select=id,eTag,cTag,folder") || res.status !== 200) return res;
      const body = (await res.json()) as Record<string, unknown>;
      delete body.eTag;
      delete body.cTag;
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const { h, root, ids } = await setup({ wrapFetch });
    const from = h.mock.allRequests().length;
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "keep-both"));
    await flushAll(h);
    expect(h.mock.allRequests().slice(from).filter((r) => r.method === "DELETE")).toEqual([]);
    const t = tree(h);
    expect(t["Quelle/Fotos/"]).toBe("");
    expect(t["Quelle/Fotos/Unter/"]).toBe("");
    expect(t["Ziel/fotos/unter/u.txt"]).toBe("u");
    expect(h.store.getState().files.find((f) => f.id === ids.fotos)?.trashedAt).toBeUndefined();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("frisch gelesen nicht leer (Kollege legt vor dem Löschen etwas hinein): Ordner bleibt, der Zustand zeigt ihn mit Inhalt", async () => {
    let target: H | null = null;
    let armed = "";
    const wrapFetch = (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (armed && (init?.method ?? "GET") === "GET" && url.includes(`/items/${armed}/children`) && target) {
        putFile(driveOf(target), armed, "dazwischen.txt", b64("d"), "text/plain");
        armed = "";
      }
      return f(input, init);
    };
    const { h, root, ids } = await setup({ wrapFetch });
    target = h;
    armed = h.store.getState().files.find((f) => f.id === ids.fotos)!.graph!.id;
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "keep-both"));
    await flushAll(h);
    expect(h.mock.allRequests().filter((r) => r.method === "DELETE").map((r) => r.status)).toEqual([204]);
    expect(tree(h)["Quelle/Fotos/dazwischen.txt"]).toBe("d");
    await h.pull();
    expect(stateTree(h)).toContain("Quelle/Fotos/dazwischen.txt");
    expect(stateTree(h)).not.toContain("Quelle/Fotos/Unter/");
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("Kollege legt zwischen Prüfung und Löschen etwas hinein (cTag ändert sich): 412, Ordner bleibt samt Datei", async () => {
    let target: H | null = null;
    let armed = "";
    const wrapFetch = (f: typeof fetch): typeof fetch => async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (armed && (init?.method ?? "GET") === "DELETE" && url.includes(`/items/${armed}`) && target) {
        putFile(driveOf(target), armed, "dazwischen.txt", b64("d"), "text/plain");
        armed = "";
      }
      return f(input, init);
    };
    const { h, root, ids } = await setup({ cTag: true, wrapFetch });
    target = h;
    armed = h.store.getState().files.find((f) => f.id === ids.fotos)!.graph!.id;
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "keep-both"));
    await flushAll(h);
    expect(h.mock.allRequests().filter((r) => r.method === "DELETE").map((r) => r.status)).toEqual([204, 412]);
    expect(tree(h)["Quelle/Fotos/dazwischen.txt"]).toBe("d");
    expect(h.store.getState().files.find((f) => f.id === ids.fotos)?.trashedAt).toBeUndefined();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("im Zustand leer, online nicht leer (Kollege, noch nicht abgeglichen): nichts gelöscht, Ordner bleibt samt Datei", async () => {
    const { h, root, ids } = await setup();
    const fotos = h.store.getState().files.find((f) => f.id === ids.fotos)!;
    putFile(driveOf(h), fotos.graph!.id, "vom-kollegen.txt", b64("k"), "text/plain");
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "keep-both"));
    await flushAll(h);
    const t = tree(h);
    expect(t["Quelle/Fotos/vom-kollegen.txt"]).toBe("k");
    expect(t["Ziel/fotos/1.jpg"]).toBe("eins");
    // Unter war leer und ist weg, Fotos bleibt (auch im Zustand wieder sichtbar)
    expect(t["Quelle/Fotos/Unter/"]).toBeUndefined();
    expect(h.store.getState().files.find((f) => f.id === ids.fotos)?.trashedAt).toBeUndefined();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    // nächster Abgleich: der Ordner mit dem Inhalt des Kollegen
    await h.pull();
    expect(stateTree(h).filter((p) => p.startsWith("Quelle/"))).toEqual(["Quelle/", "Quelle/Fotos/", "Quelle/Fotos/vom-kollegen.txt"]);
  });

  it("Kopieren: Inhalt kommt dazu, die Quelle bleibt ganz", async () => {
    const { h, root, ids } = await setup();
    await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "copy", "keep-both"));
    await flushAll(h);
    expect(tree(h)).toEqual({
      "Quelle/": "",
      "Quelle/Fotos/": "",
      "Quelle/Fotos/1.jpg": "eins",
      "Quelle/Fotos/gleich.txt": "neu",
      "Quelle/Fotos/Unter/": "",
      "Quelle/Fotos/Unter/u.txt": "u",
      "Ziel/": "",
      "Ziel/fotos/": "",
      "Ziel/fotos/1.jpg": "eins",
      "Ziel/fotos/2.jpg": "zwei",
      "Ziel/fotos/gleich.txt": "alt",
      "Ziel/fotos/gleich (2).txt": "neu",
      "Ziel/fotos/unter/": "",
      "Ziel/fotos/unter/u.txt": "u",
    });
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });
});

it("Ersetzen: geänderte Zieldatei bleibt auch nach dem nachgereihten Löschen erhalten", async () => {
  const { h, root, ids } = await setup();
  const drive = driveOf(h);
  const ziel = h.store.getState().files.find((x) => x.parentId === ids.dfotos && x.name === "gleich.txt")!;
  const online = drive.items.get(ziel.graph!.id)!;
  putFile(drive, online.parentId!, online.name, b64("fremd"), "text/plain");
  const from = h.mock.allRequests().length;
  await h.change((d) => void transferNodes(d, [ids.fotos!], { rootId: root, parentId: ids.dst! }, "move", "replace"));
  await flushAll(h);
  expect(tree(h)["Ziel/fotos/gleich.txt"]).toBe("fremd");
  expect(tree(h)["Quelle/Fotos/gleich.txt"]).toBe("neu");
  // #419: Löschen nur mit der gesehenen Fassung (412), kein Zwischenname am Ziel
  const del = h.mock.allRequests().slice(from).filter((r) => r.method === "DELETE" && r.path.endsWith(`/items/${online.id}`));
  expect(del.map((r) => r.status)).toEqual([412]);
  expect(h.mock.allRequests().slice(from).filter((r) => r.method === "PATCH" && r.path.endsWith(`/items/${online.id}`))).toEqual([]);
  expect(stateTree(h)).toEqual(Object.keys(tree(h)).sort());
});

it.each(["ohne ETag", "Verschieben scheitert"])("Ersetzen %s: beide Dateien bleiben an ihrem Ort sichtbar", async (fall) => {
  const { h, root, ids } = await setup();
  const vorher = tree(h);
  const quelle = h.store.getState().files.find((x) => x.parentId === ids.fotos && x.name === "gleich.txt")!;
  const ziel = h.store.getState().files.find((x) => x.parentId === ids.dfotos && x.name === "gleich.txt")!;
  if (fall === "ohne ETag") h.store.applyExternal((d) => void delete d.files.find((x) => x.id === ziel.id)!.graph!.etag);
  else h.mock.inject({ method: "PATCH", path: new RegExp(`/items/${quelle.graph!.id}$`), status: 400 });
  await h.change((d) => void transferNodes(d, [quelle.id], { rootId: root, parentId: ids.dfotos! }, "move", "replace"));
  await flushAll(h);
  // #419: erst gelöscht (Papierkorb), dann verschoben. Scheitert das Verschieben, sagt der Hinweis, wo das Ziel ist
  if (fall === "Verschieben scheitert") delete vorher["Ziel/fotos/gleich.txt"];
  expect(tree(h)).toEqual(vorher);
  expect(stateTree(h)).toEqual(Object.keys(vorher).sort());
  const marke = h.store.getState().files.find((x) => x.id === quelle.id)!.graph?.conflict;
  expect(marke).toBeTruthy();
  const hinweise = getHinweise().filter((x) => x.refs?.includes(quelle.id)).map((x) => `${x.was} · ${x.warum}`);
  resetHinweise();
  resetAuftragHinweise();
  if (fall !== "Verschieben scheitert") return expect(hinweise).toEqual(["Datei nicht in SharePoint gespeichert · gleichzeitig anders geändert"]);
  expect(marke!.text).toBe("Nicht verschoben · „gleich.txt“ liegt im Papierkorb");
  // derselbe Text im Hinweis, nicht „gleichzeitig anders geändert“
  expect(hinweise).toEqual([marke!.text]);
});

it.each(["Antwort auf Verschieben weg", "Antwort auf Löschen weg", "alt", "offline geändert", "Erfolg"])("Ersetzen – %s", async (fall) => {
  const { h, root, ids } = await setup();
  const vorher = tree(h);
  const quelle = h.store.getState().files.find((x) => x.parentId === ids.fotos && x.name === "gleich.txt")!;
  const ziel = h.store.getState().files.find((x) => x.parentId === ids.dfotos && x.name === "gleich.txt")!;
  const dort = new RegExp(`/items/${ziel.graph!.id}$`);
  const von = new RegExp(`/items/${quelle.graph!.id}$`);
  const start = h.mock.allRequests().length;
  if (fall === "Antwort auf Verschieben weg") h.mock.inject({ method: "PATCH", path: von, status: 0, after: true });
  if (fall === "Antwort auf Löschen weg") h.mock.inject({ method: "DELETE", path: dort, status: 0, after: true });
  // ohne Netz bleibt der Auftrag vor dem ersten Schritt stehen
  if (fall === "alt" || fall === "offline geändert") h.mock.inject({ method: "DELETE", path: dort, status: 0 });
  await h.change((d) => void transferNodes(d, [quelle.id], { rootId: root, parentId: ids.dfotos! }, "move", "replace"));
  if (fall === "alt" || fall === "offline geändert") {
    const patch = h.sync.queue.ops.find((o) => o.kind === "file.patch")!;
    expect(patch.data?.ersatz?.etag).toBe(ziel.graph!.etag);
    expect(h.sync.queue.pendingRefs().has(ziel.id)).toBe(true);
    if (fall === "alt") {
      delete patch.data!.ersatz;
      h.sync.queue.enqueue([{ key: `file.delete:${ziel.id}`, ref: ziel.id, kind: "file.delete", data: { graphId: ziel.graph!.id, driveId: ziel.graph!.extra!.driveId } }]);
    } else {
      const remote = driveOf(h).items.get(ziel.graph!.id)!;
      putFile(driveOf(h), remote.parentId!, remote.name, b64("fremd"), "text/plain");
      vorher["Ziel/fotos/gleich.txt"] = "fremd";
      h.store.applyExternal((d) => { d.files.find((x) => x.id === ziel.id)!.graph!.etag = itemETag(remote); });
    }
  }
  await h.sync.queue.load();
  await flushAll(h);
  const reqs = h.mock.allRequests().slice(start).filter((r) => r.method !== "GET");
  const weg = reqs.filter((r) => r.method === "DELETE" && dort.test(r.path));
  if (fall === "alt" || fall === "offline geändert") {
    expect(weg.filter((r) => r.status === 204)).toEqual([]);
    expect(reqs.filter((r) => r.method === "PATCH" && von.test(r.path))).toEqual([]);
  } else {
    // #419: erst das Ziel mit der gesehenen Fassung in den Papierkorb, dann genau ein Verschieben
    expect(reqs[0]!.headers["if-match"]).toBe(ziel.graph!.etag);
    expect(reqs.filter((r) => r.method === "PATCH" && von.test(r.path))).toHaveLength(1);
    expect(reqs.findIndex((r) => von.test(r.path))).toBeGreaterThan(reqs.lastIndexOf(weg.at(-1)!));
    expect(weg.map((r) => r.status)).toEqual(fall === "Antwort auf Löschen weg" ? [0, 404] : [204]);
    for (const r of weg) expect(r.headers["if-match"]).toBe(ziel.graph!.etag);
    vorher["Ziel/fotos/gleich.txt"] = "neu";
    delete vorher["Quelle/Fotos/gleich.txt"];
  }
  expect(tree(h)).toEqual(vorher);
  expect(stateTree(h)).toEqual(Object.keys(vorher).sort());
  expect(h.sync.queue.size).toBe(0);
});

it("Ersetzen – Ziel unmittelbar vor dem Löschen bearbeitet, beide Dateien wieder am ursprünglichen Ort", async () => {
  const { h, root, ids } = await setup();
  const vorher = tree(h);
  const quelle = h.store.getState().files.find((x) => x.parentId === ids.fotos && x.name === "gleich.txt")!;
  const ziel = h.store.getState().files.find((x) => x.parentId === ids.dfotos && x.name === "gleich.txt")!;
  const path = new RegExp(`/items/${ziel.graph!.id}$`);
  h.mock.inject({ method: "DELETE", path, status: 500, when: () => {
    const remote = driveOf(h).items.get(ziel.graph!.id)!;
    putFile(driveOf(h), remote.parentId!, remote.name, b64("fremd"), "text/plain");
    return false;
  } });
  await h.change((d) => void transferNodes(d, [quelle.id], { rootId: root, parentId: ids.dfotos! }, "move", "replace"));
  await flushAll(h);
  vorher["Ziel/fotos/gleich.txt"] = "fremd";
  expect(tree(h)).toEqual(vorher);
  expect(stateTree(h)).toEqual(Object.keys(vorher).sort());
  expect(h.mock.allRequests().filter((r) => r.method === "DELETE" && path.test(r.path)).map((r) => r.status)).toEqual([412]);
});
