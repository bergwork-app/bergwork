import { afterEach, it, expect, vi } from "vitest";
import { harness } from "./testing";
import { deleteChat } from "../domain/chat";

import { setThrottleClock } from "./throttle";
afterEach(() => {
  setThrottleClock(() => Date.now());
  vi.unstubAllGlobals();
});
it.each(["vor", "nach"])(
  "Gerät B löscht tatsächlich, A nimmt seine nie versuchte Löschung %s der zweiten Löschung zurück",
  async (zeitpunkt) => {
    let time = Date.now();
    const now = () => time;
    setThrottleClock(now);
    const a = await harness({ now });
    const channelId = a.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!.id;
    await a.change(
      (d) => void d.chat.push({ id: "frage", channelId, authorId: d.me, text: "Vertraulich", at: new Date().toISOString(), reactions: [] }),
    );
    const gid = a.store.getState().chat.find((x) => x.id === "frage")!.graph!.id;
    const b = await harness({ mock: a.mock, now });
    const bm = b.store.getState().chat.find((x) => x.graph?.id === gid)!;
    expect(bm).toBeDefined();
    a.mock.clearRequests();
    a.mock.inject({ method: "GET", path: /\/me\/joinedTeams/, status: 429, retryAfter: 300, times: 1 });
    expect((await a.sync.transport.request({ method: "GET", path: "/me/joinedTeams" })).status).toBe(429);
    await a.change((d) => void deleteChat(d, "frage"));
    expect(a.mock.requests.filter((r) => r.path.includes("/softDelete"))).toHaveLength(0);

    if (zeitpunkt === "vor") {
      a.store.undo();
      await a.sync.flush();
    }
    time += 301000;
    await b.change((d) => void deleteChat(d, bm.id));
    expect(a.mock.requests.filter((r) => r.path.includes("/softDelete"))).toHaveLength(1);
    if (zeitpunkt === "nach") a.store.undo();
    await a.sync.flush();
    const ops = a.mock.requests.filter((r) => r.path.includes("/messages/" + gid)).map((r) => [r.method, r.path.split("/").at(-1), r.status]);

    expect(ops.some((x) => x[1] === "undoSoftDelete")).toBe(false);
  },
);

it("Ein späteres Löschen auf B gehört nicht mehr zum Rückgängig auf A", async () => {
  const a = await harness();
  const channelId = a.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!.id;
  await a.change((d) => void d.chat.push({ id: "test", channelId, authorId: d.me, text: "Runde", at: new Date().toISOString(), reactions: [] }));
  const gid = a.store.getState().chat.find((m) => m.id === "test")!.graph!.id;
  const b = await harness({ mock: a.mock });
  const bm = b.store.getState().chat.find((m) => m.graph?.id === gid)!;
  await a.change((d) => void deleteChat(d, "test"));
  await b.pull();
  expect(b.store.getState().chat.find((m) => m.id === bm.id)?.deleted).toBe(true);
  // Ein anderer Client hat die Nachricht inzwischen wiederhergestellt und erneut gelöscht.
  const path = a.mock.requests.find((r) => r.path.endsWith("/softDelete"))!.path;
  await b.sync.transport.request({ method: "POST", path: path.replace(/softDelete$/, "undoSoftDelete") });
  await b.pull();
  await b.change((d) => void deleteChat(d, bm.id));
  a.mock.clearRequests();
  a.store.undo();
  await a.sync.flush();
  expect(a.mock.requests.filter((r) => r.path.endsWith("/undoSoftDelete"))).toEqual([]);
});
