// Vertragstest „Ordner eines neuen Projekts“ (Rückmeldung 26.11.2026: Projekt aus Vorlage angelegt, die Ordner standen nur in
// berg:work – weder in SharePoint noch lokal). Immer nur eine Seite legt an:
//  - Seit #346 neue Ordner online zuerst: Gerät ohne Sync (Handy, Web) und Gerät, dessen OneDrive-Client die Ablage
//    nachweislich führt (graph/boot.ts `localSync` = platform/filesync.ts `plattenAnlage`, leer): Projekt- und
//    Vorlagenordner per Graph, je einmal, `fail` + 409 übernimmt; OneDrive bringt sie herunter
//    (platform/vorlage-ordner.test.ts). Offline: Warteschlange, danach genau ein Ordner.
//  - Sync-Eintrag nicht feststellbar (`localSync` enthält die Ablage): die Platte legt an, Microsoft 365 übernimmt den
//    hochgeladenen Ordner – kein POST. `cloudFolders` (lokal nicht sicher, #334) legt per Graph an.
//  - Bestehende Projekte ohne Vorlagenordner: einmal nachholen – nur per Graph (#346), nur wenn keiner da ist; zwei
//    Geräte zugleich: ein Ordner.
//  - Zwei Kollegen legen in denselben neuen Ablage-Ordner ab (#334-Weg `onlineAbgelegt`): ein Ordner.
// Geprüft gegen den Mock-Graph; „OneDrive“ lädt hoch, indem der Test die Ordner im Mock anlegt.

import { afterAll, describe, expect, it } from "vitest";
import type { ID, State } from "../domain/types";
import { instantiate } from "../domain/templates";
import { createFile, createFolder, projectRootId } from "../domain/files";
import { dumpRequests, harness, type Harness } from "./testing";
import { drivePath, putFile, b64, type MockDrive } from "./mock/store";

afterAll(() => dumpRequests());

const P = "p-vorlage";
const NAME = "Bauplatz Am Hang";
const create = (d: State) => void instantiate(d, { id: P, templateId: "tpl-verm", name: NAME, number: "26-031", ownerId: d.me, memberIds: [], variables: { gemarkung: "Talheim", flurstueck: "12/3" }, roleContacts: {} });
/** Gerät, dessen OneDrive-Client alle Projektablagen synchronisiert (platform/filesync.ts `syncedHere`) */
const synced = (s: State) => new Set<ID>(s.fileRoots.filter((r) => r.kind === "project" && r.storage && r.storage.kind !== "network").map((r) => r.id));

const flush = async (h: Harness) => {
  for (let i = 0; i < 8 && h.sync.queue.size; i += 1) await h.sync.flush();
};

/** Ordnerbaum unter einem Element in SharePoint („a“, „a/b“ …), ohne `.bergwork` */
function cloudTree(d: MockDrive, parentId: string, prefix = ""): string[] {
  return [...d.items.values()]
    .filter((i) => i.parentId === parentId && i.folder && !i.name.startsWith("."))
    .flatMap((i) => [`${prefix}${i.name}`, ...cloudTree(d, i.id, `${prefix}${i.name}/`)])
    .sort();
}

/** Ordnerbaum der Projektablage im Zustand */
function stateTree(s: State, rootId: string): string[] {
  const live = s.files.filter((f) => f.rootId === rootId && f.kind === "folder" && !f.trashedAt);
  const path = (id: string | null): string => {
    const f = live.find((x) => x.id === id)!;
    return f.parentId ? `${path(f.parentId)}/${f.name}` : f.name;
  };
  return live.map((f) => path(f.id)).sort();
}

/** Je Ordner zwei gleichnamige Geschwister? (Doppelordner) */
function doubles(d: MockDrive): string[] {
  const seen = new Map<string, number>();
  for (const i of d.items.values()) if (i.folder) seen.set(`${i.parentId}/${i.name.toLowerCase()}`, (seen.get(`${i.parentId}/${i.name.toLowerCase()}`) ?? 0) + 1);
  return [...seen].filter(([, n]) => n > 1).map(([k]) => k);
}

function projectFolder(h: Harness) {
  const p = h.store.getState().projects.find((x) => x.id === P)!;
  const d = h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!;
  return { d, id: p.graph!.extra!.folderId!, item: d.items.get(p.graph!.extra!.folderId!)! };
}

/** Hauptablage im Mock (Bibliothek + Ordner) */
function mainFolder(h: Harness) {
  const loc = h.store.getState().setup!.projectsStorage;
  const d = [...h.mock.tenant.drives.values()].find((x) => x.webUrl === loc.url)!;
  return { d, base: drivePath(d, d.rootId, loc.path, true)! };
}

/** Der OneDrive-Client lädt den lokal angelegten Projektordner samt Unterordnern hoch */
function oneDriveUploads(h: Harness) {
  const { d, base } = mainFolder(h);
  const folder = drivePath(d, base.id, NAME, true)!;
  for (const rel of stateTree(h.store.getState(), projectRootId(P))) drivePath(d, folder.id, rel, true);
  return folder;
}

const folderPosts = (h: Harness) => h.mock.requests.filter((r) => r.method === "POST" && /^\/drives\/[^/]+\/items\/[^/]+\/children$/.test(r.path.split("?")[0]!) && (r.body as { folder?: unknown })?.folder);

async function newProject(options: Parameters<typeof harness>[0] = {}) {
  const h = await harness(options);
  h.mock.clearRequests();
  await h.change(create);
  await flush(h);
  return h;
}

describe("Ordner eines neuen Projekts – Gerät ohne Sync (Handy, Web, Ablage nicht synchronisiert)", () => {
  it("Projektordner und alle Vorlagenordner per Graph, je einmal, in einer Änderung angelegt", async () => {
    const h = await newProject();
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const s = h.store.getState();
    const expected = stateTree(s, projectRootId(P));
    expect(expected.length).toBeGreaterThan(10);
    expect(expected).toContain("03_Messung/Messprotokolle");
    const { d, id, item } = projectFolder(h);
    expect(item.name).toBe(NAME);
    expect(cloudTree(d, id)).toEqual(expected);
    expect(doubles(d)).toEqual([]);
    expect(folderPosts(h)).toHaveLength(expected.length + 1);
    const nodes = s.files.filter((f) => f.rootId === projectRootId(P) && f.kind === "folder");
    expect(nodes.every((f) => f.graph?.id && d.items.get(f.graph.id)?.name === f.name)).toBe(true);
    h.mock.clearRequests();
    await h.pull();
    await flush(h);
    expect(folderPosts(h)).toEqual([]);
    expect(cloudTree(d, id)).toEqual(expected);
  });

  it("Ablage online geführt: gleiches Ergebnis, kein Ordner doppelt angefragt", async () => {
    const online = (st: State) => new Set(st.fileRoots.filter((r) => r.storage && r.storage.kind !== "network").map((r) => r.id));
    const h = await newProject({ onlineRoots: online });
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const expected = stateTree(h.store.getState(), projectRootId(P));
    const { d, id } = projectFolder(h);
    expect(cloudTree(d, id)).toEqual(expected);
    expect(doubles(d)).toEqual([]);
    expect(folderPosts(h)).toHaveLength(expected.length + 1);
    await h.pull();
    expect(stateTree(h.store.getState(), projectRootId(P))).toEqual(expected);
  });

  it("Ordner gibt es in SharePoint schon (Kollege, früherer Versuch): übernommen statt doppelt, Inhalt bleibt", async () => {
    const h = await harness();
    const { d: drive, base } = mainFolder(h);
    const folder = drivePath(drive, base.id, NAME, true)!;
    const messung = drivePath(drive, folder.id, "03_Messung", true)!;
    const old = putFile(drive, messung.id, "alt.txt", b64("Bestand"), "text/plain");
    h.mock.clearRequests();
    await h.change(create);
    await flush(h);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const { d, id } = projectFolder(h);
    expect(id).toBe(folder.id);
    expect([...d.items.values()].filter((i) => i.parentId === base.id && i.name === NAME)).toHaveLength(1);
    expect(cloudTree(d, id)).toEqual(stateTree(h.store.getState(), projectRootId(P)));
    expect(doubles(d)).toEqual([]);
    expect(d.items.get(old.id)?.parentId).toBe(messung.id);
    expect(h.store.getState().files.find((f) => f.rootId === projectRootId(P) && f.name === "03_Messung")?.graph?.id).toBe(messung.id);
  });
});

describe("Ordner eines neuen Projekts – Sync-Eintrag nicht feststellbar (die Platte legt an)", () => {
  it("die Platte legt an, OneDrive lädt hoch, Microsoft 365 übernimmt denselben Ordner – keine zweite Anlage", async () => {
    let clock = Date.now();
    const h = await newProject({ localSync: synced, now: () => clock });
    // noch nicht hochgeladen: nichts per Graph angelegt, Projektordner und projekt.json warten sichtbar
    expect(folderPosts(h)).toEqual([]);
    const waiting = h.sync.queue.ops.find((o) => o.kind === "project.folder");
    expect(waiting?.error).toBe("Wartet, bis OneDrive den Projektordner hochlädt");
    expect(h.sync.queue.ops.some((o) => o.kind === "file.create")).toBe(false);
    expect(h.store.getState().projects.find((p) => p.id === P)?.graph?.extra?.folderId).toBeUndefined();

    const uploaded = oneDriveUploads(h);
    clock += 2 * 60_000;
    await flush(h);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const { d, id } = projectFolder(h);
    expect(id).toBe(uploaded.id);
    expect(folderPosts(h)).toEqual([]);
    expect(doubles(d)).toEqual([]);
    expect(cloudTree(d, id)).toEqual(stateTree(h.store.getState(), projectRootId(P)));
    // was Graph im Projektordner braucht, landet im hochgeladenen Ordner
    const docs = h.mock.requests.filter((r) => r.method === "PUT" && /projekt\.json/.test(r.path));
    expect(docs.length).toBeGreaterThan(0);
    expect(docs.every((r) => r.path.includes(uploaded.id) || r.path.includes(encodeURIComponent(NAME)) || r.path.includes(NAME))).toBe(true);
    // nächster Abgleich: kein zweites (Ordner-)Projekt aus dem hochgeladenen Ordner
    await h.pull();
    expect(h.store.getState().projects.filter((p) => p.name === NAME)).toHaveLength(1);
  });

  it("der Abgleich sieht den hochgeladenen Ordner zuerst: zugeordnet statt als zweites Projekt aufgenommen", async () => {
    const h = await newProject({ localSync: synced });
    const uploaded = oneDriveUploads(h);
    await h.pull();
    const s = h.store.getState();
    expect(s.projects.filter((p) => p.name === NAME)).toHaveLength(1);
    expect(s.projects.find((p) => p.id === P)?.graph?.extra?.folderId).toBe(uploaded.id);
    await flush(h);
    expect(folderPosts(h)).toEqual([]);
  });

  it("OneDrive lädt nicht hoch (offline, pausiert): keine Anlage per Graph – erst `cloudFolders` (lokal nicht sicher, #334)", async () => {
    let clock = Date.now();
    const h = await newProject({ localSync: synced, now: () => clock });
    // Projekt seit 30 min angelegt, OneDrive hat nichts gebracht
    h.store.applyExternal((d) => void (d.projects.find((p) => p.id === P)!.createdAt = new Date(Date.now() - 30 * 60_000).toISOString()));
    for (let i = 0; i < 3; i += 1) {
      clock += 5 * 60_000;
      await flush(h);
    }
    expect(folderPosts(h)).toEqual([]);
    expect(h.sync.queue.ops.find((o) => o.kind === "project.folder")?.error).toBe("Wartet, bis OneDrive den Projektordner hochlädt");
    const { d, base } = mainFolder(h);
    expect([...d.items.values()].filter((i) => i.parentId === base.id && i.name === NAME)).toEqual([]);

    // Schreibschutz (#334, platform/filesync.ts `requestCloudFolder`): jetzt per Graph, Übernahme bei 409
    await h.change((x) => void (x.graph = { pending: x.graph?.pending ?? 0, ...x.graph, cloudFolders: [P] }));
    clock += 5 * 60_000;
    await flush(h);
    const posts = folderPosts(h).filter((r) => (r.body as { name?: string }).name === NAME);
    expect(posts).toHaveLength(1);
    const p = h.store.getState().projects.find((x) => x.id === P)!;
    expect(p.graph?.extra?.folderId).toBeTruthy();
    expect(h.store.getState().graph?.cloudFolders ?? []).not.toContain(P);
    // OneDrive lädt später doch hoch: derselbe Ordner, kein zweiter
    oneDriveUploads(h);
    expect([...d.items.values()].filter((i) => i.parentId === base.id && i.name === NAME)).toHaveLength(1);
  });
});

describe("Vorlagenordner nachholen (bis 0.1.35 angelegte Projekte)", () => {
  /** Projekt mit Ordner in SharePoint, aber ohne Vorlagenordner (Stand wie im Büro); `keep` bleibt in SharePoint */
  async function legacy(keep: string[] = []) {
    const a = await newProject();
    const { d, id } = projectFolder(a);
    const expected = cloudTree(d, id);
    for (const i of [...d.items.values()]) if (i.parentId === id && i.folder && !i.name.startsWith(".") && !keep.includes(i.name)) removeTree(d, i.id);
    const saved = structuredClone(a.store.getState());
    saved.files = saved.files.filter((f) => f.rootId !== projectRootId(P));
    return { a, d, id, expected, saved };
  }

  it("Gerät ohne Sync: beim nächsten Start per Graph nachgeholt, danach nie wieder geprüft", async () => {
    const { a, d, id, expected, saved } = await legacy();
    expect(cloudTree(d, id)).toEqual([]);
    const b = await harness({ mock: a.mock, initial: saved });
    await flush(b);
    expect(cloudTree(d, id)).toEqual(expected);
    expect(doubles(d)).toEqual([]);
    expect(b.store.getState().graph?.templateFolders).toContain(P);
    const c = await harness({ mock: a.mock, initial: structuredClone(b.store.getState()) });
    c.mock.clearRequests();
    await flush(c);
    expect(c.mock.requests.filter((r) => r.path.includes(`/items/${id}/children`))).toEqual([]);
  });

  it("Gerät mit Sync: per Graph nachgeholt, nichts lokal vorab (#346; bis 0.1.78 legte die Platte an)", async () => {
    const { a, d, id, expected, saved } = await legacy();
    const b = await harness({ mock: a.mock, initial: saved, localSync: synced });
    b.mock.clearRequests();
    await flush(b);
    expect(cloudTree(d, id)).toEqual(expected);
    expect(doubles(d)).toEqual([]);
    const s = b.store.getState();
    // nichts im Zustand, das die Platte anlegen müsste: OneDrive bringt die Ordner
    expect(stateTree(s, projectRootId(P))).toEqual([]);
    expect(s.graph?.templateFolders).toContain(P);
  });

  it("zwei Geräte holen gleichzeitig nach: ein Ordner je Vorlagenordner, kein Duplikat, 409 übernommen (#346)", async () => {
    const { a, d, id, expected, saved } = await legacy();
    // beide sehen online keinen Vorlagenordner, dann legt B an, danach C – C bekommt 409 und übernimmt
    let cListed!: () => void;
    const listedC = new Promise<void>((r) => (cListed = r));
    let bDone!: () => void;
    const doneB = new Promise<void>((r) => (bDone = r));
    const conflicts: string[] = [];
    const gate = (who: "b" | "c") => (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = String(input instanceof Request ? input.url : input);
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        if (method === "POST" && url.includes(`/items/${id}/children`)) await (who === "b" ? listedC : doneB);
        const res = await f(input, init);
        if (who === "c" && method === "GET" && url.includes(`/items/${id}/children`)) cListed();
        if (who === "c" && res.status === 409) conflicts.push(url);
        return res;
      }) as typeof fetch;
    a.mock.clearRequests();
    // beide starten zugleich (Nachholen läuft beim Start)
    const startB = harness({ mock: a.mock, initial: structuredClone(saved), localSync: synced, wrapFetch: gate("b") }).then(async (h) => (await flush(h), h));
    const startC = harness({ mock: a.mock, initial: structuredClone(saved), localSync: synced, wrapFetch: gate("c") });
    const b = await startB;
    bDone();
    const c = await startC;
    await flush(c);
    expect(cloudTree(d, id)).toEqual(expected);
    expect(doubles(d)).toEqual([]);
    expect(conflicts.length).toBeGreaterThan(0);
    for (const h of [b, c]) expect(h.store.getState().graph?.templateFolders).toContain(P);
    expect(folderPosts(a).filter((r) => r.status === 201 || r.status === 200)).toHaveLength(expected.length);
  });

  it("Gerät mit Sync, lokal steht schon ein Vorlagenordner: nichts angelegt", async () => {
    const { a, saved } = await legacy();
    saved.files.push({ id: "f-lokal", rootId: projectRootId(P), parentId: null, name: "01_Eingang", kind: "folder", createdAt: saved.projects[0]!.createdAt, modifiedAt: saved.projects[0]!.createdAt, modifiedBy: saved.me });
    const b = await harness({ mock: a.mock, initial: saved, localSync: synced });
    await flush(b);
    expect(stateTree(b.store.getState(), projectRootId(P))).toEqual(["01_Eingang"]);
    expect(b.store.getState().graph?.templateFolders).toContain(P);
  });

  it("ein Teil der Vorlagenordner steht in SharePoint: nichts angelegt (umbenannt/gelöscht bleibt so), nichts gelöscht", async () => {
    const { a, d, id, saved } = await legacy(["01_Eingang"]);
    const b = await harness({ mock: a.mock, initial: saved });
    b.mock.clearRequests();
    await flush(b);
    expect(cloudTree(d, id)).toEqual(["01_Eingang"]);
    expect(folderPosts(b).filter((r) => r.path.includes(`/items/${id}/`))).toEqual([]);
    expect(b.store.getState().graph?.templateFolders).toContain(P);
  });

  it("vorhandener Ordner, mit Vorlage ohne deren Ordner zum Projekt gemacht: bleibt wie er ist", async () => {
    const { a, d, id, saved } = await legacy();
    d.items.get(id)!.createdDateTime = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const b = await harness({ mock: a.mock, initial: saved });
    await flush(b);
    expect(cloudTree(d, id)).toEqual([]);
    expect(b.store.getState().graph?.templateFolders).toContain(P);
  });
});

describe("Neue Ordner online zuerst (#346)", () => {
  /** Gerät, dessen OneDrive-Client die Ablage nachweislich führt: die Platte legt nichts an (platform/filesync.ts `plattenAnlage`) */
  const onlineZuerst = () => new Set<ID>();
  const resume = async (h: Harness) => {
    for (let i = 0; i < 6 && h.sync.queue.size; i += 1) {
      for (const o of h.sync.queue.ops) o.nextAt = 0;
      await h.sync.flush();
    }
  };

  it("zwei Kollegen legen in denselben neuen Ablage-Ordner ab: ein Ordner, beide Dateien darin, 409 übernommen", async () => {
    const a = await newProject();
    const { d, id } = projectFolder(a);
    const saved = a.store.getState();
    const NEU = "2026-12-18 - Muster";
    let cLooked!: () => void;
    const lookedC = new Promise<void>((r) => (cLooked = r));
    let bDone!: () => void;
    const doneB = new Promise<void>((r) => (bDone = r));
    const conflicts: string[] = [];
    let armed = false;
    const gate = (who: "b" | "c") => (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        const url = decodeURIComponent(String(input instanceof Request ? input.url : input));
        const method = (init?.method ?? (input instanceof Request ? input.method : "GET")).toUpperCase();
        const mine = armed && (url.includes("Korrespondenz") || /\/children(\?|$)/.test(url));
        if (mine && method !== "GET") await (who === "b" ? lookedC : doneB);
        const res = await f(input, init);
        if (mine && who === "c" && method === "GET" && res.status === 404) cLooked();
        if (armed && who === "c" && res.status === 409) conflicts.push(`${method} ${url}`);
        return res;
      }) as typeof fetch;
    const b = await harness({ mock: a.mock, initial: structuredClone(saved), localSync: onlineZuerst, wrapFetch: gate("b") });
    const c = await harness({ mock: a.mock, initial: structuredClone(saved), localSync: onlineZuerst, wrapFetch: gate("c") });
    // wie platform/filesync.ts `onlineAblegen`: neue Ordner und Dateien darin zuerst in Microsoft 365, über den Pfad
    const ablegen = (h: Harness, name: string) =>
      h.change((x) => {
        const k = createFolder(x, projectRootId(P), null, "Korrespondenz");
        const m = createFolder(x, projectRootId(P), k.id, NEU);
        const f = createFile(x, { rootId: projectRootId(P), parentId: m.id, name, content: { type: "text", text: name } });
        for (const n of [k, m, f]) Object.assign(x.files.find((y) => y.id === n.id)!, { cloudFirst: true, onlineAbgelegt: true });
      });
    armed = true;
    const pb = ablegen(b, "Anhang-B.txt").then(() => resume(b)).then(() => bDone());
    const pc = ablegen(c, "Anhang-C.txt").then(() => resume(c));
    await Promise.all([pb, pc]);
    const korr = [...d.items.values()].filter((i) => i.parentId === id && i.name === "Korrespondenz");
    expect(korr).toHaveLength(1);
    const neu = [...d.items.values()].filter((i) => i.parentId === korr[0]!.id);
    expect(neu.map((i) => i.name)).toEqual([NEU]);
    expect([...d.items.values()].filter((i) => i.parentId === neu[0]!.id).map((i) => i.name).sort()).toEqual(["Anhang-B.txt", "Anhang-C.txt"]);
    expect(doubles(d)).toEqual([]);
    expect(conflicts.length, conflicts.join("\n")).toBeGreaterThan(0);
    for (const h of [b, c]) expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
  });

  it("offline angelegt, dann online: genau ein Projektordner samt Vorlagenordnern – auch wenn die erste Antwort verloren geht", async () => {
    const net = { off: false, lost: 0 };
    const wrap = (f: typeof fetch) =>
      (async (input: RequestInfo | URL, init?: RequestInit) => {
        if (net.off) throw new TypeError("Failed to fetch");
        const res = await f(input, init);
        // die Anlage kam an, die Antwort nicht (Leitung bricht ab): danach 409, der vorhandene wird übernommen
        if (net.lost > 0 && (init?.method ?? "GET").toUpperCase() === "POST" && String(init?.body ?? "").includes(NAME)) {
          net.lost -= 1;
          throw new TypeError("Failed to fetch");
        }
        return res;
      }) as typeof fetch;
    const h = await harness({ localSync: onlineZuerst, wrapFetch: wrap });
    h.mock.clearRequests();
    net.off = true;
    await h.change(create);
    const { d, base } = mainFolder(h);
    expect([...d.items.values()].filter((i) => i.parentId === base.id && i.name === NAME)).toEqual([]);
    expect(h.sync.queue.ops.some((o) => o.kind === "project.folder")).toBe(true);
    net.off = false;
    net.lost = 1;
    await resume(h);
    await resume(h);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    expect(net.lost).toBe(0);
    const made = [...d.items.values()].filter((i) => i.parentId === base.id && i.name === NAME);
    expect(made).toHaveLength(1);
    const { id } = projectFolder(h);
    expect(id).toBe(made[0]!.id);
    expect(cloudTree(d, id)).toEqual(stateTree(h.store.getState(), projectRootId(P)));
    expect(doubles(d)).toEqual([]);
  });
});

function removeTree(d: MockDrive, itemId: string) {
  for (const i of [...d.items.values()]) if (i.parentId === itemId) removeTree(d, i.id);
  d.items.delete(itemId);
}
