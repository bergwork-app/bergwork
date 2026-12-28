// #269 (Rückmeldung 27.11.2026): Nach einem unklaren Ausgang (503 nach der Ausführung) suchten Planner-Aufgabe, To-Do-
// Aufgabe und Teams-Nachricht den eigenen ersten Versuch über „createdDateTime (Server) ≥ Einreihen (Geräteuhr) − Spielraum“.
// - Geräteuhr geht vor: der erste Versuch galt als zu alt → zweite Aufgabe (Planner mailt den Zuständigen erneut) bzw.
//   zweite Nachricht
// - Geräteuhr geht nach: eine ältere gleichnamige eigene Aufgabe bzw. gleichlautende Nachricht galt als „neu“ → falsch
//   verknüpft, die neue bleibt unverbunden
// (503 bzw. bei To Do 504, das der Transport nicht selbst wiederholt.)
// Jetzt: vor dem Anlegen die IDs der vorhandenen gleichnamigen bzw. gleichlautenden eigenen festhalten (`merke`); als
// Treffer gilt nur eine neue ID – ohne Uhr. Die Geräteuhr stellt hier der Zeitstempel des Mock-Servers dar, der um eine
// Stunde gegen die Uhr des Tests verschoben wird.
import { describe, expect, it } from "vitest";
import type { ChatChannel, State } from "../domain/types";
import type { Json } from "./mock/store";
import { harness, type Harness } from "./testing";

const HOUR = 3_600_000;
const iso = (ms: number) => new Date(ms).toISOString();

async function retryAll(h: Harness) {
  for (let i = 0; i < 4 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
const posts = (h: Harness, path: RegExp) => h.mock.requests.filter((r) => r.method === "POST" && path.test(r.path.split("?")[0]!));

describe("Planner-Aufgabe nach unklarem Ausgang", () => {
  const setup = async () => {
    const h = await harness();
    const s = h.store.getState();
    const p = s.projects.find((x) => x.graph?.extra?.planId && s.buckets.some((b) => b.projectId === x.id && b.graph))!;
    const bucket = s.buckets.find((b) => b.projectId === p.id && b.graph)!;
    const add = (id: string, title: string) => h.change((d) => void d.tasks.push({ id, projectId: p.id, bucketId: bucket.id, title, notes: "", assigneeIds: [], color: "grey", order: 0, checklist: [], createdAt: new Date().toISOString() } as State["tasks"][number]));
    const named = (title: string) => [...h.mock.tenant.tasks.values()].filter((t) => t.title === title);
    return { h, add, named };
  };

  it("Geräteuhr 1 h vor dem Server: eigene erste Aufgabe erkannt – keine zweite (keine zweite Zuweisungs-Mail)", async () => {
    const { h, add, named } = await setup();
    h.mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 503, after: true });
    h.mock.clearRequests();
    await add("t-vor", "Vermarkung Uhr vor");
    expect(h.sync.queue.ops.find((o) => o.kind === "task.create")).toMatchObject({ unknown: true });
    for (const t of named("Vermarkung Uhr vor")) t.createdDateTime = iso(Date.now() - HOUR);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/planner\/tasks$/)).toHaveLength(1);
    expect(named("Vermarkung Uhr vor")).toHaveLength(1);
    expect(h.store.getState().tasks.find((t) => t.id === "t-vor")!.graph?.id).toBe(named("Vermarkung Uhr vor")[0]!.id);
  });

  it("Geräteuhr 1 h nach dem Server: ältere gleichnamige eigene Aufgabe bleibt ihre – die neue wird mit der neuen verknüpft", async () => {
    const { h, add, named } = await setup();
    await add("t-alt", "Vermarkung Uhr nach");
    await retryAll(h);
    const old = named("Vermarkung Uhr nach")[0]!;
    // laut Server vor 30 min angelegt; das Gerät geht eine Stunde nach → laut Geräteuhr „in 30 min“
    old.createdDateTime = iso(Date.now() + HOUR / 2);
    h.mock.inject({ method: "POST", path: /^\/planner\/tasks$/, status: 503, after: true });
    h.mock.clearRequests();
    await add("t-neu", "Vermarkung Uhr nach");
    for (const t of named("Vermarkung Uhr nach")) if (t.id !== old.id) t.createdDateTime = iso(Date.now() + HOUR);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(posts(h, /^\/planner\/tasks$/)).toHaveLength(1);
    const fresh = named("Vermarkung Uhr nach").find((t) => t.id !== old.id)!;
    expect(named("Vermarkung Uhr nach")).toHaveLength(2);
    expect(h.store.getState().tasks.find((t) => t.id === "t-neu")!.graph?.id).toBe(fresh.id);
    expect(h.store.getState().tasks.find((t) => t.id === "t-alt")!.graph?.id).toBe(old.id);
  });
});

describe("To-Do-Aufgabe nach unklarem Ausgang (persönliches Konto)", () => {
  const setup = async () => {
    const h = await harness({ kind: "personal" });
    const s = h.store.getState();
    const projectId = s.tasks.find((x) => x.graph?.extra?.todoListId && !x.deleted)!.projectId;
    const add = (id: string, title: string) => h.change((d) => void d.tasks.push({ id, projectId, title, notes: "", assigneeIds: [], color: "grey", order: 0, checklist: [], createdAt: new Date().toISOString() } as unknown as State["tasks"][number]));
    const named = (title: string) => {
      const out: Json[] = [];
      for (const u of h.mock.tenant.todo.values()) for (const l of u.lists.values()) for (const t of l.tasks.values()) if (t.title === title) out.push(t);
      return out;
    };
    return { h, add, named };
  };
  const todoPosts = (h: Harness) => posts(h, /^\/me\/todo\/lists\/[^/]+\/tasks$/);

  it("Geräteuhr 1 h vor dem Server: eigene erste Aufgabe erkannt – keine zweite", async () => {
    const { h, add, named } = await setup();
    // 504: To Do zählt als eigenes Objekt – 503 wiederholt der Transport selbst (#261), 504 bleibt unklar
    h.mock.inject({ method: "POST", path: /^\/me\/todo\/lists\/[^/]+\/tasks$/, status: 504, after: true });
    h.mock.clearRequests();
    await add("td-vor", "Rechnung Uhr vor");
    expect(h.sync.queue.ops.find((o) => o.kind === "task.create")).toMatchObject({ unknown: true });
    for (const t of named("Rechnung Uhr vor")) t.createdDateTime = iso(Date.now() - HOUR);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(todoPosts(h)).toHaveLength(1);
    expect(named("Rechnung Uhr vor")).toHaveLength(1);
    expect(h.store.getState().tasks.find((t) => t.id === "td-vor")!.graph?.id).toBe(named("Rechnung Uhr vor")[0]!.id);
  });

  it("Geräteuhr 1 h nach dem Server: ältere gleichnamige Aufgabe bleibt ihre – die neue wird mit der neuen verknüpft", async () => {
    const { h, add, named } = await setup();
    await add("td-alt", "Rechnung Uhr nach");
    await retryAll(h);
    const old = named("Rechnung Uhr nach")[0]!;
    old.createdDateTime = iso(Date.now() + HOUR / 2);
    // 504: To Do zählt als eigenes Objekt – 503 wiederholt der Transport selbst (#261), 504 bleibt unklar
    h.mock.inject({ method: "POST", path: /^\/me\/todo\/lists\/[^/]+\/tasks$/, status: 504, after: true });
    h.mock.clearRequests();
    await add("td-neu", "Rechnung Uhr nach");
    for (const t of named("Rechnung Uhr nach")) if (t.id !== old.id) t.createdDateTime = iso(Date.now() + HOUR);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(todoPosts(h)).toHaveLength(1);
    const fresh = named("Rechnung Uhr nach").find((t) => t.id !== old.id)!;
    expect(named("Rechnung Uhr nach")).toHaveLength(2);
    expect(h.store.getState().tasks.find((t) => t.id === "td-neu")!.graph?.id).toBe(fresh.id);
    expect(h.store.getState().tasks.find((t) => t.id === "td-alt")!.graph?.id).toBe(old.id);
  });
});

describe("Teams-Nachricht nach unklarem Ausgang", () => {
  const setup = async () => {
    const h = await harness();
    const channel = h.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!;
    const store = (ch: ChatChannel) => h.mock.tenant.team!.channels.get(ch.graph!.id)!.messages as Map<string, Json>;
    const say = (id: string, text: string) => h.change((d) => void d.chat.push({ id, channelId: channel.id, authorId: d.me, text, at: new Date().toISOString(), reactions: [] }));
    const saying = (text: string) => [...store(channel).values()].filter((m) => String((m.body as Json)?.content ?? "").includes(text));
    return { h, say, saying };
  };
  const channelPosts = (h: Harness) => posts(h, /^\/teams\/.+\/channels\/.+\/messages$/);

  it("Geräteuhr 1 h vor dem Server: eigene erste Nachricht erkannt – keine zweite", async () => {
    const { h, say, saying } = await setup();
    h.mock.inject({ method: "POST", path: /^\/teams\/.+\/channels\/.+\/messages$/, status: 503, after: true });
    h.mock.clearRequests();
    await say("msg-vor", "Messe Achse 9 Uhr vor.");
    expect(h.sync.queue.ops.find((o) => o.kind === "message.post")).toMatchObject({ unknown: true });
    for (const m of saying("Messe Achse 9 Uhr vor.")) m.createdDateTime = iso(Date.now() - HOUR);
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(channelPosts(h)).toHaveLength(1);
    expect(saying("Messe Achse 9 Uhr vor.")).toHaveLength(1);
    expect(h.store.getState().chat.find((m) => m.id === "msg-vor")!.graph?.id).toBe(saying("Messe Achse 9 Uhr vor.")[0]!.id);
  });

  it("Geräteuhr 1 h nach dem Server: absichtlich wiederholtes „ok“, erster Versuch kam nicht an → wird gesendet, nicht mit dem alten verknüpft", async () => {
    const { h, say, saying } = await setup();
    await say("msg-alt", "ok Uhr nach");
    await retryAll(h);
    const old = saying("ok Uhr nach")[0]!;
    // laut Server vor 30 min; das Gerät geht eine Stunde nach → laut Geräteuhr „in 30 min“, also „seit dem Einreihen“
    old.createdDateTime = iso(Date.now() + HOUR / 2);
    // 503 vor der Ausführung (Wirkung bei Dritten: unklar, der Transport wiederholt nicht)
    h.mock.inject({ method: "POST", path: /^\/teams\/.+\/channels\/.+\/messages$/, status: 503 });
    h.mock.clearRequests();
    await say("msg-neu", "ok Uhr nach");
    expect(h.sync.queue.ops.find((o) => o.kind === "message.post")).toMatchObject({ unknown: true });
    await retryAll(h);
    expect(h.sync.queue.size).toBe(0);
    expect(channelPosts(h)).toHaveLength(2);
    const fresh = saying("ok Uhr nach").find((m) => m.id !== old.id);
    expect(fresh).toBeTruthy();
    expect(saying("ok Uhr nach")).toHaveLength(2);
    expect(h.store.getState().chat.find((m) => m.id === "msg-neu")!.graph?.id).toBe(fresh!.id);
    expect(h.store.getState().chat.find((m) => m.id === "msg-alt")!.graph?.id).toBe(old.id);
  });
});
