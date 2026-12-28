import { describe, expect, it } from "vitest";
import { seed } from "./seed";
import { bucketsOf, tasksOf } from "./selectors";
import { contactFromText, copyPage, duplicateContact, duplicateEvents, pasteContacts, pasteEvents, pasteTasks, tasksFromText } from "./clipboard";
import { addEvent } from "./calendar";
import { setRecurrence } from "./calendar-series";

describe("Aufgaben einfügen", () => {
  it("Kopieren in ein anderes Projekt: gleichnamiger Status bzw. gleiche Grundart, Details mit, Original bleibt", () => {
    const s = seed();
    const src = tasksOf(s, "p-sonnenhain").find((t) => t.checklist.length) ?? tasksOf(s, "p-sonnenhain")[0]!;
    const from = s.buckets.find((b) => b.id === src.bucketId)!;
    const [id] = pasteTasks(s, [src.id], { projectId: "p-uferbogen" }, "copy");
    const copy = s.tasks.find((t) => t.id === id)!;
    expect(copy.projectId).toBe("p-uferbogen");
    expect(copy.title).toBe(src.title);
    expect(copy.checklist.length).toBe(src.checklist.length);
    expect(copy.checklist.every((c, i) => c.id !== src.checklist[i]!.id)).toBe(true);
    const bucket = s.buckets.find((b) => b.id === copy.bucketId)!;
    if (bucketsOf(s, "p-uferbogen").some((b) => b.kind === from.kind)) expect(bucket.kind).toBe(from.kind);
    if (bucketsOf(s, "p-uferbogen").some((b) => b.name === from.name)) expect(bucket.name).toBe(from.name);
    expect(s.tasks.find((t) => t.id === src.id)!.deleted).toBeFalsy();
  });

  it("Ausschneiden im selben Projekt verschiebt in den Ziel-Bucket, über Projekte hinweg Kopie + Löschen", () => {
    const s = seed();
    const src = tasksOf(s, "p-sonnenhain")[0]!;
    const other = bucketsOf(s, "p-sonnenhain").find((b) => b.id !== src.bucketId && b.kind !== "done")!;
    expect(pasteTasks(s, [src.id], { projectId: "p-sonnenhain", bucketId: other.id }, "cut")).toEqual([src.id]);
    expect(s.tasks.find((t) => t.id === src.id)!.bucketId).toBe(other.id);
    const [moved] = pasteTasks(s, [src.id], { projectId: "p-kirchplatz" }, "cut");
    expect(moved).not.toBe(src.id);
    expect(s.tasks.find((t) => t.id === src.id)!.deleted).toBe(true);
    expect(s.tasks.find((t) => t.id === moved)!.projectId).toBe("p-kirchplatz");
  });

  it("Einfügen hinter einer bestimmten Aufgabe", () => {
    const s = seed();
    const list = tasksOf(s, "p-sonnenhain");
    const anchor = list[0]!;
    const [id] = pasteTasks(s, [list[1]!.id], { projectId: "p-sonnenhain", bucketId: anchor.bucketId, afterId: anchor.id }, "copy");
    const order = s.tasks.filter((t) => t.bucketId === anchor.bucketId && !t.deleted).sort((a, b) => a.order - b.order).map((t) => t.id);
    expect(order.indexOf(id!)).toBe(order.indexOf(anchor.id) + 1);
  });

  it("Projekt ohne Buckets: nichts passiert, kein Absturz", () => {
    const s = seed();
    s.buckets = s.buckets.filter((b) => b.projectId !== "p-lindenweg");
    expect(pasteTasks(s, [tasksOf(s, "p-sonnenhain")[0]!.id], { projectId: "p-lindenweg" }, "copy")).toEqual([]);
    expect(tasksFromText(s, "a\nb", { projectId: "p-lindenweg" })).toEqual([]);
  });

  it("Fremder Text: jede Zeile eine Aufgabe, Aufzählungszeichen weg, leere Zeilen ignoriert", () => {
    const s = seed();
    const ids = tasksFromText(s, "- Lageplan prüfen\n\n2. Rechnung schreiben\n[ ] Ölbohrung 🛢️ anfragen\n", { projectId: "p-sonnenhain" });
    expect(ids.map((id) => s.tasks.find((t) => t.id === id)!.title)).toEqual(["Lageplan prüfen", "Rechnung schreiben", "Ölbohrung 🛢️ anfragen"]);
  });
});

describe("Termine einfügen", () => {
  it("Kopie an neuem Tag/Zeit mit gleicher Dauer; mehrere behalten den Abstand", () => {
    const s = seed();
    const a = addEvent(s, { title: "A", start: "2026-11-10T08:00:00.000Z", end: "2026-11-10T09:30:00.000Z" });
    const b = addEvent(s, { title: "B", start: "2026-11-10T10:00:00.000Z", end: "2026-11-10T10:30:00.000Z" });
    const ids = pasteEvents(s, [a, b], new Date("2026-11-12T13:00:00.000Z"), "copy");
    const [ca, cb] = ids.map((id) => s.events.find((e) => e.id === id)!);
    expect(ca!.start).toBe("2026-11-12T13:00:00.000Z");
    expect(ca!.end).toBe("2026-11-12T14:30:00.000Z");
    expect(cb!.start).toBe("2026-11-12T15:00:00.000Z");
    expect(s.events.find((e) => e.id === a)!.start).toBe("2026-11-10T08:00:00.000Z");
  });

  it("Ausschneiden verschiebt; Vorkommen einer Serie wird beim Kopieren ein Einzeltermin", () => {
    const s = seed();
    const a = addEvent(s, { title: "A", start: "2026-11-10T08:00:00.000Z", end: "2026-11-10T09:00:00.000Z" });
    pasteEvents(s, [a], new Date("2026-11-11T07:00:00.000Z"), "cut");
    expect(s.events.find((e) => e.id === a)!.start).toBe("2026-11-11T07:00:00.000Z");
    const series = addEvent(s, { title: "Jour fixe", start: "2026-11-02T08:00:00.000Z", end: "2026-11-02T08:30:00.000Z" });
    setRecurrence(s, series, { freq: "weekly", interval: 1 });
    const [copy] = duplicateEvents(s, [`${series}@2026-11-09`]);
    const ev = s.events.find((e) => e.id === copy)!;
    expect(ev.recurrence).toBeUndefined();
    expect(ev.title).toBe("Jour fixe");
    // direkt im Anschluss an das Vorkommen, gleiche Dauer
    expect(ev.start).toBe(new Date(new Date("2026-11-09T08:30:00.000Z").getTime()).toISOString());
    expect(ev.end).toBe("2026-11-09T09:00:00.000Z");
  });

  it("Termin ohne Ende (Ende = Beginn) und ganztägig bleiben gültig", () => {
    const s = seed();
    const z = addEvent(s, { title: "Punkt", start: "2026-11-10T08:00:00.000Z", end: "2026-11-10T08:00:00.000Z" });
    const g = addEvent(s, { title: "Urlaub", start: "2026-11-10T00:00:00.000Z", end: "2026-11-11T00:00:00.000Z", allDay: true });
    const [cz, cg] = pasteEvents(s, [z, g], new Date("2026-11-20T09:00:00.000Z"), "copy").map((id) => s.events.find((e) => e.id === id)!);
    expect(cz!.end >= cz!.start).toBe(true);
    expect(new Date(cg!.end).getTime() - new Date(cg!.start).getTime()).toBeGreaterThanOrEqual(86_400_000);
  });
});

describe("Kontakte und Seiten", () => {
  it("Einfügen in ein Projekt ordnet zu; Ausschneiden hängt um; ohne Projekt Kopie", () => {
    const s = seed();
    const c = s.contacts.find((x) => x.projectIds.includes("p-sonnenhain"))!;
    pasteContacts(s, [c.id], "p-kirchplatz", "cut", "p-sonnenhain");
    const after = s.contacts.find((x) => x.id === c.id)!;
    expect(after.projectIds).toContain("p-kirchplatz");
    expect(after.projectIds).not.toContain("p-sonnenhain");
    const n = s.contacts.length;
    const [copy] = pasteContacts(s, [c.id], null, "copy");
    expect(s.contacts.length).toBe(n + 1);
    expect(s.contacts.find((x) => x.id === copy)!.emails).toEqual(c.emails);
    expect(duplicateContact(s, "gibt-es-nicht")).toBeUndefined();
  });

  it("Text „Name <mail>“ wird Kontakt; bekannte Adresse wird nur zugeordnet; Unsinn wird ignoriert", () => {
    const s = seed();
    const id = contactFromText(s, "Zoë Ünal <zoe@beispiel-bau.example>", { projectId: "p-sonnenhain" })!;
    const c = s.contacts.find((x) => x.id === id)!;
    expect(c.name).toBe("Zoë Ünal");
    expect(c.projectIds).toContain("p-sonnenhain");
    expect(contactFromText(s, "zoe@beispiel-bau.example", { projectId: "p-kirchplatz" })).toBe(id);
    expect(contactFromText(s, "einfach nur Text")).toBeUndefined();
  });

  it("Notizseite duplizieren", () => {
    const s = seed();
    const p = s.pages[0]!;
    const id = copyPage(s, p.id)!;
    const copy = s.pages.find((x) => x.id === id)!;
    expect(copy.sectionId).toBe(p.sectionId);
    expect(copy.title).toContain("(Kopie)");
    expect(copy.blocks).toEqual(p.blocks);
  });
});

it("Lesefreigabe des Stamms schützt auch abgelöste Termine, die eigene Kopie bleibt bearbeitbar", () => {
  const s = seed();
  const start = "2026-11-10T08:00:00.000Z";
  const end = "2026-11-10T09:00:00.000Z";
  const ownerId = s.people.find((p) => p.id !== s.me)!.id;
  const serie = addEvent(s, { title: "Runde", ownerId, start, end, readOnly: true, recurrence: { freq: "weekly", interval: 1 } });
  const einzel = addEvent(s, { title: "Ausnahme", ownerId, start, end, seriesId: serie });
  const ziel = new Date("2026-11-11T12:00:00.000Z");
  const vorher = structuredClone(s.events);
  expect(pasteEvents(s, [serie, einzel], ziel, "cut", { ownerId: s.me })).toEqual([]);
  expect(s.events).toEqual(vorher);
  const [id] = pasteEvents(s, [serie], ziel, "copy", { ownerId: s.me });
  const kopie = s.events.find((e) => e.id === id)!;
  expect(kopie.ownerId).toBe(s.me);
  expect(kopie.readOnly).toBeFalsy();
  expect(pasteEvents(s, [kopie.id], new Date(start), "cut")).toEqual([kopie.id]);
});
