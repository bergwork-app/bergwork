// Vertragstest „Neuen Ordner gleich umbenennen“ (#370, Rückmeldung 21.12.2026: nach dem Anlegen und Umbenennen eines
// Ordners steht zusätzlich noch ein Ordner ‚Neuer Ordner‘ da). Seit #346 entsteht ein neuer Ordner zuerst in Microsoft 365 (POST mit
// `fail`, 409 übernimmt). Auf einem Gerät, dessen OneDrive-Client die Ablage führt („liest lokal“), ging das Umbenennen
// danach nur an die Platte – dort gab es den Ordner noch nicht –, online blieb „Neuer Ordner“, und OneDrive brachte ihn
// herunter. Ziel: genau ein Ordner mit dem neuen Namen in Microsoft 365, gleich wann umbenannt wird (vor dem POST, während
// er läuft, danach, zweimal, offline). Beide Lesewege: lokal (`onlineAbgelegt`, wie platform/filesync.ts
// `onlineAblegen`) und online (`onlineRoots`). Geprüft gegen den Mock-Graph, Namen erfunden.

import { afterAll, describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { instantiate } from "../domain/templates";
import { createFolder, projectRootId, renameNode } from "../domain/files";
import { dumpRequests, harness, type Harness } from "./testing";
import type { MockDrive } from "./mock/store";

afterAll(() => dumpRequests());

const P = "p-umbenennen";
const NAME = "Kanalbau Talweg";
const NEU = "Neuer Ordner";
const ZIEL = "Messung Nord";
const create = (d: State) => void instantiate(d, { id: P, templateId: "tpl-verm", name: NAME, number: "26-370", ownerId: d.me, memberIds: [], variables: {}, roleContacts: {} });
const ROOT = projectRootId(P);

type Weg = "liest lokal" | "liest online";
/** liest lokal: der OneDrive-Client führt die Ablage (#346, `plattenAnlage` leer); liest online: `onlineRoots` */
const optionen = (weg: Weg) => (weg === "liest lokal" ? { localSync: () => new Set<ID>() } : { onlineRoots: (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.storage && r.storage.kind !== "network").map((r) => r.id)) });

/** wie aus der Oberfläche: „Neuer Ordner“; liest lokal markiert ihn filesync (`onlineAblegen`) für Microsoft 365 */
function neuerOrdner(h: Harness, weg: Weg): ID {
  let id = "";
  h.store.mutate("Neuer Ordner", (d) => void (id = createFolder(d, ROOT, null).id));
  if (weg === "liest lokal") h.store.mutate("", (d) => void Object.assign(d.files.find((f) => f.id === id)!, { cloudFirst: true, onlineAbgelegt: true }), { undoable: false });
  return id;
}
const umbenennen = (h: Harness, id: ID, name: string) => h.store.mutate("Umbenennen", (d) => void expect(renameNode(d, id, name)).toBeNull());

const resume = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
};

function projectFolder(h: Harness): { d: MockDrive; id: string } {
  const p = h.store.getState().projects.find((x) => x.id === P)!;
  return { d: h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!, id: p.graph!.extra!.folderId! };
}
/** Ordner direkt im Projektordner, die keine Vorlagenordner sind */
function eigene(h: Harness, vorlage: Set<string>): string[] {
  const { d, id } = projectFolder(h);
  return [...d.items.values()].filter((i) => i.parentId === id && i.folder && !i.name.startsWith(".") && !vorlage.has(i.name)).map((i) => i.name).sort();
}
const folderPosts = (h: Harness) => h.mock.requests.filter((r) => r.method === "POST" && /\/children$/.test(r.path.split("?")[0]!) && (r.body as { folder?: unknown })?.folder);

/** Projekt samt Vorlagenordnern steht in Microsoft 365; danach das Netz über `net` steuerbar */
async function bereit(weg: Weg, net: { off?: boolean; hold?: Promise<void> | null; held?: () => void; lost?: number } = {}) {
  const wrap = (f: typeof fetch) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      if (net.off) throw new TypeError("Failed to fetch");
      const method = (init?.method ?? "GET").toUpperCase();
      const body = String(init?.body ?? "");
      const mine = method === "POST" && body.includes(`"${NEU}"`);
      if (mine && net.hold) {
        net.held?.();
        await net.hold;
      }
      const res = await f(input, init);
      // angelegt, aber die Antwort kam nicht an (Leitung bricht ab)
      if (mine && (net.lost ?? 0) > 0) {
        net.lost! -= 1;
        throw new TypeError("Failed to fetch");
      }
      return res;
    }) as typeof fetch;
  const h = await harness({ ...optionen(weg), wrapFetch: wrap });
  await h.change(create);
  await resume(h);
  expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  const { d, id } = projectFolder(h);
  const vorlage = new Set([...d.items.values()].filter((i) => i.parentId === id && i.folder).map((i) => i.name));
  h.mock.clearRequests();
  return { h, vorlage };
}

/** genau ein Ordner mit dem neuen Namen online, Knoten trägt seine Graph-ID, kein „Neuer Ordner“ */
function einOrdner(h: Harness, vorlage: Set<string>, id: ID, name = ZIEL) {
  expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  expect(eigene(h, vorlage)).toEqual([name]);
  const node = h.store.getState().files.find((f) => f.id === id)!;
  expect(node.name).toBe(name);
  const { d } = projectFolder(h);
  expect(d.items.get(node.graph!.id)?.name).toBe(name);
  expect(h.store.getState().files.filter((f) => f.rootId === ROOT && !f.parentId && f.kind === "folder" && !f.trashedAt && !vorlage.has(f.name)).map((f) => f.name)).toEqual([name]);
}

for (const weg of ["liest lokal", "liest online"] as const) {
  describe(`Neuer Ordner, gleich umbenannt (#370) – Ablage ${weg}`, () => {
    it("sofort umbenannt (vor dem Anlegen): ein POST mit dem neuen Namen, kein „Neuer Ordner“", async () => {
      const { h, vorlage } = await bereit(weg);
      const id = neuerOrdner(h, weg);
      umbenennen(h, id, ZIEL);
      await h.sync.flush();
      await resume(h);
      einOrdner(h, vorlage, id);
      expect(folderPosts(h)).toHaveLength(1);
    });

    it("umbenannt, nachdem Microsoft 365 angelegt hat: online umbenannt, nicht neu angelegt", async () => {
      const { h, vorlage } = await bereit(weg);
      const id = neuerOrdner(h, weg);
      await h.sync.flush();
      await resume(h);
      expect(eigene(h, vorlage)).toEqual([NEU]);
      umbenennen(h, id, ZIEL);
      await h.sync.flush();
      await resume(h);
      einOrdner(h, vorlage, id);
      expect(folderPosts(h)).toHaveLength(1);
    });

    it("umbenannt, während das Anlegen läuft (Antwort nach 2 s): danach umbenannt, nie zweimal angelegt", async () => {
      const net: { hold?: Promise<void> | null; held?: () => void } = {};
      const { h, vorlage } = await bereit(weg, net);
      let release!: () => void;
      net.hold = new Promise<void>((r) => (release = r));
      const held = new Promise<void>((r) => (net.held = r));
      const id = neuerOrdner(h, weg);
      const run = h.sync.flush();
      await held;
      umbenennen(h, id, ZIEL);
      setTimeout(release, 2000);
      await h.sync.flush();
      await run;
      net.hold = null;
      await resume(h);
      await h.sync.flush();
      await resume(h);
      einOrdner(h, vorlage, id);
      expect(folderPosts(h)).toHaveLength(1);
    }, 20_000);

    it("zweimal schnell hintereinander umbenannt (Anlegen läuft bzw. ist durch): letzter Name, ein Ordner", async () => {
      const net: { hold?: Promise<void> | null; held?: () => void } = {};
      const { h, vorlage } = await bereit(weg, net);
      let release!: () => void;
      net.hold = new Promise<void>((r) => (release = r));
      const held = new Promise<void>((r) => (net.held = r));
      const id = neuerOrdner(h, weg);
      const run = h.sync.flush();
      await held;
      umbenennen(h, id, "Messung");
      umbenennen(h, id, ZIEL);
      release();
      await run;
      net.hold = null;
      await h.sync.flush();
      await resume(h);
      einOrdner(h, vorlage, id);
      // danach noch zweimal: ein Ordner, letzter Name
      umbenennen(h, id, "Messung Süd");
      umbenennen(h, id, "Messung West");
      await h.sync.flush();
      await resume(h);
      einOrdner(h, vorlage, id, "Messung West");
      expect(folderPosts(h)).toHaveLength(1);
    });

    it("offline angelegt und umbenannt, dann online: ein Ordner mit dem neuen Namen", async () => {
      const net = { off: false };
      const { h, vorlage } = await bereit(weg, net);
      net.off = true;
      const id = neuerOrdner(h, weg);
      await h.sync.flush();
      umbenennen(h, id, ZIEL);
      await h.sync.flush();
      net.off = false;
      await resume(h);
      einOrdner(h, vorlage, id);
    });

    it("Anlegen kam an, die Antwort nicht, dann umbenannt: der angelegte wird übernommen und umbenannt, kein zweiter", async () => {
      const net = { lost: 0 };
      const { h, vorlage } = await bereit(weg, net);
      net.lost = 1;
      const id = neuerOrdner(h, weg);
      await h.sync.flush();
      expect(net.lost).toBe(0);
      expect(eigene(h, vorlage)).toEqual([NEU]);
      umbenennen(h, id, ZIEL);
      await h.sync.flush();
      await resume(h);
      einOrdner(h, vorlage, id);
    });
  });
}

describe("Geisterordner von 0.1.92 und älter aufräumen (#370)", () => {
  it("erster Start nach dem Update: der Geist (neuer Name, Graph-ID von „Neuer Ordner“) verschwindet, der echte bleibt, online nichts geändert", async () => {
    const { h, vorlage } = await bereit("liest lokal");
    const id = neuerOrdner(h, "liest lokal");
    await h.sync.flush();
    await resume(h);
    expect(eigene(h, vorlage)).toEqual([NEU]);
    // wie bis 0.1.92: das Umbenennen ging nur an die Platte (kein Auftrag), OneDrive brachte „Neuer Ordner“, das
    // Einlesen legte dafür einen eigenen Knoten an; leerer Geist und ein Geist mit Inhalt (bleibt)
    let echt = "";
    let voll = "";
    h.store.applyExternal((d) => {
      renameNode(d, id, ZIEL);
      echt = createFolder(d, ROOT, null, NEU).id;
    });
    const gid = h.store.getState().files.find((f) => f.id === id)!.graph!.id;
    // zweiter Geist mit Inhalt: bleibt stehen (nichts verschwindet mit Dateien)
    const { d } = projectFolder(h);
    const anderer = [...d.items.values()].find((i) => vorlage.has(i.name) && i.parentId === projectFolder(h).id)!;
    h.store.applyExternal((x) => {
      const g = createFolder(x, ROOT, null, "Pläne alt");
      Object.assign(g, { cloudFirst: true, onlineAbgelegt: true, graph: { id: anderer.id, extra: { driveId: d.id } } });
      createFolder(x, ROOT, g.id, "Unterordner");
      voll = g.id;
    });
    const saved = structuredClone(h.store.getState());
    h.mock.clearRequests();
    const neu = await harness({ mock: h.mock, initial: saved, localSync: () => new Set<ID>() });
    await neu.sync.flush();
    await resume(neu);
    const s = neu.store.getState();
    expect(s.files.some((f) => f.id === id)).toBe(false);
    expect(s.files.find((f) => f.id === echt)?.name).toBe(NEU);
    expect(s.files.find((f) => f.id === voll)?.name).toBe("Pläne alt");
    // online nichts umbenannt oder gelöscht
    expect(h.mock.requests.filter((r) => r.method !== "GET" && /\/items\//.test(r.path) && (r.path.includes(gid) || r.path.includes(anderer.id)))).toEqual([]);
    expect(d.items.get(gid)?.name).toBe(NEU);
    expect(neu.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("Geist, dessen echter Ordner OneDrive noch nicht gebracht hat: heißt wieder wie online, ein Eintrag", async () => {
    const { h, vorlage } = await bereit("liest lokal");
    const id = neuerOrdner(h, "liest lokal");
    await h.sync.flush();
    await resume(h);
    h.store.applyExternal((d) => void renameNode(d, id, ZIEL));
    const neu = await harness({ mock: h.mock, initial: structuredClone(h.store.getState()), localSync: () => new Set<ID>() });
    await neu.sync.flush();
    await resume(neu);
    const s = neu.store.getState();
    expect(s.files.find((f) => f.id === id)?.name).toBe(NEU);
    expect(s.files.filter((f) => f.rootId === ROOT && !f.parentId && f.kind === "folder" && !f.trashedAt && !vorlage.has(f.name)).map((f) => f.name)).toEqual([NEU]);
  });
});

for (const weg of ["liest lokal", "liest online"] as const) {
  describe(`Name und Ziel unabhängig (#417) – Ablage ${weg}`, () => {
    async function zweiOrdner() {
      const { h } = await bereit(weg);
      const ziel = neuerOrdner(h, weg);
      umbenennen(h, ziel, ZIEL);
      await h.sync.flush();
      const id = neuerOrdner(h, weg);
      await h.sync.flush();
      await resume(h);
      const online = (ref: string) => projectFolder(h).d.items.get(h.store.getState().files.find((f) => f.id === ref)!.graph!.id)!;
      const ordner = online(id);
      const zielId = online(ziel).id;
      h.mock.clearRequests();
      const patches = () => h.mock.allRequests().filter((r) => r.method === "PATCH" && r.path.endsWith(`/items/${ordner.id}`)).map((r) => r.body);
      return { h, id, ordner, ziel, zielId, patches };
    }

    it("umbenennen lässt den anderen Ort stehen", async () => {
      const { h, id, ordner, zielId, patches } = await zweiOrdner();
      ordner.parentId = zielId;
      ordner.version++;
      umbenennen(h, id, "Nord");
      await h.sync.flush();
      expect(ordner).toMatchObject({ name: "Nord", parentId: zielId });
      expect(patches()).toEqual([{ name: "Nord" }]);
    });

    it("verschieben lässt den anderen Namen stehen", async () => {
      const { h, id, ordner, ziel, zielId, patches } = await zweiOrdner();
      ordner.name = "Süd";
      ordner.version++;
      await h.change((d) => void (d.files.find((f) => f.id === id)!.parentId = ziel));
      expect(ordner).toMatchObject({ name: "Süd", parentId: zielId });
      expect(patches()).toEqual([{ parentReference: { id: zielId } }]);
    });

    it("umbenennen und verschieben in einem Schritt, zurück in die Wurzel nur den Ort", async () => {
      const { h, id, ziel, zielId, patches } = await zweiOrdner();
      await h.change((d) => void Object.assign(d.files.find((f) => f.id === id)!, { name: "Nord", parentId: ziel }));
      await h.change((d) => void (d.files.find((f) => f.id === id)!.parentId = null));
      expect(patches()).toEqual([{ name: "Nord", parentReference: { id: zielId } }, { parentReference: { id: projectFolder(h).id } }]);
    });

    it.each(["beide Felder", "ohne fields"])("gespeicherter Auftrag aus älterer Fassung (%s)", async (art) => {
      const { h, id, ordner, zielId, patches } = await zweiOrdner();
      ordner.parentId = zielId;
      ordner.version++;
      h.mock.inject({ method: "PATCH", path: new RegExp(`/items/${ordner.id}$`), status: 0 });
      umbenennen(h, id, "Nord");
      await h.sync.flush();
      const op = h.sync.queue.ops.find((o) => o.kind === "file.patch" && o.ref === id)!;
      expect(op.fields).toEqual({ name: "Nord" });
      op.base = { ...op.base, parentId: null };
      if (art === "ohne fields") delete op.fields;
      else op.fields = { ...op.fields, parentId: null };
      op.nextAt = 0;
      // `patches()` zählt seit dem Start: der abgebrochene erste Versuch steht schon darin
      const bisher = patches().length;
      await h.sync.flush();
      expect(patches().slice(bisher)).toEqual([{ name: "Nord" }]);
    });
  });
}

it.each(["liest lokal", "liest online"] as const)("schützt eine fremde Umbenennung (%s, #434)", async (weg) => {
  const { h } = await bereit(weg);
  const id = neuerOrdner(h, weg);
  await h.sync.flush();
  await resume(h);
  const lokal = () => h.store.getState().files.find((f) => f.id === id)!;
  const { d } = projectFolder(h);
  const ordner = d.items.get(lokal().graph!.id)!;
  ordner.name = "Messung West";
  ordner.version++;
  umbenennen(h, id, ZIEL);
  await h.sync.flush();
  await resume(h);
  expect(ordner.name).toBe("Messung West");
  expect(lokal().graph?.conflict).toBeTruthy();
  expect(h.sync.queue.size).toBe(0);
});
