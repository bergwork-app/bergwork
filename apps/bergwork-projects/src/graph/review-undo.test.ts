import { expect, it, vi } from "vitest";
import { deleteEvent, updateEventScoped } from "../domain/calendar";
import { fragen, frage, id, occ, tag, termin } from "./test-gasttermin";

it.each([true, false])("Absage offline und direkt rückgängig (Vorkommen %s)", async (serie) => {
  const { h, master } = await termin(serie);
  vi.stubGlobal("navigator", { onLine: false });
  const loeschen = h.change((d) => {
    deleteEvent(d, serie ? occ : id);
  });
  (await frage(1))("send");
  await loeschen;
  h.store.undo();
  await h.sync.flush();
  expect(master()).toBeDefined();
  expect(h.sync.queue.ops.filter((o) => o.kind === "event.delete" || o.kind === "event.cancelOccurrence")).toEqual([]);
  expect(master().recurrence?.exceptions ?? []).not.toContain(tag);

  vi.unstubAllGlobals();
  await h.sync.flush();

  expect(h.mock.post()).toHaveLength(0);
});
it("Zustimmung zu Titel, neue Teilnehmer in Outlook, beim Nachfragen Neustart", async () => {
  const { h, remote, neustart } = await termin();
  const erste = h.change((d) => {
    updateEventScoped(d, id, { title: "Freigegebener Titel" }, "series");
  });
  await frage(1);
  const g = remote();
  h.mock
    .outlook(h.sync.status().account!.email)
    .edit(g.id, { attendees: [...g.attendees, { emailAddress: { name: "Gast2", address: "gast2@extern.example" }, type: "required" }] });
  fragen[0]!("send");
  await erste;
  await frage(2);
  const neu = await neustart();
  await neu.sync.flush();

  expect(h.mock.post()).toHaveLength(0);
  await frage(3);
  expect(neu.sync.queue.ops.filter((o) => o.kind === "event.patch")).toHaveLength(1);
});

it("Auch eine noch offene Absage kann zurückgenommen werden", async () => {
  const { h } = await termin();
  const loeschen = h.change((d) => {
    deleteEvent(d, id);
  });
  await frage(1);
  h.store.undo();
  fragen[0]!("send");
  await loeschen;
  await h.sync.flush();
  expect(h.mock.post()).toEqual([]);
});
