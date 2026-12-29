import { afterEach, expect, it, vi } from "vitest";
import { deleteChat } from "../domain/chat";
import { harness } from "./testing";

afterEach(() => vi.unstubAllGlobals());

it.each([
  ["Kanal", "wartet"],
  ["Kanal", "gelöscht"],
  ["Chat", "gelöscht"],
  ["Antwort", "gelöscht"],
])("Rückgängig im %s, Nachricht %s", async (ort, stand) => {
  const h = await harness();
  const channelId = h.store.getState().channels.find((c) => ort === "Chat" ? c.kind === "chat" && c.graph : c.projectId === "p-sonnenhain")!.id;
  const parentId = ort === "Antwort" ? "thema" : undefined;
  if (parentId) await h.change((d) => void d.chat.push({ id: parentId, channelId, authorId: d.me, text: "Treffen", at: new Date().toISOString(), reactions: [] }));
  await h.change((d) => void d.chat.push({ id: "frage", channelId, parentId, authorId: d.me, text: "Wann?", at: new Date().toISOString(), reactions: [] }));
  h.mock.clearRequests();
  if (stand === "wartet") vi.stubGlobal("navigator", { onLine: false });
  await h.change((d) => void deleteChat(d, "frage"));
  if (stand === "wartet") expect(h.sync.queue.ops.some((o) => o.kind === "message.delete")).toBe(true);
  h.store.undo();
  vi.unstubAllGlobals();
  await h.sync.flush();
  const writes = h.mock.requests.filter((r) => r.method !== "GET" && r.path.includes("/messages/"));
  expect(writes.map((r) => r.path.split("/").at(-1))).toEqual(stand === "wartet" ? [] : ["softDelete", "undoSoftDelete"]);
  expect(h.sync.queue.size).toBe(0);
  await h.pull();
  const m = h.store.getState().chat.find((x) => x.id === "frage");
  expect(m?.deleted).toBeFalsy();
  expect(m?.text).toBe("Wann?");
  expect(h.mock.violations).toEqual([]);
});
