// Kandidat 0.1.55 (#261 + #269 + #268): Rechner schläft, während eine Neuanlage mit Wirkung bei anderen unterwegs ist.
// Microsoft 365 hat sie ausgeführt, die Antwort kommt nie (tote Verbindung). Beim Aufwachen bricht der Transport sie ab
// (#268, falsche Uhr statt echtem Standby) – sie endet als „unklar“, nie blind wiederholt. Der nächste Versuch nimmt die
// Suche über die vor dem Anlegen gemerkten IDs (#269, ohne Geräteuhr) bzw. die Gruppenchat-Suche (#261): genau ein
// Objekt bei Microsoft 365, lokal verknüpft, nichts bleibt liegen.

import { afterEach, describe, expect, it } from "vitest";
import type { State } from "../domain/types";
import type { Json } from "./mock/store";
import { harness, type Harness } from "./testing";
import { noteAlive, resetWake, setWakeClock } from "../platform/wake";
import { recentLog } from "../platform/applog";

afterEach(() => resetWake());

/** Netz des Geräts: die erste passende Neuanlage erreicht den Server, die Antwort bleibt hängen, bis abgebrochen wird */
function sleepyNet(target: RegExp) {
  const st = { armed: true, hung: 0 };
  const wrapFetch = (f: typeof fetch): typeof fetch =>
    (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (st.armed && init?.method === "POST" && target.test(url.split("?")[0]!)) {
        st.armed = false;
        await f(input, init);
        st.hung += 1;
        return new Promise<Response>((_, reject) => init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError"))));
      }
      return f(input, init);
    }) as typeof fetch;
  return { st, wrapFetch };
}

async function until(ok: () => boolean, what: string) {
  for (let i = 0; i < 500 && !ok(); i += 1) await new Promise((r) => setTimeout(r, 10));
  expect(ok(), what).toBe(true);
}

/** Uhr dieses Tests: angehaltener Prozess – Wanduhr springt, monotone Uhr steht */
function sleepClock() {
  const c = { wall: Date.now(), mono: 0 };
  setWakeClock({ wall: () => c.wall, mono: () => c.mono });
  return () => {
    c.wall += 2 * 3_600_000;
    return noteAlive();
  };
}

async function retryAll(h: Harness) {
  for (let i = 0; i < 6 && h.sync.queue.size; i += 1) {
    for (const o of h.sync.queue.ops) o.nextAt = 0;
    await h.sync.flush();
  }
}
const posts = (h: Harness, path: RegExp) => h.mock.requests.filter((r) => r.method === "POST" && path.test(r.path.split("?")[0]!));

/** Neuanlage im Schlaf: erst hängt sie, dann Aufwachen, dann unklar, dann Suche statt zweitem Anlegen */
async function throughSleep(h: Harness, net: ReturnType<typeof sleepyNet>, wake: () => number, change: (d: State) => void, kind: string) {
  h.mock.clearRequests();
  const pending = h.change(change);
  await until(() => net.st.hung === 1, `${kind}: Neuanlage hängt`);
  expect(wake()).toBeGreaterThan(0);
  await pending;
  expect(h.sync.queue.ops.find((o) => o.kind === kind), `${kind}: nach dem Aufwachen unklar`).toMatchObject({ unknown: true });
  expect(recentLog().some((l) => /\[aufwachen\] aufgewacht nach 7200 s, \d+ laufende Schritte neu angesetzt \(.*1 Änderungen als unklar an die Suche übergeben/.test(l))).toBe(true);
  await retryAll(h);
  expect(h.sync.queue.ops.filter((o) => o.kind === kind)).toEqual([]);
}

describe("Aufwachen mitten in der Neuanlage: die ID-Suche greift (#268 + #269 + #261)", () => {
  it("Planner-Aufgabe: eine Aufgabe, eine Zuweisungs-Mail", async () => {
    const net = sleepyNet(/\/planner\/tasks$/);
    const wake = sleepClock();
    const h = await harness({ wrapFetch: net.wrapFetch });
    const s = h.store.getState();
    const p = s.projects.find((x) => x.graph?.extra?.planId && s.buckets.some((b) => b.projectId === x.id && b.graph))!;
    const bucket = s.buckets.find((b) => b.projectId === p.id && b.graph)!;
    await throughSleep(h, net, wake, (d) => void d.tasks.push({ id: "t-schlaf", projectId: p.id, bucketId: bucket.id, title: "Vermarkung im Schlaf", notes: "", assigneeIds: [], color: "grey", order: 0, checklist: [], createdAt: new Date().toISOString() } as State["tasks"][number]), "task.create");
    expect(posts(h, /^\/planner\/tasks$/)).toHaveLength(1);
    const remote = [...h.mock.tenant.tasks.values()].filter((t: Json) => t.title === "Vermarkung im Schlaf");
    expect(remote).toHaveLength(1);
    expect(h.store.getState().tasks.find((t) => t.id === "t-schlaf")!.graph?.id).toBe(remote[0]!.id);
  });

  it("To-Do-Aufgabe (persönliches Konto): eine Aufgabe", async () => {
    const net = sleepyNet(/\/me\/todo\/lists\/[^/]+\/tasks$/);
    const wake = sleepClock();
    const h = await harness({ kind: "personal", wrapFetch: net.wrapFetch });
    const projectId = h.store.getState().tasks.find((x) => x.graph?.extra?.todoListId && !x.deleted)!.projectId;
    await throughSleep(h, net, wake, (d) => void d.tasks.push({ id: "td-schlaf", projectId, title: "Rechnung im Schlaf", notes: "", assigneeIds: [], color: "grey", order: 0, checklist: [], createdAt: new Date().toISOString() } as unknown as State["tasks"][number]), "task.create");
    expect(posts(h, /^\/me\/todo\/lists\/[^/]+\/tasks$/)).toHaveLength(1);
    const named: Json[] = [];
    for (const u of h.mock.tenant.todo.values()) for (const l of u.lists.values()) for (const t of l.tasks.values()) if (t.title === "Rechnung im Schlaf") named.push(t);
    expect(named).toHaveLength(1);
    expect(h.store.getState().tasks.find((t) => t.id === "td-schlaf")!.graph?.id).toBe(named[0]!.id);
  });

  it("Teams-Beitrag im Kanal: eine Nachricht", async () => {
    const net = sleepyNet(/\/teams\/.+\/channels\/.+\/messages$/);
    const wake = sleepClock();
    const h = await harness({ wrapFetch: net.wrapFetch });
    const channel = h.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!;
    await throughSleep(h, net, wake, (d) => void d.chat.push({ id: "msg-schlaf", channelId: channel.id, authorId: d.me, text: "Messe nach dem Aufwachen Achse 7.", at: new Date().toISOString(), reactions: [] }), "message.post");
    expect(posts(h, /^\/teams\/.+\/channels\/.+\/messages$/)).toHaveLength(1);
    expect(h.store.getState().chat.find((m) => m.id === "msg-schlaf")!.graph?.id).toBeTruthy();
  });

  it("Gruppenchat anlegen: ein Chat (Suche nach Thema und Mitgliedern)", async () => {
    const net = sleepyNet(/\/chats$/);
    const wake = sleepClock();
    const h = await harness({ wrapFetch: net.wrapFetch });
    const s = h.store.getState();
    const others = s.people.filter((p) => p.id !== s.me && p.graph?.id).slice(0, 2);
    expect(others).toHaveLength(2);
    await throughSleep(h, net, wake, (d) => void d.channels.push({ id: "ch-schlaf", kind: "chat", name: "Absteckung im Schlaf", memberIds: [d.me, ...others.map((p) => p.id)] }), "chat.create");
    expect(posts(h, /^\/chats$/)).toHaveLength(1);
    expect([...h.mock.tenant.chats.values()].filter((c: Json) => c.topic === "Absteckung im Schlaf")).toHaveLength(1);
    expect(h.store.getState().channels.find((c) => c.id === "ch-schlaf")!.graph?.id).toBeTruthy();
  });
});
