import { expect, it, vi } from "vitest";
import { aussenFreigeben } from "../domain/aussen";
import { updateEventScoped } from "../domain/calendar";
import { deleteChat, editChat } from "../domain/chat";
import { decideAussen, fragen, gast } from "./test-gasttermin";
import { harness } from "./testing";

it("Laufende Neuanlage, Betreff direkt nach dem Klick berichtigt", async () => {
  let stop!: () => void;
  const warten = new Promise<void>((r) => (stop = r));
  let angekommen!: () => void;
  const erstellt = new Promise<void>((r) => (angekommen = r));
  const h = await harness({
    decideAussen,
    wrapFetch: (f) => async (input, init) => {
      const path = typeof input === "string" ? input : ((input as Request).url ?? String(input));
      if (init?.method === "POST" && path.endsWith("/me/events")) {
        const response = await f(input, init);
        angekommen();
        await warten;
        return response;
      }
      return f(input, init);
    },
  });
  h.mock.clearPost();
  await h.change(
    (d) =>
      void d.events.push({
        id: "langsam",
        title: "Entwurf",
        draft: true,
        start: "2026-12-29T08:00:00.000Z",
        end: "2026-12-29T09:00:00.000Z",
        ownerId: d.me,
        attendeeIds: [],
        external: [gast],
      }),
  );
  aussenFreigeben("langsam");
  const senden = h.change((d) => {
    delete d.events.find((e) => e.id === "langsam")!.draft;
  });
  await erstellt;
  const aendern = h.change((d) => {
    updateEventScoped(d, "langsam", { title: "Berichtigung" }, "series");
  });
  stop();
  await Promise.all([senden, aendern]);
  expect(h.mock.post().map((p) => p.betreff)).toEqual(["Entwurf"]);
  expect(fragen).toHaveLength(1);
  fragen[0]!("send");
  await h.sync.flush();
  const me = () => h.store.getState().events.find((e) => e.id === "langsam")!;
  expect(me()?.title).toBe("Berichtigung");
  await h.pull();

  expect(me()?.title).toBe("Berichtigung");
});

it("Teams offline bearbeiten, löschen, online, dann Rückgängig", async () => {
  const h = await harness({ decideAussen });
  const channelId = h.store.getState().channels.find((c) => c.projectId === "p-sonnenhain")!.id;
  await h.change(
    (d) => void d.chat.push({ id: "frage", channelId, authorId: d.me, text: "Wann?", at: new Date().toISOString(), reactions: [] }),
  );
  h.mock.clearRequests();
  vi.stubGlobal("navigator", { onLine: false });
  await h.change((d) => void editChat(d, "frage", "Wann genau?"));
  await h.change((d) => void deleteChat(d, "frage"));
  vi.unstubAllGlobals();
  await h.sync.flush();
  expect(h.mock.requests.filter((r) => r.method === "PATCH" && r.path.includes("/messages/"))).toEqual([]);
  h.store.undo();
  await h.sync.flush();
  await h.pull();

  const m = h.store.getState().chat.find((x) => x.id === "frage");

  expect(m?.text).toBe("Wann genau?");
});
