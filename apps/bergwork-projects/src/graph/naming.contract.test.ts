// Vertragstest Bezeichnung = Ordnername (Rückmeldung 20.11.2026, beide Richtungen) und Module: neue Objekte heißen in
// Microsoft 365 wie die Bezeichnung (ohne Nummer davor); Umbenennen in der App benennt Projektordner, Plan und
// Outlook-Ordner um; Umbenennen im Explorer kommt als Bezeichnung an und zieht Outlook-Ordner und Plan nach;
// Angleichen benennt Outlook-Ordner per PATCH um; nicht genutzte Module legen nichts an.

import { describe, expect, it } from "vitest";
import { instantiate } from "../domain/templates";
import { applyRenames, renamePlan, renameProject } from "../domain/naming";
import { moduleOn, setModule } from "../domain/modules";
import { ALL_WORK } from "./capabilities";
import type { SetupDoc } from "./docs";
import { harness } from "./testing";

type H = Awaited<ReturnType<typeof harness>>;
const sent = (h: H, method: string, pattern: RegExp) => h.mock.requests.filter((r) => r.method === method && pattern.test(r.path));
const bodyOf = <T,>(r: { body: unknown }) => (typeof r.body === "string" ? (JSON.parse(r.body) as T) : (r.body as T));
const flushAll = async (h: H) => {
  for (let i = 0; i < 5 && h.sync.queue.size; i += 1) await h.sync.flush();
};
const LINKS = { outlook: "owner" as const, sharedMailbox: false, channel: true, notes: "notebook" as const };
const folderItem = (h: H, projectId: string) => {
  const p = h.store.getState().projects.find((x) => x.id === projectId)!;
  return h.mock.tenant.drives.get(p.graph!.extra!.driveId!)!.items.get(p.graph!.extra!.folderId!)!;
};

describe("Bezeichnung = Ordnername in Microsoft 365", () => {
  it("neues Projekt: Ordner, Outlook-Ordner, Kanal, Notizbuch und Plan heißen wie die Bezeichnung; zweites Gerät ohne Doppel", async () => {
    const a = await harness();
    await a.pull();
    a.mock.clearRequests();
    await a.change((d) => void instantiate(d, { id: "p-bez", templateId: null, name: "Bauplatz Am Hang", number: "26-030", ownerId: d.me, links: LINKS }));
    await flushAll(a);
    expect(a.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    const names = (re: RegExp) => sent(a, "POST", re).map((r) => bodyOf<{ displayName?: string; name?: string }>(r)).map((b) => b.displayName ?? b.name);
    expect(names(/^\/me\/mailFolders\/.+\/childFolders$/)).toEqual(["Bauplatz Am Hang"]);
    expect(names(/^\/teams\/.+\/channels$/)).toEqual(["Bauplatz Am Hang"]);
    expect(names(/\/onenote\/notebooks$/)).toEqual(["Bauplatz Am Hang"]);
    expect(names(/\/children$/)).toContain("Bauplatz Am Hang");
    expect([...a.mock.tenant.plans.values()].some((p) => p.title === "Bauplatz Am Hang")).toBe(true);
    expect(folderItem(a, "p-bez").name).toBe("Bauplatz Am Hang");

    const b = await harness({ mock: a.mock });
    await b.pull();
    const p = b.store.getState().projects.find((x) => x.id === "p-bez")!;
    expect([p.name, p.number]).toEqual(["Bauplatz Am Hang", "26-030"]);
    expect(b.store.getState().channels.filter((c) => c.name === "Bauplatz Am Hang")).toHaveLength(1);
  });

  it("Umbenennen in der App: Projektordner, Plan-Titel und Outlook-Ordner werden umbenannt; die Nummer ändert keinen Namen", async () => {
    const h = await harness();
    await h.pull();
    await h.change((d) => void instantiate(d, { id: "p-app", templateId: null, name: "Feldweg", number: "", ownerId: d.me, links: LINKS }));
    await flushAll(h);
    h.mock.clearRequests();
    await h.change((d) => void (d.projects.find((x) => x.id === "p-app")!.number = "26-200"));
    await flushAll(h);
    expect(sent(h, "PATCH", /\/drives\/.+\/items\/[^/:]+$/)).toEqual([]);
    expect(folderItem(h, "p-app").name).toBe("Feldweg");

    await h.change((d) => expect(renameProject(d, "p-app", "Feldweg Nord")).toBeNull());
    await flushAll(h);
    expect(h.sync.queue.ops.map((o) => `${o.kind}: ${o.error}`)).toEqual([]);
    expect(folderItem(h, "p-app").name).toBe("Feldweg Nord");
    const plan = [...h.mock.tenant.plans.values()].find((x) => h.store.getState().projects.find((p) => p.id === "p-app")!.graph?.extra?.planId === x.id)!;
    expect(plan.title).toBe("Feldweg Nord");
    expect(sent(h, "PATCH", /\/mailFolders\/[^/]+$/).map((r) => bodyOf<{ displayName: string }>(r).displayName)).toEqual(["Feldweg Nord"]);
    // nach dem nächsten Lesen bleibt alles beim neuen Namen
    await h.pull();
    const p = h.store.getState().projects.find((x) => x.id === "p-app")!;
    expect([p.name, p.number, h.store.getState().fileRoots.find((r) => r.id === "root:p-app")!.storage!.path.split("/").pop()]).toEqual(["Feldweg Nord", "26-200", "Feldweg Nord"]);
  });

  it("Umbenennen im Explorer: Bezeichnung folgt dem Ordner, Outlook-Ordner und Plan ziehen nach", async () => {
    const h = await harness();
    await h.pull();
    await h.change((d) => void instantiate(d, { id: "p-ex", templateId: null, name: "Alter Name", number: "26-300", ownerId: d.me, links: LINKS }));
    await flushAll(h);
    folderItem(h, "p-ex").name = "26-300 Neuer Name";
    h.mock.clearRequests();
    await h.pull();
    await flushAll(h);
    const s = h.store.getState();
    const p = s.projects.find((x) => x.id === "p-ex")!;
    expect([p.name, p.number]).toEqual(["26-300 Neuer Name", "26-300"]);
    expect(s.fileRoots.find((r) => r.id === "root:p-ex")!.storage!.path.split("/").pop()).toBe("26-300 Neuer Name");
    expect(s.mailFolders.filter((f) => f.projectId === "p-ex").map((f) => f.name)).toEqual(["26-300 Neuer Name"]);
    expect(sent(h, "PATCH", /\/mailFolders\/[^/]+$/).map((r) => bodyOf<{ displayName: string }>(r).displayName)).toEqual(["26-300 Neuer Name"]);
    expect([...h.mock.tenant.plans.values()].find((x) => x.id === p.graph?.extra?.planId)!.title).toBe("26-300 Neuer Name");
    // den Ordner selbst fasst die App dabei nicht an
    expect(sent(h, "PATCH", /\/drives\/.+\/items\/[^/:]+$/)).toEqual([]);
    // zweites Gerät: kennt nur den neuen Namen
    const b = await harness({ mock: h.mock });
    await b.pull();
    expect(b.store.getState().projects.find((x) => x.id === "p-ex")!.name).toBe("26-300 Neuer Name");
  });

  it("Bestehende angleichen: von Hand benannter Outlook-Ordner per PATCH, Kanal bleibt (nur in Teams umbenennbar)", async () => {
    const h = await harness();
    await h.pull();
    await h.change((d) => void instantiate(d, { id: "p-al", templateId: null, name: "Angleichen", number: "", ownerId: d.me, links: LINKS }));
    await flushAll(h);
    await h.change((d) => {
      for (const f of d.mailFolders) if (f.projectId === "p-al") f.name = "Eigener Name";
      const ch = d.channels.find((c) => c.projectId === "p-al")!;
      ch.name = "Kanal alt";
    });
    await flushAll(h);
    const s = h.store.getState();
    const plan = renamePlan(s, ["p-al"]);
    expect(plan.find((x) => x.target === "outlook")).toMatchObject({ renamable: true, from: "Eigener Name", to: "Angleichen" });
    h.mock.clearRequests();
    await h.change((d) => void applyRenames(d, plan.map((x) => x.key)));
    await flushAll(h);
    expect(sent(h, "PATCH", /\/mailFolders\/[^/]+$/).map((r) => bodyOf<{ displayName: string }>(r).displayName)).toEqual(["Angleichen"]);
    expect(sent(h, "PATCH", /\/channels\//)).toEqual([]);
    await h.pull();
    expect(h.store.getState().mailFolders.filter((f) => f.kind === "project" && f.name === "Angleichen").every((f) => f.projectId === "p-al")).toBe(true);
  });
});

describe("Keine stille Übernahme gleichnamiger Objekte", () => {
  it("persönliches Konto: eigene To-Do-Liste „Gartenhaus“ bleibt eigen, das neue Projekt bekommt eine eigene Liste", async () => {
    const h = await harness({ kind: "personal" });
    const [, todo] = [...h.mock.tenant.todo.entries()][0]!;
    todo.lists.set("own-list", { id: "own-list", displayName: "Gartenhaus", tasks: new Map() });
    h.mock.clearRequests();
    await h.change((d) => void instantiate(d, { id: "p-garten", templateId: null, name: "Gartenhaus", number: "", ownerId: d.me, links: { outlook: "none", sharedMailbox: false, channel: false, notes: "none" } }));
    await flushAll(h);
    expect(sent(h, "POST", /^\/me\/todo\/lists$/)).toHaveLength(1);
    const listId = h.store.getState().projects.find((p) => p.id === "p-garten")!.graph?.extra?.todoListId;
    expect(listId).toBeTruthy();
    expect(listId).not.toBe("own-list");
  });
});

describe("Module in Microsoft 365", () => {
  it("Aufgaben und OneNote aus: kein Planner-Plan, keine Buckets, kein Notizbuch; Einstellung in einrichtung.json", async () => {
    const h = await harness();
    await h.change((d) => {
      setModule(d, "tasks", false);
      setModule(d, "notes", false);
    });
    await flushAll(h);
    expect(sent(h, "PUT", /einrichtung\.json/).map((r) => bodyOf<SetupDoc>(r)).at(-1)!.setup.modules).toEqual({ tasks: false, notes: false });
    h.mock.clearRequests();
    await h.change((d) => void instantiate(d, { id: "p-ohne", templateId: "tpl-verm", name: "Ohne Planner", number: "26-060", ownerId: d.me, links: LINKS }));
    await flushAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(sent(h, "POST", /^\/planner\//)).toEqual([]);
    expect(sent(h, "POST", /\/onenote\/notebooks$/)).toEqual([]);
    expect(sent(h, "POST", /^\/teams\/.+\/channels$/)).toHaveLength(1);
    const b = await harness({ mock: h.mock });
    expect(moduleOn(b.store.getState(), "notes")).toBe(false);
  });

  it("ohne Entscheidung: Vorschlag aus Konto/Lizenz (kein OneNote, kein Teams → Module aus)", async () => {
    const h = await harness({ capabilities: { ...ALL_WORK, onenote: false, teams: false, chats: false, channelMessages: false } });
    const s = h.store.getState();
    expect(s.graph?.available).toMatchObject({ notes: false, chat: false, tasks: true });
    expect(moduleOn(s, "notes")).toBe(false);
    expect(moduleOn(s, "chat")).toBe(false);
    expect(moduleOn(s, "tasks")).toBe(true);
  });
});
