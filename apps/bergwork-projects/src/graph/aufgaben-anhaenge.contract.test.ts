// Vertragstest Aufgaben-Anhänge (#132, gefunden 23.11.2026 beim Chat-Anhänge-Auftrag): Anhänge an Aufgaben kamen nie in
// Planner bzw. To Do an – sie standen nur in projekt.json. Jetzt wie Planner und To Do selbst:
// - Planner: Verweis in den Aufgabendetails (`references`), Schlüssel = webUrl der Datei mit %xx für % . : @ #,
//   `@odata.type` plannerExternalReference, höchstens 10 je Aufgabe. Der Mock setzt das durch (400/403 wie Planner).
// - To Do: `taskFileAttachment` unter 3 MB direkt (sonst 413), bis 25 MB über eine Upload-Sitzung, Links als
//   `linkedResources`. Die Liste der Aufgaben trägt nur `hasAttachments`.
// Zwei Personen am selben Mandanten (Florian, Martin), beide Richtungen, mehrere Geräte, 412, offline, älterer Stand.

import { afterAll, describe, expect, it } from "vitest";
import { seed } from "../domain/seed";
import { addTask } from "../domain/tasks";
import { attachLink, removeAttachment, retryAttachment } from "../domain/tasks-planner";
import { attachConversationToTask, attachFilesToTask } from "../domain/dnd";
import { getHinweise } from "../platform/hinweise";
import { anhangKey } from "./anhang-hinweis";
import type { FileNode, State, Task } from "../domain/types";
import { dumpRequests, harness } from "./testing";
import { createMockGraph } from "./mock/server";
import { b64, driveChild, newDrive, putFile, unb64, type Json, type MockDrive } from "./mock/store";
import { PLANNER_MAX_REFS, isConfirmed, refKey, refUrl } from "./task-attachments";

const people = seed().people;
const mail = (id: string) => people.find((p) => p.id === id)!.email;
const FLORIAN = mail("u-tobias");
const MARTIN = mail("u-alex");
const P = "p-uferbogen";

type H = Awaited<ReturnType<typeof harness>>;
const flushAll = async (h: H) => {
  for (let i = 0; i < 10 && h.sync.queue.size; i += 1) await h.sync.flush();
};
afterAll(() => dumpRequests());

async function team(fetchWrap?: (f: typeof fetch) => typeof fetch) {
  const mock = createMockGraph({});
  const florian = await harness({ mock, user: FLORIAN, ...(fetchWrap ? { wrapFetch: fetchWrap } : {}) });
  const martin = await harness({ mock, user: MARTIN });
  return { florian, martin, mock };
}

async function newTask(h: H, title: string, projectId = P): Promise<Task> {
  await h.change((d) => void addTask(d, { projectId, title, assigneeIds: [d.me] }));
  await flushAll(h);
  const t = h.store.getState().tasks.find((x) => x.title === title)!;
  expect(t.graph?.id, "in Planner/To Do angelegt").toBeTruthy();
  return t;
}

/** Ordner des Projekts im Mock-Mandanten (über den Ordnernamen der Ablage) */
function projectFolder(h: H, projectId = P): { d: MockDrive; folderId: string } {
  const root = h.store.getState().fileRoots.find((r) => r.projectId === projectId && r.kind === "project")!;
  const name = root.storage!.path.split("/").filter(Boolean).pop()!;
  for (const d of h.mock.tenant.drives.values()) for (const item of d.items.values()) if (item.folder && item.name === name) return { d, folderId: item.id };
  throw new Error(`Projektordner ${name} fehlt im Mock`);
}

/** Datei in der Projektablage: in Microsoft 365 und als Eintrag der App (wie nach dem Einlesen des Sync-Ordners) */
function projectFile(h: H, name: string, content: string, projectId = P): FileNode {
  const { d, folderId } = projectFolder(h, projectId);
  putFile(d, folderId, name, b64(content), "application/pdf");
  const root = h.store.getState().fileRoots.find((r) => r.projectId === projectId && r.kind === "project")!;
  const node: FileNode = { id: `f-${name}`, rootId: root.id, parentId: null, name, kind: "file", mime: "application/pdf", size: content.length, createdAt: "", modifiedAt: "", modifiedBy: h.store.getState().me };
  h.store.applyExternal((s) => void s.files.push(node));
  return node;
}

/** dieselbe Datei auf einem anderen Gerät bzw. bei Martin (gleicher Pfad, eigene ID) */
function sameFile(h: H, f: FileNode): FileNode {
  const root = h.store.getState().fileRoots.find((r) => r.projectId === P && r.kind === "project")!;
  const node = { ...f, id: `${f.id}-b`, rootId: root.id, modifiedBy: h.store.getState().me };
  h.store.applyExternal((s) => void s.files.push(node));
  return node;
}

/** projekt.json des Projekts, wie sie in Microsoft 365 liegt */
function projectDoc(h: H, projectId = P): Json {
  const { d, folderId } = projectFolder(h, projectId);
  const dir = driveChild(d, folderId, ".bergwork")!;
  return JSON.parse(unb64(driveChild(d, dir.id, "projekt.json")!.content!));
}
const docAttachments = (h: H, t: Task) => (projectDoc(h).tasks?.[t.graph!.id]?.attachments ?? []) as Json[];

/** Gerät, das die Aufgabendetails (Planner) nicht lesen kann, bis `blocked.on` aus ist */
function detailsBlocked(blocked: { on: boolean }) {
  return (f: typeof fetch) =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (!blocked.on) return f(input, init);
      if (/\/details(\?|$)/.test(url)) return new Response(JSON.stringify({ error: { code: "Forbidden", message: "blocked" } }), { status: 403, headers: { "content-type": "application/json" } });
      if (!url.endsWith("/$batch")) return f(input, init);
      const req = JSON.parse(String(init?.body ?? "{}")) as { requests?: { id: string; url: string }[] };
      const res = await f(input, init);
      const body = (await res.json()) as { responses: Json[] };
      const urls = new Map((req.requests ?? []).map((r) => [r.id, r.url]));
      body.responses = body.responses.map((r) => (/\/details$/.test(urls.get(r.id) ?? "") ? { id: r.id, status: 403, body: { error: { code: "Forbidden" } } } : r));
      return new Response(JSON.stringify(body), { status: res.status, headers: { "content-type": "application/json" } });
    }) as typeof fetch;
}

const details = (h: H, t: Task) => h.mock.tenant.details.get(t.graph!.id) as Json;
const refs = (h: H, t: Task) => Object.entries(details(h, t).references ?? {}).map(([k, v]) => ({ ...(v as Json), url: refUrl(k), key: k }) as Json & { url: string; key: string });
const atts = (h: H, title: string) => h.store.getState().tasks.find((x) => x.title === title)?.attachments ?? [];
const webUrlOf = (h: H, name: string) => {
  for (const d of h.mock.tenant.drives.values())
    for (const item of d.items.values())
      if (item.name === name) {
        const parts: string[] = [];
        let cur: typeof item | undefined = item;
        while (cur?.parentId) {
          parts.unshift(encodeURIComponent(cur.name));
          cur = d.items.get(cur.parentId);
        }
        return `${d.webUrl}/${parts.join("/")}`;
      }
  return "";
};

describe("Planner: Anhänge kommen an und gehen zurück", () => {
  it("Datei der Projektablage → Verweis in Planner (kodiert, Typ, Name); Martin sieht ihn in berg:work", async () => {
    const { florian, martin } = await team();
    const t = await newTask(florian, "Absteckung mit Plan");
    const f = projectFile(florian, "Absteckplan v2.pdf", "%PDF plan");
    await florian.change((d) => void attachFilesToTask(d, t.id, [f.id]));
    await flushAll(florian);

    const r = refs(florian, t);
    expect(r).toHaveLength(1);
    expect(r[0]!.url).toBe(webUrlOf(florian, "Absteckplan v2.pdf"));
    expect(r[0]!.key).toBe(refKey(r[0]!.url));
    expect(r[0]!.key).not.toMatch(/[.:]/);
    expect(r[0]!.alias).toBe("Absteckplan v2.pdf");
    expect(r[0]!.type).toBe("Pdf");
    const mine = atts(florian, "Absteckung mit Plan");
    expect(mine).toMatchObject([{ fileId: f.id, inM365: true, ref: r[0]!.url }]);
    expect(mine[0]!.error).toBeUndefined();

    await martin.pull();
    const his = atts(martin, "Absteckung mit Plan");
    expect(his).toHaveLength(1);
    expect(his[0]).toMatchObject({ name: "Absteckplan v2.pdf", inM365: true });
    expect(his[0]!.url ?? his[0]!.fileId).toBeTruthy();
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("in Planner/Teams angehängt (Gegenrichtung) und dort entfernt: berg:work folgt – auch wenn projekt.json ihn noch führt", async () => {
    const { florian, martin } = await team();
    const t = await newTask(florian, "Aufmaß Garage");
    const f = projectFile(florian, "Aufmass.pdf", "%PDF aufmass");
    await florian.change((d) => void attachFilesToTask(d, t.id, [f.id]));
    await flushAll(florian);
    await martin.pull();
    expect(atts(martin, "Aufmaß Garage")).toHaveLength(1);

    // Kollege hängt in Planner einen Link an (Planner speichert ihn so)
    const url = "https://contoso.sharepoint.com/sites/Projekte/Dokumente/Fotos/Garage 1.jpg";
    details(florian, t).references[refKey(url)] = { alias: "Garage 1.jpg", type: "Other", previewPriority: " !", lastModifiedBy: { user: { id: "x" } } };
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) expect(atts(h, "Aufmaß Garage").map((a) => a.name).sort()).toEqual(["Aufmass.pdf", "Garage 1.jpg"]);
    expect(atts(martin, "Aufmaß Garage").find((a) => a.name === "Garage 1.jpg")?.url).toBe(url);

    // in Planner entfernt: weg auf beiden Seiten (projekt.json führt die Datei noch – Planner gewinnt)
    for (const k of Object.keys(details(florian, t).references)) if (refUrl(k).endsWith("Aufmass.pdf")) delete details(florian, t).references[k];
    await florian.pull();
    await martin.pull();
    for (const h of [florian, martin]) expect(atts(h, "Aufmaß Garage").map((a) => a.name)).toEqual(["Garage 1.jpg"]);
    // und nichts wird wieder hineingeschrieben
    await flushAll(florian);
    await flushAll(martin);
    expect(refs(florian, t).map((r) => r.alias)).toEqual(["Garage 1.jpg"]);
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("in berg:work entfernt: Verweis in Planner weg; Link anhängen → Verweis", async () => {
    const { florian, martin } = await team();
    const t = await newTask(florian, "Grenzstein suchen");
    await florian.change((d) => void attachLink(d, t.id, "https://www.geoportal.example/karte?x=1#a", "Geoportal"));
    await flushAll(florian);
    expect(refs(florian, t)).toMatchObject([{ url: "https://www.geoportal.example/karte?x=1#a", alias: "Geoportal" }]);
    await martin.pull();
    const id = atts(martin, "Grenzstein suchen")[0]!.id;
    await martin.change((d) => removeAttachment(d, d.tasks.find((x) => x.title === "Grenzstein suchen")!.id, id));
    await flushAll(martin);
    expect(refs(florian, t)).toEqual([]);
    await florian.pull();
    expect(atts(florian, "Grenzstein suchen")).toEqual([]);
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("neue Aufgabe mit Anhang in einem Zug (Datei auf Aufgabenliste gezogen): Verweis nach dem Anlegen", async () => {
    const { florian } = await team();
    const f = projectFile(florian, "Lageplan.pdf", "%PDF lageplan");
    await florian.change((d) => {
      const id = addTask(d, { projectId: P, title: "Lageplan prüfen", assigneeIds: [d.me] });
      attachFilesToTask(d, id, [f.id]);
    });
    await flushAll(florian);
    const t = florian.store.getState().tasks.find((x) => x.title === "Lageplan prüfen")!;
    expect(refs(florian, t).map((r) => r.alias)).toEqual(["Lageplan.pdf"]);
  }, 60_000);

  it("zweites Gerät desselben Kollegen und älterer Stand nur in projekt.json: nachgetragen, nichts doppelt", async () => {
    const { florian, mock } = await team();
    const t = await newTask(florian, "Altbestand");
    const f = projectFile(florian, "Alt.pdf", "%PDF alt");
    // wie vor 0.1.21: Anhang nur in der App/projekt.json, nie in Planner
    florian.store.applyExternal((s) => void (s.tasks.find((x) => x.id === t.id)!.attachments = [{ id: "ta-alt", name: "Alt.pdf", fileId: f.id }]));
    await florian.pull();
    await flushAll(florian);
    expect(refs(florian, t).map((r) => r.alias)).toEqual(["Alt.pdf"]);
    // zweites Gerät: kennt die Adresse der Datei nicht (andere lokale ID) – derselbe Anhang, kein zweiter Verweis
    const laptop = await harness({ mock, user: FLORIAN });
    sameFile(laptop, f);
    await laptop.pull();
    await flushAll(laptop);
    expect(atts(laptop, "Altbestand")).toHaveLength(1);
    expect(refs(florian, t)).toHaveLength(1);
  }, 60_000);

  it(`mehr als ${PLANNER_MAX_REFS}: Grund am Anhang mit Ausweg; nach dem Entfernen eines anderen „Erneut versuchen“`, async () => {
    const { florian } = await team();
    const t = await newTask(florian, "Viele Fotos");
    for (let i = 1; i <= PLANNER_MAX_REFS + 1; i += 1) await florian.change((d) => void attachLink(d, t.id, `https://example.com/foto-${i}.jpg`, `Foto ${i}`));
    await flushAll(florian);
    expect(refs(florian, t)).toHaveLength(PLANNER_MAX_REFS);
    const over = atts(florian, "Viele Fotos").find((a) => !a.inM365)!;
    expect(over.error?.text).toMatch(/höchstens 10|at most 10/);
    expect(over.error?.wait).toBeUndefined();
    // gemeinsamer Hinweis-Typ: was, warum, Auswege (Erneut versuchen, Anhang entfernen)
    const hint = getHinweise().find((h) => h.key === anhangKey(t.id, over.id))!;
    expect(hint).toMatchObject({ bereich: "aufgaben", warum: over.error!.text });
    expect(hint.erneut).toBeTypeOf("function");
    expect(hint.aktionen?.length).toBeGreaterThan(0);
    // Ausweg: einen anderen entfernen, dann „Erneut versuchen“
    const first = atts(florian, "Viele Fotos").find((a) => a.inM365)!;
    await florian.change((d) => removeAttachment(d, t.id, first.id));
    await florian.change((d) => retryAttachment(d, t.id, over.id));
    await flushAll(florian);
    expect(refs(florian, t)).toHaveLength(PLANNER_MAX_REFS);
    expect(atts(florian, "Viele Fotos").every((a) => a.inM365 && !a.error)).toBe(true);
    expect(getHinweise().some((h) => h.key.startsWith(`anhang:${t.id}:`))).toBe(false);
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("412 (Notiz gleichzeitig geändert) und offline: der Verweis kommt trotzdem an, die Notiz bleibt", async () => {
    let busy = false;
    let offline = false;
    let bumped = false;
    const { florian, martin } = await team((f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (offline && /\/details/.test(url)) throw new TypeError("Failed to fetch");
      if (busy && !bumped && init?.method === "PATCH" && /\/details/.test(url)) {
        // Martin ändert die Notiz zwischen Lesen und Schreiben
        bumped = true;
        await martin.change((d) => void (d.tasks.find((x) => x.title === "Gleichzeitig")!.notes = "Von Martin"));
      }
      return f(input, init);
    }) as typeof fetch);
    const t = await newTask(florian, "Gleichzeitig");
    await martin.pull();
    busy = true;
    await florian.change((d) => void attachLink(d, t.id, "https://example.com/a.pdf", "A"));
    await flushAll(florian);
    expect(bumped).toBe(true);
    expect(refs(florian, t).map((r) => r.alias)).toEqual(["A"]);
    expect(details(florian, t).description).toBe("Von Martin");
    offline = true;
    await florian.change((d) => void attachLink(d, t.id, "https://example.com/b.pdf", "B"));
    await florian.sync.flush();
    expect(florian.sync.queue.ops.some((o) => o.kind === "task.attachments")).toBe(true);
    offline = false;
    for (const o of florian.sync.queue.ops) o.nextAt = 0;
    await flushAll(florian);
    expect(refs(florian, t).map((r) => r.alias).sort()).toEqual(["A", "B"]);
  }, 60_000);

  it("Datei nicht in OneDrive/SharePoint: wartet sichtbar und kommt an, sobald sie oben ist", async () => {
    const { florian } = await team();
    const t = await newTask(florian, "Noch lokal");
    const root = florian.store.getState().fileRoots.find((r) => r.projectId === P && r.kind === "project")!;
    const node: FileNode = { id: "f-lokal", rootId: root.id, parentId: null, name: "Skizze.pdf", kind: "file", mime: "application/pdf", size: 3, createdAt: "", modifiedAt: "", modifiedBy: florian.store.getState().me };
    florian.store.applyExternal((s: State) => void s.files.push(node));
    await florian.change((d) => void attachFilesToTask(d, t.id, [node.id]));
    await flushAll(florian);
    const waiting = atts(florian, "Noch lokal")[0]!;
    expect(waiting.error?.wait).toBe(true);
    expect(refs(florian, t)).toEqual([]);
    // der Sync-Ordner hat sie hochgeladen
    const { d, folderId } = projectFolder(florian);
    putFile(d, folderId, "Skizze.pdf", b64("pdf"), "application/pdf");
    for (const o of florian.sync.queue.ops) o.nextAt = 0;
    await flushAll(florian);
    expect(refs(florian, t).map((r) => r.alias)).toEqual(["Skizze.pdf"]);
    expect(atts(florian, "Noch lokal")[0]).toMatchObject({ inM365: true });
    expect(atts(florian, "Noch lokal")[0]!.error).toBeUndefined();
  }, 60_000);
});

describe("Planner ist die Quelle: Entferntes kommt nie zurück, projekt.json wird bereinigt", () => {
  it("frisches Gerät nimmt vor dem Lesen von Planner nichts aus projekt.json, danach nichts Entferntes; der Abgleich räumt projekt.json (Mails bleiben)", async () => {
    const { florian, mock } = await team();
    const t = await newTask(florian, "Entfernt in Planner");
    const f = projectFile(florian, "Weg.pdf", "%PDF weg");
    const conv = florian.store.getState().mails.find((m) => !m.shared)!.conversationId;
    await florian.change((d) => {
      attachFilesToTask(d, t.id, [f.id]);
      attachConversationToTask(d, t.id, conv);
    });
    await flushAll(florian);
    // bestätigt: feste ID in projekt.json, die Mail daneben
    const before = docAttachments(florian, t);
    expect(before.filter((a) => a.fileId).map((a) => isConfirmed(a.id))).toEqual([true]);
    expect(before.some((a) => a.conversationId === conv)).toBe(true);

    // in Planner/Teams entfernt – projekt.json führt die Datei noch
    for (const k of Object.keys(details(florian, t).references)) delete details(florian, t).references[k];

    // frisches Gerät (Martin, neu eingerichtet), Planner-Details noch nicht lesbar: nimmt nichts aus projekt.json
    const blocked = { on: true };
    const fresh = await harness({ mock, user: MARTIN, wrapFetch: detailsBlocked(blocked) });
    await flushAll(fresh);
    expect(atts(fresh, "Entfernt in Planner").filter((a) => !a.conversationId)).toEqual([]);
    expect(refs(florian, t)).toEqual([]);
    // Planner gelesen: Datei bleibt weg, wird nicht wieder eingetragen
    blocked.on = false;
    await fresh.pull();
    await flushAll(fresh);
    expect(atts(fresh, "Entfernt in Planner").filter((a) => !a.conversationId)).toEqual([]);
    expect(refs(florian, t)).toEqual([]);

    // projekt.json bereinigt (je Eintrag), die angeheftete Mail bleibt
    await florian.pull();
    await flushAll(florian);
    const after = docAttachments(florian, t);
    expect(after.filter((a) => a.fileId || a.url)).toEqual([]);
    expect(after.some((a) => a.conversationId === conv)).toBe(true);
    // noch ein frisches Gerät, diesmal ohne Sperre: nichts kommt zurück
    const third = await harness({ mock, user: FLORIAN });
    await flushAll(third);
    expect(refs(florian, t)).toEqual([]);
    expect(atts(third, "Entfernt in Planner").filter((a) => !a.conversationId)).toEqual([]);
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 90_000);
});

describe("Eigene Datei aus dem OneDrive an einer Planner-Aufgabe", () => {
  /** Datei im eigenen OneDrive (persönliche Ablage „Meine Dateien“) */
  function ownFile(h: H, name: string): FileNode {
    const s = h.store.getState();
    const root = s.fileRoots.find((r) => r.kind === "personal" && r.ownerId === s.me)!;
    h.store.applyExternal((d) => void (d.fileRoots.find((r) => r.id === root.id)!.storage = { kind: "onedrive", site: "", library: "", path: "", url: "" }));
    const me = h.sync.status().account!.userId!;
    // eigenes OneDrive im Mock (die Beispieldaten legen es nur für das Erstkonto an)
    if (!h.mock.tenant.userDrives.has(me)) h.mock.tenant.userDrives.set(me, newDrive(h.mock.tenant, "OneDrive", `https://contoso-my.sharepoint.com/personal/${me}/Documents`, me).id);
    const drive = h.mock.tenant.drives.get(h.mock.tenant.userDrives.get(me)!)!;
    putFile(drive, drive.rootId, name, b64(`%PDF ${name}`), "application/pdf", me);
    const node: FileNode = { id: `f-own-${name}`, rootId: root.id, parentId: null, name, kind: "file", mime: "application/pdf", size: 9, createdAt: "", modifiedAt: "", modifiedBy: s.me };
    h.store.applyExternal((d) => void d.files.push(node));
    return node;
  }
  const grantsOf = (h: H, name: string) => {
    for (const d of h.mock.tenant.drives.values()) for (const item of d.items.values()) if (item.name === name) return item.grants ?? [];
    return [];
  };
  const aad = (h: H, mail: string) => [...h.mock.tenant.users.values()].find((u) => String(u.mail).toLowerCase() === mail.toLowerCase())!.id as string;

  it("für die Projektmitglieder freigegeben wie im Chat; abgelehnt → Hinweis mit Ausweg, „Erneut versuchen“ holt nach", async () => {
    const deny = { on: false };
    const { florian, martin } = await team((f) => (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (deny.on && /\/invite$/.test(url)) return new Response(JSON.stringify({ error: { code: "accessDenied", message: "sharing disabled" } }), { status: 403, headers: { "content-type": "application/json" } });
      return f(input, init);
    }) as typeof fetch);
    const t = await newTask(florian, "Eigene Dateien");
    // Projektleitung Martin, Mitglied Florian – mit den Personen-IDs der App (die Beispiel-projekt.json führt Seed-IDs)
    florian.store.applyExternal((d) => {
      const p = d.projects.find((x) => x.id === P)!;
      const mz = d.people.find((x) => x.email.toLowerCase() === MARTIN.toLowerCase())!;
      p.ownerId = mz.id;
      p.memberIds = [mz.id, d.me];
    });
    const a = ownFile(florian, "Eigenes.pdf");
    await florian.change((d) => void attachFilesToTask(d, t.id, [a.id]));
    await flushAll(florian);
    expect(refs(florian, t).map((r) => r.alias)).toEqual(["Eigenes.pdf"]);
    // Projektleitung (Martin) und Mitglieder lesen sie
    expect(grantsOf(florian, "Eigenes.pdf"), JSON.stringify({ p: (({ ownerId, memberIds, graph }) => ({ ownerId, memberIds, drive: graph?.extra?.driveId }))(florian.store.getState().projects.find((x) => x.id === P)!), people: florian.store.getState().people.map((x) => `${x.id}:${x.email}`), atts: atts(florian, "Eigene Dateien"), invites: florian.mock.allRequests().filter((r) => /invite/.test(r.path)).map((r) => `${r.method} ${r.status} ${JSON.stringify(r.body)}`) })).toContain(aad(florian, MARTIN));
    expect(atts(florian, "Eigene Dateien")[0]!.error).toBeUndefined();

    // Freigabe abgelehnt: Verweis steht trotzdem, Hinweis an der Aufgabe und in der Aktivitätsanzeige
    deny.on = true;
    const b = ownFile(florian, "Gesperrt.pdf");
    await florian.change((d) => void attachFilesToTask(d, t.id, [b.id]));
    await flushAll(florian);
    expect(refs(florian, t).map((r) => r.alias).sort()).toEqual(["Eigenes.pdf", "Gesperrt.pdf"]);
    const blocked = atts(florian, "Eigene Dateien").find((x) => x.name === "Gesperrt.pdf")!;
    expect(blocked.error).toMatchObject({ code: "share", status: 403 });
    const hint = getHinweise().find((h) => h.key === anhangKey(t.id, blocked.id))!;
    expect(hint.was).toMatch(/Gesperrt\.pdf/);
    expect(hint.erneut).toBeTypeOf("function");
    expect(hint.ziel?.webUrl).toBe(blocked.ref);
    // nach einem Abgleich steht der Grund weiter da
    await florian.pull();
    expect(atts(florian, "Eigene Dateien").find((x) => x.name === "Gesperrt.pdf")!.error?.code).toBe("share");

    // Ausweg „Erneut versuchen“
    deny.on = false;
    await florian.change((d) => retryAttachment(d, t.id, blocked.id));
    await flushAll(florian);
    expect(grantsOf(florian, "Gesperrt.pdf")).toContain(aad(florian, MARTIN));
    expect(atts(florian, "Eigene Dateien").every((x) => !x.error)).toBe(true);
    expect(getHinweise().some((h) => h.key.startsWith(`anhang:${t.id}:`))).toBe(false);
    expect(refs(florian, t)).toHaveLength(2);
    await martin.pull();
    expect(atts(martin, "Eigene Dateien").map((x) => x.name).sort()).toEqual(["Eigenes.pdf", "Gesperrt.pdf"]);
    expect(florian.mock.violations ?? []).toEqual([]);
  }, 60_000);
});

describe("To Do (persönliches Konto): Anhänge wie To Do selbst", () => {
  const BIG = 3 * 1024 * 1024 + 10;
  const bigB64 = btoa("x".repeat(BIG));

  async function personal() {
    const h = await harness({ kind: "personal", blob: async (key) => (key === "k-big" ? bigB64 : key === "k-small" ? btoa("%PDF klein") : null) });
    const t = h.store.getState().tasks.find((x) => x.graph?.extra?.todoListId && !x.deleted)!;
    const root = h.store.getState().fileRoots.find((r) => r.projectId === t.projectId && r.kind === "project")!;
    const file = (id: string, name: string, key: string, size: number): FileNode => ({ id, rootId: root.id, parentId: null, name, kind: "file", mime: "application/pdf", size, createdAt: "", modifiedAt: "", modifiedBy: h.store.getState().me, content: { type: "blob", key } });
    h.store.applyExternal((s) => void s.files.push(file("f-klein", "Klein.pdf", "k-small", 10), file("f-gross", "Gross.pdf", "k-big", BIG)));
    const todo = () => {
      for (const u of h.mock.tenant.todo.values()) for (const l of u.lists.values()) if (l.tasks.has(t.graph!.id)) return l.tasks.get(t.graph!.id)!;
      throw new Error("To-Do-Aufgabe fehlt");
    };
    const diag = () =>
      JSON.stringify({
        atts: h.store.getState().tasks.find((x) => x.id === t.id)?.attachments,
        ops: h.sync.queue.ops.map((o) => `${o.kind}:${o.error ?? ""}`),
        log: h.store.getState().sync.slice(-6).map((e) => e.text),
        writes: h.mock.allRequests().filter((r) => r.method !== "GET").slice(-8).map((r) => `${r.method} ${r.path}`),
      });
    return { h, t, todo, diag };
  }

  it("unter 3 MB direkt, darüber in Stücken, Link als linkedResource; zweiter Lauf legt nichts doppelt an", async () => {
    const { h, t, todo, diag } = await personal();
    await h.change((d) => {
      attachFilesToTask(d, t.id, ["f-klein", "f-gross"]);
      attachLink(d, t.id, "https://example.com/plan", "Plan online");
    });
    await flushAll(h);
    expect(todo()._attachments, diag()).toBeDefined();
    expect((todo()._attachments as Json[]).map((a) => `${a.name}:${a.size}`).sort()).toEqual([`Gross.pdf:${BIG}`, "Klein.pdf:10"]);
    expect((todo().linkedResources as Json[]).map((l) => `${l.displayName}:${l.webUrl}:${l.applicationName}`)).toEqual(["Plan online:https://example.com/plan:berg:work"]);
    expect(h.mock.allRequests().some((r) => /attachments\/createUploadSession$/.test(r.path))).toBe(true);
    const mine = h.store.getState().tasks.find((x) => x.id === t.id)!.attachments!;
    expect(mine.filter((a) => a.inM365 && a.todo)).toHaveLength(3);
    await h.pull();
    await flushAll(h);
    expect((todo()._attachments as Json[]).length).toBe(2);
    expect(h.store.getState().tasks.find((x) => x.id === t.id)!.attachments).toHaveLength(3);
    expect(h.mock.violations ?? []).toEqual([]);
  }, 60_000);

  it("in To Do angehängt (Gegenrichtung) erscheint; in berg:work entfernt verschwindet es in To Do", async () => {
    const { h, t, todo } = await personal();
    ((todo()._attachments ??= []) as Json[]).push({ id: "AAMkAD-tatt-handy", name: "Foto vom Handy.jpg", contentType: "image/jpeg", size: 4, _content: btoa("jpeg") });
    await h.pull();
    const a = h.store.getState().tasks.find((x) => x.id === t.id)!.attachments!.find((x) => x.name === "Foto vom Handy.jpg")!;
    expect(a).toMatchObject({ inM365: true, todo: { id: "AAMkAD-tatt-handy", kind: "file", size: 4 } });
    await h.change((d) => removeAttachment(d, t.id, a.id));
    await flushAll(h);
    expect(todo()._attachments).toEqual([]);
    await h.pull();
    expect(h.store.getState().tasks.find((x) => x.id === t.id)!.attachments ?? []).toEqual([]);
  }, 60_000);
});
