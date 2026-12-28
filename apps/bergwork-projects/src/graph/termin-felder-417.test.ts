import { expect, it } from "vitest";
import { detachOccurrence, occurrenceId } from "../domain/calendar-series";
import { emptyState } from "./map";
import { diffToOps, isCancel, mergeOp, type GraphOp } from "./ops";

const lokal = (d: number, h: number) => new Date(2030, 0, d, h).toISOString();

it("Basis beim Lösen ist das Vorkommen am richtigen Tag samt Markierung, ohne Serienmuster", () => {
  const a = emptyState();
  const day = "2030-01-14";
  const mark = lokal(12, 14);
  a.events = [{ id: "m", graph: { id: "g" }, ownerId: a.me, title: "Serie", description: "Text", location: "Ort", room: "Raum", attendeeIds: [], start: lokal(7, 9), end: lokal(7, 11), recurrence: { freq: "weekly", interval: 1 }, doneDays: { [day]: mark } }];
  const b = structuredClone(a);
  detachOccurrence(b, occurrenceId("m", day), { start: lokal(15, 10), end: lokal(15, 12), title: "Nur jetzt" });
  const op = diffToOps(a, b).find((o): o is GraphOp => !isCancel(o) && o.kind === "event.detach")!;
  expect(op.data!.vorher).toMatchObject({ title: "Serie", description: "Text", location: "Ort", room: "Raum", start: lokal(14, 9), end: lokal(14, 11), doneAt: mark });
  expect(op.data!.vorher).not.toHaveProperty("recurrence");
  expect(op.data!.vorher).not.toHaveProperty("graph");
});

it("Zusammenlegen behält den ältesten Stand, ein alter Auftrag ohne Basis bekommt keine neuere untergeschoben", () => {
  const op = (title?: string): GraphOp => ({ kind: "event.detach", key: "event.detach:e", ref: "e", data: { masterId: "m", day: "2030-01-14", ...(title ? { vorher: { title } } : {}) } });
  const zusammen = (erster: GraphOp) => mergeOp([erster], op("Neu"), (o) => o)[0]!.data!;
  expect(zusammen(op("Alt")).vorher).toEqual({ title: "Alt" });
  expect(zusammen(op()).vorher).toBeUndefined();
});

it("nach einem Neustart wird ein gelöstes Vorkommen ohne Ausnahme im neu gelesenen Stamm nie zur Neuanlage", () => {
  const d = emptyState();
  d.events = [
    { id: "m", graph: { id: "g" }, ownerId: d.me, title: "Serie", attendeeIds: [], start: lokal(7, 9), end: lokal(7, 11), recurrence: { freq: "weekly", interval: 1 } },
    { id: "s", seriesId: "m", ownerId: d.me, title: "Einzeln", attendeeIds: [], start: lokal(14, 9), end: lokal(14, 11) },
  ];
  expect(diffToOps(emptyState(), d).some((o) => !isCancel(o) && o.kind === "event.create" && o.ref === "s")).toBe(false);
});
