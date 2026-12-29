// Serienwarnung und Gästefragen in der Oberfläche (R2, Gegenprobe aus e24b196c2).
import { afterEach, expect, it, vi } from "vitest";
import { aussenFreigeben, vergissAussenFreigaben } from "../domain/aussen";
import { updateEventScoped } from "../domain/calendar";
import { askAussen } from "../features/calendar/aussen-frage";
import { serieAendern } from "../features/calendar/commands";
import { closeConfirm, getUI, type DialogRequest } from "../store/ui";
import type { GraphSyncOptions, StoreApi } from "./sync";
import { harness } from "./testing";

const fragen = vi.hoisted(() => ({ anzahl: 0 }));
vi.mock("./sync", async (orig) => {
  const real = await orig<typeof import("./sync")>();
  return { ...real, startGraphSync: (store: StoreApi, options: GraphSyncOptions) => real.startGraphSync(store, {
    ...options,
    decideAussen: (info) => {
      fragen.anzahl++;
      return new Promise((resolve) => askAussen(info, resolve));
    },
  }) };
});

afterEach(() => {
  fragen.anzahl = 0;
  vergissAussenFreigaben();
  while (getUI().dialog?.type === "confirm") closeConfirm();
});

function antwort(ja: boolean) {
  const dialog = getUI().dialog as Extract<DialogRequest, { type: "confirm" }>;
  expect(dialog?.type).toBe("confirm");
  closeConfirm();
  if (ja) dialog.onConfirm();
  else dialog.onCancel!();
}

const id = "serie-wochenrunde";
const occ = id + "@2026-12-28";
const zeit = { start: "2026-12-28T10:00:00.000Z", end: "2026-12-28T11:00:00.000Z" };

async function termin(serie: boolean) {
  const h = await harness();
  await h.change((d) => {
    aussenFreigeben(id);
    d.events.push({ id, ownerId: d.me, title: "Alt", start: "2026-11-02T08:00:00.000Z", end: "2026-11-02T09:00:00.000Z", attendeeIds: [], external: [{ name: "Gast", email: "gast@extern.example" }], recurrence: serie ? { freq: "weekly", interval: 1 } : undefined });
  });
  const master = () => h.store.getState().events.find((e) => e.id === id)!;
  const remote = () => h.mock.mailbox(h.sync.status().account!.email).events.get(master().graph!.id)!;
  h.mock.clearPost();
  return { h, master, remote };
}

it.each([[false, true], [true, false], [false, false], [true, true]])("Gäste über Titel (%s) und Serienzeit (%s) getrennt informieren", async (titel, uhrzeit) => {
  const { h, master, remote } = await termin(true);
  h.store.applyExternal((d) => { d.events.find((e) => e.id === id)!.recurrence!.exceptions = ["2026-11-16"]; });
  h.store.mutate("Titel", (d) => void updateEventScoped(d, occ, { title: "Neu" }, "series"));
  serieAendern(h.store.getState(), occ, zeit, () => h.store.mutate("Zeit", (d) => void updateEventScoped(d, occ, zeit, "series")));
  const first = h.sync.flush();
  await vi.waitFor(() => expect(fragen.anzahl).toBe(1));
  antwort(true); // Serienwarnung
  expect(master().start).toContain("T10:00");
  const second = h.sync.flush();
  expect(h.mock.post()).toEqual([]);
  antwort(titel);
  await first;
  await vi.waitFor(() => expect(fragen.anzahl).toBe(2));
  expect(remote().start.dateTime).toContain("T08:00");
  if (!titel) expect(h.mock.post()).toEqual([]);
  antwort(uhrzeit);
  await second;
  await h.sync.flush();
  expect(fragen.anzahl).toBe(2);
  expect(getUI().dialog).toBeNull();
  expect(remote().subject).toBe(titel ? "Neu" : "Alt");
  expect(master().title).toBe(remote().subject);
  expect(remote().start.dateTime).toContain(uhrzeit ? "T10:00" : "T08:00");
  expect(master().start).toContain(uhrzeit ? "T10:00" : "T08:00");
  expect(master().end).toContain(uhrzeit ? "T11:00" : "T09:00");
  if (!titel && !uhrzeit) expect(h.mock.post()).toEqual([]);
});

it.each([[true, false], [false, false], [false, true]])("Zwei Titeländerungen (%s, %s) – nur der jeweils bestätigte Titel geht hinaus", async (erste, zweite) => {
  const { h, master, remote } = await termin(false);
  const aendern = (title: string) => {
    h.store.mutate("Titel", (d) => void updateEventScoped(d, id, { title }, "series"));
    return h.sync.flush();
  };
  const first = aendern("Eins");
  await vi.waitFor(() => expect(fragen.anzahl).toBe(1));
  const second = aendern("Zwei");
  antwort(erste);
  await first;
  await vi.waitFor(() => expect(fragen.anzahl).toBe(2));
  expect(remote().subject).toBe(erste ? "Eins" : "Alt");
  antwort(zweite);
  await second;
  await h.sync.flush();
  expect(remote().subject).toBe(zweite ? "Zwei" : erste ? "Eins" : "Alt");
  expect(master().title).toBe(remote().subject);
  if (!erste && !zweite) expect(h.mock.post()).toEqual([]);
});
